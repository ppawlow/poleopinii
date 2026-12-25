// public/js/admin.js
// =========================================================================
// LOGIKA ASYNCHRONICZNA WYŁĄCZNIE DLA PANELU ADMINISTRATORA (MODERACJA)
// =========================================================================

/**
 * Pomocnik sprawdzający, czy w sekcji pozostały jeszcze jakieś zgłoszenia.
 * Jeśli usunięto ostatnie, wstrzykuje komunikat o pustym rejestrze.
 */
function checkEmptyAbuseReports() {
  const feedContainer = document.querySelector("main.feed");
  // Szukamy kontenera, który bezpośrednio grupuje karty (pierwszy div wewnątrz main.feed)
  const wrapper = feedContainer ? feedContainer.querySelector("div") : null;

  if (wrapper && wrapper.children.length === 0) {
    wrapper.insertAdjacentHTML(
      "afterbegin",
      '<div class="no-posts" style="text-align: center; padding: 32px; color: #65676b; background: #f0f2f5; border-radius: 6px;">Aktualnie brak zarejestrowanych zgłoszeń nadużyć w systemie.</div>',
    );
  }
}

window.acceptAbuseReport = async function (reportId) {
  const confirmed =
    typeof window.Confirm === "function"
      ? await window.Confirm(
          "Czy na pewno chcesz uznać to zgłoszenie? Zakwestionowany artykuł zostanie trwale zablokowany jako 'Restricted' (autor straci możliwość powrotu do statusu publicznego), a to zgłoszenie zniknie z rejestru.",
          "Decyzja moderatorska",
        )
      : confirm("Czy chcesz uznać zgłoszenie?");

  if (!confirmed) return;

  try {
    const response = await fetch(`/admin/${reportId}/accept`, {
      method: "POST",
      headers: {
        "X-CSRF-Token": document
          .querySelector('meta[name="csrf-token"]')
          .getAttribute("content"),
      },
    });

    if (response.ok) {
      const reportCard = document
        .getElementById(`report-content-${reportId}`)
        ?.closest(".post-card");
      if (reportCard) {
        reportCard.style.transition = "all 0.3s ease";
        reportCard.style.opacity = "0";
        reportCard.style.transform = "scale(0.95)";
        setTimeout(() => {
          reportCard.remove();
          checkEmptyAbuseReports();
        }, 300);
      } else {
        window.location.reload();
      }

      if (typeof window.Alert === "function") {
        window.Alert(
          "Zgłoszenie zostało pomyślnie rozpatrzone. Post zablokowano.",
          "Sukces",
        );
      }
    }
  } catch (err) {
    console.error("Błąd podczas akceptacji zgłoszenia:", err);
  }
};

window.rejectAbuseReport = async function (reportId) {
  const confirmed =
    typeof window.Confirm === "function"
      ? await window.Confirm(
          "Czy na pewno chcesz odrzucić to zgłoszenie jako niezasadne? Raport zniknie z rejestru, a oryginalny wpis nie zostanie objęty restrykcjami.",
          "Odrzucić zgłoszenie?",
        )
      : confirm("Czy chcesz odrzucić zgłoszenie?");

  if (!confirmed) return;

  try {
    const response = await fetch(`/admin/${reportId}/reject`, {
      method: "POST",
      headers: {
        "X-CSRF-Token": document
          .querySelector('meta[name="csrf-token"]')
          .getAttribute("content"),
      },
    });

    if (response.ok) {
      const reportCard = document
        .getElementById(`report-content-${reportId}`)
        ?.closest(".post-card");
      if (reportCard) {
        reportCard.style.transition = "all 0.3s ease";
        reportCard.style.opacity = "0";
        reportCard.style.transform = "scale(0.95)";
        setTimeout(() => {
          reportCard.remove();
          checkEmptyAbuseReports();
        }, 300);
      } else {
        window.location.reload();
      }

      if (typeof window.Alert === "function") {
        window.Alert(
          "Zgłoszenie zostało odrzucone i zamknięte.",
          "Status zgłoszenia",
        );
      }
    }
  } catch (err) {
    console.error("Błąd podczas odrzucenia zgłoszenia:", err);
  }
};

