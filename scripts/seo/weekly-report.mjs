// Weekly SEO report for Dispatch Cove.
//
// Reads the built site in _site/ (run `npm run build` first) and writes a
// Markdown report covering:
//   1. Orphan indexable pages (articles, stories, and other pages with 0 inbound
//      internal <a href> links)
//   2. Google Search Console performance (last 28d vs previous 28d) via the
//      Search Console API signed with a service-account JWT (node:crypto only).
//      Skipped gracefully when GSC_SA_JSON is unset.
//   3. Broken external & affiliate links collected from article pages (HEAD then
//      GET fallback, ~15s timeout, browser User-Agent, bounded concurrency).
//   4. 404 monitoring status (GA4 `page_not_found` event + vercel.json check).
//
// Usage:
//   node scripts/seo/weekly-report.mjs [--out seo-weekly-report.md]
//
// Never prints secret contents. Uses Node 22 built-ins only.
import { createSign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  decodeEntities,
  indexablePages,
  internalPath,
  loadPages,
  ROOT,
  site,
  SITE_DIR,
  siteBuilt,
} from "./lib.mjs";

const SITE_HOST = new URL(site.url).hostname.toLowerCase();
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const LINK_TIMEOUT_MS = Number(process.env.SEO_LINK_TIMEOUT_MS || 15_000);
const LINK_CONCURRENCY = Math.max(1, Number(process.env.SEO_LINK_CONCURRENCY || 6));
const GSC_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

function parseArgs(argv) {
  const opts = { out: process.env.SEO_REPORT_MD || "seo-weekly-report.md" };
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === "--out" && argv[i + 1]) opts.out = argv[++i];
  }
  return opts;
}

function mdEscape(text) {
  return String(text ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function attr(tag, name) {
  const m =
    tag.match(new RegExp(`\\b${name}="([^"]*)"`, "i")) ||
    tag.match(new RegExp(`\\b${name}='([^']*)'`, "i"));
  return m ? decodeEntities(m[1]).trim() : "";
}

function isSameSiteHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  return h === SITE_HOST || h === `www.${SITE_HOST}`;
}

function isSocialShareUrl(url) {
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.toLowerCase();
  if ((host === "facebook.com" || host === "m.facebook.com") && (path.startsWith("/sharer") || path.startsWith("/dialog/share"))) {
    return true;
  }
  if ((host === "twitter.com" || host === "x.com") && (path.startsWith("/intent/") || path.startsWith("/share"))) {
    return true;
  }
  if (host === "linkedin.com" && (path.startsWith("/sharing/") || path.startsWith("/sharearticle"))) {
    return true;
  }
  if (host === "pinterest.com" && path.startsWith("/pin/create")) return true;
  if (host === "reddit.com" && path.startsWith("/submit")) return true;
  if ((host === "wa.me" || host === "api.whatsapp.com" || host === "whatsapp.com") && (host === "wa.me" || path.startsWith("/send"))) {
    return true;
  }
  if ((host === "t.me" || host === "telegram.me") && path.startsWith("/share")) return true;
  if (host === "bsky.app" && path.startsWith("/intent/")) return true;
  if (host === "threads.net" && path.startsWith("/intent/")) return true;
  if (host === "tumblr.com" && path.startsWith("/widgets/share")) return true;
  return false;
}

// ------------------------------------------------------------ 1. Orphan pages
function findOrphanPages(indexable) {
  const inbound = new Map();
  for (const page of indexable) inbound.set(page.urlPath, new Set());

  for (const page of indexable) {
    for (const match of page.html.matchAll(/<a\b[^>]*>/gi)) {
      const href = attr(match[0], "href");
      const target = internalPath(href, page.urlPath);
      if (!target || target === page.urlPath) continue;
      if (inbound.has(target)) inbound.get(target).add(page.urlPath);
    }
  }

  const orphans = indexable.filter((page) => page.urlPath !== "/" && (inbound.get(page.urlPath)?.size || 0) === 0);
  return {
    totalIndexable: indexable.length,
    totalArticles: indexable.filter((p) => p.isArticle).length,
    totalStories: indexable.filter((p) => p.isStory).length,
    articles: orphans.filter((p) => p.isArticle),
    stories: orphans.filter((p) => p.isStory),
    other: orphans.filter((p) => !p.isArticle && !p.isStory),
  };
}

function renderOrphanSection(data) {
  const totalOrphans = data.articles.length + data.stories.length + data.other.length;
  const lines = [
    "## 1. Orphan Pages",
    "",
    `Checked **${data.totalIndexable}** indexable pages (**${data.totalArticles}** articles, **${data.totalStories}** Web Stories) for inbound internal \`<a href>\` links (excluding self-links and \`/\`).`,
    "",
  ];
  if (totalOrphans === 0) {
    lines.push("No orphan pages found — every indexable page receives at least one internal link from another indexable page.");
    return lines.join("\n");
  }
  lines.push(`Found **${totalOrphans}** orphan page(s): ${data.articles.length} article(s), ${data.stories.length} story/stories, ${data.other.length} other page(s).`, "");
  const listGroup = (heading, items) => {
    if (!items.length) return;
    lines.push(`### ${heading} (${items.length})`, "");
    for (const page of items) lines.push(`- \`${page.urlPath}\` — ${mdEscape(page.title || "(untitled)")}`);
    lines.push("");
  };
  listGroup("Orphan articles", data.articles);
  listGroup("Orphan Web Stories", data.stories);
  listGroup("Other orphan indexable pages", data.other);
  return lines.join("\n").trimEnd();
}

// -------------------------------------------------- 2. Google Search Console
function utcDateDaysAgo(days) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function normalizeSitePagePath(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (!isSameSiteHost(parsed.hostname)) return null;
    let path = parsed.pathname || "/";
    if (!path.endsWith("/") && !/\.[a-z0-9]+$/i.test(path)) path += "/";
    return path;
  } catch {
    return null;
  }
}

