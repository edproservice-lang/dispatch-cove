#!/usr/bin/env node

import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import site from "../src/_data/site.js";

function parseFrontMatter(file) {
  const text = readFileSync(file, "utf8");
  if (!text.startsWith("---")) return null;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return null;
  const block = text.slice(4, end);
  const fields = {};
  for (const line of block.split("\n")) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in fields)) fields[key] = value;
  }
  return fields;
}

function changedAddedMarkdown(articlePath) {
  const before = process.env.GITHUB_EVENT_BEFORE || process.env.BEFORE_SHA || "";
  const after = process.env.GITHUB_SHA || "HEAD";
  if (!before || /^0+$/.test(before)) {
    try {
      execSync("git rev-parse HEAD~1", { cwd: ROOT, stdio: "ignore" });
    } catch {
      return [];
    }
    const out = execSync("git diff --name-only --diff-filter=A HEAD~1 HEAD", { cwd: ROOT, encoding: "utf8" });
    let result = out.split("\n").map((s) => s.trim()).filter((s) => s.startsWith("src/") && s.endsWith(".md"));
    if (articlePath) {
      const artDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
      try {
        const entries = execSync(`find "${artDir}" -type f -name "*.md" 2>/dev/null`, {
          encoding: "utf8",
        });
        for (const file of entries.split("\n").map((s) => s.trim()).filter((s) => s)) {
          const basename = file.split("/").pop().replace(/\.md$/, "");
          if (basename === articlePath) {
            result.push(file);
            break;
          }
        }
      } catch {}
    }
    return result;
  }
  try {
    const out = execSync(`git diff --name-only --diff-filter=A ${JSON.stringify(before)} ${JSON.stringify(after)}`, {
      encoding: "utf8",
    });
    let result = out.split("\n").map((s) => s.trim()).filter((s) => s.startsWith("src/") && s.endsWith(".md"));
    if (articlePath) {
      const artDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
      try {
        const entries = execSync(`find "${artDir}" -type f -name "*.md" 2>/dev/null`, {
          encoding: "utf8",
        });
        for (const file of entries.split("\n").map((s) => s.trim()).filter((s) => s)) {
          const basename = file.split("/").pop().replace(/\.md$/, "");
          if (basename === articlePath) {
            result.push(file);
            break;
          }
        }
      } catch {}
    }
    return result;
  } catch (err) {
    return [];
  }
}

function isPublishedArticle(data) {
  if (!data.title) return false;
  if (data.draft === "true" || data.draft === true) return false;
  const date = data.date ? new Date(data.date) : null;
  if (date && isNaN(date.getTime())) return false;
  if (date && date > new Date()) return false;
  return true;
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOG_PATH = join(ROOT, "scripts/push-posted-log.json");
const SITE_HOST = new URL(site.url).hostname;

function loadLog() {
  if (!existsSync(LOG_PATH)) return { urls: [] };
  try {
    const d = JSON.parse(readFileSync(LOG_PATH, "utf8"));
    return { urls: Array.isArray(d.urls) ? d.urls : [] };
  } catch {
    return { urls: [] };
  }
}

function saveLog(log) {
  mkdirSync(dirname(LOG_PATH), { recursive: true });
  writeFileSync(LOG_PATH, JSON.stringify(log, null, 2) + "\n");
}

const ARTICLE_PATH = process.env.ARTICLE_PATH;

async function main() {
  const DRY_RUN = /^(1|true|yes)$/i.test(String(process.env.DRY_RUN || ""));
  const PUSH_WORKER_URL = process.env.PUSH_WORKER_URL;
  const PUSH_NOTIFY_SECRET = process.env.PUSH_NOTIFY_SECRET;

  const added = changedAddedMarkdown(ARTICLE_PATH);
  const log = loadLog();
  const sentUrls = new Set(log.urls || []);

  const guides = [];
  for (const file of added) {
    const data = parseFrontMatter(file);
    if (!data || !isPublishedArticle(data)) continue;
    const slug = data.slug || file.split("/").pop().replace(/\.md$/, "");
    const permalink = data.permalink || `/${data.silo}/${slug}/`;
    const url = `https://${SITE_HOST}${permalink}`;
    if (ARTICLE_PATH && slug !== ARTICLE_PATH && !permalink.includes(ARTICLE_PATH)) continue;
    guides.push({ file, data, slug, url });
  }

  if (guides.length === 0 && ARTICLE_PATH) {
    const artDir = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
    try {
      const entries = execSync(`find "${artDir}" -type f -name "*.md" 2>/dev/null`, {
        encoding: "utf8",
      });
      for (const file of entries.split("\n").map((s) => s.trim()).filter((s) => s)) {
        const basename = file.split("/").pop().replace(/\.md$/, "");
        if (basename !== ARTICLE_PATH) continue;
        const data = parseFrontMatter(file);
        if (!data || !isPublishedArticle(data)) continue;
        const slug = data.slug || ARTICLE_PATH;
        const permalink = data.permalink || `/${data.silo}/${slug}/`;
        const url = `https://${SITE_HOST}${permalink}`;
        guides.push({ file, data, slug, url });
        break;
      }
    } catch {}
  }

  const seen = new Set();
  const uniqueGuides = guides.filter((g) => (seen.has(g.url) ? false : (seen.add(g.url), true)));
  const unpublished = uniqueGuides.filter((g) => !sentUrls.has(g.url));
  const toProcess = unpublished.slice(0, 3);

  if (toProcess.length === 0) {
    console.log("No new unpublished articles to push.");
    return;
  }

  for (const g of toProcess) {
    const { data, url } = g;
    const title = data.title;
    const body = data.description || data.dek || (title + " Read more");
    const hero = data.hero ? `${site.url}${data.hero}-800.webp` : "";
    const image = hero;

    if (DRY_RUN) {
      console.log(`DRY RUN: would push "${title}" -> ${url}`);
      continue;
    }

    if (!PUSH_WORKER_URL || !PUSH_NOTIFY_SECRET) {
      console.error('Missing PUSH_WORKER_URL or PUSH_NOTIFY_SECRET');
      process.exitCode = 1;
      continue;
    }

    let cursor = null;
    do {
      const payload = {
        site: "dispatch",
        title,
        body,
        url,
        ...(image ? { image } : {}),
        ...(cursor ? { cursor } : {}),
      };

      try {
        const resp = await fetch(`${PUSH_WORKER_URL}/notify`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${PUSH_NOTIFY_SECRET}`,
          },
          body: JSON.stringify(payload),
        });

        if (!resp.ok) {
          const txt = await resp.text();
          console.error(`Notify failed: ${resp.status} ${txt}`);
          process.exitCode = 1;
          break;
        }

        const ndata = await resp.json();
        cursor = ndata.cursor;
        console.log(`Notify response: sent=${ndata.sent ?? "?"} failed=${ndata.failed ?? "?"} removed=${ndata.removed ?? "?"} ${cursor ? "(next cursor)" : "(done)"}`);
        if (!cursor) sentUrls.add(url);
      } catch (err) {
        console.error('Notify error:', err.message);
        process.exitCode = 1;
        break;
      }

      await new Promise((r) => setTimeout(r, 10000));
    } while (cursor);
  }

  log.urls = Array.from(sentUrls);
  saveLog(log);
}

main().catch((err) => {
  console.error("Error:", err.message);
  process.exit(1);
});