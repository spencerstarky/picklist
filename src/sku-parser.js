/**
 * PickList - Shared SKU Parsing, Sorting & Formatting Utilities
 * Used by background.js (via importScripts), depop-content.js, and Node tests.
 */
(function (root) {
  "use strict";

  const SIZE_TOKENS = /^(XXS|XS|S|M|L|XL|XXL|XXXL|2XL|3XL|4XL|OS|ONESIZE|ONE\s*SIZE)$/i;
  const MEASUREMENT_RE = /^\d{1,3}(?:\.\d+)?\s*[xX×/]\s*\d{1,3}(?:\.\d+)?$/;
  const YEAR_RE = /^(19[5-9]\d|20[0-3]\d)s?$/i;
  const ERA_HASHTAG_RE = /^(y2k|\d0s|19\d0s|20\d0s)$/i;
  const PRICE_RE = /^[$£€]\s*\d+(?:\.\d{1,2})?$/;
  const STOP_WORDS = /^(in|on|at|to|of|is|it|or|no|by|up|my|me|we|so|as|be|do|go|he|if|an|the|for|and|bag|box|bin)$/i;
  const PLACEHOLDER_SKU_SET = new Set([
    "",
    "no sku",
    "[no sku]",
    "nosku",
    "none",
    "n/a",
    "null",
    "undefined",
    "-",
    "0",
    "unsorted",
    "unsorted / no sku",
  ]);
  const POISONED_COMPLETED_KEYS = new Set([
    "no sku",
    "sku:no sku",
    "[no sku]",
    "sku:[no sku]",
    "nosku",
    "sku:nosku",
    "none",
    "sku:none",
    "n/a",
    "sku:n/a",
    "unsorted",
    "sku:unsorted",
    "unsorted / no sku",
    "sku:unsorted / no sku",
  ]);
  const TRAILING_SIZE_RE = /\s*[\(\[](?:XXS|XS|S|M|L|XL|XXL|XXXL|2XL|3XL|4XL|OS|ONE\s*SIZE)[\)\]]\s*$/i;

  function extractPriceString(val) {
    if (val === null || val === undefined) return "";
    if (typeof val === "number") {
      return Number.isFinite(val) ? val.toFixed(2) : "";
    }
    if (typeof val === "object") {
      return extractPriceString(val.amount ?? val.priceAmount ?? val.value ?? val.total);
    }
    const cleaned = String(val)
      .trim()
      .replace(/^(?:US|CA|AU|NZ)?\s*[$£€]|^(?:USD|GBP|EUR|CAD|AUD)\s*/i, "")
      .replace(/[,$£€\s]/g, "");
    if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return "";
    const num = Number(cleaned);
    return Number.isFinite(num) ? num.toFixed(2) : "";
  }

  function getCurrencySymbol(currency) {
    const code = String(currency || "").trim().toUpperCase();
    if (code === "GBP") return "£";
    if (code === "EUR") return "€";
    return "$";
  }

  function isPlaceholderSku(str) {
    return PLACEHOLDER_SKU_SET.has(String(str || "").trim().toLowerCase());
  }

  function normalizeTitleForKey(title) {
    return String(title || "")
      .trim()
      .replace(TRAILING_SIZE_RE, "")
      .replace(/[^\w\s]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function isFalsePositiveCode(code) {
    const c = String(code || "").trim();
    if (!c) return true;
    if (STOP_WORDS.test(c)) return true;
    if (SIZE_TOKENS.test(c)) return true;
    if (MEASUREMENT_RE.test(c)) return true;
    if (PRICE_RE.test(c)) return true;
    if (YEAR_RE.test(c)) return true;
    if (ERA_HASHTAG_RE.test(c)) return true;
    return false;
  }

  function isValidExplicitCode(code, hadPunctSep = false) {
    const c = String(code || "").trim();
    if (!c || STOP_WORDS.test(c) || SIZE_TOKENS.test(c) || MEASUREMENT_RE.test(c) || PRICE_RE.test(c)) {
      return false;
    }
    if (/\d/.test(c)) return true;
    if (hadPunctSep && c.length <= 12) return true;
    return c.length <= 2 && /^[A-Z0-9]{1,2}$/i.test(c);
  }

  /**
   * Returns true if a line looks like a Depop keyword hashtag block or a single
   * keyword hashtag (e.g. "#vintage #90s #y2k", "#jordan4", "#levis501").
   * Never treats standalone pure numeric SKU lines ("#1042") or hyphenated bin
   * tags ("#B-14") as keyword hashtag spam.
   */
  function isHashtagKeywordLine(line) {
    const trimmed = String(line || "").trim();
    if (!trimmed) return false;
    const hashtagMatches = trimmed.match(/#[A-Za-z0-9_-]+/g) || [];
    if (hashtagMatches.length >= 2) return true;
    if (hashtagMatches.length === 1 && /^#[A-Za-z][A-Za-z0-9_-]*$/.test(trimmed)) {
      // Allow explicit hyphenated bin codes like "#B-14" or "#A-203"
      if (/^#[A-Z]{1,2}-\d{1,5}[A-Z]?$/i.test(trimmed)) {
        return false;
      }
      return true;
    }
    return false;
  }

  /**
   * Extracts a SKU / Bin / Location code from Depop title + description text.
   * Uses strict hashtag protection so Depop keyword tags (#vintage, #501, #jordan4)
   * are never mistaken for SKUs. Returns "" if no reliable code is found.
   */
  function extractDepopSku(text, customPrefix = "") {
    const raw = String(text || "").trim();
    if (!raw) return "";

    // Optional custom prefix (kept for backwards compatibility when explicitly passed)
    const trimmedCustom = String(customPrefix || "").trim();
    if (trimmedCustom) {
      const cleanLabel = trimmedCustom.replace(/[:#\-\s]+$/, "").trim();
      const escaped = escapeRegex(cleanLabel || trimmedCustom);
      const customRe = new RegExp(
        `(?:^|[\\s(\\[•|/,-])${escaped}([:#-]?\\s*)([A-Za-z0-9][A-Za-z0-9-]{0,19})\\b`,
        "gi"
      );
      for (const cm of raw.matchAll(customRe)) {
        const hadSep = /[:#-]/.test(cm[1] || "");
        const val = (cm[2] || "").trim();
        if (isValidExplicitCode(val, hadSep)) {
          if (/^(sku|loc|location)$/i.test(cleanLabel)) return val;
          return cleanLabel ? `${cleanLabel} ${val}` : val;
        }
      }
    }

    // Rule 1: Explicit prefixes anywhere in title or description
    // e.g. SKU 1042, SKU: B-14, SKU #1998, Bin A4, Rack 3, Box 12, Shelf 2, Loc C1, Tote 9
    const explicitRe = /\b(SKU|BIN|BOX|RACK|LOC|SHELF|TOTE)(\s*[:#-]\s*|\s+)([A-Z0-9][A-Z0-9-]{0,19})\b/gi;
    for (const em of raw.matchAll(explicitRe)) {
      const prefix = em[1].toUpperCase();
      const hadSep = /[:#-]/.test(em[2] || "");
      const code = (em[3] || "").trim();
      if (!isValidExplicitCode(code, hadSep)) continue;
      if (prefix === "SKU") return code;
      if (prefix === "LOC") return `LOC ${code}`;
      return `${prefix} ${code}`;
    }

    // Rule 2: Bracketed codes at start or end of text/lines: [A14], (B2), [1042], (B-14)
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const bracketChecks = [
      /^\s*[\[\(]\s*([^\[\]\(\)]{1,14}?)\s*[\]\)]/,
      /[\[\(]\s*([^\[\]\(\)]{1,14}?)\s*[\]\)]\s*$/,
    ];
    for (const candidate of [raw, ...lines]) {
      for (const re of bracketChecks) {
        const bm = candidate.match(re);
        if (!bm || !bm[1]) continue;
        const inner = bm[1].trim();
        // Reject prices, sizes, measurements, years, and multi-word phrases
        if (/\s/.test(inner)) continue;
        if (!/^[A-Z0-9][A-Z0-9-]{0,11}$/i.test(inner)) continue;
        if (isFalsePositiveCode(inner)) continue;
        // Require at least one digit so random bracketed words like [Vintage] or (Blue) never match
        if (!/\d/.test(inner)) continue;
        return inner;
      }
    }

    // Rule 3: Trailing non-hashtag lines (strict "#" protection!)
    // Strip trailing pure hashtag keyword lines first (e.g. "#vintage #90s #y2k #501")
    let endIdx = lines.length - 1;
    while (endIdx >= 0 && isHashtagKeywordLine(lines[endIdx])) {
      endIdx--;
    }

    const startIdx = Math.max(0, endIdx - 1);
    for (let i = endIdx; i >= startIdx; i--) {
      const line = lines[i];
      if (!line || isHashtagKeywordLine(line)) continue;

      // Ultra-strict standalone "#" SKU: ONLY if the ENTIRE line is:
      //   - "#1042" (pure 3-7 digits, not a year like #1998) OR
      //   - "#B-14" (explicit hyphenated bin tag)
      const strictHashNum = line.match(/^#(\d{3,7})$/);
      if (strictHashNum && strictHashNum[1] && !YEAR_RE.test(strictHashNum[1])) {
        return strictHashNum[1];
      }
      const strictHashBin = line.match(/^#([A-Z]{1,2}-\d{1,5}[A-Z]?)$/i);
      if (strictHashBin && strictHashBin[1]) {
        return strictHashBin[1];
      }

      // Standalone plain code on its own line (e.g. "B-14", "A14", "1042", "1042B")
      const standaloneMatch = line.match(/^([A-Z]{1,3}-?\d{1,5}[A-Z]?|\d{3,7}[A-Z]?)$/i);
      if (standaloneMatch && standaloneMatch[1] && !isFalsePositiveCode(standaloneMatch[1])) {
        return standaloneMatch[1];
      }
    }

    return "";
  }

  /**
   * Unified 3-bucket SKU/Location classifier:
   * 1. Pure Numeric SKUs: "11053", "8109", "SKU 10464" -> sortBucket 1
   * 2. Location & Bin Systems: "Bin A4", "Rack 3", "B2", "A14" -> sortBucket 2
   * 3. No SKU / Missing: null, "", "none", "no sku" -> sortBucket 3
   */
  function parseInventoryItem(skuRaw, title = "", orderId = "") {
    const emptyValues = new Set(["", "none", "no sku", "nosku", "n/a", "null", "undefined", "-", "0"]);
    const cleanStr = String(skuRaw || "").replace(/,/g, "").trim();

    if (!cleanStr || emptyValues.has(cleanStr.toLowerCase())) {
      return {
        hasSku: false,
        systemType: "none",
        skuDisplay: "[No SKU]",
        skuNum: -1,
        skuSuffix: "",
        locationTag: "",
        sortBucket: 3,
        dedupKey: `nosku:${orderId || ""}:${String(title || "").toLowerCase().trim()}`,
      };
    }

    const locationPrefixRegex = /^(bin|shelf|box|tub|tote|rack|room|aisle|drawer|floor|bay|row|loc)\b/i;
    const isExplicitLocation = locationPrefixRegex.test(cleanStr);

    const strippedOfPrefix = cleanStr.replace(/^(sku[:\s\-_#]*|#)/i, "").trim();
    const numMatch = strippedOfPrefix.match(/^(\d+)(.*)$/);

    if (!isExplicitLocation && numMatch) {
      const skuNum = parseInt(numMatch[1], 10);
      const rawSuffix = (numMatch[2] || "").trim();
      let displaySuffix = "";
      if (rawSuffix) {
        const cleanSuffix = rawSuffix.replace(/^[-_:/]+/, "").trim();
        displaySuffix =
          rawSuffix.startsWith("-") || rawSuffix.startsWith("_")
            ? ` - ${cleanSuffix}`
            : ` ${cleanSuffix}`;
      }

      return {
        hasSku: true,
        systemType: "numeric",
        skuDisplay: `SKU ${skuNum}${displaySuffix}`.trim(),
        skuNum,
        skuSuffix: rawSuffix.toLowerCase(),
        locationTag: "",
        sortBucket: 1,
        dedupKey: `sku:${skuNum}${displaySuffix}`.toLowerCase(),
      };
    }

    let cleanLocation = cleanStr;
    if (/^sku[:\s\-_#]+/i.test(cleanLocation)) {
      cleanLocation = cleanLocation.replace(/^sku[:\s\-_#]+/i, "").trim();
    }
    cleanLocation = cleanLocation.replace(/^[\[\(]+|[\]\)]+$/g, "").trim();

    const embeddedDigits = cleanLocation.match(/\d+/);
    const locationNum = embeddedDigits ? parseInt(embeddedDigits[0], 10) : -1;

    return {
      hasSku: true,
      systemType: "location",
      skuDisplay: `[${cleanLocation}]`,
      skuNum: locationNum,
      skuSuffix: "",
      locationTag: cleanLocation,
      sortBucket: 2,
      dedupKey: cleanLocation.toLowerCase(),
    };
  }

  /**
   * Natural alphanumeric sort matching PickList's pull-list order strategies.
   * Items without a SKU (sortBucket 3) always sort cleanly to the bottom for SKU/bin modes.
   */
  function sortPullItems(items, sortOrder = "hybrid-desc") {
    const list = Array.isArray(items) ? [...items] : [];
    list.sort((a, b) => {
      if (sortOrder === "hybrid-desc" || sortOrder === "sku-desc" || !sortOrder) {
        if (a.sortBucket !== b.sortBucket) return a.sortBucket - b.sortBucket;
        if (a.sortBucket === 1) {
          if (b.skuNum !== a.skuNum) return b.skuNum - a.skuNum;
          return (a.skuSuffix || "").localeCompare(b.skuSuffix || "", undefined, {
            numeric: true,
            sensitivity: "base",
          });
        }
        if (a.sortBucket === 2) {
          return (a.locationTag || "").localeCompare(b.locationTag || "", undefined, {
            numeric: true,
            sensitivity: "base",
          });
        }
        return new Date(b.soldAt || 0) - new Date(a.soldAt || 0);
      }

      if (sortOrder === "alpha") {
        if (a.sortBucket === 3 && b.sortBucket !== 3) return 1;
        if (b.sortBucket === 3 && a.sortBucket !== 3) return -1;
        return (a.skuDisplay || "").localeCompare(b.skuDisplay || "", undefined, {
          numeric: true,
          sensitivity: "base",
        });
      }

      if (sortOrder === "sku-asc") {
        if (a.sortBucket !== b.sortBucket) return a.sortBucket - b.sortBucket;
        if (a.sortBucket === 1) {
          if (a.skuNum !== b.skuNum) return a.skuNum - b.skuNum;
          return (a.skuSuffix || "").localeCompare(b.skuSuffix || "", undefined, {
            numeric: true,
            sensitivity: "base",
          });
        }
        if (a.sortBucket === 2) {
          return (a.locationTag || "").localeCompare(b.locationTag || "", undefined, {
            numeric: true,
            sensitivity: "base",
          });
        }
        return new Date(b.soldAt || 0) - new Date(a.soldAt || 0);
      }

      if (sortOrder === "marketplace") {
        const mComp = (a.marketplace || "").localeCompare(b.marketplace || "");
        if (mComp !== 0) return mComp;
        if (a.sortBucket !== b.sortBucket) return a.sortBucket - b.sortBucket;
        if (a.sortBucket === 1) return b.skuNum - a.skuNum;
        if (a.sortBucket === 2) {
          return (a.locationTag || "").localeCompare(b.locationTag || "", undefined, {
            numeric: true,
            sensitivity: "base",
          });
        }
        return new Date(b.soldAt || 0) - new Date(a.soldAt || 0);
      }

      if (sortOrder === "recent") {
        return new Date(b.soldAt || 0) - new Date(a.soldAt || 0);
      }

      return 0;
    });
    return list;
  }

  /**
   * Formats task title for Apple Reminders & Google Tasks uniformly across Nifty and Depop.
   */
  function formatTaskTitle(item) {
    if (!item) return "";
    let title = String(item.title || "").trim();
    if (item.hasSku && item.systemType === "location" && item.skuDisplay) {
      const leadRe = new RegExp(`^${escapeRegex(item.skuDisplay)}[\\s:\\-|•]+`, "i");
      title = title.replace(leadRe, "").trim();
    }
    return `${item.skuDisplay} — ${title}`;
  }

  /**
   * Formats task notes uniformly across Google Tasks and Apple Reminders Bridge.
   */
  function formatTaskNotes(item) {
    if (!item) return "";
    const marketplace = item.marketplace || (item.source === "depop" ? "Depop" : "Nifty");
    const sym = getCurrencySymbol(item.currency);
    const price = extractPriceString(item.price) || "0.00";
    const locationText = item.locationTag ? ` | Location: ${item.locationTag}` : "";
    const buyerText = item.buyer ? ` | Buyer: ${item.buyer}` : "";
    const rawOid = String(item.orderId || "").trim();
    const orderRef = item.orderRef || (rawOid ? (rawOid.length <= 16 ? rawOid : rawOid.slice(0, 8)) : "");
    const orderText = orderRef ? ` | Order: #${orderRef}` : "";
    return `Platform: ${marketplace} | Price: ${sym}${price}${locationText}${buyerText}${orderText}`;
  }

  /**
   * Strips a duplicate leading location prefix and trims only if exceeding legacy
   * bridge.py [:80] slicing. Does not append redundant size suffixes.
   */
  function formatBridgeTitle(item, maxLen = 80) {
    if (!item) return "";
    let title = String(item.title || "").trim();
    if (item.hasSku && item.systemType === "location" && item.skuDisplay) {
      const leadRe = new RegExp(`^${escapeRegex(item.skuDisplay)}[\\s:\\-|•]+`, "i");
      title = title.replace(leadRe, "").trim();
    }
    return title.length > maxLen ? title.slice(0, maxLen).trimEnd() : title;
  }

  /**
   * Generates multi-factor deduplication keys for an incoming pull-list item.
   * Never emits placeholder "[No SKU]" keys or bare shared-bin keys.
   */
  function getItemMatchKeys(item) {
    const keys = new Set();
    if (!item) return [];

    const orderId = String(item.orderId || "").trim().toLowerCase();
    const orderRef = String(item.orderRef || "").trim().toLowerCase();
    if (orderRef) {
      keys.add(`order:${orderRef}`);
    }
    if (!item.isBundle && orderId) {
      keys.add(`order:${orderId}`);
      if (orderId.length > 8) {
        keys.add(`order:${orderId.slice(0, 8)}`);
      }
    }

    const rawSku = String(item.skuDisplay || item.sku || "").trim();
    const isNumericSku =
      (item.hasSku !== false && item.systemType === "numeric") ||
      (item.hasSku !== false && item.skuNum > 0 && item.systemType !== "location");

    if (isNumericSku && rawSku) {
      const mSku = rawSku.match(/SKU\s*([A-Za-z0-9\s\-_]+)/i);
      const cleanSku = mSku ? mSku[1].trim() : rawSku.replace(/^[\[\(]+|[\]\)]+$/g, "").trim();
      const cleanLower = cleanSku.toLowerCase();
      if (cleanLower && !isPlaceholderSku(cleanLower)) {
        keys.add(cleanLower);
        keys.add(`sku:${cleanLower}`);
      }
      if (item.skuNum && item.skuNum > 0) {
        keys.add(`num:${item.skuNum}`);
      }
    }

    const dedup = String(item.dedupKey || "").trim().toLowerCase();
    if (dedup && !isPlaceholderSku(dedup) && !POISONED_COMPLETED_KEYS.has(dedup)) {
      const orderScopedLocation =
        item.systemType !== "location" ||
        !orderId ||
        dedup.includes(orderId.slice(0, 8)) ||
        (orderRef && dedup.includes(orderRef));
      if (orderScopedLocation) {
        keys.add(dedup);
        if (item.systemType === "numeric") {
          if (dedup.startsWith("sku:")) {
            keys.add(dedup.replace(/^sku:/, "").trim());
          } else {
            keys.add(`sku:${dedup}`);
          }
        }
      }
    }

    let rawTitle = String(item.title || "").split("\n")[0].trim();
    if (item.hasSku && item.systemType === "location" && item.skuDisplay) {
      const leadRe = new RegExp(`^${escapeRegex(item.skuDisplay)}[\\s:\\-|•]+`, "i");
      rawTitle = rawTitle.replace(leadRe, "").trim();
    }
    const normTitle = normalizeTitleForKey(rawTitle);
    if (normTitle) {
      keys.add(`title:${normTitle}`);
    }

    return Array.from(keys);
  }

  /**
   * Extracts multi-factor deduplication keys from a completed Google Task.
   * Only reads numeric SKU codes from the prefix before "—", never scanning product titles.
   */
  function extractTaskKeys(task) {
    const keys = new Set();
    const title = String(task?.title || "").trim();
    const notes = String(task?.notes || "").trim();

    const mOrder = notes.match(/Order:\s*#?([A-Za-z0-9\-_]+)/i) || title.match(/Order:\s*#?([A-Za-z0-9\-_]+)/i);
    if (mOrder) {
      const ordId = mOrder[1].trim().toLowerCase();
      keys.add(`order:${ordId}`);
      if (ordId.length > 8 && !/-\d+$/.test(ordId)) {
        keys.add(`order:${ordId.slice(0, 8)}`);
      }
    }

    if (title.includes("—")) {
      const sepIdx = title.indexOf("—");
      const skuPrefix = title.slice(0, sepIdx).trim();
      const productPart = title.slice(sepIdx + 1).trim();

      const mSku = skuPrefix.match(/^SKU\s*(\d+)(.*)$/i);
      if (mSku) {
        const digits = mSku[1].trim();
        const rest = mSku[2].trim();
        const normSku = `${digits}${rest ? ` ${rest}` : ""}`.toLowerCase().replace(/\s+/g, " ").trim();
        keys.add(normSku);
        keys.add(`sku:${normSku}`);
        keys.add(`num:${parseInt(digits, 10)}`);
      }

      const normTitle = normalizeTitleForKey(productPart);
      if (normTitle) {
        keys.add(`title:${normTitle}`);
      }
    } else if (title.includes("-")) {
      const sepIdx = title.indexOf("-");
      const normTitle = normalizeTitleForKey(title.slice(sepIdx + 1));
      if (normTitle) {
        keys.add(`title:${normTitle}`);
      }
    } else if (title) {
      const normTitle = normalizeTitleForKey(title);
      if (normTitle) {
        keys.add(`title:${normTitle}`);
      }
    }

    return Array.from(keys);
  }

  /**
   * Prunes expired completed keys and removes poisoned placeholder entries (e.g. "no sku").
   */
  function sanitizeCompletedKeysMap(persistedMap, maxAgeMs = 7 * 24 * 60 * 60 * 1000, nowTs = Date.now()) {
    const cleaned = {};
    let changed = false;
    const src = persistedMap && typeof persistedMap === "object" ? persistedMap : {};

    for (const [rawKey, ts] of Object.entries(src)) {
      const normKey = String(rawKey || "").trim().toLowerCase();
      if (!normKey || POISONED_COMPLETED_KEYS.has(normKey)) {
        changed = true;
        continue;
      }
      const numTs = Number(ts);
      if (!Number.isFinite(numTs) || nowTs - numTs > maxAgeMs) {
        changed = true;
        continue;
      }
      cleaned[rawKey] = numTs;
    }

    return { map: cleaned, changed };
  }

  /**
   * Normalizes Depop Selling Hub receipt objects from Depop's receipts JSON API
   * into PickList pull-list items. Excludes shipped, refunded, and cancelled orders.
   */
  function normalizeDepopReceipts(receipts, customPrefix = "") {
    const excludedStatuses = new Set(["refunded", "cancelled", "canceled", "shipped", "delivered", "completed"]);
    const normalized = [];

    for (const r of Array.isArray(receipts) ? receipts : []) {
      if (!r || typeof r !== "object") continue;

      const status = String(r.status || "").toLowerCase();
      const refundState = String(r.refund_state || "").toLowerCase();
      if (excludedStatuses.has(status) || refundState === "refunded" || Boolean(r.shipped_at)) {
        continue;
      }

      const awaitingParcel =
        !status &&
        Array.isArray(r.parcels) &&
        r.parcels.some((p) => String(p?.parcel_status || "").toUpperCase() === "AWAITING_SHIPPING");
      if (status !== "shipping_pending" && !awaitingParcel) {
        continue;
      }

      const lineItems = Array.isArray(r.line_items) && r.line_items.length ? r.line_items : [{}];
      const isBundle = Boolean(r.is_bundle || lineItems.length > 1);
      for (let idx = 0; idx < lineItems.length; idx++) {
        const line = lineItems[idx];
        const lineIndex = idx + 1;
        const lineItemId = String(line?.id || lineIndex);
        const lineTitle = String(line?.title || line?.name || "").trim();
        const description = String(line?.description || "").trim();
        const firstLine =
          lineTitle ||
          description
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length > 0) || "";
        const orderId = String(r.purchase_id || r.transaction_id || line?.id || "");
        const baseRef = orderId
          ? (orderId.length <= 16 ? orderId : orderId.slice(0, 8))
          : "";
        const orderRef = baseRef
          ? (isBundle ? `${baseRef}-${lineIndex}` : baseRef)
          : "";
        const title = firstLine
          ? firstLine.replace(/\s+/g, " ").trim().slice(0, 100)
          : orderId
            ? `Depop Order #${orderId}`
            : "Depop Item";
        const size = String(line?.size || "").trim();
        const thumbnailUrl = String(
          line?.picture_url || (Array.isArray(r.picture_urls) ? r.picture_urls[0] : "") || ""
        ).trim();
        const buyer =
          r.buyer && r.buyer.username
            ? String(r.buyer.username).startsWith("@")
              ? String(r.buyer.username)
              : `@${r.buyer.username}`
            : "";

        // Prefer per-line item price for bundles, then gross items_amount (matching Nifty), then seller_amount
        const linePrice = line?.price ?? line?.amount ?? line?.item_price ?? line?.unit_price;
        const price =
          extractPriceString(linePrice) ||
          extractPriceString(r.items_amount) ||
          extractPriceString(r.seller_amount) ||
          "0.00";
        const currency = String(
          r.currency ||
          (linePrice && typeof linePrice === "object" ? linePrice.currency : "") ||
          ""
        ).toUpperCase();
        const soldAt = r.sold_timestamp || new Date().toISOString();
        const orderUrl = r.purchase_id
          ? `https://www.depop.com/sellinghub/sold-items/${r.purchase_id}/`
          : "";

        // Check native Depop SKU fields first, then fall back to strict title + description auto-detect
        const nativeSku = String(
          line?.sku ||
          line?.seller_sku ||
          line?.sku_code ||
          line?.merchant_sku ||
          line?.custom_sku ||
          line?.product_sku ||
          line?.product?.sku ||
          line?.variant?.sku ||
          r?.sku ||
          ""
        ).trim();
        const searchText = [lineTitle, description].filter(Boolean).join("\n");
        const rawSku = nativeSku || extractDepopSku(searchText, customPrefix);
        const parsed = parseInventoryItem(rawSku, title, orderId);
        const dedupKey =
          !parsed.hasSku || parsed.systemType === "location"
            ? `${parsed.hasSku ? "loc" : "nosku"}:${orderRef || orderId}:${lineItemId}:${title.toLowerCase()}`
            : parsed.dedupKey;

        normalized.push({
          skuNum: parsed.skuNum,
          sku: parsed.skuDisplay,
          skuDisplay: parsed.skuDisplay,
          hasSku: parsed.hasSku,
          systemType: parsed.systemType,
          locationTag: parsed.locationTag,
          sortBucket: parsed.sortBucket,
          dedupKey,
          title,
          size,
          buyer,
          marketplace: "Depop",
          source: "depop",
          price,
          currency,
          soldAt,
          orderId,
          orderRef,
          lineItemId,
          isBundle,
          orderUrl,
          itemUrl: "",
          thumbnailUrl,
        });
      }
    }

    return normalized;
  }

  const api = {
    extractDepopSku,
    extractPriceString,
    getCurrencySymbol,
    isHashtagKeywordLine,
    isPlaceholderSku,
    normalizeTitleForKey,
    parseInventoryItem,
    sortPullItems,
    formatTaskTitle,
    formatTaskNotes,
    formatBridgeTitle,
    getItemMatchKeys,
    extractTaskKeys,
    sanitizeCompletedKeysMap,
    normalizeDepopReceipts,
  };

  root.PickListSku = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