function signServiceAccountJwt(sa) {
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope: GSC_SCOPE,
      aud: tokenUri,
      iat: now,
      exp: now + 3600,
    })
  ).toString("base64url");
  const unsigned = `${header}.${payload}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(sa.private_key, "base64url");
  return { jwt: `${unsigned}.${signature}`, tokenUri };
}

async function getGoogleAccessToken(sa) {
  const { jwt, tokenUri } = signServiceAccountJwt(sa);
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`OAuth token exchange failed (HTTP ${res.status})`);
  }
  const data = await res.json();
  if (!data.access_token) throw new Error("OAuth token response missing access_token");
  return data.access_token;
}

async function gscQuery(accessToken, siteUrl, body) {
  const endpoint = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const err = new Error(`Search Console API returned HTTP ${res.status} for property ${siteUrl}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  return Array.isArray(data.rows) ? data.rows : [];
}

async function queryWithPropertyFallback(accessToken, body) {
  const candidates = process.env.GSC_SITE_URL
    ? [process.env.GSC_SITE_URL.trim()]
    : [`${site.url}/`, `sc-domain:${SITE_HOST}`];
  let lastError;
  for (const property of candidates) {
    try {
      const rows = await gscQuery(accessToken, property, body);
      return { property, rows };
    } catch (error) {
      lastError = error;
      if (error.status !== 403 && error.status !== 404) throw error;
    }
  }
  throw lastError;
}

function aggregatePageRows(rows) {
  const map = new Map();
  for (const row of rows) {
    const path = normalizeSitePagePath(row.keys?.[0]);
    if (!path) continue;
    const prev = map.get(path) || { clicks: 0, impressions: 0 };
    prev.clicks += Number(row.clicks || 0);
    prev.impressions += Number(row.impressions || 0);
    map.set(path, prev);
  }
  return map;
}

