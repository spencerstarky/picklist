/**
 * PickList - Multi-Format Printable Pull Sheet Controller
 * Renders a live on-screen preview AND generates exact-dimension PDFs
 * (4x6", 6x4", or 8.5x11") so Chrome never injects date/URL headers or blank labels.
 */
(function () {
  "use strict";

  const PAGE_RULES = {
    "letter": "@page { size: letter portrait; margin: 0; }",
    "label-4x6": "@page { size: 4in 6in; margin: 0; }",
    "label-4x6-landscape": "@page { size: 6in 4in; margin: 0; }",
  };

  const PDF_SPECS = {
    "letter": {
      widthPt: 612,
      heightPt: 792,
      pxWidth: 1700,
      pxHeight: 2200,
      filename: "picklist-pull-sheet-letter.pdf",
    },
    "label-4x6": {
      widthPt: 288,
      heightPt: 432,
      pxWidth: 1200,
      pxHeight: 1800,
      filename: "picklist-pull-sheet-4x6.pdf",
    },
    "label-4x6-landscape": {
      widthPt: 432,
      heightPt: 288,
      pxWidth: 1800,
      pxHeight: 1200,
      filename: "picklist-pull-sheet-6x4.pdf",
    },
  };

  let currentPayload = { items: [] };
  let currentLayout = "letter";
  let currentShowPhotos = true;
  let payloadHasAnyPhotos = true;
  let lastPdfBlobUrl = "";

  function isUnsortedItem(item) {
    return !item || !item.hasSku || item.sortBucket === 3;
  }

  function formatSkuLabel(item) {
    if (isUnsortedItem(item)) {
      return { text: "UNSORTED / NO SKU", unsorted: true };
    }
    const raw = String(item.skuDisplay || item.sku || "").trim();
    if (item.systemType === "numeric" && item.skuNum > 0) {
      const stripped = raw.replace(/^SKU\s+/i, "");
      return { text: stripped || String(item.skuNum), unsorted: false };
    }
    return { text: raw.replace(/^\[|\]$/g, "") || raw, unsorted: false };
  }

  function formatCompactSkuLabel(item) {
    if (isUnsortedItem(item)) {
      return { text: "NO SKU", unsorted: true };
    }
    const raw = String(item.skuDisplay || item.sku || "").trim();
    if (item.systemType === "numeric" && item.skuNum > 0) {
      const stripped = raw.replace(/^SKU\s+/i, "");
      return { text: `SKU ${stripped || String(item.skuNum)}`, unsorted: false };
    }
    return { text: raw.replace(/^\[|\]$/g, "") || raw, unsorted: false };
  }

  function formatBuyerOrRef(item) {
    if (item.buyer) {
      return item.buyer.startsWith("@") ? item.buyer : `@${item.buyer}`;
    }
    const ref = String(item.orderRef || item.orderId || "").trim();
    if (ref) {
      return `#${ref.length <= 16 ? ref : ref.slice(0, 8)}`;
    }
    return "—";
  }

  function formatTitleAndSize(item) {
    const base = String(item.title || "Untitled Item").trim();
    if (item.size && !base.toLowerCase().includes(`(${String(item.size).toLowerCase()})`)) {
      return `${base} (${item.size})`;
    }
    return base;
  }

  function formatLabelMeta(item) {
    const parts = [];
    const size = String(item.size || "").trim();
    if (size) {
      parts.push(`Size ${size}`);
    }
    const ref = formatBuyerOrRef(item);
    if (ref && ref !== "—") {
      parts.push(item.buyer ? ref : `Order ${ref}`);
    }
    return parts.join(" · ");
  }

  function formatHeaderMeta(payload) {
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const generatedAt = payload?.generatedAt ? new Date(payload.generatedAt) : new Date();
    const sources = Array.isArray(payload?.sources) && payload.sources.length
      ? payload.sources.join(" / ")
      : "Nifty.ai";
    const dateStr = generatedAt.toLocaleString([], {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    const countLabel = `${items.length} ${items.length === 1 ? "item" : "items"}`;
    return { dateStr, sources, countLabel };
  }

  // -------------------------------------------------------------------------
  // Live HTML Preview Renderers
  // -------------------------------------------------------------------------
  function createThumbnail(url, imgClass, phClass) {
    if (url) {
      const img = document.createElement("img");
      img.className = imgClass;
      img.src = url;
      img.alt = "";
      img.addEventListener("error", () => {
        const ph = document.createElement("span");
        ph.className = phClass;
        img.replaceWith(ph);
      });
      return img;
    }
    const ph = document.createElement("span");
    ph.className = phClass;
    return ph;
  }

  function buildStandardTable(items) {
    const table = document.createElement("table");
    table.className = "sheet-table";

    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    const cols = [
      { label: "[ ]", cls: "col-check" },
      { label: "Photo", cls: "col-thumb" },
      { label: "Bin / SKU", cls: "col-sku" },
      { label: "Item Title & Size", cls: "col-title" },
      { label: "Platform", cls: "col-plat" },
      { label: "Buyer / Ref", cls: "col-ref" },
    ];
    for (const c of cols) {
      const th = document.createElement("th");
      th.className = c.cls;
      th.textContent = c.label;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const item of items) {
      const tr = document.createElement("tr");

      const tdCheck = document.createElement("td");
      tdCheck.className = "col-check";
      const box = document.createElement("span");
      box.className = "checkbox-box";
      box.setAttribute("aria-label", "Pull checkbox");
      tdCheck.appendChild(box);
      tr.appendChild(tdCheck);

      const tdThumb = document.createElement("td");
      tdThumb.className = "col-thumb";
      tdThumb.appendChild(createThumbnail(item.thumbnailUrl, "item-thumb", "thumb-ph"));
      tr.appendChild(tdThumb);

      const tdSku = document.createElement("td");
      const skuInfo = formatSkuLabel(item);
      tdSku.className = `col-sku sku-cell${skuInfo.unsorted ? " unsorted" : ""}`;
      tdSku.textContent = skuInfo.text;
      tr.appendChild(tdSku);

      const tdTitle = document.createElement("td");
      tdTitle.className = "col-title";
      const clamp = document.createElement("div");
      clamp.className = "title-clamp";
      clamp.textContent = formatTitleAndSize(item);
      tdTitle.appendChild(clamp);
      tr.appendChild(tdTitle);

      const tdPlat = document.createElement("td");
      tdPlat.className = "col-plat platform-cell";
      tdPlat.textContent = item.marketplace || (item.source === "depop" ? "Depop" : "Nifty");
      tr.appendChild(tdPlat);

      const tdRef = document.createElement("td");
      tdRef.className = "col-ref ref-cell";
      tdRef.textContent = formatBuyerOrRef(item);
      tr.appendChild(tdRef);

      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    return table;
  }

  function buildLabelList(items) {
    const list = document.createElement("div");
    list.className = "label-list";

    for (const item of items) {
      const row = document.createElement("div");
      row.className = "label-item";

      const check = document.createElement("span");
      check.className = "label-check";
      check.setAttribute("aria-label", "Pull checkbox");
      row.appendChild(check);

      row.appendChild(createThumbnail(item.thumbnailUrl, "label-thumb", "label-thumb-ph"));

      const body = document.createElement("div");
      body.className = "label-body";

      const top = document.createElement("div");
      top.className = "label-top";

      const skuInfo = formatCompactSkuLabel(item);
      const skuEl = document.createElement("span");
      skuEl.className = `label-sku${skuInfo.unsorted ? " unsorted" : ""}`;
      skuEl.textContent = skuInfo.text;
      top.appendChild(skuEl);

      const platEl = document.createElement("span");
      platEl.className = "label-plat";
      platEl.textContent = item.marketplace || (item.source === "depop" ? "Depop" : "Nifty");
      top.appendChild(platEl);

      body.appendChild(top);

      const titleEl = document.createElement("div");
      titleEl.className = "label-title";
      titleEl.textContent = String(item.title || "Untitled Item").trim();
      body.appendChild(titleEl);

      const metaText = formatLabelMeta(item);
      if (metaText) {
        const metaEl = document.createElement("div");
        metaEl.className = "label-meta";
        metaEl.textContent = metaText;
        body.appendChild(metaEl);
      }

      row.appendChild(body);
      list.appendChild(row);
    }

    return list;
  }

  function renderPullSheet(payload) {
    currentPayload = payload && typeof payload === "object" ? payload : { items: [] };
    const items = Array.isArray(currentPayload.items) ? currentPayload.items : [];
    const { dateStr, sources, countLabel } = formatHeaderMeta(currentPayload);

    payloadHasAnyPhotos = items.some((it) => Boolean(it && String(it.thumbnailUrl || "").trim()));
    const photosLabel = document.getElementById("togglePhotos")?.closest(".toolbar-toggle");
    if (photosLabel) {
      photosLabel.style.display = payloadHasAnyPhotos ? "" : "none";
    }
    document.body.classList.toggle("hide-photos", !(currentShowPhotos && payloadHasAnyPhotos));

    document.getElementById("metaGenerated").textContent = dateStr;
    document.getElementById("metaSources").textContent = `Source: ${sources}`;
    document.getElementById("metaCount").textContent = countLabel;
    document.getElementById("toolbarSummary").textContent = `${countLabel} • ${sources} • ${dateStr}`;

    const container = document.getElementById("tableContainer");
    container.textContent = "";

    const skuFaqBanner = document.getElementById("skuFaqBanner");
    if (skuFaqBanner) {
      const isDepopSource =
        currentPayload.orderSource === "depop" ||
        (Array.isArray(currentPayload.sources) && currentPayload.sources.some((s) => /depop/i.test(String(s))));
      const allUnsorted = items.length > 0 && items.every(isUnsortedItem);
      skuFaqBanner.style.display = isDepopSource && allUnsorted ? "flex" : "none";
    }

    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "No unshipped items in the current pull queue. Run a sync or open your active orders tab first.";
      container.appendChild(empty);
      return;
    }

    container.appendChild(buildStandardTable(items));
    container.appendChild(buildLabelList(items));
  }

  // -------------------------------------------------------------------------
  // Exact-Dimension High-DPI Canvas -> PDF Renderer
  // -------------------------------------------------------------------------
  async function loadImageForCanvas(url) {
    if (!url) return null;
    try {
      const resp = await fetch(url, { mode: "cors", credentials: "omit" });
      if (resp.ok) {
        const blob = await resp.blob();
        if (typeof createImageBitmap === "function") {
          const bmp = await createImageBitmap(blob);
          return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close && bmp.close() };
        }
      }
    } catch (_) {}

    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      const timer = setTimeout(() => resolve(null), 2500);
      img.onload = () => {
        clearTimeout(timer);
        resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight, close: null });
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      img.src = url;
    });
  }

  function truncateText(ctx, text, maxWidth) {
    const str = String(text || "").trim();
    if (!str || ctx.measureText(str).width <= maxWidth) return str;
    let lo = 0;
    let hi = str.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(str.slice(0, mid) + "…").width <= maxWidth) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return str.slice(0, Math.max(0, lo)).trimEnd() + "…";
  }

  function wrapCanvasLines(ctx, text, maxWidth, maxLines) {
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const lines = [];
    let current = "";
    let idx = 0;

    while (idx < words.length && lines.length < maxLines) {
      const word = words[idx];
      const next = current ? `${current} ${word}` : word;
      if (ctx.measureText(next).width <= maxWidth || !current) {
        current = next;
        idx++;
      } else {
        lines.push(current);
        current = "";
      }
    }
    if (current && lines.length < maxLines) {
      lines.push(current);
    } else if (current && lines.length === maxLines) {
      lines[maxLines - 1] = `${lines[maxLines - 1]} ${current}`;
    }

    if (idx < words.length || (lines.length && ctx.measureText(lines[lines.length - 1]).width > maxWidth)) {
      const last = lines[lines.length - 1] + (idx < words.length ? "…" : "");
      lines[lines.length - 1] = truncateText(ctx, last, maxWidth);
    }
    return lines;
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }

  function drawCoverImage(ctx, imgObj, x, y, size, radius, boostContrast) {
    ctx.save();
    drawRoundedRect(ctx, x, y, size, size, radius);
    ctx.clip();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, size, size);

    if (imgObj && imgObj.width > 0 && imgObj.height > 0) {
      const scale = Math.max(size / imgObj.width, size / imgObj.height);
      const sw = size / scale;
      const sh = size / scale;
      const sx = (imgObj.width - sw) / 2;
      const sy = (imgObj.height - sh) / 2;
      try {
        if (boostContrast && "filter" in ctx) {
          ctx.filter = "contrast(1.08)";
        }
        ctx.drawImage(imgObj.source, sx, sy, sw, sh, x, y, size, size);
      } catch (_) {
        // Ignore tainted/decode errors cleanly
      }
      ctx.filter = "none";
    }
    ctx.restore();

    ctx.save();
    drawRoundedRect(ctx, x, y, size, size, radius);
    if (imgObj && imgObj.width > 0) {
      ctx.strokeStyle = "#71717a";
      ctx.lineWidth = 2;
      ctx.stroke();
    } else {
      ctx.setLineDash([6, 5]);
      ctx.strokeStyle = "#a1a1aa";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawThermalPages(spec, items, images, meta, showPhotos, isLandscape) {
    const pad = 42; // 0.14in at 300 DPI
    const contentW = spec.pxWidth - pad * 2;
    const headerH = isLandscape ? 112 : 122;
    const rowH = showPhotos ? (isLandscape ? 200 : 212) : (isLandscape ? 200 : 198);
    const bodyTop = pad + headerH;
    const availableH = spec.pxHeight - bodyTop - pad;
    const itemsPerPage = Math.max(1, Math.floor(availableH / rowH));
    const totalPages = Math.max(1, Math.ceil(items.length / itemsPerPage));
    const pages = [];

    const sans = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
    const mono = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

    for (let p = 0; p < totalPages; p++) {
      const slice = items.slice(p * itemsPerPage, (p + 1) * itemsPerPage);
      const canvas = document.createElement("canvas");
      canvas.width = spec.pxWidth;
      canvas.height = spec.pxHeight;
      const ctx = canvas.getContext("2d");

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, spec.pxWidth, spec.pxHeight);

      // Header
      ctx.fillStyle = "#000000";
      ctx.font = `800 ${isLandscape ? 42 : 40}px ${sans}`;
      ctx.textBaseline = "top";
      ctx.fillText("PickList — Daily Pull Sheet", pad, pad);

      if (totalPages > 1) {
        const pageStr = `${p + 1} / ${totalPages}`;
        ctx.font = `700 28px ${sans}`;
        const pw = ctx.measureText(pageStr).width;
        ctx.fillText(pageStr, spec.pxWidth - pad - pw, pad + 6);
      }

      ctx.fillStyle = "#18181b";
      ctx.font = `600 27px ${sans}`;
      ctx.fillText(
        truncateText(ctx, `${meta.dateStr}  •  Source: ${meta.sources}  •  ${meta.countLabel}`, contentW),
        pad,
        pad + 56
      );

      ctx.fillStyle = "#000000";
      ctx.fillRect(pad, pad + 98, contentW, 5);

      if (!slice.length) {
        ctx.fillStyle = "#3f3f46";
        ctx.font = `500 32px ${sans}`;
        ctx.fillText("No unshipped items in the current pull queue.", pad, bodyTop + 40);
      }

      // Rows
      for (let i = 0; i < slice.length; i++) {
        const item = slice[i];
        const globalIdx = p * itemsPerPage + i;
        const rowY = bodyTop + i * rowH;
        const textTop = rowY + (isLandscape ? 16 : 18);

        // Checkbox
        const checkSize = 44;
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 4;
        ctx.strokeRect(pad + 2, textTop + 6, checkSize, checkSize);

        let textX = pad + checkSize + 24;

        // Thumbnail
        if (showPhotos) {
          const thumbSize = isLandscape ? 114 : 120;
          drawCoverImage(ctx, images[globalIdx], textX, textTop + 2, thumbSize, 8, true);
          textX += thumbSize + 22;
        }

        const textW = spec.pxWidth - pad - textX;

        // Platform badge (top right)
        const platLabel = String(item.marketplace || (item.source === "depop" ? "Depop" : "Nifty")).toUpperCase();
        ctx.font = `800 24px ${sans}`;
        const platTextW = ctx.measureText(platLabel).width;
        const platPadX = 12;
        const platW = platTextW + platPadX * 2;
        const platH = 38;
        const platX = spec.pxWidth - pad - platW;
        drawRoundedRect(ctx, platX, textTop + 1, platW, platH, 8);
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.fillStyle = "#000000";
        ctx.fillText(platLabel, platX + platPadX, textTop + 7);

        // SKU / NO SKU badge (top left)
        const skuInfo = formatCompactSkuLabel(item);
        const skuMaxW = Math.max(80, platX - textX - 18);
        if (skuInfo.unsorted) {
          ctx.font = `800 25px ${mono}`;
          const stw = Math.min(skuMaxW - 22, ctx.measureText(skuInfo.text).width);
          const sw = stw + 22;
          drawRoundedRect(ctx, textX, textTop + 1, sw, 38, 8);
          ctx.strokeStyle = "#000000";
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.fillStyle = "#000000";
          ctx.fillText(skuInfo.text, textX + 11, textTop + 7);
        } else {
          ctx.fillStyle = "#000000";
          ctx.font = `800 ${isLandscape ? 38 : 36}px ${mono}`;
          ctx.fillText(truncateText(ctx, skuInfo.text, skuMaxW), textX, textTop);
        }

        // Item Title (up to 2 lines)
        ctx.fillStyle = "#000000";
        ctx.font = `600 ${isLandscape ? 33 : 31}px ${sans}`;
        const titleLines = wrapCanvasLines(ctx, String(item.title || "Untitled Item").trim(), textW, 2);
        const titleLineH = isLandscape ? 40 : 38;
        let curY = textTop + 46;
        for (const line of titleLines) {
          ctx.fillText(line, textX, curY);
          curY += titleLineH;
        }

        // Meta line (Size · @buyer / Order #)
        const metaLine = formatLabelMeta(item);
        if (metaLine) {
          ctx.fillStyle = "#18181b";
          ctx.font = `600 26px ${mono}`;
          ctx.fillText(truncateText(ctx, metaLine, textW), textX, curY + 5);
        }

        // Row divider (skip after last item on page)
        if (i < slice.length - 1) {
          ctx.fillStyle = "#111111";
          ctx.fillRect(pad, rowY + rowH - 2, contentW, 2);
        }
      }

      const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
      pages.push({
        widthPt: spec.widthPt,
        heightPt: spec.heightPt,
        pixelWidth: spec.pxWidth,
        pixelHeight: spec.pxHeight,
        jpegBytes: window.PickListPdfBuilder.dataUrlToUint8Array(dataUrl),
      });
    }

    return pages;
  }

  function drawLetterPages(spec, items, images, meta, showPhotos) {
    const padX = 80;
    const padY = 76;
    const contentW = spec.pxWidth - padX * 2;
    const headerH = 104;
    const thH = 48;
    const rowH = showPhotos ? 104 : 84;
    const footerH = 44;
    const bodyTop = padY + headerH + thH;
    const availableH = spec.pxHeight - bodyTop - padY - footerH;
    const itemsPerPage = Math.max(1, Math.floor(availableH / rowH));
    const totalPages = Math.max(1, Math.ceil(items.length / itemsPerPage));
    const pages = [];

    const sans = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
    const mono = 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

    const colRatios = showPhotos
      ? [
          { key: "check", label: "[ ]", w: 0.05 },
          { key: "thumb", label: "PHOTO", w: 0.08 },
          { key: "sku", label: "BIN / SKU", w: 0.19 },
          { key: "title", label: "ITEM TITLE & SIZE", w: 0.41 },
          { key: "plat", label: "PLATFORM", w: 0.11 },
          { key: "ref", label: "BUYER / REF", w: 0.16 },
        ]
      : [
          { key: "check", label: "[ ]", w: 0.05 },
          { key: "sku", label: "BIN / SKU", w: 0.2 },
          { key: "title", label: "ITEM TITLE & SIZE", w: 0.47 },
          { key: "plat", label: "PLATFORM", w: 0.11 },
          { key: "ref", label: "BUYER / REF", w: 0.17 },
        ];

    const cols = [];
    let cx = padX;
    for (const c of colRatios) {
      const cw = Math.round(contentW * c.w);
      cols.push({ ...c, x: cx, cw });
      cx += cw;
    }

    for (let p = 0; p < totalPages; p++) {
      const slice = items.slice(p * itemsPerPage, (p + 1) * itemsPerPage);
      const canvas = document.createElement("canvas");
      canvas.width = spec.pxWidth;
      canvas.height = spec.pxHeight;
      const ctx = canvas.getContext("2d");

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, spec.pxWidth, spec.pxHeight);

      // Header
      ctx.fillStyle = "#111111";
      ctx.textBaseline = "top";
      ctx.font = `800 38px ${sans}`;
      ctx.fillText("PickList — Daily Pull Sheet", padX, padY);

      const metaText = `${meta.dateStr}  •  Source: ${meta.sources}  •  ${meta.countLabel}`;
      ctx.font = `500 22px ${sans}`;
      ctx.fillStyle = "#27272a";
      const mw = ctx.measureText(metaText).width;
      ctx.fillText(metaText, spec.pxWidth - padX - mw, padY + 12);

      ctx.fillStyle = "#111111";
      ctx.fillRect(padX, padY + 62, contentW, 4);

      // Table Header
      const thY = padY + headerH;
      ctx.font = `700 18px ${sans}`;
      ctx.fillStyle = "#111111";
      for (const c of cols) {
        if (c.key === "check" || c.key === "thumb") {
          const tw = ctx.measureText(c.label).width;
          ctx.fillText(c.label, c.x + (c.cw - tw) / 2, thY + 10);
        } else {
          ctx.fillText(c.label, c.x + 8, thY + 10);
        }
      }
      ctx.fillRect(padX, thY + thH - 4, contentW, 3);

      // Rows
      for (let i = 0; i < slice.length; i++) {
        const item = slice[i];
        const globalIdx = p * itemsPerPage + i;
        const rowY = bodyTop + i * rowH;
        const midY = rowY + rowH / 2;

        for (const c of cols) {
          if (c.key === "check") {
            const bs = 28;
            ctx.strokeStyle = "#111111";
            ctx.lineWidth = 3;
            ctx.strokeRect(c.x + (c.cw - bs) / 2, midY - bs / 2, bs, bs);
          } else if (c.key === "thumb") {
            const ts = 74;
            drawCoverImage(ctx, images[globalIdx], c.x + (c.cw - ts) / 2, midY - ts / 2, ts, 6, false);
          } else if (c.key === "sku") {
            const skuInfo = formatSkuLabel(item);
            ctx.fillStyle = "#111111";
            ctx.font = skuInfo.unsorted ? `700 19px ${mono}` : `700 24px ${mono}`;
            ctx.fillText(truncateText(ctx, skuInfo.text, c.cw - 16), c.x + 8, midY - 12);
          } else if (c.key === "title") {
            ctx.fillStyle = "#111111";
            ctx.font = `500 22px ${sans}`;
            const lines = wrapCanvasLines(ctx, formatTitleAndSize(item), c.cw - 16, 2);
            const lh = 28;
            const startY = midY - (lines.length * lh) / 2 + 2;
            lines.forEach((ln, li) => ctx.fillText(ln, c.x + 8, startY + li * lh));
          } else if (c.key === "plat") {
            ctx.fillStyle = "#111111";
            ctx.font = `600 21px ${sans}`;
            ctx.fillText(
              truncateText(ctx, item.marketplace || (item.source === "depop" ? "Depop" : "Nifty"), c.cw - 16),
              c.x + 8,
              midY - 11
            );
          } else if (c.key === "ref") {
            ctx.fillStyle = "#111111";
            ctx.font = `500 20px ${mono}`;
            ctx.fillText(truncateText(ctx, formatBuyerOrRef(item), c.cw - 16), c.x + 8, midY - 10);
          }
        }

        ctx.fillStyle = "#d4d4d8";
        ctx.fillRect(padX, rowY + rowH - 2, contentW, 2);
      }

      if (totalPages > 1) {
        ctx.fillStyle = "#71717a";
        ctx.font = `500 19px ${sans}`;
        const pf = `Page ${p + 1} of ${totalPages}`;
        const pfw = ctx.measureText(pf).width;
        ctx.fillText(pf, spec.pxWidth - padX - pfw, spec.pxHeight - padY - 16);
      }

      const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
      pages.push({
        widthPt: spec.widthPt,
        heightPt: spec.heightPt,
        pixelWidth: spec.pxWidth,
        pixelHeight: spec.pxHeight,
        jpegBytes: window.PickListPdfBuilder.dataUrlToUint8Array(dataUrl),
      });
    }

    return pages;
  }

  async function generatePullSheetPdf() {
    if (!window.PickListPdfBuilder) {
      throw new Error("PDF builder module failed to load.");
    }
    const spec = PDF_SPECS[currentLayout] || PDF_SPECS.letter;
    const items = Array.isArray(currentPayload?.items) ? currentPayload.items : [];
    const meta = formatHeaderMeta(currentPayload);

    const effectiveShowPhotos = currentShowPhotos && payloadHasAnyPhotos;
    const images = effectiveShowPhotos
      ? await Promise.all(items.map((it) => loadImageForCanvas(it.thumbnailUrl)))
      : items.map(() => null);

    try {
      const pages =
        currentLayout === "letter"
          ? drawLetterPages(spec, items, images, meta, effectiveShowPhotos)
          : drawThermalPages(spec, items, images, meta, effectiveShowPhotos, currentLayout === "label-4x6-landscape");

      const pdfBytes = window.PickListPdfBuilder.buildPdfFromJpegPages(pages);
      const blob = new Blob([pdfBytes], { type: "application/pdf" });
      return { blob, filename: spec.filename };
    } finally {
      for (const img of images) {
        if (img && typeof img.close === "function") {
          try {
            img.close();
          } catch (_) {}
        }
      }
    }
  }

  async function handlePrintPdf(btn) {
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Building PDF…";
    try {
      const { blob } = await generatePullSheetPdf();
      if (lastPdfBlobUrl) {
        URL.revokeObjectURL(lastPdfBlobUrl);
      }
      lastPdfBlobUrl = URL.createObjectURL(blob);

      if (typeof chrome !== "undefined" && chrome.tabs && typeof chrome.tabs.create === "function") {
        await chrome.tabs.create({ url: lastPdfBlobUrl, active: true });
      } else {
        window.open(lastPdfBlobUrl, "_blank");
      }
    } catch (err) {
      console.error("[PickList Print] PDF generation failed, falling back to browser print:", err);
      window.print();
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  async function handleSavePdf(btn) {
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      const { blob, filename } = await generatePullSheetPdf();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      console.error("[PickList Print] PDF save failed:", err);
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  function applyLayout(layout) {
    const safeLayout = Object.prototype.hasOwnProperty.call(PAGE_RULES, layout) ? layout : "letter";
    currentLayout = safeLayout;
    document.body.dataset.layout = safeLayout;
    const styleEl = document.getElementById("dynamicPageStyle");
    if (styleEl) {
      styleEl.textContent = PAGE_RULES[safeLayout];
    }
    const selectEl = document.getElementById("paperSizeSelect");
    if (selectEl && selectEl.value !== safeLayout) {
      selectEl.value = safeLayout;
    }
  }

  function applyShowPhotos(showPhotos) {
    const show = showPhotos !== false;
    currentShowPhotos = show;
    document.body.classList.toggle("hide-photos", !(currentShowPhotos && payloadHasAnyPhotos));
    const toggleEl = document.getElementById("togglePhotos");
    if (toggleEl) {
      toggleEl.checked = show;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const printBtn = document.getElementById("btnPrintNow");
    const savePdfBtn = document.getElementById("btnSavePdf");
    const paperSelect = document.getElementById("paperSizeSelect");
    const photosToggle = document.getElementById("togglePhotos");

    if (printBtn) {
      printBtn.addEventListener("click", () => handlePrintPdf(printBtn));
    }

    if (savePdfBtn) {
      savePdfBtn.addEventListener("click", () => handleSavePdf(savePdfBtn));
    }

    if (paperSelect) {
      paperSelect.addEventListener("change", () => {
        const chosen = paperSelect.value;
        applyLayout(chosen);
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
          chrome.storage.local.set({ printPaperSize: chosen });
        }
      });
    }

    if (photosToggle) {
      photosToggle.addEventListener("change", () => {
        const show = photosToggle.checked;
        applyShowPhotos(show);
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
          chrome.storage.local.set({ printShowPhotos: show });
        }
      });
    }

    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get(["printSheetPayload", "printPaperSize", "printShowPhotos", "isPaid"], (res) => {
        applyLayout(res?.printPaperSize || "letter");
        applyShowPhotos(res?.printShowPhotos !== false);
        const upsellEl = document.getElementById("proUpsellBanner");
        if (upsellEl) {
          upsellEl.style.display = res?.isPaid ? "none" : "flex";
        }
        renderPullSheet(res && res.printSheetPayload ? res.printSheetPayload : { items: [] });
      });
    } else {
      applyLayout("letter");
      applyShowPhotos(true);
      const upsellEl = document.getElementById("proUpsellBanner");
      if (upsellEl) {
        upsellEl.style.display = "flex";
      }
      renderPullSheet({ items: [] });
    }
  });
})();
