#!/usr/bin/env python3
"""
PickList Notion -> Static Blog Publisher

Reads finished blog posts from the Notion Content Pipeline database
(Status == "Published", or targeted with --title / --page-id), blocks
publishing if unfilled placeholder brackets remain, replaces
[NIFTY_AFFILIATE_LINK] with your configured affiliate URL, renders an
SEO/GEO-ready static HTML page at blog/<slug>.html with Article,
BreadcrumbList, and FAQPage JSON-LD, updates blog/posts.json, regenerates
blog/index.html + sitemap.xml + llms.txt, and writes the live Publish URL
back to Notion.

Zero third-party dependencies (Python 3 standard library only).
"""

import argparse
import datetime
import html
import json
import os
import pathlib
import re
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
BLOG_DIR = REPO_ROOT / "blog"
BLOG_IMAGES_DIR = BLOG_DIR / "images"
POSTS_JSON = BLOG_DIR / "posts.json"
BLOG_INDEX_HTML = BLOG_DIR / "index.html"
SITEMAP_XML = REPO_ROOT / "sitemap.xml"
LLMS_TXT = REPO_ROOT / "llms.txt"
DEFAULT_ENV_PATH = REPO_ROOT / ".env"

SITE_ORIGIN = "https://www.getpicklist.com"
CHROME_STORE_URL = "https://chromewebstore.google.com/detail/picklist-daily-order-pull/jlhnaekhelojnpfiigjjmjhdchjkfndi"
DEFAULT_NIFTY_AFFILIATE_URL = "https://nifty.ai/?referral=SOURCEDANDSOLD"
DEFAULT_PIPELINE_DB_ID = "43f98c09-db3d-81ff-82da-d1b4b3f69ce3"
DEFAULT_MEDIA_DB_ID = "43f98c09-db3d-812a-bfea-c6b3393d8f4a"
NOTION_API_BASE = "https://api.notion.com/v1"
NOTION_VERSION = "2022-06-28"

PLACEHOLDER_PATTERNS = [
    r"\[HOOK\s*/\s*PERSONAL ANECDOTE",
    r"\[SCREENSHOT\s*/\s*REAL METRIC",
    r"\[HOT TAKE",
]

PLACEHOLDER_LABELS = {
    r"\[HOOK\s*/\s*PERSONAL ANECDOTE": "[HOOK / PERSONAL ANECDOTE]",
    r"\[SCREENSHOT\s*/\s*REAL METRIC": "[SCREENSHOT / REAL METRIC]",
    r"\[HOT TAKE": "[HOT TAKE]",
}

PILLAR_PUBLIC_LABELS = {
    "PickList Direct": "PickList Guides",
    "Nifty Affiliate": "Reseller Tools",
    "SEO Pain-Point": "Reselling Tips",
}

PILLAR_LABEL_CLASSES = {
    "PickList Direct": "category-label",
    "Nifty Affiliate": "category-label cat-tools",
    "SEO Pain-Point": "category-label cat-tips",
}

PILLAR_COVER_THEMES = {
    "PickList Direct": "cover-theme-picklist",
    "Nifty Affiliate": "cover-theme-tools",
    "SEO Pain-Point": "cover-theme-tips",
}

APPROVED_UI_MOCKUPS = {
    "/src/images/iphone-mockup-reminders.png": ("phone", 300, 614),
    "/src/images/iphone-mockup-tasks.png": ("phone", 300, 614),
    "/src/images/ipad-mockup-reminders.png": ("tablet", 450, 587),
    "/src/images/apple-reminders-macos-app.png": ("window", 891, 819),
    "/src/images/google-tasks-desktop.png": ("window", 1024, 765),
    "/src/images/nifty-dashboard-bg.png": ("window", 1024, 449),
}

EXCLUDED_COVER_PATTERNS = (
    "screenshot-1-1280x800",
    "screenshot-2-1280x800",
    "screenshot-3-1280x800",
    "screenshot-devices-1280x800",
)

COVER_PRESERVED_TOKENS = {
    "sku": "SKU",
    "skus": "SKUs",
    "ai": "AI",
    "wms": "WMS",
    "ebay": "eBay",
    "picklist": "PickList",
    "nifty": "Nifty",
    "iphone": "iPhone",
    "ipad": "iPad",
    "mac": "Mac",
    "macos": "macOS",
    "poshmark": "Poshmark",
    "depop": "Depop",
    "mercari": "Mercari",
    "etsy": "Etsy",
}

DEFAULT_CARD_IMAGE = "/icons/screenshot-1-1280x800.png"


def load_dotenv(env_path: pathlib.Path = DEFAULT_ENV_PATH) -> None:
    if not env_path.is_file():
        return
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


def slugify(text: str, max_len: int = 72) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return (slug[:max_len].rstrip("-")) or "post"


def format_display_date(iso_date: str) -> str:
    try:
        d = datetime.date.fromisoformat(iso_date[:10])
        return d.strftime("%b %d, %Y").replace(" 0", " ")
    except ValueError:
        return iso_date


def format_long_date(iso_date: str) -> str:
    try:
        d = datetime.date.fromisoformat(iso_date[:10])
        return d.strftime("%B %d, %Y").replace(" 0", " ")
    except ValueError:
        return iso_date


def estimate_read_time(text: str) -> str:
    words = len(re.findall(r"\b\w+\b", text or ""))
    mins = max(2, round(words / 220))
    return f"{mins} min read"


# ---------------------------------------------------------------------------
# Notion Client
# ---------------------------------------------------------------------------
class NotionPublisherError(RuntimeError):
    pass


def notion_request(token: str, method: str, path: str, payload=None):
    url = f"{NOTION_API_BASE}{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Notion-Version": NOTION_VERSION,
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            body = resp.read().decode("utf-8")
            return json.loads(body) if body else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            msg = json.loads(raw).get("message", raw)
        except json.JSONDecodeError:
            msg = raw
        raise NotionPublisherError(f"Notion API {method} {path} failed ({exc.code}): {msg}") from None


def get_block_children(token: str, block_id: str) -> list:
    results = []
    cursor = None
    while True:
        path = f"/blocks/{block_id}/children?page_size=100"
        if cursor:
            path += f"&start_cursor={cursor}"
        data = notion_request(token, "GET", path)
        results.extend(data.get("results", []))
        if not data.get("has_more") or not data.get("next_cursor"):
            break
        cursor = data["next_cursor"]
    return results


def query_database(token: str, database_id: str, filter_obj=None) -> list:
    results = []
    cursor = None
    while True:
        payload = {"page_size": 100}
        if filter_obj:
            payload["filter"] = filter_obj
        if cursor:
            payload["start_cursor"] = cursor
        data = notion_request(token, "POST", f"/databases/{database_id}/query", payload)
        results.extend(data.get("results", []))
        if not data.get("has_more") or not data.get("next_cursor"):
            break
        cursor = data["next_cursor"]
    return results


def rich_text_to_plain(rich_text_list) -> str:
    return "".join(item.get("plain_text", "") for item in (rich_text_list or []))


def upgrade_nifty_href(href: str, affiliate_url: str) -> str:
    """Appends the Nifty referral parameter to bare nifty.ai / www.nifty.ai links (leaves app.nifty.ai untouched)."""
    if not href:
        return href
    match = re.match(r"^https?://(?:www\.)?nifty\.ai(?:/([^?#]*))?(\?[^#]*)?(#.*)?$", href, flags=re.IGNORECASE)
    if not match:
        return href
    path_part = match.group(1) or ""
    query_part = match.group(2) or ""
    frag_part = match.group(3) or ""
    if "referral=" in query_part.lower():
        return href
    # Root homepage link -> use exact configured affiliate URL
    if not path_part and not query_part and not frag_part:
        return affiliate_url
    # Subpath or query link -> preserve destination while adding referral param
    ref_match = re.search(r"([?&])(referral=[^&#]+)", affiliate_url, flags=re.IGNORECASE)
    ref_param = ref_match.group(2) if ref_match else "referral=SOURCEDANDSOLD"
    sep = "&" if query_part else "?"
    return f"https://nifty.ai/{path_part}{query_part}{sep}{ref_param}{frag_part}"


