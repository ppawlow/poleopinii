const express = require("express");
const bcrypt = require("bcrypt");
const crypto = require("crypto");
const path = require("path");
const fsPromises = require("fs").promises;
const sharp = require("sharp");

const { SALT_ROUNDS, PASSWORD_REGEX,   OAUTH_CONFIG, isDevelopment } = require("../config");
const { User, createLog, canonicalizeEmail } = require("../tools/db");
const { isUser, isGuest } = require("../tools/security");
const {
  loginValidationRules,
  registerValidationRules,
  authLimiter,
  tokenGenerationLimiter,
  validationResult,
  setInitialPasswordValidationRules,
} = require("../tools/validation");

const mailer = require("../tools/mailer");

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";

const FB_DIALOG_URL = "https://www.facebook.com/v21.0/dialog/oauth";
const FB_TOKEN_URL = "https://graph.facebook.com/v21.0/oauth/access_token";
const FB_ME_URL = "https://graph.facebook.com/v21.0/me";

module.exports = express
  .Router()
  .get("/logout", isUser, getLogout)

  // Wspólny punkt wejścia GET i POST dla KAŻDEJ zmiany hasła za pomocą bezpiecznego linku
  .get("/set-password/:token", getSetPassword)
  .post(
    "/set-password/:token",
    authLimiter,
    setInitialPasswordValidationRules,
    postSetPassword,
  )
  
  .post("/forgot-password", tokenGenerationLimiter, postForgotPassword)
  
  // Dostępne tylko dla niezalogowanych
  .use(isGuest)
  .get("/login", getLogin)
  .get("/register", getRegister)
  .get("/forgot-password", getForgotPassword)
  .post("/login", authLimiter, loginValidationRules, postLogin)
  .post("/register", authLimiter, registerValidationRules, postRegister)
  // logowanie przez Google
  .get("/google", getGoogleAuth)
  .get("/google/callback", getGoogleCallback)
  // logowanie przez Facebook
  .get("/facebook", getFacebookAuth)
  .get("/facebook/callback", getFacebookCallback)
function getLogin(req, res) {
  res.render("login", {
    title: "Zaloguj się",
    error: req.query.error,
    msg: req.query.msg,
  });
}

function getLogout(req, res) {
  if (req.session) {
    req.session.destroy((err) => {
      if (err) console.error("Błąd podczas niszczenia sesji:", err);
      res.clearCookie("connect.sid", { path: "/" });
      res.redirect("/");
    });
  } else res.redirect("/");
}

function getRegister(req, res) {
  res.render("register", {
    title: "Utwórz nowe konto",
    error: req.query.error,
    msg: req.query.msg,
  });
}

async function postLogin(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.redirect("/auth/login?error=1");
  }

  // WERYFIKACJA reCAPTCHA
  const { verifyRecaptcha } = require("../tools/validation");
  const ip = req.ip || "127.0.0.1";
  const isHuman = await verifyRecaptcha(req.body.recaptchaToken, ip);
  if (!isHuman) {
    return res.redirect("/auth/login?error=1"); // Traktujemy bota jako błąd logowania
  }

  const { email, password } = req.body;
  try {
    const targetNormalizedEmail = canonicalizeEmail(email);
    const foundUser = await User.findOne({
      normalizedEmail: targetNormalizedEmail,
    });

    if (foundUser) {
      if (!foundUser.password) {
        return res.redirect("/auth/login?error=not_verified");
      }

      const match = await bcrypt.compare(password, foundUser.password);
      if (match) {
        return req.session.regenerate(async (err) => {
          if (err) return res.redirect("/auth/login?error=server");
          req.session.user = { id: foundUser._id };
          res.clearCookie("feedView", { path: "/" });
          await createLog(req, "Zalogowano pomyślnie", foundUser.email);
          return req.session.save(() => res.redirect("/"));
        });
      }
    }

    await createLog(
      req,
      `Nieudana próba logowania dla adresu: ${email}`,
      "System-Uwierzytelniania",
    );
    return res.redirect("/auth/login?error=1");
  } catch (err) {
    console.error("Krytyczny błąd podczas logowania użytkownika:", err);
    return res.redirect("/auth/login?error=server");
  }
}

// ETAP 1 REJESTRACJI: Rejestracja i wygenerowanie linku
// routes/auth.js - Uproszczenie postRegister przez db.addUser()

