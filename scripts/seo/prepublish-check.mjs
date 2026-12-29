// Pre-publish SEO checks. WARNINGS ONLY: this script always exits 0, even if it
// crashes on a bug of its own (it prints the crash and carries on), so it can
// never fail the Vercel build. Real breakage is still caught by check-site.js.
//
// Checks (articles unless noted):
//   - rendered <title> longer than 60 characters
//   - meta description longer than 160 or shorter than 70 characters
//   - two indexable pages sharing the same <title> or the same meta description
//   - two articles that probably target the same search intent
//
// Output: `::warning::` lines inside GitHub Actions, otherwise `SEO warning:` lines.
// If SEO_WARNINGS_MD=<path> is set, the warnings are also written there as markdown
// (the file is git-ignored by pattern; never commit it).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { indexablePages, loadPages, printWarning, siteBuilt } from "./lib.mjs";

const MAX_TITLE = 60;
const MAX_DESCRIPTION = 160;
const MIN_DESCRIPTION = 70;

// Search-intent overlap: two articles are "likely the same intent" when the
// Jaccard similarity of their normalized keyword tokens (title + slug words,
// stop-words removed, light plural stemming) is >= 0.6. 0.6 means they share
// about three of every five distinct keywords. Calibrated on the current site:
// at 0.4 it flags pairs such as "box truck cost per mile" vs "hotshot cost per
// mile" (different intents, shared template words), so 0.6 keeps only strong
// overlaps. It is a heuristic, so it only ever warns.
const INTENT_JACCARD = 0.6;
// Tiny token sets make Jaccard meaningless (2 shared of 3 = 0.67), so require
// a minimum number of shared tokens as well.
const INTENT_MIN_SHARED = 3;

const STOP = new Set(
  ("the and for with your you how what when which that this from are can into does is vs best guide guides " +
    "worth it why who before after more about should have has not use using way ways tips right fits fit choose " +
    "new need needs get make").split(/\s+/)
);

function tokens(text) {
  const out = new Set();
  const clean = String(text || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  for (let word of clean.split(/[^a-z0-9]+/)) {
    if (word.length < 3 || STOP.has(word)) continue;
    if (word.length > 4 && word.endsWith("ies")) word = `${word.slice(0, -3)}y`;
    else if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) word = word.slice(0, -1);
    if (!STOP.has(word)) out.add(word);
  }
  return out;
}

function jaccard(a, b) {
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  const union = a.size + b.size - shared;
  return { shared, score: union ? shared / union : 0 };
}

function groupBy(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  }
  return map;
}

function run() {
  if (!siteBuilt()) {
    console.log("SEO pre-publish check skipped: _site/ has not been built.");
    return [];
  }
  const pages = indexablePages(loadPages());
  const articles = pages.filter((page) => page.isArticle);
  const warnings = [];

  for (const page of articles) {
    if (page.title.length > MAX_TITLE) {
      warnings.push(`${page.urlPath} SEO title is ${page.title.length} chars (max ${MAX_TITLE}): "${page.title}"`);
    }
    const length = page.description.length;
    if (length > MAX_DESCRIPTION) {
      warnings.push(`${page.urlPath} meta description is ${length} chars (max ${MAX_DESCRIPTION})`);
    } else if (length < MIN_DESCRIPTION) {
      warnings.push(`${page.urlPath} meta description is ${length} chars (min ${MIN_DESCRIPTION})`);
    }
  }

  for (const [title, group] of groupBy(pages, (page) => page.title.toLowerCase())) {
    if (group.length > 1) {
      warnings.push(`Duplicate title on ${group.map((page) => page.urlPath).join(", ")}: "${group[0].title}"`);
    }
  }
  for (const [, group] of groupBy(pages, (page) => page.description.toLowerCase())) {
    if (group.length > 1) {
      warnings.push(`Duplicate meta description on ${group.map((page) => page.urlPath).join(", ")}: "${group[0].description.slice(0, 80)}..."`);
    }
  }

  const keyed = articles.map((page) => ({
    page,
    tokens: tokens(`${page.h1 || page.title} ${page.urlPath.split("/").filter(Boolean).pop().replace(/-/g, " ")}`),
  }));
  for (let i = 0; i < keyed.length; i += 1) {
    for (let j = i + 1; j < keyed.length; j += 1) {
      const { shared, score } = jaccard(keyed[i].tokens, keyed[j].tokens);
      if (score >= INTENT_JACCARD && shared >= INTENT_MIN_SHARED) {
        warnings.push(
          `Possible keyword cannibalization (token overlap ${score.toFixed(2)}): ${keyed[i].page.urlPath} and ${keyed[j].page.urlPath} may target the same intent`
        );
      }
    }
  }
  console.log(`SEO pre-publish check: ${articles.length} articles, ${pages.length} indexable pages, ${warnings.length} warning(s).`);
  return warnings;
}

let warnings = [];
try {
  warnings = run();
  for (const warning of warnings) printWarning(warning);
  const target = process.env.SEO_WARNINGS_MD;
  if (target) {
    const path = resolve(target);
    mkdirSync(dirname(path), { recursive: true });
    const body = warnings.length
      ? warnings.map((warning) => `- ${warning}`).join("\n")
      : "No SEO warnings.";
    writeFileSync(path, `# SEO pre-publish warnings\n\n${body}\n`);
    console.log(`SEO warnings written to ${path}`);
  }
} catch (error) {
  console.log(`SEO pre-publish check crashed (ignored, build continues): ${error?.stack || error}`);
}
process.exit(0);
