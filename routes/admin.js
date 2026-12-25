// routes/admin.js
const express = require("express");
const { ObjectId } = require("mongodb");
const mailer = require("../tools/mailer");
const crypto = require("crypto");
const { 
  User, 
  Post, 
  SystemLog, 
  createLog, 
  getSocialShareSettings, 
  updateSocialShareSetting,
  getAutoFactCheckSetting,
  updateAutoFactCheckSetting,
  BannedIp,
  activeBannedIpsCount,
  countAuthorPublicLikes,
} = require("../tools/db");
const { adminControl, isAdminId } = require("../tools/security");
const { adminApprovalValidationRules, validateId } = require("../tools/validation");
const { deleteFromAllSocials } = require("../tools/socialPublisher");
const { renderPartial } = require("../tools/pug2html");
const { SERVICE_SOCIALS } =  require("../config");
const { getAnalyticsSummary } = require("../tools/analytics");


module.exports = express.Router()
  .use(adminControl)
  .get("/", main)
  .get("/logs/api", getLogsApi)
  .post("/socials/toggle", postToggleSocialShare)
  .post("/factcheck/toggle", postToggleAutoFactCheck)
  .delete("/banned-ips/:banId", validateId("banId"), deleteBannedIp)
  .delete("/factcheck-reports/:reportId", validateId("reportId"), deleteFactCheckReport)

  .use("/:dummy/:postId", validateId("postId"))
  .post("/posts/:postId/unlock", postUnlockModeratorFlag)

  .use("/:dummy/:userId", validateId("userId"))
  .post(
    "/verify-user/:userId/approve",
    adminApprovalValidationRules,
    postAdminApproveUser,
  )
  .post("/verify-user/:userId/reject", postAdminRejectUser)
  .post("/users/:userId/promote", postPromoteToEditor)
  .post("/users/:userId/demote", postDemoteFromEditor)
  .post("/users/:userId/suspend", postSuspendUser)
  .post("/users/:userId/unsuspend", postUnsuspendUser)

  .use("/:reportId", validateId("reportId"))
  .post("/:reportId/accept", postAcceptAbuseReport)
  .post("/:reportId/reject", postRejectAbuseReport);

  // Pomocnicza funkcja formatująca wpis logu prasowego
function mapLogDocument(log) {
  const ip = log.ipAddress ? log.ipAddress.trim() : "127.0.0.1";
  let displayUser = log.fallbackName || "Gość";

  if (log.userId) {
    const currentName = log.userId.name || "Użytkownik";
    const shortId = String(log.userId._id).substring(18);
    displayUser = `${currentName} (${shortId})`;
  }

  return {
    createdAt: log.createdAt,
    userId: log.userId,
    userDisplayName: displayUser,
    ipAddress: ip,
    action: log.action,
  };
}

