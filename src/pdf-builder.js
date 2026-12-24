/**
 * PickList - Zero-Dependency PDF 1.4 Multi-Page JPEG Assembler
 * Builds exact-dimension PDFs (e.g. 4x6" = 288x432 pt, 8.5x11" = 612x792 pt)
 * so Chrome prints clean thermal labels with zero browser headers/footers.
 */
(function (root) {
  "use strict";

  function asciiBytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      out[i] = str.charCodeAt(i) & 0xff;
    }
    return out;
  }

  function concatUint8Arrays(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  }

  function padOffset(num) {
    const s = String(num);
    return "0".repeat(Math.max(0, 10 - s.length)) + s;
  }

  /**
   * Decodes a base64 JPEG data URL (from canvas.toDataURL) into raw Uint8Array bytes.
   */
  function dataUrlToUint8Array(dataUrl) {
    const str = String(dataUrl || "");
    const commaIdx = str.indexOf(",");
    const base64 = commaIdx === -1 ? str : str.slice(commaIdx + 1);
    if (typeof atob === "function") {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(base64, "base64"));
    }
    throw new Error("Base64 decoding is unavailable in this environment.");
  }

  /**
   * Builds a valid PDF 1.4 Uint8Array from an array of pages:
   * [{ widthPt, heightPt, jpegBytes, pixelWidth, pixelHeight }]
   */
  function buildPdfFromJpegPages(pages) {
    if (!Array.isArray(pages) || pages.length === 0) {
      throw new Error("Cannot build PDF with zero pages.");
    }

    const chunks = [];
    let byteOffset = 0;
    const pushBytes = (arr) => {
      chunks.push(arr);
      byteOffset += arr.length;
    };
    const pushAscii = (str) => pushBytes(asciiBytes(str));

    // Binary header comment ensures PDF consumers treat the file as binary
    pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    const objects = new Map();
    const pageObjIds = [];

    // Reserve object 1 (Catalog) and 2 (Pages)
    let nextId = 3;
    for (const page of pages) {
      const widthPt = Number(page.widthPt);
      const heightPt = Number(page.heightPt);
      const pxW = Math.round(Number(page.pixelWidth));
      const pxH = Math.round(Number(page.pixelHeight));
      const jpegBytes = page.jpegBytes instanceof Uint8Array
        ? page.jpegBytes
        : new Uint8Array(page.jpegBytes);

      if (!widthPt || !heightPt || !pxW || !pxH || !jpegBytes.length) {
        throw new Error("Invalid PDF page specification.");
      }

      const imgObjId = nextId++;
      const contentObjId = nextId++;
      const pageObjId = nextId++;
      pageObjIds.push(pageObjId);

      const imgHeader = asciiBytes(
        `${imgObjId} 0 obj\n` +
        `<< /Type /XObject /Subtype /Image /Width ${pxW} /Height ${pxH} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode ` +
        `/Length ${jpegBytes.length} >>\nstream\n`
      );
      const imgFooter = asciiBytes(`\nendstream\nendobj\n`);
      objects.set(imgObjId, concatUint8Arrays([imgHeader, jpegBytes, imgFooter]));

      const streamStr = `q ${widthPt} 0 0 ${heightPt} 0 0 cm /Im0 Do Q\n`;
      const contentBytes = asciiBytes(
        `${contentObjId} 0 obj\n` +
        `<< /Length ${streamStr.length} >>\nstream\n` +
        streamStr +
        `endstream\nendobj\n`
      );
      objects.set(contentObjId, contentBytes);

      const pageBytes = asciiBytes(
        `${pageObjId} 0 obj\n` +
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthPt} ${heightPt}] ` +
        `/Resources << /XObject << /Im0 ${imgObjId} 0 R >> >> ` +
        `/Contents ${contentObjId} 0 R >>\nendobj\n`
      );
      objects.set(pageObjId, pageBytes);
    }

    const totalObjs = nextId - 1;
    const kidsRef = pageObjIds.map((id) => `${id} 0 R`).join(" ");
    objects.set(
      1,
      asciiBytes(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`)
    );
    objects.set(
      2,
      asciiBytes(`2 0 obj\n<< /Type /Pages /Kids [ ${kidsRef} ] /Count ${pageObjIds.length} >>\nendobj\n`)
    );

    const offsets = new Array(totalObjs + 1).fill(0);
    for (let id = 1; id <= totalObjs; id++) {
      offsets[id] = byteOffset;
      pushBytes(objects.get(id));
    }

    const xrefOffset = byteOffset;
    pushAscii(`xref\n0 ${totalObjs + 1}\n`);
    pushAscii(`0000000000 65535 f \n`);
    for (let id = 1; id <= totalObjs; id++) {
      pushAscii(`${padOffset(offsets[id])} 00000 n \n`);
    }

    pushAscii(
      `trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\n` +
      `startxref\n${xrefOffset}\n%%EOF\n`
    );

    return concatUint8Arrays(chunks);
  }

  const api = {
    buildPdfFromJpegPages,
    dataUrlToUint8Array,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.PickListPdfBuilder = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
