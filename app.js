// app.js
require("dotenv").config();

if (!process.env.SESSION_SECRET) {
  console.error(
    "BŁĄD KRYTYCZNY: Brak zdefiniowanej zmiennej SESSION_SECRET w pliku .env!",
  );
  process.exit(1);
}

const express = require("express");
const session = require("express-session");
const cookieParser = require("cookie-parser");
const csurf = require("csurf");
const helmet = require("helmet");
const { globalLimiter, adminScannerLimiter } = require("./tools/validation");
const { startNotification } = require("./tools/mailer");
const sanitize = require("express-mongo-sanitize").sanitize;
const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");

const MongoStore = require("connect-mongo").default;
const {
  hasPermission,
  isAdminId,
  getSubtreeFromRouter,
  userData,
  isLoggedIn,
} = require("./tools/security");

// Konfiguracja serwera
const {
  SERVICE_NAME,
  SERVICE_LOGO,
  RESERVED_ALIASES,
  DEFAULT_ASSETS,
  PORT,
  FAVICON,
  LOGOTYP,
  OG_DEFAULT_IMAGE,
  isDevelopment,
  DEFAULT_USER,
  RECAPTCHA_SITE_KEY,
  SHARE_PLATFORMS,
  SERVICE_SOCIALS,
  OAUTH_CONFIG,
  useRecaptcha,
  facebook_domain_verification,
} = require("./config");

// Narzędzia
const { User, Alias, createLog, createVerifiedUser } = require("./tools/db");
const { generatePostExcerpt } = require("./tools/excerptHelper");
const { attachWsMiddleware } = require("./tools/ws");

const pkg = require("./package.json");
const { trafficAnalyticsMiddleware } = require("./tools/analytics");

function getLastAppUpdateDate() {
  const formatOptions = {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Warsaw",
  };

  try {
    // 1. Próba odczytu daty i godziny ostatniego commita z Gita
    const gitIsoDate = execSync("git log -1 --format=%cI", {
      cwd: __dirname,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();

    if (gitIsoDate) {
      return new Date(gitIsoDate).toLocaleString("pl-PL", formatOptions);
    }
  } catch (e) {
    // Ignorujemy brak Gita na serwerze produkcyjnym
  }

  try {
    // 2. Fallback: data i godzina ostatniej modyfikacji pliku package.json na dysku
    const stats = fs.statSync(path.join(__dirname, "package.json"));
    return stats.mtime.toLocaleString("pl-PL", formatOptions);
  } catch (e) {
    return new Date().toLocaleString("pl-PL", formatOptions);
  }
}

const APP_INFO = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  author:
    typeof pkg.author === "object"
      ? pkg.author.name || JSON.stringify(pkg.author)
      : pkg.author,
  license: pkg.license,
  lastUpdated: getLastAppUpdateDate(),
};

const app = express();

app.set("trust proxy", 1);
app.set("view engine", "pug");
app.set("views", path.join(__dirname, "views"));

/*******************
 * MIDDLEWARES
 ******************/

// Mapa tras serwisu przekazywana przez referencję do zunifikowanego middleware statystyk i ochrony przed botami
const serviceMap = { GET: {}, POST: {} };
app.use(trafficAnalyticsMiddleware(serviceMap));

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),

        "script-src": [
          "'self'",
          "'unsafe-inline'",
          "https://fontawesome.com",
          "https://*.fontawesome.com",
          "https://datatables.net",
          "https://*.datatables.net",
          "https://*.googleapis.com",
          "https://cloudflare.com",
          "https://*.cloudflare.com",
        ],

        "script-src-elem": [
          "'self'",
          "'unsafe-inline'",
          "https://fontawesome.com",
          "https://*.fontawesome.com",
          "https://google.com",
          "https://*.google.com",
          "https://googleapis.com",
          "https://*.googleapis.com",
          "https://gstatic.com",
          "https://*.gstatic.com",
          "https://datatables.net",
          "https://*.datatables.net",
          "https://cloudflare.com",
          "https://*.cloudflare.com",
        ],

        "script-src-attr": ["'unsafe-inline'"],

        "connect-src": [
          "'self'",
          "http://localhost:*",
          "http://127.0.0.1:*",
          "ws://localhost:*",
          "ws://127.0.0.1:*",
          "wss://localhost:*",
          "wss://127.0.0.1:*",
          "https://fontawesome.com",
          "https://*.fontawesome.com",
        ],

        "style-src": [
          "'self'",
          "'unsafe-inline'",
          "https://fontawesome.com",
          "https://*.fontawesome.com",
          "https://googleapis.com",
          "https://google.com",
          "https://*.googleapis.com",
          "https://cloudflare.com",
          "https://*.cloudflare.com",
          "https://datatables.net",
          "https://*.datatables.net",
        ],

        "font-src": [
          "'self'",
          "data:",
          "https://fontawesome.com",
          "https://*.fontawesome.com",
          "https://gstatic.com",
          "https://*.gstatic.com",
        ],

        "img-src": [
          "'self'",
          "data:",
          "blob:",
          "https:",
          "https://*.gstatic.com",
          "https://google.com",
        ],

        "frame-src": [
          "'self'",
          "https://google.com",
          "https://*.google.com",
          "https://*.gstatic.com",
        ],
      },
    },
    crossOriginOpenerPolicy: isDevelopment ? false : { policy: "same-origin" },
    crossOriginResourcePolicy: { policy: "cross-origin" },
    hsts: false,
  }),
);