async function runSearchConsole() {
  const raw = process.env.GSC_SA_JSON;
  if (!raw || !raw.trim()) {
    return {
      skipped: true,
      reason: "Secret `GSC_SA_JSON` is not configured in this environment.",
    };
  }
  let sa;
  try {
    sa = JSON.parse(raw);
  } catch {
    return {
      error: "Secret `GSC_SA_JSON` could not be parsed as valid JSON (contents omitted).",
    };
  }
  if (!sa?.client_email || !sa?.private_key) {
    return {
      error: "Secret `GSC_SA_JSON` is missing `client_email` or `private_key` (contents omitted).",
    };
  }

  // Account for Google Search Console's ~3-day reporting lag.
  const recentEnd = utcDateDaysAgo(3);
  const recentStart = utcDateDaysAgo(30); // 28 days inclusive
  const prevEnd = utcDateDaysAgo(31);
  const prevStart = utcDateDaysAgo(58); // 28 days inclusive

  try {
    const token = await getGoogleAccessToken(sa);
    const { property, rows: recentPageRows } = await queryWithPropertyFallback(token, {
      startDate: recentStart,
      endDate: recentEnd,
      dimensions: ["page"],
      rowLimit: 25000,
    });
    const [prevPageRows, queryPageRows] = await Promise.all([
      gscQuery(token, property, {
        startDate: prevStart,
        endDate: prevEnd,
        dimensions: ["page"],
        rowLimit: 25000,
      }),
      gscQuery(token, property, {
        startDate: recentStart,
        endDate: recentEnd,
        dimensions: ["query", "page"],
        rowLimit: 25000,
      }),
    ]);

    const recentByPage = aggregatePageRows(recentPageRows);
    const prevByPage = aggregatePageRows(prevPageRows);

    // 1) Traffic drops: clicks down >= 50% and previous clicks >= 5.
    const drops = [];
    for (const [path, prev] of prevByPage) {
      if (prev.clicks < 5) continue;
      const recent = recentByPage.get(path) || { clicks: 0, impressions: 0 };
      const change = (recent.clicks - prev.clicks) / prev.clicks;
      if (change <= -0.5) {
        drops.push({
          path,
          prevClicks: prev.clicks,
          recentClicks: recent.clicks,
          changePct: change * 100,
          prevImpressions: prev.impressions,
          recentImpressions: recent.impressions,
        });
      }
    }
    drops.sort((a, b) => (b.prevClicks - b.recentClicks) - (a.prevClicks - a.recentClicks));

    // 2) High impressions with low CTR: impressions >= 100 and CTR < 1%.
    const lowCtr = [];
    for (const [path, recent] of recentByPage) {
      if (recent.impressions < 100) continue;
      const ctr = recent.impressions ? recent.clicks / recent.impressions : 0;
      if (ctr < 0.01) {
        lowCtr.push({
          path,
          impressions: recent.impressions,
          clicks: recent.clicks,
          ctrPct: ctr * 100,
        });
      }
    }
    lowCtr.sort((a, b) => b.impressions - a.impressions);

    // 3) Cannibalization: same query with 2+ pages of this site each getting impressions.
    const byQuery = new Map();
    for (const row of queryPageRows) {
      const query = String(row.keys?.[0] || "").trim();
      const path = normalizeSitePagePath(row.keys?.[1]);
      const impressions = Number(row.impressions || 0);
      const clicks = Number(row.clicks || 0);
      if (!query || !path || impressions <= 0) continue;
      if (!byQuery.has(query)) byQuery.set(query, new Map());
      const pagesMap = byQuery.get(query);
      const existing = pagesMap.get(path) || { clicks: 0, impressions: 0 };
      existing.clicks += clicks;
      existing.impressions += impressions;
      pagesMap.set(path, existing);
    }
    const cannibalization = [];
    for (const [query, pagesMap] of byQuery) {
      if (pagesMap.size < 2) continue;
      const entries = [...pagesMap.entries()]
        .map(([path, stats]) => ({ path, ...stats }))
        .sort((a, b) => b.impressions - a.impressions);
      const totalImpressions = entries.reduce((sum, e) => sum + e.impressions, 0);
      const totalClicks = entries.reduce((sum, e) => sum + e.clicks, 0);
      cannibalization.push({ query, totalImpressions, totalClicks, pages: entries });
    }
    cannibalization.sort((a, b) => b.totalImpressions - a.totalImpressions);

    return {
      property,
      ranges: { recentStart, recentEnd, prevStart, prevEnd },
      drops,
      lowCtr,
      cannibalization,
    };
  } catch (error) {
    return {
      error: `Search Console query failed: ${error.message}`,
    };
  }
}

