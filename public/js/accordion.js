function initAccordionListeners() {
    if (typeof liczebnik === "function") {
    document.querySelectorAll(".likes-count[data-count]").forEach((el) => {
      const count = parseInt(el.getAttribute("data-count")) || 0;
      el.innerText = liczebnik(count, ["polubienie", "polubienia", "polubień"]);
      el.removeAttribute("data-count");
    });

    document.querySelectorAll(".comments-total-count[data-count]").forEach((el) => {
      const count = parseInt(el.getAttribute("data-count")) || 0;
      el.innerText = liczebnik(count, ["komentarz", "komentarze", "komentarzy"]);
      el.removeAttribute("data-count");
    });
    
    document.querySelectorAll(".views-count[data-count]").forEach((el) => {
      const count = parseInt(el.getAttribute("data-count")) || 0;
      el.innerText = liczebnik(count, ["wyświetlenie", "wyświetlenia", "wyświetleń"]);
      el.removeAttribute("data-count");
  });

  }
  const commentForms = document.querySelectorAll(".comment-submit-on-enter, .comment-edit-form");
  commentForms.forEach((form) => {
    bindCommentCharCounter(form);
    if (!form.dataset.listenerAttached) {
      const textarea = form.querySelector('textarea[name="content"]');
      if (textarea) {
        form.addEventListener("submit", function () {
          setTimeout(() => {
            textarea.style.height = "auto";
            bindCommentCharCounter(form);
          }, 50);
        });
      }
      form.dataset.listenerAttached = true;
    }
  });

  const headers = document.querySelectorAll(".accordion-header");
  headers.forEach((header) => {
    if (!header.dataset.listenerAttached) {
      header.addEventListener("click", function () {
        const currentItem = this.closest(".accordion-item");
        if (!currentItem) return;

        const currentContent = currentItem.querySelector(".accordion-content");
        if (!currentContent) return; // Zabezpieczenie przed brakiem .accordion-content

        const currentIcon = this.querySelector(".accordion-icon");
        const isOpen = currentContent.style.display === "block";

        document.querySelectorAll(".accordion-content").forEach((content) => {
          content.style.display = "none";
        });
        document.querySelectorAll(".accordion-icon").forEach((icon) => {
          if (icon) icon.style.transform = "rotate(0deg)";
        });

        if (!isOpen) {
          currentContent.style.display = "block";
          if (currentIcon) currentIcon.style.transform = "rotate(180deg)";
          currentItem.scrollIntoView({ behavior: "smooth", block: "nearest" });

          // Rejestracja wyświetlenia posta po rozwinięciu jego treści w akordeonie
          if (
            currentItem.id &&
            currentItem.id.startsWith("post-") &&
            currentItem.dataset.viewTracked !== "true"
          ) {
            currentItem.dataset.viewTracked = "true";
            const expandedPostId = currentItem.id.replace("post-", "");
            const csrfToken = document
              .querySelector('meta[name="csrf-token"]')
              ?.getAttribute("content");

            if (csrfToken && /^[a-f0-9]{24}$/i.test(expandedPostId)) {
              setTimeout(() => {
                if (currentContent.style.display === "block") {
                  fetch("/analytics/hit", {
                    method: "POST",
                    keepalive: true,
                    headers: {
                      "Content-Type": "application/json",
                      "X-CSRF-Token": csrfToken,
                    },
                    body: JSON.stringify({
                      event: "post_expand",
                      postId: expandedPostId,
                    }),
                  }).catch(() => {});
                }
              }, 1500);
            }
          }
        }
      });
      header.dataset.listenerAttached = true;
    }
  });
}

