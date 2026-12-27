/**
 * PickList - Popup Controller
 * Supports Apple Reminders & Google Tasks destinations
 */

document.addEventListener("DOMContentLoaded", () => {
  const syncBtn = document.getElementById("syncBtn");
  const btnText = document.getElementById("btnText");
  const btnIcon = document.getElementById("btnIcon");
  const printBtn = document.getElementById("printBtn");
  const printBtnText = document.getElementById("printBtnText");
  const printIcon = document.getElementById("printIcon");
  const btnSourceNifty = document.getElementById("btnSourceNifty");
  const btnSourceDepop = document.getElementById("btnSourceDepop");
  const sourceMetaLine = document.getElementById("sourceMetaLine");
  const depopSkuHint = document.getElementById("depopSkuHint");
  const timeframeCard = document.querySelector(".timeframe-card");
  const statusBox = document.getElementById("statusBox");
  const lookbackSelect = document.getElementById("lookbackSelect");
  const customRow = document.getElementById("customRow");
  const customHoursInput = document.getElementById("customHoursInput");
  const scheduleSelect = document.getElementById("scheduleSelect");
  const customScheduleRow = document.getElementById("customScheduleRow");
  const customScheduleTime = document.getElementById("customScheduleTime");
  const scheduleDaysRow = document.getElementById("scheduleDaysRow");
  const scheduleDaysSelect = document.getElementById("scheduleDaysSelect");
  const sortSelect = document.getElementById("sortSelect");
  const dotNifty = document.getElementById("dotNifty");
  const textNifty = document.getElementById("textNifty");
  const dotBridge = document.getElementById("dotBridge");
  const textBridge = document.getElementById("textBridge");
  const referralBox = document.getElementById("referralBox");
  const openGuideLink = document.getElementById("openGuideLink");
  const openSetupLink = document.getElementById("openSetupLink");
  const advancedDetails = document.getElementById("advancedDetails");
  const pillNifty = document.getElementById("pillNifty");
  const pillBridge = document.getElementById("pillBridge");
  const btnDestApple = document.getElementById("btnDestApple");
  const btnDestGoogle = document.getElementById("btnDestGoogle");
  const targetListLabel = document.getElementById("targetListLabel");
  const optSinceLastSync = document.getElementById("optSinceLastSync");
  const timeframeBadge = document.getElementById("timeframeBadge");
  const lookbackPreviewText = document.getElementById("lookbackPreviewText");
  let lastSyncTimestampCached = null;

  // Paywall & License Management
  const paywallContainer = document.getElementById("paywallContainer");
  const mainControlsContainer = document.getElementById("mainControlsContainer");
  const btnPopupCheckout = document.getElementById("btnPopupCheckout");
  const btnPopupLogin = document.getElementById("btnPopupLogin");
  const badgeVer = document.querySelector(".badge-ver");
  const niftyProBadge = document.getElementById("niftyProBadge");
  const depopFreeBadge = document.getElementById("depopFreeBadge");
  const proInlineHint = document.getElementById("proInlineHint");
  const linkRestoreFromDepop = document.getElementById("linkRestoreFromDepop");
  const destControl = document.getElementById("destControl");
  const pillsRow = document.querySelector(".pills-row");
  const actionsStack = document.getElementById("actionsStack");
  const scheduleControlGroup = document.getElementById("scheduleControlGroup");

  let isUserPaid = false;

  function setPaidState(isPaid) {
    isUserPaid = Boolean(isPaid);
    if (isUserPaid) {
      if (paywallContainer) paywallContainer.style.display = "none";
      if (mainControlsContainer) mainControlsContainer.style.display = "";
      if (niftyProBadge) niftyProBadge.style.display = "none";
      if (depopFreeBadge) depopFreeBadge.style.display = "none";
      if (proInlineHint) proInlineHint.style.display = "none";
      if (destControl) destControl.style.display = "";
      if (syncBtn) {
        syncBtn.disabled = false;
        syncBtn.className = "btn-sync";
      }
      if (printBtn) {
        printBtn.disabled = false;
        printBtn.className = "btn-print-sheet";
      }
      if (btnIcon) btnIcon.textContent = "⚡";
      if (btnText) btnText.textContent = "Sync Pull List Now";
      if (badgeVer) {
        badgeVer.textContent = "✓ PRO";
        badgeVer.classList.remove("free-mode");
        badgeVer.style.color = "#10b981";
        badgeVer.style.background = "rgba(16, 185, 129, 0.1)";
        badgeVer.style.borderColor = "rgba(16, 185, 129, 0.25)";
        badgeVer.style.fontWeight = "700";
        badgeVer.title = "PickList Pro Lifetime Active";
      }
    } else {
      if (niftyProBadge) niftyProBadge.style.display = "inline-block";
      if (depopFreeBadge) depopFreeBadge.style.display = "inline-block";
      if (badgeVer) {
        badgeVer.textContent = "FREE";
        badgeVer.classList.add("free-mode");
        badgeVer.style.color = "";
        badgeVer.style.background = "";
        badgeVer.style.borderColor = "";
        badgeVer.style.fontWeight = "";
        badgeVer.title = "Free Depop mode · Click to learn about PickList Pro";
      }
    }
    updateSourceUI();
  }

  if (badgeVer) {
    badgeVer.addEventListener("click", () => {
      if (!isUserPaid) {
        chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html#step-3") });
      }
    });
  }

  if (linkRestoreFromDepop) {
    linkRestoreFromDepop.addEventListener("click", (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html?restore=true#step-3") });
    });
  }

  // Pre-load from storage cache for instant, zero-flicker UI
  chrome.storage.local.get(["isPaid", "userEmail"], (res) => {
    setPaidState(Boolean(res && res.isPaid));
  });

  const stripePaymentLink = (typeof CONFIG !== "undefined" && CONFIG.STRIPE_PAYMENT_LINK)
    ? CONFIG.STRIPE_PAYMENT_LINK
    : "https://buy.stripe.com/4gM6oB1CdbNL1MI0h9dAk00";

  if (btnPopupCheckout) {
    btnPopupCheckout.addEventListener("click", () => {
      chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html#step-3") });
    });
  }

  if (btnPopupLogin) {
    btnPopupLogin.addEventListener("click", () => {
      chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html?restore=true#step-3") });
    });
  }

  const btnPaywallViewDemo = document.getElementById("btnPaywallViewDemo");
  if (btnPaywallViewDemo) {
    btnPaywallViewDemo.addEventListener("click", (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html") });
    });
  }

  let currentDestination = "apple";
  let currentOrderSource = "nifty";
  let sourceInitialized = false;
  let lastDetect = null;
  let lastStatusRes = null;
  let lastKnownCount = 0;
  let lastKnownMatchedSkuCount = null;
  let statusFromLiveAction = false;

  function updateDepopSkuHint() {
    if (!depopSkuHint) return;
    const isDepop = currentOrderSource === "depop";
    const depopHasItems = lastDetect?.cachedSource === "depop" ? lastKnownCount > 0 : false;
    const noSkusMatched = lastKnownMatchedSkuCount === 0;
    const show = isDepop && (
      (depopHasItems && noSkusMatched) ||
      (lastDetect?.cachedSource === "depop" && typeof lastDetect?.cachedMatchedSkuCount === "number" && lastDetect.cachedItemCount > 0 && lastDetect.cachedMatchedSkuCount === 0)
    );
    depopSkuHint.style.display = show ? "flex" : "none";
  }

  function updatePrintButtonLabel(count) {
    if (!printBtnText) return;
    printBtnText.textContent = count > 0 ? `Print Pull Sheet (${count})` : "Print Pull Sheet";
  }

  function updateSourceUI() {
    if (btnSourceNifty && btnSourceDepop) {
      btnSourceNifty.classList.toggle("active", currentOrderSource === "nifty");
      btnSourceDepop.classList.toggle("active", currentOrderSource === "depop");
    }

    const showPaywallOnNifty = !isUserPaid && currentOrderSource === "nifty";
    if (paywallContainer) {
      paywallContainer.style.display = showPaywallOnNifty ? "block" : "none";
    }
    if (mainControlsContainer) {
      mainControlsContainer.style.display = showPaywallOnNifty ? "none" : "";
    }

    if (timeframeCard) {
      timeframeCard.style.display = currentOrderSource === "depop" ? "none" : "";
    }

    const isFreeDepop = !isUserPaid && currentOrderSource === "depop";

    if (destControl) {
      destControl.style.display = isFreeDepop ? "none" : "";
    }

    if (pillBridge) {
      pillBridge.style.display = isFreeDepop ? "none" : "";
    }
    if (pillsRow) {
      pillsRow.classList.toggle("single-pill", isFreeDepop);
    }
    if (actionsStack) {
      actionsStack.classList.toggle("print-first", isFreeDepop);
    }
    if (scheduleControlGroup) {
      scheduleControlGroup.style.display = isFreeDepop ? "none" : "";
    }
    if (targetListLabel) {
      targetListLabel.textContent = isFreeDepop
        ? "Free Printable Pick Lists"
        : (currentDestination === "google"
          ? 'Google Tasks: "Daily Pull List"'
          : 'Reminders: "Daily Pull List"');
    }

    if (proInlineHint) {
      proInlineHint.style.display = isFreeDepop ? "block" : "none";
    }

    if (!isUserPaid && currentOrderSource === "depop") {
      if (printBtn) {
        printBtn.disabled = false;
        printBtn.className = "btn-sync";
      }
      if (syncBtn) {
        syncBtn.disabled = false;
        syncBtn.className = "btn-locked-secondary";
      }
      if (btnIcon) btnIcon.textContent = "🔒";
      if (btnText) btnText.textContent = "Sync to Reminders / Tasks (Pro)";
    } else if (isUserPaid) {
      if (printBtn) {
        printBtn.disabled = false;
        printBtn.className = "btn-print-sheet";
      }
      if (syncBtn) {
        syncBtn.disabled = false;
        syncBtn.className = "btn-sync";
      }
      if (btnIcon) btnIcon.textContent = "⚡";
      if (btnText) btnText.textContent = "Sync Pull List Now";
    }

    if (currentOrderSource === "depop") {
      if (referralBox) referralBox.style.display = "none";
      if (dotNifty && textNifty) {
        if (lastDetect?.depopIsSellingHub && lastDetect?.depopAuthenticated) {
          dotNifty.className = "dot active";
          textNifty.textContent = "Depop Hub Ready";
        } else if (lastDetect?.depopIsSellingHub && !lastDetect?.depopAuthenticated) {
          dotNifty.className = "dot error";
          textNifty.textContent = "Log In to Depop ↗";
        } else {
          dotNifty.className = "dot";
          textNifty.textContent = "Open Depop Sold Items ↗";
        }
        if (pillNifty) {
          pillNifty.href = "https://www.depop.com/sellinghub/sold-items/";
          pillNifty.title = "Open Depop Sold Items";
        }
      }
      if (sourceMetaLine) {
        const preview = lastDetect?.depopPreviewCount;
        if (lastDetect?.depopNeedsRefresh) {
          sourceMetaLine.textContent = "Source: Depop · Refresh Depop tab to scan";
        } else if (typeof preview === "number" && preview > 0) {
          sourceMetaLine.textContent = `Source: Depop Selling Hub · ${preview} unshipped detected`;
        } else if (lastDetect?.depopAvailable) {
          sourceMetaLine.textContent = lastDetect.depopIsSellingHub
            ? "Source: Depop Selling Hub"
            : "Source: Depop · Open /sellinghub/sold-items/";
        } else {
          sourceMetaLine.textContent = "Source: Depop · Open depop.com/sellinghub/sold-items/";
        }
      }
      updatePrintButtonLabel(
        typeof lastDetect?.depopPreviewCount === "number" && lastDetect.depopPreviewCount > 0
          ? lastDetect.depopPreviewCount
          : (lastDetect?.cachedSource === "depop" ? lastKnownCount : 0)
      );
    } else {
      if (lastStatusRes) {
        if (lastStatusRes.authenticated) {
          dotNifty.className = "dot active";
          textNifty.textContent = "Nifty Active";
          if (pillNifty) {
            pillNifty.href = "https://app.nifty.ai";
            pillNifty.title = "Click to open Nifty.ai";
          }
          if (referralBox) referralBox.style.display = "none";
        } else {
          dotNifty.className = "dot error";
          textNifty.textContent = "Log In Required";
          if (pillNifty) {
            pillNifty.href = (typeof CONFIG !== "undefined" && CONFIG.NIFTY_REFERRAL_URL)
              ? CONFIG.NIFTY_REFERRAL_URL
              : "https://nifty.ai/?referral=SOURCEDANDSOLD";
            pillNifty.title = "Click to open Nifty.ai";
          }
          if (referralBox) referralBox.style.display = "block";
        }
      }
      if (sourceMetaLine) {
        sourceMetaLine.textContent = lastDetect?.depopAvailable
          ? "Source: Nifty.ai (Depop tab also open)"
          : (isUserPaid ? "Source: Nifty.ai" : "Nifty.ai · PickList Pro");
      }
      updatePrintButtonLabel(lastDetect?.cachedSource === "nifty" ? lastKnownCount : 0);
    }

    clearStaleSourceErrorIfHealthy();
    updateDepopSkuHint();
  }

  function resetStatusBox() {
    if (!statusBox) return;
    statusBox.textContent = "Ready to sync";
    statusBox.className = "status-box";
    statusBox.removeAttribute("title");
  }

  function clearStaleSourceErrorIfHealthy() {
    if (!statusBox || !statusBox.classList.contains("error")) return;
    const msg = statusBox.textContent || "";
    const isDepopErr = /depop/i.test(msg);
    const isNiftyErr = /nifty/i.test(msg);

    const depopHealthy = typeof lastDetect?.depopBridgeReady === "boolean"
      ? lastDetect.depopBridgeReady
      : Boolean(lastDetect?.depopAuthenticated && !lastDetect?.depopNeedsRefresh);
    const niftyHealthy = Boolean(lastStatusRes?.authenticated);

    const switchedSource =
      (isDepopErr && currentOrderSource === "nifty") ||
      (isNiftyErr && currentOrderSource === "depop");
    const sourceNowHealthy =
      !statusFromLiveAction &&
      ((isDepopErr && depopHealthy) || (isNiftyErr && niftyHealthy));

    if (switchedSource || sourceNowHealthy) {
      statusFromLiveAction = false;
      resetStatusBox();
      if (sourceNowHealthy) {
        chrome.storage.local.remove("lastError");
      }
    }
  }

  function setOrderSource(src, persist = true) {
    currentOrderSource = src === "depop" ? "depop" : "nifty";
    if (persist) {
      chrome.storage.local.set({ orderSource: currentOrderSource });
    }
    updateSourceUI();
  }

  if (btnSourceNifty) {
    btnSourceNifty.addEventListener("click", () => setOrderSource("nifty", true));
  }
  if (btnSourceDepop) {
    btnSourceDepop.addEventListener("click", () => setOrderSource("depop", true));
  }

  // Destination Switcher (Apple Reminders vs. Google Tasks)
  function setDestination(dest) {
    currentDestination = dest;
    chrome.storage.local.set({ syncDestination: dest });
    chrome.runtime.sendMessage({ action: "setDestination", destination: dest });

    if (btnDestApple && btnDestGoogle) {
      btnDestApple.classList.toggle("active", dest === "apple");
      btnDestGoogle.classList.toggle("active", dest === "google");
    }

    if (targetListLabel) {
      targetListLabel.textContent = dest === "google" 
        ? 'Google Tasks: "Daily Pull List"' 
        : 'Reminders: "Daily Pull List"';
    }

    refreshStatus();
  }

  if (btnDestApple) {
    btnDestApple.addEventListener("click", () => setDestination("apple"));
  }
  if (btnDestGoogle) {
    btnDestGoogle.addEventListener("click", () => setDestination("google"));
  }

  // Click destination status pill
  if (pillBridge) {
    pillBridge.style.cursor = "pointer";
    pillBridge.addEventListener("click", () => {
      if (currentDestination === "google") {
        // Trigger Google Tasks connection directly or open walkthrough
        chrome.runtime.sendMessage({ action: "connectGoogleTasks" }, (res) => {
          if (res && res.success) {
            refreshStatus();
            statusBox.textContent = "✓ Connected to Google Tasks!";
            statusBox.className = "status-box success";
            setTimeout(() => {
              statusBox.textContent = "Ready to sync";
              statusBox.className = "status-box";
            }, 2500);
          } else {
            chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html#step-2-google") });
          }
        });
      } else {
        chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html#step-2-apple") });
      }
    });
  }

  // Open dedicated feature guide and video walkthrough
  if (openGuideLink) {
    openGuideLink.addEventListener("click", (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: chrome.runtime.getURL("src/guide.html") });
    });
  }

  // Open full onboarding & setup wizard in a new tab
  if (openSetupLink) {
    openSetupLink.addEventListener("click", (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html") });
    });
  }

  // Restore and persist Advanced Settings open/close toggle
  if (advancedDetails) {
    chrome.storage.local.get("advancedOpen", (res) => {
      if (res && res.advancedOpen) {
        advancedDetails.open = true;
      }
    });
    advancedDetails.addEventListener("toggle", () => {
      chrome.storage.local.set({ advancedOpen: advancedDetails.open });
    });
  }

  // Inject Referral Link from CONFIG
  const referralLinkEl = document.getElementById("popupReferralLink");
  if (referralLinkEl && typeof CONFIG !== "undefined" && CONFIG.NIFTY_REFERRAL_URL) {
    referralLinkEl.href = CONFIG.NIFTY_REFERRAL_URL;
  }

  // Copy Promo Code Button Handler
  const btnCopyPromoCode = document.getElementById("btnCopyPromoCode");
  if (btnCopyPromoCode) {
    btnCopyPromoCode.addEventListener("click", () => {
      if (navigator.clipboard) {
        navigator.clipboard.writeText("SOURCEDANDSOLD").then(() => {
          btnCopyPromoCode.textContent = "✓ Copied!";
          btnCopyPromoCode.style.background = "#bbf7d0";
          setTimeout(() => {
            btnCopyPromoCode.textContent = "📋 Copy";
            btnCopyPromoCode.style.background = "";
          }, 2000);
        });
      }
    });
  }

  const footerPartnerLink = document.getElementById("footerPartnerLink");
  if (footerPartnerLink && typeof CONFIG !== "undefined" && CONFIG.NIFTY_REFERRAL_URL) {
    footerPartnerLink.href = CONFIG.NIFTY_REFERRAL_URL;
  }

  function formatTimeDescription(d) {
    if (!d || isNaN(d.getTime())) return "previous sync";
    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const isYesterday = d.toDateString() === yesterday.toDateString();

    const timeStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (isToday) return `Today at ${timeStr}`;
    if (isYesterday) return `Yesterday at ${timeStr}`;

    const dateStr = d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    return `${dateStr} at ${timeStr}`;
  }

  function updateLookbackPreview() {
    if (!lookbackSelect || !lookbackPreviewText) return;
    const now = new Date();
    const val = lookbackSelect.value;
    let badgeText = "1 Day";

    if (val === "since-last-sync") {
      if (lastSyncTimestampCached) {
        const d = new Date(lastSyncTimestampCached);
        badgeText = "Since Sync";
        lookbackPreviewText.innerHTML = `Pulls items sold since <strong>${formatTimeDescription(d)}</strong>`;
      } else {
        const d = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        badgeText = "Since Sync";
        lookbackPreviewText.innerHTML = `First sync: Pulls past 24h, then automatically syncs only newly sold items`;
      }
    } else if (val === "24") {
      const d = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      badgeText = "24 Hours";
      lookbackPreviewText.innerHTML = `Pulls items sold since <strong>${formatTimeDescription(d)}</strong>`;
    } else if (val === "48") {
      const d = new Date(now.getTime() - 48 * 60 * 60 * 1000);
      badgeText = "48 Hours";
      lookbackPreviewText.innerHTML = `Pulls items sold since <strong>${formatTimeDescription(d)}</strong>`;
    } else if (val === "72") {
      const d = new Date(now.getTime() - 72 * 60 * 60 * 1000);
      badgeText = "72 Hours";
      lookbackPreviewText.innerHTML = `Pulls items sold since <strong>${formatTimeDescription(d)}</strong>`;
    } else if (val === "auto") {
      const isMonday = now.getDay() === 1;
      const hours = isMonday ? 72 : 24;
      const d = new Date(now.getTime() - hours * 60 * 60 * 1000);
      badgeText = isMonday ? "72h Auto" : "24h Auto";
      lookbackPreviewText.innerHTML = `Smart Auto (${hours}h): Pulls items sold since <strong>${formatTimeDescription(d)}</strong>`;
    } else if (val === "custom") {
      const hours = parseInt(customHoursInput ? customHoursInput.value : 36, 10) || 24;
      const d = new Date(now.getTime() - hours * 60 * 60 * 1000);
      badgeText = `${hours}h Custom`;
      lookbackPreviewText.innerHTML = `Custom (${hours}h): Pulls items sold since <strong>${formatTimeDescription(d)}</strong>`;
    }

    if (timeframeBadge) {
      timeframeBadge.textContent = badgeText;
    }
  }

  // Toggle custom hours input visibility and update preview
  function updateCustomLookbackVisibility() {
    if (lookbackSelect.value === "custom") {
      customRow.style.display = "flex";
      customHoursInput.focus();
    } else {
      customRow.style.display = "none";
    }
    chrome.storage.local.set({ savedLookback: lookbackSelect.value });
    updateLookbackPreview();
  }

  lookbackSelect.addEventListener("change", updateCustomLookbackVisibility);

  customHoursInput.addEventListener("input", () => {
    const val = parseInt(customHoursInput.value, 10);
    if (val > 0) {
      chrome.storage.local.set({ savedCustomHours: val });
    }
    updateLookbackPreview();
  });

  function formatTime24To12(timeStr) {
    const m = String(timeStr || "").match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return timeStr || "8:00 AM";
    const h24 = parseInt(m[1], 10);
    const mm = m[2];
    const suffix = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${mm} ${suffix}`;
  }

  function updateScheduleSubControls() {
    if (!scheduleSelect) return;
    if (customScheduleRow) {
      customScheduleRow.style.display = scheduleSelect.value === "custom" ? "block" : "none";
    }
    if (scheduleDaysRow) {
      scheduleDaysRow.style.display = scheduleSelect.value === "off" ? "none" : "block";
    }
  }

  // Save schedule preference on change
  scheduleSelect.addEventListener("change", () => {
    chrome.storage.local.set({ scheduledTime: scheduleSelect.value });
    updateScheduleSubControls();
    let msg;
    if (scheduleSelect.value === "off") {
      msg = "Auto-send turned off (manual only)";
    } else if (scheduleSelect.value === "custom") {
      const formatted = formatTime24To12(customScheduleTime ? customScheduleTime.value : "08:00");
      msg = `Schedule updated to ${formatted}`;
    } else {
      const label = scheduleSelect.options[scheduleSelect.selectedIndex].text;
      msg = `Schedule updated to ${label}`;
    }
    statusBox.textContent = msg;
    statusBox.className = "status-box success";
    setTimeout(() => {
      if (!statusFromLiveAction) {
        statusBox.textContent = "Ready to sync";
        statusBox.className = "status-box";
      }
    }, 2500);
  });

  if (customScheduleTime) {
    customScheduleTime.addEventListener("change", () => {
      const val = customScheduleTime.value || "08:00";
      chrome.storage.local.set({ scheduledCustomTime: val });
      statusBox.textContent = `Schedule updated to ${formatTime24To12(val)}`;
      statusBox.className = "status-box success";
      setTimeout(() => {
        if (!statusFromLiveAction) {
          statusBox.textContent = "Ready to sync";
          statusBox.className = "status-box";
        }
      }, 2500);
    });
  }

  if (scheduleDaysSelect) {
    scheduleDaysSelect.addEventListener("change", () => {
      chrome.storage.local.set({ scheduledDays: scheduleDaysSelect.value });
      const label = scheduleDaysSelect.options[scheduleDaysSelect.selectedIndex].text;
      statusBox.textContent = `Auto-send days: ${label}`;
      statusBox.className = "status-box success";
      setTimeout(() => {
        if (!statusFromLiveAction) {
          statusBox.textContent = "Ready to sync";
          statusBox.className = "status-box";
        }
      }, 2500);
    });
  }

  // Save sort order preference on change
  if (sortSelect) {
    sortSelect.addEventListener("change", () => {
      chrome.storage.local.set({ sortOrder: sortSelect.value });
      const label = sortSelect.options[sortSelect.selectedIndex].text;
      statusBox.textContent = `Sort updated: ${label}`;
      statusBox.className = "status-box success";
      setTimeout(() => {
        statusBox.textContent = "Ready to sync";
        statusBox.className = "status-box";
      }, 2000);
    });
  }

  /**
   * Converts low-level OS, Chrome, and LevelDB errors into clear, actionable user messages.
   */
  function formatFriendlyError(raw) {
    if (!raw) return "An unexpected error occurred. Please try again.";
    const msg = typeof raw === "string" ? raw : (raw.message || String(raw));

    // 1. Out of disk space (Chrome LevelDB / OS disk errors)
    if (
      msg.includes("FILE_ERROR_NO_SPACE") ||
      msg.includes("NO_SPACE") ||
      msg.includes("ENOSPC") ||
      /disk.*full/i.test(msg) ||
      /no space left/i.test(msg)
    ) {
      return "⚠️ Your Mac is out of disk space. Please empty your Trash or delete unused files to allow Chrome to save data. (Click to dismiss)";
    }

    // 2. Chrome storage quota exceeded
    if (msg.includes("QUOTA_BYTES") || msg.includes("QUOTA_EXCEEDED")) {
      return "⚠️ Extension storage limit reached. Please clear old completed items or sync history.";
    }

    // 3. LevelDB internal database corruption / lock error
    if (msg.includes("IO error") || msg.includes("LevelDB") || msg.includes("ChromeMethodBFE")) {
      return "⚠️ Chrome storage error. Please restart Google Chrome or check free disk space.";
    }

    // 4. Network offline / server unreachable
    if (
      msg.includes("Failed to fetch") ||
      msg.includes("NetworkError") ||
      msg.includes("ERR_INTERNET_DISCONNECTED") ||
      msg.includes("ERR_NETWORK_CHANGED")
    ) {
      return "⚠️ Network connection issue. Please check your internet connection and try again.";
    }

    // 5. Nifty auth/session expired
    if (
      msg.includes("401") ||
      msg.includes("Unauthorized") ||
      msg.includes("Invalid session") ||
      msg.includes("Please log into Nifty")
    ) {
      return "⚠️ Your Nifty session expired. Please sign into Nifty in Chrome and try again.";
    }

    // 6. Bridge connection refused
    if (msg.includes("ECONNREFUSED") || msg.includes("127.0.0.1:8989") || msg.includes("localhost:8989")) {
      return "⚠️ Apple Reminders bridge is offline. Launch the bridge or switch to Apple Shortcuts mode.";
    }

    // 7. Google Tasks permission/token expired
    if (msg.includes("invalid_grant") || msg.includes("Token expired") || msg.includes("403")) {
      return "⚠️ Google Tasks authorization expired. Click the Google Tasks button to reconnect.";
    }

    return msg;
  }

  function renderStatusError(rawMsg) {
    if (!statusBox) return;
    const text = formatFriendlyError(rawMsg);
    statusBox.className = "status-box error";
    statusBox.title = "Click to dismiss error";

    const depopToken = "depop.com/sellinghub/sold-items/";
    const idx = text.toLowerCase().indexOf(depopToken);
    if (idx === -1) {
      statusBox.textContent = text;
      return;
    }

    const wrap = document.createElement("span");
    const before = text.slice(0, idx);
    const matched = text.slice(idx, idx + depopToken.length);
    const after = text.slice(idx + depopToken.length);

    if (before) wrap.appendChild(document.createTextNode(before));

    const link = document.createElement("a");
    link.href = "https://www.depop.com/sellinghub/sold-items/";
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = `${matched} ↗`;
    link.addEventListener("click", (e) => {
      e.stopPropagation();
    });
    wrap.appendChild(link);

    if (after) wrap.appendChild(document.createTextNode(after));

    statusBox.replaceChildren(wrap);
  }

  // Click on error box to dismiss
  if (statusBox) {
    statusBox.addEventListener("click", () => {
      if (statusBox.classList.contains("error")) {
        statusFromLiveAction = false;
        statusBox.textContent = "Ready to sync";
        statusBox.className = "status-box";
        statusBox.removeAttribute("title");
        chrome.storage.local.remove("lastError");
      }
    });
  }

  // Refresh connection indicators and load saved settings
  function refreshStatus(opts = {}) {
    const preserveStatusBox = Boolean(opts && opts.preserveStatusBox);
    chrome.storage.local.get(
      [
        "syncDestination",
        "savedLookback",
        "savedCustomHours",
        "scheduledTime",
        "scheduledCustomTime",
        "scheduledDays",
        "sortOrder",
        "lastSyncTimestamp",
        "lastCreatedCount",
        "lastItemCount",
        "lastError"
      ],
      (prefs) => {
        lastSyncTimestampCached = prefs.lastSyncTimestamp || null;

        if (prefs.syncDestination) {
          currentDestination = prefs.syncDestination;
          if (btnDestApple && btnDestGoogle) {
            btnDestApple.classList.toggle("active", currentDestination === "apple");
            btnDestGoogle.classList.toggle("active", currentDestination === "google");
          }
          if (targetListLabel) {
            targetListLabel.textContent = (!isUserPaid && currentOrderSource === "depop")
              ? "Free Printable Pick Lists"
              : (currentDestination === "google"
                ? 'Google Tasks: "Daily Pull List"'
                : 'Reminders: "Daily Pull List"');
          }
        }

        // Render cached last-sync status immediately so popup feels instant on open
        if (!preserveStatusBox && !statusFromLiveAction && !prefs.lastError && prefs.lastSyncTimestamp) {
          const lastDate = new Date(prefs.lastSyncTimestamp);
          if (!isNaN(lastDate.getTime())) {
            const count = prefs.lastCreatedCount !== undefined ? prefs.lastCreatedCount : (prefs.lastItemCount || 0);
            const itemWord = count === 1 ? "item" : "items";
            statusBox.textContent = `✓ Last synced ${formatTimeDescription(lastDate)} (${count} ${itemWord})`;
            statusBox.className = "status-box success";
            statusBox.removeAttribute("title");
          }
        }

        // Configure "Since Last Sync" - Always keep visible
        if (optSinceLastSync) {
          optSinceLastSync.style.display = "";
          if (lastSyncTimestampCached) {
            const lastDate = new Date(lastSyncTimestampCached);
            if (!isNaN(lastDate.getTime())) {
              optSinceLastSync.textContent = "Since Last Sync";
            }
          } else {
            optSinceLastSync.textContent = "Since Last Sync (First Sync: 24h)";
          }
        }

        if (prefs.savedLookback) {
          lookbackSelect.value = prefs.savedLookback;
        } else {
          lookbackSelect.value = "since-last-sync";
        }

        if (lookbackSelect.value === "custom") {
          customRow.style.display = "flex";
        } else {
          customRow.style.display = "none";
        }

        if (prefs.savedCustomHours) {
          customHoursInput.value = prefs.savedCustomHours;
        }
        if (prefs.scheduledTime) {
          scheduleSelect.value = prefs.scheduledTime;
        }
        if (customScheduleTime) {
          customScheduleTime.value = prefs.scheduledCustomTime || "08:00";
        }
        if (scheduleDaysSelect) {
          scheduleDaysSelect.value = prefs.scheduledDays || "weekdays";
        }
        updateScheduleSubControls();
        if (prefs.sortOrder && sortSelect) {
          sortSelect.value = prefs.sortOrder;
        }

        updateLookbackPreview();
      }
    );

    chrome.runtime.sendMessage({ action: "detectSources", preserveError: preserveStatusBox }, (detect) => {
      if (!chrome.runtime.lastError && detect) {
        lastDetect = detect;
        lastKnownCount = detect.cachedItemCount || 0;
        if (typeof detect.cachedMatchedSkuCount === "number") {
          lastKnownMatchedSkuCount = detect.cachedMatchedSkuCount;
        }
        if (!sourceInitialized) {
          sourceInitialized = true;
          if (detect.activeTabSource) {
            setOrderSource(detect.activeTabSource, false);
          } else if (!isUserPaid) {
            // Default unpaid users to Depop so they land directly on free printable pull sheets
            setOrderSource("depop", false);
          } else {
            chrome.storage.local.get("orderSource", (res) => {
              if (res && res.orderSource) setOrderSource(res.orderSource, false);
              else updateSourceUI();
            });
          }
        } else {
          updateSourceUI();
        }
      }
    });

    let checkStatusCompleted = false;
    const statusTimeoutId = setTimeout(() => {
      if (checkStatusCompleted) return;
      checkStatusCompleted = true;
      if (textNifty && textNifty.textContent === "Checking Nifty...") {
        textNifty.textContent = "Retry Status";
        if (dotNifty) dotNifty.className = "dot";
      }
      if (textBridge && textBridge.textContent === "Checking Status...") {
        textBridge.textContent = currentDestination === "google" ? "Connect Google ↗" : "Setup Reminders ↗";
        if (dotBridge) dotBridge.className = "dot";
      }
    }, 4000);

    chrome.runtime.sendMessage({ action: "checkStatus" }, (res) => {
      if (checkStatusCompleted) return;
      checkStatusCompleted = true;
      clearTimeout(statusTimeoutId);

      if (chrome.runtime.lastError || !res) {
        textNifty.textContent = "Offline";
        textBridge.textContent = "Offline";
        dotNifty.className = "dot error";
        dotBridge.className = "dot error";
        return;
      }

      lastStatusRes = res;
      updateSourceUI();

      // 2. Destination Status (Apple Reminders vs Google Tasks)
      if (currentDestination === "google") {
        if (res.googleConnected) {
          dotBridge.className = "dot active";
          textBridge.textContent = "Tasks Active";
          if (pillBridge) pillBridge.title = "Google Tasks Connected (Click for guide)";
        } else {
          dotBridge.className = "dot";
          textBridge.textContent = "Connect Google ↗";
          if (pillBridge) pillBridge.title = "Click to Sign in with Google Tasks";
        }
      } else {
        // Apple Reminders (Active via either Shortcut or Silent Bridge)
        if (res.bridgeConnected || res.shortcutInstalled) {
          dotBridge.className = "dot active";
          textBridge.textContent = "Reminders Active";
          if (pillBridge) {
            pillBridge.title = "Apple Reminders Connected (Click for guide)";
          }
        } else {
          dotBridge.className = "dot";
          textBridge.textContent = "Setup Reminders ↗";
          if (pillBridge) {
            pillBridge.title = "Apple Reminders: Click to install 1-Click Shortcut";
          }
        }
      }

      // 3. Status display (Error or Last Sync Summary)
      if (!preserveStatusBox) {
        const storage = res.storage || {};
        if (storage.lastError) {
          renderStatusError(storage.lastError);
          clearStaleSourceErrorIfHealthy();
        } else if (storage.lastSyncTimestamp) {
          const lastDate = new Date(storage.lastSyncTimestamp);
          if (!isNaN(lastDate.getTime())) {
            const count = storage.lastCreatedCount !== undefined ? storage.lastCreatedCount : (storage.lastItemCount || 0);
            const itemWord = count === 1 ? "item" : "items";
            statusBox.textContent = `✓ Last synced ${formatTimeDescription(lastDate)} (${count} ${itemWord})`;
            statusBox.className = "status-box success";
            statusBox.removeAttribute("title");
          }
        }
      }
    });
  }

  // Trigger manual sync (Pro feature — opens upgrade flow for free users)
  syncBtn.addEventListener("click", () => {
    if (!isUserPaid) {
      chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html#step-3") });
      return;
    }

    syncBtn.disabled = true;
    btnIcon.innerHTML = `<span class="spinner"></span>`;
    btnText.textContent = "Syncing...";
    statusBox.textContent = "Retrieving orders & checking pull list...";
    statusBox.className = "status-box";
    statusBox.removeAttribute("title");

    let lookbackHours = lookbackSelect.value;
    if (lookbackHours === "custom") {
      lookbackHours = parseInt(customHoursInput.value, 10) || 24;
    }

    const options = {
      orderSource: currentOrderSource,
      destination: currentDestination,
      lookbackHours,
      sortOrder: sortSelect ? sortSelect.value : "hybrid-desc",
      skipCompleted: true
    };

    chrome.runtime.sendMessage({ action: "syncNow", options }, (res) => {
      syncBtn.disabled = false;
      btnIcon.innerHTML = "⚡";
      btnText.textContent = "Sync Pull List Now";

      if (chrome.runtime.lastError) {
        statusFromLiveAction = true;
        renderStatusError(chrome.runtime.lastError.message || "Failed to communicate with extension.");
        return;
      }

      statusFromLiveAction = true;
      if (res && res.success) {
        lastKnownCount = res.count || 0;
        if (typeof res.matchedSkuCount === "number") {
          lastKnownMatchedSkuCount = res.matchedSkuCount;
        }
        updatePrintButtonLabel(lastKnownCount);
        updateDepopSkuHint();
        if (sourceMetaLine && currentOrderSource === "depop") {
          const matched = res.matchedSkuCount !== undefined ? res.matchedSkuCount : 0;
          sourceMetaLine.textContent = `Source: Depop · ${lastKnownCount} order(s) (${matched} matched SKU)`;
        }

        if (res.shortcutPayload && navigator.clipboard) {
          navigator.clipboard.writeText(res.shortcutPayload).catch(e => console.warn("Clipboard write:", e));
        }
        const created = res.created !== undefined ? res.created : res.count;
        const skipped = res.skipped || 0;
        const targetAppName = currentDestination === "google" ? "Google Tasks" : "Reminders";

        if (created === 0 && skipped > 0) {
          statusBox.textContent = "Pull list is up to date! (no new items)";
          statusBox.className = "status-box";
        } else if (created === 0) {
          statusBox.textContent = currentOrderSource === "depop"
            ? "No unshipped Depop orders found."
            : "No orders found in the selected window.";
          statusBox.className = "status-box";
        } else if (res.method === "shortcuts") {
          statusBox.textContent = `⚡ Sent ${created} item${created === 1 ? "" : "s"} to Apple Shortcuts! Click "Open" in Chrome.`;
          statusBox.className = "status-box success";
        } else {
          statusBox.textContent = `✓ Added ${created} new item${created === 1 ? "" : "s"} to ${targetAppName}!`;
          statusBox.className = "status-box success";
        }
      } else {
        renderStatusError(res?.error || "Sync failed. Check connection.");
      }

      refreshStatus({ preserveStatusBox: true });
    });
  });

  // Trigger 1-Click Printable Pull Sheet
  if (printBtn) {
    printBtn.addEventListener("click", () => {
      printBtn.disabled = true;
      const isPrimaryBlue = printBtn.classList.contains("btn-sync");
      if (printIcon) {
        printIcon.innerHTML = isPrimaryBlue
          ? `<span class="spinner"></span>`
          : `<span class="spinner" style="border-color: rgba(0,113,227,0.25); border-top-color: #0071e3;"></span>`;
      }
      if (printBtnText) printBtnText.textContent = "Preparing sheet...";
      statusBox.textContent = "Building sorted printable pull sheet...";
      statusBox.className = "status-box";
      statusBox.removeAttribute("title");

      let lookbackHours = lookbackSelect.value;
      if (lookbackHours === "custom") {
        lookbackHours = parseInt(customHoursInput.value, 10) || 24;
      }

      const options = {
        orderSource: currentOrderSource,
        destination: currentDestination,
        lookbackHours,
        sortOrder: sortSelect ? sortSelect.value : "hybrid-desc",
      };

      let printCompleted = false;
      const printTimeoutId = setTimeout(() => {
        if (printCompleted) return;
        printCompleted = true;
        printBtn.disabled = false;
        if (printIcon) printIcon.textContent = "🖨️";
        updatePrintButtonLabel(lastKnownCount);
        statusFromLiveAction = true;
        renderStatusError(
          currentOrderSource === "depop"
            ? "Open your Depop sold items tab (depop.com/sellinghub/sold-items/) and try again."
            : "Timed out preparing pull sheet. Please try again."
        );
      }, 12000);

      chrome.runtime.sendMessage({ action: "preparePrintSheet", options }, (res) => {
        if (printCompleted) return;
        printCompleted = true;
        clearTimeout(printTimeoutId);

        printBtn.disabled = false;
        if (printIcon) printIcon.textContent = "🖨️";

        if (chrome.runtime.lastError) {
          statusFromLiveAction = true;
          updatePrintButtonLabel(lastKnownCount);
          renderStatusError(chrome.runtime.lastError.message || "Failed to prepare pull sheet.");
          return;
        }

        if (res && res.success) {
          statusFromLiveAction = true;
          lastKnownCount = res.count || 0;
          updatePrintButtonLabel(lastKnownCount);
          statusBox.textContent = `🖨️ Opened Pull Sheet (${lastKnownCount} item${lastKnownCount === 1 ? "" : "s"})`;
          statusBox.className = "status-box success";
          window.close();
        } else {
          statusFromLiveAction = true;
          updatePrintButtonLabel(lastKnownCount);
          renderStatusError(res?.error || "Failed to generate pull sheet.");
        }
      });
    });
  }

  // Initial status check
  refreshStatus();
});
