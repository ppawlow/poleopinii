if (window.Alert === undefined) window.Alert = window.alert;

function liczebnik(liczba, forma) {
  if (liczba == 1) return liczba + " " + forma[0];
  if (liczba > 4 && liczba < 22) return liczba + " " + forma[2];
  wskaznik = liczba % 10;
  if (wskaznik > 1 && wskaznik < 5) return liczba + " " + forma[1];
  else return liczba + " " + forma[2];
}

document.addEventListener("DOMContentLoaded", () => {
  const searchForm = document.querySelector('form[action="/search"]');
  const searchInput = document.querySelector('input[name="q"]');
  if (searchForm && searchInput) {
    searchForm.addEventListener("submit", async function (e) {
      e.preventDefault();
      const queryValue = searchInput.value.trim();
      const wrapper =
        document.querySelector(".accordion-container") ||
        document.querySelector("main.feed");

      // Warunek walidacji: minimum 3 znaki
      if (queryValue.length < 3) {
        if (typeof window.Alert === "function") {
          window.Alert(
            "Fraza wyszukiwania musi składać się z co najmniej 3 znaków.",
            "Wyszukiwanie",
          );
        }
        return;
      }

      try {
        const response = await fetch(
          `/search/api?q=${encodeURIComponent(queryValue)}`,
        );
        if (response.ok) {
          const data = await response.json();
          wrapper.innerHTML = data.html;
          if (window.refreshAccordionListeners)
            window.refreshAccordionListeners();
        }
      } catch (err) {
        console.error(err);
      }
    });
  }
});

/**
 * Zoptymalizowana obsługa asynchronicznego dodawania komentarzy (Zgodna z nową strukturą renderPartial)
 */
async function handleAsyncCommentSubmit(form, csrfToken) {
  const inputField = form.querySelector('textarea[name="content"]');
  if (!inputField || inputField.value.trim().length === 0) return;

  if (form.dataset.loading === "true") return;
  form.dataset.loading = "true";

  const submitBtn = form.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  let postId = "";
  try {
    const urlObj = new URL(form.action, window.location.origin);
    const pathParts = urlObj.pathname.split("/");
    const postsIndex = pathParts.indexOf("posts");
    if (postsIndex !== -1 && pathParts[postsIndex + 1]) {
      postId = pathParts[postsIndex + 1];
    }
  } catch (urlErr) {
    const actionParts = form.action.split("/");
    postId = actionParts[actionParts.indexOf("posts") + 1] || "";
  }

  const formData = new URLSearchParams(new FormData(form)).toString();

  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: formData,
    });

    if (response.ok) {
      const data = await response.json();
      if (data.success && data.html) {
        const postCard = form.closest(".post-card, .editorial-article");
        const commentsWrapper = document.getElementById(`comments-wrapper-${postId}`);

        if (postCard && commentsWrapper) {
          const targetBlock = commentsWrapper.querySelector(".article-comments-block");

          if (targetBlock) {
            targetBlock.innerHTML = data.html;

            if (typeof window.refreshAccordionListeners === "function") {
              window.refreshAccordionListeners();
            }

            const freshInputField = targetBlock.querySelector(`#comment-input-field-${postId}`);
            if (freshInputField) {
              freshInputField.value = "";
              freshInputField.style.height = "36px";
              freshInputField.focus();
            }
          }

          const freshCommentsCount = commentsWrapper.querySelectorAll(".comment-card").length;

          const commentsCountEl = document.getElementById(`comments-text-${postId}`);
          if (commentsCountEl && typeof liczebnik === "function") {
            commentsCountEl.innerHTML = liczebnik(freshCommentsCount, [
              "komentarz",
              "komentarze",
              "komentarzy",
            ]);
          }

          const discussionHeadingEl = document.getElementById(`discussion-heading-${postId}`);
          if (discussionHeadingEl) {
            discussionHeadingEl.innerHTML = `Dyskusja (${freshCommentsCount})`;
          }
        }
      }
    } else {
      // Obsługa błędów HTTP (np. 400 Błąd walidacji długości, 403 Brak uprawnień / zawieszenie)
      let errorMsg = "Nie udało się dodać komentarza.";
      const contentType = response.headers.get("content-type") || "";

      if (contentType.includes("application/json")) {
        const errData = await response.json().catch(() => ({}));
        if (errData.error) errorMsg = errData.error;
      } else {
        const errText = await response.text().catch(() => "");
        if (errText) errorMsg = errText;
      }

      if (typeof window.Alert === "function") {
        await window.Alert(errorMsg, "Błąd dodawania komentarza");
      } else {
        alert(errorMsg);
      }
    }
  } catch (err) {
    console.error("Błąd podczas asynchronicznego dodawania komentarza przez AJAX:", err);
    if (typeof window.Alert === "function") {
      await window.Alert(
        "Wystąpił błąd połączenia z serwerem. Sprawdź internet i spróbuj ponownie.",
        "Błąd sieci",
      );
    }
  } finally {
    form.dataset.loading = "false";
    if (submitBtn) submitBtn.disabled = false;
  }
}