function handleUrlHashAnchor() {
  if (!window.location.hash) return;
  const targetId = window.location.hash.replace("#", "");

  function chaseAnchor() {
    const targetElement = document.getElementById(targetId);
    if (
      targetId.startsWith("post-") ||
      targetId.startsWith("discussion-") ||
      targetId.startsWith("comment-")
    ) {
      let postId = null;
      if (targetId.startsWith("post-")) {
        postId = targetId.replace("post-", "");
      } else {
        const wrapper = targetElement
          ? targetElement.closest('[id^="comments-wrapper-"]')
          : null;
        if (wrapper) postId = wrapper.id.replace("comments-wrapper-", "");
        else {
          const fallbackWrapper = document.querySelector(
            '[id^="comments-wrapper-"]',
          );
          if (fallbackWrapper)
            postId = fallbackWrapper.id.replace("comments-wrapper-", "");
        }
      }
      if (postId) {
        const commentsContainer = document.getElementById(
          `comments-wrapper-${postId}`,
        );
        if (commentsContainer) commentsContainer.style.display = "block";
      }
    }

    setTimeout(() => {
      const freshTargetElement = document.getElementById(targetId);
      if (!freshTargetElement) return;

      if (freshTargetElement.classList.contains("post-card")) {
        initAccordionListeners();
        const content = freshTargetElement.querySelector(".accordion-content");
        const icon = freshTargetElement.querySelector(".accordion-icon");
        if (content) {
          content.style.display = "block";
          if (icon) icon.style.transform = "rotate(180deg)";
        }
        freshTargetElement.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      } else {
        freshTargetElement.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
        if (targetId.startsWith("comment-")) {
          freshTargetElement.style.transition = "background-color 0.4s ease";
          const originalBg = freshTargetElement.style.backgroundColor;
          freshTargetElement.style.backgroundColor =
            "var(--color-bg-main, #f0f2f5)";
          freshTargetElement.style.padding = "8px";
          freshTargetElement.style.borderRadius = "8px";
          setTimeout(() => {
            freshTargetElement.style.backgroundColor = originalBg;
          }, 1500);
        }
      }
    }, 200);
  }
  setTimeout(chaseAnchor, 250);
}

const moveBadgeToFooter = () => {
  const badge = document.querySelector(".grecaptcha-badge");
  const footer = document.querySelector(".site-footer");
  if (badge && footer) footer.appendChild(badge);
  else setTimeout(moveBadgeToFooter, 300);
};

document.addEventListener("DOMContentLoaded", () => {
  initAccordionListeners();
  handleUrlHashAnchor();
  setTimeout(moveBadgeToFooter, 500);
});

window.refreshAccordionListeners = function () {
  initAccordionListeners();
};

function toggleCommentEdit(commentId) {
  const textBlock = document.getElementById(`comment-text-${commentId}`);
  const editBlock = document.getElementById(`comment-edit-block-${commentId}`);
  if (editBlock.style.display === "none") {
    editBlock.style.display = "block";
    textBlock.style.display = "none";
    const form = editBlock.querySelector("form");
    const textarea = editBlock.querySelector('textarea[name="content"]');
    if (form) bindCommentCharCounter(form);
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = textarea.scrollHeight + "px";
      textarea.focus();
      const val = textarea.value;
      textarea.value = "";
      textarea.value = val;
    }
  } else {
    editBlock.style.display = "none";
    textBlock.style.display = "block";
  }
}

function insertMention(postId, authorDisplayName) {
  const inputField = document.getElementById(`comment-input-field-${postId}`);
  if (inputField) {
    const cleanName = authorDisplayName.trim();
    const maxLen = parseInt(inputField.getAttribute("maxlength"), 10) || 2000;
    const nextValue = `@${cleanName} ` + inputField.value;
    if (nextValue.length > maxLen) {
      if (typeof window.Alert === "function") {
        window.Alert('Twój komentarz osiągnął maksymalną dopuszczalną długość. Skróć go, lub skorzystaj z opcji <strong>"Polemizuj"</strong>.');
      }
      return;
    }
    inputField.value = nextValue;
    inputField.dispatchEvent(new Event("input"));
    inputField.focus();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const dropdownBtn = document.getElementById("navDropdownBtn");
  const dropdownContent = document.getElementById("navDropdownContent");
  if (dropdownBtn && dropdownContent) {
    dropdownBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      dropdownContent.classList.toggle("show");
    });
    document.addEventListener("click", (e) => {
      if (!dropdownContent.contains(e.target) && e.target !== dropdownBtn) {
        dropdownContent.classList.remove("show");
      }
    });
  }
});

