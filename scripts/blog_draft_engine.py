#!/usr/bin/env python3
"""
PickList + Nifty Blog Engine — Automated Draft Generator

Reads your active Domain Knowledge Base, unused Raw Anecdote Bank snippets,
Agent System Prompt, and queued Content Pipeline ideas from Notion, generates
70%-complete SEO/GEO-ready Markdown drafts via the Google Gemini API, lints
for banned AI fluff and required placeholders (auto-revising once if needed),
saves a local backup under drafts/, appends the draft to each Notion page, and
moves Status from "Idea" to "AI Draft Ready".

Zero third-party dependencies (Python 3 standard library only).
"""

import argparse
import datetime
import json
import os
import pathlib
import plistlib
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

# ---------------------------------------------------------------------------
# Defaults (PickList + Nifty Blog Engine in Notion)
# ---------------------------------------------------------------------------
REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_ENV_PATH = REPO_ROOT / ".env"
DEFAULT_DRAFTS_DIR = REPO_ROOT / "drafts"

DEFAULT_PIPELINE_DB_ID = "43f98c09-db3d-81ff-82da-d1b4b3f69ce3"
DEFAULT_KB_DB_ID = "43f98c09-db3d-813a-909e-f97bb85bcb18"
DEFAULT_ANECDOTE_DB_ID = "43f98c09-db3d-8114-85a9-ec895c8026d6"
DEFAULT_MEDIA_DB_ID = "43f98c09-db3d-812a-bfea-c6b3393d8f4a"
DEFAULT_PROMPT_PAGE_ID = "43f98c09-db3d-81e2-a63f-f8392cf632f3"

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
NOTION_API_BASE = "https://api.notion.com/v1"
NOTION_VERSION = "2022-06-28"
GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"

LAUNCHD_LABEL = "com.picklist.blogengine"
LAUNCHD_PLIST_PATH = pathlib.Path.home() / "Library" / "LaunchAgents" / f"{LAUNCHD_LABEL}.plist"
LAUNCHD_LOG_PATH = pathlib.Path.home() / "Library" / "Logs" / "picklist_blog_engine.log"

NOTION_TEXT_CHUNK_LIMIT = 1800  # Stay safely under Notion's 2,000-char rich_text limit
NOTION_MAX_BLOCKS_PER_REQUEST = 90  # Stay safely under Notion's 100-block limit

ALLOWED_PILLARS = ("PickList Direct", "Nifty Affiliate", "SEO Pain-Point")

BANNED_PHRASES = [
    ("delve", r"\bdelv(?:e|es|ed|ing)\b"),
    ("game-changer", r"\bgame[\s-]?changer\b"),
    ("unlock", r"\bunlock(?:s|ed|ing)?\b"),
    ("elevate", r"\belevat(?:e|es|ed|ing)\b"),
    ("leverage", r"\bleverag(?:e|es|ed|ing)\b"),
    ("revolutionize", r"\brevolutioniz(?:e|es|ed|ing)\b"),
    ("in today's fast-paced world", r"\bin today['’]s fast[\s-]?paced world\b"),
    ("seamless", r"\bseamless(?:ly)?\b"),
    ("In conclusion", r"\bin conclusion\b"),
]

REQUIRED_MARKERS = [
    "[NIFTY_AFFILIATE_LINK]",
    "getpicklist.com",
    "[HOOK / PERSONAL ANECDOTE",
    "[SCREENSHOT / REAL METRIC",
    "[HOT TAKE",
]

FALLBACK_SYSTEM_PROMPT = """You are a senior e-commerce operations writer and domain expert on two tools:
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
   - Include ONE soft, contextually relevant inline mention of Nifty AI using `[NIFTY_AFFILIATE_LINK]` where it genuinely solves the workflow problem.
   - Include ONE practical, low-pressure CTA for PickList at the end pointing to `[https://getpicklist.com](https://getpicklist.com)`.

### Output Structure:
- **Title Options** (3 options: clear, practical, zero clickbait)
- **Meta Description** (under 155 characters)
- **Draft Body** (clean H2/H3 headers, short paragraphs, bulleted steps)
- **Internal Link Suggestions** (2 ideas for linking to other PickList guides or onboarding docs)"""


# ---------------------------------------------------------------------------
# Environment Loading & Helpers
# ---------------------------------------------------------------------------
def load_dotenv(env_path: pathlib.Path = DEFAULT_ENV_PATH) -> None:
    """Loads KEY=VALUE entries from .env without overriding existing env vars."""
    if not env_path.is_file():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
                val = val[1:-1]
            if key and key not in os.environ:
                os.environ[key] = val
    except OSError as exc:
        print(f"[warn] Could not read {env_path}: {exc}", file=sys.stderr)


def slugify(text: str, max_len: int = 60) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return (slug[:max_len].rstrip("-")) or "untitled-draft"