async function main(req, res) {
  try {
    const mongoose = require("mongoose");
    const { getAnalyticsSummary } = require("../tools/analytics");

    const reports = await Post.find({ isAbuseReport: true })
      .sort({ createdAt: -1 })
      .populate("authorId", "name avatarUrl")
      .populate("parentPostId", "title visibility isModeratorLocked")
      .lean();

    const pendingUsers = await User.find({
      verificationTransferStatus: "processing",
    }).lean();

    const socialSettings = await getSocialShareSettings();

    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const logs = await SystemLog.find({
      createdAt: { $gte: twentyFourHoursAgo },
    })
      .sort({ createdAt: -1 })
      .populate("userId")
      .lean();

    const formattedLogs = logs.map(mapLogDocument);

    const rawUsersStats = await User.aggregate([
      {
        $lookup: {
          from: "posts",
          localField: "_id",
          foreignField: "authorId",
          as: "userPosts",
        },
      },
      {
        $project: {
          name: 1,
          email: 1,
          alias: 1,
          role: 1,
          suspendedUntil: 1, 
          suspensionReason: 1,
          aiBlockedSafetyCount: { $ifNull: ["$aiBlockedSafetyCount", 0] },
          aiBlockedFactCheckCount: { $ifNull: ["$aiBlockedFactCheckCount", 0] },
          publicCount: {
            $size: {
              $filter: {
                input: "$userPosts",
                as: "p",
                cond: {
                  $and: [
                    { $eq: ["$$p.visibility", "public"] },
                    { $ne: ["$$p.isAbuseReport", true] },
                  ],
                },
              },
            },
          },
          restrictedCount: {
            $size: {
              $filter: {
                input: "$userPosts",
                as: "p",
                cond: { $eq: ["$$p.visibility", "restricted"] },
              },
            },
          },
          privateCount: {
            $size: {
              $filter: {
                input: "$userPosts",
                as: "p",
                cond: { $eq: ["$$p.visibility", "private"] },
              },
            },
          },
        },
      },
      { $sort: { name: 1 } },
    ]);

    const usersStats = await Promise.all(
      rawUsersStats.map(async (u) => ({
        ...u,
        totalStars: await countAuthorPublicLikes(u._id),
      })),
    );

    // 1. Statystyki dziennych odwiedzin (w tym dzisiejsze)
    const analytics = await getAnalyticsSummary(30);

    // 2. Liczba aktualnie otwartych sesji w MongoDB (connect-mongo)
    let activeSessionsCount = 0;
    try {
      const sessionsColl = mongoose.connection.collection("sessions");
      activeSessionsCount = await sessionsColl.countDocuments({
        expires: { $gt: new Date() },
        session: { $regex: '"user"' },
      });
    } catch (sessErr) {
      console.error("[ADMIN] Błąd zliczania sesji:", sessErr.message);
    }

    // 3. Rozbicie postów na obszary widoczności (bez zgłoszeń nadużyć i raportów AI)
    const postsBreakdownAgg = await Post.aggregate([
      {
        $match: {
          isAbuseReport: { $ne: true },
          isFactCheckReport: { $ne: true },
        },
      },
      {
        $group: {
          _id: "$visibility",
          count: { $sum: 1 },
        },
      },
    ]);

    const postsStats = {
      total: 0,
      public: 0,
      restricted: 0,
      private: 0,
      editors: 0,
      users: 0,
    };

    for (const item of postsBreakdownAgg) {
      if (item._id && Object.prototype.hasOwnProperty.call(postsStats, item._id)) {
        postsStats[item._id] = item.count;
        postsStats.total += item.count;
      }
    }

    // 4. Lista aktualnie zbanowanych adresów IP (automatycznie czyszczona przez indeks TTL)
    let bannedIpsList = [];
    try {
      bannedIpsList = await BannedIp.find({}).sort({ createdAt: -1 }).lean();
    } catch (banErr) {
      console.error("[ADMIN] Błąd pobierania zbanowanych IP:", banErr.message);
    }

    const serverStatus = {
      totalUsers: usersStats.length,
      activeSessions: activeSessionsCount,
      activeBannedIps: bannedIpsList.length,
      posts: postsStats,
      today: analytics.todayStats,
    };

    const autoFactCheckEnabled = await getAutoFactCheckSetting();

    res.render("admin", {
      title: "Panel Zarządzania Systemem",
      reports: reports || [],
      pendingUsers: pendingUsers || [],
      logs: formattedLogs || [],
      systemUsers: usersStats || [],
      bannedIps: bannedIpsList,
      currentTab: "admin",
      queryError: req.query.error || null,
      queryMsg: req.query.msg || null,
      customMsg: req.query.customMsg || null,
      SERVICE_SOCIALS,
      socialSettings,
      analytics,
      serverStatus,
      autoFactCheckEnabled,
    });
  } catch (err) {
    console.error(err);
    res.status(500).send("Błąd serwera.");
  }
}

// Handler asynchronicznego API filtrujący po dacie (wybrany dzień od 00:00:00 do 23:59:59)
async function getLogsApi(req, res) {
  try {
    const { date } = req.query;
    if (!date) return res.status(400).send("Brak parametru daty.");

    const startOfDay = new Date(date);
    startOfDay.setHours(0, 0, 0, 0);

    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);

    const logs = await SystemLog.find({
      createdAt: { $gte: startOfDay, $lte: endOfDay },
    })
      .sort({ createdAt: -1 })
      .populate("userId")
      .lean();

    const formattedLogs = logs.map(mapLogDocument);

    // Renderujemy partial i odsyłamy czysty kod HTML w formacie JSON
    try {
      const html = renderPartial("admin-logs-rows", { logs: formattedLogs });
      return res.json({ success: true, count: formattedLogs.length, html });
    } catch (err) {
      return res.status(500).send("Błąd generowania wierszy tabeli.");
    }
  } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Błąd serwera API logów." });
      }
}

