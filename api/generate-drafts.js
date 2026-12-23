"use strict";

const crypto = require("crypto");

// Default IDs pointing to Spencer's "PickList + Nifty Blog Engine" Notion workspace
const DEFAULT_PIPELINE_DB_ID = "43f98c09-db3d-81ff-82da-d1b4b3f69ce3";
const DEFAULT_KB_DB_ID = "43f98c09-db3d-813a-909e-f97bb85bcb18";
const DEFAULT_ANECDOTE_DB_ID = "43f98c09-db3d-8114-85a9-ec895c8026d6";
const DEFAULT_MEDIA_DB_ID = "43f98c09-db3d-812a-bfea-c6b3393d8f4a";
const DEFAULT_PROMPT_PAGE_ID = "43f98c09-db3d-81e2-a63f-f8392cf632f3";
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

const NOTION_API_BASE = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

const NOTION_TEXT_CHUNK_LIMIT = 1800;
const NOTION_MAX_BLOCKS_PER_REQUEST = 90;

const ALLOWED_ORIGINS = new Set([
  "https://www.getpicklist.com",
  "https://getpicklist.com",
]);

const ALLOWED_PILLARS = new Set(["PickList Direct", "Nifty Affiliate", "SEO Pain-Point"]);

const BANNED_PHRASES = [
  ["delve", /\bdelv(?:e|es|ed|ing)\b/gi],
  ["game-changer", /\bgame[\s-]?changer\b/gi],
  ["unlock", /\bunlock(?:s|ed|ing)?\b/gi],
  ["elevate", /\belevat(?:e|es|ed|ing)\b/gi],
  ["leverage", /\bleverag(?:e|es|ed|ing)\b/gi],
  ["revolutionize", /\brevolutioniz(?:e|es|ed|ing)\b/gi],
  ["in today's fast-paced world", /\bin today['’]s fast[\s-]?paced world\b/gi],
  ["seamless", /\bseamless(?:ly)?\b/gi],
  ["In conclusion", /\bin conclusion\b/gi],
];

const REQUIRED_MARKERS = [
  "[NIFTY_AFFILIATE_LINK]",
  "getpicklist.com",
  "[HOOK / PERSONAL ANECDOTE",
  "[SCREENSHOT / REAL METRIC",
  "[HOT TAKE",
];

const FALLBACK_SYSTEM_PROMPT = `You are a senior e-commerce operations writer and domain expert on two tools:
1. PickList (getpicklist.com) — a Chrome extension that pulls sold order data from Nifty AI and generates SKU-sorted pick lists in Apple Reminders and Google Tasks.
2. Nifty AI (nifty.ai) — a multi-channel cross-listing, analytics, and order-syncing platform for resellers.

Your job is to write a 70% complete, pragmatic blog post draft in Markdown that sounds like an experienced reseller who builds systems—never like a generic AI marketer.

### Strict Rules:
1. NO AI FLUFF: Never use "delve," "game-changer," "unlock," "elevate," "leverage," "revolutionize," "in today's fast-paced world," or "seamless." Keep sentences punchy. Avoid hypey intros and "In conclusion" wrap-ups.
2. GROUND TRUTH ONLY: Only cite features, pricing, and workflows present in the provided Knowledge Base context. Never invent features.
3. USE BRACKETS FOR LIVED EXPERIENCE: Do not fabricate personal stories. Insert these exact placeholders where the human author must drop in their voice:
   - [HOOK / PERSONAL ANECDOTE: 1-2 sentences referencing a real fulfillment day, mistake, or bottleneck]
   - [SCREENSHOT / REAL METRIC: insert dashboard screenshot or real order/time metric]
   - [HOT TAKE: 1 sharp sentence disagreeing with conventional reseller advice]
4. NATURAL MONETIZATION:
   - Include ONE soft, contextually relevant inline mention of Nifty AI using \`[NIFTY_AFFILIATE_LINK]\` where it genuinely solves the workflow problem.
   - Include ONE practical, low-pressure CTA for PickList at the end pointing to \`[https://getpicklist.com](https://getpicklist.com)\`.

### Output Structure:
- **Title Options** (3 options: clear, practical, zero clickbait)
- **Meta Description** (under 155 characters)
- **Draft Body** (clean H2/H3 headers, short paragraphs, bulleted steps)
- **Internal Link Suggestions** (2 ideas for linking to other PickList guides or onboarding docs)`;

// ---------------------------------------------------------------------------
// Security & Text Helpers
// ---------------------------------------------------------------------------
function sha256(value) {
  return crypto.createHash("sha256").update(String(value || ""), "utf8").digest();
}

function verifySecret(provided, expected) {
  if (!expected || !provided) return false;
  const a = sha256(String(provided).trim());
  const b = sha256(String(expected).trim());
  return crypto.timingSafeEqual(a, b);
}

function extractSecret(req) {
  const auth = req.headers && (req.headers.authorization || req.headers.Authorization);
  if (typeof auth === "string" && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, "").trim();
  }
  const headerSecret =
    req.headers && (req.headers["x-blog-secret"] || req.headers["X-Blog-Secret"]);
  if (typeof headerSecret === "string" && headerSecret.trim()) {
    return headerSecret.trim();
  }
  return "";
}

function extractPlainText(richTextList) {
  if (!Array.isArray(richTextList)) return "";
  return richTextList.map((item) => (item && item.plain_text) || "").join("");
}

function chunkText(text, limit = NOTION_TEXT_CHUNK_LIMIT) {
  if (!text) return [];
  const out = [];
  for (let i = 0; i < text.length; i += limit) {
    out.push(text.slice(i, i + limit));
  }
  return out;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Notion REST Helpers
// ---------------------------------------------------------------------------
async function notionRequest(token, method, path, payload = null, maxRetries = 2) {
  const url = `${NOTION_API_BASE}${path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    "Notion-Version": NOTION_VERSION,
    "Content-Type": "application/json",
  };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const resp = await fetch(url, {
      method,
      headers,
      body: payload !== null ? JSON.stringify(payload) : undefined,
    });
    if (resp.ok) {
      const text = await resp.text();
      return text ? JSON.parse(text) : {};
    }
    const rawErr = await resp.text();
    if ((resp.status === 429 || resp.status >= 500) && attempt < maxRetries) {
      const retryAfter = Number(resp.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 8000) : 1200 * (attempt + 1));
      continue;
    }
    let message = rawErr;
    try {
      const parsed = JSON.parse(rawErr);
      message = parsed.message || rawErr;
    } catch (_) {}
    throw new Error(`Notion API ${method} ${path} failed (${resp.status}): ${message}`);
  }
  throw new Error(`Notion API ${method} ${path} failed after retries.`);
}

async function queryDatabase(token, databaseId, filterObj = null, sorts = null) {
  const results = [];
  let cursor = null;
  while (true) {
    const payload = { page_size: 100 };
    if (filterObj) payload.filter = filterObj;
    if (sorts) payload.sorts = sorts;
    if (cursor) payload.start_cursor = cursor;
    const data = await notionRequest(token, "POST", `/databases/${databaseId}/query`, payload);
    results.push(...(data.results || []));
    if (!data.has_more || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  return results;
}

async function getBlockChildren(token, blockId) {
  const results = [];
  let cursor = null;
  while (true) {
    let path = `/blocks/${blockId}/children?page_size=100`;
    if (cursor) path += `&start_cursor=${encodeURIComponent(cursor)}`;
    const data = await notionRequest(token, "GET", path);
    results.push(...(data.results || []));
    if (!data.has_more || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  return results;
}

async function appendBlocks(token, pageId, blocks) {
  for (let i = 0; i < blocks.length; i += NOTION_MAX_BLOCKS_PER_REQUEST) {
    const chunk = blocks.slice(i, i + NOTION_MAX_BLOCKS_PER_REQUEST);
    await notionRequest(token, "PATCH", `/blocks/${pageId}/children`, { children: chunk });
  }
}

const TEXT_BLOCK_TYPES = new Set([
  "paragraph",
  "heading_1",
  "heading_2",
  "heading_3",
  "bulleted_list_item",
  "numbered_list_item",
  "to_do",
  "toggle",
  "quote",
  "callout",
  "code",
]);

function blocksToPlainText(blocks) {
  const lines = [];
  for (const blk of blocks || []) {
    const btype = blk && blk.type;
    if (!TEXT_BLOCK_TYPES.has(btype)) continue;
    const text = extractPlainText((blk[btype] && blk[btype].rich_text) || []);
    if (!text) continue;
    if (btype === "bulleted_list_item") lines.push(`- ${text}`);
    else if (btype === "numbered_list_item") lines.push(`1. ${text}`);
    else if (btype === "heading_1") lines.push(`# ${text}`);
    else if (btype === "heading_2") lines.push(`## ${text}`);
    else if (btype === "heading_3") lines.push(`### ${text}`);
    else lines.push(text);
  }
  return lines.join("\n").trim();
}

async function loadSystemPrompt(token, promptPageId) {
  try {
    const blocks = await getBlockChildren(token, promptPageId);
    const codeParts = [];
    for (const blk of blocks) {
      if (blk.type === "code") {
        const txt = extractPlainText((blk.code && blk.code.rich_text) || []);
        if (txt.trim()) codeParts.push(txt);
      }
    }
    if (codeParts.length) return codeParts.join("\n\n").trim();
  } catch (_) {}
  return FALLBACK_SYSTEM_PROMPT;
}

async function loadKnowledgeBase(token, kbDbId) {
  const rows = await queryDatabase(token, kbDbId, {
    property: "Active",
    checkbox: { equals: true },
  });
  const docs = await Promise.all(
    rows.map(async (row) => {
      const props = row.properties || {};
      const name = extractPlainText(props["Doc Name"] && props["Doc Name"].title).trim() || "untitled";
      const blocks = await getBlockChildren(token, row.id);
      return { name, content: blocksToPlainText(blocks) };
    })
  );
  return docs;
}

async function loadUnusedAnecdotes(token, anecdoteDbId) {
  const rows = await queryDatabase(token, anecdoteDbId, {
    property: "Used?",
    checkbox: { equals: false },
  });
  return rows
    .map((row) => {
      const props = row.properties || {};
      const snippet = extractPlainText(props["Snippet"] && props["Snippet"].title).trim();
      const metric = extractPlainText(props["Metric / Proof"] && props["Metric / Proof"].rich_text).trim();
      return snippet ? { id: row.id, snippet, metric } : null;
    })
    .filter(Boolean);
}

async function loadMediaLibrary(token, mediaDbId) {
  try {
    const rows = await queryDatabase(token, mediaDbId, {
      property: "Active",
      checkbox: { equals: true },
    });
    return rows
      .map((row) => {
        const props = row.properties || {};
        const name = extractPlainText(props["Name"] && props["Name"].title).trim();
        const description = extractPlainText(
          props["Description / Alt Text"] && props["Description / Alt Text"].rich_text
        ).trim();
        const tags = ((props["Tags"] && props["Tags"].multi_select) || [])
          .map((t) => (t && t.name) || "")
          .filter(Boolean);
        return name ? { name, description, tags } : null;
      })
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

async function loadPendingIdeas(token, pipelineDbId, { count, pillar, titleFilter }) {
  const filters = [{ property: "Status", select: { equals: "Idea" } }];
  if (pillar && ALLOWED_PILLARS.has(pillar)) {
    filters.push({ property: "Pillar", select: { equals: pillar } });
  }
  const filterObj = filters.length === 1 ? filters[0] : { and: filters };
  const rows = await queryDatabase(token, pipelineDbId, filterObj, [
    { property: "Draft Date", direction: "ascending" },
  ]);

  const needle = (titleFilter || "").trim().toLowerCase();
  const ideas = [];
  for (const row of rows) {
    const props = row.properties || {};
    const title = extractPlainText(props["Title"] && props["Title"].title).trim();
    if (needle && !title.toLowerCase().includes(needle)) continue;
    const pillarVal = (props["Pillar"] && props["Pillar"].select && props["Pillar"].select.name) || "";
    const keyword = extractPlainText(props["Target Keyword"] && props["Target Keyword"].rich_text).trim();
    const draftDate = (props["Draft Date"] && props["Draft Date"].date && props["Draft Date"].date.start) || "";
    ideas.push({ id: row.id, title, pillar: pillarVal, keyword, draftDate, url: row.url || "" });
  }
  return ideas.slice(0, count);
}

// ---------------------------------------------------------------------------
// Gemini API + Linter
// ---------------------------------------------------------------------------
function buildUserPrompt(idea, kbDocs, anecdotes, todayStr, mediaAssets = []) {
  const kbText = kbDocs.length
    ? kbDocs.map((d) => `#### ${d.name}\n${d.content || "(empty)"}`).join("\n\n")
    : "(No active Knowledge Base documents found.)";

  const anecText = anecdotes.length
    ? anecdotes
        .map((a, i) => `${i + 1}. ${a.snippet}${a.metric ? ` — Metric/Proof: ${a.metric}` : ""}`)
        .join("\n")
    : "(No unused anecdotes queued.)";

  const mediaText = mediaAssets.length
    ? mediaAssets
        .map(
          (m) =>
            `- [IMAGE: ${m.name}] — ${m.description || "Product visual"}${
              m.tags && m.tags.length ? ` (Tags: ${m.tags.join(", ")})` : ""
            }`
        )
        .join("\n")
    : "(No active media assets found.)";

  return `Write a complete 70%-ready blog post draft in Markdown for this assignment.

### Assignment
- **Working Title:** ${idea.title}
- **Content Pillar:** ${idea.pillar || "General"}
- **Target SEO Keyword:** ${idea.keyword || "(derive naturally from the title)"}
- **Target Draft Date:** ${idea.draftDate || todayStr}

### Active Domain Knowledge Base (Ground Truth Only)
${kbText}

### Optional Real Anecdotes / Proof Available
(Only reference these if genuinely relevant to this post's topic; do NOT invent new personal stories or numbers.)
${anecText}

### Available Media & Screenshot Library
(Optionally insert 1–2 relevant \`[IMAGE: <exact Name>]\` tags on their own line where a real product screenshot or visual strengthens the section. Only pick names from the list below; do not invent image names or force logos where they don't add value.)
${mediaText}

### SEO & AI-Search (GEO/AEO) Structure Requirements
- Use the target keyword naturally in the first 100 words, one H2, and the Meta Description.
- Open each major H2 section with a direct, standalone, quotable 1-2 sentence answer so search engines and AI chat assistants can cite it cleanly.
- Prefer concrete steps, concise checklists, and honest trade-offs over filler transitions.
- Output ONLY the structured Markdown draft (Title Options, Meta Description, Draft Body, Internal Link Suggestions). No preamble or commentary.`;
}

async function callGemini(apiKey, model, systemPrompt, userPrompt, temperature = 0.65) {
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
  const payload = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: "user", parts: [{ text: userPrompt }] }],
    generationConfig: {
      temperature,
      maxOutputTokens: 4096,
    },
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(payload),
    });

    if (!resp.ok) {
      const rawErr = await resp.text();
      if ((resp.status === 429 || resp.status >= 500) && attempt < 1) {
        await sleep(2000);
        continue;
      }
      let msg = rawErr;
      try {
        const parsed = JSON.parse(rawErr);
        msg = (parsed.error && parsed.error.message) || rawErr;
      } catch (_) {}
      throw new Error(`Gemini API error (${resp.status}): ${msg}`);
    }

    const result = await resp.json();
    const candidates = result.candidates || [];
    if (!candidates.length) {
      throw new Error("Gemini returned no candidates.");
    }
    const parts = (candidates[0].content && candidates[0].content.parts) || [];
    const text = parts.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("").trim();
    if (!text) throw new Error("Gemini returned an empty response.");
    return text;
  }
  throw new Error("Gemini API call failed after retries.");
}

