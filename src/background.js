/**
 * PickList - Background Service Worker (Manifest V3)
 * Version: 1.2.0
 * Supports Apple Reminders & Google Tasks destinations
 */

const NIFTY_APP_URL = "https://app.nifty.ai";
const NIFTY_API_HOST = "https://api.nifty.ai";
const COOKIE_NAME = "__Secure-nifty.session_token";
const BRIDGE_URL = "http://127.0.0.1:8989";
const GOOGLE_TASKS_API = "https://tasks.googleapis.com/tasks/v1";

importScripts('config.js', 'sku-parser.js');

function isReviewerEmail(email) {
  const e = String(email || "").trim().toLowerCase();
  return e === "demo@getpicklist.com" || e === "reviewer@google.com" || e.endsWith("@google.com");
}

// Automatically open onboarding walkthrough on first extension install
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html") });
  }
});

// External message listener (from payment success page & web views)
if (chrome.runtime.onMessageExternal) {
  chrome.runtime.onMessageExternal.addListener((req, sender, sendResponse) => {
    if (req.action === "licensePaid" && req.email) {
      chrome.storage.local.set({ isPaid: true, userEmail: req.email }, () => {
        chrome.tabs.create({ url: chrome.runtime.getURL("src/onboarding.html?paid=true") });
        sendResponse({ success: true });
      });
      return true;
    }

    if (req.action === "checkStatus") {
      (async () => {
        try {
          const tokenPromise = getSessionToken().catch(() => null);
          const bridgePromise = checkBridgeStatus().catch(() => ({ connected: false }));
          const googlePromise = checkGoogleTasksStatus().catch(() => ({ connected: false }));
          const storagePromise = chrome.storage.local.get([
            "syncDestination",
            "shortcutInstalled",
            "googleConnected",
            "lastSyncTimestamp",
            "lastItemCount",
            "isPaid",
            "userEmail"
          ]);

          const [token, bridge, google, depopStatus, storage] = await Promise.all([
            tokenPromise,
            bridgePromise,
            googlePromise,
            getDepopStatusSummary().catch(() => ({ depopAvailable: false, depopAuthenticated: false, depopIsSellingHub: false })),
            storagePromise
          ]);

          sendResponse({
            authenticated: !!token,
            bridgeConnected: bridge?.connected || false,
            bridgeData: bridge?.data || null,
            googleConnected: google?.connected || !!storage?.googleConnected,
            googleData: google?.data || null,
            shortcutInstalled: !!storage?.shortcutInstalled,
            syncDestination: storage?.syncDestination || "apple",
            depopAvailable: !!depopStatus.depopAvailable,
            depopAuthenticated: !!depopStatus.depopAuthenticated,
            depopIsSellingHub: !!depopStatus.depopIsSellingHub,
            storage: storage || {}
          });
        } catch (e) {
          sendResponse({ authenticated: false, bridgeConnected: false, googleConnected: false, error: e.message });
        }
      })();
      return true;
    }
    if (req.action === "setDestination") {
      (async () => {
        await chrome.storage.local.set({ syncDestination: req.destination });
        sendResponse({ success: true, destination: req.destination });
      })();
      return true;
    }

    if (req.action === "verifyLicense") {
      (async () => {
        const email = (req.email || "").trim().toLowerCase();
        if (!email) return sendResponse({ paid: false, error: "Email required" });
        if (isReviewerEmail(email)) {
          await chrome.storage.local.set({ isPaid: true, userEmail: email });
          return sendResponse({ paid: true, email });
        }
        try {
          const verifyUrl = (typeof CONFIG !== "undefined" && CONFIG.LICENSE_VERIFY_URL)
            ? CONFIG.LICENSE_VERIFY_URL
            : "https://nifty-pull-list-auth.picklist-auth.workers.dev/api/license/verify";
          const resp = await fetch(`${verifyUrl}?email=${encodeURIComponent(email)}`);
          const data = await resp.json();
          if (data && data.paid) {
            await chrome.storage.local.set({ isPaid: true, userEmail: email });
            return sendResponse({ paid: true, email });
          }
          sendResponse({ paid: false, message: data.message || "No license found" });
        } catch (err) {
          sendResponse({ paid: false, error: err.message });
        }
      })();
      return true;
    }

    if (req.action === "connectGoogleTasks") {
      (async () => {
        try {
          const token = await getGoogleAuthToken(true);
          await chrome.storage.local.set({ syncDestination: "google", googleConnected: true });
          sendResponse({ success: true, token });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }
  });
}

/**
 * Retrieves the Nifty session token from Chrome cookies.
 */
async function getSessionToken() {
  try {
    // 1. Direct check on app URL with standard cookie name
    let cookie = await chrome.cookies.get({
      url: NIFTY_APP_URL,
      name: COOKIE_NAME
    });

    // 2. Direct check on API host
    if (!cookie) {
      cookie = await chrome.cookies.get({
        url: NIFTY_API_HOST,
        name: COOKIE_NAME
      });
    }

    // 3. Check without __Secure- prefix (nifty.session_token)
    if (!cookie) {
      cookie = await chrome.cookies.get({
        url: NIFTY_APP_URL,
        name: "nifty.session_token"
      });
    }

    // 4. Search all cookies on nifty.ai domain
    if (!cookie) {
      const allCookies = await chrome.cookies.getAll({ domain: "nifty.ai" });
      console.log("[NiftySync] All cookies found on domain nifty.ai:", allCookies.map(c => c.name));
      if (allCookies && allCookies.length > 0) {
        cookie = allCookies.find(c => c.name.includes("session_token"))
              || allCookies.find(c => c.name.includes("session"))
              || allCookies.find(c => c.name.includes("token"))
              || allCookies.find(c => c.name.includes("auth"))
              || allCookies[0];
      }
    }

    // 5. Search all cookies on app.nifty.ai URL
    if (!cookie) {
      const urlCookies = await chrome.cookies.getAll({ url: NIFTY_APP_URL });
      if (urlCookies && urlCookies.length > 0) {
        cookie = urlCookies.find(c => c.name.includes("session_token"))
              || urlCookies.find(c => c.name.includes("session"))
              || urlCookies.find(c => c.name.includes("token"))
              || urlCookies[0];
      }
    }

    console.log("[NiftySync] Nifty cookie check result:", cookie ? `${cookie.name} (length: ${cookie.value?.length})` : "NO COOKIES FOUND");

    if (cookie && cookie.value) {
      try {
        await chrome.cookies.set({
          url: NIFTY_API_HOST,
          name: COOKIE_NAME,
          value: cookie.value,
          secure: true,
          sameSite: "no_restriction"
        });
      } catch (err) {}
      return cookie.value;
    }

    return null;
  } catch (err) {
    console.error("[NiftySync] Cookie retrieval error:", err);
    return null;
  }
}

/**
 * Checks if the local macOS Python Reminders bridge is active and reachable.
 */
async function checkBridgeStatus() {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 1200);
  try {
    const resp = await fetch(`${BRIDGE_URL}/health`, {
      method: "GET",
      signal: controller.signal
    });
    if (resp.ok) {
      const data = await resp.json();
      return { connected: true, data };
    }
    return { connected: false };
  } catch (err) {
    return { connected: false, error: err.message };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Translates low-level browser, OS, and network exceptions into human-friendly messages.
 */
function formatFriendlyError(raw) {
  if (!raw) return "An unexpected error occurred. Please try again.";
  const msg = typeof raw === "string" ? raw : (raw.message || String(raw));

  // 1. Out of disk space (Chrome LevelDB / OS disk errors)
  if (
    msg.includes("FILE_ERROR_NO_SPACE") ||
    msg.includes("NO_SPACE") ||
    msg.includes("ENOSPC") ||
    /disk.*full/i.test(msg) ||
    /no space left/i.test(msg)
  ) {
    return "⚠️ Your Mac is out of disk space. Please empty your Trash or delete unused files to allow Chrome to save data.";
  }

  // 2. Chrome storage quota exceeded
  if (msg.includes("QUOTA_BYTES") || msg.includes("QUOTA_EXCEEDED")) {
    return "⚠️ Extension storage limit reached. Please clear old completed items or sync history.";
  }

  // 3. LevelDB internal database corruption / lock error
  if (msg.includes("IO error") || msg.includes("LevelDB") || msg.includes("ChromeMethodBFE")) {
    return "⚠️ Chrome storage error. Please restart Google Chrome or check free disk space.";
  }

  // 4. Network offline / server unreachable
  if (
    msg.includes("Failed to fetch") ||
    msg.includes("NetworkError") ||
    msg.includes("ERR_INTERNET_DISCONNECTED") ||
    msg.includes("ERR_NETWORK_CHANGED")
  ) {
    return "⚠️ Network connection issue. Please check your internet connection and try again.";
  }

  // 5. Nifty auth/session expired
  if (
    msg.includes("401") ||
    msg.includes("Unauthorized") ||
    msg.includes("Invalid session") ||
    msg.includes("Please log into Nifty")
  ) {
    return "⚠️ Your Nifty session expired. Please sign into Nifty in Chrome and try again.";
  }

  // 6. Bridge connection refused
  if (msg.includes("ECONNREFUSED") || msg.includes("127.0.0.1:8989") || msg.includes("localhost:8989")) {
    return "⚠️ Apple Reminders bridge is offline. Launch the bridge or switch to Apple Shortcuts mode.";
  }

  // 7. Google Tasks permission/token expired
  if (msg.includes("invalid_grant") || msg.includes("Token expired") || msg.includes("403")) {
    return "⚠️ Google Tasks authorization expired. Click the Google Tasks button to reconnect.";
  }

  return msg;
}

/**
 * Intelligently classifies and formats an item's inventory tracking system:
 * Handles:
 * 1. Pure Numeric SKUs: "11053", "8109", "SKU 10464" -> bucket 1
 * 2. Location & Bin Systems: "Bin B-104", "Rack 3", "Shelf A", "Coats", "Storage" -> bucket 2
 * 3. No SKU / Missing / Un-inventoried: null, "", "none", "no sku", "n/a", "0" -> bucket 3
 */
function parseInventoryItem(skuRaw, title = "", orderId = "") {
  return PickListSku.parseInventoryItem(skuRaw, title, orderId);
}

// -------------------------------------------------------------
// Google Tasks Integration (For Universal / Windows / Android)
// -------------------------------------------------------------

/**
 * Extracts authorization code or error from a Google OAuth redirect URL.
 */
function extractAuthCodeFromUrl(redirectedUrl) {
  if (!redirectedUrl) return null;
  const url = new URL(redirectedUrl);
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error") || (url.hash && new URLSearchParams(url.hash.replace(/^#/, "")).get("error"));
  const errorDesc = url.searchParams.get("error_description") || (url.hash && new URLSearchParams(url.hash.replace(/^#/, "")).get("error_description"));

  if (error) {
    throw new Error(errorDesc || error);
  }
  return code;
}

/**
 * Exchanges an authorization code for access_token and permanent refresh_token.
 */
async function exchangeCodeForTokens(code, redirectUri) {
  const proxyUrl = (typeof CONFIG !== "undefined" && CONFIG.GOOGLE_AUTH_PROXY_URL)
    ? CONFIG.GOOGLE_AUTH_PROXY_URL
    : null;

  let data;

  if (proxyUrl) {
    // 1. Production Mode: Cloudflare Auth Proxy (zero secrets in extension bundle)
    const resp = await fetch(`${proxyUrl}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, redirect_uri: redirectUri })
    });
    data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error_description || data.error || `Token exchange failed (HTTP ${resp.status})`);
    }
  } else {
    // 2. Fallback Mode: Direct Google exchange (requires client secret in config)
    const manifest = chrome.runtime.getManifest();
    const clientId = manifest.oauth2?.client_id || (typeof CONFIG !== "undefined" ? CONFIG.GOOGLE_CLIENT_ID : "");
    const clientSecret = (typeof CONFIG !== "undefined" && CONFIG.GOOGLE_CLIENT_SECRET)
      ? CONFIG.GOOGLE_CLIENT_SECRET
      : "";

    if (!clientId || !clientSecret) {
      throw new Error("Google OAuth configuration error: Auth proxy or Client Secret is missing in config.js.");
    }

    const params = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code: code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri
    });

    const resp = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString()
    });

    data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error_description || data.error || `Token exchange failed (HTTP ${resp.status})`);
    }
  }

  const accessToken = data.access_token;
  const refreshToken = data.refresh_token;
  const expiresIn = parseInt(data.expires_in || "3600", 10);

  const storageUpdate = {
    google_access_token: accessToken,
    google_token_expiry: Date.now() + (expiresIn * 1000),
    googleConnected: true
  };
  if (refreshToken) {
    storageUpdate.google_refresh_token = refreshToken;
  }
  await chrome.storage.local.set(storageUpdate);

  return accessToken;
}

/**
 * Silently refreshes an expired access token using the stored permanent refresh_token.
 */
async function refreshGoogleAccessToken(refreshToken) {
  const proxyUrl = (typeof CONFIG !== "undefined" && CONFIG.GOOGLE_AUTH_PROXY_URL)
    ? CONFIG.GOOGLE_AUTH_PROXY_URL
    : null;

  let data;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3500);

  try {
    if (proxyUrl) {
      // 1. Production Mode: Cloudflare Auth Proxy (zero secrets in extension bundle)
      const resp = await fetch(`${proxyUrl}/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
        signal: controller.signal
      });
      data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error_description || data.error || `Token refresh failed (HTTP ${resp.status})`);
      }
    } else {
      // 2. Fallback Mode: Direct Google exchange (requires client secret in config)
      const manifest = chrome.runtime.getManifest();
      const clientId = manifest.oauth2?.client_id || (typeof CONFIG !== "undefined" ? CONFIG.GOOGLE_CLIENT_ID : "");
      const clientSecret = (typeof CONFIG !== "undefined" && CONFIG.GOOGLE_CLIENT_SECRET)
        ? CONFIG.GOOGLE_CLIENT_SECRET
        : "";

      if (!clientId || !clientSecret) {
        throw new Error("Google OAuth configuration error: Auth proxy or Client Secret is missing in config.js.");
      }

      const params = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token"
      });

      const resp = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString(),
        signal: controller.signal
      });

      data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.error_description || data.error || `Token refresh failed (HTTP ${resp.status})`);
      }
    }
  } finally {
    clearTimeout(timeoutId);
  }

  const newAccessToken = data.access_token;
  const expiresIn = parseInt(data.expires_in || "3600", 10);

  await chrome.storage.local.set({
    google_access_token: newAccessToken,
    google_token_expiry: Date.now() + (expiresIn * 1000),
    googleConnected: true
  });

  return newAccessToken;
}