window.Alert = function (message, title = "Info") {
  return new Promise((resolve) => {
    const modal = document.getElementById("custom-alert-modal");
    const titleEl = document.getElementById("custom-alert-title");
    const messageEl = document.getElementById("custom-alert-message");
    const closeBtn = document.getElementById("custom-alert-close-btn");
    if (!modal || !titleEl || !messageEl || !closeBtn) {
      alert(message);
      return resolve();
    }
    titleEl.innerText = title;
    messageEl.innerHTML = message;
    modal.style.display = "flex";
    function handleClose() {
      modal.style.display = "none";
      closeBtn.removeEventListener("click", handleClose);
      resolve();
    }
    closeBtn.addEventListener("click", handleClose);
  });
};

window.Confirm = function (message, title = "Potwierdź") {
  return new Promise((resolve) => {
    const modal = document.getElementById("custom-confirm-modal");
    const titleEl = document.getElementById("custom-confirm-title");
    const messageEl = document.getElementById("custom-confirm-message");
    const successBtn = document.getElementById("custom-confirm-success-btn");
    const cancelBtn = document.getElementById("custom-confirm-cancel-btn");
    if (!modal || !titleEl || !messageEl || !successBtn || !cancelBtn) {
      return resolve(confirm(message));
    }
    titleEl.innerText = title;
    messageEl.innerText = message;
    modal.style.display = "flex";
    function cleanupListeners() {
      successBtn.removeEventListener("click", handleSuccess);
      cancelBtn.removeEventListener("click", handleCancel);
    }
    function handleSuccess() {
      modal.style.display = "none";
      cleanupListeners();
      resolve(true);
    }
    function handleCancel() {
      modal.style.display = "none";
      cleanupListeners();
      resolve(false);
    }
    successBtn.addEventListener("click", handleSuccess);
    cancelBtn.addEventListener("click", handleCancel);
  });
};

window.toggleCommentsVisibility = function (postId) {
  const commentsContainer = document.getElementById(
    `comments-wrapper-${postId}`,
  );
  if (!commentsContainer) return;
  if (window.getComputedStyle(commentsContainer).display === "none") {
    commentsContainer.style.display = "block";
    setTimeout(() => {
      const discussionHeading = document.getElementById(
        `discussion-heading-${postId}`,
      );
      if (discussionHeading) {
        const yPosition =
          discussionHeading.getBoundingClientRect().top +
          window.pageYOffset -
          80;
        window.scrollTo({ top: yPosition, behavior: "smooth" });
        const inputField = document.getElementById(
          `comment-input-field-${postId}`,
        );
        if (inputField) inputField.focus();
      }
    }, 80);
  } else {
    commentsContainer.style.display = "none";
  }
};

window.openLightbox = function (imageSrc) {
  const modal = document.getElementById("custom-lightbox-modal");
  const targetImg = document.getElementById("lightbox-target-image");
  if (modal && targetImg) {
    targetImg.src = imageSrc;
    modal.style.display = "flex";
    document.body.style.overflow = "hidden";
  }
};

window.closeLightbox = function () {
  const modal = document.getElementById("custom-lightbox-modal");
  if (modal) {
    modal.style.display = "none";
    document.body.style.overflow = "";
  }
};

window.openAboutModal = function () {
  const modal = document.getElementById("custom-about-modal");
  if (modal) modal.style.display = "flex";
};

window.closeAboutModal = function () {
  const modal = document.getElementById("custom-about-modal");
  if (modal) modal.style.display = "none";
};


