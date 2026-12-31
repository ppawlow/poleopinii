const express = require("express");
const path = require("path");
const fsPromises = require("fs").promises;
const { renderPartial } = require("../tools/pug2html");

const {
  User,
  // Post,
  createLog,
  createNotification,
  getScopedPosts,
} = require("../tools/db");

const { accessControl } = require("../tools/security");

const { validateId } = require("../tools/validation");

module.exports = express
  .Router()
  // Dostep publiczny
  .get("/", getMain)
  .get("/search", getSearch)
  .get("/search/api", getSearchApi)
  .get("/topics", getTopics)
  .get("/regulamin", getTerms)
  .get("/polityka-prywatnosci", getPrivacy)
   .post("/analytics/hit", postAnalyticsHit)
  // Dostęp tylko dla zalogowanych
  .use(accessControl)
  .get("/following-feed", getFollowingFeed)
  .get("/events", getEvents)
  .get("/events/api", getEventsApi)
  .post("/follow/:id", validateId("id"), postFollow)
  .post("/block/:id", validateId("id"), postBlock);

/*    Handlers    */

// Wspólny helper dla lewego i prawego paska bocznego w widoku main.pug
async function getMainSidebarData(req) {
  const { Post, TopicOfTheDay } = require("../tools/db");
  const { AI_CONFIG } = require("../config");

  const userFollowingIds = req.dbUser?.following || [];

  // POPRAWKA: Pobieramy z bazy rzeczywiste pole "name" (zamiast wirtualnego "displayName")
  const followingProfiles = userFollowingIds.length
    ? await User.find({ _id: { $in: userFollowingIds } }).select(
        "name avatarUrl alias",
      )
    : [];

  const redakcjaUser = await User.findOne({ alias: "redakcja" })
    .select("_id")
    .lean();

  const helpPosts = redakcjaUser
    ? await Post.find({
        authorId: redakcjaUser._id,
        visibility: "public",
        isAbuseReport: { $ne: true },
        isFactCheckReport: { $ne: true },
      })
        .select("_id title content createdAt")
        .sort({ createdAt: -1 })
        .limit(10)
        .lean()
    : [];

  const maxTopics = AI_CONFIG.MAX_TOPICS || 5;
  const dailyTopics = await TopicOfTheDay.find({})
    .sort({ importance: -1, fetchedAt: -1 })
    .limit(maxTopics)
    .lean();

  const { getTopPopularPosts } = require("../tools/analytics");
  const popularPosts = await getTopPopularPosts(5, true);

  return {
    followingList: userFollowingIds.map((id) => id.toString()),
    followingProfiles,
    popularPosts,
    helpPosts,
    dailyTopics,
  };
}

// Strona główna
async function getMain(req, res) {
  try {
    const limit = 10;
    const [feedData, sidebarData] = await Promise.all([
      getScopedPosts(req, { scope: "home", limit }),
      getMainSidebarData(req),
    ]);
    res.render("main", {
      title: "Strona główna",
      ...feedData,
      ...sidebarData,
      currentTab: "main",
    });
  } catch (err) {
    console.error("Błąd ładowania strony głównej:", err);
    res.status(500).send("Błąd serwera");
  }
}

// Posty obserwowanych
async function getFollowingFeed(req, res) {
  try {
    const limit = 10;
    const [feedData, sidebarData] = await Promise.all([
      getScopedPosts(req, { scope: "following", limit }),
      getMainSidebarData(req),
    ]);
    res.render("main", {
      title: "Obserwowani",
      ...feedData,
      ...sidebarData,
      currentTab: "following",
    });
  } catch (err) {
    console.error("Błąd strumienia obserwowanych:", err);
    res.status(500).send("Błąd strumienia");
  }
}