async function postRegister(req, res) {
  const { name, email, terms, privacy, recaptchaToken } = req.body;

  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    if (
      req.xhr ||
      (req.headers.accept && req.headers.accept.indexOf("json") > -1)
    ) {
      return res.status(400).send(
        errors
          .array()
          .map((e) => e.msg)
          .join(" "),
      );
    }
    return res.status(400).render("register", {
      title: "Utwórz nowe konto",
      error: "validation",
      customErrorMessage: errors
        .array()
        .map((e) => e.msg)
        .join(" "),
      formData: { name, email, terms: !!terms, privacy: !!privacy },
    });
  }

  // WERYFIKACJA reCAPTCHA
  const { verifyRecaptcha } = require("../tools/validation");
  const ip = req.ip || "127.0.0.1";
  const isHuman = await verifyRecaptcha(recaptchaToken, ip);
  if (!isHuman) {
    return res
      .status(403)
      .send(
        "Weryfikacja anty-botowa nieudana. Ruch zakwalifikowany jako automatyczny spam.",
      );
  }

  try {
    const { addUser } = require("../tools/db");
    const result = await addUser(name, email);

    if (result.error) {
      return res.status(400).json({ error: "exists" });
    }

    await createLog(
      req,
      `Zainicjowano rejestrację konta: ${result.email}`,
      result.email,
    );
    await mailer.sendVerificationEmail(result, req);
    await createLog(
      req,
      `[SYSTEM MAIL] Wysłano link aktywacyjny do: ${result.email}`,
      result.email,
    );

    return res.json({
      success: true,
      msg: "registered_check_email",
      email: result.email,
    });
  } catch (err) {
    console.error("Krytyczny błąd podczas rejestracji (postRegister):", err);
    return res.status(500).json({ error: "server" });
  }
}

// PROCEDURA ZAPOMNIANEGO HASŁA (POST) - routes/auth.js
async function postForgotPassword(req, res) {
  const { email, recaptchaToken } = req.body;
  const successRedirect = req.dbUser
    ? "/profile/settings?msg=email_pending"
    : "/auth/forgot-password?msg=sent";
  const errorRedirect = req.dbUser
    ? "/profile/settings?error=server"
    : "/auth/forgot-password?error=server";

  // WERYFIKACJA reCAPTCHA
  const { verifyRecaptcha } = require("../tools/validation");
  const ip = req.ip || "127.0.0.1";
  const isHuman = await verifyRecaptcha(recaptchaToken, ip);
  if (!isHuman) {
    return res.redirect(successRedirect);
  }

  try {
    // Jeśli użytkownik jest zalogowany, bierzemy jego pewny adres e-mail prosto z sesji/bazy
    const targetEmail = req.dbUser ? req.dbUser.email : email;

    if (!targetEmail || typeof targetEmail !== "string") {
      return res.redirect(successRedirect);
    }

    const targetNormalizedEmail = canonicalizeEmail(targetEmail);
    const user = await User.findOne({ normalizedEmail: targetNormalizedEmail });

    if (user) {
      user.token = 1;
      await user.save();
      await mailer.sendPasswordResetEmail(user, req);
    }

    return res.redirect(successRedirect);
  } catch (err) {
    console.error("Błąd podczas generowania linku resetu:", err);
    return res.redirect(errorRedirect);
  }
}

// ZUNIFIKOWANY FORMULARZ USTAWIANIA HASŁA (GET)
async function getSetPassword(req, res) {
  try {
    const user = await User.findOne({
      securityToken: req.params.token,
    });

    if (!user?.token) return res.redirect("/auth/login?error=invalid_token");

    // KRYTYCZNA POPRAWKA: Renderujemy plik views/reset-password.pug dla obu akcji
    res.render("reset-password", {
      title: "Ustaw hasło dostępu",
      token: req.params.token,
      error: req.query.error,
      isInitial: !user.isVerified, // Jeśli konto nie jest jeszcze zweryfikowane, to pierwsza rejestracja
    });
  } catch (err) {
    res.redirect("/auth/login?error=server");
  }
}

// routes/auth.js - Wspólny handler zapisu hasła (POST)
async function postSetPassword(req, res) {
  const { password, confirmPassword } = req.body;

  if (password !== confirmPassword) {
    return res.redirect(
      `/auth/set-password/${req.params.token}?error=mismatch`,
    );
  }

  if (!PASSWORD_REGEX.test(password)) {
    return res.redirect(
      `/auth/set-password/${req.params.token}?error=weak_password`,
    );
  }

  try {
    const user = await User.findOne({
      securityToken: req.params.token,
    });

    if (!user?.token) {
      if (user) await user.save();
      return res.redirect("/auth/login?error=invalid_token");
    }

    const wasInitialRegistration = !user.isVerified;

    user.password = await bcrypt.hash(password, SALT_ROUNDS);
    user.isVerified = true;

    user.token = null; // Czyszczenie i unieważnienie tokenu bezpieczeństwa
    await user.save();

    await createLog(
      req,
      "Hasło zostało pomyślnie zaktualizowane kluczem tokenu",
      user.email,
    );

    if (wasInitialRegistration) {
      // SCENARIUSZ A: Pierwsza rejestracja -> automatyczne logowanie i wejście na profil
      return req.session.regenerate((err) => {
        if (err) return res.redirect("/auth/login?error=server");
        req.session.user = { id: user._id };
        req.session.save(() => res.redirect("/profile/settings"));
      });
    } else {
      // SCENARIUSZ B: Reset zapomnianego hasła -> niszczenie starych sesji i powrót do logowania
      if (req.session) {
        return req.session.destroy((err) => {
          if (err)
            console.error(
              "Błąd podczas czyszczenia sesji przy resecie hasła:",
              err,
            );
          res.clearCookie("connect.sid", { path: "/" });
          return res.redirect("/auth/login?msg=verified");
        });
      } else {
        return res.redirect("/auth/login?msg=verified");
      }
    }
  } catch (err) {
    console.error("Błąd zapisu zunifikowanego hasła:", err);
    res.redirect("/auth/login?error=server");
  }
}

