const express = require("express");
const path = require("path");
const fsPromises = require("fs").promises;
const { ObjectId } = require("mongodb");
const mailer = require("../tools/mailer");
const { renderPartial } = require("../tools/pug2html"); 
const { publishToAllSocials, deleteFromAllSocials } = require("../tools/socialPublisher");
const { generatePostExcerpt } = require("../tools/excerptHelper");
const { recordAiTokens } = require("../tools/analytics");
const {
  User,
  Post,
  createLog,
  createNotification,
  upload,
  getScopedPosts,
  rmPost,
  countAuthorPublicLikes,
} = require("../tools/db");

const { POST_VISIBILITY, DEFAULT_ASSETS, SERVICE_NAME } = require("../config");

const {
  accessControl,
  hasPermission,
  sendAccessDenied,
  isAdminId,
  getProfile,
} = require("../tools/security");

const {
  handleApiValidationErrors,
  validateFileSignatures,
  postValidationRules,
  commentValidationRules,
  validateId,
  validateContent,
  validatePublicContent,
  verifyRecaptcha,
  aiActionLimiter,
} = require("../tools/validation");

const postUpload = upload.single("postImage");
const editPostUpload = upload.single("editPostImage");

module.exports = express
  .Router()
  // Dostęp publiczny
  .get("/load-more", getLoadMore)
  .get("/:id", validateId("id"), getId)
  .post(
    "/report",
    postUpload,
    handleApiValidationErrors,
    postCreatePublicReport,
  )

  // Dostęp dla zalogowanych (Wstrzykuje użytkownika jako req.dbUser)
  .use(accessControl)

  .post(
    "/",
    postUpload,
    postValidationRules,
    handleApiValidationErrors,
    validateFileSignatures,
    postCreate,
  )

  .use("/:id", validateId("id"))
  .post("/:id/delete-image", postDeleteImage)
  .post("/:id/factcheck-reader", aiActionLimiter, postReaderFactCheck)

  .post(
    "/:id/edit",
    editPostUpload,
    postValidationRules,
    handleApiValidationErrors,
    validateFileSignatures,
    postEdit,
  )
  .post("/:id/revert-to-draft", postRevert)
  .post("/:id/like", postLike)
  .post("/:id/delete", postDelete)
  .post("/:id/appeal", postAppeal)

  .post(
    "/:id/comment",
    commentValidationRules,
    handleApiValidationErrors,
    postComment,
  )
  .use("/:id/comments", require("./comments"));

// OŚ CZASU / ARTYKUŁ SINGLE
async function getId(req, res) {
  try {
    const postId = req.params.id;

    // 1. Pobranie głównego posta za pomocą aggregate
    const { posts } = await getScopedPosts(req, {
      scope: "single",
      targetPostId: postId,
      limit: 1,
    });

    if (!posts || posts.length === 0) {
      return res
        .status(403)
        .send(
          "Brak uprawnień do wyświetlenia tego wpisu lub post nie istnieje.",
        );
    }

    const post = posts[0];
    const authorBio = (await getProfile(post.authorId)).bio || "";

    // 2. Pobranie powiązanych postów polemicznych (debaty) oraz zgłoszeń nadużyć
    const abuseAndReplyPostsRaw = await Post.find({ parentPostId: post._id })
      .sort({ createdAt: -1 })
      .lean();

    const factCheckReports = abuseAndReplyPostsRaw.filter(
      (p) => p.isFactCheckReport === true,
    );

    const debatePosts = abuseAndReplyPostsRaw.filter(
      (p) => !p.isAbuseReport && !p.isFactCheckReport,
    );

    // Zbieramy ID autopolemik autora oraz ewentualnego artykułu nadrzędnego,
    // aby nie dublować ich w sekcji "Tego samego autora"
    const excludedAuthorPostIds = new Set(
      debatePosts
        .filter((d) => String(d.authorId) === String(post.authorId))
        .map((d) => String(d._id)),
    );
    excludedAuthorPostIds.add(String(post._id));
    if (post.parentPostId) {
      excludedAuthorPostIds.add(String(post.parentPostId));
    }

    // 3. Pobranie innych postów tego samego autora dla sekcji bocznej
    const { posts: authorPosts } = await getScopedPosts(req, {
      scope: "profile",
      targetUserId: post.authorId,
      limit: 15,
    });

    const otherPosts = (authorPosts || [])
      .filter((p) => !excludedAuthorPostIds.has(String(p._id)))
      .slice(0, 5);

    const hasAiReport = factCheckReports.length > 0;
    const hasFactCheckErrors = factCheckReports.some(
      (r) => r.hasFactCheckErrors === true,
    );

    post.hasAiReport = hasAiReport;
    post.hasFactCheckErrors = hasFactCheckErrors;

    const userIsAdmin = isAdminId(req.dbUser?.id) || false;

    const abuseReports = abuseAndReplyPostsRaw
      .filter((p) => p.isAbuseReport)
      .map((report) => {
        if (!userIsAdmin) {
          return {
            _id: report._id,
            title: report.title,
            content: report.content,
            createdAt: report.createdAt,
            parentPostId: report.parentPostId,
            abuseCategory: report.abuseCategory,
            author: "Anonimowy Użytkownik",
          };
        }
        return report; // Administrator widzi pełny raport audytowy
      });

    let userBlocks = [];
    if (req.session && req.session.user) {
      const dbUser = await User.findById(req.session.user.id);
      if (dbUser) {
        userBlocks = (dbUser.blocks || []).map((id) => id.toString());
      }
    }

    // 4. Przekazanie bezpiecznych struktur danych do renderowania widoku Pug
    res.render("single-post", {
      title: post.title || "Wpis",
      post,
      authorBio,
      otherPosts,
      factCheckReports,
      hasAiReport,
      hasFactCheckErrors,
      debatePosts,
      abuseReports,
      userBlocks,
      currentTab: "none",
    });
  } catch (err) {
    console.error(
      "Błąd wczytywania pojedynczego posta przez getScopedPosts:",
      err,
    );
    res.status(500).send("Błąd serwera podczas wczytywania wpisu");
  }
}