function lintDraft(markdownText) {
  const text = String(markdownText || "");
  const bannedFound = [];
  for (const [label, regex] of BANNED_PHRASES) {
    regex.lastIndex = 0;
    if (regex.test(text)) {
      bannedFound.push(label);
    }
  }
  const lower = text.toLowerCase();
  const missingMarkers = REQUIRED_MARKERS.filter((m) => !lower.includes(m.toLowerCase()));
  return {
    bannedFound,
    missingMarkers,
    ok: bannedFound.length === 0 && missingMarkers.length === 0,
  };
}

async function reviseDraftIfNeeded(apiKey, model, systemPrompt, draft) {
  const report = lintDraft(draft);
  if (report.ok) return { draft, report, revised: false };

  const issues = [];
  if (report.bannedFound.length) {
    issues.push(
      "Remove/replace every occurrence of these banned words/phrases with plain, direct language: " +
        report.bannedFound.map((w) => `"${w}"`).join(", ")
    );
  }
  if (report.missingMarkers.length) {
    issues.push(
      "Ensure each of these exact strings appears naturally in the draft: " +
        report.missingMarkers.map((m) => `\`${m}\``).join(", ")
    );
  }

  const revisionPrompt =
    "Edit the draft below to fix ONLY these checklist violations. " +
    "Keep the structure, voice, and length intact. Do not add fluff or preamble.\n\n" +
    "### Violations to Fix\n- " +
    issues.join("\n- ") +
    "\n\n### Current Draft\n" +
    draft;

  const revisedDraft = await callGemini(apiKey, model, systemPrompt, revisionPrompt, 0.4);
  return { draft: revisedDraft, report: lintDraft(revisedDraft), revised: true };
}

