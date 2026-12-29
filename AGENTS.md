# PickList Workspace Rules

## Blog & Marketing Visuals
- Never use AI image generation or 1x Python Pillow text rendering for UI mockups, flowcharts, or annotated screenshots.
- Build diagrams and banners in HTML/CSS (using real SVG/PNG icons and real screenshots) and capture at **2x Retina** via Headless Chrome (`--force-device-scale-factor=2`, exact RGB PNG output).
- Keep diagram section labels at `>= 16px` CSS (`>= 32px` rendered pixels) using bold title-case text or pill badges rather than tiny all-caps labels that break apart when downscaled.
- Before committing any blog image, visually inspect both the full-resolution PNG and a **680px-wide downscaled preview** (`sips --resampleWidth 680`) to verify text legibility, margins, and zero clipping.

## Privacy & Demo Data Hygiene
- Never include real buyer usernames, real customer order IDs, emails, or real buyer product photos in blog graphics, website cards, mockups, or Notion pages.
- Use synthetic placeholder handles (for example `@buyer_01` to `@buyer_12`) and generic vintage/apparel item descriptions.
- Keep local `picklist-v1.2.0-chrome-web-store/` and `.env` untracked (never run `git add -A`).

## Copy & Chrome Web Store Compliance
- Avoid em dashes (`—`) in user-facing website copy, blog prose, emails, and Notion pages; use commas, colons, or parentheses instead.
- Do not add long comma-separated marketplace or OS brand lists to `CHROMEWEBSTORE.md` or Chrome Web Store descriptions (triggers automated Keyword Spam / `Yellow Argon` rejections).
- When modifying blog publishing workflows in `scripts/publish_blog.py`, preserve the `"staticManaged": true` guard so hand-crafted guides are never overwritten by GitHub Actions.