// Obserwuj
async function postFollow(req, res) {
  try {
    const targetUserId = req.params.id;
    const dbUser = req.dbUser;
    const targetUser = await User.findById(targetUserId);

    if (dbUser.isSuspended) return res.status(403).json({ error: "Konto zawieszone." });
    
    if (!targetUser || !dbUser)
      return res.status(404).json({ error: "Nie znaleziono użytkownika" });

    const iBlockHim = dbUser.isBlocking(targetUser._id);
    const heBlocksMe = targetUser.isBlocking(dbUser._id);

    if (iBlockHim || heBlocksMe)
      return res.status(403).json({ error: "Blokada uniemożliwia operację." });

    const isFollowing = dbUser.isFollowing(targetUser._id);

    if (!isFollowing) {
      dbUser.following.push(targetUser._id);
      await createNotification({
        senderId: dbUser._id,
        recipientId: targetUser._id,
        type: "follow",
      });
    } else {
      dbUser.following.pull(targetUser._id);
    }

    await dbUser.save();
    await req.ws?.syncUserState(dbUser._id);

    return res.json({ success: true, isFollowing: !isFollowing });
  } catch (err) {
    return res.status(500).json({ error: "Błąd operacji follow" });
  }
}

async function postBlock(req, res) {
  try {
    const targetUserId = req.params.id;
    const dbUser = req.dbUser;
    const targetUser = await User.findById(targetUserId).select(
      "name email nickname blocks following",
    );

    if (!targetUser || !dbUser)
      return res.status(404).json({ error: "Nie znaleziono użytkownika" });

    const isBlocked = dbUser.isBlocking(targetUser._id);
    if (!isBlocked) {
      dbUser.blocks.push(targetUser._id);

      // 1. BEZWZGLĘDNE CZYSZCZENIE: Ja przestaję obserwować zablokowanego użytkownika
      dbUser.following.pull(targetUser._id);

      // 2. OBUSTRONNE CZYSZCZENIE: Zablokowany użytkownik również automatycznie przestaje obserwować mnie
      targetUser.following.pull(dbUser._id);
      await targetUser.save();

      await createLog(
        req,
        `Zablokowano użytkownika: ${targetUser.displayName}`,
      );
    } else {
      dbUser.blocks.pull(targetUser._id);
      await createLog(
        req,
        `Odblokowano użytkownika: ${targetUser.displayName}`,
      );
    }

    await dbUser.save();
    await req.ws?.syncUserState(dbUser._id);
    await req.ws?.syncUserState(targetUser._id);

    return res.json({ success: true, isBlocked: !isBlocked });
  } catch (err) {
    console.error("Błąd metody postBlock:", err);
    return res.status(500).json({ error: "Błąd operacji blokowania" });
  }
}

/// Wyszukiwanie tradycyjne (widok) z walidacją serwerową minimum 3 znaków
async function getSearch(req, res) {
  const query = req.query.q;

  try {
    const cleanQuery = query ? query.trim() : "";
    let results = [];

    // Jeśli zapytanie ma mniej niż 3 znaki, renderujemy widok pusty bez odpytywania bazy
    if (cleanQuery.length >= 3) {
      const escapedQuery = cleanQuery.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
      const searchRegex = new RegExp(escapedQuery, "i");
      const searchConditions = { name: searchRegex };

      results = await User.find(searchConditions)
        .select("name avatarUrl bio alias")
        .limit(20)
        .lean();
    }

    res.render("search", {
      title: "Szukaj...",
      results,
      currentTab: "search",
      query: cleanQuery,
    });
  } catch (err) {
    console.error("Błąd bezpiecznego wyszukiwania użytkowników:", err);
    res.status(500).send("Błąd wyszukiwania");
  }
}