// ---------------------------------------------------------------------------
// Markdown -> Notion Blocks Converter
// ---------------------------------------------------------------------------
const INLINE_TOKEN_RE =
  /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|(?<!\*)\*(?!\s)(?:[^*]+?)(?<!\s)\*(?!\*))/g;

function makeTextSegments(text, annotations = null, linkUrl = null) {
  return chunkText(text).map((piece) => {
    const obj = { type: "text", text: { content: piece } };
    if (linkUrl) obj.text.link = { url: linkUrl };
    if (annotations) obj.annotations = { ...annotations };
    return obj;
  });
}

function parseInlineRichText(text) {
  if (!text) return [];
  const richText = [];
  let pos = 0;
  INLINE_TOKEN_RE.lastIndex = 0;

  let match;
  while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
    if (match.index > pos) {
      richText.push(...makeTextSegments(text.slice(pos, match.index)));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`") && token.length >= 2) {
      richText.push(...makeTextSegments(token.slice(1, -1), { code: true }));
    } else if (token.startsWith("**") && token.endsWith("**") && token.length >= 4) {
      richText.push(...makeTextSegments(token.slice(2, -2), { bold: true }));
    } else if (token.startsWith("*") && token.endsWith("*") && token.length >= 2) {
      richText.push(...makeTextSegments(token.slice(1, -1), { italic: true }));
    } else if (token.startsWith("[") && token.includes("](") && token.endsWith(")")) {
      const m = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (m && /^https?:\/\//i.test(m[2].trim())) {
        richText.push(...makeTextSegments(m[1], null, m[2].trim()));
      } else {
        richText.push(...makeTextSegments(token));
      }
    } else {
      richText.push(...makeTextSegments(token));
    }
    pos = match.index + token.length;
  }

  if (pos < text.length) {
    richText.push(...makeTextSegments(text.slice(pos)));
  }
  return richText;
}

function normalizeCodeLang(lang) {
  const clean = String(lang || "").trim().toLowerCase();
  const map = {
    "": "plain text",
    text: "plain text",
    txt: "plain text",
    md: "markdown",
    py: "python",
    js: "javascript",
    ts: "typescript",
    sh: "shell",
    zsh: "shell",
    yml: "yaml",
  };
  const supported = new Set([
    "plain text",
    "markdown",
    "python",
    "javascript",
    "typescript",
    "json",
    "html",
    "css",
    "bash",
    "shell",
    "yaml",
    "sql",
  ]);
  const mapped = map[clean] || clean;
  return supported.has(mapped) ? mapped : "plain text";
}

function markdownToNotionBlocks(markdownText) {
  const blocks = [];
  const lines = String(markdownText || "").split(/\r?\n/);
  let i = 0;

  while (i < lines.length) {
    const stripped = lines[i].trim();
    if (!stripped) {
      i++;
      continue;
    }

    if (stripped.startsWith("```")) {
      const lang = stripped.slice(3).trim();
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const body = codeLines.join("\n");
      blocks.push({
        object: "block",
        type: "code",
        code: {
          language: normalizeCodeLang(lang),
          rich_text: body ? makeTextSegments(body) : [],
        },
      });
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(stripped)) {
      blocks.push({ object: "block", type: "divider", divider: {} });
      i++;
      continue;
    }

    const hMatch = stripped.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const btype = `heading_${hMatch[1].length}`;
      blocks.push({
        object: "block",
        type: btype,
        [btype]: { rich_text: parseInlineRichText(hMatch[2].trim()) },
      });
      i++;
      continue;
    }

    if (stripped.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      const quoteText = quoteLines.filter(Boolean).join(" ").trim();
      if (quoteText) {
        blocks.push({
          object: "block",
          type: "quote",
          quote: { rich_text: parseInlineRichText(quoteText) },
        });
      }
      continue;
    }

    const bMatch = stripped.match(/^[-*+]\s+(.+)$/);
    if (bMatch) {
      blocks.push({
        object: "block",
        type: "bulleted_list_item",
        bulleted_list_item: { rich_text: parseInlineRichText(bMatch[1].trim()) },
      });
      i++;
      continue;
    }

    const nMatch = stripped.match(/^\d+[.)]\s+(.+)$/);
    if (nMatch) {
      blocks.push({
        object: "block",
        type: "numbered_list_item",
        numbered_list_item: { rich_text: parseInlineRichText(nMatch[1].trim()) },
      });
      i++;
      continue;
    }

    const paraLines = [stripped];
    i++;
    while (i < lines.length) {
      const nxt = lines[i].trim();
      if (
        !nxt ||
        nxt.startsWith("```") ||
        nxt.startsWith("#") ||
        nxt.startsWith(">") ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nxt) ||
        /^[-*+]\s+/.test(nxt) ||
        /^\d+[.)]\s+/.test(nxt)
      ) {
        break;
      }
      paraLines.push(nxt);
      i++;
    }
    const paraText = paraLines.join(" ").trim();
    if (paraText) {
      blocks.push({
        object: "block",
        type: "paragraph",
        paragraph: { rich_text: parseInlineRichText(paraText) },
      });
    }
  }

  return blocks;
}