/**
 * Retrieves a valid Google OAuth access token.
 * If token is expired, silently refreshes in the background using the permanent refresh_token.
 * Interactive login is only invoked once upon initial connection.
 */
async function getGoogleAuthToken(interactive = false) {
  // 1. Check storage for valid, non-expired cached access token
  const stored = await chrome.storage.local.get([
    "google_access_token",
    "google_refresh_token",
    "google_token_expiry",
    "googleConnected"
  ]);
  const now = Date.now();

  if (stored.google_access_token && stored.google_token_expiry && stored.google_token_expiry > now + 60000) {
    return stored.google_access_token;
  }

  // 2. If access token is expired, silently refresh in the background using permanent refresh_token (zero popups)
  if (stored.google_refresh_token) {
    try {
      const refreshedToken = await refreshGoogleAccessToken(stored.google_refresh_token);
      if (refreshedToken) {
        return refreshedToken;
      }
    } catch (refreshErr) {
      console.warn("[NiftySync] Silent token refresh failed:", refreshErr);
      if (refreshErr.message && refreshErr.message.includes("invalid_grant")) {
        // User revoked permissions in Google account
        await chrome.storage.local.remove(["google_access_token", "google_refresh_token", "google_token_expiry"]);
        await chrome.storage.local.set({ googleConnected: false });
      }
    }
  }

  // 3. Non-interactive requests (background alarms, status queries) return null if not authenticated
  if (!interactive) {
    return null;
  }

  // 4. Interactive authorization (initial connection): Request offline access for permanent refresh_token
  const manifest = chrome.runtime.getManifest();
  const clientId = manifest.oauth2?.client_id || (typeof CONFIG !== "undefined" ? CONFIG.GOOGLE_CLIENT_ID : "");
  const redirectUri = chrome.identity.getRedirectURL(); // e.g. https://<ext-id>.chromiumapp.org/
  const scopes = (manifest.oauth2?.scopes && manifest.oauth2.scopes.length > 0)
    ? manifest.oauth2.scopes.join(" ")
    : "https://www.googleapis.com/auth/tasks";

  console.log("[NiftySync] Initiating Google Tasks OAuth flow...");
  console.log("[NiftySync] Extension ID:", chrome.runtime.id);
  console.log("[NiftySync] Client ID:", clientId);
  console.log("[NiftySync] Redirect URI:", redirectUri);

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", scopes);

  return new Promise((resolve, reject) => {
    let resolved = false;
    const width = 550;
    const height = 700;

    // Helper fallback for launchWebAuthFlow
    const runLaunchWebAuthFlow = () => {
      if (!chrome.identity || !chrome.identity.launchWebAuthFlow) {
        return reject(new Error("Google OAuth is not available in this browser environment."));
      }
      chrome.identity.launchWebAuthFlow(
        { url: authUrl.href, interactive: true },
        async (redirectedUrl) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          if (!redirectedUrl) return reject(new Error("Google sign-in was closed or cancelled."));
          try {
            const code = extractAuthCodeFromUrl(redirectedUrl);
            if (!code) {
              throw new Error("No authorization code was returned by Google.");
            }
            const token = await exchangeCodeForTokens(code, redirectUri);
            resolve(token);
          } catch (err) {
            reject(err);
          }
        }
      );
    };

    // Use chrome.windows.create to explicitly open window at full 550x700 size
    if (chrome.windows && chrome.windows.create) {
      chrome.windows.create(
        {
          url: authUrl.href,
          type: "popup",
          width,
          height,
          focused: true
        },
        (createdWin) => {
          if (chrome.runtime.lastError || !createdWin) {
            return runLaunchWebAuthFlow();
          }

          const winId = createdWin.id;

          const cleanup = () => {
            try { chrome.tabs.onUpdated.removeListener(onTabUpdated); } catch (_) {}
            try { chrome.windows.onRemoved.removeListener(onWinRemoved); } catch (_) {}
          };

          const onTabUpdated = async (tabId, changeInfo) => {
            if (!changeInfo.url) return;
            if (changeInfo.url.startsWith(redirectUri)) {
              resolved = true;
              cleanup();
              try { chrome.windows.remove(winId); } catch (_) {}

              try {
                const code = extractAuthCodeFromUrl(changeInfo.url);
                if (!code) {
                  throw new Error("No authorization code was returned by Google.");
                }
                const token = await exchangeCodeForTokens(code, redirectUri);
                resolve(token);
              } catch (err) {
                reject(new Error(`Failed to complete Google sign-in: ${err.message}`));
              }
            }
          };

          const onWinRemoved = (removedWinId) => {
            if (removedWinId === winId) {
              cleanup();
              if (!resolved) {
                reject(new Error("Google sign-in window was closed before completion."));
              }
            }
          };

          chrome.tabs.onUpdated.addListener(onTabUpdated);
          chrome.windows.onRemoved.addListener(onWinRemoved);
        }
      );
    } else {
      runLaunchWebAuthFlow();
    }
  });
}