async function postAcceptAbuseReport(req, res) {
  try {
    const { reportId } = req.params;

    const reportPost = await Post.findById(reportId);
    if (!reportPost || !reportPost.isAbuseReport || !reportPost.parentPostId) {
      return res
        .status(404)
        .send("Nie odnaleziono poprawnego zgłoszenia nadużycia.");
    }

    const threeDaysInMs = 3 * 24 * 60 * 60 * 1000;
    const timeElapsed = Date.now() - new Date(reportPost.createdAt).getTime();
    if (timeElapsed < threeDaysInMs) {
      return res
        .status(400)
        .send(
          "Blokada: Nie można podjąć decyzji przed upływem 3 dni od zgłoszenia (czas na obronę autora).",
        );
    }

    const originalPost = await Post.findById(reportPost.parentPostId);
    if (originalPost) {
      if (
          originalPost.fbPostId ||
          originalPost.fediPostId ||
          originalPost.bskyPostUri ||
          originalPost.xPostId
        ) {
        await deleteFromAllSocials(originalPost, req);
        originalPost.fbPostId = null;
        originalPost.fediPostId = null;
        originalPost.bskyPostUri = null;
        originalPost.xPostId = null;
      }
      originalPost.visibility = "restricted";
      originalPost.isModeratorLocked = true;
      await originalPost.save();
      await createLog(req, `[MODERACJA] Zaakceptowano zgłoszenie nadużycia.`);

      // Wywołanie poprawionego mailera z nową logiką dynamicznych adresów e-mail
      await mailer.sendAbuseReportAcceptedEmails(originalPost, reportPost);
    }

    // Usuwamy zgłoszenie nadużycia z rejestru (zostało pomyślnie rozpatrzone)
    await Post.findByIdAndDelete(reportPost._id);
    return res.sendStatus(200);
  } catch (err) {
    console.error("Błąd podczas akceptacji zgłoszenia przez moderatora:", err);
    return res.status(500).send("Wewnętrzny błąd serwera moderacji.");
  }
}

async function postRejectAbuseReport(req, res) {
  try {
    const { reportId } = req.params;

    const reportPost = await Post.findById(reportId);
    if (!reportPost || !reportPost.isAbuseReport || !reportPost.parentPostId) {
      return res.status(404).send("Nie odnaleziono zgłoszenia.");
    }

    const threeDaysInMs = 3 * 24 * 60 * 60 * 1000;
    const timeElapsed = Date.now() - new Date(reportPost.createdAt).getTime();
    if (timeElapsed < threeDaysInMs) {
      return res
        .status(400)
        .send(
          "Blokada: Nie można podjąć decyzji przed upływem 3 dni od zgłoszenia (czas na obronę autora).",
        );
    }

    const originalPost = await Post.findById(reportPost.parentPostId);

    // POPRAWKA: Zamiast chaotycznego kodu bezpośrednio w kontrolerze,
    // wywołujemy zunifikowaną metodę z modułu mailera
    await mailer.sendAbuseReportRejectedEmails(originalPost, reportPost);

    // Usuwamy zgłoszenie nadużycia z rejestru jako niezasadne
    await Post.findByIdAndDelete(reportPost._id);
    await createLog(
      req,
      `[MODERACJA] Odrzucono zgłoszenie nadużycia o ID: ${reportPost._id}. Post oryginalny oczyszczony z zarzutów.`,
    );

    return res.sendStatus(200);
  } catch (err) {
    console.error("Błąd podczas odrzucania zgłoszenia przez moderatora:", err);
    return res.status(500).send("Błąd serwera moderacji.");
  }
}