document.addEventListener("DOMContentLoaded", () => {
  document.body.addEventListener(
    "click",
    function (e) {
      if (e.target && e.target.classList.contains("post-media")) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        window.openLightbox(e.target.src);
        return;
      }    
    },
    true,
  );
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") window.closeLightbox();
  });
});
window.toggleAbuseReportsVisibility = function () {
  const wrapper = document.getElementById("abuse-reports-wrapper");
  const icon = document.getElementById("abuse-accordion-icon");
  if (!wrapper || !icon) return;
  if (window.getComputedStyle(wrapper).display === "none") {
    wrapper.style.display = "block";
    icon.style.transform = "rotate(180deg)";
  } else {
    wrapper.style.display = "none";
    icon.style.transform = "rotate(0deg)";
  }
};
document.addEventListener("DOMContentLoaded", () => {
  const cookieBanner = document.getElementById("cookie-law-banner");
  if (cookieBanner && !localStorage.getItem("cookie_law_accepted"))
    cookieBanner.style.display = "block";
});
window.acceptCookieLaw = function () {
  const cookieBanner = document.getElementById("cookie-law-banner");
  if (cookieBanner) {
    cookieBanner.style.display = "none";
    localStorage.setItem("cookie_law_accepted", "true");
  }
};
// =========================================================================
// ZAAWANSOWANA EMULACJA DOTYKU 1:1 - WARUNKOWA INICJALIZACJA (MANDATORY)
// =========================================================================
document.addEventListener("DOMContentLoaded", () => {
  if (window.innerWidth > 900) return;

  const indicator = document.querySelector(".mobile-panel-indicator");
  const leftSidebar = document.querySelector(".left-sidebar");
  const rightSidebar = document.querySelector(".right-sidebar");
  const mainFeed = document.querySelector("main.feed");
  const mainContainer = document.querySelector(".main-container");
  
  if (!mainContainer || !mainFeed || !leftSidebar || !rightSidebar) {
    if (indicator) indicator.style.display = "none";
    return;
  }
  
  // SYSTEMOWA BLOKADA: Sprawdzamy, czy panele boczne zawierają realną zawartość (np. linki, kafelki, nagłówki)
  // Wykluczamy puste znaki i białe spacje.
  const hasLeftContent = leftSidebar.innerHTML.trim().length > 0;
  const hasRightContent = rightSidebar.innerHTML.trim().length > 0;

  // Jeśli OBA panele boczne są puste, wyłączamy karuzelę i przywracamy standardowy widok
  if (!hasLeftContent && !hasRightContent) {
    const indicator = document.querySelector(".mobile-panel-indicator");
    if (indicator) indicator.style.display = "none";
    mainContainer.style.setProperty("width", "100vw", "important");
    mainContainer.style.setProperty("max-width", "100%", "important");
    mainContainer.style.setProperty("transform", "none", "important");
    mainContainer.style.setProperty("display", "block", "important");
    return; // Przerywamy wykonywanie skryptu gestów i przesłony
  }

  // Wstrzykujemy przesłonę bezpośrednio jako dziecko feedu (tylko jeśli karuzela działa)
  const overlay = document.createElement("div");
  overlay.className = "sidebar-overlay";
  mainFeed.appendChild(overlay);

  let touchStartX = 0;
  let touchStartY = 0;
  let currentDeltaX = 0;
  let isDragging = false;
  let initialActiveSidebar = "none"; 
  const screenWidth = window.innerWidth;

  function setInteractiveStyles(deltaX, useTransition = false) {
    const transitionStyle = useTransition ? "transform 0.3s cubic-bezier(0.16, 1, 0.3, 1)" : "none";
    mainContainer.style.setProperty("transition", transitionStyle, "important");

    let baseOffset = -screenWidth; 

    if (initialActiveSidebar === "left") {
      baseOffset = 0;
    } else if (initialActiveSidebar === "right") {
      baseOffset = -screenWidth * 2;
    }

    let finalTransformX = baseOffset + deltaX;

    // Dodatkowe zabezpieczenie: nie pozwól przesunąć w stronę, która jest pusta
    if (!hasLeftContent && finalTransformX > -screenWidth) finalTransformX = -screenWidth;
    if (!hasRightContent && finalTransformX < -screenWidth) finalTransformX = -screenWidth;

    if (finalTransformX > 0) finalTransformX = 0;
    if (finalTransformX < -screenWidth * 2) finalTransformX = -screenWidth * 2;

    mainContainer.style.setProperty("transform", `translateX(${finalTransformX}px)`, "important");
  }

  function openLeft() {
    if (!hasLeftContent) return closeAllSidebars();
    mainContainer.style.transform = "";
    mainContainer.style.transition = "";
    document.body.classList.remove("has-right-sidebar");
    document.body.classList.add("has-left-sidebar");
    document.body.style.overflow = "hidden";
  }

  function openRight() {
    if (!hasRightContent) return closeAllSidebars();
    mainContainer.style.transform = "";
    mainContainer.style.transition = "";
    document.body.classList.remove("has-left-sidebar");
    document.body.classList.add("has-right-sidebar");
    document.body.style.overflow = "hidden";
  }

  function closeAllSidebars() {
    mainContainer.style.transform = "";
    mainContainer.style.transition = "";
    document.body.classList.remove("has-left-sidebar", "has-right-sidebar");
    document.body.style.overflow = "";
  }

  document.addEventListener("touchstart", (e) => {
    if (e.target.closest(".ql-editor") || e.target.closest("textarea, select")) return;
    
    touchStartX = e.changedTouches[0].screenX;
    touchStartY = e.changedTouches[0].screenY;
    currentDeltaX = 0;
    isDragging = false;

    if (document.body.classList.contains("has-left-sidebar")) {
      initialActiveSidebar = "left";
    } else if (document.body.classList.contains("has-right-sidebar")) {
      initialActiveSidebar = "right";
    } else {
      initialActiveSidebar = "none";
    }
  }, { passive: true });

  document.addEventListener("touchmove", (e) => {
    if (e.target.closest(".ql-editor") || e.target.closest("textarea, select")) return;

    const currentX = e.changedTouches[0].screenX;
    const currentY = e.changedTouches[0].screenY;
    
    const diffX = currentX - touchStartX;
    const diffY = Math.abs(currentY - touchStartY);

    if (!isDragging && Math.abs(diffX) > diffY && Math.abs(diffX) > 15) {
      isDragging = true;
      if (document.activeElement) document.activeElement.blur(); // Chowa klawiaturę przy przesuwaniu panelu
    }

    if (isDragging) {
      if (e.cancelable) e.preventDefault();
      currentDeltaX = diffX;
      setInteractiveStyles(currentDeltaX, false);
    }
  }, { passive: false });

  document.addEventListener("touchend", () => {
    if (!isDragging) return;
    isDragging = false;

    const dragThreshold = screenWidth * 0.25; 
    setInteractiveStyles(currentDeltaX, true);

    setTimeout(() => {
      if (initialActiveSidebar === "none") {
        if (currentDeltaX > dragThreshold && hasLeftContent) {
          openLeft();
        } else if (currentDeltaX < -dragThreshold && hasRightContent) {
          openRight();
        } else {
          closeAllSidebars();
        }
      } else if (initialActiveSidebar === "left") {
        if (currentDeltaX < -dragThreshold) {
          closeAllSidebars();
        } else {
          openLeft();
        }
      } else if (initialActiveSidebar === "right") {
        if (currentDeltaX > dragThreshold) {
          closeAllSidebars();
        } else {
          openRight();
        }
      }
    }, 50);
  }, { passive: true });

  overlay.addEventListener("click", () => {
    closeAllSidebars();
  });

  document.querySelectorAll(".sidebar-item, .dropdown-item").forEach((item) => {
    item.addEventListener("click", () => {
      closeAllSidebars();
    });
  });
});