def rich_text_to_html(rich_text_list, affiliate_url: str = DEFAULT_NIFTY_AFFILIATE_URL) -> str:
    parts = []
    for item in rich_text_list or []:
        text = html.escape(item.get("plain_text", ""))
        ann = item.get("annotations") or {}
        if ann.get("code"):
            text = f"<code>{text}</code>"
        if ann.get("bold"):
            text = f"<strong>{text}</strong>"
        if ann.get("italic"):
            text = f"<em>{text}</em>"
        if ann.get("strikethrough"):
            text = f"<s>{text}</s>"
        href = item.get("href") or (item.get("text") or {}).get("link", {})
        if isinstance(href, dict):
            href = href.get("url")
        if href and re.match(r"^https?://", href):
            href = upgrade_nifty_href(href, affiliate_url)
            is_nifty_aff = "nifty.ai" in href.lower() and "referral=" in href.lower()
            rel = ' rel="sponsored noopener"' if is_nifty_aff else ' rel="noopener"'
            text = f'<a href="{html.escape(href, quote=True)}" target="_blank"{rel}>{text}</a>'
        parts.append(text)
    return "".join(parts)


# ---------------------------------------------------------------------------
# Draft Safety & Transformation
# ---------------------------------------------------------------------------
def find_unfilled_placeholders(text: str) -> list:
    found = []
    for pat in PLACEHOLDER_PATTERNS:
        if re.search(pat, text or "", flags=re.IGNORECASE):
            found.append(pat)
    return found


def replace_affiliate_placeholders(text: str, affiliate_url: str) -> str:
    # Replace markdown-wrapped, code-wrapped, and bare placeholder forms cleanly
    safe_url = html.escape(affiliate_url, quote=True)
    out = text or ""

    def _md_repl(m):
        label = m.group(1)
        return f'<a href="{safe_url}" target="_blank" rel="sponsored noopener">{label}</a>'

    # Handle [label]([NIFTY_AFFILIATE_LINK]) (code-wrapped or bare)
    out = re.sub(
        r"<code>\[([^\]]+)\]\(\[NIFTY_AFFILIATE_LINK\]\)</code>",
        _md_repl,
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\[([^\]]+)\]\(\[NIFTY_AFFILIATE_LINK\]\)",
        _md_repl,
        out,
        flags=re.IGNORECASE,
    )

    nifty_link = f'<a href="{safe_url}" target="_blank" rel="sponsored noopener">Nifty AI</a>'
    out = out.replace("<code>[NIFTY_AFFILIATE_LINK]</code>", nifty_link)
    out = out.replace("[NIFTY_AFFILIATE_LINK]", nifty_link)

    picklist_link = f'<a href="{SITE_ORIGIN}">getpicklist.com</a>'
    out = re.sub(
        r"<code>\[https?://(?:www\.)?getpicklist\.com\]\(https?://(?:www\.)?getpicklist\.com/?\)</code>",
        picklist_link,
        out,
        flags=re.IGNORECASE,
    )
    out = re.sub(
        r"\[https?://(?:www\.)?getpicklist\.com\]\(https?://(?:www\.)?getpicklist\.com/?\)",
        picklist_link,
        out,
        flags=re.IGNORECASE,
    )
    return out