window.executePostUnlock = async function (postId) {
  const confirmed =
    typeof window.Confirm === "function"
      ? await window.Confirm(
          "Czy na pewno chcesz zdjąć blokadę moderatorską z tego posta? Autor odzyska pełną możliwość jego ponownego upublicznienia.",
          "Zdjąć blokadę?",
        )
      : confirm("Czy chcesz zdjąć blokadę?");

  if (!confirmed) return;

  try {
    const response = await fetch(`/admin/posts/${postId}/unlock`, {
      method: "POST",
      headers: {
        "X-CSRF-Token": document
          .querySelector('meta[name="csrf-token"]')
          .getAttribute("content"),
      },
    });

    if (response.ok) {
      const badge = document.getElementById(`unlock-badge-block-${postId}`);
      if (badge) badge.remove();
      if (typeof window.Alert === "function") {
        window.Alert(
          "🛡️ Blokada została pomyślnie zdjęta. Autor powiadomiony mailowo.",
          "Sukces",
        );
      }
    }
  } catch (err) {
    console.error("Błąd podczas zdejmowania blokady posta:", err);
  }
};

window.executeAbusePanelUnlock = async function (reportId, originalPostId) {
  const confirmed =
    typeof window.Confirm === "function"
      ? await window.Confirm(
          "Czy na pewno chcesz zdjąć blokadę moderatorską z tego posta? Autor odzyska pełną możliwość jego ponownego upublicznienia.",
          "Zdjąć blokadę?",
        )
      : confirm("Czy chcesz zdjąć blokadę?");

  if (!confirmed) return;

  try {
    const response = await fetch(`/admin/posts/${originalPostId}/unlock`, {
      method: "POST",
      headers: {
        "X-CSRF-Token": document
          .querySelector('meta[name="csrf-token"]')
          .getAttribute("content"),
      },
    });

    if (response.ok) {
      if (typeof window.Alert === "function") {
        await window.Alert(
          "🛡️ Blokada została pomyślnie zdjęta z poziomu panelu nadużyć. Autor został powiadomiony mailowo.",
          "Sukces",
        );
      }
      window.location.reload();
    }
  } catch (err) {
    console.error("Błąd podczas zdejmowania blokady z panelu:", err);
  }
};

document.addEventListener("DOMContentLoaded", () => {
  document.body.addEventListener("submit", async function (e) {
    const form = e.target;
    if (!form || !form.classList.contains("admin-approve-form")) return;

    e.preventDefault();

    const csrfToken = document
      .querySelector('meta[name="csrf-token"]')
      .getAttribute("content");

    // 1. POBIERAMY SUROWE DANE Z FORMULARZA
    const rawFormData = new FormData(form);

    // 2. KRYTYCZNA POPRAWKA: Wyciągamy numer konta, usuwamy z niego WSZYSTKIE spacje w locie
    const rawBankAccount = rawFormData.get("bankAccount") || "";
    const cleanBankAccount = String(rawBankAccount).replace(/\s+/g, "");

    // 3. Wstrzykujemy oczyszczony numer z powrotem, aby serwer dostał czyste 26 cyfr
    rawFormData.set("bankAccount", cleanBankAccount);

    // Konwertujemy na format tekstowy URL-encoded wymagany przez serwer
    const formData = new URLSearchParams(rawFormData).toString();

    try {
      const response = await fetch(form.action, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-CSRF-Token": csrfToken,
        },
        body: formData,
      });

      if (response.ok) {
        window.location.href = "/admin?msg=user_approved";
      } else {
        const errorText = await response.text();
        if (typeof window.Alert === "function") {
          await window.Alert(
            `<div style="text-align: left; line-height: 1.4;">
              <p style="color: #bc2525; font-weight: bold; margin-bottom: 8px;">✕ Błąd autoryzacji rachunku</p>
              <p>${errorText}</p>
             </div>`,
            "Błąd weryfikacji konta",
          );
        } else {
          alert(`Błąd weryfikacji konta:\n\n${errorText}`);
        }
      }
    } catch (err) {
      console.error("Błąd sieciowy panelu administratora:", err);
      if (typeof window.Alert === "function") {
        window.Alert(
          "Wystąpił krytyczny błąd połączenia sieciowego podczas autoryzacji przelewu.",
          "Błąd sieci",
        );
      }
    }
  });
});