// =========================================================================
// AUTOMATYCZNE DOCZYTYWANIE ("POKAŻ WIĘCEJ") PRZY PRZEWIJANIU W DÓŁ (DESKTOP + MOBILE)
// =========================================================================
document.addEventListener("DOMContentLoaded", () => {
  const triggerLoadMoreIfReady = () => {
    const loadMoreContainer = document.getElementById("load-more-container");
    const loadMoreBtn = document.getElementById("load-more-btn");

    if (
      !loadMoreContainer ||
      !loadMoreBtn ||
      loadMoreContainer.style.display === "none" ||
      loadMoreBtn.disabled
    ) {
      return;
    }

    if (typeof loadMorePosts === "function") {
      loadMorePosts();
    }
  };

  // 1. Reakcja natychmiastowa na desktopie i mobile, gdy przycisk zbliża się do krawędzi ekranu
  const loadMoreBtn = document.getElementById("load-more-btn");
  if (loadMoreBtn && "IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            triggerLoadMoreIfReady();
          }
        });
      },
      { rootMargin: "0px 0px 250px 0px", threshold: 0.1 },
    );
    observer.observe(loadMoreBtn);
  }

  // 2. Dodatkowe wyzwolenie gestem dotykowym na urządzeniach mobilnych
  if (window.innerWidth <= 900) {
    let pullStartY = 0;
    document.addEventListener(
      "touchstart",
      (e) => {
        pullStartY = e.changedTouches[0].screenY;
      },
      { passive: true },
    );

    document.addEventListener(
      "touchend",
      (e) => {
        if (
          document.body.classList.contains("has-left-sidebar") ||
          document.body.classList.contains("has-right-sidebar")
        ) {
          return;
        }

        const deltaY = pullStartY - e.changedTouches[0].screenY;
        const nearBottom =
          window.innerHeight + window.scrollY >=
          document.documentElement.scrollHeight - 160;

        if (deltaY > 40 && nearBottom) {
          triggerLoadMoreIfReady();
        }
      },
      { passive: true },
    );
  }
});