/**
 * Obsługa asynchronicznego oceniania postów (klasa .post-like-form)
 */
async function handleAsyncPostLikeSubmit(form, csrfToken) {
  if (form.dataset.loading === "true") return;
  form.dataset.loading = "true";

  const button = form.querySelector("button");
  if (button) {
    button.disabled = true;
    button.style.opacity = "0.6";
  }

  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "X-CSRF-Token": csrfToken,
      },
    });

    if (response.ok) {
      const data = await response.json();
      const likeTextEl = form.querySelector(".like-text");
      const iconEl = form.querySelector("i");

      if (data.success) {
        if (likeTextEl) likeTextEl.innerText = data.liked ? "Cofnij" : "Doceń";
        if (iconEl) {
          iconEl.className = data.liked
            ? "fa-solid fa-star"
            : "fa-regular fa-star";
        }

        const postCard = form.closest(".post-card, .editorial-article");
        if (postCard) {
          // Dynamiczna aktualizacja licznika lajków na profilu lub osi czasu (ID dodane w post-footer.pug)
          const postIdMatch = form.action.match(/\/posts\/([a-f0-9]{24})\/like/i);
          const postId = postIdMatch ? postIdMatch[1] : "";
          const dynamicLikesEl = document.getElementById(
            `likes-text-${postId}`,
          );

          if (dynamicLikesEl) {
            dynamicLikesEl.innerHTML = liczebnik(data.likesCount, [
              "polubienie",
              "polubienia",
              "polubień",
            ]);
          } else {
            // Fallback dla widoku statycznego w starszych strukturach DOM
            const likesCountEl = postCard.querySelector(".likes-count");
            if (likesCountEl) {
              likesCountEl.innerHTML = liczebnik(data.likesCount, [
                "polubienie",
                "polubienia",
                "polubień",
              ]);
            }
          }
        }
      }
    }
  } catch (err) {
    console.error("Błąd sieciowy podczas lajkowania wpisu:", err);
  } finally {
    form.dataset.loading = "false";
    if (button) {
      button.disabled = false;
      button.style.opacity = "";
      button.blur();
    }
  }
}

/**
 * Obsługa asynchronicznego blokowania profilu (nieużywana)
 */