// HANDLER: COFANIE BLOKADY MODERATORSKIEJ POSTA (ZDJĘCIE BLOKADY WIDOCZNOŚCI)
async function postUnlockModeratorFlag(req, res) {
  try {
    const { postId } = req.params;

    const post = await Post.findById(postId);
    if (!post) return res.status(404).send("Nie odnaleziono wpisu.");

    if (!post.isModeratorLocked) {
      return res
        .status(400)
        .send("Ten post nie posiada nałożonej blokady moderatorskiej.");
    }

    // 1. Zdejmujemy flagę blokady moderatorskiej
    post.isModeratorLocked = false;
    await post.save();

    // 2. KRYTYCZNA POPRAWKA: Informujemy autora mailowo, korzystając z czystej metody modułu mailer (Zasada DRY)
    await mailer.sendPostUnlockedNotificationEmail(post);

    await createLog(
      req,
      `[MODERACJA] Zdjęto blokadę moderatorską z posta o ID: ${post._id}. Autor odzyskał uprawnienia upubliczniania.`,
    );
    return res.sendStatus(200);
  } catch (err) {
    console.error("Błąd podczas zdejmowania blokady posta:", err);
    return res.status(500).send("Błąd podczas zdejmowania blokady.");
  }
}

async function postAdminApproveUser(req, res) {
  const { userId } = req.params;

  // KRYTYCZNA POPRAWKA: Ręcznie usuwamy wszystkie spacje z req.body.bankAccount
  // ZANIM express-validator w ogóle go dotknie i zacznie walidować.
  if (req.body && req.body.bankAccount) {
    req.body.bankAccount = String(req.body.bankAccount).replace(/\s+/g, "");
  }

  // Pobranie i obsługa błędów walidacji matematycznej numeru konta
  const { validationResult } = require("express-validator");
  const errors = validationResult(req);

  if (!errors.isEmpty()) {
    const errorMsg = errors
      .array()
      .map((e) => e.msg)
      .join(" ");

    return res.status(400).send(errorMsg);
  }

  const { bankAccount } = req.body;

  try {
    const cleanAccount = bankAccount;

    // Generujemy nieodwracalny, bezpieczny skrót SHA-256
    const hashedAccount = crypto
      .createHash("sha256")
      .update(cleanAccount)
      .digest("hex");

    // Sprawdzenie unikalności skrótu w bazie danych MongoDB
    const duplicateExists = await User.findOne({
      verificationBankAccount: hashedAccount,
      verificationTransferStatus: "approved",
    });

    if (duplicateExists) {
      return res
        .status(400)
        .send(
          "Blokada: To konto bankowe było już użyte i przypisane do innego profilu!",
        );
    }

    const targetUser = await User.findById(userId);
    if (!targetUser)
      return res.status(404).send("Nie odnaleziono użytkownika.");

    targetUser.verificationBankAccount = hashedAccount;
    targetUser.verificationTransferStatus = "approved";
    targetUser.isVerified = true;
    await targetUser.save();

    await createLog(
      req,
      `[ADMIN - WERYFIKACJA] Zweryfikowano pomyślnie profil: ${targetUser.displayName}`,
    );
    await mailer.sendVerificationSuccessEmail(targetUser);

    return res.redirect("/admin?msg=user_approved");
  } catch (err) {
    console.error(err);
    return res.status(500).send("Wewnętrzny błąd serwera.");
  }
}

async function postAdminRejectUser(req, res) {
  const { userId } = req.params;
  const { adminComment } = req.body; // Opcjonalny komentarz wpisany przez Admina w formularzu

  try {
    const targetUser = await User.findById(userId);
    if (!targetUser)
      return res.status(404).send("Nie odnaleziono użytkownika.");

    // Odrzucenie i reset statusu do poprawek
    targetUser.verificationTransferStatus = "rejected";
    await targetUser.save();

    await createLog(
      req,
      `[ADMIN - ODZUCENIE WERYFIKACJI] Odrzucono weryfikację konta: ${targetUser.displayName}`,
    );

    // Wysyłka maila o przyczynie odrzucenia (wraz z komentarzem Admina)
    await mailer.sendVerificationRejectedEmail(targetUser, adminComment);

    return res.redirect("/admin?msg=user_rejected");
  } catch (err) {
    console.error(err);
    return res.status(500).send("Wewnętrzny błąd serwera.");
  }
}

