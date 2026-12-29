import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import amphtmlValidator from "amphtml-validator";
import site from "../src/_data/site.js";
import indexnow from "../src/_data/indexnow.js";

const root = join(import.meta.dirname, "..", "_site");
const host = new URL(site.url).origin;
const errors = [];

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else files.push(path);
  }
  return files;
}

function fail(message) {
  errors.push(message);
}

const files = walk(root);

// Facebook/Instagram posting needs a public JPEG hero next to the WebP
// (scripts/social/post-articles.mjs); fail the build if it is missing.
for (const file of files) {
  const name = file.split("/").pop();
  if (!name.startsWith("guide-") || !name.endsWith("-1600.webp")) continue;
  if (name.includes("-mid-")) continue;
  if (!existsSync(file.replace(/\.webp$/, ".jpg"))) {
    fail(`${name} has no hero JPEG sibling (${name.replace(/\.webp$/, ".jpg")}) for Facebook/Instagram posting`);
  }
}

const htmlFiles = files.filter((file) => file.endsWith(".html"));
const pages = new Map();

for (const file of htmlFiles) {
  const html = readFileSync(file, "utf8");
  const rel = file.slice(root.length);
  const urlPath = rel.endsWith("/index.html")
    ? rel.slice(0, -"index.html".length) || "/"
    : rel;
  pages.set(urlPath, html);

  if (site.ga && !html.includes(site.ga)) fail(`${urlPath} is missing the Analytics tag`);
  if (!/<title>[^<]+<\/title>/.test(html)) fail(`${urlPath} is missing a title`);
  if (!/name="description" content="[^"]+"/.test(html)) fail(`${urlPath} is missing a meta description`);
  const canonical = html.match(/rel="canonical" href="([^"]+)"/);
  if (!canonical) fail(`${urlPath} is missing a canonical`);
  else if (!canonical[1].startsWith(host)) {
    fail(`${urlPath} canonical is not on ${host}`);
  } else if (!html.includes('name="robots" content="noindex"')) {
    const expected = `${host}${urlPath}`;
    if (canonical[1] !== expected) fail(`${urlPath} canonical is ${canonical[1]}, expected ${expected}`);
  }
  const isStoryDoc = urlPath.startsWith("/stories/") && urlPath !== "/stories/";
  if (!isStoryDoc) {
    if (!html.includes('rel="alternate" type="application/rss+xml"')) fail(`${urlPath} is missing the RSS alternate link`);
    if (!html.includes(`${host}/feed.xml`)) fail(`${urlPath} RSS alternate link is not absolute`);
  }
  if (!html.includes('property="og:title"')) fail(`${urlPath} is missing Open Graph title`);
  if (!html.includes('property="og:description"')) fail(`${urlPath} is missing Open Graph description`);
  if (!html.includes('property="og:url"')) fail(`${urlPath} is missing Open Graph URL`);
  if ((html.match(/<h1[\s>]/g) || []).length !== 1) fail(`${urlPath} should have exactly one h1`);
  if (/daily insight desk|dailyinsightdesk|facelessforge|jvz4\.com|jvzoo/i.test(html)) {
    fail(`${urlPath} still mentions Daily Insight Desk or leftover branding`);
  }
  if (/<form[\s>]/i.test(html)) fail(`${urlPath} has a form; do not pretend to collect email`);

  for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      JSON.parse(block[1]);
    } catch (error) {
      fail(`${urlPath} has invalid JSON-LD: ${error.message}`);
    }
  }

  const soon = html.match(/<ul class="soon-list">([\s\S]*?)<\/ul>/);
  if (soon && /<a[\s>]/i.test(soon[1])) fail(`${urlPath} links a coming-soon title`);
}

for (const required of [
  "/",
  "/getting-started/",
  "/load-boards/",
  "/factoring/",
  "/software/",
  "/owner-operators/",
  "/compliance/",
  "/tools/",
  "/tools/true-rate-per-mile/",
  "/tools/dispatch-fee/",
  "/tools/factoring-cost/",
  "/tools/cost-per-mile/",
  "/tools/load-profit/",
  "/about/",
  "/contact/",
  "/privacy-policy/",
  "/affiliate-disclosure/",
  "/getting-started/how-to-become-a-truck-dispatcher-with-no-experience/",
  "/load-boards/dat-vs-truckstop-for-a-new-dispatcher/",
  "/factoring/freight-factoring-recourse-vs-non-recourse/",
  "/compliance/hours-of-service-for-dispatchers/",
  "/compliance/ifta-due-dates/",
  "/stories/",
  "/stories/ifta-due-dates/",
  "/stories/how-to-become-a-truck-dispatcher-with-no-experience/",
]) {
  if (!pages.has(required)) fail(`Missing required page ${required}`);
}

