(function () {
  "use strict";

  const LEGACY_STORAGE_KEY = "picklist_blog_trigger_secret";
  const form = document.getElementById("triggerForm");
  const secretInput = document.getElementById("secretInput");
  const clearSecretBtn = document.getElementById("clearSecretBtn");
  const countSelect = document.getElementById("countSelect");
  const pillarSelect = document.getElementById("pillarSelect");
  const submitBtn = document.getElementById("submitBtn");
  const btnLabel = document.getElementById("btnLabel");
  const publishNowBtn = document.getElementById("publishNowBtn");
  const publishBtnLabel = document.getElementById("publishBtnLabel");
  const statusBox = document.getElementById("statusBox");

  // Clean up any secret previously cached in localStorage
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    sessionStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch (_) {}

  clearSecretBtn.addEventListener("click", () => {
    secretInput.value = "";
    secretInput.focus();
  });

  function showStatus(kind, message, items) {
    statusBox.className = "status show " + kind;
    statusBox.textContent = "";
    const heading = document.createElement("strong");
    heading.textContent = message;
    statusBox.appendChild(heading);

    if (Array.isArray(items) && items.length) {
      const ul = document.createElement("ul");
      ul.className = "results-list";
      items.forEach((item) => {
        const li = document.createElement("li");
        if (item.url) {
          const a = document.createElement("a");
          a.href = item.url;
          a.target = "_blank";
          a.rel = "noopener";
          a.textContent = item.title || "Untitled draft";
          li.appendChild(a);
        } else {
          li.textContent = item.title || "Untitled draft";
        }
        if (item.meta) {
          const span = document.createElement("span");
          span.className = "results-meta";
          span.textContent = item.meta;
          li.appendChild(span);
        }
        ul.appendChild(li);
      });
      statusBox.appendChild(ul);
    }
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const secret = secretInput.value.trim();
    if (!secret) {
      showStatus("error", "Please enter your BLOG_WEBHOOK_SECRET.");
      secretInput.focus();
      return;
    }

    submitBtn.disabled = true;
    publishNowBtn.disabled = true;
    btnLabel.textContent = "Generating drafts...";
    const spinner = document.createElement("span");
    spinner.className = "spinner";
    spinner.setAttribute("aria-hidden", "true");
    submitBtn.insertBefore(spinner, btnLabel);
    showStatus("info", "Calling Gemini & updating Notion. This usually takes 15–45 seconds...");

    const payload = {
      count: parseInt(countSelect.value, 10) || 3,
      pillar: pillarSelect.value || null,
    };

    try {
      const resp = await fetch("/api/generate-drafts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-blog-secret": secret,
        },
        body: JSON.stringify(payload),
      });
      const data = await resp.json().catch(() => ({}));

      if (!resp.ok || !data.ok) {
        showStatus("error", data.error || "Request failed (HTTP " + resp.status + ").");
        return;
      }

      const rows = [];
      (data.drafted || []).forEach((d) => {
        rows.push({
          title: d.title,
          url: d.url,
          meta: "Drafted · " + (d.pillar || "General") + " · Lint: " + d.lint,
        });
      });
      (data.skipped || []).forEach((s) => {
        rows.push({ title: s.title, url: s.url, meta: "Skipped · " + s.reason });
      });
      (data.failed || []).forEach((f) => {
        rows.push({ title: f.title, url: f.url, meta: "Failed · " + f.error });
      });

      const countDrafted = (data.drafted || []).length;
      if (countDrafted === 0 && rows.length === 0) {
        showStatus("info", data.message || "No matching 'Idea' rows found in Notion.");
      } else {
        showStatus(
          "success",
          "Done: " +
            countDrafted +
            " drafted, " +
            (data.skipped || []).length +
            " skipped, " +
            (data.failed || []).length +
            " failed.",
          rows
        );
      }
    } catch (err) {
      showStatus("error", "Network error: " + (err.message || String(err)));
    } finally {
      submitBtn.disabled = false;
      publishNowBtn.disabled = false;
      spinner.remove();
      btnLabel.textContent = "⚡ Generate Blog Drafts Now";
    }
  });

  publishNowBtn.addEventListener("click", async () => {
    const secret = secretInput.value.trim();
    if (!secret) {
      showStatus("error", "Please enter your BLOG_WEBHOOK_SECRET.");
      secretInput.focus();
      return;
    }

    submitBtn.disabled = true;
    publishNowBtn.disabled = true;
    publishBtnLabel.textContent = "Triggering publish workflow...";
    showStatus("info", "Dispatching GitHub Actions publisher for Notion posts marked Published...");

    try {
      const resp = await fetch("/api/publish-blog", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-blog-secret": secret,
        },
        body: JSON.stringify({ source: "blog-trigger-ui" }),
      });
      const data = await resp.json().catch(() => ({}));

      if (!resp.ok || !data.ok) {
        const links = data.actionsUrl
          ? [
              {
                title: "View GitHub Actions workflow",
                url: data.actionsUrl,
                meta: "Runs automatically every 15 min once NOTION_TOKEN is added",
              },
            ]
          : [];
        showStatus("error", data.error || "Publish trigger failed (HTTP " + resp.status + ").", links);
        return;
      }

      showStatus("success", data.message || "Publish workflow triggered!", [
        {
          title: "Watch publish run on GitHub Actions ↗",
          url: data.actionsUrl,
          meta: "Commits new posts to main → Vercel auto-deploys",
        },
        {
          title: "Open live PickList Blog →",
          url: "https://www.getpicklist.com/blog",
          meta: "Updates in ~30–60 seconds",
        },
      ]);
    } catch (err) {
      showStatus("error", "Network error: " + (err.message || String(err)));
    } finally {
      submitBtn.disabled = false;
      publishNowBtn.disabled = false;
      publishBtnLabel.textContent = '🚀 Publish "Published" Posts to Live Blog Now';
    }
  });
})();