async function postCreate(req, res) {
  let { title, content, visibility, parentPostId } = req.body;

  const cleanContent = validateContent(content);
  if (!cleanContent || cleanContent.trim() === "<p></p>") {
    return res
      .status(400)
      .send("Publikacja zablokowana: Niedozwolona lub pusta treść.");
  }

  try {
    const dbUser = req.dbUser;
    if (dbUser.isSuspended) {
      visibility = "private";
      parentPostId = null;
    }

    if (!hasPermission(dbUser, visibility, "CREATE")) {
      return sendAccessDenied(
        req,
        res,
        'Brak uprawnień: Nie posiadasz wystarczających uprawnień do publikacji wpisu na wybranym poziomie widoczności. <a href="/verify" style="color: #1877f2; font-weight: bold; text-decoration: underline;">Dowiedz się więcej</a>',
      );
    }

    const parentMeta = await resolveParentPostContext(
      dbUser,
      parentPostId,
      visibility,
    );
    if (parentMeta.useAccessDenied) return sendAccessDenied(req, res);
    if (parentMeta.errorStatus) {
      return res.status(parentMeta.errorStatus).send(parentMeta.errorMessage);
    }
    visibility = parentMeta.effectiveVisibility;

    if (visibility === "public") {
      initSseStream(res);

      if (hasPermission(dbUser, "public", "BYPASS_AI")) {
        sendSseEvent(res, {
          status: "stage1_success",
          message: "✨ Zweryfikowany Redaktor: Pominięto automatyczny audyt AI.",
        });
      } else {
        const aiValidation = await validatePublicContent(
          req,
          title,
          cleanContent,
          res,
        );
        if (!aiValidation.approved) {
          sendSseEvent(res, {
            status: "error",
            error: aiValidation.reason,
            report: aiValidation.factCheckReport,
          });
          return res.end();
        }
      }
    }

    const imageUrl = await saveUploadedPostImage(req.file, "postImage");
    const isReport = req.body.isAbuseReport === "true";
    const finalVisibility = parentMeta.isReplyOrReport
      ? parentMeta.isSelfContinuation
        ? visibility
        : "public"
      : visibility;

    const savedPost = await new Post({
      title: decodeHtmlTitle(title),
      author: dbUser.displayName,
      authorEmail: dbUser.email,
      authorId: dbUser._id,
      authorAvatar: dbUser.avatarUrl,
      content: cleanContent,
      visibility: finalVisibility,
      imageUrl,
      parentPostId: parentMeta.isReplyOrReport ? parentPostId : null,
      hasAiReport: false,
      isAbuseReport: isReport,
      abuseCategory: isReport ? req.body.abuseCategory || "general" : "general",
    }).save();

    await createLog(req, `Utworzono post (${finalVisibility}): ${title}`);
    await dispatchPostCreationSideEffects(
      savedPost,
      dbUser,
      req,
      parentMeta.isSelfContinuation,
    );

    try {
      const htmlSnippet = renderCreatedPostCardHtml(
        savedPost,
        dbUser,
        parentMeta,
        req,
        res,
      );

      if (savedPost.visibility !== "private" && !savedPost.isAbuseReport) {
        const authorBlocksStr = (dbUser.blocks || []).map((id) => id.toString());
        req.ws?.broadcastPost({
          html: htmlSnippet,
          post: savedPost,
          authorBlocks: authorBlocksStr,
        });
      }

      if (visibility === "public") {
        sendSseEvent(res, { status: "success", html: htmlSnippet });
        return res.end();
      }
      return res.json({ success: true, html: htmlSnippet });
    } catch (renderErr) {
      console.error("[PUG RENDER ERROR] Błąd kompilacji karty posta w postCreate:", renderErr);
      if (visibility === "public") {
        sendSseEvent(res, {
          status: "error",
          error: "Błąd kompilacji szablonu interfejsu.",
        });
        return res.end();
      }
      return res.status(500).send("Błąd renderowania komponentu interfejsu.");
    }
  } catch (err) {
    console.error("Błąd tworzenia posta:", err);
    if (visibility === "public") {
      sendSseEvent(res, { status: "error", error: "Wewnętrzny błąd serwera." });
      return res.end();
    }
    return res.status(500).send("Błąd tworzenia posta");
  }
}

async function postEdit(req, res) {
  const { title, content, visibility } = req.body;
  let post = null;

  try {
    const dbUser = req.dbUser;
    post = await Post.findById(req.params.id);
    if (!post) return res.status(404).send("Nie znaleziono wpisu.");
    if (!post.isOwnedBy(dbUser)) {
      return res.status(403).send("Brak uprawnień do edycji tego wpisu.");
    }
    if (dbUser.isSuspended && visibility && visibility !== "private") {
      return res
        .status(403)
        .send(
          "Twoje konto jest tymczasowo zawieszone. Nowe oraz edytowane wpisy mogą mieć wyłącznie status prywatny.",
        );
    }
    if (
      ["users", "editors"].includes(post.visibility) &&
      visibility &&
      visibility !== post.visibility
    ) {
      return res
        .status(400)
        .send(
          "Naruszenie poufności: Wewnętrzne artykuły redakcyjne nie mogą zostać upublicznione ani zmienione na inny format.",
        );
    }
    if (post.visibility === "public" && visibility !== "public") {
      return res
        .status(400)
        .send("Posty publiczne nie mogą być modyfikowane bezpośrednio.");
    }

    const cleanContent = validateContent(content);
    if (!cleanContent || cleanContent.trim() === "") {
      return res
        .status(400)
        .send("Edycja odrzucona: Niedozwolona lub pusta treść.");
    }
    if (post.isModeratorLocked && visibility === "public") {
      return res
        .status(403)
        .send(
          "Operacja zablokowana: Ten wpis został oznaczony przez moderatora jako nadużycie i nie może zostać ponownie upubliczniony.",
        );
    }

    const isChangingToPublic =
      visibility === "public" && post.visibility !== "public";

    if (isChangingToPublic && !dbUser.isEditor) {
      const targetTitle = title ? title.trim() : post.title;
      initSseStream(res);

      const existingImageAsset = !req.file
        ? await loadExistingImageAsset(post.imageUrl)
        : null;

      const aiValidation = await validatePublicContent(
        req,
        targetTitle,
        cleanContent,
        res,
        existingImageAsset,
      );

      if (!aiValidation.approved) {
        sendSseEvent(res, {
          status: "error",
          error: aiValidation.reason,
          report: aiValidation.factCheckReport,
        });
        return res.end();
      }
    }

    if (req.file) {
      await deleteOldPostImage(post.imageUrl);
      post.imageUrl = await saveUploadedPostImage(req.file, "editPostImage");
    }

    post.author = dbUser.displayName;
    post.authorAvatar = dbUser.avatarUrl;
    post.authorEmail = dbUser.email;

    if (
      !["users", "editors"].includes(post.visibility) &&
      visibility &&
      POST_VISIBILITY.includes(visibility)
    ) {
      post.visibility = visibility;
    }

    if (title && title.trim().length > 0) {
      post.title = decodeHtmlTitle(title);
    }

    post.content = cleanContent;
    await post.save();

    if (isChangingToPublic && !post.isAbuseReport) {
      const { getAutoFactCheckSetting } = require("../tools/db");
      const isAutoFactCheckOn = await getAutoFactCheckSetting();
      if (isAutoFactCheckOn) {
        scheduleFactCheckInBackground(post, req, null).catch((err) =>
          console.error("[postEdit] Błąd uruchomienia fact-checkingu w tle:", err),
        );
      } else if (!post.isModeratorLocked) {
        publishToAllSocials(post, req).catch((err) =>
          console.error("[postEdit] Błąd publikacji w social media:", err),
        );
      }
    }

    if (isChangingToPublic) {
      sendSseEvent(res, { status: "edit_success" });
      return res.end();
    }

    return res.sendStatus(200);
  } catch (err) {
    console.error("Błąd edycji posta:", err);
    if (
      req.body?.visibility === "public" &&
      post &&
      post.visibility !== "public"
    ) {
      try {
        sendSseEvent(res, { status: "error", error: "Wewnętrzny błąd serwera." });
        return res.end();
      } catch (e) {}
    }
    return res.status(500).send("Wewnętrzny błąd serwera podczas edycji wpisu.");
  }
}