def extract_plain_text(rich_text_list) -> str:
    return "".join(item.get("plain_text", "") for item in (rich_text_list or []))


def chunk_text(text: str, limit: int = NOTION_TEXT_CHUNK_LIMIT) -> list:
    if not text:
        return []
    return [text[i : i + limit] for i in range(0, len(text), limit)]


# ---------------------------------------------------------------------------
# Notion REST Client
# ---------------------------------------------------------------------------
class NotionAPIError(RuntimeError):
    pass


class NotionClient:
    def __init__(self, token: str):
        self.token = token

    def request(self, method: str, path: str, payload=None, max_retries: int = 3):
        url = f"{NOTION_API_BASE}{path}"
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {
            "Authorization": f"Bearer {self.token}",
            "Notion-Version": NOTION_VERSION,
            "Content-Type": "application/json",
        }

        for attempt in range(max_retries + 1):
            req = urllib.request.Request(url, data=data, headers=headers, method=method)
            try:
                with urllib.request.urlopen(req, timeout=30) as resp:
                    body = resp.read().decode("utf-8")
                    return json.loads(body) if body else {}
            except urllib.error.HTTPError as exc:
                raw_err = exc.read().decode("utf-8", errors="replace")
                if exc.code == 429 and attempt < max_retries:
                    retry_after = exc.headers.get("Retry-After")
                    delay = float(retry_after) if retry_after else (1.5 * (attempt + 1))
                    time.sleep(min(delay, 15.0))
                    continue
                if exc.code in (500, 502, 503, 504) and attempt < max_retries:
                    time.sleep(1.5 * (attempt + 1))
                    continue
                try:
                    msg = json.loads(raw_err).get("message", raw_err)
                except json.JSONDecodeError:
                    msg = raw_err
                raise NotionAPIError(f"Notion API {method} {path} failed ({exc.code}): {msg}") from None
            except urllib.error.URLError as exc:
                if attempt < max_retries:
                    time.sleep(1.5 * (attempt + 1))
                    continue
                raise NotionAPIError(f"Network error calling Notion API: {exc.reason}") from None

        raise NotionAPIError(f"Notion API {method} {path} failed after retries.")

    def query_database(self, database_id: str, filter_obj=None, sorts=None) -> list:
        results = []
        cursor = None
        while True:
            payload = {"page_size": 100}
            if filter_obj:
                payload["filter"] = filter_obj
            if sorts:
                payload["sorts"] = sorts
            if cursor:
                payload["start_cursor"] = cursor
            resp = self.request("POST", f"/databases/{database_id}/query", payload)
            results.extend(resp.get("results", []))
            if not resp.get("has_more"):
                break
            cursor = resp.get("next_cursor")
            if not cursor:
                break
        return results

    def get_block_children(self, block_id: str) -> list:
        results = []
        cursor = None
        while True:
            path = f"/blocks/{block_id}/children?page_size=100"
            if cursor:
                path += f"&start_cursor={cursor}"
            resp = self.request("GET", path)
            results.extend(resp.get("results", []))
            if not resp.get("has_more"):
                break
            cursor = resp.get("next_cursor")
            if not cursor:
                break
        return results

    def append_blocks(self, page_id: str, blocks: list) -> None:
        for i in range(0, len(blocks), NOTION_MAX_BLOCKS_PER_REQUEST):
            chunk = blocks[i : i + NOTION_MAX_BLOCKS_PER_REQUEST]
            self.request("PATCH", f"/blocks/{page_id}/children", {"children": chunk})

    def update_page_properties(self, page_id: str, properties: dict) -> dict:
        return self.request("PATCH", f"/pages/{page_id}", {"properties": properties})


# ---------------------------------------------------------------------------
# Context Loaders
# ---------------------------------------------------------------------------
TEXT_BLOCK_TYPES = (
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
)


def blocks_to_plain_text(blocks: list) -> str:
    lines = []
    for blk in blocks:
        btype = blk.get("type", "")
        if btype not in TEXT_BLOCK_TYPES:
            continue
        payload = blk.get(btype, {})
        text = extract_plain_text(payload.get("rich_text", []))
        if not text:
            continue
        if btype == "bulleted_list_item":
            lines.append(f"- {text}")
        elif btype == "numbered_list_item":
            lines.append(f"1. {text}")
        elif btype == "heading_1":
            lines.append(f"# {text}")
        elif btype == "heading_2":
            lines.append(f"## {text}")
        elif btype == "heading_3":
            lines.append(f"### {text}")
        else:
            lines.append(text)
    return "\n".join(lines).strip()


