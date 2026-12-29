import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import markdownIt from "markdown-it";
import markdownItAnchor from "markdown-it-anchor";
import products from "./src/_data/products.js";
import site from "./src/_data/site.js";

function slugify(value) {
  return String(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function esc(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function productAlt(product) {
  const name = String(product.name || "").trim();
  const detail = String(product.alt || "").trim();
  if (!detail) return name;
  if (detail.toLowerCase().includes(name.toLowerCase())) return detail;
  return `${name}. ${detail}`;
}

function hasLiveHref(product) {
  const href = String(product?.href || "").trim();
  return Boolean(href) && !/^TODO/i.test(href) && href !== "#";
}

function affiliateImageLink(product, imgHtml) {
  return `<a class="product-photo-link affiliate-link" data-product="${esc(product.name)}" data-affiliate="${esc(product.name)}" data-cta-position="product-photo" href="${esc(product.href)}" rel="sponsored nofollow noopener" target="_blank">${imgHtml}</a>`;
}

const productByImage = new Map(
  Object.values(products)
    .filter((product) => product.image)
    .map((product) => [product.image, product])
);

function toIsoDate(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

function toRfc822Date(value) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toUTCString();
}

function assetPath(urlPath) {
  const rel = String(urlPath || "").replace(/^\//, "");
  if (!rel) return "";
  const path = join(import.meta.dirname, "src", rel);
  return existsSync(path) ? path : "";
}

const AFFILIATE_NOTE_TEXT = "We may earn a commission if you buy through our links, at no extra cost to you.";
const AFFILIATE_NOTE_HTML = `<p class="affiliate-note">${AFFILIATE_NOTE_TEXT}</p>\n`;
const AFFILIATE_LINK_RE = /<a\b[^>]*?(?:class="[^"]*\baffiliate-link\b[^"]*"|rel="[^"]*\bsponsored\b[^"]*")[^>]*>/i;

function findAffiliateNoteInsertionPoint(before) {
  const blocks = [
    { open: /<aside\b[^>]*\bclass="[^"]*\bproduct\b[^"]*"[^>]*>/gi, close: "</aside>" },
    { open: /<ul\b[^>]*>/gi, close: "</ul>" },
    { open: /<ol\b[^>]*>/gi, close: "</ol>" },
    { open: /<blockquote\b[^>]*>/gi, close: "</blockquote>" },
    { open: /<p\b[^>]*>/gi, close: "</p>" },
  ];
  for (const { open, close } of blocks) {
    let match;
    let lastUnclosed = -1;
    open.lastIndex = 0;
    while ((match = open.exec(before))) {
      if (!before.slice(match.index).toLowerCase().includes(close)) {
        lastUnclosed = match.index;
      }
    }
    if (lastUnclosed !== -1) return lastUnclosed;
  }
  return before.length;
}

// Grow Trucking affiliate banners (João's official partner link lives in
// products.js). Three different designs rotate through every guide — intro
// after the short answer, mid-article, and a closing box — so existing and
// future autowriter articles carry them without editing each file. Every
// banner labels itself as an affiliate link and discloses the commission.
const GROW_DISCLOSURE =
  "Affiliate link — Dispatch Cove may earn a commission if you sign up, at no extra cost to you.";

function growBanner(variant) {
  const product = products["grow-trucking"];
  if (!product || !hasLiveHref(product)) return "";
  const href = esc(product.href);
  const link = (cls, label) =>
    `<a class="${cls} affiliate-link" data-product="Grow Trucking" data-affiliate="Grow Trucking" data-cta-position="banner-${variant}" href="${href}" rel="sponsored nofollow noopener" target="_blank">${label}</a>`;
  const brand = `<span class="grow-brand"><span class="grow-brand-mark" aria-hidden="true">G</span> Grow Trucking</span>`;
  if (variant === "mid") {
    return `<aside class="product grow-banner grow-banner--mid" aria-label="Grow Trucking dispatch service offer">
      <p class="product-kicker">Sponsored · Dispatch service</p>
      <div class="grow-banner-body">
        ${brand}
        <h3>Let a dedicated dispatcher hunt loads while you drive</h3>
        <ul class="grow-points">
          <li>Dedicated dispatcher for your truck and lanes</li>
          <li>Broker setup, rate confirmations, and invoicing handled</li>
          <li>No long-term contract — stop whenever you want</li>
        </ul>
        ${link("btn grow-cta", "Check if Grow Trucking fits your truck")}
        <p class="grow-disclosure">${GROW_DISCLOSURE}</p>
      </div>
    </aside>`;
  }
  if (variant === "end") {
    return `<aside class="product grow-banner grow-banner--end" aria-label="Grow Trucking dispatch service offer">
      <p class="product-kicker">Sponsored · Dispatch service</p>
      <div class="grow-banner-body">
        ${brand}
        <h3>Ready to stop chasing loads after hours?</h3>
        <p>Grow Trucking books freight, negotiates rates, and runs the paperwork for owner-operators and small fleets — dry van, reefer, flatbed, hotshot, box truck, and power only, with 24/7 support.</p>
        ${link("btn grow-cta", "Talk to Grow Trucking")}
        <p class="grow-disclosure">${GROW_DISCLOSURE}</p>
      </div>
    </aside>`;
  }
  // intro + home/silo wide banner
  return `<aside class="product grow-banner grow-banner--intro" aria-label="Grow Trucking dispatch service offer">
    <p class="product-kicker">Sponsored · Dispatch service</p>
    <div class="grow-banner-body">
      ${brand}
      <h3>Need a dispatcher who works for your truck?</h3>
      <p>Grow Trucking gives you a dedicated dispatcher who finds loads, negotiates rates, and handles the paperwork — so your hours go to driving, not load boards.</p>
      <p class="grow-benefits"><strong>Loads booked for you</strong> <span>· rates negotiated · paperwork handled · no long-term contract · 24/7 support</span></p>
      ${link("btn grow-cta", "See how Grow Trucking dispatch works")}
      <p class="grow-disclosure">${GROW_DISCLOSURE}</p>
    </div>
  </aside>`;
}

// OneWayBIT affiliate banners (João's official partner link lives in
// products.js). Inspection/compliance software — a different job from the
// Grow Trucking dispatch service, so it takes the mid-article slot in
// compliance, ELD, and software guides while Grow keeps intro and closing.
const ONEWAY_DISCLOSURE =
  "Affiliate link — Dispatch Cove may earn a commission if you sign up, at no extra cost to you.";

function onewayBanner(variant) {
  const product = products["onewaybit"];
  if (!product || !hasLiveHref(product)) return "";
  const href = esc(product.href);
  const link = (cls, label) =>
    `<a class="${cls} affiliate-link" data-product="OneWayBIT" data-affiliate="OneWayBIT" data-cta-position="banner-${variant}" href="${href}" rel="sponsored nofollow noopener" target="_blank">${label}</a>`;
  const brand = `<span class="oneway-brand"><span class="oneway-brand-mark" aria-hidden="true">✓</span> OneWayBIT</span>`;
  if (variant === "mid") {
    return `<aside class="product oneway-banner oneway-banner--mid" aria-label="OneWayBIT inspection and compliance software offer">
      <p class="product-kicker">Sponsored · Inspection &amp; compliance software</p>
      <div class="oneway-banner-body">
        ${brand}
        <h3>Run DOT inspections without the paper chase</h3>
        <ul class="oneway-points">
          <li>Digital DOT/BIT inspection workflows for truck and trailer</li>
          <li>Inspection records organized and ready for an officer or auditor</li>
          <li>Made for owner-operators and small fleets</li>
        </ul>
        ${link("btn oneway-cta", "See how OneWayBIT inspections work")}
        <p class="oneway-disclosure">${ONEWAY_DISCLOSURE}</p>
      </div>
    </aside>`;
  }
  // wide banner for tools/compliance shelf
  return `<aside class="product oneway-banner oneway-banner--wide" aria-label="OneWayBIT inspection and compliance software offer">
    <p class="product-kicker">Sponsored · Inspection &amp; compliance software</p>
    <div class="oneway-banner-body">
      ${brand}
      <h3>Inspections done right, records ready when asked</h3>
      <p>OneWayBIT turns DOT and BIT inspections into a digital workflow, so inspection records stay organized instead of buried in paper folders.</p>
      <p class="oneway-benefits"><strong>First month free for new signups</strong> <span>· digital inspection forms · records in one place · built for small fleets</span></p>
      ${link("btn oneway-cta", "Try OneWayBIT for your inspections")}
      <p class="oneway-disclosure">${ONEWAY_DISCLOSURE}</p>
    </div>
  </aside>`;
}

const ONEWAY_SILOS = new Set(["compliance", "software"]);

const ONEWAY_SLUGS = ["detention-pay-trucking", "carrier-setup-with-brokers"];

function usesOnewayMid(silo, url) {
  const u = String(url || "");
  return ONEWAY_SILOS.has(String(silo || "")) || /eld/i.test(u)
    || ONEWAY_SLUGS.some((slug) => u.includes(slug));
}

// CFX Factoring affiliate banners (João's official referral link lives in
// products.js). Freight factoring is a cash-flow job, separate from Grow's
// dispatch service and OneWayBIT compliance: CFX takes the mid slot in
// factoring/cash-flow guides, and a slim late strip elsewhere so every guide
// carries it without stacking three full banners together. No price/rate in
// banners; claims are limited to CFX's official factoring page.
const CFX_DISCLOSURE =
  "Affiliate link — Dispatch Cove may earn a commission if you sign up, at no extra cost to you.";

function cfxBanner(variant) {
  const product = products["cfx-factoring"];
  if (!product || !hasLiveHref(product)) return "";
  const href = esc(product.href);
  const link = (cls, label) =>
    `<a class="${cls} affiliate-link" data-product="CFX Factoring" data-affiliate="CFX Factoring" data-cta-position="banner-${variant}" href="${href}" rel="sponsored nofollow noopener" target="_blank">${label}</a>`;
  const brand = `<span class="cfx-brand"><span class="cfx-brand-mark" aria-hidden="true">$</span> CFX Factoring</span>`;
  if (variant === "mid") {
    return `<aside class="product cfx-banner cfx-banner--mid" aria-label="CFX Factoring freight factoring offer">
      <p class="product-kicker">Sponsored · Freight factoring</p>
      <div class="cfx-banner-body">
        ${brand}
        <h3>Delivered today? Don't wait on broker terms to get paid</h3>
        <ul class="cfx-points">
          <li>Up to 98% of a verified invoice advanced the same day</li>
          <li>Free broker credit check and a dedicated account manager</li>
          <li>Flat-rate pricing, with non-recourse options if a broker goes bankrupt</li>
        </ul>
        ${link("btn cfx-cta", "See how CFX same-day factoring works")}
        <p class="cfx-disclosure">${CFX_DISCLOSURE}</p>
      </div>
    </aside>`;
  }
  if (variant === "slim") {
    return `<aside class="product cfx-banner cfx-banner--slim" aria-label="CFX Factoring freight factoring offer">
      <div class="cfx-banner-body">
        ${brand}
        <p><strong>Cash flow tight between settlements?</strong> CFX advances up to 98% of a verified freight invoice the same day, with a free broker credit check.</p>
        ${link("btn cfx-cta", "Check CFX Factoring")}
        <p class="cfx-disclosure">${CFX_DISCLOSURE}</p>
      </div>
    </aside>`;
  }
  // wide banner for home/factoring shelf
  return `<aside class="product cfx-banner cfx-banner--wide" aria-label="CFX Factoring freight factoring offer">
    <p class="product-kicker">Sponsored · Freight factoring</p>
    <div class="cfx-banner-body">
      ${brand}
      <h3>Turn delivered invoices into working capital</h3>
      <p>CFX Factoring is built for owner-operators and fleets who cannot wait 30, 60, or 90 days for broker payment: upload the rate confirmation and BOL, get the paperwork verified, and receive an advance the same day.</p>
      <p class="cfx-benefits"><strong>Up to 98% advanced same day</strong> <span>· free broker credit checks · dedicated account manager · non-recourse options</span></p>
      ${link("btn cfx-cta", "Start with CFX Factoring")}
      <p class="cfx-disclosure">${CFX_DISCLOSURE}</p>
    </div>
  </aside>`;
}

const CFX_MID_SLUGS = [
  "trucking-invoice-software",
  "detention-pay-trucking",
  "check-broker-credit-before-you-book",
  "lumper-fees-who-pays",
  "break-even-freight-rate",
];

function usesCfxMid(silo, url) {
  const u = String(url || "");
  return String(silo || "") === "factoring"
    || /factoring|cash-flow|invoice/i.test(u)
    || CFX_MID_SLUGS.some((slug) => u.includes(slug));
}

function withGrowBanners(content, silo, url) {
  const html = String(content ?? "");
  if (!html || html.includes("grow-banner")) return html;
  const headings = [...html.matchAll(/<h2\b[^>]*>/gi)].map((m) => m.index);
  if (headings.length < 3) return html + growBanner("end");
  const introAt = headings[1]; // right after the short-answer section
  const midIdx = Math.min(headings.length - 2, Math.max(2, Math.floor(headings.length * 0.55)));
  const midAt = headings[midIdx];
  // Mid slot goes to the offer that fits the reading intent: OneWayBIT for
  // compliance/ELD/software, CFX for factoring/cash-flow, otherwise Grow.
  // Grow always keeps intro and closing, so dispatcher-hiring intent stays
  // Grow territory. When CFX is not the mid offer, a slim CFX strip sits at a
  // late heading, spaced away from the other banners instead of stacked.
  const cfxMid = usesCfxMid(silo, url) && !usesOnewayMid(silo, url);
  const midBanner = usesOnewayMid(silo, url)
    ? onewayBanner("mid")
    : cfxMid
      ? cfxBanner("mid")
      : growBanner("mid");
  let out = html.slice(0, introAt) + growBanner("intro") + html.slice(introAt, midAt)
    + midBanner;
  if (!cfxMid) {
    const lateIdx = Math.min(
      headings.length - 1,
      Math.max(midIdx + 1, Math.floor(headings.length * 0.82)),
    );
    const lateAt = headings[lateIdx];
    if (lateAt > midAt) {
      out += html.slice(midAt, lateAt) + cfxBanner("slim") + html.slice(lateAt);
    } else {
      out += html.slice(midAt) + cfxBanner("slim");
    }
  } else {
    out += html.slice(midAt);
  }
  out += growBanner("end");
  return out;
}

// Affiliate banners on calculator/tool pages (João, 2026-12-16): each tool
// carries the offer that matches its job — CFX for factoring/cash-flow/cost,
// Grow for dispatch/loads/revenue, OneWayBIT for compliance/inspection/ELD.
// Primary banner sits right after the calculator, an optional slim/closing
// second banner before the FAQ, never stacked. A future tool gets its banner
// from the slug keywords below; add an explicit entry here when a tool mixes
// intents. No price in banners; links only from products.js.
const TOOL_AFFILIATES = {
  "factoring-cost": ["cfx"],
  "dispatch-fee": ["grow"],
  "load-profit": ["grow", "cfx-slim"],
  "true-rate-per-mile": ["grow", "cfx-slim"],
  "cost-per-mile": ["cfx", "grow-end"],
};

function toolAffiliatesFor(url) {
  const slug = String(url || "").replace(/^\/tools\//, "").replace(/\/$/, "");
  if (TOOL_AFFILIATES[slug]) return TOOL_AFFILIATES[slug];
  if (/inspection|compliance|eld|safety|dvir|bit\b/.test(slug)) return ["oneway"];
  if (/factoring|cash|invoice|payment|pay\b/.test(slug)) return ["cfx"];
  if (/dispatch|load|rate|revenue|mile|profit|cost/.test(slug)) return ["grow"];
  return [];
}

function toolBannerHtml(kind) {
  if (kind === "grow") return growBanner("mid");
  if (kind === "grow-end") return growBanner("end");
  if (kind === "cfx") return cfxBanner("mid");
  if (kind === "cfx-slim") return cfxBanner("slim");
  if (kind === "oneway") return onewayBanner("mid");
  return "";
}

function withToolBanners(content, url) {
  const html = String(content ?? "");
  const kinds = toolAffiliatesFor(url);
  if (!html || !kinds.length) return html;
  if (/grow-banner|oneway-banner|cfx-banner/.test(html)) return html;
  const headings = [...html.matchAll(/<h2\b[^>]*>/gi)].map((m) => m.index);
  // headings[0] is the calculator itself; the primary banner goes right
  // after the calculator block, before the first explanation heading.
  const primaryAt = headings.length > 1 ? headings[1] : html.length;
  let out = html.slice(0, primaryAt) + AFFILIATE_NOTE_HTML + toolBannerHtml(kinds[0]);
  if (kinds[1]) {
    const faqAt = html.indexOf('id="faq-title"');
    const secondaryAt = faqAt === -1 ? html.length : html.lastIndexOf("<h2", faqAt);
    if (secondaryAt > primaryAt) {
      out += html.slice(primaryAt, secondaryAt) + toolBannerHtml(kinds[1])
        + html.slice(secondaryAt);
      return out;
    }
    out += html.slice(primaryAt) + toolBannerHtml(kinds[1]);
    return out;
  }
  out += html.slice(primaryAt);
  return out;
}

function withAffiliateNote(content) {
  const html = String(content ?? "");
  if (!html || html.includes('class="affiliate-note"') || html.includes("class='affiliate-note'")) return html;
  const match = html.match(AFFILIATE_LINK_RE);
  if (!match || match.index == null) return html;
  const insertAt = findAffiliateNoteInsertionPoint(html.slice(0, match.index));
  return html.slice(0, insertAt) + AFFILIATE_NOTE_HTML + html.slice(insertAt);
}


// VideoObject schema (João, 2026-12-16): when an article embeds a YouTube
// video (the light yt-play facade with data-yt, a youtube watch/embed URL, or
// frontmatter videoId/youtubeId/video), emit a valid VideoObject JSON-LD so
// Search Console / Google can index the video on the article page. The ID is
// only ever read from the existing embed/frontmatter — never invented.
// uploadDate: frontmatter videoUploadDate/videoDate when known; otherwise the
// article date is used as a documented approximation (the video is produced
// for the article and uploaded after it). Duration comes from frontmatter
// videoDuration (seconds or ISO 8601) or the facade aria-label/figcaption.
function youtubeIdFrom(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^[A-Za-z0-9_-]{6,20}$/.test(text)) return text;
  const match = text.match(/(?:youtube\.com\/(?:watch\?[^"'\s]*\bv=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,20})/i);
  return match ? match[1] : "";
}

function videoDurationIso(value, html) {
  const raw = String(value || "").trim();
  if (/^PT(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?$/.test(raw) && raw !== "PT") return raw;
  let seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    const label = String(html || "").match(/\bin\s+(\d+(?:\.\d+)?)\s+seconds?\b/i)
      || String(html || "").match(/\b(\d+(?:\.\d+)?)\s*(?:seconds?|segundos?)\b/i);
    seconds = label ? Number(label[1]) : 0;
  }
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `PT${minutes ? `${minutes}M` : ""}${rest || !minutes ? `${rest}S` : ""}`;
}

function videoObjectJsonLd(content, title, description, date, videoId, youtubeId, video) {
  const html = String(content || "");
  const videoData = video && typeof video === "object" ? video : {};
  const id = youtubeIdFrom(videoId) || youtubeIdFrom(youtubeId)
    || youtubeIdFrom(videoData.id) || youtubeIdFrom(videoData.youtubeId) || youtubeIdFrom(videoData.url)
    || (html.match(/\bdata-yt="([A-Za-z0-9_-]{6,20})"/) || [])[1]
    || youtubeIdFrom(html);
  if (!id) return "";
  const iframeTitle = (html.match(/iframe\.title\s*=\s*"([^"]+)"/) || [])[1];
  const uploadDate = toIsoDate(videoData.uploadDate || videoData.date) || toIsoDate(date);
  const duration = videoDurationIso(videoData.duration, html);
  const node = {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: String(videoData.title || iframeTitle || title || "").trim(),
    description: String(videoData.description || description || title || "").trim(),
    thumbnailUrl: [`https://i.ytimg.com/vi/${id}/hqdefault.jpg`],
    ...(uploadDate ? { uploadDate } : {}),
    ...(duration ? { duration } : {}),
    contentUrl: `https://www.youtube.com/watch?v=${id}`,
    embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
  };
  if (!node.name || !node.description) return "";
  return JSON.stringify(node).replace(/</g, "\\u003c");
}

export default function (eleventyConfig) {
  eleventyConfig.addPassthroughCopy({ "src/assets": "assets" });
  // Alt/WebP guard (2026-12-14): if a .webp sibling exists for an article/author
  // image, serve the WebP even when older/autowriter markup still says .jpg.
  eleventyConfig.addTransform("webpImages", (content, outputPath) => {
    if (!outputPath || !outputPath.endsWith(".html")) return content;
    return content.replace(/\/assets\/images\/(articles|authors)\/([A-Za-z0-9-]+)\.jpg/g, (m, dir, name) =>
      existsSync(join(import.meta.dirname, "src", "assets", "images", dir, `${name}.webp`))
        ? `/assets/images/${dir}/${name}.webp`
        : m);
  });
  eleventyConfig.addPassthroughCopy({ public: "." });

  const markdown = markdownIt({
    html: true,
    linkify: false,
    typographer: true,
  });
  markdown.use(markdownItAnchor, {
    slugify,
    level: 2,
    permalink: false,
  });

  const defaultLinkOpen = markdown.renderer.rules.link_open
    || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
  markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const href = token.attrGet("href") || "";
    if (/^https?:\/\//i.test(href)) {
      let host = "";
      try {
        host = new URL(href).hostname.toLowerCase().replace(/^www\./, "");
      } catch {
        host = "";
      }
      const ownHost = new URL(site.url).hostname.toLowerCase().replace(/^www\./, "");
      const ownSite = host === ownHost;
      const authority = host.endsWith(".gov") || host.endsWith(".edu") || host.endsWith(".gov.uk") || host.endsWith(".ac.uk");
      const sponsored = token.attrGet("rel")?.includes("sponsored") || /\baffiliate-link\b/.test(token.attrGet("class") || "");
      token.attrSet("target", "_blank");
      if (sponsored) {
        token.attrSet("rel", "sponsored nofollow noopener");
        const existing = token.attrGet("class") || "";
        if (!/(^|\s)affiliate-link(\s|$)/.test(existing)) {
          token.attrSet("class", `${existing} affiliate-link`.trim());
        }
      } else if (ownSite || authority) token.attrSet("rel", "noopener");
      else token.attrSet("rel", "nofollow noopener");
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };
  const defaultImage = markdown.renderer.rules.image
    || ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
  markdown.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const src = token.attrGet("src") || "";
    const product = productByImage.get(src);
    if (!product || !hasLiveHref(product)) return defaultImage(tokens, idx, options, env, self);
    const img = `<img class="product-photo" src="${esc(src)}" alt="${esc(productAlt(product))}" loading="lazy" decoding="async">`;
    return affiliateImageLink(product, img);
  };
  eleventyConfig.setLibrary("md", markdown);

  eleventyConfig.addCollection("storyGuides", (api) =>
    api.getFilteredByTag("guide")
      .filter((item) => item.data.story && item.data.story.slug && item.data.story.pages)
      .sort((a, b) => String(a.data.title || "").localeCompare(String(b.data.title || "")))
  );
  eleventyConfig.addFilter("inSilo", (guides, slug) =>
    (guides || []).filter((post) => post.data.silo === slug)
  );
  eleventyConfig.addFilter("byAuthor", (guides, authorId) => {
    const list = (guides || []).filter((post) => post.data.authorId === authorId);
    const byRecent = (a, b) => {
      const ta = new Date(a.data.updated || a.data.date || 0).getTime();
      const tb = new Date(b.data.updated || b.data.date || 0).getTime();
      if (tb !== ta) return tb - ta;
      return String(a.data.title || "").localeCompare(String(b.data.title || ""));
    };
    return list.sort(byRecent);
  });
  eleventyConfig.addFilter("recommend", (guides, currentUrl, silo) => {
    const list = (guides || []).filter((post) => post.url !== currentUrl && post.data.hero);
    const byRecent = (a, b) => {
      const ta = new Date(a.data.updated || a.data.date || 0).getTime();
      const tb = new Date(b.data.updated || b.data.date || 0).getTime();
      if (tb !== ta) return tb - ta;
      return String(a.data.title || "").localeCompare(String(b.data.title || ""));
    };
    const same = list.filter((post) => post.data.silo === silo).sort(byRecent);
    const other = list.filter((post) => post.data.silo !== silo).sort(byRecent);
    return [...same, ...other].slice(0, 3);
  });
  eleventyConfig.addFilter("withAffiliateNote", withAffiliateNote);
  eleventyConfig.addFilter("videoObjectJsonLd", videoObjectJsonLd);
  eleventyConfig.addFilter("withGrowBanners", withGrowBanners);
  eleventyConfig.addFilter("withToolBanners", withToolBanners);
  // Wide banner for home/shelf pages; emits the commission note first so it
  // always precedes the first affiliate link on the page.
  eleventyConfig.addShortcode("growBanner", () => AFFILIATE_NOTE_HTML + growBanner("intro"));
  eleventyConfig.addShortcode("onewayBanner", () => onewayBanner("wide"));
  eleventyConfig.addShortcode("cfxBanner", () => cfxBanner("wide"));
  eleventyConfig.addFilter("isoDate", toIsoDate);
  eleventyConfig.addFilter("sitemapLastmod", (item, collections) => {
    let latest = toIsoDate(item.data.updated || item.data.date || "2026-11-26");
    const guides = collections.guide || [];
    let listed = [];
    if (item.url === "/") listed = guides;
    else if (item.url === "/stories/") listed = collections.storyGuides || [];
    else if (String(item.inputPath || "").endsWith("/silo.njk")) {
      listed = guides.filter((post) => "/" + post.data.silo + "/" === item.url && post.url !== item.url);
    }
    for (const post of listed) {
      const published = toIsoDate(post.data.date || post.date);
      if (published > latest) latest = published;
    }
    return latest;
  });
  // Google image sitemap extension: one hero/main image per page, only if the
  // file really exists in src/ or public/ (returns a site-relative path or "").
  eleventyConfig.addFilter("sitemapImage", (item) => {
    const data = item.data || {};
    const guide = data.guide && data.guide.data ? data.guide.data : null; // Web Story pages
    const candidates = [];
    if (guide && guide.story && guide.story.slug) {
      candidates.push(`/assets/images/stories/${guide.story.slug}.webp`);
    }
    for (const base of [data.hero, data.lcp]) {
      if (base) candidates.push(`${base}-1600.webp`, `${base}-800.webp`);
    }
    if (data.ogImage) candidates.push(data.ogImage);
    for (const candidate of candidates) {
      const rel = String(candidate).replace(/^\//, "");
      if (!rel.startsWith("assets/") && !rel.startsWith("public/")) continue;
      if (existsSync(join(import.meta.dirname, "src", rel)) || existsSync(join(import.meta.dirname, "public", rel))) {
        return `/${rel}`;
      }
    }
    return "";
  });
  eleventyConfig.addFilter("rfc822Date", toRfc822Date);
  eleventyConfig.addFilter("assetMime", (urlPath) => {
    const ext = String(urlPath || "").split(".").pop().toLowerCase();
    return { webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif" }[ext] || "image/jpeg";
  });
  eleventyConfig.addFilter("assetLength", (urlPath) => {
    const path = assetPath(urlPath);
    return path ? statSync(path).size : 0;
  });
  eleventyConfig.addCollection("feedPosts", (api) =>
    api.getFilteredByTag("guide")
      .filter((item) => item.url && item.data.title)
      .toSorted((a, b) => {
        const ta = new Date(a.date || a.data.date || 0).getTime();
        const tb = new Date(b.date || b.data.date || 0).getTime();
        if (tb !== ta) return tb - ta;
        return String(a.data.title || "").localeCompare(String(b.data.title || ""));
      })
      .slice(0, 30)
  );
  eleventyConfig.addFilter("prettyDate", (value) => {
    const iso = toIsoDate(value);
    if (!iso) return "";
    const [year, month, day] = iso.split("-").map(Number);
    return new Intl.DateTimeFormat("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(year, month - 1, day)));
  });

  eleventyConfig.addShortcode("product", (id) => {
    const product = products[id];
    if (!product) {
      throw new Error(`Unknown product "${id}"`);
    }
    const live = hasLiveHref(product);
    // No visible placeholder before an affiliate program is approved: the box appears once products.js has a real href.
    if (!live) return "";
    const points = product.points
      .map((point) => `<li>${esc(point)}</li>`)
      .join("");
    const photo = product.image
      ? `<img class="product-photo" src="${esc(product.image)}" width="${product.width || ""}" height="${product.height || ""}" alt="${esc(productAlt(product))}" loading="lazy" decoding="async">`
      : "";
    const photoBlock = photo
      ? (live ? affiliateImageLink(product, photo) : photo)
      : "";
    const cta = live
      ? `<a class="btn affiliate-link" data-product="${esc(product.name)}" data-affiliate="${esc(product.name)}" data-cta-position="product-box" href="${esc(product.href)}" rel="sponsored nofollow noopener" target="_blank">${esc(product.cta)}</a>`
      : `<p class="product-todo">TODO: affiliate URL pending for ${esc(product.name)}. This box has no live offer link yet.</p>`;
    return `<aside class="product" aria-label="${esc(product.name)} offer">
      <p class="product-kicker">${live ? "Seller offer · Affiliate link" : "Seller offer · Affiliate link pending"}</p>
      <div class="product-layout">
        ${photoBlock}
        <div>
          <h3>${esc(product.name)}</h3>
          <p>${esc(product.summary)}</p>
          <ul>${points}</ul>
          ${cta}
          <p class="product-caption">${esc(product.caption)}</p>
        </div>
      </div>
    </aside>`;
  });

  return {
    htmlTemplateEngine: "njk",
    markdownTemplateEngine: "njk",
    dir: {
      input: "src",
      output: "_site",
      includes: "_includes",
      data: "_data",
    },
  };
}
