// routes/editors.js
const express = require("express");
const { ObjectId } = require("mongodb");
const { User, getScopedPosts, TopicOfTheDay, createLog } = require("../tools/db");
const { accessControl } = require("../tools/security");
const { AI_CONFIG } = require("../config");
const {validateId, aiActionLimiter} = require("../tools/validation");
const { renderMessage } = require("../tools/pug2html"); 
const { recordAiTokens } = require("../tools/analytics");
module.exports = express.Router()
  .use(accessControl)
  .use((req, res, next) =>
    req?.dbUser?.isEditor
      ? next()
      : res.status(403).send("Brak uprawnień"),
  )
  .get("/", getMain)
  .post("/topics/refresh", aiActionLimiter, postRefreshTopics)
  .use("/topics/:topicId", validateId("topicId"))
  .delete("/topics/:topicId", deleteTopic)
  .post("/topics/:topicId/generate-article", 
        aiActionLimiter, 
        postGenerateArticle
  )
  .use("/posts/:postId", validateId("postId"))
  .post("/posts/:postId/check", aiActionLimiter, postCheck)
  // .use("/factcheck-reports/:reportId", validateId("reportId"))
  // .delete("/factcheck-reports/:reportId", deleteFactCheckReport)

async function getMain(req, res) {
  try {
    const limit = 20;

    // Pobieramy pełny obiekt feedData (zawiera posts, totalPosts, hasMore, feedScope: "editors")
    const feedData = await getScopedPosts(req, {
      scope: "editors",
      limit,
    });

    const editorsList = await User.find({ role: "editor" })
      .select("name avatarUrl nickname alias")
      .sort({ name: 1 })
      .lean();

    const maxTopics = AI_CONFIG.MAX_TOPICS || 10;
    const dailyTopics = await TopicOfTheDay.find({})
      .sort({ importance: -1, fetchedAt: -1 })
      .limit(maxTopics)
      .lean();

    res.render("editors", {
      title: "Kolegium Redakcyjne (Wewnętrzne)",
      ...feedData,
      editorsList,
      dailyTopics,
      currentTab: "editors",
      defaultVisibility: "editors",
    });
  } catch (err) {
    console.error("Błąd ładowania pokoju redakcyjnego:", err);
    res.status(500).send("Wewnętrzny błąd serwera");
  }
}

// 3. ENDPOINT USUNIĘCIA NEWSU
async function deleteTopic(req, res) {
  try {
    const { topicId } = req.params;

    if (!ObjectId.isValid(topicId)) {
      return res.status(400).send("Nieprawidłowy identyfikator tematu.");
    }

    const deletedTopic = await TopicOfTheDay.findByIdAndDelete(topicId);

    if (!deletedTopic) {
      return res
        .status(404)
        .send("Nie odnaleziono podanego tematu w bazie danych.");
    }

    // Rejestracja zdarzenia w logach audytowych platformy
    await createLog(
      req,
      `[MODERACJA AI] Redaktor usunął ręcznie temat dnia z poziomu strefy edytorskiej: "${deletedTopic.title}"`
    );

    return res.sendStatus(200);
  } catch (err) {
    console.error("Błąd podczas usuwania tematu AI przez redaktora:", err);
    return res
      .status(500)
      .send("Wewnętrzny błąd serwera podczas usuwania zasobu.");
  }
}