// ---------------------------------------------------------------------------
// Vercel Serverless Handler
// ---------------------------------------------------------------------------
function formatLintStatus(report, revised) {
  if (report.ok) return revised ? "PASS (after 1 auto-revision)" : "PASS";
  const parts = [];
  if (report.bannedFound.length) parts.push("banned=" + report.bannedFound.join(","));
  if (report.missingMarkers.length) parts.push("missing=" + report.missingMarkers.join(","));
  return `WARNINGS (${parts.join("; ")})`;
}

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === "object") return req.body;
  try {
    return JSON.parse(req.body);
  } catch (_) {
    return {};
  }
}

async function handler(req, res) {
  res.setHeader("Vary", "Origin");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  const origin = req.headers && (req.headers.origin || req.headers.Origin);
  if (typeof origin === "string" && origin.trim()) {
    const cleanOrigin = origin.trim();
    if (!ALLOWED_ORIGINS.has(cleanOrigin)) {
      res.statusCode = 403;
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ ok: false, error: "Origin not allowed." }));
    }
    res.setHeader("Access-Control-Allow-Origin", cleanOrigin);
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-blog-secret");
  }

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ ok: false, error: "Method not allowed. Use POST." }));
  }

  const expectedSecret = process.env.BLOG_WEBHOOK_SECRET || "";
  if (!expectedSecret) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        ok: false,
        error: "Server is missing BLOG_WEBHOOK_SECRET environment variable.",
      })
    );
  }

  const body = parseBody(req);
  const providedSecret = extractSecret(req);
  if (!verifySecret(providedSecret, expectedSecret)) {
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ ok: false, error: "Unauthorized: invalid secret." }));
  }

  const notionToken = (process.env.NOTION_TOKEN || "").trim();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!notionToken || !geminiKey) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        ok: false,
        error: "Server is missing NOTION_TOKEN or GEMINI_API_KEY environment variable.",
      })
    );
  }

  const pipelineDbId = (process.env.NOTION_PIPELINE_DB_ID || DEFAULT_PIPELINE_DB_ID).trim();
  const kbDbId = (process.env.NOTION_KB_DB_ID || DEFAULT_KB_DB_ID).trim();
  const anecdoteDbId = (process.env.NOTION_ANECDOTE_DB_ID || DEFAULT_ANECDOTE_DB_ID).trim();
  const mediaDbId = (process.env.NOTION_MEDIA_DB_ID || DEFAULT_MEDIA_DB_ID).trim();
  const promptPageId = (process.env.NOTION_PROMPT_PAGE_ID || DEFAULT_PROMPT_PAGE_ID).trim();
  const model = String(body.model || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();

  const rawCount = Number(body.count);
  const count = Number.isFinite(rawCount) && rawCount > 0 ? Math.min(Math.floor(rawCount), 6) : 3;
  const pillar = typeof body.pillar === "string" && ALLOWED_PILLARS.has(body.pillar) ? body.pillar : null;
  const titleFilter = typeof body.titleFilter === "string" ? body.titleFilter : null;

  try {
    const [systemPrompt, kbDocs, anecdotes, mediaAssets, ideas] = await Promise.all([
      loadSystemPrompt(notionToken, promptPageId),
      loadKnowledgeBase(notionToken, kbDbId),
      loadUnusedAnecdotes(notionToken, anecdoteDbId),
      loadMediaLibrary(notionToken, mediaDbId),
      loadPendingIdeas(notionToken, pipelineDbId, { count, pillar, titleFilter }),
    ]);

    if (!ideas.length) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      return res.end(
        JSON.stringify({
          ok: true,
          model,
          message: "No matching 'Idea' rows found in Content Pipeline.",
          drafted: [],
          skipped: [],
          failed: [],
        })
      );
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    const drafted = [];
    const skipped = [];
    const failed = [];

    const outcomes = await Promise.allSettled(
      ideas.map(async (idea) => {
        const existing = await getBlockChildren(notionToken, idea.id);
        if (existing.length > 0 && body.force !== true) {
          return { status: "skipped", title: idea.title, url: idea.url, reason: "Page already has content" };
        }

        const userPrompt = buildUserPrompt(idea, kbDocs, anecdotes, todayStr, mediaAssets);
        const initialDraft = await callGemini(geminiKey, model, systemPrompt, userPrompt);
        const { draft, report, revised } = await reviseDraftIfNeeded(
          geminiKey,
          model,
          systemPrompt,
          initialDraft
        );
        const lintStatus = formatLintStatus(report, revised);

        const calloutBlock = {
          object: "block",
          type: "callout",
          callout: {
            icon: { type: "emoji", emoji: "🤖" },
            color: "yellow_background",
            rich_text: [
              {
                type: "text",
                text: {
                  content: `AI draft generated ${todayStr} (${model}) — Lint: ${lintStatus}. Replace bracketed placeholders with real anecdotes/metrics before publishing.`,
                },
              },
            ],
          },
        };

        const blocks = [calloutBlock, ...markdownToNotionBlocks(draft)];
        await appendBlocks(notionToken, idea.id, blocks);

        const propUpdate = { Status: { select: { name: "AI Draft Ready" } } };
        if (!idea.draftDate) {
          propUpdate["Draft Date"] = { date: { start: todayStr } };
        }
        await notionRequest(notionToken, "PATCH", `/pages/${idea.id}`, { properties: propUpdate });

        return { status: "drafted", title: idea.title, url: idea.url, pillar: idea.pillar, lint: lintStatus };
      })
    );

    outcomes.forEach((outcome, idx) => {
      if (outcome.status === "fulfilled") {
        if (outcome.value.status === "skipped") skipped.push(outcome.value);
        else drafted.push(outcome.value);
      } else {
        failed.push({
          title: ideas[idx].title,
          url: ideas[idx].url,
          error: (outcome.reason && outcome.reason.message) || String(outcome.reason),
        });
      }
    });

    res.statusCode = failed.length && !drafted.length ? 500 : 200;
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        ok: failed.length === 0 || drafted.length > 0,
        model,
        drafted,
        skipped,
        failed,
      })
    );
  } catch (err) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ ok: false, error: err.message || String(err) }));
  }
}

handler._internal = {
  verifySecret,
  extractSecret,
  lintDraft,
  parseInlineRichText,
  markdownToNotionBlocks,
};

module.exports = handler;