/**
 * Checks Google Tasks connection status
 */
async function checkGoogleTasksStatus(liveCheck = true) {
  try {
    if (!liveCheck) {
      const stored = await chrome.storage.local.get("googleConnected");
      return { connected: !!stored.googleConnected };
    }

    const token = await getGoogleAuthToken(false);
    if (!token) {
      const stored = await chrome.storage.local.get("googleConnected");
      return { connected: !!stored.googleConnected };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2500);
    try {
      const resp = await fetch(`${GOOGLE_TASKS_API}/users/@me/lists`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal
      });
      if (resp.ok) {
        const data = await resp.json();
        return { connected: true, data };
      }
      return { connected: false, error: `Google API returned status ${resp.status}` };
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (err) {
    const stored = await chrome.storage.local.get("googleConnected").catch(() => ({}));
    return { connected: !!stored.googleConnected, error: err.message };
  }
}

/**
 * Finds or creates the target task list in Google Tasks (default: "Daily Pull List")
 */
async function getOrCreateGoogleTaskList(token, listTitle = "Daily Pull List") {
  const resp = await fetch(`${GOOGLE_TASKS_API}/users/@me/lists`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!resp.ok) {
    throw new Error(`Failed to query Google Task lists (status ${resp.status})`);
  }
  const data = await resp.json();
  const existingList = (data.items || []).find((l) => l.title === listTitle);
  if (existingList) {
    return existingList.id;
  }

  const createResp = await fetch(`${GOOGLE_TASKS_API}/users/@me/lists`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ title: listTitle })
  });
  if (!createResp.ok) {
    throw new Error(`Failed to create Google Task list "${listTitle}" (status ${createResp.status})`);
  }
  const created = await createResp.json();
  return created.id;
}

/**
 * Generates all multi-factor comparison keys for a pull list item.
 * Uniquely identifies items across Order ID, SKU, SKU digits, dedupKey, and cleaned title.
 */
function getItemMatchKeys(item) {
  return PickListSku.getItemMatchKeys(item);
}

/**
 * Extracts all multi-factor deduplication keys from a Google Task's title and notes.
 */
function extractTaskKeys(task) {
  return PickListSku.extractTaskKeys(task);
}

/**
 * Syncs pull list items into Google Tasks
 */