def load_system_prompt(notion: NotionClient, prompt_page_id: str) -> str:
    try:
        blocks = notion.get_block_children(prompt_page_id)
        code_parts = []
        for blk in blocks:
            if blk.get("type") == "code":
                txt = extract_plain_text(blk.get("code", {}).get("rich_text", []))
                if txt.strip():
                    code_parts.append(txt)
        if code_parts:
            return "\n\n".join(code_parts).strip()
        print(
            "[warn] No code block found on Agent System Prompt page; using built-in fallback prompt.",
            file=sys.stderr,
        )
    except NotionAPIError as exc:
        print(
            f"[warn] Could not fetch Agent System Prompt page ({exc}); using built-in fallback prompt.",
            file=sys.stderr,
        )
    return FALLBACK_SYSTEM_PROMPT


def load_knowledge_base(notion: NotionClient, kb_db_id: str) -> list:
    rows = notion.query_database(
        kb_db_id,
        filter_obj={"property": "Active", "checkbox": {"equals": True}},
    )
    docs = []
    for row in rows:
        props = row.get("properties", {})
        doc_name = extract_plain_text(props.get("Doc Name", {}).get("title", [])).strip() or "untitled"
        page_blocks = notion.get_block_children(row["id"])
        body_text = blocks_to_plain_text(page_blocks)
        docs.append({"name": doc_name, "content": body_text})
    return docs


def load_unused_anecdotes(notion: NotionClient, anecdote_db_id: str) -> list:
    rows = notion.query_database(
        anecdote_db_id,
        filter_obj={"property": "Used?", "checkbox": {"equals": False}},
    )
    anecdotes = []
    for row in rows:
        props = row.get("properties", {})
        snippet = extract_plain_text(props.get("Snippet", {}).get("title", [])).strip()
        metric = extract_plain_text(props.get("Metric / Proof", {}).get("rich_text", [])).strip()
        if snippet:
            anecdotes.append({"id": row["id"], "snippet": snippet, "metric": metric})
    return anecdotes


def load_media_library(notion: NotionClient, media_db_id: str) -> list:
    try:
        rows = notion.query_database(
            media_db_id,
            filter_obj={"property": "Active", "checkbox": {"equals": True}},
        )
        assets = []
        for row in rows:
            props = row.get("properties", {})
            name = extract_plain_text(props.get("Name", {}).get("title", [])).strip()
            description = extract_plain_text(
                props.get("Description / Alt Text", {}).get("rich_text", [])
            ).strip()
            tags = [
                t.get("name", "")
                for t in (props.get("Tags", {}).get("multi_select") or [])
                if t and t.get("name")
            ]
            public_url = (props.get("Public URL") or {}).get("url") or ""
            if not public_url:
                for fobj in (props.get("Image") or {}).get("files") or []:
                    if fobj.get("type") == "external":
                        ext_url = (fobj.get("external") or {}).get("url") or ""
                        if ext_url:
                            public_url = ext_url
                            break
            if name:
                assets.append({
                    "name": name,
                    "description": description,
                    "tags": tags,
                    "public_url": public_url.strip(),
                })
        return assets
    except NotionAPIError as exc:
        print(f"[warn] Could not load Media & Screenshot Library ({exc}).", file=sys.stderr)
        return []


def load_pending_ideas(
    notion: NotionClient,
    pipeline_db_id: str,
    count: int = 3,
    pillar: str = None,
    title_filter: str = None,
) -> list:
    filters = [{"property": "Status", "select": {"equals": "Idea"}}]
    if pillar:
        filters.append({"property": "Pillar", "select": {"equals": pillar}})
    filter_obj = filters[0] if len(filters) == 1 else {"and": filters}

    rows = notion.query_database(
        pipeline_db_id,
        filter_obj=filter_obj,
        sorts=[{"property": "Draft Date", "direction": "ascending"}],
    )

    ideas = []
    needle = (title_filter or "").strip().lower()
    for row in rows:
        props = row.get("properties", {})
        title = extract_plain_text(props.get("Title", {}).get("title", [])).strip()
        if needle and needle not in title.lower():
            continue
        pillar_val = (props.get("Pillar", {}).get("select") or {}).get("name", "")
        keyword = extract_plain_text(props.get("Target Keyword", {}).get("rich_text", [])).strip()
        draft_date = (props.get("Draft Date", {}).get("date") or {}).get("start", "")
        ideas.append(
            {
                "id": row["id"],
                "title": title,
                "pillar": pillar_val,
                "keyword": keyword,
                "draft_date": draft_date,
                "url": row.get("url", ""),
            }
        )

    if count and count > 0:
        return ideas[:count]
    return ideas


# ---------------------------------------------------------------------------
# Gemini Client & Prompt Builder
# ---------------------------------------------------------------------------
class GeminiAPIError(RuntimeError):
    pass