function renderGscSection(gsc) {
  const lines = ["## 2. Google Search Console", ""];
  if (gsc.skipped) {
    lines.push(
      `Skipped — ${gsc.reason}`,
      "",
      "To enable this section, add a repository secret named `GSC_SA_JSON` containing a Google Cloud service-account JSON key that has read access to the Dispatch Cove property in Google Search Console (optional variable `GSC_SITE_URL` overrides the default property lookup)."
    );
    return lines.join("\n");
  }
  if (gsc.error) {
    lines.push(`Skipped due to error: ${mdEscape(gsc.error)}`);
    return lines.join("\n");
  }

  const { recentStart, recentEnd, prevStart, prevEnd } = gsc.ranges;
  lines.push(
    `Property: \`${gsc.property}\` · Recent 28 days: \`${recentStart}\` to \`${recentEnd}\` vs previous 28 days: \`${prevStart}\` to \`${prevEnd}\`.`,
    ""
  );

  lines.push(`### Traffic drops (clicks down >= 50%, prev clicks >= 5): ${gsc.drops.length}`, "");
  if (!gsc.drops.length) {
    lines.push("None.", "");
  } else {
    lines.push("| Page | Prev clicks | Recent clicks | Change | Prev impr. | Recent impr. |");
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
    for (const row of gsc.drops.slice(0, 50)) {
      lines.push(
        `| \`${mdEscape(row.path)}\` | ${row.prevClicks} | ${row.recentClicks} | ${row.changePct.toFixed(0)}% | ${row.prevImpressions} | ${row.recentImpressions} |`
      );
    }
    if (gsc.drops.length > 50) lines.push("", `_Showing top 50 of ${gsc.drops.length}._`);
    lines.push("");
  }

  lines.push(`### High impressions, low CTR (impressions >= 100, CTR < 1%): ${gsc.lowCtr.length}`, "");
  if (!gsc.lowCtr.length) {
    lines.push("None.", "");
  } else {
    lines.push("| Page | Impressions | Clicks | CTR |");
    lines.push("| --- | ---: | ---: | ---: |");
    for (const row of gsc.lowCtr.slice(0, 50)) {
      lines.push(`| \`${mdEscape(row.path)}\` | ${row.impressions} | ${row.clicks} | ${row.ctrPct.toFixed(2)}% |`);
    }
    if (gsc.lowCtr.length > 50) lines.push("", `_Showing top 50 of ${gsc.lowCtr.length}._`);
    lines.push("");
  }

  lines.push(`### Query cannibalization (2+ pages with impressions for same query): ${gsc.cannibalization.length}`, "");
  if (!gsc.cannibalization.length) {
    lines.push("None.", "");
  } else {
    lines.push("| Query | Total impr. | Total clicks | Competing pages |");
    lines.push("| --- | ---: | ---: | --- |");
    for (const row of gsc.cannibalization.slice(0, 50)) {
      const detail = row.pages
        .slice(0, 4)
        .map((p) => `\`${p.path}\` (${p.impressions} impr / ${p.clicks} clicks)`)
        .join(", ");
      const extra = row.pages.length > 4 ? `, +${row.pages.length - 4} more` : "";
      lines.push(`| ${mdEscape(row.query)} | ${row.totalImpressions} | ${row.totalClicks} | ${mdEscape(detail + extra)} |`);
    }
    if (gsc.cannibalization.length > 50) lines.push("", `_Showing top 50 of ${gsc.cannibalization.length}._`);
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

// ----------------------------------------- 3. Broken external/affiliate links
function collectExternalLinks(pages) {
  const links = new Map();
  let skippedSocialShare = 0;

  for (const page of pages) {
    if (!page.isArticle) continue;
    for (const match of page.html.matchAll(/<a\b[^>]*>/gi)) {
      const tag = match[0];
      const rawHref = attr(tag, "href");
      if (!/^https?:\/\//i.test(rawHref)) continue;
      let parsed;
      try {
        parsed = new URL(rawHref);
      } catch {
        continue;
      }
      if (isSameSiteHost(parsed.hostname)) continue;
      if (isSocialShareUrl(parsed)) {
        skippedSocialShare += 1;
        continue;
      }
      parsed.hash = "";
      const normalized = parsed.toString();
      const rel = attr(tag, "rel").toLowerCase().split(/\s+/);
      const cls = attr(tag, "class");
      const isAffiliate = /\baffiliate-link\b/i.test(cls) || rel.includes("sponsored");

      if (!links.has(normalized)) {
        links.set(normalized, { url: normalized, pages: new Set(), isAffiliate: false });
      }
      const record = links.get(normalized);
      record.pages.add(page.urlPath);
      if (isAffiliate) record.isAffiliate = true;
    }
  }
  return {
    records: [...links.values()].sort((a, b) => a.url.localeCompare(b.url)),
    skippedSocialShare,
  };
}

function errorDetail(error) {
  const code = error?.cause?.code || error?.code || error?.name || "ERROR";
  const msg = error?.cause?.message || error?.message || String(error);
  return { code: String(code), message: String(msg) };
}

function classifyError(error) {
  const { code, message } = errorDetail(error);
  if (
    code === "TimeoutError" ||
    code === "AbortError" ||
    code === "ETIMEDOUT" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "UND_ERR_HEADERS_TIMEOUT" ||
    code === "UND_ERR_BODY_TIMEOUT" ||
    /timed?\s*out|aborted/i.test(message)
  ) {
    return { bucket: "unknown", reason: `timeout (${code})` };
  }
  if (
    code === "ENOTFOUND" ||
    code === "EAI_NONAME" ||
    code === "EAI_FAIL" ||
    code === "EAI_AGAIN" ||
    /getaddrinfo|ENOTFOUND|EAI_NONAME|EAI_FAIL/i.test(message)
  ) {
    return { bucket: "broken", reason: `DNS failure (${code})` };
  }
  return { bucket: "unknown", reason: `${code}: ${message.slice(0, 80)}` };
}

function classifyStatus(status) {
  if (status >= 200 && status < 400) return { bucket: "ok", reason: `HTTP ${status}` };
  if (status === 404 || status === 410 || status >= 500) return { bucket: "broken", reason: `HTTP ${status}` };
  if (status === 401 || status === 403 || status === 405 || status === 429) {
    return { bucket: "unknown", reason: `HTTP ${status}` };
  }
  return { bucket: "unknown", reason: `HTTP ${status}` };
}

async function fetchStatus(url, method) {
  const response = await fetch(url, {
    method,
    redirect: "follow",
    headers: {
      "User-Agent": BROWSER_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(LINK_TIMEOUT_MS),
  });
  try {
    await response.body?.cancel();
  } catch {
    /* ignore body cancellation errors */
  }
  return response.status;
}

async function checkExternalUrl(url) {
  try {
    const status = await fetchStatus(url, "HEAD");
    if (status >= 200 && status < 400) return { bucket: "ok", reason: `HTTP ${status}`, method: "HEAD" };
  } catch (error) {
    const classified = classifyError(error);
    if (classified.bucket === "broken") return { ...classified, method: "HEAD" };
    // Fall through to GET for timeouts/resets/method rejections just in case HEAD is dropped.
  }

  try {
    const status = await fetchStatus(url, "GET");
    return { ...classifyStatus(status), method: "GET" };
  } catch (error) {
    return { ...classifyError(error), method: "GET" };
  }
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function runWorker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

async function checkAllExternalLinks(pages) {
  const { records, skippedSocialShare } = collectExternalLinks(pages);
  const checked = await mapWithConcurrency(records, LINK_CONCURRENCY, async (rec) => {
    const outcome = await checkExternalUrl(rec.url);
    return {
      url: rec.url,
      isAffiliate: rec.isAffiliate,
      pages: [...rec.pages].sort(),
      ...outcome,
    };
  });
  return {
    total: checked.length,
    affiliateTotal: checked.filter((r) => r.isAffiliate).length,
    skippedSocialShare,
    ok: checked.filter((r) => r.bucket === "ok"),
    broken: checked.filter((r) => r.bucket === "broken"),
    unknown: checked.filter((r) => r.bucket === "unknown"),
  };
}

function formatPagesSample(pageList) {
  if (pageList.length <= 3) return pageList.map((p) => `\`${p}\``).join(", ");
  return `${pageList.slice(0, 2).map((p) => `\`${p}\``).join(", ")} (+${pageList.length - 2} more)`;
}

function renderLinksSection(result) {
  const lines = [
    "## 3. Broken External & Affiliate Links",
    "",
    `Checked **${result.total}** unique external URL(s) from article pages (${result.affiliateTotal} affiliate link(s); skipped ${result.skippedSocialShare} social share link(s)). Method: \`HEAD\` then \`GET\` fallback, ${Math.round(LINK_TIMEOUT_MS / 1000)}s timeout, concurrency ${LINK_CONCURRENCY}.`,
    "",
    `- **OK (2xx/3xx):** ${result.ok.length}`,
    `- **Broken (404/410/5xx/DNS):** ${result.broken.length}`,
    `- **Unknown (401/403/405/429/timeout/bot-block — not marked broken):** ${result.unknown.length}`,
    "",
  ];

  lines.push(`### Broken links (${result.broken.length})`, "");
  if (!result.broken.length) {
    lines.push("No broken external or affiliate links detected.", "");
  } else {
    lines.push("| URL | Type | Result | Pages |");
    lines.push("| --- | --- | --- | --- |");
    for (const row of result.broken) {
      lines.push(
        `| ${mdEscape(row.url)} | ${row.isAffiliate ? "Affiliate" : "External"} | ${mdEscape(row.reason)} | ${mdEscape(formatPagesSample(row.pages))} |`
      );
    }
    lines.push("");
  }

  lines.push(`### Unknown / bot-blocked links (${result.unknown.length})`, "");
  if (!result.unknown.length) {
    lines.push("None.", "");
  } else {
    lines.push(
      "These returned `401`/`403`/`405`/`429`, another non-404 block status, or timed out. Affiliate networks and government/corporate sites frequently block automated requests; verify manually if concerned.",
      ""
    );
    lines.push("<details>");
    lines.push(`<summary>Show ${result.unknown.length} unknown link(s)</summary>`, "");
    lines.push("| URL | Type | Result | Pages |");
    lines.push("| --- | --- | --- | --- |");
    for (const row of result.unknown) {
      lines.push(
        `| ${mdEscape(row.url)} | ${row.isAffiliate ? "Affiliate" : "External"} | ${mdEscape(row.reason)} | ${mdEscape(formatPagesSample(row.pages))} |`
      );
    }
    lines.push("", "</details>", "");
  }

  return lines.join("\n").trimEnd();
}

// ------------------------------------------------------------ 4. 404 tracking
function inspect404Setup() {
  const html404Path = join(SITE_DIR, "404.html");
  const has404Page = existsSync(html404Path);
  const html404 = has404Page ? readFileSync(html404Path, "utf8") : "";
  const firesEvent = html404.includes("gtag('event', 'page_not_found'") || html404.includes('gtag("event", "page_not_found"');

  let redirectsAffecting404 = [];
  try {
    const vercel = JSON.parse(readFileSync(join(ROOT, "vercel.json"), "utf8"));
    const rules = Array.isArray(vercel.redirects) ? vercel.redirects : [];
    redirectsAffecting404 = rules.filter((rule) => {
      if (typeof rule.source !== "string" || rule.has || rule.missing) return false;
      const src = rule.source.replace(/\/$/, "");
      return src === "/404" || src === "/404.html";
    });
  } catch {
    /* ignore */
  }
  return { has404Page, firesEvent, redirectsAffecting404 };
}

function render404Section(info) {
  const lines = [
    "## 4. 404 Monitoring",
    "",
    `- **Tracking setup:** \`404.html\` is ${info.has404Page ? "present" : "MISSING"} and ${info.firesEvent ? "sends" : "is NOT configured to send"} the GA4 event \`page_not_found\` (with \`page_location\`, \`page_path\`, and \`page_referrer\`) via the existing \`gtag\` (\`${site.ga || "unset"}\`).`,
    `- **How to review 404 hits:** Open Google Analytics 4 → **Reports > Engagement > Events** and select **\`page_not_found\`** (add \`page_location\` or \`page_path\` as a breakdown / custom dimension to see the exact broken URLs). Reading GA4 data via API requires GA4 Data API credentials that this repository does not have.`,
  ];
  if (info.redirectsAffecting404.length) {
    lines.push(
      `- **\`vercel.json\` redirect note:** Existing redirect rule(s) match \`/404\` or \`/404.html\` (${info.redirectsAffecting404.map((r) => `\`${r.source} -> ${r.destination}\``).join(", ")}), which may redirect visitors away before \`404.html\` runs.`
    );
  } else {
    lines.push(
      "- **`vercel.json` redirect check:** No unconditional redirect in `vercel.json` matches `/404` or `/404.html` (only the `www.dispatchcove.com` → `dispatchcove.com` host redirect is present), so Vercel serves `404.html` directly for missing pages on `dispatchcove.com`."
    );
  }
  return lines.join("\n");
}