// WYCOFANIE DO SZKICU
// WYCOFANIE DO SZKICU
async function postRevert(req, res) {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).send("Nie znaleziono wpisu.");
    if (!post.isOwnedBy(req.dbUser)) {
      return res.status(403).send("Brak uprawnień do modyfikacji tego zasobu.");
    }
    
    if (post.fbPostId || post.fediPostId || post.bskyPostUri || post.xPostId) {
      const postSnapshot = post.toObject();
      deleteFromAllSocials(postSnapshot, req).catch((err) => {
        console.error("[postRevert] Błąd usuwania z mediów społecznościowych w tle:", err);
      });
      post.fbPostId = null;
      post.fediPostId = null;
      post.bskyPostUri = null;
      post.xPostId = null;
    }
    
    post.visibility = "private";
    await post.save();

    // Automatyczne usunięcie raportu faktograficznego AI po wycofaniu artykułu do szkicu
    await Post.deleteMany({ parentPostId: post._id, isFactCheckReport: true });

    await createLog(req, `Wycofano post do szkicu: ${post.title}`);
    return res.json({ id: post._id });
  } catch (err) {
    console.error("Błąd wycofywania wpisu do szkicu:", err);
    return res.status(500).send("Błąd serwera podczas wycofywania wpisu.");
  }
}

// ==========================================
// KOMENTOWANIE POSTU (Z INTEGRACJĄ MATRYCY UPRAWNIEŃ)
// ==========================================
async function postComment(req, res) {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).send("Nie znaleziono posta.");
    const dbUser = req.dbUser;

    // 1. Ochrona zgłoszeń nadużyć (dostęp wyłącznie dla administratora)
    if (post.isAbuseReport && !dbUser.isAdmin) {
      return res.status(403).send("Brak uprawnień do tego zasobu.");
    }

    const postAuthor = await User.findById(post.authorId);

    // 2. Weryfikacja prawa do wyświetlenia posta (ochrona IDOR dla private/restricted/editors)
    if (!hasPermission(dbUser, post.visibility, "VIEW", post, postAuthor)) {
      return res.status(403).send("Brak uprawnień do wyświetlenia i komentowania tego wpisu.");
    }

    // 3. Weryfikacja prawa do komentowania na danym poziomie widoczności
    if (!hasPermission(dbUser, post.visibility, "COMMENT")) {
      const fallbackMsg =
        post.visibility === "editors"
          ? "Brak uprawnień: Ta sekcja jest dostępna wyłącznie dla zweryfikowanych Redaktorów Serwisu."
          : 'Brak uprawnień: Komentowanie postów publicznych wymaga pełnej weryfikacji konta. <a href="/verify" style="color: #1877f2; font-weight: bold; text-decoration: underline;">Dowiedz się więcej</a>';
      return sendAccessDenied(req, res, fallbackMsg);
    }

    // 4. Sprawdzenie wzajemnych blokad między autorem wpisu a komentującym
    if (post.visibility !== "editors" && postAuthor) {
      if (dbUser.isBlocking(postAuthor._id) || postAuthor.isBlocking(dbUser._id)) {
        return res
          .status(403)
          .send("Operacja zablokowana: Aktywna blokada uniemożliwia dodanie komentarza.");
      }
    }

    const cleanContent = validateContent(req.body.content);
    if (!cleanContent || cleanContent.trim() === "") {
      return res.status(400).send("Dodawanie zablokowane: Pusta treść.");
    }

    const isReply = req.body.content.trim().startsWith("@");
    let recipientId = post.authorId;
    let notificationType = "comment_post";

    const commentData = {
      author: dbUser.displayName,
      authorEmail: dbUser.email,
      authorId: dbUser._id,
      authorAvatar: dbUser.avatarUrl || DEFAULT_ASSETS.avatar,
      content: cleanContent,
      likedBy: [],
    };

    post.comments.push(commentData);
    const savedPost = await post.save();
    const addedComment = savedPost.comments[savedPost.comments.length - 1];

    // 5. Obsługa wzmianek (@) z poprawnym sprawdzaniem blokad przez isBlocking()
    if (isReply && post.visibility !== "editors") {
      const mentionMatch = req.body.content.match(/^@([^\s]+)/);
      if (mentionMatch) {
        const targetName = mentionMatch[1];
        const targetUser = await User.findOne({
          $or: [{ nickname: targetName }, { name: targetName }],
        });
        if (targetUser) {
          const iBlockMentioned = dbUser.isBlocking(targetUser._id);
          const mentionedBlocksMe = targetUser.isBlocking(dbUser._id);
          if (!iBlockMentioned && !mentionedBlocksMe) {
            recipientId = targetUser._id;
            notificationType = "reply_comment";
          }
        }
      }
    }

    if (post.visibility !== "editors") {
      await createNotification({
        senderId: dbUser._id,
        recipientId,
        type: notificationType,
        postId: post._id,
        commentId: addedComment._id,
      });
    }

    await createLog(req, `Dodano komentarz do posta użytkownika ${post.author}`);
    const { getProfileUrl, urlAliases } = res.locals;

    const mappedComments = await Promise.all(
      post.comments.map(async (c) => {
        const commentAuthorDoc = await User.findById(c.authorId).select(
          "role isVerified verificationTransferStatus",
        );
        return {
          _id: c._id,
          content: c.content,
          likedBy: c.likedBy || [],
          createdAt: c.createdAt,
          authorId: c.authorId,
          authorAvatar: c.authorAvatar,
          author: c.author,
          role: commentAuthorDoc ? commentAuthorDoc.role : "user",
          hasFullAccess: commentAuthorDoc ? commentAuthorDoc.hasFullAccess : false,
        };
      }),
    );

    post.comments = mappedComments;
    const renderContext = {
      post,
      csrfToken: req.csrfToken(),
      user: res.locals.user,
      userBlocks: (dbUser.blocks || []).map((id) => id.toString()),
      getProfileUrl,
      urlAliases,
      hasPermission,
      DEFAULT_ASSETS,
    };

    try {
      const htmlSnippet = renderPartial("post-comments", renderContext);

      const authorBlocksStr = (dbUser.blocks || []).map((id) => id.toString());

      req.ws?.broadcastComment({
        html: htmlSnippet,
        postId: post._id,
        visibility: post.visibility,
        postAuthorId: post.authorId,
        senderId: dbUser._id,
        authorBlocks: authorBlocksStr,
      });

      if (
        post.visibility !== "editors" &&
        String(recipientId) !== String(dbUser._id)
      ) {
        req.ws?.sendNotification(recipientId, {
          notificationType,
          senderName: dbUser.displayName,
          postId: post._id.toString(),
          postTitle: post.title || "Twój wpis",
        });
      }

      if (
        req.xhr ||
        req.headers.accept?.includes("json") ||
        req.headers["x-requested-with"] === "XMLHttpRequest"
      ) {
        return res.json({ success: true, html: htmlSnippet });
      }

      return res.redirect(`/posts/${post._id}#discussion-heading-${post._id}`);
    } catch (renderErr) {
      console.error(
        "[PUG RENDER ERROR] Błąd kompilacji post-comments w postComment:",
        renderErr,
      );
      return res.status(500).send("Błąd renderowania komentarza.");
    }
  } catch (err) {
    console.error("Błąd podczas dodawania komentarza:", err);
    return res.status(500).send("Błąd serwera.");
  }
}