async function postGenerateArticle(req, res){
  try {
    const { topicId } = req.params;
    const dbUser = req.dbUser;

    const topic = await TopicOfTheDay.findById(topicId);
    if (!topic) {
      return res.status(404).send("Nie odnaleziono podanego newsa w bazie danych.");
    }

    const PROVIDER = process.env.AI_PROVIDER || AI_CONFIG.DEFAULT_PROVIDER;
    let generatedContentHtml = "";

    const systemInstruction = `Działasz jako elitarny publicysta i dziennikarz śledczy agencji prasowej. 
    Na podstawie krótkiego streszczenia wiadomości masz stworzyć kompletny, głęboki, profesjonalny i analityczny artykuł prasowy w języku polskim.
    
    WYMOGI STRUKTURALNE (ZWRÓĆ CZYSTY HTML DO EDYTORA QUILL):
    - Artykuł musi zaczynać się od chwytliwego wstępu (zajawki) ujętego w znacznik <lead>...</lead>.
    - Dalsze rozwinięcie podziel na podsekcje z nagłówkami (używaj <h2> i <h3>) oraz merytoryczne podsumowanie w zwykłych akapitach <p>.
    - Używaj tagów <p>, <strong>, <em> dla wyróżnień oraz <blockquote> wyłącznie dla rzeczywistych lub przykładowych cytatów eksperckich (zawsze podając autora i źródło cytatu).
    - Tekst musi być rozbudowany, bogaty słownictwowo, obiektywny i brzmieć w 100% naturalnie (jak tekst z wiodących portali opinii).
    - Zwróć WYŁĄCZNIE kod HTML gotowy do wklejenia — nie owijaj go w znaczniki markdown \`\`\`html \`\`\`.`;

    const prompt = `Temat wydania: ${topic.title}\nKrótkie kalendarium/fakty: ${topic.summary}\n\nOpracuj ten temat w formie pełnowymiarowego, głębokiego artykułu publicystycznego.`;

    // 1. ODPYTANIE WYBRANEGO W CONFIG DOSTAWCY LLM (Zasada spójności architektury systemu)
   let generatedCostUsd = 0;
    if (PROVIDER.toLowerCase() === "gemini") {
      const { GoogleGenAI } = require("@google/genai");
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, apiVersion: "v1beta" });
      
      const response = await ai.models.generateContent({
        model: AI_CONFIG.GEMINI_MODEL,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: "medium" },
          systemInstruction: systemInstruction,
        }
      });
      generatedContentHtml = response.text;

      const meta = response.usageMetadata || {};
      generatedCostUsd = await recordAiTokens({
        input: meta.promptTokenCount || 0,
        output: meta.candidatesTokenCount || 0,
        thoughts: meta.thoughtsTokenCount || 0,
        total: meta.totalTokenCount || 0,
      });
    } else {
      const { OpenAI } = require("openai");
      const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
      
      const response = await openai.chat.completions.create({
        model: "gpt-4o-mini",
        messages: [
          { role: "system", content: systemInstruction },
          { role: "user", content: prompt }
        ]
      });
      generatedContentHtml = response.choices[0].message.content;
      // Dla OpenAI:
      const usage = response.usage || {};
      await recordAiTokens({
        input: usage.prompt_tokens || 0,
        output: usage.completion_tokens || 0,
        total: usage.total_tokens || 0,
      });
    }

    // Sanityzacja / Czyszczenie ewentualnych tagów markdown \`\`\`html dodanych przez model
    generatedContentHtml = generatedContentHtml
      .replace(/```html/gi, "")
      .replace(/```/g, "")
      .trim();

    // 2. TWORZENIE NOWEGO POSTA JAKO PRYWATNY SZKIC (DRAFT) DLA REDAKTORA
    const { Post } = require("../tools/db");
    const newPost = new Post({
      title: `[AI SZKIC] ${topic.title}`,
      author: dbUser.displayName,
      authorEmail: dbUser.email,
      authorId: dbUser._id,
      authorAvatar: dbUser.avatarUrl,
      content: generatedContentHtml,
      visibility: "private", // Bezwzględnie prywatny szkic do dalszej weryfikacji ludzkiej
      imageUrl: null,
      parentPostId: null,
    });

    const savedPost = await newPost.save();

    // Rejestracja audytu
    await createLog(
      req,
      `[AI KREATOR] Redaktor ${dbUser.name} wygenerował automatyczny szkic artykułu prasowego dla tematu: "${topic.title}" (Koszt: $${generatedCostUsd.toFixed(5)})`
    );

    return res.json({
      success: true,
      message: "Artykuł prasowy został pomyślnie wygenerowany przez sztuczną inteligencję i umieszczony jako prywatny szkic w Twoim profilu.",
      postId: savedPost._id
    });

  } catch (err) {
    console.error("Błąd podczas automatycznego generowania tekstu przez AI:", err);
    return res.status(500).send("Wewnętrzny błąd serwera podczas generowania treści.");
  }
}

// routes/editors.js -> Nowy asynchroniczny endpoint asysty dziennikarskiej

function escapeEditorHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatEditorFactCheckHtml(analysisResult) {
  const findings = Array.isArray(analysisResult?.findings)
    ? analysisResult.findings
    : [];

  const summaryText = escapeEditorHtml(
    analysisResult?.summary ||
      (analysisResult?.hasErrors
        ? "Wykryto rozbieżności faktograficzne w treści artykułu:"
        : "Weryfikacja pomyślna. Nie wykryto błędów faktograficznych."),
  );

  if (!analysisResult?.hasErrors || findings.length === 0) {
    return `<p style="margin: 0;">${summaryText}</p>`;
  }

  const listItems = findings
    .map((item) => {
      const cleanQuote = escapeEditorHtml(
        String(item.quote || "")
          .replace(/^[„"']+|[”"']+$/g, "")
          .trim(),
      );
      const cleanCorrection = escapeEditorHtml(
        String(item.correction || "").trim(),
      );
      return `<li style="margin-bottom: 10px; line-height: 1.55;"><strong>„${cleanQuote}”</strong> — ${cleanCorrection}</li>`;
    })
    .join("");

  return `<p style="margin: 0 0 10px 0;">${summaryText}</p><ul style="padding-left: 20px; margin: 0;">${listItems}</ul>`;
}

async function postCheck(req, res) {
  try {
    const { postId } = req.params;
    const { GoogleGenAI } = require("@google/genai");
    const { checkContentFacts } = require("../tools/validation");

    if (!ObjectId.isValid(postId)) {
      return res.status(400).send("Nieprawidłowy identyfikator artykułu.");
    }

    // Bezpieczeństwo: Pobieramy post przez getScopedPosts, aby upewnić się,
    // że redaktor ma prawo go widzieć w swojej bieżącej sesji
    const { posts } = await getScopedPosts(req, {
      scope: "single",
      targetPostId: postId,
      limit: 1,
    });

    if (!posts || posts.length === 0) {
      return res
        .status(403)
        .send(
          "Brak uprawnień: Nie możesz audytować artykułu, do którego nie masz dostępu.",
        );
    }

    const post = posts[0];

    // Inicjalizacja instancji AI Gemini
    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: "v1beta",
    });
    const factCheckAnalysis = await checkContentFacts(
      ai,
      post.title,
      post.content,
    );
    const costUsd = await recordAiTokens({
      input: factCheckAnalysis.meta.promptTokenCount || 0,
      output: factCheckAnalysis.meta.candidatesTokenCount || 0,
      thoughts: factCheckAnalysis.meta.thoughtsTokenCount || 0,
      total: factCheckAnalysis.meta.totalTokenCount || 0,
    });

    await createLog(
      req,
      `[ASYSTA REDAKTORSKA AI] Redaktor ${req.dbUser.name} wywołał fact-checking dla posta o ID: ${post._id} (autor: ${post.author}) | Koszt: $${costUsd.toFixed(5)}`,
    );

    // const formattedReportHtml = formatEditorFactCheckHtml(
    //   factCheckAnalysis.result,
    // );

    const compiledReportHtml = renderMessage("factCheckReport", {
      hasErrors: factCheckAnalysis.result.hasErrors,
      summary: factCheckAnalysis.result.summary,
      findings: factCheckAnalysis.result.findings,
    });

    return res.json({
      success: true,
      hasErrors: factCheckAnalysis.result.hasErrors,
      report: compiledReportHtml,
    });
  } catch (err) {
    console.error("Błąd potoku asysty redakcyjnej AI:", err);
    return res
      .status(500)
      .send("Wewnętrzny błąd serwera podczas analityki tekstu.");
  }
}

// async function deleteFactCheckReport(req, res) {
//   try {
//     const { reportId } = req.params;
//     const { Post, Notification } = require("../tools/db");
// 
//     const report = await Post.findById(reportId);
//     if (!report || !report.isFactCheckReport) {
//       return res.status(404).send("Nie odnaleziono raportu faktograficznego AI.");
//     }
// 
//     // Usuwamy powiązane powiadomienia oraz sam raport AI
//     await Notification.deleteMany({ postId: report._id });
//     await Post.findByIdAndDelete(report._id);
// 
//     await createLog(
//       req,
//       `[MODERACJA AI] Redaktor ${req.dbUser.name} usunął raport faktograficzny AI: "${report.title}" (ID: ${report._id})`,
//     );
// 
//     return res.sendStatus(200);
//   } catch (err) {
//     console.error("Błąd podczas usuwania raportu faktograficznego AI:", err);
//     return res
//       .status(500)
//       .send("Wewnętrzny błąd serwera podczas usuwania raportu AI.");
//   }
// }

async function postRefreshTopics(req, res) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // Wyłącza buforowanie strumienia w Nginx
  res.flushHeaders();

  const sendEvent = (payload) => {
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  // Co 5 sekund podtrzymujemy połączenie z Nginx, aby zapobiec 504 Gateway Time-out
  const keepAliveTimer = setInterval(() => {
    if (!res.writableEnded) {
      res.write(": ping\n\n");
    }
  }, 5000);

  try {
    const { fetchAndSaveDailyTopics } = require("../tools/aiNewsService");

    await createLog(
      req,
      `[MODERACJA AI] Użytkownik ${req.dbUser.name} zlecił ręczne wyczyszczenie i odświeżenie Przeglądu Dnia.`,
    );

    sendEvent({
      status: "progress",
      message:
        "Wyczyszczono stare wpisy. Trwa przeszukiwanie najnowszych wiadomości przez AI (może to potrwać do 60–90 s)...",
    });

    const result = await fetchAndSaveDailyTopics(true);

    clearInterval(keepAliveTimer);
    sendEvent({
      status: "success",
      count: result?.count || 0,
      message: `Przegląd dnia został zaktualizowany. Pobrano ${result?.count || 0} nowych wydarzeń.`,
    });
    return res.end();
  } catch (err) {
    clearInterval(keepAliveTimer);
    console.error("Błąd ręcznego odświeżania tematów AI:", err);
    sendEvent({
      status: "error",
      error: "Wewnętrzny błąd serwera podczas generowania nowego przeglądu dnia.",
    });
    return res.end();
  }
}
