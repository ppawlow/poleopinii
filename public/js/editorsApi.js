// public/js/editorsApi.js

/**
 * Asynchroniczne zlecenie wygenerowania profesjonalnego szkicu artykułu prasowego na bazie newsa AI
 */
window.generatePressArticleFromTopic = async function (topicId, buttonElement) {
  if (!topicId || !buttonElement) return;

  // Zabezpieczenie przed double-click
  if (buttonElement.dataset.loading === "true") return;
  buttonElement.dataset.loading = "true";

  const originalText = buttonElement.innerHTML;
  buttonElement.disabled = true;
  buttonElement.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Generowanie...';

  const csrfToken = document.querySelector('meta[name="csrf-token"]').getAttribute("content");
  
  // Pobieramy instancje globalnego loadera (SSE-compatible z modal.pug)
  const loadingModal = document.getElementById("custom-loading-modal");
  const loaderHeading = document.getElementById("loader-status-heading");
  const loaderText = document.getElementById("loader-status-text");

  if (loadingModal) {
    if (loaderHeading) loaderHeading.innerText = "🤖 Sztuczna Inteligencja pisze artykuł";
    if (loaderText) loaderText.innerText = "Trwa zaawansowana analiza wątku prasowego, formatowanie struktury tekstu dziennikarskiego oraz budowanie akapitów. Proszę nie zamykać strony...";
    loadingModal.style.display = "flex";
  }

  try {
    const response = await fetch(`/editors/topics/${topicId}/generate-article`, {
      method: "POST",
      headers: {
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest"
      }
    });

    if (response.ok) {
      const data = await response.json();
      if (data.success) {
        if (loadingModal) loadingModal.style.display = "none";
        
        // Wyświetlamy sukces i dajemy redaktorowi link do natychmiastowego przejścia do nowo powstałego szkicu
        await window.Alert(
          `<div style="text-align: left; line-height: 1.5;">
            <p style="color: #146c43; font-weight: bold; margin-bottom: 8px;">🟢 Szkic wygenerowany pomyślnie!</p>
            <p>${data.message}</p>
            <hr style="border:0; border-top:1px solid #dddfe2; margin:12px 0;">
            <p style="font-size:13px; color:#65676b;">Możesz go teraz sprawdzić, nanieść poprawki redakcyjne i uzupełnić w edytorze Quill na swoim profilu.</p>
           </div>`, 
          "Kolegium AI"
        );

        // Przekierowujemy redaktora bezpośrednio na jego oś czasu/profil z kotwicą do tego posta
        window.location.href = `/#post-${data.postId}`;
      }
    } else {
      if (loadingModal) loadingModal.style.display = "none";
      const errText = await response.text();
      window.Alert(`Nie udało się wygenerować artykułu: ${errText}`, "Błąd generatora");
    }
  } catch (err) {
    console.error("Błąd sieciowy potoku generowania tekstu:", err);
    if (loadingModal) loadingModal.style.display = "none";
    window.Alert("Wystąpił błąd połączenia z serwerem AI.", "Błąd sieci");
  } finally {
    buttonElement.dataset.loading = "false";
    buttonElement.disabled = false;
    buttonElement.innerHTML = originalText;
  }
};

/**
 * Asynchroniczne wywołanie odizolowanej weryfikacji faktograficznej dla wpisu autora (Asysta AI)
 * Zoptymalizowane pod kątem czytelności i przewijania długich raportów (WCAG / Mobile UX)
 */
window.executeEditorFactCheck = async function (postId, buttonElement) {
  if (!postId || !buttonElement) return;

  const csrfToken = document.querySelector('meta[name="csrf-token"]').getAttribute("content");
  const loadingModal = document.getElementById("custom-loading-modal");
  const loaderHeading = document.getElementById("loader-status-heading");
  const loaderText = document.getElementById("loader-status-text");

  // Konfiguracja loadera w tryb analityczny
  if (loadingModal) {
    if (loaderHeading) loaderHeading.innerText = "🔍 Trwa weryfikacja faktów (Asysta AI)";
    if (loaderText) loaderText.innerText = "Sztuczna inteligencja analizuje treść artykułu pod kątem poprawności danych historycznych, nazwisk oraz statystyk, weryfikując je w wyszukiwarki Google Search. Proszę czekać...";
    loadingModal.style.display = "flex";
  }

  try {
    const response = await fetch(`/editors/posts/${postId}/check`, {
      method: "POST",
      headers: {
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest"
      }
    });

    if (response.ok) {
      const data = await response.json();
      if (loadingModal) loadingModal.style.display = "none";

      // NOWOŚĆ: Ponieważ data.report zawiera skompilowany i ustrukturyzowany HTML, 
      // wstrzykujemy go bezpośrednio bez operacji string-buildera na froncie.
      await window.Alert(data.report, "📋 Raport Fact-Checking AI");
    } else {
      if (loadingModal) loadingModal.style.display = "none";
      const errText = await response.text();
      window.Alert(`Nie udało się przeprowadzić analizy: ${errText}`, "Błąd analityki");
    }
  } catch (err) {
    console.error("Błąd sieciowy asysty AI:", err);
    if (loadingModal) loadingModal.style.display = "none";
    window.Alert("Wystąpił błąd połączenia z serwerem analitycznym.", "Błąd sieci");
  }
};

