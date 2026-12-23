"use strict";

const crypto = require("crypto");

const DEFAULT_GITHUB_REPO = "spencerstarky/picklist";
const DISPATCH_EVENT_TYPE = "publish-blog";
const ALLOWED_ORIGINS = new Set([
  "https://www.getpicklist.com",
  "https://getpicklist.com",
]);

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

  const githubPat = (process.env.GITHUB_PAT || "").trim();
  const repo = (process.env.GITHUB_REPO || DEFAULT_GITHUB_REPO).trim();
  const actionsUrl = `https://github.com/${repo}/actions/workflows/publish-blog.yml`;

  if (!githubPat) {
    res.statusCode = 503;
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        ok: false,
        actionsUrl,
        error:
          "GITHUB_PAT is not configured on Vercel yet. Add a GitHub Personal Access Token (Actions/Contents write) to enable instant triggers—otherwise the GitHub Action will auto-publish within 15 minutes.",
      })
    );
  }

  try {
    const resp = await fetch(`https://api.github.com/repos/${repo}/dispatches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${githubPat}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "PickList-Blog-Publisher",
      },
      body: JSON.stringify({
        event_type: DISPATCH_EVENT_TYPE,
        client_payload: {
          source: String(body.source || "notion-or-trigger"),
          triggeredAt: new Date().toISOString(),
        },
      }),
    });

    if (resp.status === 204 || resp.ok) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      return res.end(
        JSON.stringify({
          ok: true,
          message:
            "Publish workflow triggered on GitHub Actions! New posts will go live on getpicklist.com in ~30–60 seconds.",
          actionsUrl,
        })
      );
    }

    const rawErr = await resp.text();
    res.statusCode = resp.status >= 400 && resp.status < 600 ? resp.status : 502;
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        ok: false,
        error: `GitHub dispatch failed (${resp.status}): ${rawErr}`,
        actionsUrl,
      })
    );
  } catch (err) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    return res.end(
      JSON.stringify({
        ok: false,
        error: err.message || String(err),
        actionsUrl,
      })
    );
  }
}

handler._internal = { verifySecret };

module.exports = handler;