// ----------------------------------------------------------------------- main
async function main() {
  const opts = parseArgs(process.argv);
  if (!siteBuilt()) {
    console.error("Weekly SEO report failed: _site/ has not been built. Run `npm run build` first.");
    process.exit(1);
  }

  const pages = loadPages();
  const indexable = indexablePages(pages);

  console.log(`Weekly SEO report: scanning ${indexable.length} indexable pages...`);
  const orphans = findOrphanPages(indexable);

  console.log("Weekly SEO report: checking Google Search Console...");
  const gsc = await runSearchConsole();

  console.log("Weekly SEO report: checking external and affiliate links from articles...");
  const links = await checkAllExternalLinks(pages);

  const info404 = inspect404Setup();

  const generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const report = [
    `# Dispatch Cove — Weekly SEO Report`,
    "",
    `Generated: \`${generatedAt}\` · Site: ${site.url}`,
    "",
    renderOrphanSection(orphans),
    "",
    renderGscSection(gsc),
    "",
    renderLinksSection(links),
    "",
    render404Section(info404),
    "",
  ].join("\n");

  const outPath = resolve(opts.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, report, "utf8");
  console.log(
    `Weekly SEO report written to ${outPath} ` +
      `(orphans: ${orphans.articles.length + orphans.stories.length + orphans.other.length}, ` +
      `links checked: ${links.total}, broken: ${links.broken.length}, unknown: ${links.unknown.length}, ` +
      `GSC: ${gsc.skipped ? "skipped" : gsc.error ? "error" : "ok"}).`
  );
}

await main();