async function postPromoteToEditor(req, res) {
  try {
    const { userId } = req.params;

    const user = await User.findById(userId);
    if (!user) return res.status(404).send("Nie odnaleziono użytkownika.");

    user.role = "editor";
    await user.save();
    await req.ws?.syncUserState(user._id);

    await createLog(req, `[KOLEGIUM REDAKCYJNE] Pomyślnie przegłosowano i zatwierdzono kandydaturę: ${user.name}`);
    
    // WYSYŁKA OFICJALNEGO POTWIERDZENIA DECYZJI KOLEGIUM
    await mailer.sendEditorApprovedByBoardEmail(user);

    // Dynamiczna detekcja: jeśli żądanie to AJAX/Fetch, zwracamy status 200, w innym wypadku tradycyjny redirect
    if (req.xhr || req.headers.accept?.includes("json") || req.headers["x-requested-with"] === "XMLHttpRequest") {
      return res.sendStatus(200);
    }

    return res.redirect("/admin?msg=role_updated");
  } catch (err) {
    console.error(err);
    return res.status(500).send("Błąd serwera.");
  }
}

async function postDemoteFromEditor(req, res) {
  try {
    const { userId } = req.params;

    const user = await User.findById(userId);
    if (!user) return res.status(404).send("Nie odnaleziono użytkownika.");

    user.role = "user";
    await user.save();
    await req.ws?.syncUserState(user._id);

    await createLog(req, `[ADMIN] Odebrano oficjalną rolę Redaktora użytkownikowi: ${user.name}`);
    
    // Dynamiczna detekcja typu żądania sieciowego
    if (req.xhr || req.headers.accept?.includes("json") || req.headers["x-requested-with"] === "XMLHttpRequest") {
      return res.sendStatus(200);
    }

    return res.redirect("/admin?msg=role_updated");
  } catch (err) {
    console.error(err);
    return res.status(500).send("Błąd serwera.");
  }
}

async function postToggleSocialShare(req, res) {
  try {
    const { platformId, enabled } = req.body;
    const isEnabled = enabled === true || enabled === "true" || enabled === "on";

    const updated = await updateSocialShareSetting(platformId, isEnabled);
    const platformObj = SERVICE_SOCIALS.find((s) => s.id === platformId);
    const platformName = platformObj ? platformObj.label : platformId;

    await createLog(
      req,
      `[ADMIN - SOCIAL MEDIA] ${isEnabled ? "Włączono" : "Wyłączono"} automatyczną publikację dla: ${platformName} (${platformId})`,
    );

    return res.json({ success: true, settings: updated });
  } catch (err) {
    console.error("Błąd zmiany ustawień social media:", err);
    return res.status(400).send(err.message || "Błąd zapisu ustawień.");
  }
}

async function deleteBannedIp(req, res) {
  try {
    const { banId } = req.params;
    const { unbanIpFromCache } = require("../tools/analytics");

    const deletedBan = await BannedIp.findByIdAndDelete(banId);
    if (!deletedBan) {
      return res.status(404).send("Nie odnaleziono aktywnej blokady dla tego rekordu.");
    }

    unbanIpFromCache(deletedBan.ip);

    await createLog(
      req,
      `[ADMIN - SECURITY] Zdjęto ręcznie blokadę IP: ${deletedBan.ip} (wcześniejszy powód: ${deletedBan.reason})`,
    );

    return res.json({ success: true, ip: deletedBan.ip });
  } catch (err) {
    console.error("Błąd podczas zdejmowania blokady IP:", err);
    return res.status(500).send("Wewnętrzny błąd serwera podczas odblokowywania IP.");
  }
}

async function postSuspendUser(req, res) {
  try {
    const { userId } = req.params;
    const { days, reason } = req.body;
    const durationDays = parseInt(days, 10);

    if (!durationDays || durationDays < 1 || durationDays > 365) {
      return res.status(400).send("Czas zawieszenia musi wynosić od 1 do 365 dni.");
    }

    const user = await User.findById(userId);
    if (!user) return res.status(404).send("Nie odnaleziono użytkownika.");
    if (isAdminId(user._id)) {
      return res.status(403).send("Nie można zawiesić administratora systemu.");
    }

    const untilDate = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000);
    user.suspendedUntil = untilDate;
    user.suspensionReason = String(reason || "Naruszenie postanowień Regulaminu").trim().slice(0, 300);
    await user.save();

    await createLog(
      req,
      `[ADMIN - ZAWIESZENIE] Zawieszono konto użytkownika ${user.name} na ${durationDays} dni (do ${untilDate.toLocaleString("pl-PL")}). Powód: ${user.suspensionReason}`,
    );
    await mailer.sendUserSuspendedEmail(
      user,
      durationDays,
      untilDate,
      user.suspensionReason,
    );
    return res.json({
      success: true,
      suspendedUntil: untilDate,
      formattedDate: untilDate.toLocaleString("pl-PL"),
    });
  } catch (err) {
    console.error("Błąd podczas zawieszania użytkownika:", err);
    return res.status(500).send("Błąd serwera.");
  }
}

