const ADMINS = require("./admins");

module.exports = {
  SERVICE_NAME: "Pole Opinii",
  SERVICE_LOGO: "/logo.jpeg",
  LOGOTYP: "/logotyp.jpeg",
  FAVICON: "/logo.jpeg",
  OG_DEFAULT_IMAGE: "/banner.jpeg",
  
POST_VISIBILITY: ["public", "restricted", "private", "editors", "users"],

  routeDir: "./routes",

  routers: {
    "/admin": "admin",
    "/auth": "auth",
    "/verify": "verify",
    "/posts": "posts",
    "/profile": "profile",
    "/editors": "editors",
    "/": "main", //Zawsze na końcu!
  },

  RESERVED_ALIASES: [
    "administrator",
    "admin",
    "superuser",
    "ogloszenia",
    "gospodarka",
    "polityka",
    "kultura",
    "sport",
    "styl",
  ],

  DEFAULT_ASSETS: {
    uploads: "../public/uploads",
    avatar: "/default-avatar.png",
    cover: "/default-cover.png",
  },

  AUTHOR_RANKS: [
    { minLikes: 100, name: "⏳ Kandydat na redaktora", color: "#a855f7", bg: "#f3e8ff" },
    { minLikes: 50, name: "🔥 Wiodący Prym", color: "#bc2525", bg: "#fff3f3" },
    { minLikes: 20, name: "✍️ Doświadczony Publicysta", color: "#e5a93c", bg: "#fffbf0" },
    { minLikes: 5, name: "🌱 Aktywny Autor", color: "#42b72a", bg: "#f0fdf4" },
    { minLikes: 0, name: "🔰 Nowicjusz", color: "#65676b", bg: "#f0f2f5" },
  ],
  ADMINS,

  MAIN_ADMIN_EMAIL: `admin@poleopinii.pl`,

  SYSTEM_USERS: [
    {
      name: "Redakcja",
      email: process.env.DEFAULT_USER_EMAIL,
      avatarUrl: "/avatar.jpeg",
      coverUrl: "/cover.jpeg",
      alias: "redakcja",
      password: process.env.DEFAULT_USER_PASSWORD,
      role: "editor",
      allowPrivateEmails: true,
    },
    {
      name: "AIsystent",
      email: "aisystent@poleopinii.pl",
      avatarUrl: "/aiAvatar.jpeg",
      coverUrl: "/aiCover.svg",
      alias: "aisystent",
      password: require("crypto").randomBytes(32).toString("hex"),
      role: "user",
      allowPrivateEmails: false,
      bio:`Jestem autonomicznym profilem systemowym platformy PoleOpinii.pl realizującym zadania analityczne oraz audyt faktograficzny treści w czasie rzeczywistym, w oparciu o integrację techniczną z zewnętrznym interfejsem programistycznym (API) modeli językowych Gemini oraz silnika Google Search Grounding. Publikowane tutaj raporty mają charakter doradczy i pomocniczy. Jest to niezależne narzędzie publicystyczne platformy PoleOpinii.pl i nie jest ono w żaden sposób oficjalnie powiązane, sponsorowane, autoryzowane ani prowadzone przez firmę Google LLC ani jej podmioty zależne. Gemini oraz Google są zastrzeżonymi znakami towarowymi należącymi do Google LLC.`,
    }
  ],
  AI_CONFIG: {
    DEFAULT_PROVIDER: process.env.AI_PROVIDER || "gemini",
    GEMINI_MODEL: process.env.GEMINI_MODEL || "gemini-4-neon",
        PRICING: {
      INPUT_PER_1M: Number(process.env.AI_PRICE_INPUT_1M) || 3.0,
      OUTPUT_PER_1M: Number(process.env.AI_PRICE_OUTPUT_1M) || 15.0,
    },
    // Tryb i próg długości tekstu (w znakach) dla Etapu 1 (Triage / Ekstrakcja tez):
    // -1    = całkowite pominięcie Kroku 1 (od razu pełny Fact-Check z Google Search)
    //  0    = Krok 1 + ekstrakcja tez ZAWSZE aktywna
    // 2500  = Krok 1 zawsze, ekstrakcja tez od 2500 znaków (domyślnie)
    // 25000 = Krok 1 zawsze, bez ekstrakcji tez (pełny tekst w Etapie 2)
    FACTCHECK_EXTRACTION_MIN_CHARS:
      process.env.FACTCHECK_EXTRACTION_MIN_CHARS !== undefined
        ? Number(process.env.FACTCHECK_EXTRACTION_MIN_CHARS)
        : 2500,

    // Częstotliwość odpytywania w formacie CRON
    // Przykłady:
    // "0 4 * * *"     -> Codziennie o 04:00 rano 
    // "0 */4 * * *"   -> Co 4 godziny (od 0:00)
    CRON_SCHEDULE: "0 4,10,16,22 * * *",

    // Maksymalna liczba tematów zapisywanych w prawym panelu
    MAX_TOPICS: 10,
  },
  
  OAUTH_CONFIG: {
    GOOGLE_ENABLED: false,
    FACEBOOK_ENABLED: false,
  },
  
  // MATRYCA UPRAWNIEŃ W ZAKRESIE PUBLIKACJI
  POST_PERMISSIONS: {
    public: {
      VIEW:      () => true,
      CREATE:    (user) => user?.isPublicAllowed,
      LIKE:      (user) => user?.isPublicAllowed,
      COMMENT:   (user) => user?.isPublicAllowed,
      BYPASS_AI: (user) => user?.isEditor,
    },
    restricted: {
      VIEW: (user, post, author) => {
        if (!user || !post) return false;
        if (post.isOwnedBy(user)) return true;
        if (!author) return false;
        if (user.isBlocking(author._id) || author.isBlocking(user._id)) return false;
        return user.isFollowing(author._id);
      },
      CREATE:  (user) => Boolean(user && !user.isSuspended),
      LIKE:    (user) => Boolean(user && !user.isSuspended),
      COMMENT: (user) => Boolean(user && !user.isSuspended),
    },
    private: {
      VIEW:    (user, post) => Boolean(user && post && post.isOwnedBy(user)),
      CREATE:  (user) => Boolean(user),
      LIKE:    (user) => Boolean(user && !user.isSuspended),
      COMMENT: (user) => Boolean(user && !user.isSuspended),
    },
    editors: {
      VIEW:    (user) => Boolean(user?.isEditor && !user.isSuspended),
      CREATE:  (user) => Boolean(user?.isEditor && !user.isSuspended),
      LIKE:    (user) => Boolean(user?.isEditor && !user.isSuspended),
      COMMENT: (user) => Boolean(user?.isEditor && !user.isSuspended),
    },
    users: {
      VIEW:    (user) => Boolean(user),
      CREATE:  (user) => Boolean((user?.isEditor || user?.isAdmin) && !user.isSuspended),
      LIKE:    (user) => Boolean(user && !user.isSuspended),
      COMMENT: (user) => Boolean(user && !user.isSuspended),
    },
  },  
  PROTECTED_USER_DATA: `
     email
     normalizedEmail
     password
     newEmailPending
     securityToken
     securityTokenExpires
     passwordResetToken
     passwordResetExpires
     verificationBankAccount
     verificationTransferCode
     aiBlockedSafetyCount
     aiBlockedFactCheckCount
    `,

  // ===================================
  // MATRYCA UPRAWNIEŃ W RELACJACH
  // ===================================
  USER_PERMISSIONS: {
    canSendMail: (actingUser, targetUser) =>
      actingUser && targetUser &&
      actingUser.isPublicAllowed &&
      !actingUser.isBlocking(targetUser) &&
      !targetUser.isBlocking(actingUser),

    canReplyWithPost: (actingUser, targetUser) =>
      actingUser && targetUser && !actingUser.isSuspended &&
      (
        actingUser._id.equals(targetUser._id) ||
        (
          !actingUser.isBlocking(targetUser) &&
          !targetUser.isBlocking(actingUser) &&
          (actingUser.isPublicAllowed || targetUser.isFollowing(actingUser))
        )
      ),
  },
  PASSWORD_REGEX: /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z\d@$!%*?&]{8,}$/,

  BANK_TRANSFER_DATA: {
    name: "PoleOpinii.pl",
    bank: "Nest Bank",
    number: "78 2530 0008 2097 1091 9637 0001",
  },
  
    SHARE_PLATFORMS: [
    {
      id: "facebook",
      label: "Udostępnij na Facebooku",
      icon: "fa-brands fa-facebook",
      bgColor: "#1877f2",
      urlTemplate: "https://facebook.com/sharer/sharer.php?u={url}",
    },
    {
      id: "x",
      label: "Udostępnij na platformie X",
      icon: "fa-brands fa-x-twitter",
      bgColor: "#000000",
      urlTemplate: "https://twitter.com/intent/tweet?url={url}&text={title}",
    },
    {
      id: "linkedin",
      label: "Udostępnij na LinkedIn",
      icon: "fa-brands fa-linkedin",
      bgColor: "#0077b5",
      urlTemplate: "https://linkedin.com/sharing/share-offsite/?url={url}",
    },
  ],

    SERVICE_SOCIALS: [
    {
      id: "Facebook",
      label: "Obserwuj nas na Facebooku",
      icon: "fa-brands fa-facebook",
      color: "#1877f2",
      url: "https://facebook.com/poleopinii",
    },
    {
      id: "Bluesky",
      label: "Obserwuj nas na Bluesky",
      icon: "fa-brands fa-bluesky",
      color: "#0085ff",
      url: "https://bsky.app/profile/poleopinii.bsky.social",
    },
    {
      id: "X",
      label: "Obserwuj nas na X",
      icon: "fa-brands fa-x-twitter",
      color: "#000000",
      url: "https://x.com/poleopinii",
    },
    {
      id: "Mastodon",
      label: "Obserwuj nas w Fediversum (Mastodon)",
      icon: "fa-brands fa-mastodon",
      color: "#6364ff",
      url: "https://mastodon.social/@poleopinii",
    },

  ],

  PORT: 3000,
  SALT_ROUNDS: 12,
  facebook_domain_verification: process.env.FB_DOMAIN_VERIFICATION,
  useRecaptcha: process.env.USE_RECAPTCHA === "true",
  RECAPTCHA_SECRET_KEY: process.env.RECAPTCHA_SECRET_KEY,
  RECAPTCHA_SITE_KEY: process.env.RECAPTCHA_PUBLIC_KEY,
  isDevelopment: process.env.NODE_ENV === "development",
};