for (const [urlPath, html] of pages) {
  if (/\[Author name\]|\[Short bio|TODO_AFFILIATE_URL|href="TODO/i.test(html)) {
    fail(`${urlPath} still shows a raw placeholder that should not ship`);
  }
}

for (const [urlPath, html] of pages) {
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
  for (const href of hrefs) {
    if (href.startsWith("mailto:") || href.startsWith("https://") || href.startsWith("http://")) continue;
    if (href.startsWith("#")) {
      const id = href.slice(1);
      if (!html.includes(`id="${id}"`)) fail(`${urlPath} links to missing #${id}`);
      continue;
    }
    const [path, hash] = href.split("#");
    const normalized = path.endsWith("/") || path.includes(".") ? path : `${path}/`;
    const relative = normalized.replace(/^\/+/, "");
    const target = relative.endsWith(".html") || relative.split("/").pop()?.includes(".")
      ? join(root, relative)
      : join(root, relative, "index.html");
    const exists = files.includes(target) || pages.has(normalized);
    if (!exists) fail(`${urlPath} links to missing ${href}`);
    if (hash) {
      const targetHtml = pages.get(normalized);
      if (targetHtml && !targetHtml.includes(`id="${hash}"`)) {
        fail(`${urlPath} links to ${href}, but #${hash} is missing`);
      }
    }
  }
}

function attr(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}="([^"]*)"`, "i"));
  return match ? match[1] : "";
}

function relHas(rel, token) {
  return rel.toLowerCase().split(/\s+/).includes(token);
}

for (const [urlPath, html] of pages) {
  for (const match of html.matchAll(/<a\b[^>]*>/gi)) {
    const open = match[0];
    const href = attr(open, "href");
    if (!/^https?:\/\//i.test(href)) continue;
    let hostName = "";
    try {
      hostName = new URL(href).hostname.toLowerCase();
    } catch {
      fail(`${urlPath} has an invalid URL ${href}`);
      continue;
    }
    const rel = attr(open, "rel");
    const isAffiliate = /\baffiliate-link\b/.test(attr(open, "class")) || relHas(rel, "sponsored");
    if (isAffiliate) {
      for (const token of ["sponsored", "nofollow", "noopener"]) {
        if (!relHas(rel, token)) fail(`${urlPath} affiliate link is missing rel=${token} (${href})`);
      }
      if (attr(open, "target") !== "_blank") fail(`${urlPath} affiliate link is missing target=_blank`);
    }
  }
}

const robots = readFileSync(join(root, "robots.txt"), "utf8");
if (!robots.includes(`Sitemap: ${host}/sitemap.xml`)) {
  fail("robots.txt does not point at the sitemap");
}
for (const bot of ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "ClaudeBot", "Google-Extended", "Bingbot"]) {
  const block = new RegExp(`User-agent:\\s*${bot}\\s*\\nAllow:\\s*/`, "i");
  if (!block.test(robots)) fail(`robots.txt does not explicitly allow ${bot}`);
}

if (site.googleSiteVerification) {
  const home = pages.get("/");
  const tag = `name="google-site-verification" content="${site.googleSiteVerification}"`;
  if (!home?.includes(tag)) fail("home page is missing the Google site verification tag");
}

const indexNowKeyFile = join(root, `${indexnow.key}.txt`);
if (!statSync(indexNowKeyFile, { throwIfNoEntry: false })) {
  fail(`IndexNow key file /${indexnow.key}.txt is missing`);
} else if (readFileSync(indexNowKeyFile, "utf8").trim() !== indexnow.key) {
  fail("IndexNow key file does not contain the key");
}