// Pomocnik aktualizujący licznik, twardo przycinający tekst do limitu maxlength i wyświetlający ostrzeżenie
function bindCommentCharCounter(form) {
  if (!form) return;
  const textarea = form.querySelector('textarea[name="content"]');
  const counter = form.querySelector(".comment-char-counter");
  if (!textarea) return;

  const maxLen = parseInt(textarea.getAttribute("maxlength"), 10) || 2000;
  let limitWarned = textarea.value.length >= maxLen;

  const notifyLimitReached = () => {
    if (limitWarned) return;
    limitWarned = true;

    const msg =
      'Twój komentarz osiągnął maksymalną dopuszczalną długość. Skróć go, lub skorzystaj z opcji <strong>"Polemizuj"</strong>.';
    if (typeof window.Alert === "function") {
      window.Alert(msg, "Limit długości komentarza");
    } else {
      alert(msg.replace(/<\/?[^>]+(>|$)/g, ""));
    }
  };

  const updateCounter = () => {
    if (textarea.value.length > maxLen) {
      textarea.value = textarea.value.slice(0, maxLen);
    }

    const len = textarea.value.length;
    if (len >= maxLen) {
      notifyLimitReached();
    } else {
      limitWarned = false;
    }

    if (counter) {
      counter.textContent = `${len} / ${maxLen}`;
      counter.style.color =
        len >= maxLen
          ? "var(--alert-danger-text, #bc2525)"
          : len >= maxLen * 0.9
            ? "var(--alert-warning-text, #997404)"
            : "var(--text-muted)";
      counter.style.fontWeight = len >= maxLen * 0.9 ? "700" : "normal";
    }
  };

  if (!textarea.dataset.counterAttached) {
    textarea.addEventListener("input", () => {
      updateCounter();
      textarea.style.height = "auto";
      textarea.style.height = textarea.scrollHeight + "px";
    });

    // Obsługa próby dopisania kolejnego znaku, gdy pole ma już pełne 2000 znaków
    textarea.addEventListener("beforeinput", (e) => {
      if (
        e.inputType &&
        e.inputType.startsWith("insert") &&
        textarea.value.length >= maxLen &&
        textarea.selectionStart === textarea.selectionEnd
      ) {
        notifyLimitReached();
      }
    });

    textarea.dataset.counterAttached = "true";
  }

  updateCounter();
}