function getRegister(req, res) {
  res.render("register", {
    title: "Utwórz nowe konto",
    error: req.query.error,
    msg: req.query.msg,
  });
}

// NOWOŚĆ: Funkcja renderująca widok formularza odzyskiwania hasła
function getForgotPassword(req, res) {
  res.render("forgot-password", {
    title: "Odzyskiwanie hasła",
    error: req.query.error,
    msg: req.query.msg,
  });
}

function buildOAuthRedirectUri(req, callbackPath) {
  const host = req.get("host");
  const protocol = host && host.includes("localhost") ? "http" : "https";
  return `${protocol}://${host}${callbackPath}`;
}

// --- GOOGLE ---
function getGoogleAuth(req, res) {
  if (!OAUTH_CONFIG?.GOOGLE_ENABLED) {
  return res.redirect("/auth/login");
  }
  if (!process.env.GOOGLE_CLIENT_ID) {
    console.error("[GOOGLE OAUTH CONFIG ERROR]: Brak GOOGLE_CLIENT_ID w .env");
    return res.redirect("/auth/login?error=server");
  }
  const state = crypto.randomBytes(24).toString("hex");
  req.session.oauthState = state;

  const redirectUri = buildOAuthRedirectUri(req, "/auth/google/callback");
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  });

  req.session.save(() => {
    res.redirect(`${GOOGLE_AUTH_URL}?${params.toString()}`);
  });
}

async function getGoogleCallback(req, res) {
  if (!OAUTH_CONFIG?.GOOGLE_ENABLED) {
    return res.redirect("/auth/login");
  }

  const { code, state } = req.query;
  if (!code || !state || state !== req.session.oauthState) {
    return res.redirect("/auth/login?error=invalid_token");
  }
  delete req.session.oauthState;

  try {
    const redirectUri = buildOAuthRedirectUri(req, "/auth/google/callback");
    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
      }),
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) {
      console.error("[GOOGLE OAUTH TOKEN ERROR]:", tokenData);
      return res.redirect("/auth/login?error=server");
    }

    const profileRes = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const profile = await profileRes.json();

    return finalizeOAuthLogin(req, res, {
      email: profile.email,
      name: profile.name,
      pictureUrl: profile.picture,
      provider: "Google",
    });
  } catch (err) {
    console.error("Błąd logowania Google OAuth:", err);
    return res.redirect("/auth/login?error=server");
  }
}

async function getFacebookCallback(req, res) {
  if (!OAUTH_CONFIG?.FACEBOOK_ENABLED) {
    return res.redirect("/auth/login");
  }

  const { code, state } = req.query;
  if (!code || !state || state !== req.session.oauthState) {
    return res.redirect("/auth/login?error=invalid_token");
  }
  delete req.session.oauthState;

  try {
    const redirectUri = buildOAuthRedirectUri(req, "/auth/facebook/callback");
    const tokenParams = new URLSearchParams({
      client_id: process.env.FB_APP_ID,
      client_secret: process.env.FB_APP_SECRET,
      redirect_uri: redirectUri,
      code,
    });

    const tokenRes = await fetch(`${FB_TOKEN_URL}?${tokenParams.toString()}`);
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) {
      console.error("[FB OAUTH TOKEN ERROR]:", tokenData);
      return res.redirect("/auth/login?error=server");
    }

    const profileParams = new URLSearchParams({
      fields: "id,name,email,picture.type(large)",
      access_token: tokenData.access_token,
    });
    const profileRes = await fetch(`${FB_ME_URL}?${profileParams.toString()}`);
    const profile = await profileRes.json();
    if (!profile.id) {
      console.error("[FB OAUTH PROFILE ERROR]:", profile);
      return res.redirect("/auth/login?error=server");
    }

    const fbPictureUrl =
      profile.picture &&
      profile.picture.data &&
      !profile.picture.data.is_silhouette
        ? profile.picture.data.url
        : null;

    return finalizeOAuthLogin(req, res, {
      email: profile.email,
      name: profile.name,
      pictureUrl: fbPictureUrl,
      provider: "Facebook",
    });
  } catch (err) {
    console.error("Błąd logowania Facebook OAuth:", err);
    return res.redirect("/auth/login?error=server");
  }
}