// async function handleAsyncBlockUserSubmit(form, csrfToken) {
//   if (form.dataset.loading === "true") return;
//   form.dataset.loading = "true";
// 
//   const button = form.querySelector(".profile-block-main-btn");
//   if (button) button.disabled = true;
// 
//   try {
//     const response = await fetch(form.action, {
//       method: "POST",
//       headers: {
//         Accept: "application/json",
//         "X-CSRF-Token": csrfToken,
//       },
//     });
// 
//     if (response.ok) {
//       const data = await response.json();
//       if (data.success) {
//         const btnTextSpan = button.querySelector(".btn-text");
//         const iconEl = button.querySelector("i");
//         const mailBtn = document.querySelector(".profile-mail-main-btn");
// 
//         if (btnTextSpan) {
//           btnTextSpan.innerText = data.isBlocked ? "Odblokuj" : "Zablokuj";
//         }
// 
//         // AKTUALIZACJA IKONY ORAZ ATRYBUTU TITLE DLA BLOKADY
//         if (iconEl) {
//           if (data.isBlocked) {
//             iconEl.className = "fa-solid fa-user";
//             button.setAttribute("title", "Odblokuj profil");
//           } else {
//             iconEl.className = "fa-solid fa-user-slash";
//             button.setAttribute("title", "Blokuj profil");
//           }
//         }
// 
//         if (data.isBlocked) {
//           button.classList.add("is-blocking");
// 
//           if (mailBtn) {
//             mailBtn.style.display = "none";
//           }
// 
//           // Reset przycisku obserwowania oraz jego title przy aktywacji blokady
//           const followBtn = document.querySelector(".profile-follow-btn");
//           if (followBtn) {
//             followBtn.classList.remove("is-following");
//             const followText = followBtn.querySelector(".btn-text");
//             const followIcon = followBtn.querySelector("i");
//             if (followText) followText.innerText = "Obserwuj";
//             if (followIcon) {
//               followIcon.className = "fa-solid fa-eye";
//             }
//             followBtn.setAttribute("title", "Obserwuj profil");
//           }
//           if (window.appUser) {
//             const gridContainer = document.getElementById(
//               "followers-grid-container",
//             );
//             const countBadge = document.getElementById("followers-count-badge");
// 
//             if (gridContainer && countBadge) {
//               const myTile = gridContainer.querySelector(
//                 `a[data-user-id="${window.appUser.id}"]`,
//               );
//               if (myTile) {
//                 myTile.remove();
//                 let currentCount =
//                   parseInt(countBadge.getAttribute("data-count")) || 0;
//                 currentCount = Math.max(0, currentCount - 1);
//                 countBadge.setAttribute("data-count", currentCount);
//                 countBadge.innerText = `${currentCount} osób`;
// 
//                 if (
//                   currentCount === 0 &&
//                   !document.getElementById("no-followers-fallback-text")
//                 ) {
//                   gridContainer.innerHTML = `<p id="no-followers-fallback-text" style="font-size: 13px; color: #65676b; text-align: center; margin: 10px 0; grid-column: span 3;">Tego użytkownika nikt jeszcze nie obserwuje.</p>`;
//                 }
//               }
//             }
//           }
//         } else {
//           button.classList.remove("is-blocking");
// 
//           // Dynamiczne przywrócenie przycisku poczty na frontendzie po odblokowaniu
//           if (mailBtn) {
//             mailBtn.style.display = "inline-flex";
//           }
//         }
//       }
//     }
//   } catch (err) {
//     console.error("Błąd sieciowy podczas blokowania użytkownika:", err);
//   } finally {
//     form.dataset.loading = "false";
//     if (button) {
//       button.disabled = false;
//       button.blur();
//     }
//   }
// }

/**
 * Obsługa bezpiecznego usuwania zasobów (zarówno postów, jak i komentarzy) przez AJAX
 */
async function handleAsyncDeleteSubmit(form, csrfToken) {
  const confirmMsg =
    form.getAttribute("data-confirm") ||
    "Czy na pewno chcesz usunąć ten zasób?";

  if (typeof window.Confirm === "function") {
    if (!(await window.Confirm(confirmMsg))) return;
  } else {
    if (!confirm(confirmMsg)) return;
  }

  if (form.dataset.loading === "true") return;
  form.dataset.loading = "true";

  const deleteBtn = form.querySelector('button[type="submit"]');
  if (deleteBtn) deleteBtn.disabled = true;

  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: { "X-CSRF-Token": csrfToken },
    });

    if (response.ok) {
      const targetCard = form.closest(".comment-card") ||   form.closest(".post-card");
      const postCard = form.closest(".post-card, .editorial-article");
      const isComment = Boolean(targetCard && targetCard.classList.contains("comment-card"));

      if (targetCard) {
        targetCard.style.pointerEvents = "none";
        targetCard.style.transition = "opacity 0.2s ease, transform 0.2s ease";
        targetCard.style.opacity = "0";
        targetCard.style.transform = "scale(0.98)";

        setTimeout(() => {
          targetCard.remove();

          if (isComment && postCard) {
            let postId = "";
            const actionParts = form.action.split("/");
            const postsIndex = actionParts.indexOf("posts");
            if (postsIndex !== -1 && actionParts[postsIndex + 1]) {
              postId = actionParts[postsIndex + 1];
            }

            const freshCommentsCount = postCard.querySelectorAll(".comment-card").length;

            const commentsCountEl = document.getElementById(`comments-text-${postId}`);
            if (commentsCountEl && typeof liczebnik === "function") {
              commentsCountEl.innerHTML = liczebnik(freshCommentsCount, [
                "komentarz",
                "komentarze",
                "komentarzy",
              ]);
            }

            const discussionHeadingEl = document.getElementById(`discussion-heading-${postId}`);
            if (discussionHeadingEl) {
              discussionHeadingEl.innerHTML = `Dyskusja (${freshCommentsCount})`;
            }

            const commentsListContainer = document.getElementById(`comments-list-${postId}`);
            if (freshCommentsCount === 0 && commentsListContainer) {
              commentsListContainer.insertAdjacentHTML(
                "afterbegin",
                `<div class="no-comments-placeholder" id="no-comments-notice-${postId}" style="font-size: 13px; color: #65676b; font-style: italic; padding: 8px 12px; margin-bottom: 12px;">💬 Brak komentarzy. Rozpocznij dyskusję jako pierwszy!</div>`
              );
            }
          }
        }, 200);
      } else if (postCard && postCard.classList.contains("editorial-article")) {
        // Jeśli usunięto artykuł z poziomu widoku pojedynczego wpisu (single-post), wracamy na oś czasu
        window.location.href = "/";
      }
    } else {
      const errText = await response.text();
      if (typeof window.Alert === "function") {
        window.Alert(`Nie udało się usunąć: ${errText}`, "Błąd systemu");
      }
    }
  } catch (err) {
    console.error("Błąd sieciowy podczas usuwania zasobu:", err);
  } finally {
    form.dataset.loading = "false";
    if (deleteBtn) deleteBtn.disabled = false;
  }
}