// ==========================================
// LAJKOWANIE POSTA (Z INTEGRACJĄ MATRYCY UPRAWNIEŃ)
// ==========================================
async function postLike(req, res) {
  if (!ObjectId.isValid(req.params.id)) {
    return res.status(400).send("Niepoprawny format identyfikatora wpisu.");
  }
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).send("Nie znaleziono posta.");
    const dbUser = req.dbUser;

    // 1. Ochrona zgłoszeń nadużyć
    if (post.isAbuseReport && !dbUser.isAdmin) {
      return res.status(403).send("Brak uprawnień do tego zasobu.");
    }

    const postAuthor = await User.findById(post.authorId);

    // 2. Weryfikacja prawa do wyświetlenia posta (ochrona IDOR)
    if (!hasPermission(dbUser, post.visibility, "VIEW", post, postAuthor)) {
      return res.status(403).send("Brak uprawnień do tego wpisu.");
    }

    // 3. Weryfikacja prawa do oceny na danym poziomie widoczności
    if (!hasPermission(dbUser, post.visibility, "LIKE")) {
      const fallbackMsg =
        post.visibility === "editors"
          ? "Brak uprawnień: Ta sekcja jest dostępna wyłącznie dla zweryfikowanych Redaktorów Serwisu."
          : 'Brak uprawnień: Polubienie postów publicznych wymaga pełnej weryfikacji konta. <a href="/verify" style="color: #1877f2; font-weight: bold; text-decoration: underline;">Dowiedz się więcej</a>';
      return sendAccessDenied(req, res, fallbackMsg);
    }

    // 4. Sprawdzenie wzajemnych blokad przez isBlocking()
    if (post.visibility !== "editors" && postAuthor) {
      if (dbUser.isBlocking(postAuthor._id) || postAuthor.isBlocking(dbUser._id)) {
        return res
          .status(403)
          .send("Operacja zablokowana: Aktywna blokada uniemożliwia polubienie tego wpisu.");
      }
    }

    const userIdStr = String(req.dbUser.id);
    const index = post.likedBy.indexOf(userIdStr);
    let actionText = "";

    if (index === -1) {
      post.likedBy.push(userIdStr);
      actionText = `Polubiono post użytkownika ${post.author}`;

      if (
        String(dbUser._id) !== String(post.authorId) &&
        post.visibility !== "editors"
      ) {
        await createNotification({
          senderId: dbUser._id,
          recipientId: post.authorId,
          type: "like_post",
          postId: post._id,
        });

        req.ws?.sendNotification(post.authorId, {
          notificationType: "like_post",
          senderName: dbUser.displayName,
          postId: post._id.toString(),
          postTitle: post.title || "Twój wpis",
        });
      }
    } else {
      post.likedBy.splice(index, 1);
      actionText = `Cofnięto polubienie posta użytkownika ${post.author}`;
    }

    await post.save();
    await createLog(req, actionText, dbUser.email);

    if (
      post.visibility === "public" &&
      postAuthor &&
      !post.isOwnedBy(dbUser)
    ) {
      const freshAuthorLikes = await countAuthorPublicLikes(postAuthor._id);
      if (freshAuthorLikes === 100 && postAuthor.role === "user") {
        await createLog(
          req,
          `[KANDYDATURA NA REDAKTORA] Użytkownik ${postAuthor.name} osiągnął limit 100 lajków. Oczekuje na decyzję Kolegium.`,
          "System-Awansów",
        );
        await mailer.sendEditorCandidateEmail(postAuthor, freshAuthorLikes);
      }
    }

    return res.json({
      success: true,
      liked: index === -1,
      likesCount: post.likedBy.length,
    });
  } catch (err) {
    console.error("Błąd lajkowania posta:", err);
    return res.status(500).send("Błąd serwera podczas polubienia wpisu.");
  }
}

// STRONICOWANIE
async function getLoadMore(req, res) {
  try {
    const skip = Math.max(0, parseInt(req.query.skip, 10) || 0);
    const limit = 5;
    const rawScope = String(req.query.scope || "home");
    const allowedScopes = ["home", "following", "editors", "profile"];
    const scope = allowedScopes.includes(rawScope) ? rawScope : "home";

    // Weryfikacja uprawnień dla zakresów wymagających sesji/roli
    if (scope === "editors" && !req.dbUser?.isEditor && !req.dbUser?.isAdmin) {
      return res.status(403).json({ error: "Brak uprawnień." });
    }
    if (scope === "following" && !req.dbUser) {
      return res.status(401).json({ error: "Wymagane logowanie." });
    }

    let targetUserId = null;
    if (scope === "profile") {
      if (!req.query.targetUserId || !ObjectId.isValid(req.query.targetUserId)) {
        return res.status(400).json({ error: "Nieprawidłowy identyfikator autora." });
      }
      targetUserId = req.query.targetUserId;
    }

    const { posts, hasMore } = await getScopedPosts(req, {
      scope,
      targetUserId,
      skip,
      limit,
    });

    const { getProfileUrl, urlAliases, feedView } = res.locals;
    // W pokoju redakcyjnym zawsze używamy widoku roboczego (akordeonu)
    const templateName =
      scope === "editors" || feedView !== "portal"
        ? "post-card"
        : "post-portal-card";

    const isUserAdmin =
      req.dbUser && typeof isAdminId === "function"
        ? isAdminId(req.dbUser._id)
        : false;
    const userBlocks = req.dbUser
      ? (req.dbUser.blocks || []).map((id) => id.toString())
      : [];

    let htmlOutput = "";
    for (const post of posts) {
      htmlOutput += renderPartial(templateName, {
        post,
        csrfToken: req.csrfToken(),
        user: res.locals.user,
        userBlocks,
        getProfileUrl,
        urlAliases,
        hasPermission,
        generatePostExcerpt,
        isAdmin: isUserAdmin,
        DEFAULT_ASSETS,
        SERVICE_NAME,
      });
    }

    return res.json({ html: htmlOutput, hasMore });
  } catch (err) {
    console.error("Krytyczny błąd asynchronicznego stronicowania postów:", err);
    return res
      .status(500)
      .json({ error: "Błąd ładowania kolejnej paczki wpisów." });
  }
}