$(document).ready(function () {
  const PolishLanguageConfig = {
    processing: "Trwa przetwarzanie...",
    search: "Szukaj:",
    lengthMenu: "Pokaż _MENU_ pozycji",
    info: "Pozycje od _START_ do _END_ z _TOTAL_ łącznie",
    infoEmpty: "Pozycji 0 z 0 dostępnych",
    infoFiltered: "(przefiltrowano z _MAX_ wszystkich pozycji)",
    loadingRecords: "Trwa ładowanie...",
    zeroRecords: "Nie znaleziono pasujących pozycji",
    emptyTable: "Brak danych w tabeli",
    paginate: {
      first: "Pierwsza",
      previous: "Poprzednia",
      next: "Następna",
      last: "Ostatnia",
    },
    aria: {
      sortAscending: ": aktywuj, by posortować kolumnę rosnąco",
      sortDescending: ": aktywuj, by posortować kolumnę malejąco",
    },
  };

  // Inicjalizacja tabeli użytkowników
  if ($("#usersTable").length) {
    $("#usersTable").DataTable({
      language: PolishLanguageConfig,
      pageLength: 10,
      lengthMenu: [
        [10, 25, 50, -1],
        [10, 25, 50, "Wszystkie"],
      ],
      order: [[0, "asc"]],
    });
  }

  // Inicjalizacja tabeli logów systemowych
  if ($("#logsTable").length) {
    $("#logsTable").DataTable({
      language: PolishLanguageConfig,
      pageLength: 10,
      lengthMenu: [
        [10, 25, 50, 100, -1],
        [10, 25, 50, 100, "Wszystkie"],
      ],
      order: [[0, "desc"]],
    });
  }
  // Inicjalizacja tabeli statystyk ruchu i odwiedzin
  if ($("#analyticsTable").length) {
    $("#analyticsTable").DataTable({
      language: PolishLanguageConfig,
      pageLength: 10,
      lengthMenu: [
        [10, 15, 30, -1],
        [10, 15, 30, "Wszystkie"],
      ],
      order: [[0, "desc"]],
    });
  }

  // Inicjalizacja tabeli rankingu najpopularniejszych artykułów
  if ($("#topPostsTable").length) {
    $("#topPostsTable").DataTable({
      language: PolishLanguageConfig,
      pageLength: 15,
      lengthMenu: [
        [10, 15, 30, -1],
        [10, 15, 30, "Wszystkie"],
      ],
      order: [[4, "desc"]],
    });
  }
  
  // Fix szerokości kolumn DataTables po rozwinięciu ukrytego akordeonu
  $(".accordion-header[data-table-trigger]").on("click", function () {
    const tableId = $(this).data("table-trigger");

    // Dajemy 5ms opóźnienia, aby kontener zdążył zmienić display na 'block'
    setTimeout(() => {
      if ($.fn.DataTable.isDataTable("#" + tableId)) {
        $("#" + tableId)
          .DataTable()
          .columns.adjust()
          .responsive.recalc();
      }
    }, 5);
  });
  // Obsługa asynchronicznego selektora daty logów systemowych
  $("#log-date-picker").on("change", async function () {
    const selectedDate = $(this).val();
    if (!selectedDate) return;

    const tableBody = $("#logs-table-body");
    const badge = $("#admin-panel-logs .accordion-header span");

    try {
      const response = await fetch(`/admin/logs/api?date=${selectedDate}`);
      if (response.ok) {
        const data = await response.json();

        if (data.success) {
          // 1. Niszczymy starą instancję DataTables na czas podmiany drzewa DOM
          if ($.fn.DataTable.isDataTable("#logsTable")) {
            $("#logsTable").DataTable().destroy();
          }

          // 2. Wstrzykujemy nowe wiersze HTML wyrenderowane przez serwer
          tableBody.html(data.html);

          // 3. Aktualizujemy bąbelek liczbowy w nagłówku akordeonu
          if (badge.length) {
            badge.text(data.count);
          }

          // 4. Ponownie inicjalizujemy DataTables z polską konfiguracją językową
          $("#logsTable").DataTable({
            language: PolishLanguageConfig, // Korzysta z zadeklarowanej wyżej zmiennej globalnej
            pageLength: 25,
            lengthMenu: [
              [10, 25, 50, 100, -1],
              [10, 25, 50, 100, "Wszystkie"],
            ],
            order: [[0, "desc"]],
          });
        }
      }
    } catch (err) {
      console.error("Błąd sieciowy pobierania logów archiwalnych:", err);
    }
  });
});