/**
 * Obsługa asynchronicznej reedycji komentarza (.comment-edit-form)
 */
async function handleAsyncCommentEditSubmit(form, csrfToken) {
  const textarea = form.querySelector('textarea[name="content"]');
  if (!textarea || textarea.value.trim().length === 0) return;

  if (form.dataset.loading === "true") return;
  form.dataset.loading = "true";

  const submitBtn = form.querySelector('button[type="submit"]');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerText = "...";
  }

  const formData = new URLSearchParams(new FormData(form)).toString();

  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: formData,
    });

    if (response.ok) {
      const data = await response.json();
      if (data.success) {
        const editBlock = form.closest(".comment-edit-form-block");
        const commentId = editBlock.id.replace("comment-edit-block-", "");
        const textBlock = document.getElementById(`comment-text-${commentId}`);

        if (textBlock) {
          textBlock.innerText = data.content;
          editBlock.style.display = "none";
          textBlock.style.display = "block";
        }
      }
    } else {
      let errorMsg = "Nie udało się zapisać zmian w komentarzu.";
      const contentType = response.headers.get("content-type") || "";

      if (contentType.includes("application/json")) {
        const errData = await response.json().catch(() => ({}));
        if (errData.error) errorMsg = errData.error;
      } else {
        const errText = await response.text().catch(() => "");
        if (errText) errorMsg = errText;
      }

      if (typeof window.Alert === "function") {
        await window.Alert(errorMsg, "Błąd edycji");
      } else {
        alert(errorMsg);
      }
    }
  } catch (err) {
    console.error("Błąd sieciowy edycji komentarza:", err);
    if (typeof window.Alert === "function") {
      await window.Alert(
        "Wystąpił błąd połączenia z serwerem. Spróbuj ponownie.",
        "Błąd sieci",
      );
    }
  } finally {
    form.dataset.loading = "false";
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerText = "Zapisz";
    }
  }
}

// =========================================================================
// CENTRALNY DISPATCHER STRUMIENIA ZDARZEŃ FORMULARZY
// =========================================================================

document.addEventListener("submit", function (e) {
  const form = e.target;
  if (!form || !form.action) return;

  const csrfMeta = document.querySelector('meta[name="csrf-token"]');
  const csrfToken = csrfMeta ? csrfMeta.getAttribute("content") : "";

  // 1. Reedycja i zapis zmian komentarza
  if (form.classList.contains("comment-edit-form")) {
    e.preventDefault();
    e.stopPropagation();
    handleAsyncCommentEditSubmit(form, csrfToken);
    return;
  }
  // 2. Lajkowanie komentarza
  if (
    form.classList.contains("comment-like-form") ||
    (form.action.includes("/comments/") && form.action.includes("/like"))
  ) {
    e.preventDefault();
    e.stopPropagation();
    handleAsyncCommentLikeSubmit(form, csrfToken);
    return;
  }

  // 3. Dodawanie nowego komentarza (Ignoruje ścieżki reedycji i lajków)
  if (form.classList.contains("comment-form") || (form.action.includes("/comment") && !form.action.includes("/comments/"))) {
    e.preventDefault();
    e.stopPropagation();
    handleAsyncCommentSubmit(form, csrfToken);
    return;
  }

  // 4. Polubienie posta głównego (post-card)
  if (form.classList.contains("post-like-form")) {
    e.preventDefault();
    e.stopPropagation();
    handleAsyncPostLikeSubmit(form, csrfToken);
    return;
  }

  // 6. Usuwanie zasobów (Zunifikowana asynchroniczna kaskada dla postów oraz komentarzy)
  if (form.action.includes("/delete")) {
    e.preventDefault();
    e.stopPropagation();
    handleAsyncDeleteSubmit(form, csrfToken);
    return;
  }
});


