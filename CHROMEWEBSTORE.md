# Chrome Web Store Listing — PickList

> Last Updated: 2026-12-27

## Store Listing

**Extension Name** [REQUIRED]
PickList: Order Pick Lists for Depop & Nifty

**Short Name** [RECOMMENDED]
PickList

**Short Description** [REQUIRED]
Pull unshipped Depop & Nifty.ai orders sorted by SKU/bin into printable pick lists, Apple Reminders, or Google Tasks.

**Detailed Description** [REQUIRED]
Stop wasting time walking back and forth between racks, shelves, and bins. PickList gathers your unshipped orders from Depop Selling Hub or your connected Nifty.ai account, sorts them sequentially by physical warehouse SKU or bin location, and sends them straight to printable pick lists, Apple Reminders, or Google Tasks.

Free Forever (Depop Printable Pick Lists):
- Pull unshipped orders directly from your open Depop Selling Hub tab with no account signup or password entry.
- Smart SKU & bin sorting by numeric SKU sequence, bin/rack location (natural alphanumeric sort), or newest sold first.
- Hashtag-safe Depop SKU detection that finds labeled SKUs (SKU 1042, Bin A4, [B-14], or standalone codes above hashtags) while ignoring keyword tags, sizes, measurements, and years.
- Printable pick lists with exact-dimension PDFs for 4x6" thermal labels (portrait or landscape) or standard 8.5x11" sheets, including item photos and zero browser headers or footers.

PickList Pro ($29.99 one-time):
- Everything in Free Depop Printable Pick Lists.
- Native Apple Reminders and Google Tasks sync for both Depop and Nifty.ai so you can check off pulled items from your phone or desktop.
- Multi-channel Nifty.ai order sync with real marketplace order numbers across all connected stores.
- Completed-item memory so pulled orders do not come back on your next sync.
- Configurable weekday auto-sync.

How to Use:
1. Open your Depop Selling Hub sold items tab (depop.com/sellinghub/sold-items/) or sign into Nifty.ai in Chrome.
2. Click the PickList extension icon in your toolbar and pick your source (Depop or Nifty.ai).
3. Click "Print Pull Sheet" for a free Depop printable pick list (4x6" thermal label or 8.5x11" PDF), or unlock PickList Pro to sync directly to Apple Reminders or Google Tasks.

Privacy & Security:
Your sales data stays private. Order parsing, SKU sorting, PDF generation, and reminder syncing happen locally in your browser. No buyer personal information, order history, or marketplace session tokens are sent to external servers.

Support & Feedback:
For setup help, troubleshooting, or feature requests, visit https://www.getpicklist.com/contact or email picklist.help@gmail.com.

**Category** [REQUIRED]
Productivity

**Single Purpose** [REQUIRED]
Syncs unshipped sold items from Depop Selling Hub and Nifty.ai into SKU-sorted printable pick lists, Apple Reminders, or Google Tasks for physical inventory pulling.

**Primary Language** [REQUIRED]
English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | icons/icon128.png |
| Screenshot 1 [REQUIRED] | 1280×800 PNG | ✅ Ready | icons/screenshot-devices-1280x800.png |
| Screenshot 2 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | icons/screenshot-2-1280x800.png |
| Screenshot 3 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | icons/screenshot-3-1280x800.png |
| Depop & 4×6 PDF Screenshot | 1280×800 PNG | ✅ Ready | icons/screenshot-depop-1280x800.png |
| Small Promo Tile [RECOMMENDED] | 440×280 | ⬜ Optional | |