/**
 * Asynchroniczne zarządzanie rolą Redaktora za pomocą przełącznika suwakowego
 */
window.toggleEditorSlider = async function (checkbox, userId) {
  if (!userId) return;

  // Blokujemy suwak na czas wykonywania żądania sieciowego
  checkbox.disabled = true;

  const csrfToken = document
    .querySelector('meta[name="csrf-token"]')
    .getAttribute("content");
  
  // Wybieramy odpowiednią ścieżkę w zależności od nowego stanu przełącznika
  const actionEndpoint = checkbox.checked 
    ? `/admin/users/${userId}/promote` 
    : `/admin/users/${userId}/demote`;

  try {
    const response = await fetch(actionEndpoint, {
      method: "POST",
      headers: {
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest"
      }
    });

    if (response.ok) {
      // Pobieramy nadrzędny wiersz tabeli, aby zaktualizować odznakę roli w locie (UX)
      const row = checkbox.closest("tr");
      const roleCell = row ? row.children[1] : null; // Druga kolumna to Rola / Status

      if (roleCell) {
        if (checkbox.checked) {
          roleCell.innerHTML = `<span style="background: #f3ebff; color: #9360f7; border: 1px solid #9360f7; padding: 2px 8px; border-radius: 4px; font-weight: bold; font-size: 11px;">🌟 Redaktor (Zatwierdzony)</span>`;
        } else {
          roleCell.innerHTML = `<span style="color: #65676b; font-size: 12px;">Standardowy Autor</span>`;
        }
      }
      
      console.log(`[ADMIN] Pomyślnie zaktualizowano uprawnienia użytkownika o ID: ${userId}`);
    } else {
      // W przypadku błędu serwera przywracamy poprzedni stan suwaka
      checkbox.checked = !checkbox.checked;
      const errorText = await response.text();
      if (typeof window.Alert === "function") {
        window.Alert(`Nie udało się zmienić uprawnień: ${errorText}`, "Błąd serwera");
      }
    }
  } catch (err) {
    console.error("Błąd sieciowy przełącznika redaktora:", err);
    checkbox.checked = !checkbox.checked;
  } finally {
    // Odblokowujemy element interfejsu
    checkbox.disabled = false;
  }
};

/**
 * Asynchroniczne włączanie/wyłączanie auto-publikacji w serwisach społecznościowych
 */
window.toggleSocialShareSlider = async function (checkbox, platformId) {
  if (!platformId) return;

  checkbox.disabled = true;
  const csrfToken = document
    .querySelector('meta[name="csrf-token"]')
    .getAttribute("content");

  const statusLabel = document.getElementById(`social-status-${platformId}`);
  const badge = document.getElementById("active-socials-badge");

  try {
    const response = await fetch("/admin/socials/toggle", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify({
        platformId,
        enabled: checkbox.checked,
      }),
    });

    if (response.ok) {
      const data = await response.json();
      if (statusLabel) {
        statusLabel.textContent = checkbox.checked ? "AKTYWNE" : "WYŁĄCZONE";
        statusLabel.style.color = checkbox.checked ? "#146c43" : "#bc2525";
      }
      if (badge && data.settings) {
        const allValues = Object.values(data.settings);
        const activeCount = allValues.filter(Boolean).length;
        badge.textContent = `${activeCount}`;
      }
    } else {
      checkbox.checked = !checkbox.checked;
      const errText = await response.text();
      if (typeof window.Alert === "function") {
        window.Alert(`Błąd zapisu ustawień: ${errText}`, "Błąd serwera");
      }
    }
  } catch (err) {
    console.error("Błąd sieciowy przełącznika social media:", err);
    checkbox.checked = !checkbox.checked;
  } finally {
    checkbox.disabled = false;
  }
};

/**
 * Asynchroniczne zdjęcie blokady adresu IP (DELETE /admin/banned-ips/:banId)
 */