/**
 * Asynchroniczne usuwanie tematu dnia przez uprawnionego Redaktora/Administratora
 */
window.executeAdminDeleteTopic = async function (topicId, topicTitle) {
  const confirmed = typeof window.Confirm === "function"
    ? await window.Confirm(`Czy na pewno chcesz usunąć temat dnia: "${topicTitle}"?`, "Usuwanie wiadomości AI")
    : confirm(`Czy chcesz usunąć temat: "${topicTitle}"?`);

  if (!confirmed) return;

  const csrfToken = document.querySelector('meta[name="csrf-token"]').getAttribute("content");

  try {
    const response = await fetch(`/editors/topics/${topicId}`, {
      method: "DELETE",
      headers: {
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest"
      }
    });

    if (response.ok) {
      const targetButton = document.querySelector(`button[onclick*="${topicId}"]`);
      const newsCard = targetButton ? targetButton.closest(".post-card") : null;

      if (newsCard) {
        newsCard.style.transition = "all 0.3s cubic-bezier(0.4, 0, 0.2, 1)";
        newsCard.style.opacity = "0";
        newsCard.style.transform = "scale(0.95)";
        
        setTimeout(() => {
          newsCard.remove();
          
          const accordionContainer = document.querySelector(".right-sidebar .accordion-container");
          if (accordionContainer && accordionContainer.children.length === 0) {
            accordionContainer.insertAdjacentHTML(
              "afterbegin",
              '<div class="no-posts" style="text-align: center; padding: 32px; color: #65676b; background: #fff; border-radius: 8px; font-size: 13px; border: 1px dashed var(--border-color);">⏳ Tematy zostały wyczyszczone.</div>'
            );
          }
        }, 300);
      } else {
        window.location.reload();
      }
    } else {
      const errText = await response.text();
      if (typeof window.Alert === "function") {
        window.Alert(`Nie udało się usunąć komunikatu: ${errText}`, "Błąd uprawnień");
      }
    }
  } catch (err) {
    console.error("Błąd sieciowy podczas usuwania komunikatu AI:", err);
    if (typeof window.Alert === "function") {
      window.Alert("Wystąpił błąd połączenia sieciowego podczas próby usunięcia zasobu.", "Błąd sieci");
    }
  }
};

/**
 * Osłona przed przypadkowym uruchomieniem weryfikacji faktograficznej AI (Ochrona kosztów tokenów)
 */
window.executeEditorFactCheckWithConfirm = async function (postId, buttonElement) {
  if (!postId || !buttonElement) return;

  // Wykorzystujemy systemowy uniwersalny modal Confirm (SPA-friendly)
  const message = "Uwaga: Ta operacja uruchamia zaawansowany proces weryfikacji danych z użyciem zasobów sztucznej inteligencji Gemini oraz silnika Google Search Grounding. Czy chcesz kontynuować analizę tego artykułu?";
  
  const confirmed = typeof window.Confirm === "function"
    ? await window.Confirm(message, "Uruchomić Fact-Checking AI?")
    : confirm(message);

  if (!confirmed) return; // Kliknięto "Anuluj" - zapytanie nie zostanie wysłane

  // Przekazujemy sterowanie do zaimplementowanej wcześniej metody analitycznej
  if (typeof window.executeEditorFactCheck === "function") {
    window.executeEditorFactCheck(postId, buttonElement);
  }
};

/**
 * Asynchroniczne usunięcie raportu faktograficznego AI przez Redaktora
 */