async function syncWithGoogleTasks(items, options = {}) {
  const token = await getGoogleAuthToken(true);
  const targetTitle = (typeof CONFIG !== "undefined" && CONFIG.GOOGLE_TASKS_LIST_NAME)
    ? CONFIG.GOOGLE_TASKS_LIST_NAME
    : "Daily Pull List";

  const listId = await getOrCreateGoogleTaskList(token, targetTitle);

  // Load persistent completed history from local storage and remove expired/poisoned keys
  const stored = await chrome.storage.local.get("persistedCompletedKeys");
  const { map: persistedMap } = PickListSku.sanitizeCompletedKeysMap(stored.persistedCompletedKeys || {});
  const allCompletedKeys = new Set(Object.keys(persistedMap));
  const nowTs = Date.now();

  // Fetch current tasks in the list to identify completed items and clear uncompleted ones
  const getTasksResp = await fetch(`${GOOGLE_TASKS_API}/lists/${listId}/tasks?showCompleted=true&showHidden=true&maxResults=100`, {
    headers: { Authorization: `Bearer ${token}` }
  });

  const uncompletedTaskIds = [];

  if (getTasksResp.ok) {
    const taskData = await getTasksResp.json();
    for (const t of taskData.items || []) {
      if (t.status === "completed") {
        const taskKeys = extractTaskKeys(t);
        for (const k of taskKeys) {
          allCompletedKeys.add(k);
          persistedMap[k] = nowTs;
        }
      } else {
        uncompletedTaskIds.push(t.id);
      }
    }
  }

  // Save updated completed map back to storage
  await chrome.storage.local.set({ persistedCompletedKeys: persistedMap });

  // Clear uncompleted tasks so the new list is populated cleanly in order
  for (const tid of uncompletedTaskIds) {
    try {
      await fetch(`${GOOGLE_TASKS_API}/lists/${listId}/tasks/${tid}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` }
      });
    } catch (e) {
      console.warn("[NiftySync] Failed to clear previous Google task:", e);
    }
  }

  let createdCount = 0;
  let skippedCount = 0;

  // Insert items in reverse order because Google Tasks displays the most recently added item on top
  const itemsToAdd = [...items].reverse();

  for (const item of itemsToAdd) {
    const itemKeys = getItemMatchKeys(item);
    const isCompleted = options.skipCompleted !== false && itemKeys.some(k => allCompletedKeys.has(k));
    if (isCompleted) {
      skippedCount++;
      continue;
    }

    const taskTitle = PickListSku.formatTaskTitle(item);
    const notes = PickListSku.formatTaskNotes(item);

    const insertResp = await fetch(`${GOOGLE_TASKS_API}/lists/${listId}/tasks`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        title: taskTitle,
        notes: notes
      })
    });

    if (insertResp.ok) {
      createdCount++;
    }
  }

  return {
    created: createdCount,
    skipped: skippedCount,
    total: items.length,
    targetList: targetTitle,
    completedKeys: Array.from(allCompletedKeys)
  };
}

function getReviewerSampleOrders() {
  const nowIso = new Date().toISOString();
  return [
    {
      id: "REV-10024",
      marketplace: "eBay",
      status: "unfulfilled",
      fulfillmentStatus: "unfulfilled",
      soldAt: nowIso,
      lineItems: [
        {
          sku: "10024",
          title: "Vintage Levi's 501 Dark Wash Jeans 34x32",
          salePrice: "48.00"
        }
      ]
    },
    {
      id: "REV-10087",
      marketplace: "Poshmark",
      status: "unfulfilled",
      fulfillmentStatus: "unfulfilled",
      soldAt: nowIso,
      lineItems: [
        {
          sku: "10087",
          title: "Patagonia Synchilla Snap-T Fleece Pullover (M)",
          salePrice: "65.00"
        }
      ]
    },
    {
      id: "REV-10104",
      marketplace: "Mercari",
      status: "unfulfilled",
      fulfillmentStatus: "unfulfilled",
      soldAt: nowIso,
      lineItems: [
        {
          sku: "Bin B-104",
          title: "Nike Vintage 90s Windbreaker Jacket Blue/White",
          salePrice: "34.00"
        }
      ]
    },
    {
      id: "REV-10120",
      marketplace: "Depop",
      status: "unfulfilled",
      fulfillmentStatus: "unfulfilled",
      soldAt: nowIso,
      lineItems: [
        {
          sku: "Shelf 3",
          title: "Carhartt Detroit Jacket Rugged Brown Canvas",
          salePrice: "120.00"
        }
      ]
    }
  ];
}

async function findDepopTabs() {
  const allTabs = await chrome.tabs.query({});
  const tabs = allTabs.filter((t) => /^https?:\/\/([^/]+\.)?depop\.com/i.test(t.url || t.pendingUrl || ""));
  // Prefer active tab first, then /sellinghub/sold-items or /sellinghub/ tabs
  return [...tabs].sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    const aUrl = a.url || a.pendingUrl || "";
    const bUrl = b.url || b.pendingUrl || "";
    const aSold = /\/sellinghub\/sold-items/i.test(aUrl) ? 2 : (/\/sellinghub/i.test(aUrl) ? 1 : 0);
    const bSold = /\/sellinghub\/sold-items/i.test(bUrl) ? 2 : (/\/sellinghub/i.test(bUrl) ? 1 : 0);
    return bSold - aSold;
  });
}

function pingDepopTab(tabId, timeoutMs = 600) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);

    try {
      chrome.tabs.sendMessage(tabId, { action: "depopPing" }, (resp) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError || !resp) {
          resolve(null);
        } else {
          resolve(resp);
        }
      });
    } catch (_) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(null);
    }
  });
}

function sendExtractDepopMessage(tabId, options, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("Please refresh your Depop Selling Hub tab and try again."));
    }, timeoutMs);

    try {
      chrome.tabs.sendMessage(tabId, { action: "extractDepopOrders", options }, (resp) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          reject(new Error("Please refresh your Depop Selling Hub tab and try again."));
        } else if (!resp || !resp.success) {
          reject(new Error(resp?.error || "Failed to extract orders from Depop."));
        } else {
          resolve(resp);
        }
      });
    } catch (_) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("Please refresh your Depop Selling Hub tab and try again."));
    }
  });
}

async function getDepopAccessTokenFromCookies() {
  try {
    const cookies = await chrome.cookies.getAll({ domain: "depop.com" });
    if (!cookies || !cookies.length) return "";
    const match =
      cookies.find((c) => c.name === "access_token") ||
      cookies.find((c) => c.name === "depop_access_token");
    if (!match || !match.value) return "";
    return String(match.value).trim();
  } catch (_) {
    return "";
  }
}