window.executeUnbanIp = async function (banId, ipAddress, buttonEl) {
  if (!banId) return;

  const confirmed =
    typeof window.Confirm === "function"
      ? await window.Confirm(
          `Czy na pewno chcesz natychmiast zdjąć blokadę dla adresu IP ${ipAddress}?`,
          "Odblokowanie adresu IP",
        )
      : confirm(`Czy na pewno chcesz odblokować adres IP ${ipAddress}?`);

  if (!confirmed) return;

  if (buttonEl) {
    buttonEl.disabled = true;
    buttonEl.style.opacity = "0.6";
  }

  const csrfToken = document
    .querySelector('meta[name="csrf-token"]')
    ?.getAttribute("content");

  try {
    const response = await fetch(`/admin/banned-ips/${banId}`, {
      method: "DELETE",
      headers: {
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
      },
    });

    if (response.ok) {
      const row = document.getElementById(`banned-ip-row-${banId}`);
      if (row) {
        row.style.transition = "opacity 0.25s ease, transform 0.25s ease";
        row.style.opacity = "0";
        row.style.transform = "scale(0.98)";

        setTimeout(() => {
          row.remove();

          const tbody = document.getElementById("banned-ips-table-body");
          const badge = document.getElementById("banned-ips-badge");
          const remaining = tbody ? tbody.querySelectorAll("tr").length : 0;

          if (badge) {
            badge.textContent = String(remaining);
            if (remaining === 0) {
              badge.classList.remove("is-danger");
            }
          }

          if (remaining === 0 && tbody) {
            const wrapper = tbody.closest(".admin-table-wrapper");
            if (wrapper) {
              wrapper.outerHTML =
                '<div class="no-posts empty-state-box">Aktualnie brak zbanowanych adresów IP w systemie.</div>';
            }
          }
        }, 250);
      }

      if (typeof window.Alert === "function") {
        await window.Alert(
          `🔓 Adres IP <b>${ipAddress}</b> został pomyślnie odblokowany.`,
          "Bezpieczeństwo serwera",
        );
      }
    } else {
      if (buttonEl) {
        buttonEl.disabled = false;
        buttonEl.style.opacity = "";
      }
      const errText = await response.text();
      if (typeof window.Alert === "function") {
        await window.Alert(
          `Nie udało się odblokować adresu IP: ${errText}`,
          "Błąd serwera",
        );
      }
    }
  } catch (err) {
    console.error("Błąd sieciowy podczas odblokowywania IP:", err);
    if (buttonEl) {
      buttonEl.disabled = false;
      buttonEl.style.opacity = "";
    }
    if (typeof window.Alert === "function") {
      await window.Alert(
        "Wystąpił błąd połączenia z serwerem.",
        "Błąd sieci",
      );
    }
  }
};

window.openSuspendUserModal = function (userId, userName) {
  const modal = document.getElementById("suspend-user-modal");
  const idInput = document.getElementById("suspendTargetUserId");
  const nameEl = document.getElementById("suspendTargetUserName");
  const daysInput = document.getElementById("suspendDaysInput");
  const reasonInput = document.getElementById("suspendReasonInput");

  if (!modal || !idInput) return;

  idInput.value = userId;
  if (nameEl) nameEl.textContent = userName || "";
  if (daysInput) daysInput.value = "7";
  if (reasonInput) reasonInput.value = "Naruszenie § 7 Regulaminu Serwisu";

  modal.style.display = "flex";
  if (daysInput) {
    daysInput.focus();
    daysInput.select();
  }
};

window.closeSuspendUserModal = function () {
  const modal = document.getElementById("suspend-user-modal");
  if (modal) modal.style.display = "none";
};

window.submitSuspendUserForm = async function (event) {
  event.preventDefault();
  const form = event.target;
  const submitBtn = form.querySelector('button[type="submit"]');

  const userId = document.getElementById("suspendTargetUserId")?.value;
  const userName = document.getElementById("suspendTargetUserName")?.textContent || "";
  const days = parseInt(document.getElementById("suspendDaysInput")?.value, 10);
  const reason = (document.getElementById("suspendReasonInput")?.value || "").trim();

  if (!userId || isNaN(days) || days < 1 || days > 365) {
    return window.Alert("Podaj poprawną liczbę dni (od 1 do 365).", "Błąd walidacji");
  }

  if (!reason) {
    return window.Alert("Podaj uzasadnienie zawieszenia konta.", "Błąd walidacji");
  }

  const originalBtnText = submitBtn ? submitBtn.textContent : "Zawieś konto";
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Zapisywanie...";
  }

  try {
    const csrfToken = document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") || "";
    const res = await fetch(`/admin/users/${userId}/suspend`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify({ days, reason }),
    });

    if (res.ok) {
      window.closeSuspendUserModal();
      await window.Alert(
        `Konto użytkownika <b>${userName}</b> zostało zawieszone na <b>${days}</b> ${days === 1 ? "dzień" : "dni"}.`,
        "⛔ Zawieszenie konta",
      );
      window.location.reload();
    } else {
      const errText = await res.text();
      await window.Alert(errText || "Nie udało się zawiesić konta.", "Błąd");
    }
  } catch (err) {
    console.error("Błąd sieciowy podczas zawieszania konta:", err);
    await window.Alert("Wystąpił błąd połączenia z serwerem.", "Błąd sieci");
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalBtnText;
    }
  }
};