async function postDelete(req, res) {
  if (!ObjectId.isValid(req.params.id)) {
    return res.status(400).send("Niepoprawny format identyfikatora wpisu.");
  }
  try {
    const post = await Post.findById(req.params.id).select("_id title authorId");
    if (!post) {
      return res.status(404).send("Nie znaleziono posta w bazie danych.");
    }

    // Autoryzacja właściciela wpisu
    if (!post.authorId || !post.isOwnedBy(req.dbUser)) {
      return res
        .status(403)
        .send("Brak uprawnień: Nie jesteś właścicielem tego wpisu.");
    }

    const result = await rmPost(post._id, req);
    if (result.error) {
      return res.status(500).send(result.message);
    }

    await createLog(
      req,
      `Usunięto post wraz z kaskadą powiązań: ${result.deletedPost.title}`,
    );
    return res.sendStatus(200);
  } catch (err) {
    console.error("Błąd serwera podczas kaskadowego usuwania wpisu:", err);
    return res.status(500).send("Błąd serwera podczas usuwania wpisu.");
  }
}

async function postDeleteImage(req, res) {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).send("Nie znaleziono wpisu.");
    if (!post.isOwnedBy(req.dbUser)) {
      return res.status(403).send("Brak uprawnień do edycji tego zasobu.");
    }
    if (post.visibility === "public") {
      return res
        .status(400)
        .send("Nie można modyfikować postów publicznych bezpośrednio.");
    }
    
    if (post.imageUrl) {
      const imagePath = path.join(__dirname, "../public", post.imageUrl);
      const resolvedPath = path.resolve(imagePath);
      const allowedUploadDir = path.resolve(__dirname, "../public/uploads");

      if (resolvedPath.startsWith(allowedUploadDir)) {
        try {
          await fsPromises.unlink(resolvedPath);
        } catch (e) {
          if (e.code !== "ENOENT")
            console.error("Błąd usuwania pliku graficznego z dysku:", e);
        }
      }
      post.imageUrl = null;
      await post.save();
      await createLog(req, `Usunięto grafikę z posta: ${post.title}`);
      return res.sendStatus(200);
    }
    return res.status(400).send("Ten post nie posiada przypisanej grafiki.");
  } catch (err) {
    console.error("Błąd metody postDeleteImage:", err);
    return res.status(500).send("Błąd serwera.");
  }
}

async function postAppeal(req, res) {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).send("Nie znaleziono wpisu.");
    if (!post.isOwnedBy(req.dbUser)) {
      return res.status(403).send("Brak uprawnień do tego zasobu.");
    }

    // Sprawdzamy, czy odwołanie nie zostało już wysłane, szukając duplikatu zgłoszenia
    const existingAppeal = await Post.findOne({
      parentPostId: post._id,
      isAbuseReport: true,
      author: "Odwołanie od AI",
    });
    if (existingAppeal) {
      return res
        .status(400)
        .send(
          "Odwołanie dla tego wpisu zostało już zarejestrowane w systemie.",
        );
    }

    // Tworzymy zgłoszenie nadużycia, gdzie autorem i zgłaszającym jest system odwołań
    const appealReport = new Post({
      title: `⚖️ ODWOŁANIE OD DECYZJI AI: "${post.title}"`,
      author: "Odwołanie od AI",
      authorEmail: post.authorEmail,
      authorId: post.authorId,
      content: `Użytkownik <b>${post.author}</b> zakwestionował werdykt sztucznej inteligencji i prosi o manualną weryfikację treści przez człowieka. Artykuł został zablokowany z powodu rzekomego fake-news lub naruszenia zasad.`,
      visibility: "public",
      parentPostId: post._id,
      isAbuseReport: true, // Dzięki temu trafi prosto do panelu admina!
    });

    await appealReport.save();

    // Wysyłamy powiadomienie mailowe do głównego administratora platformy
    await mailer.sendAiAppealEmail(post, req);

    await createLog(
      req,
      `[ODWOŁANIE] Użytkownik ${post.author} odwołał się od decyzji AI dla posta: ${post._id}`,
    );
    return res.sendStatus(200);
  } catch (err) {
    console.error("Błąd podczas zgłaszania odwołania do admina:", err);
    return res.status(500).send("Wewnętrzny błąd serwera.");
  }
}

/**
 * HANDLER: Przyjmowanie zgłoszeń nadużyć (w tym łamania praw autorskich)
 * od użytkowników zalogowanych oraz niezalogowanych Gości.
 * Zintegrowany z reżącym reżimem prawnym DSA oraz systemem reCAPTCHA Enterprise.
 */