window.closeShareModal = function () {
  const modal = document.getElementById("custom-share-modal");
  if (modal) modal.style.display = "none";
};

window.copyShareLinkToClipboard = function () {
  const copyInput = document.getElementById("share-copy-input");
  if (copyInput) {
    copyInput.select();
    copyInput.setSelectionRange(0, 99999);
    navigator.clipboard.writeText(copyInput.value).then(() => {
      window.Alert("Link skopiowany do schowka!", "System");
      window.closeShareModal();
    });
  }
};

window.sharePost = async function (postId, postTitle) {
  const shareUrl = `${window.location.origin}/posts/${postId}`;
  const decoder = document.createElement("div");
  decoder.innerHTML = postTitle;
  const cleanTitle = decoder.textContent || "Wpis";
  
  console.log(`Udostępnianie: ${shareUrl}`);
  
  if (navigator.share) {
    try {
      await navigator.share({
        title: cleanTitle,
        text: `Sprawdź artykuł na platformie: "${cleanTitle}"`,
        url: shareUrl,
      });
      return;
    } catch (err) {
      if (err.name !== "AbortError") {
        console.warn(
          "Systemowe udostępnianie zgłosiło błąd, uruchamiam fallback modal:",
          err,
        );
      } else {
        return;
      }
    }
  }

  const modal = document.getElementById("custom-share-modal");
  const copyInput = document.getElementById("share-copy-input");

  if (modal && copyInput) {
    copyInput.value = shareUrl;
    const popupFeatures =
      "width=600,height=450,resizable=yes,scrollbars=yes,status=no";

    const encodedUrl = encodeURIComponent(shareUrl);
    const encodedTitle = encodeURIComponent(cleanTitle);

    modal.querySelectorAll(".share-platform-btn").forEach((btn) => {
      const template = btn.getAttribute("data-url-template");
      if (!template) return;

      btn.onclick = function () {
        const targetUrl = template
          .replace(/\{url\}/g, encodedUrl)
          .replace(/\{title\}/g, encodedTitle);
        window.open(targetUrl, "_blank", popupFeatures);
      };
    });

    modal.style.display = "flex";
  }
};

/**
 * Osłona anty-kosztowa przed przypadkowym uruchomieniem audytu AI przez Czytelnika
 */
window.executeReaderFactCheckWithConfirm = async function (postId, buttonElement) {
  if (!postId || !buttonElement) return;
  
  if (window.appUser && window.appUser.isSuspended) {
    return window.showAccountSuspendedAlert("Uruchamianie weryfikacji faktograficznej AI");
  }
  
  const message =
    "Czy chcesz uruchomić zaawansowaną weryfikację faktograficzną dla tego wpisu? Algorytm Gemini przeszuka sieć za pomocą Google Search Grounding i zapisze raport pod artykułem. Tę akcję można wykonać tylko raz.";
  
  const confirmed = typeof window.Confirm === "function"
    ? await window.Confirm(message, "Uruchomić Fact-Checking AI?")
    : confirm(message);

  if (!confirmed) return;

  window.executeReaderFactCheckPayload(postId, buttonElement);
};

/**
 * Asynchroniczne wywołanie publicznej analityki tekstu (w tle, bez blokowania UI)
 */