def download_notion_image(image_url: str, slug: str, idx: int) -> str:
    """Downloads a Notion image locally to blog/images/ so expiring S3 URLs never break."""
    BLOG_IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    url_path = image_url.split("?", 1)[0].lower()
    ext = ".png"
    for cand in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        if url_path.endswith(cand):
            ext = cand
            break
    filename = f"{slug}-{idx}{ext}"
    dest = BLOG_IMAGES_DIR / filename
    req = urllib.request.Request(image_url, headers={"User-Agent": "PickListBlogPublisher/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        ctype = (resp.headers.get("Content-Type") or "").lower()
        if "jpeg" in ctype or "jpg" in ctype:
            ext = ".jpg"
            filename = f"{slug}-{idx}{ext}"
            dest = BLOG_IMAGES_DIR / filename
        elif "webp" in ctype:
            ext = ".webp"
            filename = f"{slug}-{idx}{ext}"
            dest = BLOG_IMAGES_DIR / filename
        elif "gif" in ctype:
            ext = ".gif"
            filename = f"{slug}-{idx}{ext}"
            dest = BLOG_IMAGES_DIR / filename
        dest.write_bytes(resp.read())
    return f"/blog/images/{filename}"


def load_media_library(token: str, media_db_id: str) -> dict:
    """Returns active Notion Media & Screenshot Library entries keyed by lowercase Name."""
    try:
        rows = query_database(
            token,
            media_db_id,
            filter_obj={"property": "Active", "checkbox": {"equals": True}},
        )
    except NotionPublisherError as exc:
        print(f"[warn] Could not load Media & Screenshot Library ({exc}).", file=sys.stderr)
        return {}

    library = {}
    for row in rows:
        props = row.get("properties", {})
        name = rich_text_to_plain((props.get("Name") or {}).get("title", [])).strip()
        if not name:
            continue
        description = rich_text_to_plain(
            (props.get("Description / Alt Text") or {}).get("rich_text", [])
        ).strip()
        files = (props.get("Image") or {}).get("files") or []
        public_url = (props.get("Public URL") or {}).get("url") or ""
        library[name.lower()] = {
            "name": name,
            "page_id": row["id"],
            "description": description,
            "files": files,
            "public_url": public_url,
        }
    return library


def _url_to_site_path_or_download(raw_url: str, slug: str, idx: int, download_images: bool) -> str:
    """Uses site-relative path for getpicklist.com assets; downloads everything else to blog/images/."""
    site_match = re.match(r"^https?://(?:www\.)?getpicklist\.com(/[^?#]*)$", raw_url or "", flags=re.IGNORECASE)
    if site_match:
        return site_match.group(1)
    if download_images and raw_url:
        return download_notion_image(raw_url, slug, idx)
    return raw_url


def resolve_media_image(
    entry: dict,
    notion_token: str,
    slug: str,
    idx: int,
    download_images: bool = True,
) -> str:
    """Resolves a Notion Media Library entry to a reliable live image src."""
    # Priority 1: Uploaded / attached file in the Image property
    for fobj in entry.get("files") or []:
        ftype = fobj.get("type", "")
        if ftype == "file":
            url = (fobj.get("file") or {}).get("url", "")
            if url:
                return download_notion_image(url, slug, idx) if download_images else url
        elif ftype == "external":
            url = (fobj.get("external") or {}).get("url", "")
            if url:
                return _url_to_site_path_or_download(url, slug, idx, download_images)

    # Priority 2: Public URL property
    pub_url = (entry.get("public_url") or "").strip()
    if pub_url:
        return _url_to_site_path_or_download(pub_url, slug, idx, download_images)

    # Priority 3: First image block inside the row's Notion page body
    if notion_token and entry.get("page_id"):
        try:
            child_blocks = get_block_children(notion_token, entry["page_id"])
            for cb in child_blocks:
                if cb.get("type") == "image":
                    img = cb.get("image") or {}
                    itype = img.get("type", "")
                    if itype == "file":
                        url = (img.get("file") or {}).get("url", "")
                        if url:
                            return download_notion_image(url, slug, idx) if download_images else url
                    elif itype == "external":
                        url = (img.get("external") or {}).get("url", "")
                        if url:
                            return _url_to_site_path_or_download(url, slug, idx, download_images)
        except Exception as exc:
            print(f"[warn] Could not read media row page {entry['name']}: {exc}", file=sys.stderr)
    return ""


def extract_first_image_url(body_html: str) -> str:
    match = re.search(r'<img[^>]+src="([^"]+)"', body_html or "", flags=re.IGNORECASE)
    if not match:
        return f"{SITE_ORIGIN}/icons/screenshot-devices-1280x800.png"
    src = html.unescape(match.group(1)).strip()
    if src.startswith("http://") or src.startswith("https://"):
        return src
    if src.startswith("/"):
        return f"{SITE_ORIGIN}{src}"
    return f"{SITE_ORIGIN}/blog/{src}"


def should_skip_post(
    existing_entry: dict,
    page_edited_at: str,
    current_publish_url: str,
    live_url: str,
    output_file: pathlib.Path,
    current_status: str = "Published",
    force: bool = False,
) -> bool:
    # Hand-crafted static guides in the repo are never overwritten by Notion sync.
    if existing_entry and existing_entry.get("staticManaged"):
        return True
    if current_status != "Published":
        return False
    if force or not existing_entry:
        return False
    if not output_file.is_file():
        return False
    if (current_publish_url or "").strip() != live_url:
        return False
    return bool(page_edited_at) and existing_entry.get("notionEditedAt") == page_edited_at


def blocks_to_article_html(
    blocks: list,
    affiliate_url: str,
    slug: str = "post",
    download_images: bool = True,
    media_library: dict = None,
    notion_token: str = "",
) -> tuple:
    """
    Converts Notion blocks to clean semantic HTML, stripping internal draft
    metadata callouts/scaffolding and extracting Meta Description / FAQs when present.
    Returns (body_html, meta_description, faqs, plain_text_for_checks).
    """
    # Filter out the leading AI draft status callout
    cleaned = []
    for blk in blocks:
        if blk.get("type") == "callout":
            txt = rich_text_to_plain((blk.get("callout") or {}).get("rich_text", []))
            if txt.startswith("AI draft generated"):
                continue
        cleaned.append(blk)

    plain_all = "\n".join(
        rich_text_to_plain((b.get(b.get("type", ""), {}) or {}).get("rich_text", []))
        for b in cleaned
        if b.get("type") not in ("divider", "image")
    )

    meta_description = ""
    faqs = []
    html_parts = []
    open_list = None
    skip_section = False
    in_meta_section = False
    in_faq_section = False
    current_faq_q = None
    image_idx = 0

    def close_list():
        nonlocal open_list
        if open_list:
            html_parts.append(f"</{open_list}>")
            open_list = None

    for blk in cleaned:
        btype = blk.get("type", "")
        payload = blk.get(btype) or {}
        plain = rich_text_to_plain(payload.get("rich_text", [])).strip()
        rich_html = replace_affiliate_placeholders(
            rich_text_to_html(payload.get("rich_text", []), affiliate_url), affiliate_url
        )

        # Skip internal draft scaffolding headings
        if btype in ("heading_1", "heading_2", "heading_3"):
            close_list()
            heading_l = plain.lower()
            if "title options" in heading_l or "internal link suggestions" in heading_l:
                skip_section = True
                in_meta_section = False
                in_faq_section = False
                continue
            if "meta description" in heading_l:
                skip_section = False
                in_meta_section = True
                in_faq_section = False
                continue
            if "draft body" in heading_l:
                skip_section = False
                in_meta_section = False
                in_faq_section = False
                continue
            if "frequently asked questions" in heading_l or heading_l == "faq":
                skip_section = False
                in_meta_section = False
                in_faq_section = True
                current_faq_q = None
                continue

            skip_section = False
            in_meta_section = False
            if in_faq_section and btype == "heading_3":
                current_faq_q = plain
                continue
            in_faq_section = False

            tag = "h2" if btype in ("heading_1", "heading_2") else "h3"
            html_parts.append(f"<{tag}>{rich_html}</{tag}>")
            continue

        if skip_section:
            continue

        if in_meta_section:
            if plain and not meta_description:
                meta_description = plain[:155].strip()
            continue

        if in_faq_section:
            if current_faq_q and plain:
                faqs.append({"q": current_faq_q, "a": plain})
                current_faq_q = None
            continue

        if btype == "image":
            close_list()
            img_type = payload.get("type", "")
            raw_url = ""
            if img_type == "file":
                raw_url = (payload.get("file") or {}).get("url", "")
            elif img_type == "external":
                raw_url = (payload.get("external") or {}).get("url", "")
            if raw_url:
                image_idx += 1
                caption = rich_text_to_plain(payload.get("caption", [])).strip()
                alt_text = html.escape(caption or slug.replace("-", " "), quote=True)
                src = raw_url
                try:
                    src = _url_to_site_path_or_download(raw_url, slug, image_idx, download_images)
                except Exception as exc:
                    print(f"[warn] Could not download image {image_idx} for {slug}: {exc}", file=sys.stderr)
                cap_html = f"<figcaption>{html.escape(caption)}</figcaption>" if caption else ""
                html_parts.append(
                    f'<figure class="article-figure"><img src="{html.escape(src, quote=True)}" alt="{alt_text}" loading="lazy">{cap_html}</figure>'
                )
        elif btype == "bulleted_list_item":
            if open_list != "ul":
                close_list()
                html_parts.append("<ul>")
                open_list = "ul"
            html_parts.append(f"<li>{rich_html}</li>")
        elif btype == "numbered_list_item":
            if open_list != "ol":
                close_list()
                html_parts.append("<ol>")
                open_list = "ol"
            html_parts.append(f"<li>{rich_html}</li>")
        elif btype == "quote":
            close_list()
            html_parts.append(f"<blockquote><p>{rich_html}</p></blockquote>")
        elif btype == "code":
            close_list()
            lang = html.escape(payload.get("language") or "text", quote=True)
            code_txt = html.escape(plain)
            html_parts.append(
                f'<pre role="region" aria-label="Code snippet" tabindex="0"><code class="language-{lang}">{code_txt}</code></pre>'
            )
        elif btype == "divider":
            close_list()
            html_parts.append("<hr>")
        elif btype == "paragraph" and plain:
            close_list()
            img_tag_match = re.match(r"^\[IMAGE:\s*([^\]]+)\]$", plain, flags=re.IGNORECASE)
            if img_tag_match:
                req_name = img_tag_match.group(1).strip()
                entry = (media_library or {}).get(req_name.lower())
                if not entry:
                    print(f"[warn] Unknown media library tag [IMAGE: {req_name}] — omitted.", file=sys.stderr)
                    continue
                image_idx += 1
                try:
                    src = resolve_media_image(entry, notion_token, slug, image_idx, download_images=download_images)
                except Exception as exc:
                    print(f"[warn] Could not resolve [IMAGE: {req_name}]: {exc}", file=sys.stderr)
                    src = ""
                if not src:
                    print(f"[warn] No image URL found for [IMAGE: {req_name}] — omitted.", file=sys.stderr)
                    continue
                desc = entry.get("description") or req_name.replace("-", " ")
                alt_esc = html.escape(desc, quote=True)
                cap_esc = html.escape(desc)
                html_parts.append(
                    f'<figure class="article-figure"><img src="{html.escape(src, quote=True)}" alt="{alt_esc}" loading="lazy"><figcaption>{cap_esc}</figcaption></figure>'
                )
                continue
            html_parts.append(f"<p>{rich_html}</p>")

    close_list()

    # Strip stray leading/trailing horizontal rules left over from draft scaffolding
    while html_parts and html_parts[0] == "<hr>":
        html_parts.pop(0)
    while html_parts and html_parts[-1] == "<hr>":
        html_parts.pop()

    # Guarantee every published post contains at least one Nifty affiliate link
    body_so_far = "\n".join(html_parts)
    has_nifty_aff = bool(
        re.search(r"nifty\.ai[^\"'\s]*referral=", body_so_far, flags=re.IGNORECASE)
        or (affiliate_url and html.escape(affiliate_url, quote=True) in body_so_far)
    )
    if not has_nifty_aff:
        safe_aff_url = html.escape(affiliate_url, quote=True)
        html_parts.append(
            '<aside class="nifty-note">\n'
            "  <strong>Partner note:</strong> PickList pulls your unshipped orders directly from Nifty AI. "
            f'If you are setting up Nifty AI for multi-channel cross-listing, use code <code>SOURCEDANDSOLD</code> via '
            f'<a href="{safe_aff_url}" target="_blank" rel="sponsored noopener">nifty.ai</a>.\n'
            "</aside>"
        )

    if faqs:
        faq_items_html = []
        for f in faqs:
            q_esc = html.escape(f["q"])
            a_esc = replace_affiliate_placeholders(html.escape(f["a"]), affiliate_url)
            faq_items_html.append(
                f'            <details class="faq-item" name="faq">\n'
                f"              <summary>{q_esc}</summary>\n"
                f"              <p>{a_esc}</p>\n"
                f"            </details>"
            )
        html_parts.append(
            '<section class="faq-section" aria-labelledby="faq-heading">\n'
            '  <h2 id="faq-heading">Frequently Asked Questions</h2>\n'
            '  <div class="faq-list">\n'
            + "\n".join(faq_items_html)
            + "\n  </div>\n</section>"
        )

    return "\n".join(html_parts), meta_description, faqs, plain_all


def render_article_page(post: dict, body_html: str, faqs: list) -> str:
    slug = post["slug"]
    title = post["title"]
    desc = post["description"]
    pillar = post.get("pillar") or "PickList Direct"
    public_label = PILLAR_PUBLIC_LABELS.get(pillar, pillar)
    label_cls = PILLAR_LABEL_CLASSES.get(pillar, "category-label")
    pub_date = post["publishedAt"]
    upd_date = post.get("updatedAt") or pub_date
    read_time = post.get("readTime") or "5 min read"
    canonical = f"{SITE_ORIGIN}/blog/{slug}"
    og_image_url = extract_first_image_url(body_html)

    article_ld = {
        "@context": "https://schema.org",
        "@type": "Article",
        "headline": title,
        "description": desc,
        "image": og_image_url,
        "datePublished": pub_date,
        "dateModified": upd_date,
        "author": {"@type": "Organization", "name": "PickList", "url": SITE_ORIGIN},
        "publisher": {
            "@type": "Organization",
            "name": "PickList",
            "logo": {"@type": "ImageObject", "url": f"{SITE_ORIGIN}/icons/icon128.png"},
        },
        "mainEntityOfPage": {"@type": "WebPage", "@id": canonical},
    }

    breadcrumb_ld = {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": "Home", "item": f"{SITE_ORIGIN}/"},
            {"@type": "ListItem", "position": 2, "name": "Blog", "item": f"{SITE_ORIGIN}/blog"},
            {"@type": "ListItem", "position": 3, "name": title, "item": canonical},
        ],
    }

    jsonld_blocks = [
        f'<script type="application/ld+json">\n{json.dumps(article_ld, indent=2)}\n</script>',
        f'<script type="application/ld+json">\n{json.dumps(breadcrumb_ld, indent=2)}\n</script>',
    ]
    if faqs:
        faq_ld = {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
                {
                    "@type": "Question",
                    "name": f["q"],
                    "acceptedAnswer": {"@type": "Answer", "text": f["a"]},
                }
                for f in faqs
            ],
        }
        jsonld_blocks.append(
            f'<script type="application/ld+json">\n{json.dumps(faq_ld, indent=2)}\n</script>'
        )

    title_esc = html.escape(title)
    desc_esc = html.escape(desc, quote=True)
    short_crumb = html.escape(title[:42] + ("…" if len(title) > 42 else ""))

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <!-- Google tag (gtag.js) -->
  <script async src="https://www.googletagmanager.com/gtm.js?id=GTM-KW7TB389"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){{dataLayer.push(arguments);}}
    gtag('js', new Date());
  </script>
  <title>{title_esc} | PickList Blog</title>
  <link rel="canonical" href="{canonical}">
  <meta name="description" content="{desc_esc}">
  <meta property="og:type" content="article">
  <meta property="og:url" content="{canonical}">
  <meta property="og:title" content="{title_esc}">
  <meta property="og:description" content="{desc_esc}">
  <meta property="og:image" content="{html.escape(og_image_url, quote=True)}">
  <meta property="article:published_time" content="{pub_date}">
  <meta property="article:modified_time" content="{upd_date}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="{title_esc}">
  <meta name="twitter:description" content="{desc_esc}">
  <link rel="icon" type="image/png" href="../icons/icon48.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/blog/blog.css">
  {chr(10).join(jsonld_blocks)}