async function postCreatePublicReport(req, res) {
  let { content, parentPostId, abuseCategory, reporterEmail, recaptchaToken } = req.body;

  try {
    // =========================================================================
    // SYSTEM WERYFIKACJI ANTY-BOTOWEJ (RECAPTCHA ENTERPRISE)
    // =========================================================================
    // if (!useRecaptcha) {
    //   // SCENARIUSZ A: reCAPTCHA wyłączona centralnie w pliku config.js (Tryb deweloperski/testowy)
    //   const ip = req.ip || "127.0.0.1";
    //   console.log(
    //     `[reCAPTCHA OMINIĘCIE] Przepuszczono żądanie przy wyłączonej fladze systemowej. IP: ${ip}`,
    //   );
    // } else {
    //   // SCENARIUSZ B: Środowisko produkcyjne - Pełna weryfikacja w chmurze Google Enterprise
    //   const { RECAPTCHA_SECRET_KEY } = require("../config");
    // 
    //   // Odpytanie oficjalnego API Google Cloud Enterprise w celu oceny ryzyka spamu
    //   const verificationUrl = "https://www.google.com/recaptcha/api/siteverify";
    //   const params = new URLSearchParams({
    //     secret: RECAPTCHA_SECRET_KEY,
    //     response: recaptchaToken,
    //     remoteip: req.ip || "127.0.0.1", // Przekazujemy prawdziwe IP użytkownika zza proxy Nginxa
    //   });
    // 
    //   const captchaResponse = await fetch(verificationUrl, {
    //     method: "POST",
    //     headers: { "Content-Type": "application/x-www-form-urlencoded" },
    //     body: params.toString(),
    //   });
    // 
    //   const captchaData = await captchaResponse.json();
    // 
    //   // Próg 0.5 chroni przed zautomatyzowanymi skryptami i farmami botów
    //   if (!captchaData.success || captchaData.score < 0.5) {
    //     const ip = req.ip || "127.0.0.1";
    //     const { SystemLog } = require("../tools/db");
    // 
    //     await SystemLog.create({
    //       email: reporterEmail || "Niezalogowany Bot",
    //       action: `[reCAPTCHA BLOKADA] Zablokowano podejrzany ruch jako bot-spam (Score: ${captchaData.score || 0})`,
    //       ipAddress: ip,
    //     });
    // 
    //     return res
    //       .status(403)
    //       .send(
    //         "Weryfikacja anty-botowa nieudana. Żądanie ocenione jako automatyczny spam.",
    //       );
    //   }
    // }
    if (!req.dbUser) {
      const isHuman = await verifyRecaptcha(recaptchaToken, req.ip);
      if (!isHuman) {
        return res
          .status(403)
          .send("Weryfikacja anty-botowa nieudana. Żądanie ocenione jako automatyczny spam.");
      }
    }

    // =========================================================================
    // WALIDACJA ZAWARTOŚCI I POWIĄZAŃ ARTYKUŁÓW
    // =========================================================================
    const cleanContent = validateContent(content);
    if (
      !cleanContent ||
      cleanContent.trim() === "" ||
      cleanContent.trim() === "<p></p>"
    ) {
      return res
        .status(400)
        .send("Zgłoszenie odrzucone: Uzasadnienie nie może być puste.");
    }

    if (!parentPostId || !ObjectId.isValid(parentPostId)) {
      return res
        .status(400)
        .send("Błąd: Nieprawidłowy identyfikator zgłaszanego artykułu.");
    }

    const originalPost = await Post.findById(parentPostId);
    if (!originalPost) {
      return res.status(404).send("Błąd: Zgłaszany artykuł nie istnieje.");
    }

    let authorEmailAddress = reporterEmail ? reporterEmail.trim() : null;
    let authorId = null;

    // Pobranie kontekstu tożsamości sygnalisty
    if (req.dbUser) {
      // Scenariusz zalogowany: Przypisujemy unikalne identyfikatory z sesji
      authorEmailAddress = req.dbUser.email;
      authorId = req.dbUser._id;
    } else {
      // Scenariusz Gość: Wymóg walidacji e-mail kontaktu zewnętrznego (Wymóg DSA)
      if (!authorEmailAddress || !authorEmailAddress.includes("@")) {
        return res
          .status(400)
          .send(
            "Błąd walidacji: Podaj poprawny adres e-mail do kontaktu w sprawie zgłoszenia.",
          );
      }
    }

    const titleText = `⚠️ ZGŁOSZENIE NADUŻYCIA: "${originalPost.title || "Wpis bez tytułu"}"`;

    // =========================================================================
    // TWORZENIE I UTRWALANIE DOKUMENTU ZGŁOSZENIA NADUŻYCIA (ABUSE)
    // =========================================================================
    const newReport = new Post({
      title: titleText,
      author: "Anonimowy Użytkownik", // Wymuszona anonimowość na poziomie interfejsu (Ochrona Sygnalistów)
      authorEmail: authorEmailAddress, // Zachowujemy e-mail w bazie, by moderator mógł wysłać decyzję
      authorId: authorId || new ObjectId("000000000000000000000000"), // Techniczny fallback dla Gościa
      content: cleanContent,
      visibility: "public", // Zgłoszenia nadużyć są prewencyjnie publiczne, by tworzyć jawny wątek debaty i obrony
      parentPostId: originalPost._id,
      isAbuseReport: true,
      abuseCategory: abuseCategory || "general", // Segregacja roszczeń (general / copyright)
    });

    const savedReport = await newReport.save();

    // Zapis bezpiecznego audytu systemowego w bazie MongoDB
    const ip = req.ip || "127.0.0.1";
    const { SystemLog } = require("../tools/db");
    await SystemLog.create({
      email: authorEmailAddress,
      action: `[ZAREJESTROWANO RAPORT ABUSE] Typ: ${savedReport.abuseCategory.toUpperCase()} | Dla posta o ID: ${originalPost._id}`,
      ipAddress: ip,
    });

    // Uruchomienie automatyzacji mailingowej (Notice and Takedown / Informacja dla stron)
    await mailer.sendAbuseReportEmail(originalPost, savedReport, req);

    return res.json({
      success: true,
      msg: "Zgłoszenie zostało pomyślnie zarejestrowane i przekazane do działu moderacji.",
    });
  } catch (err) {
    console.error(
      "Krytyczny błąd wewnątrz metody postCreatePublicReport:",
      err,
    );
    return res
      .status(500)
      .send("Wewnętrzny błąd serwera podczas walidacji lub zapisu zgłoszenia.");
  }
}

async function postReaderFactCheck(req, res) {
  try {
    const postId = req.params.id;
    const dbUser = req.dbUser;

    if (dbUser.isSuspended) {
      return res.status(403).send("Twoje konto jest tymczasowo zawieszone.");
    }

    const originalPost = await Post.findById(postId);
    if (!originalPost) {
      return res.status(404).send("Nie odnaleziono podanego artykułu.");
    }

    if (originalPost.isAbuseReport || originalPost.isFactCheckReport) {
      return res
        .status(403)
        .send("Ten typ wpisu nie podlega weryfikacji faktograficznej.");
    }

    const postAuthor = await User.findById(originalPost.authorId);
    if (
      !hasPermission(
        dbUser,
        originalPost.visibility,
        "VIEW",
        originalPost,
        postAuthor,
      )
    ) {
      return res
        .status(403)
        .send("Brak uprawnień do wyświetlenia i weryfikacji tego wpisu.");
    }

    const scheduleResult = await scheduleFactCheckInBackground(
      originalPost,
      req,
      dbUser,
    );
    if (!scheduleResult.started) {
      return res.status(scheduleResult.status).send(scheduleResult.message);
    }

    return res.status(202).json({
      success: true,
      message:
        "Operacja w toku. Wynik weryfikacji będzie widoczny za kilka minut.",
    });
  } catch (err) {
    console.error(
      "Błąd inicjalizacji potoku Fact-Checking AI:",
      err,
    );
    if (!res.headersSent) {
      return res
        .status(500)
        .send("Wewnętrzny błąd serwera podczas inicjowania analityki tekstu.");
    }
  }
}

function buildBackgroundReqContext(req) {
  return {
    ip: req.ip || "127.0.0.1",
    protocol: req.protocol,
    host: req.get("host"),
    get: (header) =>
      header.toLowerCase() === "host" ? req.get("host") : undefined,
    dbUser: req.dbUser,
    ws: req.ws,
  };
}

