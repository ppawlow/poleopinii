// tools/db.js
const mongoose = require("mongoose");

const dbModules = Object.assign(
  {},
  require("./user"),
  require("./post"),
  require("./upload"),
  require("./systemLog"),
  require("./notification"),
  require("./topics"),
  require("./settings"),
  require("./analytics"),
);

mongoose
  .connect(process.env.MONGODB_URI || "mongodb://localhost:27017/test")
  .then(async () => {
    console.log("Połączono z bazą MongoDB z poziomu zintegrowanego modułu db.js");
    try {
      await dbModules.User.syncIndexes();
      await dbModules.Post.syncIndexes();
      await dbModules.DailyStats.syncIndexes();
      await dbModules.backfillDailyStatsFromLogs();
      await dbModules.BannedIp.syncIndexes();
            // Czyszczenie osieroconych blokad weryfikacji AI przerwanych przez restart serwera
      const resetResult = await dbModules.Post.updateMany(
        { isFactCheckPending: true },
        { $set: { isFactCheckPending: false } }
      );
      if (resetResult.modifiedCount > 0) {
        console.log(
          `[MONGODB] Odblokowano ${resetResult.modifiedCount} przerwanych weryfikacji faktograficznych AI.`
        );
      }

      console.log("[MONGODB] Indeksy kolekcji User i Post zsynchronizowane pomyślnie.");
    } catch (idxErr) {
      console.error("[MONGODB BŁĄD INDEKSÓW]: Nie udało się zbudować indeksów unikalnych:", idxErr.message);
    }
  })
  .catch((err) =>
    console.error("Krytyczny błąd połączenia z MongoDB w db.js:", err),
  );

module.exports = dbModules;