async function postUnsuspendUser(req, res) {
  try {
    const { userId } = req.params;
    const user = await User.findById(userId);
    if (!user) return res.status(404).send("Nie odnaleziono użytkownika.");

    user.suspendedUntil = null;
    user.suspensionReason = null;
    await user.save();

    await createLog(
      req,
      `[ADMIN - ODBLOKOWANIE] Zdjęto przedterminowo zawieszenie konta: ${user.name}`,
    );

    return res.json({ success: true });
  } catch (err) {
    console.error("Błąd podczas zdejmowania zawieszenia:", err);
    return res.status(500).send("Błąd serwera.");
  }
}

// routes/admin.js -> nowy handler obsługujący przełącznik
async function postToggleAutoFactCheck(req, res) {
  try {
    const { enabled } = req.body;
    const isEnabled = enabled === true || enabled === "true" || enabled === "on";

    const updatedValue = await updateAutoFactCheckSetting(isEnabled);
    let clearedCount = 0;

    if (!updatedValue) {
      const resetResult = await Post.updateMany(
        { isFactCheckPending: true },
        { $set: { isFactCheckPending: false } },
      );
      clearedCount = resetResult.modifiedCount || 0;
    }

    await createLog(
      req,
      `[ADMIN - AI] ${updatedValue ? "Włączono" : "Wyłączono"} automatyczną weryfikację faktograficzną AI.${!updatedValue ? ` Wyczyszczono zawieszone procesy: ${clearedCount}.` : ""}`,
    );

    return res.json({
      success: true,
      enabled: updatedValue,
      clearedCount,
    });
  } catch (err) {
    console.error("Błąd zmiany ustawienia Auto Fact-Check:", err);
    return res.status(500).send("Błąd zapisu ustawienia weryfikacji AI.");
  }
}

// routes/admin.js -> nowa funkcja deleteFactCheckReport
async function deleteFactCheckReport(req, res) {
  try {
    const { reportId } = req.params;
    const { Notification } = require("../tools/db");
    const { publishToAllSocials } = require("../tools/socialPublisher");

    const report = await Post.findById(reportId);
    if (!report || !report.isFactCheckReport) {
      return res.status(404).send("Nie odnaleziono raportu faktograficznego AI.");
    }

    const parentPostId = report.parentPostId;

    // 1. Usuwamy powiązane powiadomienia oraz sam raport AI
    await Notification.deleteMany({ postId: report._id });
    await Post.findByIdAndDelete(report._id);

    await createLog(
      req,
      `[MODERACJA AI] Administrator ${req.dbUser.name} usunął raport faktograficzny AI: "${report.title}" (ID: ${report._id})`,
    );

    // 2. Jeśli artykuł nadrzędny istnieje, jest publiczny i nie ma blokady,
    // uruchamiamy publikację w mediach społecznościowych (publishToAllSocials pomija serwisy, gdzie post już jest)
    if (parentPostId) {
      const parentPost = await Post.findById(parentPostId);
      if (
        parentPost &&
        parentPost.visibility === "public" &&
        !parentPost.isAbuseReport &&
        !parentPost.isModeratorLocked
      ) {
        const postAuthor = await User.findById(parentPost.authorId);
        const publishReqContext = {
          ip: req.ip || "127.0.0.1",
          protocol: req.protocol,
          host: req.get("host"),
          get: (header) =>
            header.toLowerCase() === "host" ? req.get("host") : undefined,
          dbUser: postAuthor || req.dbUser,
        };

        publishToAllSocials(parentPost, publishReqContext).catch((err) =>
          console.error(
            "[deleteFactCheckReport] Błąd publikacji w mediach społecznościowych:",
            err,
          ),
        );
      }
    }

    return res.sendStatus(200);
  } catch (err) {
    console.error("Błąd podczas usuwania raportu faktograficznego AI:", err);
    return res
      .status(500)
      .send("Wewnętrzny błąd serwera podczas usuwania raportu AI.");
  }
}