// Wyszukiwanie asynchroniczne API z obsługą braku dopasowań oraz błędu HTTP 400
async function getSearchApi(req, res) {
  const query = req.query.q;
  try {
    const cleanQuery = query ? query.trim() : "";

    // Jeśli brak parametru, zwracamy pusty HTML
    if (cleanQuery.length === 0) return res.json({ html: "" });

    // Zabezpieczenie serwerowe: Odrzucenie prób zapytań krótszych niż 3 znaki
    if (cleanQuery.length < 3) {
      return res
        .status(400)
        .send("Fraza wyszukiwania musi składać się z co najmniej 3 znaków.");
    }

    const escapedQuery = cleanQuery.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
    const searchRegex = new RegExp(escapedQuery, "i");
    const searchConditions = { name: searchRegex };

    const rawResults = await User.find(searchConditions)
      .select("name avatarUrl bio alias")
      .limit(20)
      .lean();

    // NOWOŚĆ: Obsługa braku dopasowań dla wyszukiwania asynchronicznego (AJAX)
    if (rawResults.length === 0) {
      const noResultsHtml = `
        <div class="login-prompt" style="text-align: center; padding: 32px; background: #fff; border-radius: 8px; width: 100%;">
          <p style="color: #65676b; font-size: 15px; margin: 0;">Nie znaleziono użytkowników pasujących do kryteriów wyszukiwania dla frazy: "${cleanQuery.replace(/</g, "&lt;").replace(/>/g, "&gt;")}"</p>
        </div>
      `;
      return res.json({ html: noResultsHtml });
    }

    let finalHtml = "";
    for (const doc of rawResults) {
      const mappedUser = {
        _id: doc._id,
        name: doc.name,
        avatarUrl: doc.avatarUrl || "/uploads/default-avatar.png",
        bio:
          doc.bio ||
          "Ten użytkownik nie dodał jeszcze żadnych informacji o sobie.",
        profileUrl: doc.alias ? `/profile/${doc.alias}` : `/profile/${doc._id}`,
      };

      const htmlSnippet = renderPartial("search-result-card", { resultUser: mappedUser });
      finalHtml += htmlSnippet;
    }

    return res.json({ html: finalHtml });
  } catch (err) {
    console.error("Błąd bezpiecznego API wyszukiwania:", err);
    return res.status(500).json({ error: "Błąd wyszukiwania" });
  }
}

// Wspólny helper pobierający i formatujący zdarzenia konta oraz ogłoszenia systemowe z ostatnich 7 dni
async function fetchFormattedEvents(currentUserId) {
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const { Notification } = require("../tools/db");

  const events = await Notification.aggregate([
    {
      $match: {
        createdAt: { $gt: sevenDaysAgo },
        $or: [
          { recipientId: currentUserId },
          { type: "announcement" },
        ],
      },
    },
    { $sort: { createdAt: -1 } },
    { $limit: 50 },
    {
      $lookup: {
        from: "users",
        localField: "senderId",
        foreignField: "_id",
        as: "sender",
      },
    },
    { $unwind: "$sender" },
    {
      $lookup: {
        from: "posts",
        localField: "postId",
        foreignField: "_id",
        as: "post",
      },
    },
    { $unwind: { path: "$post", preserveNullAndEmptyArrays: true } },
  ]);

  return events
    .filter((ev) => ev.type === "follow" || ev.post !== null) // Pomijamy powiadomienia dla usuniętych w międzyczasie postów
    .map((ev) => {
      const senderName =
        ev.sender.nickname && ev.sender.nickname.trim().length > 0
          ? ev.sender.nickname.trim()
          : ev.sender.name;

      return {
        _id: ev._id,
        createdAt: ev.createdAt,
        senderId: ev.senderId,
        senderName,
        senderUrl: User.getProfileUrl(ev.sender),
        type: ev.type,
        postId: ev.postId,
        commentId: ev.commentId,
        postTitle: ev.post ? ev.post.title || "Wpis bez tytułu" : "Twój post",
      };
    });
}

async function getEvents(req, res) {
  try {
    const formattedEvents = await fetchFormattedEvents(req.dbUser._id);

    // Oznaczamy powiadomienia jako przeczytane i wygaszamy czerwoną kropkę
    req.dbUser.lastEventsSeenAt = new Date();
    await req.dbUser.save();
    res.locals.hasUnreadEvents = false;

    res.render("events", {
      title: "Twoje powiadomienia",
      events: formattedEvents,
      currentTab: "events",
    });
  } catch (err) {
    console.error("Błąd ładowania powiadomień osi czasu:", err);
    res.status(500).send("Błąd wczytywania zdarzeń konta.");
  }
}