def build_user_prompt(idea: dict, kb_docs: list, anecdotes: list, media_assets: list = None) -> str:
    kb_section = []
    for doc in kb_docs:
        kb_section.append(f"#### {doc['name']}\n{doc['content'] or '(empty)'}")
    kb_text = "\n\n".join(kb_section) if kb_section else "(No active Knowledge Base documents found.)"

    if anecdotes:
        anec_lines = []
        for idx, a in enumerate(anecdotes, start=1):
            proof = f" — Metric/Proof: {a['metric']}" if a.get("metric") else ""
            anec_lines.append(f"{idx}. {a['snippet']}{proof}")
        anec_text = "\n".join(anec_lines)
    else:
        anec_text = "(No unused anecdotes queued.)"

    if media_assets:
        media_lines = []
        for m in media_assets:
            tag_str = f" (Tags: {', '.join(m['tags'])})" if m.get("tags") else ""
            media_lines.append(f"- [IMAGE: {m['name']}] — {m.get('description') or 'Product visual'}{tag_str}")
        media_text = "\n".join(media_lines)
    else:
        media_text = "(No active media assets found.)"

    return f"""Write a complete 70%-ready blog post draft in Markdown for this assignment.

### Assignment
- **Working Title:** {idea['title']}
- **Content Pillar:** {idea['pillar'] or 'General'}
- **Target SEO Keyword:** {idea['keyword'] or '(derive naturally from the title)'}
- **Target Draft Date:** {idea['draft_date'] or datetime.date.today().isoformat()}

### Active Domain Knowledge Base (Ground Truth Only)
{kb_text}

### Optional Real Anecdotes / Proof Available
(Only reference these if genuinely relevant to this post's topic; do NOT invent new personal stories or numbers.)
{anec_text}

### Available Media & Screenshot Library
(Insert 1–2 relevant `[IMAGE: <exact Name>]` tags on their own line where a real product screenshot or visual strengthens the section. Only pick names from the list below; do not invent image names or force logos where they don't add value.)
{media_text}

### SEO & AI-Search (GEO/AEO) Structure Requirements
- Use the target keyword naturally in the first 100 words, one H2, and the Meta Description.
- Open each major H2 section with a direct, standalone, quotable 1-2 sentence answer so search engines and AI chat assistants can cite it cleanly.
- Prefer concrete steps, concise checklists, and honest trade-offs over filler transitions.
- Output ONLY the structured Markdown draft (Title Options, Meta Description, Draft Body, Internal Link Suggestions). No preamble or commentary."""