const llmsPath = join(root, "llms.txt");
if (!statSync(llmsPath, { throwIfNoEntry: false })) {
  fail("llms.txt is missing");
} else {
  const llms = readFileSync(llmsPath, "utf8");
  if (!llms.startsWith(`# ${site.name}`)) fail("llms.txt must start with the site name");
  for (const [urlPath] of pages) {
    if (!/^\/(getting-started|load-boards|factoring|software|owner-operators|compliance)\/.+/.test(urlPath)) continue;
    if (!llms.includes(`${host}${urlPath}`)) {
      fail(`llms.txt is missing ${urlPath}`);
    }
  }
}

for (const [urlPath, html] of pages) {
  if (!/^\/(getting-started|load-boards|factoring|software|owner-operators|compliance)\/.+/.test(urlPath)) continue;
  let article;
  for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const data = JSON.parse(block[1]);
      const nodes = data["@graph"] || [data];
      article = nodes.find((node) => node["@type"] === "Article") || article;
    } catch {
      // invalid JSON-LD is already reported above
    }
  }
  if (!article) fail(`${urlPath} is missing Article JSON-LD`);
  else {
    for (const field of ["datePublished", "dateModified", "author", "publisher"]) {
      if (!article[field]) fail(`${urlPath} Article schema is missing ${field}`);
    }
  }

  // VideoObject must match the embed: a YouTube facade without VideoObject
  // schema (or a VideoObject without a facade) is a build failure.
  const ytIds = [...new Set([...html.matchAll(/\bdata-yt="([A-Za-z0-9_-]{6,20})"/g)].map((m) => m[1]))];
  const videoNodes = [];
  for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const data = JSON.parse(block[1]);
      for (const node of data["@graph"] || [data]) {
        if (node["@type"] === "VideoObject") videoNodes.push(node);
      }
    } catch { /* invalid JSON-LD already reported */ }
  }
  for (const id of ytIds) {
    const node = videoNodes.find((n) => String(n.embedUrl || "").includes(id) || String(n.contentUrl || "").includes(id));
    if (!node) fail(`${urlPath} embeds YouTube video ${id} without VideoObject schema`);
    else for (const field of ["name", "description", "thumbnailUrl", "uploadDate", "contentUrl", "embedUrl"]) {
      if (!node[field] || (Array.isArray(node[field]) && !node[field].length)) {
        fail(`${urlPath} VideoObject for ${id} is missing ${field}`);
      }
    }
  }
  if (!ytIds.length && videoNodes.length) {
    fail(`${urlPath} has VideoObject schema without a YouTube embed`);
  }
}

const sitemap = readFileSync(join(root, "sitemap.xml"), "utf8");
if (!sitemap.includes("<urlset")) fail("sitemap.xml is not a urlset");
const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
const locSet = new Set(locs);
if (new Set(locs).size !== locs.length) fail("sitemap contains duplicate URLs");
for (const loc of locs) {
  if (!loc.startsWith(`${host}/`)) fail(`Sitemap URL is off-host: ${loc}`);
  const path = loc.replace(host, "") || "/";
  if (!pages.has(path)) fail(`Sitemap lists ${loc}, which is not a built page`);
  if (pages.get(path)?.includes('name="robots" content="noindex"')) fail(`Sitemap lists noindex page ${loc}`);
}
for (const [urlPath, html] of pages) {
  if (urlPath.endsWith(".html")) continue;
  if (html.includes('name="robots" content="noindex"')) continue;
  const loc = `${host}${urlPath}`;
  if (!locSet.has(loc)) fail(`Page missing from sitemap: ${loc}`);
}
if (sitemap.includes("404")) fail("sitemap includes the 404 page");