window.executeEditorDeleteFactCheckReport = async function (reportId) {
  if (!reportId) return;

  const message =
    "Czy na pewno chcesz trwale usunąć ten raport faktograficzny AI? Po jego usunięciu pod artykułem ponownie pojawi się przycisk umożliwiający zlecenie nowej weryfikacji.";

  const confirmed =
    typeof window.Confirm === "function"
      ? await window.Confirm(message, "Usuwanie raportu AI")
      : confirm(message);

  if (!confirmed) return;

  const csrfToken = document
    .querySelector('meta[name="csrf-token"]')
    .getAttribute("content");

  try {
    const response = await fetch(`/editors/factcheck-reports/${reportId}`, {
      method: "DELETE",
      headers: {
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
      },
    });

    if (response.ok) {
      if (typeof window.Alert === "function") {
        await window.Alert(
          "Raport faktograficzny AI został pomyślnie usunięty.",
          "Moderacja AI",
        );
      }
      window.location.reload();
    } else {
      const errText = await response.text();
      if (typeof window.Alert === "function") {
        window.Alert(
          `Nie udało się usunąć raportu: ${errText}`,
          "Błąd uprawnień",
        );
      }
    }
  } catch (err) {
    console.error("Błąd sieciowy podczas usuwania raportu AI:", err);
    if (typeof window.Alert === "function") {
      window.Alert(
        "Wystąpił błąd połączenia sieciowego podczas próby usunięcia raportu.",
        "Błąd sieci",
      );
    }
  }
};

/**
 * Ręczne wyczyszczenie wszystkich tematów dnia i ponowne wygenerowanie ich przez AI
 */
window.executeRefreshDailyTopics = async function (buttonElement) {
  if (buttonElement && buttonElement.dataset.loading === "true") return;

  const message =
    "Czy na pewno chcesz usunąć wszystkie dotychczasowe wydarzenia z Przeglądu Dnia i wygenerować nowe z ostatniej doby?";

  const confirmed =
    typeof window.Confirm === "function"
      ? await window.Confirm(message, "Odświeżanie Przeglądu Dnia AI")
      : confirm(message);

  if (!confirmed) return;

  if (buttonElement) {
    buttonElement.dataset.loading = "true";
    buttonElement.disabled = true;
  }

  const csrfToken = document
    .querySelector('meta[name="csrf-token"]')
    ?.getAttribute("content");

  const loadingModal = document.getElementById("custom-loading-modal");
  const loaderHeading = document.getElementById("loader-status-heading");
  const loaderText = document.getElementById("loader-status-text");

  if (loadingModal) {
    if (loaderHeading)
      loaderHeading.innerText = "🤖 Aktualizacja Przeglądu Dnia";
    if (loaderText)
      loaderText.innerText =
        "Trwa czyszczenie bazy oraz wyszukiwanie najświeższych wydarzeń z Polski i ze świata. Proszę nie zamykać strony...";
    loadingModal.style.display = "flex";
  }

  try {
    const response = await fetch("/editors/topics/refresh", {
      method: "POST",
      headers: {
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
      },
    });

    if (!response.ok) {
      if (loadingModal) loadingModal.style.display = "none";
      const rawErr = await response.text();
      const cleanErr =
        response.status === 504
          ? "Przekroczono czas oczekiwania serwera (504). Odśwież stronę za chwilę, aby sprawdzić czy zadania w tle zakończyły pracę."
          : rawErr.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);

      if (typeof window.Alert === "function") {
        await window.Alert(
          `Nie udało się odświeżyć wydarzeń: ${cleanErr}`,
          "Błąd aktualizacji",
        );
      }
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = JSON.parse(line.replace("data: ", "").trim());

        if (data.status === "progress" && loaderText && data.message) {
          loaderText.innerText = data.message;
        } else if (data.status === "error") {
          if (loadingModal) loadingModal.style.display = "none";
          if (typeof window.Alert === "function") {
            await window.Alert(
              `Nie udało się odświeżyć wydarzeń: ${data.error}`,
              "Błąd aktualizacji",
            );
          }
          return;
        } else if (data.status === "success") {
          if (loadingModal) loadingModal.style.display = "none";
          if (typeof window.Alert === "function") {
            await window.Alert(
              data.message || "Przegląd dnia został pomyślnie odświeżony.",
              "Aktualizacja AI",
            );
          }
          window.location.reload();
          return;
        }
      }
    }
  } catch (err) {
    if (loadingModal) loadingModal.style.display = "none";
    console.error("Błąd sieciowy podczas odświeżania tematów AI:", err);
    if (typeof window.Alert === "function") {
      await window.Alert(
        "Wystąpił błąd połączenia z serwerem podczas generowania newsów.",
        "Błąd sieci",
      );
    }
  } finally {
    if (buttonElement) {
      buttonElement.dataset.loading = "false";
      buttonElement.disabled = false;
    }
  }
};