// --- FACEBOOK ---
function getFacebookAuth(req, res) {
  if (!OAUTH_CONFIG?.FACEBOOK_ENABLED) {
    return res.redirect("/auth/login");
  }
  if (!process.env.FB_APP_ID) {
    console.error("[FB OAUTH CONFIG ERROR]: Brak FB_APP_ID w .env");
    return res.redirect("/auth/login?error=server");
  }
  const state = crypto.randomBytes(24).toString("hex");
  req.session.oauthState = state;

  const redirectUri = buildOAuthRedirectUri(req, "/auth/facebook/callback");
  const params = new URLSearchParams({
    client_id: process.env.FB_APP_ID,
    redirect_uri: redirectUri,
    state,
    scope: "email,public_profile",
  });

  req.session.save(() => {
    res.redirect(`${FB_DIALOG_URL}?${params.toString()}`);
  });
}


async function finalizeOAuthLogin(
  req,
  res,
  { email, name, pictureUrl, provider },
) {
  if (!email) {
    return res.redirect("/auth/login?error=oauth_no_email");
  }

  const targetNormalizedEmail = canonicalizeEmail(email);
  let user = await User.findOne({ normalizedEmail: targetNormalizedEmail });

  if (!user) {
    const randomPassword = crypto.randomBytes(32).toString("hex");
    const hashedPassword = await bcrypt.hash(randomPassword, SALT_ROUNDS);
    const safeName = (name || email.split("@")[0]).trim().slice(0, 70);
    const savedAvatarUrl = await downloadAndSaveOAuthAvatar(pictureUrl);

    user = await User.create({
      name: safeName,
      email: email.trim(),
      normalizedEmail: targetNormalizedEmail,
      password: hashedPassword,
      avatarUrl: savedAvatarUrl || "/uploads/default-avatar.png",
      isVerified: true,
      verificationTransferStatus: "pending_submission",
      allowPrivateEmails: false,
    });

    await createLog(
      req,
      `Utworzono konto przez ${provider}: ${user.email}`,
      user.email,
    );
  } else {
    let needsSave = false;

    if (!user.isVerified) {
      user.isVerified = true;
      needsSave = true;
    }

    // Jeśli użytkownik ma nadal domyślny awatar, uzupełniamy go zdjęciem z Google/Facebooka
    const hasDefaultAvatar =
      !user.avatarUrl || user.avatarUrl === "/uploads/default-avatar.png";
    if (hasDefaultAvatar && pictureUrl) {
      const savedAvatarUrl = await downloadAndSaveOAuthAvatar(pictureUrl);
      if (savedAvatarUrl) {
        user.avatarUrl = savedAvatarUrl;
        needsSave = true;
      }
    }

    if (needsSave) {
      await user.save();
    }

    await createLog(
      req,
      `Zalogowano pomyślnie przez ${provider}`,
      user.email,
    );
  }

  return req.session.regenerate((err) => {
    if (err) return res.redirect("/auth/login?error=server");
    req.session.user = { id: user._id };
    res.clearCookie("feedView", { path: "/" });
    return req.session.save(() => res.redirect("/"));
  });
}

// routes/auth.js -> helper pobierający obrazek z URL i zapisujący lokalnie w /public/uploads/avatars
async function downloadAndSaveOAuthAvatar(pictureUrl) {
  if (!pictureUrl || typeof pictureUrl !== "string") return null;

  try {
    const response = await fetch(pictureUrl, {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;

    const contentType = response.headers.get("content-type") || "";
    if (!contentType.startsWith("image/")) return null;

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Ochrona przed zbyt dużymi plikami (max 5 MB)
    if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) return null;

    const avatarsDir = path.join(__dirname, "../public/uploads/avatars");
    await fsPromises.mkdir(avatarsDir, { recursive: true });

    const fileName = `oauth-avatar-${Date.now()}-${Math.round(Math.random() * 1e9)}.webp`;
    const targetPath = path.join(avatarsDir, fileName);

    await sharp(buffer)
      .resize(256, 256, { fit: "cover" })
      .webp({ quality: 85 })
      .toFile(targetPath);

    return `/uploads/avatars/${fileName}`;
  } catch (err) {
    console.warn("[OAUTH AVATAR WARNING] Nie udało się pobrać awatara:", err.message);
    return null;
  }
}