</head>
<body>
  <header class="navbar">
    <div class="nav-container">
      <a href="/" class="nav-logo">
        <img src="../icons/icon48.png" alt="PickList" width="28" height="28">
        <span>PickList</span>
      </a>
      <nav class="nav-links" aria-label="Primary">
        <a href="/#video-demo" class="nav-link">Video Demo</a>
        <a href="/#how-it-works" class="nav-link">Workflow</a>
        <a href="/blog" class="nav-link" aria-current="page">Blog</a>
        <a href="/about" class="nav-link">About</a>
        <a href="/contact" class="nav-link">Contact</a>
        <a href="{CHROME_STORE_URL}" target="_blank" rel="noopener" class="btn-nav-primary">⚡ Add to Chrome</a>
      </nav>
    </div>
  </header>

  <main class="article-container">
    <nav class="breadcrumb" aria-label="Breadcrumbs">
      <ol>
        <li><a href="/">Home</a></li>
        <li><a href="/blog">Blog</a></li>
        <li><a href="/blog/{slug}" aria-current="page">{short_crumb}</a></li>
      </ol>
    </nav>

    <article>
      <header class="article-header">
        <span class="{label_cls}">{html.escape(public_label)}</span>
        <h1>{title_esc}</h1>
        <div class="article-byline">
          <span>By PickList Team</span>
          <time datetime="{pub_date}">Published {format_long_date(pub_date)}</time>
          <span>{html.escape(read_time)}</span>
        </div>
      </header>

      <div class="article-prose">
{body_html}

        <section class="cta-card" aria-label="Try PickList">
          <h2>Ready to pull your daily orders in one pass?</h2>
          <p>PickList turns your unshipped Nifty AI orders into a SKU-sorted checklist inside Apple Reminders or Google Tasks—one-time $29.99 lifetime access, no monthly fee.</p>
          <div class="cta-actions">
            <a href="{SITE_ORIGIN}" class="btn-cta-primary">Explore PickList →</a>
            <a href="{CHROME_STORE_URL}" target="_blank" rel="noopener" class="btn-cta-secondary">Add to Chrome ↗</a>
          </div>
        </section>
      </div>
    </article>
  </main>

  <footer class="site-footer">
    <p>PickList is an independent tool built for multi-channel resellers using Nifty AI. Not affiliated with or endorsed by Nifty, Apple Inc., or Google LLC.</p>
    <div class="footer-links">
      <a href="/">Home</a>
      <a href="/blog">Blog</a>
      <a href="/about">About</a>
      <a href="/contact">Contact</a>
      <a href="/terms">Terms of Service</a>
      <a href="/privacy">Privacy Policy</a>
      <a href="{DEFAULT_NIFTY_AFFILIATE_URL}" target="_blank" rel="sponsored noopener" class="nifty-footer">Nifty Partner Deal (SOURCEDANDSOLD) ↗</a>
      <a href="/onboarding">Setup Wizard →</a>
    </div>
  </footer>