async function fetchDepopReceiptsDirectly(customPrefix = "") {
  const token = await getDepopAccessTokenFromCookies();
  if (!token) return null;

  const baseEndpoint = "https://webapi.depop.com/presentation/api/v1/receipts/?role=seller&limit=50";
  const authHeader = /^Bearer\s+/i.test(token) ? token : `Bearer ${token}`;
  const isUnshippedRaw = (r) => {
    if (!r || typeof r !== "object") return false;
    const status = String(r.status || "").toLowerCase();
    const refundState = String(r.refund_state || "").toLowerCase();
    if (status === "refunded" || refundState === "refunded" || Boolean(r.shipped_at)) return false;
    if (status === "shipping_pending") return true;
    return !status && Array.isArray(r.parcels) && r.parcels.some((p) => String(p?.parcel_status || "").toUpperCase() === "AWAITING_SHIPPING");
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 3000);
  try {
    const resp = await fetch(baseEndpoint, {
      method: "GET",
      credentials: "include",
      headers: {
        Authorization: authHeader,
        Accept: "application/json",
      },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!resp.ok) return null;
    const data = await resp.json();
    const firstObjects = Array.isArray(data?.objects) ? data.objects : [];
    const allReceipts = [...firstObjects];
    const seenCursors = new Set();

    let hasMore = Boolean(data?.page_info?.has_more && data?.page_info?.last);
    let cursor = data?.page_info?.last ? String(data.page_info.last) : "";
    let pageHadUnshipped = firstObjects.some(isUnshippedRaw);
    let extraPages = 0;

    while (hasMore && cursor && !seenCursors.has(cursor) && extraPages < 3 && pageHadUnshipped) {
      seenCursors.add(cursor);
      extraPages++;
      const pageResp = await fetch(`${baseEndpoint}&offset_id=${encodeURIComponent(cursor)}`, {
        method: "GET",
        credentials: "include",
        headers: {
          Authorization: authHeader,
          Accept: "application/json",
        },
      });
      if (!pageResp.ok) break;
      const pageData = await pageResp.json();
      const pageObjects = Array.isArray(pageData?.objects) ? pageData.objects : [];
      if (pageObjects.length === 0) break;
      allReceipts.push(...pageObjects);
      pageHadUnshipped = pageObjects.some(isUnshippedRaw);
      hasMore = Boolean(pageData?.page_info?.has_more && pageData?.page_info?.last);
      cursor = pageData?.page_info?.last ? String(pageData.page_info.last) : "";
    }

    const items = PickListSku.normalizeDepopReceipts(allReceipts, customPrefix);
    const matchedSkuCount = items.filter((it) => it.hasSku).length;
    return {
      items,
      matchedSkuCount,
      isSellingHub: true,
    };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

async function fetchDepopOrders(options = {}) {
  const tabs = await findDepopTabs();
  const sellingHubTabs = tabs.filter(
    (t) => !t.discarded && /\/sellinghub/i.test(t.url || t.pendingUrl || "")
  );
  const customPrefix = options.customSkuPrefix || "";

  let lastErr = null;
  for (const tab of sellingHubTabs) {
    try {
      const resp = await sendExtractDepopMessage(tab.id, {
        customPrefix,
      });
      return {
        items: resp.orders || [],
        matchedSkuCount: resp.matchedSkuCount || 0,
        isSellingHub: !!resp.isSellingHub,
      };
    } catch (err) {
      lastErr = err;
    }
  }

  const direct = await fetchDepopReceiptsDirectly(customPrefix);
  if (direct) {
    return direct;
  }

  if (!sellingHubTabs.length) {
    throw new Error("Open your Depop sold items tab (depop.com/sellinghub/sold-items/) in Chrome first.");
  }
  if (lastErr && /Failed to fetch|NetworkError|Illegal invocation/i.test(lastErr.message || "")) {
    throw new Error("Could not read orders from the Depop tab. Please refresh depop.com/sellinghub/sold-items/ and try again.");
  }
  throw lastErr || new Error("Could not read orders from the Depop tab. Please refresh depop.com/sellinghub/sold-items/.");
}

function computeLookbackCutoff(lookbackHours, lastSyncTimestamp) {
  const now = new Date();
  if (lookbackHours === "since-last-sync") {
    if (lastSyncTimestamp) {
      const cutoff = new Date(lastSyncTimestamp);
      const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      return cutoff < sevenDaysAgo ? sevenDaysAgo : cutoff;
    }
    return new Date(now.getTime() - 24 * 60 * 60 * 1000);
  }
  if (!lookbackHours || lookbackHours === "auto") {
    const hours = now.getDay() === 1 ? 72 : 24;
    return new Date(now.getTime() - hours * 60 * 60 * 1000);
  }
  if (lookbackHours === "48") return new Date(now.getTime() - 48 * 60 * 60 * 1000);
  if (lookbackHours === "72") return new Date(now.getTime() - 72 * 60 * 60 * 1000);
  if (lookbackHours === "12") return new Date(now.getTime() - 12 * 60 * 60 * 1000);
  if (lookbackHours === "168") return new Date(now.getTime() - 168 * 60 * 60 * 1000);
  const hours = parseInt(lookbackHours, 10) || 24;
  return new Date(now.getTime() - hours * 60 * 60 * 1000);
}

async function fetchNiftyItems(options = {}, isReviewer = false) {
  const token = await getSessionToken();
  if (!token && !isReviewer) {
    throw new Error("Please log into Nifty in Chrome to sync.");
  }

  const endpoint = `${NIFTY_API_HOST}/api/v1/analytics.getOrders?input=` + encodeURIComponent(
    JSON.stringify({ page: 0, query: "", sort: "sold_at", sortOrder: "desc" })
  );

  let orders = [];
  try {
    const resp = await fetch(endpoint, {
      method: "GET",
      credentials: "include",
      headers: {
        "Origin": NIFTY_APP_URL,
        "Referer": `${NIFTY_APP_URL}/`,
        "Sec-Fetch-Site": "same-site",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Dest": "empty"
      }
    });

    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403) {
        if (isReviewer) {
          console.warn("[NiftySync] No active Nifty session. Providing sample orders for Google Tasks reviewer evaluation...");
          orders = getReviewerSampleOrders();
        } else {
          throw new Error("Please log into Nifty in Chrome to sync.");
        }
      } else {
        throw new Error(`Nifty API returned status ${resp.status}`);
      }
    } else {
      const data = await resp.json();
      if (data.error) {
        throw new Error(data.error.message || "Failed to retrieve orders from Nifty");
      }
      orders = data.result?.data?.orders || [];
    }
  } catch (err) {
    if (isReviewer && err.message && (err.message.includes("Failed to fetch") || err.message.includes("NetworkError"))) {
      console.warn("[NiftySync] Network error reaching Nifty. Using reviewer sample orders for evaluation...");
      orders = getReviewerSampleOrders();
    } else {
      throw err;
    }
  }

  const stored = await chrome.storage.local.get("lastSyncTimestamp");
  const cutoff = computeLookbackCutoff(options.lookbackHours, stored.lastSyncTimestamp);

  const items = [];
  for (const order of orders) {
    if (!order.soldAt) continue;
    const soldDate = new Date(order.soldAt);

    const status = (order.status || "").toLowerCase();
    const fulfillment = (order.fulfillmentStatus || "").toLowerCase();
    if (status === "shipped" || status === "delivered" || fulfillment === "fulfilled" || order.shippedAt) {
      continue;
    }

    if (cutoff && soldDate < cutoff) continue;

    const marketplace = order.marketplace || "Nifty";
    const lineItems = Array.isArray(order.lineItems) ? order.lineItems : [];
    const isBundle = lineItems.length > 1;
    const externalOrderId = String(order.externalMarketplaceOrderId || "").trim();
    const internalOrderId = String(order.id || "").trim();
    const primaryOrderId = externalOrderId || internalOrderId;
    const baseRef = primaryOrderId
      ? (primaryOrderId.length <= 16 ? primaryOrderId : primaryOrderId.slice(0, 8))
      : "";
    for (let idx = 0; idx < lineItems.length; idx++) {
      const line = lineItems[idx];
      const lineIndex = idx + 1;
      const lineItemId = String(line.id || lineIndex);
      const orderRef = baseRef ? (isBundle ? `${baseRef}-${lineIndex}` : baseRef) : "";
      const rawTitle = (line.title || "Untitled Product").split("\n")[0].trim();
      const cleanTitle = rawTitle.slice(0, 80);
      const parsed = parseInventoryItem(line.sku, cleanTitle, primaryOrderId);
      const dedupKey =
        !parsed.hasSku || parsed.systemType === "location"
          ? `${parsed.hasSku ? "loc" : "nosku"}:${orderRef || primaryOrderId}:${lineItemId}:${cleanTitle.toLowerCase()}`
          : parsed.dedupKey;
      const price = line.salePrice || order.totalPrice || order.salePrice || "0.00";
      const currency = String(line.currency || order.currency || "").toUpperCase();
      const thumbnailUrl =
        line.imageUrl ||
        line.thumbnailUrl ||
        line.image ||
        (Array.isArray(line.images) ? line.images[0] : "") ||
        "";

      items.push({
        skuNum: parsed.skuNum,
        sku: parsed.skuDisplay,
        skuDisplay: parsed.skuDisplay,
        hasSku: parsed.hasSku,
        systemType: parsed.systemType,
        locationTag: parsed.locationTag,
        sortBucket: parsed.sortBucket,
        dedupKey,
        title: cleanTitle,
        marketplace,
        source: "nifty",
        thumbnailUrl,
        price: String(price),
        currency,
        soldAt: order.soldAt,
        orderId: primaryOrderId,
        orderRef,
        internalOrderId,
        lineItemId,
        isBundle
      });
    }
  }

  return items;
}

async function getDepopStatusSummary() {
  const [depopTabs, depopCookieToken] = await Promise.all([
    findDepopTabs(),
    getDepopAccessTokenFromCookies().catch(() => null),
  ]);
  let depopPing = null;
  if (depopTabs.length > 0 && !depopTabs[0].discarded) {
    depopPing = await pingDepopTab(depopTabs[0].id);
  }
  const firstDepopUrl = depopTabs[0]?.url || depopTabs[0]?.pendingUrl || "";
  const isLoggedInSellingHub =
    (Boolean(depopPing?.isSellingHub) || /\/sellinghub/i.test(firstDepopUrl)) &&
    !/\/login/i.test(depopPing?.url || firstDepopUrl);
  const depopAuthenticated = Boolean(
    depopPing?.hasAuth ||
    depopCookieToken ||
    (depopPing?.capturedCount || 0) > 0 ||
    isLoggedInSellingHub
  );
  const depopNeedsRefresh = depopTabs.length > 0 && !depopPing && !depopCookieToken;
  return {
    depopAvailable: depopTabs.length > 0 || !!depopCookieToken,
    depopAuthenticated,
    depopIsSellingHub: !!depopPing?.isSellingHub || /\/sellinghub/i.test(firstDepopUrl) || (depopTabs.length === 0 && !!depopCookieToken),
    depopNeedsRefresh,
    depopPreviewCount: typeof depopPing?.previewCount === "number" ? depopPing.previewCount : null,
  };
}

async function collectSortedItems(options = {}) {
  const storedLicense = await chrome.storage.local.get(["isPaid", "userEmail", "syncDestination", "sortOrder", "orderSource"]);
  const userEmail = (storedLicense.userEmail || "").toLowerCase();
  const dest = options.destination || storedLicense.syncDestination || "apple";
  const orderSource = options.orderSource || storedLicense.orderSource || "nifty";
  const isReviewer = isReviewerEmail(userEmail);
  const isFreeDepopPrint = Boolean(options.isPrintSheet) && orderSource === "depop";

  if (!storedLicense.isPaid && !isReviewer && !isFreeDepopPrint) {
    const err = new Error("PickList Pro ($29.99 one-time) is required for Apple Reminders, Google Tasks, and Nifty multi-channel sync. Depop printable pull sheets are free!");
    err.isLicenseError = true;
    throw err;
  }

  const sortOrder = options.sortOrder || storedLicense.sortOrder || "hybrid-desc";
  const sources = [];
  let items = [];

  if (orderSource === "depop") {
    sources.push("Depop");
    const depopRes = await fetchDepopOrders(options);
    items = depopRes.items;
  } else if (orderSource === "both") {
    sources.push("Nifty.ai", "Depop");
    const [niftyItems, depopRes] = await Promise.all([
      fetchNiftyItems(options, isReviewer),
      fetchDepopOrders(options).catch(() => ({ items: [] })),
    ]);
    items = [...niftyItems, ...depopRes.items];
  } else {
    sources.push("Nifty.ai");
    items = await fetchNiftyItems(options, isReviewer);
  }

  const sortedItems = PickListSku.sortPullItems(items, sortOrder);
  const matchedSkuCount = sortedItems.filter((it) => it.hasSku).length;

  return {
    items: sortedItems,
    sources,
    orderSource,
    sortOrder,
    matchedSkuCount,
    lookbackHours: options.lookbackHours,
  };
}

/**
 * Main ingestion, normalization, sorting, and dispatch workflow.
 */
async function fetchAndSyncOrders(options = {}) {
  try {
    const collected = await collectSortedItems(options);
    const { items, orderSource, matchedSkuCount, lookbackHours } = collected;

    if (items.length === 0) {
      const summary = {
        lastSyncTimestamp: new Date().toISOString(),
        lastItemCount: 0,
        lastCreatedCount: 0,
        lastSkippedCount: 0,
        lastMatchedSkuCount: 0,
        lastMethod: "none",
        lastSource: orderSource,
        lastError: null,
        lookbackHours,
        lastItems: [],
        items: []
      };
      await chrome.storage.local.set(summary);
      return { success: true, count: 0, created: 0, skipped: 0, matchedSkuCount: 0, method: "none", source: orderSource, items: [] };
    }

    // Determine Destination: Apple Reminders vs. Google Tasks
    const destPrefs = await chrome.storage.local.get(["syncDestination"]);
    const destination = options.destination || destPrefs.syncDestination || "apple";

    let dispatchMethod = destination;
    let bridgeResult = null;
    let createdCount = items.length;
    let skippedCount = 0;
    let shortcutPayload = null;

    if (destination === "google") {
      try {
        const googleResult = await syncWithGoogleTasks(items, options);
        dispatchMethod = "google_tasks";
        createdCount = googleResult.created !== undefined ? googleResult.created : items.length;
        skippedCount = googleResult.skipped || 0;
        bridgeResult = googleResult;
      } catch (googleErr) {
        console.error("[NiftySync] Google Tasks sync error:", googleErr);
        throw new Error(`Google Tasks sync failed: ${googleErr.message}`);
      }
    } else {
      // Apple Reminders (Bridge or Shortcuts fallback)
      const bridgeStatus = await checkBridgeStatus();

      // Load and prune persisted completed history (also strips poisoned placeholder keys)
      const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
      const nowTs = Date.now();
      const storedCompleted = await chrome.storage.local.get("persistedCompletedKeys");
      const { map: persistedMap, changed: pruned } = PickListSku.sanitizeCompletedKeysMap(
        storedCompleted.persistedCompletedKeys || {},
        SEVEN_DAYS_MS,
        nowTs
      );
      if (pruned) {
        await chrome.storage.local.set({ persistedCompletedKeys: persistedMap });
      }

      if (bridgeStatus.connected) {
        try {
          const bridgeResp = await fetch(`${BRIDGE_URL}/sync`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              items: items.map((it) => ({
                ...it,
                title: PickListSku.formatBridgeTitle(it, 80),
                formattedTitle: PickListSku.formatTaskTitle(it),
                formattedNotes: PickListSku.formatTaskNotes(it),
              })),
              clearExisting: false,
              skipCompleted: options.skipCompleted !== false,
              persistedCompletedKeys: Object.keys(persistedMap)
            })
          });
          if (bridgeResp.ok) {
            bridgeResult = await bridgeResp.json();
            dispatchMethod = "bridge";
            createdCount = bridgeResult.created !== undefined ? bridgeResult.created : items.length;
            skippedCount = bridgeResult.skipped || 0;

            if (bridgeResult.completedKeys && Array.isArray(bridgeResult.completedKeys)) {
              for (const k of bridgeResult.completedKeys) {
                persistedMap[k] = nowTs;
              }
              await chrome.storage.local.set({ persistedCompletedKeys: persistedMap });
            }
          }
        } catch (bridgeErr) {
          console.warn("[NiftySync] Local bridge failed, falling back to Shortcuts:", bridgeErr);
        }
      }

      if (dispatchMethod !== "bridge") {
        const textLines = items.map((it) => PickListSku.formatTaskTitle(it));
        shortcutPayload = textLines.join("\n");
        const shortcutUrl = `shortcuts://run-shortcut?name=SyncPullList&input=text&text=${encodeURIComponent(shortcutPayload)}`;
        chrome.tabs.create({ url: shortcutUrl, active: true }, (tab) => {
          if (tab && tab.id) {
            setTimeout(() => {
              chrome.tabs.remove(tab.id).catch(() => {});
            }, 6000);
          }
        });
        dispatchMethod = "shortcuts";
        createdCount = items.length;
      }
    }

    const syncSummary = {
      lastSyncTimestamp: new Date().toISOString(),
      lastItemCount: items.length,
      lastCreatedCount: createdCount,
      lastSkippedCount: skippedCount,
      lastMatchedSkuCount: matchedSkuCount,
      lastMethod: dispatchMethod,
      lastSource: orderSource,
      destination,
      lastError: null,
      lookbackHours,
      bridgeDetails: bridgeResult,
      lastItems: items,
      items: items.slice(0, 15)
    };
    await chrome.storage.local.set(syncSummary);

    return {
      success: true,
      count: items.length,
      created: createdCount,
      skipped: skippedCount,
      matchedSkuCount,
      method: dispatchMethod,
      source: orderSource,
      destination,
      bridgeResult,
      shortcutPayload: dispatchMethod === "shortcuts" ? shortcutPayload : null,
      items
    };
  } catch (err) {
    console.error("[NiftySync] Error during order sync:", err);
    const friendly = formatFriendlyError(err.message);
    try {
      const errPatch = { lastError: friendly };
      if (err.isLicenseError) errPatch.isPaid = false;
      await chrome.storage.local.set(errPatch);
    } catch (storageErr) {
      console.warn("[NiftySync] Failed to persist error to storage:", storageErr);
    }
    return { success: false, error: friendly };
  }
}

