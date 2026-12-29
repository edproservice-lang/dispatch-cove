// Shared helpers for the SEO scripts (pre-publish check, redirects, weekly report).
// Everything here reads the *built* site in _site/ (run `eleventy` first) and uses
// only Node built-ins.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import site from "../../src/_data/site.js";

export const ROOT = join(import.meta.dirname, "..", "..");
export const SITE_DIR = join(ROOT, "_site");
export const HOST = new URL(site.url).origin;
export { site };

// Same silo list check-site.js uses to decide what an "article" is.
export const ARTICLE_RE = /^\/(getting-started|load-boards|factoring|software|owner-operators|compliance)\/.+/;

export const isArticle = (urlPath) => ARTICLE_RE.test(urlPath);
export const isStory = (urlPath) => urlPath.startsWith("/stories/") && urlPath !== "/stories/";

export function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

export function decodeEntities(value) {
  return String(value || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function metaContent(html, attrName, attrValue) {
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const open = tag[0];
    const nameMatch = open.match(new RegExp(`\\b${attrName}="${attrValue}"`, "i"));
    if (!nameMatch) continue;
    const content = open.match(/\bcontent="([^"]*)"/i);
    if (content) return decodeEntities(content[1]).trim();
  }
  return "";
}

export function siteBuilt() {
  return existsSync(join(SITE_DIR, "index.html"));
}

/** Parse every built HTML page into a small record. */
export function loadPages() {
  const pages = [];
  for (const file of walk(SITE_DIR)) {
    if (!file.endsWith(".html")) continue;
    const html = readFileSync(file, "utf8");
    const rel = file.slice(SITE_DIR.length);
    const urlPath = rel.endsWith("/index.html") ? rel.slice(0, -"index.html".length) || "/" : rel;
    const title = decodeEntities((html.match(/<title>([\s\S]*?)<\/title>/i) || [, ""])[1]).trim();
    const h1 = decodeEntities((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [, ""])[1].replace(/<[^>]+>/g, "")).trim();
    const robots = metaContent(html, "name", "robots");
    const canonical = (html.match(/rel="canonical" href="([^"]+)"/) || [, ""])[1];
    pages.push({
      urlPath,
      file,
      html,
      title,
      h1,
      description: metaContent(html, "name", "description"),
      robots,
      canonical,
      noindex: /noindex/i.test(robots),
      isArticle: isArticle(urlPath),
      isStory: isStory(urlPath),
    });
  }
  return pages.sort((a, b) => a.urlPath.localeCompare(b.urlPath));
}

/** Indexable = what the sitemap lists: .html-less directory URLs without noindex. */
export const indexablePages = (pages) => pages.filter((page) => !page.noindex && !page.urlPath.endsWith(".html"));

/** Print a warning the way the current environment expects. */
export function printWarning(message) {
  if (process.env.GITHUB_ACTIONS === "true") {
    // Workflow commands need %, \r and \n escaped.
    const escaped = message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    console.log(`::warning::${escaped}`);
  } else {
    console.log(`SEO warning: ${message}`);
  }
}

/** Resolve an href found on `fromUrl` to an internal URL path (with trailing slash), or null. */
export function internalPath(href, fromUrl = "/") {
  if (!href || /^(mailto:|tel:|javascript:|data:|#)/i.test(href)) return null;
  let url;
  try {
    url = new URL(decodeEntities(href), `${HOST}${fromUrl}`);
  } catch {
    return null;
  }
  if (url.origin !== HOST) return null;
  let path = url.pathname;
  if (!path.endsWith("/") && !/\.[a-z0-9]+$/i.test(path)) path += "/";
  return path;
}