async function getEventsApi(req, res) {
  try {
    const formattedEvents = await fetchFormattedEvents(req.dbUser._id);
    const eventsWithHtml = formattedEvents.map((evContext) => ({
      _id: evContext._id,
      html: renderPartial("event-row", { ev: evContext }),
    }));

    return res.json({ success: true, events: eventsWithHtml });
  } catch (err) {
    console.error("Błąd API powiadomień:", err);
    return res.status(500).json({ error: "Błąd wczytywania zdarzeń." });
  }
}

async function getTopics(req, res) {
  try {
    const { TopicOfTheDay } = require("../tools/db");
    const { AI_CONFIG } = require("../config");
    const maxTopics = AI_CONFIG.MAX_TOPICS || 5;

    // Pobieramy posortowane tematy z bazy danych
    const dailyTopics = await TopicOfTheDay.find({})
      .sort({ importance: -1, fetchedAt: -1 })
      .limit(maxTopics)
      .lean();

    res.render("daily-topics", {
      title: "Przegląd Wydarzeń - Tematy Dnia przez AI",
      dailyTopics: dailyTopics || [],
      currentTab: "topics",
    });
  } catch (err) {
    console.error("Błąd ładowania dedykowanego widoku tematów dnia:", err);
    res.status(500).send("Wewnętrzny błąd serwera.");
  }
}

// Pomocnicza funkcja pobierająca sformatowaną datę modyfikacji pliku widoku
async function getFileModificationDate(viewName) {
  try {
    // Ścieżka do pliku widoku (np. views/terms.pug)
    const filePath = path.join(__dirname, "../views", `${viewName}.pug`);
    const stats = await fsPromises.stat(filePath);

    // Formatowanie daty do polskiego standardu: dd miesiąc rrrr
    return stats.mtime.toLocaleDateString("pl-PL", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  } catch (err) {
    console.error(`Błąd odczytu daty pliku ${viewName}:`, err);
    // Zapasowy fallback na wypadek awarii odczytu pliku
    return new Date().toLocaleDateString("pl-PL");
  }
}

async function getTerms(req, res) {
  const lastUpdate = await getFileModificationDate("terms");
  res.render("terms", {
    title: "Regulamin platformy",
    lastUpdate, // Przekazanie dynamicznej daty do Pug
  });
}

async function getPrivacy(req, res) {
  const lastUpdate = await getFileModificationDate("privacy");
  res.render("privacy", {
    title: "Polityka prywatności",
    lastUpdate, // Przekazanie dynamicznej daty do Pug
  });
}

// routes/main.js (w sekcji dostępnej publicznie, przed .use(accessControl))
// routes/main.js
async function postAnalyticsHit(req, res) {
  try {
    const {
      recordConfirmedPageview,
      recordPostView,
    } = require("../tools/analytics");

    const pagePath = String(req.body?.path || "/");
    const isAccordionExpand = req.body?.event === "post_expand";

    // 1. Standardowe zliczenie odsłony strony (pomijamy przy samym rozwinięciu akordeonu)
    if (!isAccordionExpand) {
      await recordConfirmedPageview(req, pagePath);
    }

    // 2. Wyciągnięcie ID posta ze ścieżki "/posts/<24-hex>" lub bezpośrednio z req.body.postId
    let targetPostId = req.body?.postId || null;
    if (!targetPostId) {
      const postMatch = pagePath.match(/^\/posts\/([a-f0-9]{24})(?:\/|$)/i);
      if (postMatch) targetPostId = postMatch[1];
    }

    if (targetPostId) {
      await recordPostView(req, targetPostId);
    }

    return res.sendStatus(204);
  } catch (err) {
    return res.sendStatus(204);
  }
}