</body>
</html>
"""


def load_posts_registry() -> list:
    if not POSTS_JSON.is_file():
        return []
    return json.loads(POSTS_JSON.read_text(encoding="utf-8"))


def save_posts_registry(posts: list) -> None:
    posts_sorted = sorted(posts, key=lambda p: p.get("publishedAt", ""), reverse=True)
    POSTS_JSON.write_text(json.dumps(posts_sorted, indent=2) + "\n", encoding="utf-8")


def _post_image_path(post: dict) -> str:
    img = (post.get("image") or DEFAULT_CARD_IMAGE).strip()
    if img.startswith(SITE_ORIGIN):
        return img[len(SITE_ORIGIN) :] or DEFAULT_CARD_IMAGE
    return img


def _is_excluded_cover(path: str) -> bool:
    low = (path or "").lower()
    return any(pat in low for pat in EXCLUDED_COVER_PATTERNS)


MINOR_TITLE_WORDS = {
    "a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "vs", "vs."
}

DANGLING_TAIL_WORDS = {
    "a", "an", "and", "or", "for", "to", "of", "in", "on", "by", "with", "without",
    "at", "from", "vs", "vs.", "the", "my", "your", "thermal", "single", "simple",
    "daily", "free", "best", "cheap", "new",
}


def _is_dangling_tail_word(word: str) -> bool:
    low = (word or "").strip().lower()
    if not low:
        return True
    if low in DANGLING_TAIL_WORDS:
        return True
    if re.match(r"^\d+\+$", low):
        return True
    if re.match(r"^\d+(?:\.\d+)?x\d+(?:\.\d+)?$", low):
        return True
    return False


def _format_cover_word(word: str, is_first: bool = False) -> str:
    low = word.lower()
    if low in COVER_PRESERVED_TOKENS:
        return COVER_PRESERVED_TOKENS[low]
    if re.match(r"^v\d+(?:\.\d+)*$", low):
        return low
    if re.match(r"^\d+(?:\.\d+)?x\d+(?:\.\d+)?$", low):
        return low
    if not is_first and low in MINOR_TITLE_WORDS:
        return low
    if "-" in word:
        parts = word.split("-")
        return "-".join(
            COVER_PRESERVED_TOKENS.get(p.lower(), p[:1].upper() + p[1:] if p else p)
            for p in parts
        )
    if word.isupper() and len(word) <= 4:
        return word
    return word[:1].upper() + word[1:] if word else word


def _trim_to_complete_phrase(raw_words: list, max_chars: int = 34, max_words: int = 5) -> str:
    words = [w.strip() for w in (raw_words or []) if w.strip()]
    if not words:
        return ""
    chosen = []
    for idx, w in enumerate(words):
        formatted = _format_cover_word(w, is_first=(idx == 0))
        candidate = " ".join(chosen + [formatted])
        if chosen:
            needs_noun = _is_dangling_tail_word(chosen[-1])
            if len(chosen) >= max_words and not needs_noun:
                break
            limit = max_chars + 8 if needs_noun else max_chars
            if len(candidate) > limit:
                break
        chosen.append(formatted)
    while len(chosen) > 1 and _is_dangling_tail_word(chosen[-1]):
        chosen.pop()
    return " ".join(chosen)


def derive_cover_title(title: str, keyword: str = "") -> str:
    kw_words = [w for w in (keyword or "").strip().split() if w]
    if len(kw_words) >= 2:
        phrase = _trim_to_complete_phrase(kw_words, max_chars=34, max_words=5)
        if phrase:
            return phrase

    cleaned = (title or "").strip()
    cleaned = re.split(r"[:—–(]", cleaned, maxsplit=1)[0].strip()
    cleaned = re.sub(r"^(?:how to|how i|why|the|when a|when)\s+", "", cleaned, flags=re.IGNORECASE).strip()
    words = [w for w in cleaned.split() if w]
    phrase = _trim_to_complete_phrase(words, max_chars=32, max_words=5)
    return phrase or "Reseller Guide"


def pick_cover_spec(post: dict, body_html: str = "") -> dict:
    title = post.get("title") or ""
    keyword = post.get("keyword") or ""
    text = f"{title} {keyword}".lower()

    cover_title = (post.get("coverTitle") or "").strip() or derive_cover_title(title, keyword)
    cover_mockup = (post.get("coverMockup") or "").strip()
    cover_mockup_style = (post.get("coverMockupStyle") or "").strip()
    cover_graphic = (post.get("coverGraphic") or "").strip()

    if cover_mockup and _is_excluded_cover(cover_mockup):
        cover_mockup = ""
        cover_mockup_style = ""

    if not cover_mockup and body_html:
        for mockup_path, (style, _w, _h) in APPROVED_UI_MOCKUPS.items():
            if mockup_path in body_html:
                cover_mockup = mockup_path
                cover_mockup_style = style
                break

    if not cover_mockup and not cover_graphic:
        if "google tasks" in text:
            cover_mockup = "/src/images/iphone-mockup-tasks.png"
            cover_mockup_style = "phone"
        elif "ipad" in text:
            cover_mockup = "/src/images/ipad-mockup-reminders.png"
            cover_mockup_style = "tablet"
        elif any(k in text for k in ("apple reminders", "iphone", "picklist", "pick list", "pull list")):
            cover_mockup = "/src/images/iphone-mockup-reminders.png"
            cover_mockup_style = "phone"
        elif "nifty" in text and any(
            k in text for k in ("analytics", "dashboard", "worth it", "review", "migrating")
        ):
            cover_mockup = "/src/images/nifty-dashboard-bg.png"
            cover_mockup_style = "window"

    if cover_mockup and not cover_mockup_style:
        meta = APPROVED_UI_MOCKUPS.get(cover_mockup)
        cover_mockup_style = meta[0] if meta else "window"

    if not cover_mockup and not cover_graphic:
        if any(k in text for k in ("sku", "storage", "bin", "shelf", "rack")):
            cover_graphic = "sku-tags"
        elif any(
            k in text
            for k in ("nifty", "cross-list", "crosslist", "double-sale", "depop", "ebay", "poshmark")
        ):
            cover_graphic = "sync"
        elif any(k in text for k in ("batch", "speed", "shipping", "single-order", "pass")):
            cover_graphic = "speed-route"
        else:
            cover_graphic = "checklist"

    spec = {"coverTitle": cover_title}
    if cover_mockup:
        spec["coverMockup"] = cover_mockup
        spec["coverMockupStyle"] = cover_mockup_style
    else:
        spec["coverGraphic"] = cover_graphic or "checklist"
    return spec


def render_cover_svg(graphic_key: str) -> str:
    if graphic_key == "sku-tags":
        return (
            '<svg class="cover-graphic" viewBox="0 0 220 180" fill="none" aria-hidden="true">'
            '<rect x="26" y="34" width="132" height="114" rx="16" fill="#FFFFFF" stroke="#FDBA74" stroke-width="2"/>'
            '<rect x="44" y="54" width="52" height="14" rx="7" fill="#FFEDD5"/>'
            '<rect x="44" y="78" width="94" height="10" rx="5" fill="#F1F5F9"/>'
            '<rect x="44" y="96" width="76" height="10" rx="5" fill="#F1F5F9"/>'
            '<rect x="44" y="114" width="60" height="10" rx="5" fill="#FED7AA"/>'
            '<g transform="rotate(8 148 92)">'
            '<path d="M116 42h52l22 22v68a12 12 0 0 1-12 12h-62a12 12 0 0 1-12-12V54a12 12 0 0 1 12-12Z" fill="#FFF7ED" stroke="#EA580C" stroke-width="2.5"/>'
            '<circle cx="164" cy="64" r="6" fill="#FFFFFF" stroke="#EA580C" stroke-width="2.5"/>'
            '<text x="148" y="101" text-anchor="middle" fill="#9A3412" font-family="Inter, sans-serif" font-size="18" font-weight="800">#A-14</text>'
            '<rect x="122" y="112" width="52" height="8" rx="4" fill="#FDBA74"/>'
            "</g>"
            "</svg>"
        )
    if graphic_key == "sync":
        return (
            '<svg class="cover-graphic" viewBox="0 0 220 180" fill="none" aria-hidden="true">'
            '<path d="M62 50L110 90M62 90H110M62 130L110 90M110 90H158" stroke="#10B981" stroke-width="2.5" stroke-dasharray="5 5" stroke-linecap="round"/>'
            '<rect x="18" y="34" width="58" height="32" rx="10" fill="#FFFFFF" stroke="#A7F3D0" stroke-width="2"/>'
            '<rect x="30" y="46" width="34" height="8" rx="4" fill="#3B82F6"/>'
            '<rect x="18" y="74" width="58" height="32" rx="10" fill="#FFFFFF" stroke="#A7F3D0" stroke-width="2"/>'
            '<rect x="30" y="86" width="34" height="8" rx="4" fill="#EC4899"/>'
            '<rect x="18" y="114" width="58" height="32" rx="10" fill="#FFFFFF" stroke="#A7F3D0" stroke-width="2"/>'
            '<rect x="30" y="126" width="34" height="8" rx="4" fill="#F97316"/>'
            '<circle cx="138" cy="90" r="36" fill="#FFFFFF" stroke="#059669" stroke-width="3"/>'
            '<circle cx="138" cy="90" r="24" fill="#D1FAE5"/>'
            '<path d="M126 90l8 8 16-18" stroke="#047857" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>'
            '<circle cx="182" cy="48" r="10" fill="#34D399" fill-opacity="0.35"/>'
            '<circle cx="184" cy="134" r="7" fill="#059669" fill-opacity="0.25"/>'
            "</svg>"
        )
    if graphic_key == "speed-route":
        return (
            '<svg class="cover-graphic" viewBox="0 0 220 180" fill="none" aria-hidden="true">'
            '<path d="M36 124C64 124 66 56 100 56C134 56 132 118 166 118" stroke="#F97316" stroke-width="4" stroke-linecap="round" stroke-dasharray="7 7"/>'
            '<circle cx="36" cy="124" r="18" fill="#FFFFFF" stroke="#EA580C" stroke-width="2.5"/>'
            '<text x="36" y="129" text-anchor="middle" fill="#9A3412" font-family="Inter, sans-serif" font-size="12" font-weight="800">01</text>'
            '<circle cx="100" cy="56" r="18" fill="#FFFFFF" stroke="#EA580C" stroke-width="2.5"/>'
            '<text x="100" y="61" text-anchor="middle" fill="#9A3412" font-family="Inter, sans-serif" font-size="12" font-weight="800">02</text>'
            '<circle cx="152" cy="118" r="18" fill="#FFFFFF" stroke="#EA580C" stroke-width="2.5"/>'
            '<text x="152" y="123" text-anchor="middle" fill="#9A3412" font-family="Inter, sans-serif" font-size="12" font-weight="800">03</text>'
            '<rect x="164" y="66" width="44" height="44" rx="10" fill="#FFF7ED" stroke="#EA580C" stroke-width="2.5"/>'
            '<path d="M164 82h44M186 66v16" stroke="#EA580C" stroke-width="2.5"/>'
            '<path d="M178 96l5 5 11-11" stroke="#EA580C" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'
            "</svg>"
        )
    return (
        '<svg class="cover-graphic" viewBox="0 0 220 180" fill="none" aria-hidden="true">'
        '<rect x="28" y="20" width="166" height="140" rx="18" fill="#FFFFFF" stroke="#BFDBFE" stroke-width="2"/>'
        '<rect x="48" y="38" width="66" height="10" rx="5" fill="#93C5FD"/>'
        '<circle cx="56" cy="70" r="10" fill="#DBEAFE" stroke="#0071E3" stroke-width="2"/>'
        '<path d="M51.5 70l3 3 6-6" stroke="#0071E3" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'
        '<rect x="76" y="64" width="96" height="12" rx="6" fill="#E2E8F0"/>'
        '<circle cx="56" cy="102" r="10" fill="#DBEAFE" stroke="#0071E3" stroke-width="2"/>'
        '<path d="M51.5 102l3 3 6-6" stroke="#0071E3" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'
        '<rect x="76" y="96" width="84" height="12" rx="6" fill="#E2E8F0"/>'
        '<circle cx="56" cy="134" r="10" fill="#FFFFFF" stroke="#93C5FD" stroke-width="2"/>'
        '<rect x="76" y="128" width="72" height="12" rx="6" fill="#F1F5F9"/>'
        "</svg>"
    )


def render_card_cover(post: dict, is_featured: bool = False) -> str:
    title = post.get("title") or "PickList Guide"
    img_src = _post_image_path(post)
    load_attr = 'fetchpriority="high"' if is_featured else 'loading="lazy"'

    if post.get("coverMode") == "photo" and img_src and not _is_excluded_cover(img_src):
        cls = "featured-media" if is_featured else "card-thumb"
        return (
            f'<img src="{html.escape(img_src, quote=True)}" '
            f'alt="{html.escape(title, quote=True)}" '
            f'class="{cls}" width="1280" height="800" {load_attr}>'
        )

    pillar = post.get("pillar") or "PickList Direct"
    theme_cls = PILLAR_COVER_THEMES.get(pillar, "cover-theme-picklist")
    spec = pick_cover_spec(post)
    cover_title = html.escape(spec["coverTitle"])
    mockup = spec.get("coverMockup") or ""

    if mockup:
        style = spec.get("coverMockupStyle") or "window"
        _s, mw, mh = APPROVED_UI_MOCKUPS.get(mockup, (style, 800, 600))
        visual_html = (
            f'<img src="{html.escape(mockup, quote=True)}" alt="" '
            f'class="cover-mockup cover-mockup-{html.escape(style, quote=True)}" '
            f'width="{mw}" height="{mh}" {load_attr}>'
        )
    else:
        visual_html = render_cover_svg(spec.get("coverGraphic") or "checklist")

    return (
        f'<div class="cover-canvas {theme_cls}" aria-hidden="true">\n'
        f'          <div class="cover-copy">\n'
        f'            <span class="cover-brand"><img src="/icons/icon48.png" alt="" width="20" height="20"><span>PickList</span></span>\n'
        f'            <span class="cover-title">{cover_title}</span>\n'
        f'          </div>\n'
        f'          {visual_html}\n'
        f'        </div>'
    )


def rebuild_blog_index(posts: list) -> None:
    if not BLOG_INDEX_HTML.is_file():
        raise NotionPublisherError(f"Missing {BLOG_INDEX_HTML}")
    posts_sorted = sorted(posts, key=lambda p: p.get("publishedAt", ""), reverse=True)

    featured_html = ""
    cards = []
    blog_posts_ld = []

    for idx, post in enumerate(posts_sorted):
        slug = post["slug"]
        title = post["title"]
        desc = post["description"]
        pillar = post.get("pillar") or "PickList Direct"
        public_label = PILLAR_PUBLIC_LABELS.get(pillar, pillar)
        label_cls = PILLAR_LABEL_CLASSES.get(pillar, "category-label")
        keyword = post.get("keyword") or ""
        pub_date = post.get("publishedAt") or datetime.date.today().isoformat()
        read_time = post.get("readTime") or "5 min read"
        haystack = html.escape(f"{title} {public_label} {keyword} {desc}".lower(), quote=True)

        if idx == 0:
            cover_html = render_card_cover(post, is_featured=True)
            featured_html = (
                f'      <article class="featured-card" data-pillar="{html.escape(pillar, quote=True)}" data-search="{haystack}">\n'
                f'        {cover_html}\n'
                f'        <div class="featured-body">\n'
                f'          <div class="featured-meta-row">\n'
                f'            <span class="featured-badge">Featured</span>\n'
                f'            <span class="{label_cls}">{html.escape(public_label)}</span>\n'
                f'          </div>\n'
                f'          <h2><a href="/blog/{html.escape(slug, quote=True)}" class="card-link">{html.escape(title)}</a></h2>\n'
                f'          <p>{html.escape(desc)}</p>\n'
                f'          <div class="featured-byline">\n'
                f'            <strong>PickList Team</strong>\n'
                f'            <span aria-hidden="true">·</span>\n'
                f'            <time datetime="{html.escape(pub_date, quote=True)}">{format_display_date(pub_date)}</time>\n'
                f'            <span aria-hidden="true">·</span>\n'
                f'            <span>{html.escape(read_time)}</span>\n'
                f'          </div>\n'
                f'          <span class="read-more-text">Read the guide →</span>\n'
                f'        </div>\n'
                f'      </article>'
            )
        else:
            cover_html = render_card_cover(post, is_featured=False)
            cards.append(
                f'      <article class="post-card" data-pillar="{html.escape(pillar, quote=True)}" data-search="{haystack}">\n'
                f'        {cover_html}\n'
                f'        <div class="card-content">\n'
                f'          <div class="card-meta-top">\n'
                f'            <span class="{label_cls}">{html.escape(public_label)}</span>\n'
                f'            <span aria-hidden="true">·</span>\n'
                f'            <span class="card-readtime">{html.escape(read_time)}</span>\n'
                f'          </div>\n'
                f'          <h2><a href="/blog/{html.escape(slug, quote=True)}" class="card-link">{html.escape(title)}</a></h2>\n'
                f'          <p>{html.escape(desc)}</p>\n'
                f'          <div class="card-footer">\n'
                f'            <strong>PickList Team</strong>\n'
                f'            <time datetime="{html.escape(pub_date, quote=True)}">{format_display_date(pub_date)}</time>\n'
                f'          </div>\n'
                f'        </div>\n'
                f'      </article>'
            )

        blog_posts_ld.append(
            {
                "@type": "BlogPosting",
                "headline": title,
                "url": f"{SITE_ORIGIN}/blog/{slug}",
                "datePublished": pub_date,
                "description": desc,
            }
        )

    ld_obj = {
        "@context": "https://schema.org",
        "@type": "Blog",
        "name": "PickList Blog",
        "url": f"{SITE_ORIGIN}/blog",
        "description": "How-tos, tool reviews, and daily shipping tips for eBay, Poshmark, Mercari, and Depop sellers.",
        "publisher": {"@type": "Organization", "name": "PickList", "url": SITE_ORIGIN},
        "blogPost": blog_posts_ld,
    }

    content = BLOG_INDEX_HTML.read_text(encoding="utf-8")
    featured_block = "<!-- FEATURED_POST_START -->\n" + featured_html + "\n      <!-- FEATURED_POST_END -->"
    content = re.sub(
        r"<!-- FEATURED_POST_START -->.*?<!-- FEATURED_POST_END -->",
        lambda _: featured_block,
        content,
        flags=re.DOTALL,
    )
    cards_inner = ("\n" + "\n".join(cards) + "\n      ") if cards else "\n      "
    cards_block = f"<!-- POSTS_GRID_START -->{cards_inner}<!-- POSTS_GRID_END -->"
    content = re.sub(
        r"<!-- POSTS_GRID_START -->.*?<!-- POSTS_GRID_END -->",
        lambda _: cards_block,
        content,
        flags=re.DOTALL,
    )
    ld_block = (
        "<!-- ITEMLIST_JSONLD_START -->\n  <script type=\"application/ld+json\">\n"
        + json.dumps(ld_obj, indent=2, ensure_ascii=False)
        + "\n  </script>\n  <!-- ITEMLIST_JSONLD_END -->"
    )
    content = re.sub(
        r"<!-- ITEMLIST_JSONLD_START -->.*?<!-- ITEMLIST_JSONLD_END -->",
        lambda _: ld_block,
        content,
        flags=re.DOTALL,
    )
    BLOG_INDEX_HTML.write_text(content, encoding="utf-8")


def rebuild_sitemap(posts: list) -> None:
    today = datetime.date.today().isoformat()
    latest_blog = max((p.get("updatedAt") or p.get("publishedAt") or today for p in posts), default=today)

    entries = [
        (f"{SITE_ORIGIN}/", "2026-12-04", "1.0"),
        (f"{SITE_ORIGIN}/blog", latest_blog, "0.8"),
    ]
    for p in sorted(posts, key=lambda x: x.get("publishedAt", ""), reverse=True):
        entries.append((f"{SITE_ORIGIN}/blog/{p['slug']}", p.get("updatedAt") or p.get("publishedAt") or today, "0.8"))
    entries.extend(
        [
            (f"{SITE_ORIGIN}/about", today, "0.7"),
            (f"{SITE_ORIGIN}/contact", today, "0.6"),
            (f"{SITE_ORIGIN}/links", "2026-12-04", "0.7"),
            (f"{SITE_ORIGIN}/privacy", "2026-12-04", "0.3"),
            (f"{SITE_ORIGIN}/terms", "2026-12-04", "0.3"),
        ]
    )

    lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for loc, lastmod, priority in entries:
        lines.extend(
            [
                "  <url>",
                f"    <loc>{html.escape(loc)}</loc>",
                f"    <lastmod>{lastmod}</lastmod>",
                f"    <priority>{priority}</priority>",
                "  </url>",
            ]
        )
    lines.append("</urlset>")
    SITEMAP_XML.write_text("\n".join(lines) + "\n", encoding="utf-8")


def rebuild_llms_txt(posts: list) -> None:
    guide_lines = []
    for p in sorted(posts, key=lambda x: x.get("publishedAt", ""), reverse=True):
        guide_lines.append(f"- [{p['title']}]({SITE_ORIGIN}/blog/{p['slug']}): {p['description']}")

    llms_content = f"""# PickList