def call_gemini(
    api_key: str,
    model: str,
    system_prompt: str,
    user_prompt: str,
    temperature: float = 0.65,
    max_output_tokens: int = 4096,
) -> str:
    url = f"{GEMINI_API_BASE}/{model}:generateContent"
    payload = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
        "generationConfig": {
            "temperature": temperature,
            "maxOutputTokens": max_output_tokens,
        },
    }
    data = json.dumps(payload).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "x-goog-api-key": api_key,
    }

    for attempt in range(3):
        req = urllib.request.Request(url, data=data, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                result = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raw_err = exc.read().decode("utf-8", errors="replace")
            if exc.code in (429, 500, 502, 503, 504) and attempt < 2:
                time.sleep(2.5 * (attempt + 1))
                continue
            try:
                msg = json.loads(raw_err).get("error", {}).get("message", raw_err)
            except json.JSONDecodeError:
                msg = raw_err
            raise GeminiAPIError(f"Gemini API error ({exc.code}): {msg}") from None
        except urllib.error.URLError as exc:
            if attempt < 2:
                time.sleep(2.5 * (attempt + 1))
                continue
            raise GeminiAPIError(f"Network error calling Gemini API: {exc.reason}") from None

        candidates = result.get("candidates") or []
        if not candidates:
            feedback = result.get("promptFeedback") or {}
            raise GeminiAPIError(f"Gemini returned no candidates (feedback: {feedback}).")
        parts = candidates[0].get("content", {}).get("parts") or []
        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
        if not text:
            raise GeminiAPIError("Gemini returned an empty response.")
        return text

    raise GeminiAPIError("Gemini API call failed after retries.")


# ---------------------------------------------------------------------------
# Linter & Auto-Revision
# ---------------------------------------------------------------------------
def lint_draft(markdown_text: str) -> dict:
    banned_found = []
    for label, pattern in BANNED_PHRASES:
        matches = re.findall(pattern, markdown_text, flags=re.IGNORECASE)
        if matches:
            banned_found.append(label)

    missing_markers = [
        marker for marker in REQUIRED_MARKERS if marker.lower() not in markdown_text.lower()
    ]

    return {
        "banned_found": banned_found,
        "missing_markers": missing_markers,
        "ok": not banned_found and not missing_markers,
    }


def revise_draft_if_needed(
    api_key: str,
    model: str,
    system_prompt: str,
    draft: str,
) -> tuple:
    report = lint_draft(draft)
    if report["ok"]:
        return draft, report, False

    issues = []
    if report["banned_found"]:
        issues.append(
            "Remove/replace every occurrence of these banned words/phrases with plain, direct language: "
            + ", ".join(f'"{w}"' for w in report["banned_found"])
        )
    if report["missing_markers"]:
        issues.append(
            "Ensure each of these exact strings appears naturally in the draft: "
            + ", ".join(f"`{m}`" for m in report["missing_markers"])
        )

    revision_prompt = (
        "Edit the draft below to fix ONLY these checklist violations. "
        "Keep the structure, voice, and length intact. Do not add fluff or preamble.\n\n"
        "### Violations to Fix\n- "
        + "\n- ".join(issues)
        + "\n\n### Current Draft\n"
        + draft
    )

    revised = call_gemini(api_key, model, system_prompt, revision_prompt, temperature=0.4)
    new_report = lint_draft(revised)
    return revised, new_report, True


# ---------------------------------------------------------------------------
# Markdown -> Notion Block Converter
# ---------------------------------------------------------------------------
INLINE_TOKEN_RE = re.compile(
    r"(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|(?<!\*)\*(?!\s)(?:[^*]+?)(?<!\s)\*(?!\*))"
)


def _make_text_segments(text: str, annotations=None, link_url: str = None) -> list:
    segments = []
    for piece in chunk_text(text):
        obj = {"type": "text", "text": {"content": piece}}
        if link_url:
            obj["text"]["link"] = {"url": link_url}
        if annotations:
            obj["annotations"] = dict(annotations)
        segments.append(obj)
    return segments


def parse_inline_rich_text(text: str) -> list:
    """
    Converts inline Markdown (`code`, **bold**, *italic*, [label](https://...))
    into Notion rich_text objects. Preserves bare tokens like [NIFTY_AFFILIATE_LINK]
    as literal plain text and safely chunks any segment over 1,800 chars.
    """
    if not text:
        return []

    rich_text = []
    pos = 0
    for match in INLINE_TOKEN_RE.finditer(text):
        start, end = match.span()
        if start > pos:
            rich_text.extend(_make_text_segments(text[pos:start]))

        token = match.group(0)
        if token.startswith("`") and token.endswith("`") and len(token) >= 2:
            rich_text.extend(_make_text_segments(token[1:-1], annotations={"code": True}))
        elif token.startswith("**") and token.endswith("**") and len(token) >= 4:
            rich_text.extend(_make_text_segments(token[2:-2], annotations={"bold": True}))
        elif token.startswith("*") and token.endswith("*") and len(token) >= 2:
            rich_text.extend(_make_text_segments(token[1:-1], annotations={"italic": True}))
        elif token.startswith("[") and "](" in token and token.endswith(")"):
            inner_match = re.match(r"^\[([^\]]+)\]\(([^)]+)\)$", token)
            if inner_match:
                label, raw_url = inner_match.group(1), inner_match.group(2).strip()
                if raw_url.startswith("http://") or raw_url.startswith("https://"):
                    rich_text.extend(_make_text_segments(label, link_url=raw_url))
                else:
                    rich_text.extend(_make_text_segments(token))
            else:
                rich_text.extend(_make_text_segments(token))
        else:
            rich_text.extend(_make_text_segments(token))

        pos = end

    if pos < len(text):
        rich_text.extend(_make_text_segments(text[pos:]))

    return rich_text


def _normalize_code_language(lang: str) -> str:
    clean = (lang or "").strip().lower()
    mapping = {
        "": "plain text",
        "text": "plain text",
        "txt": "plain text",
        "md": "markdown",
        "py": "python",
        "js": "javascript",
        "ts": "typescript",
        "sh": "shell",
        "zsh": "shell",
        "yml": "yaml",
    }
    supported = {
        "plain text", "markdown", "python", "javascript", "typescript",
        "json", "html", "css", "bash", "shell", "yaml", "sql",
    }
    mapped = mapping.get(clean, clean)
    return mapped if mapped in supported else "plain text"


def markdown_to_notion_blocks(markdown_text: str, media_lookup: dict = None) -> list:
    blocks = []
    lines = (markdown_text or "").splitlines()
    i = 0
    total = len(lines)

    while i < total:
        raw = lines[i]
        stripped = raw.strip()

        if not stripped:
            i += 1
            continue

        # Media library image tag -> real inline Notion image block when public_url exists
        img_tag = re.match(r"^\[IMAGE:\s*([^\]]+)\]$", stripped, flags=re.IGNORECASE)
        if img_tag and media_lookup:
            req_name = img_tag.group(1).strip().lower()
            entry = media_lookup.get(req_name)
            pub_url = (entry or {}).get("public_url", "").strip()
            if pub_url.startswith("http://") or pub_url.startswith("https://"):
                image_block = {
                    "object": "block",
                    "type": "image",
                    "image": {
                        "type": "external",
                        "external": {"url": pub_url},
                    },
                }
                if entry.get("description"):
                    image_block["image"]["caption"] = _make_text_segments(entry["description"])
                blocks.append(image_block)
                i += 1
                continue

        # Fenced code block
        if stripped.startswith("```"):
            lang = stripped[3:].strip()
            code_lines = []
            i += 1
            while i < total and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            if i < total:
                i += 1  # consume closing fence
            code_body = "\n".join(code_lines)
            rich = _make_text_segments(code_body) if code_body else []
            blocks.append(
                {
                    "object": "block",
                    "type": "code",
                    "code": {
                        "language": _normalize_code_language(lang),
                        "rich_text": rich,
                    },
                }
            )
            continue

        # Divider
        if re.match(r"^(-{3,}|\*{3,}|_{3,})$", stripped):
            blocks.append({"object": "block", "type": "divider", "divider": {}})
            i += 1
            continue

        # Headings
        h_match = re.match(r"^(#{1,3})\s+(.+)$", stripped)
        if h_match:
            level = len(h_match.group(1))
            btype = f"heading_{level}"
            blocks.append(
                {
                    "object": "block",
                    "type": btype,
                    btype: {"rich_text": parse_inline_rich_text(h_match.group(2).strip())},
                }
            )
            i += 1
            continue

        # Blockquote
        if stripped.startswith(">"):
            quote_lines = []
            while i < total and lines[i].strip().startswith(">"):
                quote_lines.append(re.sub(r"^>\s?", "", lines[i].strip()))
                i += 1
            quote_text = " ".join(q for q in quote_lines if q).strip()
            if quote_text:
                blocks.append(
                    {
                        "object": "block",
                        "type": "quote",
                        "quote": {"rich_text": parse_inline_rich_text(quote_text)},
                    }
                )
            continue

        # Bulleted list item
        b_match = re.match(r"^[-*+]\s+(.+)$", stripped)
        if b_match:
            blocks.append(
                {
                    "object": "block",
                    "type": "bulleted_list_item",
                    "bulleted_list_item": {
                        "rich_text": parse_inline_rich_text(b_match.group(1).strip())
                    },
                }
            )
            i += 1
            continue

        # Numbered list item
        n_match = re.match(r"^\d+[.)]\s+(.+)$", stripped)
        if n_match:
            blocks.append(
                {
                    "object": "block",
                    "type": "numbered_list_item",
                    "numbered_list_item": {
                        "rich_text": parse_inline_rich_text(n_match.group(1).strip())
                    },
                }
            )
            i += 1
            continue

        # Paragraph (collect consecutive plain lines)
        para_lines = [stripped]
        i += 1
        while i < total:
            nxt = lines[i].strip()
            if (
                not nxt
                or nxt.startswith("```")
                or nxt.startswith("#")
                or nxt.startswith(">")
                or re.match(r"^(-{3,}|\*{3,}|_{3,})$", nxt)
                or re.match(r"^[-*+]\s+", nxt)
                or re.match(r"^\d+[.)]\s+", nxt)
            ):
                break
            para_lines.append(nxt)
            i += 1

        para_text = " ".join(para_lines).strip()
        if para_text:
            blocks.append(
                {
                    "object": "block",
                    "type": "paragraph",
                    "paragraph": {"rich_text": parse_inline_rich_text(para_text)},
                }
            )

    return blocks


# ---------------------------------------------------------------------------
# macOS launchd Schedule Management (Optional Monday 7:00 AM Automation)
# ---------------------------------------------------------------------------
def install_schedule(count: int = 3) -> int:
    if sys.platform != "darwin":
        print("Error: --install-schedule only supports macOS launchd.", file=sys.stderr)
        return 1

    script_path = str(pathlib.Path(__file__).resolve())
    python_bin = sys.executable

    plist_data = {
        "Label": LAUNCHD_LABEL,
        "ProgramArguments": [python_bin, script_path, "--count", str(count)],
        "WorkingDirectory": str(REPO_ROOT),
        "StartCalendarInterval": {"Weekday": 1, "Hour": 7, "Minute": 0},
        "StandardOutPath": str(LAUNCHD_LOG_PATH),
        "StandardErrorPath": str(LAUNCHD_LOG_PATH),
        "RunAtLoad": False,
    }

    LAUNCHD_PLIST_PATH.parent.mkdir(parents=True, exist_ok=True)
    LAUNCHD_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(LAUNCHD_PLIST_PATH, "wb") as fh:
        plistlib.dump(plist_data, fh)

    subprocess.run(["launchctl", "unload", str(LAUNCHD_PLIST_PATH)], check=False, capture_output=True)
    res = subprocess.run(["launchctl", "load", str(LAUNCHD_PLIST_PATH)], check=False, capture_output=True, text=True)
    if res.returncode != 0:
        print(f"Error loading LaunchAgent: {res.stderr.strip()}", file=sys.stderr)
        return res.returncode

    print(f"Installed weekly Monday 7:00 AM LaunchAgent: {LAUNCHD_PLIST_PATH}")
    print(f"Will generate {count} draft(s) per run. Logs: {LAUNCHD_LOG_PATH}")
    return 0


def uninstall_schedule() -> int:
    if not LAUNCHD_PLIST_PATH.exists():
        print(f"No LaunchAgent found at {LAUNCHD_PLIST_PATH}")
        return 0
    subprocess.run(["launchctl", "unload", str(LAUNCHD_PLIST_PATH)], check=False, capture_output=True)
    LAUNCHD_PLIST_PATH.unlink(missing_ok=True)
    print(f"Removed LaunchAgent: {LAUNCHD_PLIST_PATH}")
    return 0


# ---------------------------------------------------------------------------
# Main CLI Workflow
# ---------------------------------------------------------------------------
def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Generate SEO/GEO blog drafts from Notion using Google Gemini and push them to 'AI Draft Ready'."
    )
    parser.add_argument(
        "--count",
        type=int,
        default=3,
        help="Number of 'Idea' posts to draft per run (default: 3; use 0 for all remaining ideas).",
    )
    parser.add_argument(
        "--pillar",
        choices=ALLOWED_PILLARS,
        default=None,
        help="Only draft ideas in a specific Content Pillar.",
    )
    parser.add_argument(
        "--title",
        dest="title_filter",
        default=None,
        help="Only draft ideas whose title contains this text (case-insensitive).",
    )
    parser.add_argument(
        "--model",
        default=None,
        help=f"Gemini model ID (default: env GEMINI_MODEL or {DEFAULT_GEMINI_MODEL}).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Read context and show matched Notion ideas without calling Gemini or writing anything.",
    )
    parser.add_argument(
        "--no-notion-write",
        action="store_true",
        help="Generate drafts and save locally to drafts/ without modifying Notion pages.",
    )
    parser.add_argument(
        "--no-local-save",
        action="store_true",
        help="Skip saving local Markdown backups in drafts/.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Append draft even if the target Notion page already has blocks.",
    )
    parser.add_argument(
        "--install-schedule",
        action="store_true",
        help="Install a macOS LaunchAgent to run automatically every Monday at 7:00 AM.",
    )
    parser.add_argument(
        "--uninstall-schedule",
        action="store_true",
        help="Remove the Monday macOS LaunchAgent.",
    )
    return parser