async function scheduleFactCheckInBackground(
  targetPost,
  req,
  triggeredByUser = null,
) {
  if (!targetPost || targetPost.isAbuseReport || targetPost.isFactCheckReport) {
    return {
      started: false,
      status: 403,
      message: "Ten typ wpisu nie podlega weryfikacji faktograficznej.",
    };
  }

  const aiUser = await User.findOne({
    normalizedEmail: "aisystent@poleopinii.pl",
  });
  if (!aiUser) {
    return {
      started: false,
      status: 500,
      message:
        "Krytyczny błąd systemu: Profil wizualny AI nie został zainicjalizowany.",
    };
  }

  const existingAnalysis = await Post.findOne({
    parentPostId: targetPost._id,
    isFactCheckReport: true,
  });
  if (existingAnalysis) {
    return {
      started: false,
      status: 400,
      message: "Ten post posiada już wygenerowany raport oceny wiarygodności.",
    };
  }

  // Atomowa blokada przed równoległym uruchomieniem analizy
  const lockedPost = await Post.findOneAndUpdate(
    { _id: targetPost._id, isFactCheckPending: { $ne: true } },
    { $set: { isFactCheckPending: true } },
    { new: true },
  );

  if (!lockedPost) {
    return {
      started: false,
      status: 409,
      message: "Weryfikacja faktograficzna dla tego artykułu jest już w toku.",
    };
  }

  const bgReqContext = buildBackgroundReqContext(req);
  const logInitiator = triggeredByUser
  ? `Użytkownik ${triggeredByUser.name}`
  : `Automat publikacji (autor: ${targetPost.author})`;

  setImmediate(async () => {
    try {
      const { GoogleGenAI } = require("@google/genai");
      const {
        checkContentFacts,
        formatFactCheckReportHtml,
      } = require("../tools/validation");

      const ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY,
        apiVersion: "v1beta",
      });
      const factCheckAnalysis = await checkContentFacts(
        ai,
        lockedPost.title,
        lockedPost.content,
      );
      const costUsd = await recordAiTokens({
        input: factCheckAnalysis.meta.promptTokenCount || 0,
        output: factCheckAnalysis.meta.candidatesTokenCount || 0,
        thoughts: factCheckAnalysis.meta.thoughtsTokenCount || 0,
        total: factCheckAnalysis.meta.totalTokenCount || 0,
      });

      const titleWords = (lockedPost.title || "Wpis bez tytułu")
        .trim()
        .split(/\s+/);
      const shortArticleTitle =
        titleWords.length > 5
          ? titleWords.slice(0, 5).join(" ") + "..."
          : titleWords.join(" ");

      const reportTitle = factCheckAnalysis.result.hasErrors
        ? `⚠️ Korekta Faktograficzna AI: "${shortArticleTitle}"`
        : factCheckAnalysis.result.skippedFactCheck
          ? `🟢 Opinia / Esej (Bez twierdzeń faktograficznych): "${shortArticleTitle}"`
          : `🟢 Certyfikat Wiarygodności AI: "${shortArticleTitle}"`;

      const formattedContent = formatFactCheckReportHtml(
        factCheckAnalysis.result,
      );

      const aiReportPost = new Post({
        title: reportTitle,
        author: aiUser.name,
        authorEmail: aiUser.email,
        authorId: aiUser._id,
        authorAvatar: aiUser.avatarUrl,
        content: formattedContent,
        visibility: lockedPost.visibility,
        parentPostId: lockedPost._id,
        isAbuseReport: false,
        isFactCheckReport: true,
        hasFactCheckErrors: Boolean(factCheckAnalysis.result.hasErrors),
      });

      const savedReport = await aiReportPost.save();

      await Post.updateOne(
        { _id: lockedPost._id },
        { $set: { isFactCheckPending: false } },
      );

      // 1. Powiadomienie dla autora artykułu o wyniku analizy oraz publikacja w social mediach po sukcesie
      if (factCheckAnalysis.result.hasErrors) {
        if (lockedPost.visibility === "public") {
          await mailer.sendFactCheckWarningEmail(
            lockedPost,
            savedReport,
            bgReqContext,
          );
        }

        await createNotification({
          senderId: aiUser._id,
          recipientId: lockedPost.authorId,
          type: "factcheck_warning",
          postId: savedReport._id,
        });

        bgReqContext.ws?.sendNotification(lockedPost.authorId, {
          notificationType: "factcheck_warning",
          senderName: aiUser.name,
          postId: lockedPost._id.toString(),
          reportPostId: savedReport._id.toString(),
          postTitle: savedReport.title,
        });
      } else {
        // Pozytywna weryfikacja faktograficzna -> publikujemy w mediach społecznościowych,
        // o ile artykuł nadal istnieje i nie został w międzyczasie wycofany do szkicu
        const freshPost = await Post.findById(lockedPost._id);
        if (
          freshPost &&
          freshPost.visibility === "public" &&
          !freshPost.isAbuseReport &&
          !freshPost.isModeratorLocked
        ) {
          await publishToAllSocials(freshPost, bgReqContext);
        }

        await createNotification({
          senderId: aiUser._id,
          recipientId: lockedPost.authorId,
          type: "factcheck_ready",
          postId: lockedPost._id,
          commentId: savedReport._id,
        });

        bgReqContext.ws?.sendNotification(lockedPost.authorId, {
          notificationType: "factcheck_ready",
          senderName: aiUser.name,
          postId: lockedPost._id.toString(),
          reportPostId: savedReport._id.toString(),
          postTitle: lockedPost.title || "Wpis bez tytułu",
        });
      }

      // 2. Jeśli weryfikację zlecił ręcznie inny redaktor, jemu również wysyłamy powiadomienie o gotowym raporcie
      if (
        triggeredByUser &&
        String(triggeredByUser._id) !== String(lockedPost.authorId)
      ) {
        await createNotification({
          senderId: aiUser._id,
          recipientId: triggeredByUser._id,
          type: "factcheck_ready",
          postId: lockedPost._id,
          commentId: savedReport._id,
        });

        bgReqContext.ws?.sendNotification(triggeredByUser._id, {
          notificationType: "factcheck_ready",
          senderName: aiUser.name,
          postId: lockedPost._id.toString(),
          reportPostId: savedReport._id.toString(),
          postTitle: lockedPost.title || "Wpis bez tytułu",
        });
      }

      const modeLabel = factCheckAnalysis.result.skippedFactCheck
        ? "TRIAGE-OPINIA (pominięto deep search)"
        : factCheckAnalysis.result.skippedTriage
          ? "BEZ TRIAGE + PEŁNY FACT-CHECK"
          : factCheckAnalysis.result.usedClaimsExtraction
            ? "EKSTRAKCJA TEZ + FACT-CHECK"
            : "PEŁNY TEKST + FACT-CHECK";

      await createLog(
        bgReqContext,
        `[FACT-CHECK AI - ${modeLabel}] ${logInitiator} -> post ID: ${lockedPost._id} (${lockedPost.visibility}). Raport ID: ${savedReport._id} | Błędy: ${factCheckAnalysis.result.hasErrors ? "TAK" : "NIE"} | Koszt: $${costUsd.toFixed(5)}`,
      );
    } catch (bgErr) {
      await Post.updateOne(
        { _id: lockedPost._id },
        { $set: { isFactCheckPending: false } },
      ).catch(() => {});
      console.error("Błąd potoku Fact-Checking AI w tle:", bgErr);
    }
  });

  return { started: true };
}

// =========================================================================
// POMOCNICY TWORZENIA I EDYCJI POSTÓW (routes/posts.js)
// =========================================================================