### Screenshot Notes
- **Screenshot 1:** Dual iPhone view showing Apple Reminders Home Screen widget and Google Tasks mobile app pull list (`icons/screenshot-devices-1280x800.png`).
- **Refresh for v1.2.0:** Capture one updated screenshot showing the **Nifty.ai | Depop** toggle with real logos and a **4×6" thermal PDF pull sheet** preview.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `cookies` | permissions | Reads existing session cookies for Nifty.ai and Depop so the user can pull their own unshipped orders without re-entering passwords. |
| `alarms` | permissions | Schedules the optional daily weekday pull list sync without keeping a persistent background tab open. |
| `storage` | permissions | Saves user preferences (source, destination task app, print format, photo toggle, last sync counts) locally on the device. |
| `identity` | permissions | Powers Google Tasks OAuth authentication without exposing client secrets. |
| `tabs` | permissions | Detects open Nifty.ai and Depop Selling Hub tabs and opens the generated pull sheet, setup wizard, and guide pages. |
| `clipboardWrite` | permissions | Allows one-click copying of setup shortcuts and promo codes from the extension UI and onboarding pages. |
| `https://app.nifty.ai/*` | host_permissions | Verifies active login state on the Nifty web app. |
| `https://api.nifty.ai/*` | host_permissions | Retrieves the user's unshipped sold orders from Nifty's orders endpoint. |
| `https://*.nifty.ai/*` | host_permissions | Covers Nifty API/app subdomains used during active order retrieval. |
| `https://www.depop.com/*` | host_permissions | Runs the read-only Selling Hub helper so users can pull their own unshipped Depop orders. |
| `https://depop.com/*` | host_permissions | Covers bare-domain Depop Selling Hub tabs. |
| `https://*.depop.com/*` | host_permissions | Reads the user's own Depop receipts API response (`webapi.depop.com`) and loads item thumbnails onto local printable PDFs. |
| `http://127.0.0.1:8989/*` | host_permissions | Communicates with the optional local macOS Reminders bridge daemon. |
| `http://localhost:8989/*` | host_permissions | Loopback fallback address for the optional local macOS Reminders bridge daemon. |
| `https://tasks.googleapis.com/*` | host_permissions | Creates and updates pull list items via the official Google Tasks API. |
| `https://www.googleapis.com/*` | host_permissions | Queries Google user profile and task list metadata during Google Tasks sync. |
| `https://oauth2.googleapis.com/*` | host_permissions | Exchanges and refreshes Google OAuth tokens. |
| `https://accounts.google.com/*` | host_permissions | Handles Google Tasks OAuth sign-in flow. |
| `https://*.chromiumapp.org/*` | host_permissions | OAuth redirect callback domain for Chrome Identity. |
| `https://*.workers.dev/*` | host_permissions | Cloudflare proxy worker for license verification and Google Tasks OAuth token exchange without client secrets. |

### Content Scripts (`depop.com`)
- `src/depop-bridge-main.js` (`world: "MAIN"`, `document_start`): Read-only passive listener on Depop's own Selling Hub receipts endpoint so the user can retrieve their own unshipped orders using their active session. Never modifies page DOM, prices, listings, or buyer interactions.
- `src/sku-parser.js` + `src/depop-content.js` (`document_idle`): Normalizes unshipped Depop receipts into PickList's SKU-sorted pull list format on user request.

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

All order data, SKU parsing, PDF generation, and checklist syncing run locally inside the user's browser and sync directly to the user's own Apple Reminders or Google Tasks account. No buyer data, order history, or marketplace tokens are collected or transmitted to third-party servers.

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes
- [x] Data is NOT used for advertising or marketing

## Privacy Policy, Terms & Support

**Official Website URL** [REQUIRED]  
`https://www.getpicklist.com`

**Support URL** [RECOMMENDED]  
`https://www.getpicklist.com/contact`

**Privacy Policy URL** [REQUIRED]  
`https://www.getpicklist.com/privacy`

**Terms of Service URL** [RECOMMENDED]  
`https://www.getpicklist.com/terms`

## Distribution

**Visibility**: Public  
**Regions**: All regions  

## Developer Info

**Publisher / Brand Name** [REQUIRED]  
PickList

**Contact Email** [REQUIRED]  
picklist.help@gmail.com

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.0.0 | 2026-11-10 | Initial public store release with automated bridge and descending SKU sorting | Live |
| 1.0.1 | 2026-11-11 | Human-friendly error translation, disk space recovery handling, Nifty prerequisite notices, and partner deal flow | Live |
| 1.2.0 | 2026-12-27 | Free Depop printable pick lists (4x6" thermal & 8.5x11" PDF) with $29.99 one-time PickList Pro for Apple Reminders, Google Tasks & multi-channel Nifty.ai sync; external marketplace order IDs; hashtag-safe SKU auto-detection; expanded auto-send schedule; real brand icons; stale-error auto-clearing; hardened reviewer mode; cleaned Detailed Description for Yellow Argon keyword-spam policy | Resubmitting |