def main(argv=None) -> int:
    load_dotenv()
    args = build_arg_parser().parse_args(argv)

    if args.install_schedule:
        return install_schedule(count=args.count if args.count > 0 else 3)
    if args.uninstall_schedule:
        return uninstall_schedule()

    notion_token = os.environ.get("NOTION_TOKEN", "").strip()
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    model = (args.model or os.environ.get("GEMINI_MODEL") or DEFAULT_GEMINI_MODEL).strip()

    pipeline_db_id = os.environ.get("NOTION_PIPELINE_DB_ID", DEFAULT_PIPELINE_DB_ID).strip()
    kb_db_id = os.environ.get("NOTION_KB_DB_ID", DEFAULT_KB_DB_ID).strip()
    anecdote_db_id = os.environ.get("NOTION_ANECDOTE_DB_ID", DEFAULT_ANECDOTE_DB_ID).strip()
    media_db_id = os.environ.get("NOTION_MEDIA_DB_ID", DEFAULT_MEDIA_DB_ID).strip()
    prompt_page_id = os.environ.get("NOTION_PROMPT_PAGE_ID", DEFAULT_PROMPT_PAGE_ID).strip()

    missing = []
    if not notion_token:
        missing.append("NOTION_TOKEN")
    if not args.dry_run and not gemini_key:
        missing.append("GEMINI_API_KEY")
    if missing:
        print(
            f"Error: Missing required environment variable(s): {', '.join(missing)}\n"
            f"Copy .env.example to .env and fill them in, then re-run:\n"
            f"  cp .env.example .env",
            file=sys.stderr,
        )
        return 1

    notion = NotionClient(notion_token)

    try:
        print("Loading context from Notion...")
        system_prompt = load_system_prompt(notion, prompt_page_id)
        kb_docs = load_knowledge_base(notion, kb_db_id)
        anecdotes = load_unused_anecdotes(notion, anecdote_db_id)
        media_assets = load_media_library(notion, media_db_id)
        ideas = load_pending_ideas(
            notion,
            pipeline_db_id,
            count=args.count,
            pillar=args.pillar,
            title_filter=args.title_filter,
        )
    except NotionAPIError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1

    print(
        f"Context ready: system_prompt={len(system_prompt)} chars | "
        f"active_kb_docs={len(kb_docs)} | unused_anecdotes={len(anecdotes)} | "
        f"active_media={len(media_assets)} | matched_ideas={len(ideas)}"
    )

    if not ideas:
        print("No matching 'Idea' rows found in Content Pipeline. Nothing to draft.")
        return 0

    for idx, idea in enumerate(ideas, start=1):
        print(
            f"  [{idx}/{len(ideas)}] {idea['draft_date'] or 'no-date'} | "
            f"{idea['pillar'] or 'General'} | {idea['title']}"
        )

    if args.dry_run:
        print("\nDry run complete (no Gemini calls made, no files or Notion pages modified).")
        return 0

    today_str = datetime.date.today().isoformat()
    succeeded = 0
    skipped = 0
    failed = 0

    if not args.no_local_save:
        DEFAULT_DRAFTS_DIR.mkdir(parents=True, exist_ok=True)

    for idx, idea in enumerate(ideas, start=1):
        print(f"\n--- [{idx}/{len(ideas)}] Drafting: {idea['title']} ---")

        if not args.no_notion_write and not args.force:
            try:
                existing_blocks = notion.get_block_children(idea["id"])
                if existing_blocks:
                    print(
                        f"[skip] Notion page already contains {len(existing_blocks)} block(s). "
                        f"Use --force to append anyway."
                    )
                    skipped += 1
                    continue
            except NotionAPIError as exc:
                print(f"[error] Could not inspect Notion page: {exc}", file=sys.stderr)
                failed += 1
                continue

        user_prompt = build_user_prompt(idea, kb_docs, anecdotes, media_assets)
        try:
            draft = call_gemini(gemini_key, model, system_prompt, user_prompt)
            draft, report, was_revised = revise_draft_if_needed(
                gemini_key, model, system_prompt, draft
            )
        except GeminiAPIError as exc:
            print(f"[error] {exc}", file=sys.stderr)
            failed += 1
            continue

        if report["ok"]:
            status_note = "PASS (after 1 auto-revision)" if was_revised else "PASS"
        else:
            details = []
            if report["banned_found"]:
                details.append("banned=" + ",".join(report["banned_found"]))
            if report["missing_markers"]:
                details.append("missing=" + ",".join(report["missing_markers"]))
            status_note = f"WARNINGS ({'; '.join(details)})"
        print(f"[lint] {status_note}")

        if not args.no_local_save:
            out_path = DEFAULT_DRAFTS_DIR / f"{today_str}-{slugify(idea['title'])}.md"
            frontmatter = (
                f"<!--\n"
                f"Title: {idea['title']}\n"
                f"Pillar: {idea['pillar']}\n"
                f"Target Keyword: {idea['keyword']}\n"
                f"Draft Date: {idea['draft_date'] or today_str}\n"
                f"Notion Page: {idea['url']}\n"
                f"Model: {model}\n"
                f"Lint: {status_note}\n"
                f"-->\n\n"
            )
            out_path.write_text(frontmatter + draft + "\n", encoding="utf-8")
            print(f"[local] Saved {out_path.relative_to(REPO_ROOT)}")

        if not args.no_notion_write:
            try:
                callout_block = {
                    "object": "block",
                    "type": "callout",
                    "callout": {
                        "icon": {"type": "emoji", "emoji": "🤖"},
                        "color": "yellow_background",
                        "rich_text": [
                            {
                                "type": "text",
                                "text": {
                                    "content": (
                                        f"AI draft generated {today_str} ({model}) — Lint: {status_note}. "
                                        "Replace bracketed placeholders with real anecdotes/metrics before publishing."
                                    )
                                },
                            }
                        ],
                    },
                }
                media_lookup = {
                    m["name"].lower(): m for m in (media_assets or []) if m.get("name")
                }
                blocks = [callout_block] + markdown_to_notion_blocks(draft, media_lookup=media_lookup)
                notion.append_blocks(idea["id"], blocks)

                prop_update = {"Status": {"select": {"name": "AI Draft Ready"}}}
                if not idea["draft_date"]:
                    prop_update["Draft Date"] = {"date": {"start": today_str}}
                notion.update_page_properties(idea["id"], prop_update)
                print("[notion] Appended draft and set Status -> AI Draft Ready")
            except NotionAPIError as exc:
                print(f"[error] Failed writing to Notion: {exc}", file=sys.stderr)
                failed += 1
                continue

        succeeded += 1

    print(f"\nDone: {succeeded} drafted, {skipped} skipped, {failed} failed.")
    return 1 if failed > 0 and succeeded == 0 else 0


if __name__ == "__main__":
    sys.exit(main())