// public/js/mainApi.js -> zaktualizowana funkcja executeReaderFactCheckPayload
window.executeReaderFactCheckPayload = async function (postId, buttonElement) {
  const csrfToken = document.querySelector('meta[name="csrf-token"]').getAttribute("content");

  buttonElement.disabled = true;

  try {
    const response = await fetch(`/posts/${postId}/factcheck-reader`, {
      method: "POST",
      headers: {
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
      },
    });

    if (response.ok) {
      // 1. Podmieniamy przycisk w stopce na zablokowaną odznakę "Weryfikacja w toku..."
      buttonElement.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span class="btn-text">Weryfikacja w toku...</span>';
      buttonElement.style.cssText =
        "background: var(--alert-warning-bg); color: var(--alert-warning-text); border: 1px solid var(--alert-warning-border); cursor: default; opacity: 0.85;";
      buttonElement.removeAttribute("onclick");

      // 2. Dodajemy ruchomą ikonkę przy tytule posta (jeśli jeszcze nie istnieje)
      if (!document.getElementById(`factcheck-title-spinner-${postId}`)) {
        const cardTitleEl = document.getElementById(`title-text-${postId}`);
        const singleTitleEl = document.querySelector(`#post-${postId} .portal-single-title`);
        const targetTitleEl = cardTitleEl || singleTitleEl;

        if (targetTitleEl) {
          const fontSize = singleTitleEl && !cardTitleEl ? "20px" : "15px";
          const marginLeft = singleTitleEl && !cardTitleEl ? "10px" : "8px";
          targetTitleEl.insertAdjacentHTML(
            "beforeend",
            `<span class="factcheck-title-spinner" id="factcheck-title-spinner-${postId}" title="Trwa weryfikacja faktograficzna AI w tle" style="margin-left: ${marginLeft}; font-size: ${fontSize}; color: var(--alert-warning-text); vertical-align: middle;"><i class="fa-solid fa-spinner fa-spin"></i></span>`
          );
        }
      }

      await window.Alert(
        "Operacja w toku. Wynik weryfikacji będzie widoczny za kilka minut.",
        "Centrum Analityczne AI"
      );
    } else {
      buttonElement.disabled = false;
      const errText = await response.text();
      window.Alert(`Nie udało się wywołać audytu AI: ${errText}`, "Błąd krytyczny");
    }
  } catch (err) {
    console.error("Błąd sieciowy Fact-Checkingu czytelnika:", err);
    buttonElement.disabled = false;
    window.Alert("Wystąpił błąd połączenia z serwerem operacyjnym.", "Błąd sieci");
  }
};

// Obsługa kliknięcia w funkcje wymagające weryfikacji konta (gwiazdki, komentarze, wiadomości)
// Obsługa kliknięcia w funkcje wymagające zalogowania lub weryfikacji konta
document.addEventListener("click", (e) => {
  const trigger = e.target.closest(".restricted-feature-trigger");
  if (!trigger) return;

  e.preventDefault();
  e.stopPropagation();

  const reason = trigger.getAttribute("data-reason");

  if (reason === "guest_like") {
    window.Alert(
      `<div style="text-align: left; line-height: 1.5;">
        <p style="margin-bottom: 14px;">Tej funkcji możesz użyć po zalogowaniu.</p>
        <p style="text-align: center; margin: 0;">
          <a href="/auth/login" style="display: inline-block; background: #1877f2; color: white; padding: 8px 20px; border-radius: 6px; font-weight: bold; text-decoration: none;">Zaloguj się</a>
        </p>
      </div>`,
      "🔒 Wymagane logowanie"
    );
    return;
  }
  if (window.appUser && window.appUser.isSuspended) {
    const actionMap = {
      like_public: "Ocenianie wpisów (przyznawanie gwiazdek)",
      comment_public: "Komentowanie i odpowiadanie w dyskusjach",
      like_comment: "Ocenianie komentarzy",
      private_mail_unverified: "Wysyłanie prywatnych wiadomości e-mail",
    };
    window.showAccountSuspendedAlert(actionMap[reason] || "Ta interakcja");
    return;
  }

  let message = "Ta funkcja wymaga pełnej weryfikacji tożsamości.";

  if (reason === "like_public" ) {
    message = "Docenianie wpisów publicznych (przyznawanie gwiazdek) jest dostępne wyłącznie dla użytkowników ze zweryfikowanym profilem.";
  } else if (reason === "comment_public") {
    message = "Komentowanie i odpowiadanie pod wpisami publicznymi wymaga pełnej weryfikacji konta.";
  } else if (reason === "like_comment") {
    message = "Ocenianie komentarzy pod wpisami publicznymi wymaga pełnej weryfikacji konta.";
  } else if (reason === "private_mail_unverified") {
    message = "Wysyłanie prywatnych wiadomości e-mail do innych autorów wymaga pełnej weryfikacji konta.";
  }

  window.Alert(
    `<div style="text-align: left; line-height: 1.5;">
      <p style="margin-bottom: 14px;">${message}</p>
      <p style="text-align: center; margin: 0;">
        <a href="/verify" style="display: inline-block; background: #1877f2; color: white; padding: 8px 20px; border-radius: 6px; font-weight: bold; text-decoration: none;">Zweryfikuj swoje konto</a>
      </p>
    </div>`,
    "🛡️ Wymagana weryfikacja profilu"
  );
});