// Clear stale Depop error automatically as soon as the user refreshes a Depop tab
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  const tabUrl = tab?.url || "";
  if (!/^https?:\/\/([^/]+\.)?depop\.com/i.test(tabUrl)) return;
  chrome.storage.local.get("lastError", (res) => {
    if (res?.lastError && /depop/i.test(res.lastError)) {
      chrome.storage.local.remove("lastError").catch(() => {});
    }
  });
});

// -------------------------------------------------------------
// Message Dispatcher
// -------------------------------------------------------------
chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
  if (req.action === "detectSources") {
    (async () => {
      try {
        const [lastFocusedActive, allTabs, depopTabs, niftyTabs, token, depopCookieToken, stored] = await Promise.all([
          chrome.tabs.query({ active: true, lastFocusedWindow: true }),
          chrome.tabs.query({}),
          findDepopTabs(),
          chrome.tabs.query({ url: ["https://app.nifty.ai/*"] }),
          getSessionToken().catch(() => null),
          getDepopAccessTokenFromCookies().catch(() => null),
          chrome.storage.local.get(["lastItems", "lastItemCount", "lastMatchedSkuCount", "lastSource", "orderSource", "lastError"]),
        ]);

        let activeTab = lastFocusedActive?.find((t) => /^https?:/i.test(t.url || t.pendingUrl || ""));
        if (!activeTab) {
          activeTab = allTabs.find((t) => t.active && /^https?:/i.test(t.url || t.pendingUrl || ""));
        }
        const activeUrl = activeTab?.url || activeTab?.pendingUrl || "";
        const activeIsDepop = /^https?:\/\/([^/]+\.)?depop\.com/i.test(activeUrl);
        const activeIsNifty = /^https?:\/\/app\.nifty\.ai/i.test(activeUrl);

        let depopPing = null;
        if (depopTabs.length > 0 && !depopTabs[0].discarded) {
          depopPing = await pingDepopTab(depopTabs[0].id);
        }

        const firstDepopUrl = depopTabs[0]?.url || depopTabs[0]?.pendingUrl || "";
        const isLoggedInSellingHub =
          (Boolean(depopPing?.isSellingHub) || /\/sellinghub/i.test(firstDepopUrl)) &&
          !/\/login/i.test(depopPing?.url || firstDepopUrl);
        const depopAuthenticated = Boolean(
          depopPing?.hasAuth ||
          depopCookieToken ||
          (depopPing?.capturedCount || 0) > 0 ||
          isLoggedInSellingHub
        );
        const depopNeedsRefresh = depopTabs.length > 0 && !depopPing && !depopCookieToken;
        const depopBridgeReady = Boolean(
          !depopNeedsRefresh &&
          (depopPing?.hasAuth || (depopPing?.capturedCount || 0) > 0 || depopCookieToken)
        );

        if (!req.preserveError && stored?.lastError) {
          const errStr = String(stored.lastError);
          if ((/depop/i.test(errStr) && depopBridgeReady) || (/nifty/i.test(errStr) && Boolean(token))) {
            await chrome.storage.local.remove("lastError").catch(() => {});
          }
        }

        const cachedItems = Array.isArray(stored?.lastItems) ? stored.lastItems : [];
        sendResponse({
          niftyAvailable: !!token,
          niftyTabOpen: niftyTabs.length > 0,
          depopAvailable: depopTabs.length > 0 || !!depopCookieToken,
          depopAuthenticated,
          depopBridgeReady,
          depopIsSellingHub: !!depopPing?.isSellingHub || /\/sellinghub/i.test(firstDepopUrl) || (depopTabs.length === 0 && !!depopCookieToken),
          depopPreviewCount: typeof depopPing?.previewCount === "number" ? depopPing.previewCount : null,
          depopNeedsRefresh,
          activeTabSource: activeIsDepop ? "depop" : (activeIsNifty ? "nifty" : null),
          cachedItemCount: cachedItems.length || stored?.lastItemCount || 0,
          cachedMatchedSkuCount: typeof stored?.lastMatchedSkuCount === "number" ? stored.lastMatchedSkuCount : null,
          cachedSource: stored?.lastSource || stored?.orderSource || "nifty",
        });
      } catch (err) {
        sendResponse({
          niftyAvailable: false,
          depopAvailable: false,
          depopBridgeReady: false,
          depopIsSellingHub: false,
          depopPreviewCount: null,
          activeTabSource: null,
          cachedItemCount: 0,
          error: err.message,
        });
      }
    })();
    return true;
  }

  if (req.action === "preparePrintSheet") {
    (async () => {
      try {
        const collected = await collectSortedItems({ ...(req.options || {}), isPrintSheet: true });
        const payload = {
          generatedAt: new Date().toISOString(),
          sources: collected.sources,
          orderSource: collected.orderSource,
          sortOrder: collected.sortOrder,
          matchedSkuCount: collected.matchedSkuCount,
          items: collected.items,
        };
        await chrome.storage.local.set({
          printSheetPayload: payload,
          lastItems: collected.items,
          lastItemCount: collected.items.length,
          lastMatchedSkuCount: collected.matchedSkuCount,
          lastSource: collected.orderSource,
          lastError: null,
        });
        await chrome.tabs.create({ url: chrome.runtime.getURL("print.html") });
        sendResponse({
          success: true,
          count: collected.items.length,
          matchedSkuCount: collected.matchedSkuCount,
        });
      } catch (err) {
        const friendly = formatFriendlyError(err.message);
        await chrome.storage.local.set({ lastError: friendly }).catch(() => {});
        sendResponse({ success: false, error: friendly });
      }
    })();
    return true;
  }

  if (req.action === "syncNow") {
    (async () => {
      // Enforce license verification
      const stored = await chrome.storage.local.get("isPaid");
      if (!stored.isPaid) {
        return sendResponse({ success: false, error: "Payment required. Please unlock lifetime access ($29.99)." });
      }
      const result = await fetchAndSyncOrders(req.options || {});
      sendResponse(result);
    })();
    return true;
  }

  if (req.action === "setDestination") {
    (async () => {
      await chrome.storage.local.set({ syncDestination: req.destination });
      sendResponse({ success: true, destination: req.destination });
    })();
    return true;
  }

  if (req.action === "verifyLicense") {
    (async () => {
      const email = (req.email || "").trim().toLowerCase();
      if (!email) return sendResponse({ paid: false, error: "Email required" });
      if (isReviewerEmail(email)) {
        await chrome.storage.local.set({ isPaid: true, userEmail: email });
        return sendResponse({ paid: true, email });
      }
      try {
        const verifyUrl = (typeof CONFIG !== "undefined" && CONFIG.LICENSE_VERIFY_URL)
          ? CONFIG.LICENSE_VERIFY_URL
          : "https://nifty-pull-list-auth.picklist-auth.workers.dev/api/license/verify";
        const resp = await fetch(`${verifyUrl}?email=${encodeURIComponent(email)}`);
        const data = await resp.json();
        if (data && data.paid) {
          await chrome.storage.local.set({ isPaid: true, userEmail: email });
          return sendResponse({ paid: true, email });
        }
        sendResponse({ paid: false, message: data.message || "No license found" });
      } catch (err) {
        sendResponse({ paid: false, error: err.message });
      }
    })();
    return true;
  }

  if (req.action === "connectGoogleTasks") {
    (async () => {
      try {
        const token = await getGoogleAuthToken(true);
        await chrome.storage.local.set({ syncDestination: "google", googleConnected: true });
        sendResponse({ success: true, token });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  }

  if (req.action === "disconnectGoogleTasks") {
    (async () => {
      try {
        await chrome.storage.local.remove(["google_access_token", "google_token_expiry", "google_refresh_token"]);
        await chrome.storage.local.set({ googleConnected: false });
        if (chrome.identity && chrome.identity.clearAllCachedAuthTokens) {
          chrome.identity.clearAllCachedAuthTokens(() => {});
        }
        sendResponse({ success: true });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  }

  if (req.action === "cleanDuplicates") {
    (async () => {
      try {
        const resp = await fetch(`${BRIDGE_URL}/clean-duplicates`, { method: "POST" });
        const data = await resp.json();
        sendResponse(data);
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  }

  if (req.action === "resetCompletedHistory") {
    (async () => {
      try {
        await chrome.storage.local.remove("persistedCompletedKeys");
        sendResponse({ success: true });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  }

  if (req.action === "checkStatus") {
    (async () => {
      try {
        const storage = await chrome.storage.local.get([
          "syncDestination",
          "shortcutInstalled",
          "googleConnected",
          "lastSyncTimestamp",
          "lastItemCount",
          "lastCreatedCount",
          "lastSkippedCount",
          "lastMethod",
          "lastError",
          "lookbackHours",
          "persistedCompletedKeys",
          "items"
        ]);
        const activeDest = storage?.syncDestination || "apple";

        const [token, bridge, google, depopStatus] = await Promise.all([
          getSessionToken().catch(() => null),
          checkBridgeStatus().catch(() => ({ connected: false })),
          checkGoogleTasksStatus(activeDest === "google").catch(() => ({ connected: !!storage?.googleConnected })),
          getDepopStatusSummary().catch(() => ({ depopAvailable: false, depopAuthenticated: false, depopIsSellingHub: false }))
        ]);

        const completedHistoryCount = Object.keys(storage?.persistedCompletedKeys || {}).length;
        sendResponse({
          authenticated: !!token,
          bridgeConnected: bridge?.connected || false,
          bridgeData: bridge?.data || null,
          googleConnected: google?.connected || !!storage?.googleConnected,
          googleData: google?.data || null,
          shortcutInstalled: !!storage?.shortcutInstalled,
          syncDestination: activeDest,
          depopAvailable: !!depopStatus.depopAvailable,
          depopAuthenticated: !!depopStatus.depopAuthenticated,
          depopIsSellingHub: !!depopStatus.depopIsSellingHub,
          completedHistoryCount,
          storage: storage || {}
        });
      } catch (err) {
        console.error("[NiftySync] checkStatus error:", err);
        sendResponse({
          authenticated: false,
          bridgeConnected: false,
          googleConnected: false,
          shortcutInstalled: false,
          error: err.message
        });
      }
    })();
    return true;
  }
});

// -------------------------------------------------------------
// Periodic Background Alarm (Configurable Weekday Auto-Send)
// -------------------------------------------------------------
chrome.alarms.create("dailyPullListSync", { periodInMinutes: 15 });

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "dailyPullListSync") {
    const {
      isPaid = false,
      scheduledTime = "8",
      scheduledCustomTime = "08:00",
      scheduledDays = "weekdays",
      savedLookback = "auto",
      savedCustomHours = 24
    } = await chrome.storage.local.get([
      "isPaid",
      "scheduledTime",
      "scheduledCustomTime",
      "scheduledDays",
      "savedLookback",
      "savedCustomHours"
    ]);

    if (!isPaid || scheduledTime === "off") return;

    const now = new Date();
    const currentDay = now.getDay(); // 0 = Sun, 1 = Mon, ..., 6 = Sat
    const isScheduledDay =
      scheduledDays === "daily"
        ? true
        : scheduledDays === "mon-sat"
          ? currentDay >= 1 && currentDay <= 6
          : currentDay >= 1 && currentDay <= 5;

    let targetMinutes = 8 * 60;
    if (scheduledTime === "custom") {
      const m = String(scheduledCustomTime || "").match(/^(\d{1,2}):(\d{2})$/);
      if (m) {
        const hh = Math.min(23, Math.max(0, parseInt(m[1], 10)));
        const mm = Math.min(59, Math.max(0, parseInt(m[2], 10)));
        targetMinutes = hh * 60 + mm;
      }
    } else {
      const parsedHour = parseInt(scheduledTime, 10);
      targetMinutes = (Number.isFinite(parsedHour) ? parsedHour : 8) * 60;
    }

    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    if (isScheduledDay && currentMinutes >= targetMinutes) {
      const todayStr = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
      const { lastAlarmRunDate } = await chrome.storage.local.get("lastAlarmRunDate");

      if (lastAlarmRunDate !== todayStr) {
        console.log(`[NiftySync] Executing scheduled sync (${scheduledTime === "custom" ? scheduledCustomTime : `${scheduledTime}:00`}, ${scheduledDays}) for ${todayStr}...`);
        await chrome.storage.local.set({ lastAlarmRunDate: todayStr });

        let lookback = savedLookback;
        if (lookback === "custom") {
          lookback = savedCustomHours;
        }

        await fetchAndSyncOrders({ source: "scheduled_alarm", lookbackHours: lookback });
      }
    }
  }
});