app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(express.json({ limit: "1mb" }));

app.use(express.static(path.join(__dirname, "public")));
app.use(cookieParser());

app.use(globalLimiter);
app.use("/admin", adminScannerLimiter);

app.use((req, res, next) => {
  if (req.body) sanitize(req.body, { allowDots: true });
  if (req.params) sanitize(req.params, { allowDots: true });
  next();
});

app.use(
  session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    store: MongoStore.create({
      mongoUrl: process.env.MONGODB_URI || "mongodb://localhost:27017/test",
      ttl: 14 * 24 * 60 * 60,
    }),
    cookie: {
      httpOnly: true,
      secure: isDevelopment ? false : true,
      sameSite: "lax",
      path: "/",
      maxAge: 14 * 24 * 60 * 60 * 1000,
    },
  }),
);

app.use(csurf({ cookie: true }));

app.use(async (req, res, next) => {
  const isUserAuthenticated = Boolean(req.session?.user?.id);
  const feedView = !isUserAuthenticated
    ? "portal"
    : req.cookies?.feedView === "portal"
      ? "portal"
      : "accordion";

  res.locals = {
    csrfToken: req.csrfToken(),
    windowOrigin: req.protocol + "://" + req.get("host"),
    currentUrl: req.originalUrl.split("?")[0],
    DEFAULT_ASSETS,
    SERVICE_NAME,
    APP_INFO,
    SERVICE_LOGO,
    FAVICON,
    LOGOTYP,
    OG_DEFAULT_IMAGE,
    hasPermission,
    generatePostExcerpt,
    RECAPTCHA_SITE_KEY,
    isDevelopment,
    useRecaptcha,
    facebook_domain_verification,
    feedView,
    SHARE_PLATFORMS,
    SERVICE_SOCIALS,
    OAUTH_CONFIG,
    getProfileUrl: User.getProfileUrl,
  };
  next();
});

app.use(userData);

app.use((err, req, res, next) => {
  if (err.code !== "EBADCSRFTOKEN") return next(err);
  res
    .status(403)
    .send(
      "Błąd bezpieczeństwa: Niepoprawny lub brakujący token CSRF. Odśwież stronę.",
    );
});

function setupEndpoints(app) {
  const { routeDir, routers } = require("./config");
  for (const k in routers) {
    const src = routers[k] || k;
    let routerInstance;
    if (/.*\.mjs/.test(src)) {
      routerInstance = require(`${routeDir}/${src}`).default;
    } else {
      routerInstance = require(`${routeDir}/${src}`);
    }
    app.use(k, routerInstance);
    for (const m in serviceMap) {
      serviceMap[m][k.slice(1)] = getSubtreeFromRouter(routerInstance, m);
    }
  }
}

app.use(attachWsMiddleware);

setupEndpoints(app);

const multer = require("multer");
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res
        .status(400)
        .send(
          "Błąd przesyłania: Plik jest zbyt duży. Maksymalny rozmiar to 5MB.",
        );
    }
    if (err.code === "LIMIT_UNEXPECTED_FILE") {
      return res
        .status(400)
        .send(
          "Błąd walidacji: Niedozwolony format pliku. Akceptowane są wyłącznie zdjęcia (JPG, PNG, GIF, WEBP).",
        );
    }
    return res.status(400).send(`Błąd przetwarzania pliku: ${err.message}`);
  }
  next(err);
});

// Eksportujemy skonfigurowaną aplikację Express
module.exports = app;