/**
 * Obsługa asynchronicznego lajkowania komentarzy (.comment-like-form)
 */
async function handleAsyncCommentLikeSubmit(form, csrfToken) {
  if (form.dataset.loading === "true") return;
  form.dataset.loading = "true";

  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = true;

  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "X-CSRF-Token": csrfToken,
        "X-Requested-With": "XMLHttpRequest",
      },
    });

    if (response.ok) {
      const data = await response.json();
      if (data.success) {
        if (button) {
          button.textContent = data.liked ? "Cofnij lajk" : "Lubię to";
        }

        const actionsBar = form.closest(".comment-actions-links");
        if (actionsBar) {
          let counterSpan = actionsBar.querySelector(".comment-likes-counter");
          // Jeśli licznik istniał przed zmianą bez klasy, znajdź go po ikonie fa-thumbs-up
          if (!counterSpan) {
            const thumbIcon = actionsBar.querySelector(".fa-thumbs-up");
            if (thumbIcon) counterSpan = thumbIcon.closest("span");
          }

          if (data.likesCount > 0) {
            if (!counterSpan) {
              counterSpan = document.createElement("span");
              counterSpan.className = "comment-likes-counter";
              counterSpan.style.cssText =
                "color: #1877f2; font-weight: 600; display: inline-flex; align-items: center; gap: 4px;";
              actionsBar.appendChild(counterSpan);
            }
            counterSpan.innerHTML = `<i class="fa-solid fa-thumbs-up"></i> ${data.likesCount}`;
          } else if (counterSpan) {
            counterSpan.remove();
          }
        }
      }
    }
  } catch (err) {
    console.error("Błąd sieciowy podczas lajkowania komentarza:", err);
  } finally {
    form.dataset.loading = "false";
    if (button) {
      button.disabled = false;
      button.blur();
    }
  }
}

window.showAccountSuspendedAlert = function (actionLabel = "Ta funkcja") {
  const untilInfo = window.appUser?.suspendedUntil
    ? ` do dnia <b>${window.appUser.suspendedUntil}</b>`
    : "";

  return window.Alert(
    `<div style="text-align: left; line-height: 1.5;">
      <p style="margin-bottom: 10px;"><b>${actionLabel}</b> jest niedostępna, ponieważ Twoje konto jest tymczasowo zawieszone${untilInfo}.</p>
      <p style="font-size: 13px; color: var(--text-muted); margin: 0;">Zgodnie z § 7 pkt 5 Regulaminu Serwisu w okresie obowiązywania blokady interakcje z innymi użytkownikami są wstrzymane, a nowe treści możesz zapisywać wyłącznie w strefie prywatnej.</p>
    </div>`,
    "⛔ Konto tymczasowo zawieszone",
  );
};

/**
 * Rejestruje potwierdzoną wizytę prawdziwej przeglądarki (odfiltrowuje boty, prefetch i prerender z social mediów)
 */
(function initRealPageviewTracker() {
  let sent = false;
  let timerId = null;

  function sendPageviewHit() {
    if (sent) return;
    if (document.visibilityState !== "visible") return;
    sent = true;

    const csrfToken = document
      .querySelector('meta[name="csrf-token"]')
      ?.getAttribute("content");

    if (!csrfToken) return;

    fetch("/analytics/hit", {
      method: "POST",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": csrfToken,
      },
      body: JSON.stringify({
        path: window.location.pathname,
      }),
    }).catch(() => {});
  }

  function schedulePageviewHit() {
    if (sent || timerId !== null) return;
    timerId = setTimeout(() => {
      timerId = null;
      sendPageviewHit();
    }, 1500);
  }

  if (document.prerendering) {
    document.addEventListener("prerenderingchange", schedulePageviewHit, {
      once: true,
    });
  } else if (document.visibilityState === "visible") {
    schedulePageviewHit();
  } else {
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "visible") {
          schedulePageviewHit();
        }
      },
      { once: true },
    );
  }
})();
