/**
 * PickList - Read-Only Depop Selling Hub Content Script
 * Requests live order receipts from Depop's JSON API via the MAIN-world bridge
 * and normalizes unshipped items using PickListSku.normalizeDepopReceipts.
 */
(function (root) {
  "use strict";

  const SELLING_HUB_RE = /\/sellinghub(\/sold-items|\/orders|\/sold|\/|$)/i;
  const SHIPPED_STATUS_RE = /\b(shipped|delivered|cancelled|canceled|refunded|payment refunded|completed|in transit|label scanned)\b/i;
  const UNSHIPPED_STATUS_RE = /\b(awaiting shipping|to ship|ship now|ship by|download shipping label|unshipped|ready to ship|not shipped)\b/i;

  function cleanText(val) {
    return String(val || "").replace(/\s+/g, " ").trim();
  }

  function extractOrderIdFromUrl(href) {
    if (!href) return "";
    const m = String(href).match(/\/sellinghub\/(?:sold-items|orders)\/([A-Za-z0-9_-]+)/i);
    return m && m[1] ? m[1] : "";
  }

  function isSellingHubLocation(href = "") {
    return SELLING_HUB_RE.test(String(href || (typeof location !== "undefined" ? location.href : "")));
  }

  /**
   * Lightweight fallback row counter used only for popup preview before receipts API cache is populated.
   */
  function extractOrderFields(row, origin = "https://www.depop.com") {
    if (!row) return null;
    if (typeof row.closest === "function" && row.closest("nav, header, aside, footer")) {
      return null;
    }

    const rowText = (row.innerText || row.textContent || "").trim();
    if (!rowText) return null;

    if (/\bBuyer info\b/i.test(rowText) && /\bShipping status\b/i.test(rowText)) {
      return null;
    }

    if (SHIPPED_STATUS_RE.test(rowText) && !UNSHIPPED_STATUS_RE.test(rowText)) {
      return null;
    }

    const orderLink = row.querySelector('a[href*="/sellinghub/sold-items/"], a[href*="/sellinghub/orders/"]');
    const rawOrderHref = orderLink ? orderLink.getAttribute("href") || orderLink.href || "" : "";
    let orderId = extractOrderIdFromUrl(rawOrderHref);
    if (!orderId) {
      const om = rowText.match(/\b(?:order|ref)\s*#?\s*([A-Z0-9-]{4,24})\b/i);
      if (om && om[1]) orderId = om[1];
    }

    const hasNumericOrderId = /^\d+$/.test(orderId);
    const hasHandle = /@[a-z0-9._-]{2,30}/i.test(rowText);
    if (!hasNumericOrderId && !hasHandle) {
      return null;
    }

    const handleMatch = rowText.match(/@([a-z0-9._-]{2,30})/i);
    const buyer = handleMatch && handleMatch[1] ? `@${handleMatch[1]}` : "";
    const priceMatch = rowText.match(/[$£€]\s*(\d+(?:\.\d{1,2})?)/);
    const price = priceMatch && priceMatch[1] ? priceMatch[1] : "0.00";

    return {
      orderId: orderId || `${buyer}-${price}`,
      buyer,
      price,
      origin,
    };
  }

  function scrapeRenderedOrders(doc = typeof document !== "undefined" ? document : null, origin) {
    if (!doc) return [];
    const baseOrigin = origin || (typeof location !== "undefined" ? location.origin : "https://www.depop.com");

    const candidates = new Set();
    const selectors = [
      '[data-testid*="order-row"]',
      '[data-testid*="order-card"]',
      '[data-testid*="order"]',
      '[data-testid*="sold-item"]',
      'a[href*="/sellinghub/sold-items/"]',
      'a[href*="/sellinghub/orders/"]',
      "tbody tr",
      '[role="row"]',
    ];

    for (const sel of selectors) {
      const nodes = doc.querySelectorAll(sel);
      for (const node of nodes) {
        if (typeof node.closest === "function" && node.closest("nav, header, aside, footer")) {
          continue;
        }
        const container =
          (typeof node.closest === "function" &&
            node.closest('[data-testid*="order"], [data-testid*="sold"], article, li, tr, [role="listitem"], [role="row"]')) ||
          node;
        if (container) candidates.add(container);
      }
    }

    const seenKeys = new Set();
    const orders = [];
    for (const row of candidates) {
      const extracted = extractOrderFields(row, baseOrigin);
      if (!extracted) continue;
      const dedup = `${extracted.orderId}|${extracted.buyer}`.toLowerCase();
      if (seenKeys.has(dedup)) continue;
      seenKeys.add(dedup);
      orders.push(extracted);
    }

    return orders;
  }

  function postMainWorldMessage(requestType, responseType, timeoutMs, fallbackValue) {
    if (typeof window === "undefined" || typeof window.postMessage !== "function") {
      return Promise.resolve(fallbackValue);
    }
    return new Promise((resolve) => {
      const requestId = `pl_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        window.removeEventListener("message", onMessage);
        resolve(fallbackValue);
      }, timeoutMs);

      function onMessage(event) {
        if (event.source !== window || !event.data) return;
        if (event.data.type === responseType && event.data.requestId === requestId) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          window.removeEventListener("message", onMessage);
          resolve(event.data);
        }
      }

      window.addEventListener("message", onMessage);
      window.postMessage({ type: requestType, requestId }, "*");
    });
  }

  function requestMainWorldReceipts(timeoutMs = 8000) {
    return postMainWorldMessage(
      "PICKLIST_DEPOP_FETCH_RECEIPTS",
      "PICKLIST_DEPOP_RECEIPTS_RESULT",
      timeoutMs,
      {
        ok: false,
        receipts: [],
        error: "Timed out waiting for Depop Selling Hub bridge. Please refresh your Depop tab and try again.",
      }
    );
  }

  function requestMainWorldSummary(timeoutMs = 200) {
    return postMainWorldMessage(
      "PICKLIST_DEPOP_GET_SUMMARY",
      "PICKLIST_DEPOP_SUMMARY_RESULT",
      timeoutMs,
      {
        hasAuth: false,
        capturedCount: 0,
        unshippedCount: 0,
      }
    );
  }

  async function extractAndNormalizeDepopOrders(options = {}) {
    const parser = root.PickListSku;
    if (!parser || typeof parser.normalizeDepopReceipts !== "function") {
      throw new Error("PickListSku parser not loaded.");
    }

    const res = await requestMainWorldReceipts(8000);
    if (!res || !res.ok) {
      throw new Error(res?.error || "Please refresh your Depop Selling Hub tab once and try again.");
    }

    const customPrefix = options.customPrefix || "";
    const normalized = parser.normalizeDepopReceipts(res.receipts || [], customPrefix);
    const matchedSkuCount = normalized.filter((x) => x.hasSku).length;

    return {
      success: true,
      orders: normalized,
      matchedSkuCount,
      totalCount: normalized.length,
      isSellingHub: isSellingHubLocation(location.href),
      apiSource: res.usedFallback ? "depop_api_cache" : "depop_api_live",
    };
  }

  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
      if (!req) return;
      if (req.action === "depopPing") {
        const onSellingHub = isSellingHubLocation(location.href);
        requestMainWorldSummary(200)
          .then((summary) => {
            const fallbackCount = summary.capturedCount > 0
              ? summary.unshippedCount
              : (onSellingHub ? scrapeRenderedOrders(document, location.origin).length : 0);
            sendResponse({
              ok: true,
              url: location.href,
              isSellingHub: onSellingHub,
              previewCount: fallbackCount,
              hasAuth: Boolean(summary.hasAuth),
              capturedCount: Number(summary.capturedCount || 0),
            });
          })
          .catch(() => {
            sendResponse({
              ok: true,
              url: location.href,
              isSellingHub: onSellingHub,
              previewCount: onSellingHub ? scrapeRenderedOrders(document, location.origin).length : 0,
              hasAuth: false,
              capturedCount: 0,
            });
          });
        return true;
      }

      if (req.action === "extractDepopOrders") {
        extractAndNormalizeDepopOrders(req.options || {})
          .then((res) => sendResponse(res))
          .catch((err) => sendResponse({ success: false, error: err.message || String(err) }));
        return true;
      }
    });
  }

  root.PickListDepopScraper = {
    cleanText,
    scrapeRenderedOrders,
    extractOrderFields,
    isSellingHubLocation,
    requestMainWorldReceipts,
    requestMainWorldSummary,
    extractAndNormalizeDepopOrders,
  };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.PickListDepopScraper;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
