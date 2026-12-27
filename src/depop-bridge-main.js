/**
 * PickList - Passive Depop Main-World Bridge (world: "MAIN", run_at: "document_start")
 * Passively captures Depop's Bearer auth header and receipts responses from Selling Hub,
 * and fetches live seller receipts via Depop's JSON API without touching the DOM.
 */
(function (root) {
  "use strict";

  const RECEIPTS_ENDPOINT = "https://webapi.depop.com/presentation/api/v1/receipts/?role=seller&limit=50";
  const RECEIPTS_URL_RE = /webapi\.depop\.com\/presentation\/api\/v\d+\/receipts/i;
  const DEPOP_URL_RE = /(?:^https?:\/\/(?:[^/]+\.)?depop\.com(?:\/|$)|^\/)/i;

  let capturedAuthHeader = "";
  const capturedReceiptsById = new Map();
  let origFetchRef = null;

  function extractAuthFromHeaders(headers) {
    if (!headers) return "";
    let val = "";

    if (typeof Headers !== "undefined" && headers instanceof Headers) {
      val = headers.get("authorization") || "";
    } else if (typeof headers.get === "function") {
      val = headers.get("authorization") || headers.get("Authorization") || "";
    } else if (Array.isArray(headers)) {
      for (const entry of headers) {
        if (Array.isArray(entry) && entry.length >= 2 && /^authorization$/i.test(String(entry[0]))) {
          val = String(entry[1] || "");
          break;
        }
      }
    } else if (typeof headers === "object") {
      for (const [k, v] of Object.entries(headers)) {
        if (/^authorization$/i.test(k)) {
          val = String(v || "");
          break;
        }
      }
    }

    val = String(val || "").trim();
    return /^Bearer\s+\S+/i.test(val) ? val : "";
  }

  function getAccessTokenFromDocumentCookie() {
    if (typeof document === "undefined" || !document.cookie) return "";
    const pairs = document.cookie.split(";");
    for (const pair of pairs) {
      const idx = pair.indexOf("=");
      if (idx === -1) continue;
      const name = pair.slice(0, idx).trim();
      const rawVal = pair.slice(idx + 1).trim();
      if (name === "access_token" && rawVal) {
        try {
          const decoded = decodeURIComponent(rawVal).trim();
          return decoded ? `Bearer ${decoded}` : "";
        } catch (_) {
          return rawVal ? `Bearer ${rawVal}` : "";
        }
      }
    }
    return "";
  }

  function storeReceipts(objects, replaceExisting = false) {
    if (!Array.isArray(objects)) return;
    if (replaceExisting) {
      capturedReceiptsById.clear();
    }
    for (const obj of objects) {
      if (!obj || typeof obj !== "object") continue;
      const key = obj.purchase_id != null ? String(obj.purchase_id) : (obj.transaction_id != null ? String(obj.transaction_id) : "");
      if (key) {
        capturedReceiptsById.set(key, obj);
      }
    }
  }

  function isUnshippedReceipt(r) {
    if (!r || typeof r !== "object") return false;
    const status = String(r.status || "").toLowerCase();
    const refundState = String(r.refund_state || "").toLowerCase();
    if (status === "refunded" || refundState === "refunded" || Boolean(r.shipped_at)) {
      return false;
    }
    if (status === "shipping_pending") {
      return true;
    }
    return (
      !status &&
      Array.isArray(r.parcels) &&
      r.parcels.some((p) => String(p?.parcel_status || "").toUpperCase() === "AWAITING_SHIPPING")
    );
  }

  // Passively wrap window.fetch without altering Depop's requests/responses
  if (typeof window !== "undefined" && typeof window.fetch === "function") {
    origFetchRef = window.fetch;
    window.fetch = function (...args) {
      try {
        const req = args[0];
        const init = args[1];
        const reqUrl = typeof req === "string" ? req : (req?.url || "");
        if (DEPOP_URL_RE.test(reqUrl)) {
          const auth = extractAuthFromHeaders(init?.headers) || (req && typeof req === "object" ? extractAuthFromHeaders(req.headers) : "");
          if (auth) capturedAuthHeader = auth;
        }
      } catch (_) {}

      const p = origFetchRef.apply(this, args);

      try {
        const req = args[0];
        const reqUrl = typeof req === "string" ? req : (req?.url || "");
        if (RECEIPTS_URL_RE.test(reqUrl)) {
          p.then((resp) => {
            try {
              const ct = resp?.headers?.get("content-type") || "";
              if (resp && resp.ok && ct.includes("json")) {
                resp.clone().json().then((data) => {
                  if (Array.isArray(data?.objects)) {
                    storeReceipts(data.objects);
                  }
                }).catch(() => {});
              }
            } catch (_) {}
          }).catch(() => {});
        }
      } catch (_) {}

      return p;
    };
  }

  // Passively wrap XMLHttpRequest without altering Depop's requests/responses
  if (typeof window !== "undefined" && typeof window.XMLHttpRequest === "function") {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__picklistUrl = typeof url === "string" ? url : "";
      return origOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      try {
        const reqUrl = this.__picklistUrl || "";
        if (DEPOP_URL_RE.test(reqUrl) && /^authorization$/i.test(String(name)) && /^Bearer\s+\S+/i.test(String(value).trim())) {
          capturedAuthHeader = String(value).trim();
        }
      } catch (_) {}
      return origSetRequestHeader.call(this, name, value);
    };

    XMLHttpRequest.prototype.send = function (...args) {
      const reqUrl = this.__picklistUrl || "";
      if (RECEIPTS_URL_RE.test(reqUrl)) {
        this.addEventListener("load", () => {
          try {
            const ct = this.getResponseHeader("content-type") || "";
            if (this.status >= 200 && this.status < 300 && ct.includes("json") && this.responseText) {
              const data = JSON.parse(this.responseText);
              if (Array.isArray(data?.objects)) {
                storeReceipts(data.objects);
              }
            }
          } catch (_) {}
        });
      }
      return origSend.apply(this, args);
    };
  }

  async function fetchReceiptsLive() {
    const authHeader = capturedAuthHeader || getAccessTokenFromDocumentCookie();
    if (!authHeader) {
      if (capturedReceiptsById.size > 0) {
        return {
          ok: true,
          receipts: Array.from(capturedReceiptsById.values()),
          hasAuth: false,
          usedFallback: true,
        };
      }
      return {
        ok: false,
        receipts: [],
        hasAuth: false,
        error: "No Depop session token captured yet. Refresh your Depop Selling Hub tab once and try again.",
      };
    }

    const fetchFn = origFetchRef
      ? origFetchRef.bind(window)
      : (typeof window !== "undefined" ? window.fetch.bind(window) : fetch);
    try {
      const resp = await fetchFn(RECEIPTS_ENDPOINT, {
        method: "GET",
        headers: {
          Authorization: authHeader,
          Accept: "application/json",
        },
        credentials: "include",
      });

      if (!resp.ok) {
        if (capturedReceiptsById.size > 0) {
          return {
            ok: true,
            receipts: Array.from(capturedReceiptsById.values()),
            hasAuth: true,
            usedFallback: true,
          };
        }
        return {
          ok: false,
          receipts: [],
          hasAuth: true,
          error: `Depop API returned status ${resp.status}`,
        };
      }

      const data = await resp.json();
      const firstObjects = Array.isArray(data?.objects) ? data.objects : [];
      const allReceipts = [...firstObjects];
      const seenCursors = new Set();

      let hasMore = Boolean(data?.page_info?.has_more && data?.page_info?.last);
      let cursor = data?.page_info?.last ? String(data.page_info.last) : "";
      let pageHadUnshipped = firstObjects.some(isUnshippedReceipt);
      let extraPages = 0;

      while (
        hasMore &&
        cursor &&
        !seenCursors.has(cursor) &&
        extraPages < 3 &&
        pageHadUnshipped
      ) {
        seenCursors.add(cursor);
        extraPages++;
        const pageResp = await fetchFn(`${RECEIPTS_ENDPOINT}&offset_id=${encodeURIComponent(cursor)}`, {
          method: "GET",
          headers: {
            Authorization: authHeader,
            Accept: "application/json",
          },
          credentials: "include",
        });
        if (!pageResp.ok) break;
        const pageData = await pageResp.json();
        const pageObjects = Array.isArray(pageData?.objects) ? pageData.objects : [];
        if (pageObjects.length === 0) break;
        allReceipts.push(...pageObjects);
        pageHadUnshipped = pageObjects.some(isUnshippedReceipt);
        hasMore = Boolean(pageData?.page_info?.has_more && pageData?.page_info?.last);
        cursor = pageData?.page_info?.last ? String(pageData.page_info.last) : "";
      }

      storeReceipts(allReceipts, true);
      return {
        ok: true,
        receipts: allReceipts,
        hasAuth: true,
        usedFallback: false,
      };
    } catch (err) {
      if (capturedReceiptsById.size > 0) {
        return {
          ok: true,
          receipts: Array.from(capturedReceiptsById.values()),
          hasAuth: true,
          usedFallback: true,
        };
      }
      const onSellingHub = typeof location !== "undefined" && /\/sellinghub/i.test(location.href || "");
      return {
        ok: false,
        receipts: [],
        hasAuth: true,
        error: onSellingHub
          ? "Could not load Depop orders. Refresh your Depop Selling Hub tab and try again."
          : "Open your Depop sold items tab (depop.com/sellinghub/sold-items/) and try again.",
      };
    }
  }

  if (typeof window !== "undefined") {
    window.addEventListener("message", (event) => {
      if (event.source !== window || !event.data) return;

      if (event.data.type === "PICKLIST_DEPOP_FETCH_RECEIPTS") {
        fetchReceiptsLive().then((result) => {
          window.postMessage(
            {
              type: "PICKLIST_DEPOP_RECEIPTS_RESULT",
              requestId: event.data.requestId,
              ...result,
            },
            "*"
          );
        });
      } else if (event.data.type === "PICKLIST_DEPOP_GET_SUMMARY") {
        let unshippedCount = 0;
        for (const r of capturedReceiptsById.values()) {
          if (isUnshippedReceipt(r)) unshippedCount++;
        }
        window.postMessage(
          {
            type: "PICKLIST_DEPOP_SUMMARY_RESULT",
            requestId: event.data.requestId,
            hasAuth: Boolean(capturedAuthHeader || getAccessTokenFromDocumentCookie()),
            capturedCount: capturedReceiptsById.size,
            unshippedCount,
          },
          "*"
        );
      }
    });
  }

  const api = {
    extractAuthFromHeaders,
    getAccessTokenFromDocumentCookie,
    fetchReceiptsLive,
    isUnshippedReceipt,
  };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.__PickListDepopBridge = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