> PickList is a Manifest V3 Chrome extension for multi-channel and Depop resellers. Depop printable pick lists (4x6 thermal, 6x4 landscape, and 8.5x11 letter PDFs) are free forever. PickList Pro ($29.99 one-time, no monthly subscription) adds Apple Reminders and Google Tasks mobile sync, Nifty AI 6-marketplace sync, completed-item memory, and flexible auto-send scheduling.

## Core Facts
- **Website:** {SITE_ORIGIN}
- **Chrome Web Store:** {CHROME_STORE_URL}
- **Pricing:** Free Depop printable pick lists; $29.99 one-time early-bird lifetime license for Pro
- **Supported Order Sources:** Depop Selling Hub (direct in Chrome) and Nifty AI (https://nifty.ai/?referral=SOURCEDANDSOLD — multi-channel cross-listing for eBay, Poshmark, Mercari, Depop, Etsy, and Whatnot)
- **Checklist Destinations:** Free exact-size PDF pull sheets (4x6 thermal, 6x4 landscape, 8.5x11 letter), Apple Reminders (macOS 12+ and iPhone via iCloud), and Google Tasks (Windows, Android, ChromeOS, Mac, and iPhone)
- **Sorting Modes:** Numeric SKUs, bin/rack locations (natural alphanumeric sort), mixed/[No SKU] fallback, marketplace grouping, or newest sold first

## Key Pages
- [Home & Product Overview]({SITE_ORIGIN}/): How PickList automates daily multi-channel pull lists.
- [Blog & Operations Guides]({SITE_ORIGIN}/blog): Practical fulfillment guides, SKU system setups, and Nifty AI workflows.
- [About the Founder]({SITE_ORIGIN}/about): Meet Spencer, the Atlanta-based vintage reseller who built PickList.
- [Contact & Support]({SITE_ORIGIN}/contact): Direct founder support, troubleshooting help, and feature requests.
- [Links Hub]({SITE_ORIGIN}/links): Quick links for resellers.
- [Privacy Policy]({SITE_ORIGIN}/privacy)
- [Terms of Service]({SITE_ORIGIN}/terms)

## Published Guides
{chr(10).join(guide_lines)}
"""
    LLMS_TXT.write_text(llms_content, encoding="utf-8")


def main(argv=None) -> int:
    load_dotenv()
    parser = argparse.ArgumentParser(
        description="Publish Notion 'Published' posts to static HTML under blog/ and update sitemap.xml + llms.txt."
    )
    parser.add_argument("--title", default=None, help="Publish a specific post matching this title substring.")
    parser.add_argument("--page-id", default=None, help="Publish a specific Notion page ID.")
    parser.add_argument("--rebuild-index", action="store_true", help="Rebuild blog/index.html, sitemap.xml, and llms.txt from blog/posts.json only.")
    parser.add_argument("--force", action="store_true", help="Force re-publishing even if Notion last_edited_time is unchanged.")
    parser.add_argument("--allow-placeholders", action="store_true", help="Bypass safety check for unfilled bracket placeholders.")
    args = parser.parse_args(argv)

    posts = load_posts_registry()
    if args.rebuild_index:
        rebuild_blog_index(posts)
        rebuild_sitemap(posts)
        rebuild_llms_txt(posts)
        print(f"Rebuilt blog/index.html, sitemap.xml, and llms.txt ({len(posts)} post(s)).")
        return 0

    token = os.environ.get("NOTION_TOKEN", "").strip()
    if not token:
        print("Error: NOTION_TOKEN is missing. Add it to .env first.", file=sys.stderr)
        return 1

    affiliate_url = os.environ.get("NIFTY_AFFILIATE_URL", DEFAULT_NIFTY_AFFILIATE_URL).strip()
    pipeline_db_id = os.environ.get("NOTION_PIPELINE_DB_ID", DEFAULT_PIPELINE_DB_ID).strip()
    media_db_id = os.environ.get("NOTION_MEDIA_DB_ID", DEFAULT_MEDIA_DB_ID).strip()
    media_library = load_media_library(token, media_db_id)

    if args.page_id:
        pages = [notion_request(token, "GET", f"/pages/{args.page_id.strip()}")]
    else:
        filter_obj = {
            "or": [
                {"property": "Status", "select": {"equals": "Ready to Publish"}},
                {"property": "Status", "select": {"equals": "Published"}},
            ]
        }
        pages = query_database(token, pipeline_db_id, filter_obj=filter_obj)
        if args.title:
            needle = args.title.strip().lower()
            pages = [
                p
                for p in pages
                if needle in rich_text_to_plain((p.get("properties", {}).get("Title") or {}).get("title", [])).lower()
            ]

    if not pages:
        print("No matching 'Ready to Publish' or 'Published' Notion posts found.")
        return 0

    existing_by_slug = {p["slug"]: p for p in posts}
    existing_by_page_id = {p["notionPageId"]: p for p in posts if p.get("notionPageId")}
    published_count = 0
    unchanged_count = 0
    today = datetime.date.today().isoformat()

    for page in pages:
        props = page.get("properties", {})
        page_id = page["id"]
        page_edited_at = page.get("last_edited_time") or ""
        title = rich_text_to_plain((props.get("Title") or {}).get("title", [])).strip()
        pillar = ((props.get("Pillar") or {}).get("select") or {}).get("name") or "PickList Direct"
        keyword = rich_text_to_plain((props.get("Target Keyword") or {}).get("rich_text", [])).strip()
        notion_cover_title = rich_text_to_plain((props.get("Cover Title") or {}).get("rich_text", [])).strip()
        current_status = ((props.get("Status") or {}).get("select") or {}).get("name") or ""
        current_deploy_status = rich_text_to_plain((props.get("Deploy Status") or {}).get("rich_text", [])).strip()
        current_publish_url = (props.get("Publish URL") or {}).get("url") or ""
        slug = slugify(title)
        live_url = f"{SITE_ORIGIN}/blog/{slug}"
        out_file = BLOG_DIR / f"{slug}.html"

        existing_entry = existing_by_page_id.get(page_id) or existing_by_slug.get(slug)
        if existing_entry and existing_entry.get("staticManaged"):
            print(f"[static-managed] '{title}' skipped (maintained in {out_file.relative_to(REPO_ROOT)})")
            unchanged_count += 1
            continue

        if should_skip_post(
            existing_entry,
            page_edited_at,
            current_publish_url,
            live_url,
            out_file,
            current_status=current_status,
            force=args.force,
        ):
            print(f"[unchanged] '{title}' (last_edited_time={page_edited_at})")
            unchanged_count += 1
            continue

        blocks = get_block_children(token, page_id)
        body_html, meta_desc, faqs, plain_text = blocks_to_article_html(
            blocks,
            affiliate_url,
            slug=slug,
            download_images=True,
            media_library=media_library,
            notion_token=token,
        )

        unfilled = find_unfilled_placeholders(plain_text)
        if unfilled and not args.allow_placeholders:
            labels = [PLACEHOLDER_LABELS.get(pat, pat) for pat in unfilled]
            blocker_msg = f"Blocked: remove placeholder tag(s) ({', '.join(labels)})"
            print(f"[skip] '{title}' -> {blocker_msg}", file=sys.stderr)
            patch_props = {}
            if current_deploy_status != blocker_msg:
                patch_props["Deploy Status"] = {"rich_text": [{"text": {"content": blocker_msg}}]}
            # Never leave an unbuilt post sitting inside the Published column.
            if current_status == "Published" and not out_file.is_file():
                patch_props["Status"] = {"select": {"name": "Ready to Publish"}}
            if patch_props:
                try:
                    notion_request(token, "PATCH", f"/pages/{page_id}", {"properties": patch_props})
                except NotionPublisherError as exc:
                    print(f"[warn] Could not update Notion blocker status for '{title}': {exc}", file=sys.stderr)
            continue

        if not meta_desc:
            first_para = re.sub(r"<[^>]+>", "", body_html)
            meta_desc = " ".join(first_para.split())[:152].rstrip() + "..."

        final_edited_at = page_edited_at
        live_deploy_msg = "Live on site"
        patch_props = {}
        if current_publish_url != live_url:
            patch_props["Publish URL"] = {"url": live_url}
        if current_status != "Published":
            patch_props["Status"] = {"select": {"name": "Published"}}
        if current_deploy_status != live_deploy_msg:
            patch_props["Deploy Status"] = {"rich_text": [{"text": {"content": live_deploy_msg}}]}
        if patch_props:
            updated_page = notion_request(
                token,
                "PATCH",
                f"/pages/{page_id}",
                {"properties": patch_props},
            )
            final_edited_at = updated_page.get("last_edited_time") or page_edited_at

        first_img_url = extract_first_image_url(body_html)
        card_image = first_img_url[len(SITE_ORIGIN) :] if first_img_url.startswith(SITE_ORIGIN) else first_img_url

        post_entry = {
            "slug": slug,
            "title": title,
            "description": meta_desc,
            "pillar": pillar,
            "keyword": keyword,
            "publishedAt": (existing_entry or {}).get("publishedAt") or today,
            "updatedAt": today,
            "readTime": estimate_read_time(plain_text),
            "image": card_image or DEFAULT_CARD_IMAGE,
            "notionUrl": page.get("url", ""),
            "notionPageId": page_id,
            "notionEditedAt": final_edited_at,
        }
        prev = existing_entry or {}
        for override_key in ("coverTitle", "coverMockup", "coverMockupStyle", "coverGraphic", "coverMode"):
            if prev.get(override_key):
                post_entry[override_key] = prev[override_key]
        if notion_cover_title:
            post_entry["coverTitle"] = notion_cover_title
        post_entry.update(pick_cover_spec(post_entry, body_html))

        page_html = render_article_page(post_entry, body_html, faqs)
        BLOG_DIR.mkdir(parents=True, exist_ok=True)
        out_file.write_text(page_html, encoding="utf-8")

        existing_by_slug[slug] = post_entry
        print(f"[published] {out_file.relative_to(REPO_ROOT)} -> {live_url}")
        published_count += 1

    if published_count > 0 or args.force:
        all_posts = list(existing_by_slug.values())
        save_posts_registry(all_posts)
        rebuild_blog_index(all_posts)
        rebuild_sitemap(all_posts)
        rebuild_llms_txt(all_posts)
        print(f"Done: {published_count} published, {unchanged_count} unchanged, total registry size={len(all_posts)}.")
    else:
        print(f"Done: 0 published, {unchanged_count} unchanged (working tree untouched).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