const feedPath = join(root, "feed.xml");
if (!statSync(feedPath, { throwIfNoEntry: false })) {
  fail("feed.xml is missing");
} else {
  const feed = readFileSync(feedPath, "utf8");
  if (!feed.includes('<rss version="2.0"')) fail("feed.xml is not RSS 2.0");
  if (!feed.includes("<title>Dispatch Cove</title>")) fail("feed.xml is missing the channel title");
  if (!feed.includes(`<link>${host}/</link>`)) fail("feed.xml is missing the channel link");
  const feedItems = [...feed.matchAll(/<item>/g)];
  if (!feedItems.length) fail("feed.xml has no items");
  if (feedItems.length > 30) fail(`feed.xml has ${feedItems.length} items, expected at most 30`);
  if (/<link>\//.test(feed)) fail("feed.xml has a relative <link>");
  if (!feed.includes("<enclosure ") || !feed.includes("<media:content ")) fail("feed.xml is missing hero image tags");
  if (!feed.includes(`${host}/assets/images/`)) fail("feed.xml is missing absolute image URLs");
  if (/content:encoded/.test(feed)) fail("feed.xml includes the full article body");
  if (/(clickrtrckr|clickomundo|treejammer|tricklyn|flatmountains|pixlbonk)\.com/i.test(feed)) {
    fail("feed.xml contains an affiliate link");
  }
}

const AFFILIATE_NOTE = "We may earn a commission if you buy through our links, at no extra cost to you.";
for (const [urlPath, html] of pages) {
  const firstOffer = html.search(/class="[^"]*\baffiliate-link\b/i);
  if (firstOffer === -1) continue;
  if (!html.includes(AFFILIATE_NOTE)) {
    fail(`${urlPath} is missing the in-article affiliate commission note`);
    continue;
  }
  const noteAt = html.indexOf(AFFILIATE_NOTE);
  if (noteAt > firstOffer) fail(`${urlPath} places the affiliate commission note after the first offer link`);
}


function webpSize(buffer) {
  const format = buffer.toString("ascii", 12, 16);
  if (format === "VP8X") {
    return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
  }
  if (format === "VP8 ") {
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }
  if (format === "VP8L") {
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

const storyDir = join(root, "assets", "images", "stories");
if (!statSync(storyDir, { throwIfNoEntry: false })?.isDirectory()) {
  fail("Story poster directory is missing");
} else {
  for (const name of readdirSync(storyDir).filter((file) => file.endsWith(".webp"))) {
    const size = webpSize(readFileSync(join(storyDir, name)));
    if (!size || size.width < 640 || size.height < 853) {
      fail(`Story poster ${name} must be at least 640 by 853 pixels`);
    }
  }
}

for (const [urlPath, html] of pages) {
  if (!urlPath.startsWith("/stories/") || urlPath === "/stories/") continue;
  if (/rel=["']sponsored["']/i.test(html) || /class="[^"]*affiliate-link/i.test(html)) {
    fail(`${urlPath} contains an affiliate link`);
  }
  if (!html.includes('poster-portrait-src="') || !html.includes('publisher-logo-src="') || !html.includes("<amp-story")) {
    fail(`${urlPath} is missing required Web Story metadata`);
  }
  const storyPages = [...html.matchAll(/<amp-story-page id="([^"]+)"[\s\S]*?<\/amp-story-page>/gi)];
  if (!storyPages.length) fail(`${urlPath} has no story pages`);
  for (const page of storyPages) {
    if (!/<amp-img\b/i.test(page[0])) fail(`${urlPath} story page ${page[1]} has no image`);
  }
}

// Web Stories are standalone AMP documents. Pairing them with rel=amphtml
// on the long-form guide makes Search Console report "amp-story canonical error".
for (const [urlPath, html] of pages) {
  if (/rel=["']amphtml["']/i.test(html)) {
    fail(`${urlPath} has rel=amphtml; Web Stories must not be declared as the AMP version of a guide`);
  }
}

async function getAmpValidatorWithRetry(tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await amphtmlValidator.getInstance();
    } catch (err) {
      lastErr = err;
      const waitMs = (i + 1) * 3000;
      console.warn(`AMP validator fetch failed (attempt ${i + 1}/${tries}): ${err?.message || err}; retrying in ${waitMs / 1000}s...`);
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  throw lastErr;
}
const ampValidator = await getAmpValidatorWithRetry();
for (const [urlPath, html] of pages) {
  if (!html.includes("<html amp")) continue;
  const result = ampValidator.validateString(html);
  if (result.status !== "PASS") {
    const details = result.errors
      .filter((error) => error.severity === "ERROR")
      .map((error) => `line ${error.line}: ${error.message}`)
      .join("; ");
    fail(`${urlPath} failed AMP validation (${result.status}): ${details}`);
  }
}

if (errors.length) {
  console.error(`Site check failed with ${errors.length} problem(s):`);
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log(`Site check passed (${pages.size} HTML pages, ${locs.length} sitemap URLs).`);