function decodeHtmlTitle(rawTitle) {
  return String(rawTitle || "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

function initSseStream(res) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
}

function sendSseEvent(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function saveUploadedPostImage(file, prefix = "postImage") {
  if (!file) return null;
  const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
  const ext = path.extname(file.originalname).toLowerCase();
  const finalImageName = `${prefix}-${uniqueSuffix}${ext}`;
  const targetPath = path.join(__dirname, "../public/uploads", finalImageName);
  await fsPromises.writeFile(targetPath, file.buffer);
  return "/uploads/" + finalImageName;
}

async function deleteOldPostImage(imageUrl) {
  if (!imageUrl) return;
  const oldImagePath = path.join(__dirname, "../public", imageUrl);
  const resolvedOldPath = path.resolve(oldImagePath);
  const allowedUploadDir = path.resolve(__dirname, "../public/uploads");
  if (!resolvedOldPath.startsWith(allowedUploadDir)) return;

  try {
    await fsPromises.unlink(resolvedOldPath);
  } catch (e) {
    if (e.code !== "ENOENT") {
      console.error("Błąd usuwania starego pliku posta:", e);
    }
  }
}

async function loadExistingImageAsset(imageUrl) {
  if (!imageUrl) return null;
  const resolvedImgPath = path.resolve(__dirname, "../public", imageUrl);
  const allowedUploadDir = path.resolve(__dirname, "../public/uploads");
  if (!resolvedImgPath.startsWith(allowedUploadDir)) return null;

  const mimeByExt = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
  };
  const ext = path.extname(resolvedImgPath).toLowerCase();
  if (!mimeByExt[ext]) return null;

  try {
    const imgBuffer = await fsPromises.readFile(resolvedImgPath);
    return { buffer: imgBuffer, mimetype: mimeByExt[ext] };
  } catch (readErr) {
    if (readErr.code !== "ENOENT") {
      console.error("Błąd odczytu istniejącej grafiki do audytu AI:", readErr);
    }
    return null;
  }
}

async function resolveParentPostContext(dbUser, parentPostId, requestedVisibility) {
  if (!parentPostId || !ObjectId.isValid(parentPostId)) {
    return {
      isReplyOrReport: false,
      isSelfContinuation: false,
      parentPostTitle: "Wpis bez tytułu",
      parentPostAuthorId: null,
      effectiveVisibility: requestedVisibility,
    };
  }

  const originalPost = await Post.findById(parentPostId);
  if (!originalPost) {
    return { errorStatus: 403, useAccessDenied: true };
  }

  if (originalPost.isAbuseReport) {
    return {
      errorStatus: 400,
      errorMessage:
        "Operacja niedozwolona: Nie można tworzyć artykułów polemicznych w odpowiedzi na zgłoszenie nadużycia.",
    };
  }

  const isSelfContinuation = String(originalPost.authorId) === String(dbUser._id);

  if (originalPost.visibility === "users" && !isSelfContinuation) {
    return {
      errorStatus: 403,
      errorMessage:
        "Operacja niedozwolona: Nie można tworzyć polemik w odpowiedzi na komunikaty i ogłoszenia systemowe.",
    };
  }

  const originalAuthor = await User.findById(originalPost.authorId);
  if (!hasPermission(dbUser, "user", "canReplyWithPost", originalAuthor)) {
    return {
      errorStatus: 403,
      errorMessage:
        "Publikacja zablokowana: Aktywna relacja blokowania uniemożliwia odpowiedź lub brak uprawnień dyskusyjnych.",
    };
  }

  let effectiveVisibility = requestedVisibility;
  if (!dbUser.isPublicAllowed && effectiveVisibility === "public") {
    effectiveVisibility = "restricted";
  }

  return {
    isReplyOrReport: true,
    isSelfContinuation,
    parentPostTitle: originalPost.title || "Wpis bez tytułu",
    parentPostAuthorId: originalPost.authorId,
    effectiveVisibility,
  };
}

// routes/posts.js -> zaktualizowana funkcja dispatchPostCreationSideEffects
async function dispatchPostCreationSideEffects(savedPost, dbUser, req, isSelfContinuation) {
  if (savedPost.visibility === "public" && !savedPost.isAbuseReport) {
    const { getAutoFactCheckSetting } = require("../tools/db");
    const isAutoFactCheckOn = await getAutoFactCheckSetting();

    if (isAutoFactCheckOn) {
      const scheduleRes = await scheduleFactCheckInBackground(savedPost, req, null).catch((err) => {
        console.error("[postCreate] Błąd uruchomienia fact-checkingu w tle:", err);
        return { started: false };
      });
      if (scheduleRes?.started) {
        savedPost.isFactCheckPending = true;
      }
    } else if (!savedPost.isModeratorLocked) {
      publishToAllSocials(savedPost, req).catch((err) =>
        console.error("[postCreate] Błąd publikacji w social media:", err),
      );
    }
  }

  if (savedPost.visibility === "editors") {
    mailer.sendNewEditorPostNotification(dbUser, savedPost, req);
  }

  if (savedPost.visibility === "users") {
    await createNotification({
      senderId: dbUser._id,
      recipientId: null,
      type: "announcement",
      postId: savedPost._id,
    });

    req.ws?.broadcastAnnouncement({
      senderName: dbUser.displayName,
      postId: savedPost._id.toString(),
      postTitle: savedPost.title || "Nowy komunikat",
    });
  }

  if (!savedPost.parentPostId || isSelfContinuation) return;

  const originalPost = await Post.findById(savedPost.parentPostId);
  if (!originalPost || String(originalPost.authorId) === String(dbUser._id)) {
    return;
  }

  if (savedPost.isAbuseReport) {
    await mailer.sendAbuseReportEmail(originalPost, savedPost, req);
    await createLog(
      req,
      "[SYSTEM MAIL] Zarejestrowano i przekazano zgłoszenie nadużycia.",
    );
    return;
  }

  const targetAuthorDoc = await User.findById(originalPost.authorId);
  if (!targetAuthorDoc || !targetAuthorDoc.email) return;

  originalPost.authorEmail = targetAuthorDoc.email;
  await mailer.sendReplyNotificationEmail(dbUser, req, originalPost, savedPost);
  await createNotification({
    senderId: dbUser._id,
    recipientId: originalPost.authorId,
    type: "reply_post",
    postId: savedPost._id,
  });

  req.ws?.sendNotification(originalPost.authorId, {
    notificationType: "reply_post",
    senderName: dbUser.displayName,
    postId: savedPost._id.toString(),
    postTitle: savedPost.title || "Nowa polemika",
  });
}

function renderCreatedPostCardHtml(savedPost, dbUser, parentMeta, req, res) {
  const renderPost = {
    _id: savedPost._id,
    title: savedPost.title,
    content: savedPost.content,
    visibility: savedPost.visibility,
    imageUrl: savedPost.imageUrl,
    createdAt: savedPost.createdAt,
    parentPostId: savedPost.parentPostId,
    parentPostTitle: parentMeta.parentPostTitle,
    parentPostAuthorId: parentMeta.parentPostAuthorId,
    isFactCheckPending: Boolean(savedPost.isFactCheckPending),
    likesCount: 0,
    viewsCount: 0,
    isLikedByMe: false,
    comments: [],
    author: dbUser.displayName,
    authorId: dbUser._id,
    authorDetails: {
      _id: dbUser._id,
      name: dbUser.displayName,
      avatarUrl: dbUser.avatarUrl || "/uploads/default-avatar.png",
      role: dbUser.role,
      hasFullAccess: dbUser.hasFullAccess,
    },
  };

  const { getProfileUrl, urlAliases, feedView } = res.locals;
  const isUserAdmin =
    typeof isAdminId === "function" ? isAdminId(dbUser._id) : false;
  const cardTemplate = feedView === "portal" ? "post-portal-card" : "post-card";

  return renderPartial(cardTemplate, {
    post: renderPost,
    csrfToken: req.csrfToken(),
    user: res.locals.user,
    userBlocks: (dbUser.blocks || []).map((id) => id.toString()),
    hasPermission,
    generatePostExcerpt,
    isAdmin: isUserAdmin,
    DEFAULT_ASSETS,
    getProfileUrl,
    urlAliases,
    SERVICE_NAME,
  });
}