window.executeUnsuspendUser = async function (userId) {
  if (!(await window.Confirm("Czy na pewno chcesz zdjąć zawieszenie tego konta?", "Odblokowanie konta"))) return;
  const csrfToken = document.querySelector('meta[name="csrf-token"]').getAttribute("content");
  const res = await fetch(`/admin/users/${userId}/unsuspend`, {
    method: "POST",
    headers: { "X-CSRF-Token": csrfToken, "X-Requested-With": "XMLHttpRequest" },
  });
  if (res.ok) window.location.reload();
};

// public/js/adminApi.js -> dopisz na końcu pliku
window.toggleAutoFactCheckSlider = async function (checkbox) {
  checkbox.disabled = true;
  const csrfToken = document
    .querySelector('meta[name="csrf-token"]')
    ?.getAttribute("content");

  const statusLabel = document.getElementById("auto-factcheck-status");
  const badge = document.getElementById("auto-factcheck-badge");

  try {
    const response = await fetch("/admin/factcheck/toggle", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
      },
      body: JSON.stringify({ enabled: checkbox.checked }),
    });

    if (response.ok) {
      const data = await response.json();
      if (statusLabel) {
        statusLabel.textContent = checkbox.checked ? "AKTYWNA" : "WYŁĄCZONA";
        statusLabel.style.color = checkbox.checked
          ? "var(--alert-success-text)"
          : "var(--alert-danger-text)";
      }
      if (badge) {
        badge.textContent = checkbox.checked ? "ON" : "OFF";
        badge.classList.toggle("is-success", checkbox.checked);
        badge.classList.toggle("is-danger", !checkbox.checked);
      }
      if (!checkbox.checked && typeof window.Alert === "function") {
        const extraInfo =
          data.clearedCount > 0
            ? `<br><br>Wyczyszczono zawieszone procesy weryfikacji: <b>${data.clearedCount}</b>.`
            : "<br><br>Brak zawieszonych procesów weryfikacji w kolejce.";
        await window.Alert(
          `Automatyczna weryfikacja faktograficzna AI została wyłączona.${extraInfo}`,
          "Ustawienia AI",
        );
      }
    } else {
      checkbox.checked = !checkbox.checked;
      const errText = await response.text();
      if (typeof window.Alert === "function") {
        await window.Alert(`Błąd zapisu ustawienia: ${errText}`, "Błąd serwera");
      }
    }
  } catch (err) {
    console.error("Błąd sieciowy przełącznika Auto Fact-Check:", err);
    checkbox.checked = !checkbox.checked;
  } finally {
    checkbox.disabled = false;
  }
};

/**
 * Asynchroniczne usunięcie raportu faktograficznego AI przez Administratora
 * oraz uruchomienie publikacji artykułu w mediach społecznościowych.
 */
window.executeAdminDeleteFactCheckReport = async function (reportId) {
  if (!reportId) return;

  const message =
    "Czy na pewno chcesz trwale usunąć ten raport faktograficzny AI? Po jego usunięciu pod artykułem ponownie pojawi się przycisk weryfikacji, a post publiczny zostanie udostępniony w mediach społecznościowych.";

  const confirmed =
    typeof window.Confirm === "function"
      ? await window.Confirm(message, "Usuwanie raportu AI")
      : confirm(message);

  if (!confirmed) return;

  const csrfToken = document
    .querySelector('meta[name="csrf-token"]')
    ?.getAttribute("content");

  try {
    const response = await fetch(`/admin/factcheck-reports/${reportId}`, {
      method: "DELETE",
      headers: {
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
      },
    });

    if (response.ok) {
      if (typeof window.Alert === "function") {
        await window.Alert(
          "Raport faktograficzny AI został pomyślnie usunięty, a artykuł przekazano do publikacji w mediach społecznościowych.",
          "Administracja AI",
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
