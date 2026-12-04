// Backfill unique portrait images for existing Dispatch Cove Web Stories.
// Usage: node scripts/autowriter/fill-story-images.mjs
// Uses PIXABAY_API_KEY or ~/.secrets/pixabay_api_key. Never logs the key.
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import yaml from "js-yaml";
import sharp from "sharp";

const ROOT = join(import.meta.dirname, "..", "..");
const SRC = join(ROOT, "src");
const IMG = join(SRC, "assets", "images");
const STORIES = join(IMG, "stories");
const UA = "DispatchCoveBot/1.0 (+https://dispatchcove.com/contact/)";
const LOG = join(ROOT, "..", "dc-story-fix-notes", "fill-log.json");

function loadPixabayKey() {
  const fromEnv = (process.env.PIXABAY_API_KEY || "").trim();
  if (fromEnv) return fromEnv;
  const p = join(process.env.HOME || "", ".secrets", "pixabay_api_key");
  if (existsSync(p)) return readFileSync(p, "utf8").trim();
  return "";
}
const PIXABAY = loadPixabayKey();
const usedIds = new Set();
const usedSha = new Set();
const report = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[fill-stories]", ...a);

const JUNK = /poster|painting|drawing|illustration|engraving|lithograph|map\b|specimen|logo|diagram|coat of arms|flag|film|movie|catalog|catalogue|page \d|book cover|scan|statue|temple|church|cathedral|saint|god|goddess|shrine|buddha|krishna|shiva|ganesh|idol|deity|religio|bible|cross\b|crucifix|portrait of|stamp|coin|advert|\bad\b|magazine|newspaper|screenshot|ui mock|mannequin|figurine|ornament|christmas|schoolboy|schoolgirl|child\b|kid\b|perfume|fashion|model\b|jeep|suv\b|sedan|classic car|vintage car|texaco|exxon|shell oil|football|soccer|referee|sport|matchstick|flame|eiffel|nurse|skeleton|yoga|stretching|wireframe|mockup|ios\b|still life|flower|bouquet|apple|orchard|chef|vegan|fine dining|restaurant|literature|book pages|decoration|dummy|train\b|railroad|locomotive|passenger car|firefighter|fire engine|firetruck|ambulance|ship\b|boat\b|yacht|tug\b|bus\b|mercedes|aral\b/i;

function requiredTerms(query) {
  const q = String(query || "").toLowerCase();
  if (/truck|semi|diesel|trailer|flatbed|freight|highway|interstate|lorry|cab\b|ignition/.test(q)) {
    return /truck|semi|trailer|freight|highway|diesel|lorry|tractor|cab\b|dashboard|steering|truck stop|logistics|warehouse/;
  }
  if (/calendar|planner|schedule|weekend|quarterly|date/.test(q)) return /calendar|planner|schedule|date|agenda/;
  if (/contract|document|invoice|paperwork|agreement|clipboard|form|license|stamp|cheque|check\b|payment|signing|signature|fine print/.test(q)) {
    return /document|contract|invoice|paper|agreement|signature|clipboard|form|folder|file|cheque|check|payment|pen|desk/;
  }
  if (/calculator|ledger|percentage|numbers|budget/.test(q)) return /calculator|finance|accounting|invoice|budget|ledger|notebook|numbers/;
  if (/laptop|computer|office|desk|monitor|headset|dispatcher|logistics|warehouse|spreadsheet/.test(q)) {
    return /office|desk|laptop|computer|monitor|keyboard|headset|workplace|business|logistics|warehouse/;
  }
  if (/handshake|meeting|conversation|interview/.test(q)) return /handshake|meeting|conversation|interview|office|business|discussion/;
  if (/clock|watch|time/.test(q)) return /clock|watch|time|dashboard|gauge/;
  if (/map|route|planning/.test(q)) return /map|route|planning|atlas|road|notebook/;
  if (/box truck|delivery/.test(q)) return /truck|delivery|van|freight|cargo|box/;
  return null;
}

// Different, on-topic photo searches for each existing story slide.
// First query is preferred; later ones are fallbacks.
const QUERIES = {
  "best-tms-for-owner-operators": [
    ["dispatcher computer office", "logistics laptop desk", "home office dual monitor"],
    ["small office desk computer", "home office paperwork laptop", "organized work desk laptop"],
    ["reviewing document computer", "hands document laptop desk", "business paperwork laptop"],
    ["checklist paper pen desk", "to do list notebook office", "business checklist documents"],
    ['"semi truck" highway', "eighteen wheeler interstate", "freight truck american highway"],
  ],
  "hours-of-service-for-dispatchers": [
    ["semi truck highway dusk", "american truck road", "freight truck interstate"],
    ["semi truck dashboard gauges", "truck instrument cluster", "simple office wall clock"],
    ["dispatcher computer office", "logistics operator screens", "person typing office"],
    ["clipboard documents desk", "official paperwork stack", "signed forms office"],
    ["convoy semi trucks highway", "truck fleet highway", "freight trucks road"],
  ],
  "ifta-due-dates": [
    ["office wall calendar", "desk calendar closeup", "monthly planner calendar"],
    ["monthly desk calendar", "calendar closeup dates", "office wall calendar"],
    ["weekend calendar desk", "calendar flip pages", "date planner closeup"],
    ["semi truck diesel fueling", "diesel nozzle truck tank", "truck stop fueling semi"],
    ["semi truck diesel pump", "truck stop diesel fuel", "eighteen wheeler fueling"],
  ],
  "factoring-companies-for-owner-operators": [
    ["invoice paperwork desk", "business invoice closeup", "accounts payable documents"],
    ["reviewing contract papers desk", "business documents stack", "contract pages office"],
    ["calculator invoices desk", "desk calculator paperwork", "financial calculator office"],
    ["small office desk work", "home office paperwork", "business meeting desk"],
    ["semi truck shipping yard", "freight truck warehouse", "truck loading dock"],
  ],
  "freight-factoring-recourse-vs-non-recourse": [
    ["two document folders desk", "comparing paperwork office", "stack of invoices"],
    ["freight invoice paperwork", "billing documents office desk", "accounts receivable invoice"],
    ["signing business contract", "pen on contract paper", "hand signing document"],
    ["contract pages closeup", "reading contract on desk", "legal document clauses"],
    ["truck and paperwork office", "logistics documents desk", "freight office desk"],
  ],
  "how-much-do-truck-dispatchers-charge": [
    ["office calculator desk", "financial calculator closeup", "desk calculator numbers"],
    ["invoice calculator desk", "percentage calculator paperwork", "business calculator bills"],
    ["weekly planner notebook", "desk calendar weekly", "schedule planner office"],
    ["business ledger notebook", "adult handwriting figures desk", "accounting notebook pen"],
    ["dispatcher desk monitors", "logistics office computer", "home office dual screens"],
  ],
  "how-to-become-a-truck-dispatcher-with-no-experience": [
    ["home office computer setup", "laptop coffee desk work", "remote work office desk"],
    ["office headset on desk", "call headset laptop office", "dispatcher desk computer"],
    ["office desk versus truck", "freight office window truck", "logistics office warehouse"],
    ["laptop notebook desk tools", "starter office supplies desk", "computer notebook coffee"],
    ["dual monitor office desk", "logistics computer screens", "operations desk two monitors"],
  ],
  "how-to-find-owner-operators-to-dispatch": [
    ["parked semi trucks truck stop", "row of semi trucks lot", "fleet of eighteen wheelers"],
    ["business conversation table", "two people meeting desk", "office discussion paperwork"],
    ["modern contract signing desk", "hands signing business agreement", "pen signing office form"],
    ["semi truck cab interior", "truck steering wheel dashboard", "inside semi truck cab"],
    ["trucks highway sunrise", "freight trucks interstate", "semi truck open road"],
  ],
  "how-to-read-a-rate-confirmation": [
    ["printed contract closeup", "business form on clipboard", "reviewing paperwork desk"],
    ["calculator money documents", "invoice calculator desk", "checking figures paperwork"],
    ["highway road miles", "open road interstate", "asphalt highway perspective"],
    ["laptop spreadsheet office", "computer spreadsheet desk", "excel laptop paperwork"],
    ["clipboard truck office", "logistics clipboard papers", "loading dock paperwork"],
  ],
  "how-to-start-a-truck-dispatch-business": [
    ["home office dual monitors", "startup desk computer", "small business office desk"],
    ["hands signing contract", "business contract signing", "pen on contract desk"],
    ["laptop office tools desk", "computer mouse keyboard office", "organized work desk"],
    ["simple office wall clock", "desk clock workplace", "round analog clock office"],
    ["logistics office workplace", "freight dispatch desk", "operations office chairs"],
  ],
  "truck-dispatcher-vs-freight-broker": [
    ["two office desks work", "split workplace desks", "colleagues two computers"],
    ["person phone office", "business call desk", "office telephone conversation"],
    ["business documents on desk", "official paperwork stamp desk", "license papers office"],
    ["payment check invoice", "writing a check desk", "business payment documents"],
    ["semi trucks distribution yard", "freight terminal trucks", "warehouse trucks dock"],
  ],
  "dat-vs-truckstop-for-a-new-dispatcher": [
    ["laptop freight office", "laptop logistics desk", "computer search office"],
    ["hands typing laptop office", "computer search desk", "laptop keyboard closeup office"],
    ["road atlas on desk", "highway map notebook", "route planning paper map"],
    ["calculator laptop desk", "rate calculator office", "numbers laptop paperwork"],
    ["semi truck american interstate", "eighteen wheeler highway", "freightliner truck road"],
  ],
  "how-to-choose-a-load-board-by-equipment": [
    ["white box truck street", "delivery box truck road", "straight truck cargo"],
    ["flatbed semi trailer", "empty flatbed truck", "flatbed trailer highway"],
    ["laptop in warehouse office", "logistics computer warehouse", "shipping office computer"],
    ["empty highway lanes", "open highway asphalt", "rural interstate road"],
    ["semi trucks parking lot", "fleet trucks mixed trailers", "several semi trucks yard"],
  ],
};

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? (e.name.startsWith("_") || e.name === "assets" ? [] : walk(join(dir, e.name)))
      : [join(dir, e.name)]
  );
}

function parseGuide(file) {
  const raw = readFileSync(file, "utf8");
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return null;
  const data = yaml.load(m[1]);
  if (!data?.story?.slug || !Array.isArray(data.story.pages) || !data.story.pages.length) return null;
  return { file, raw, fm: m[1], body: m[2], data };
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

async function portrait(buf, out) {
  mkdirSync(dirname(out), { recursive: true });
  await sharp(buf).rotate().resize(720, 960, { fit: "cover", position: "attention" }).webp({ quality: 72 }).toFile(out);
}

async function pixabaySearch(query, { orientation = "vertical", perPage = 20, category } = {}) {
  if (!PIXABAY || !query) return [];
  const params = new URLSearchParams({
    key: PIXABAY,
    q: query,
    image_type: "photo",
    orientation,
    safesearch: "true",
    per_page: String(perPage),
  });
  if (category) params.set("category", category);
  const r = await fetch(`https://pixabay.com/api/?${params}`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) {
    log(`pixabay HTTP ${r.status} for query "${query}"`);
    return [];
  }
  const data = await r.json();
  return Array.isArray(data.hits) ? data.hits : [];
}

function scoreHit(hit, query) {
  const terms = String(query || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const tags = String(hit.tags || "").toLowerCase();
  let score = 0;
  for (const t of terms) if (tags.includes(t)) score += 3;
  if ((hit.imageWidth || 0) >= 1200) score += 1;
  if ((hit.imageHeight || 0) > (hit.imageWidth || 0)) score += 2;
  score += Math.log10((hit.downloads || 0) + 1) / 10;
  score += Math.log10((hit.likes || 0) + 1) / 20;
  if (JUNK.test(tags)) score -= 8;
  return score;
}

async function download(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  const meta = await sharp(buf).metadata();
  if (!meta.width || Math.min(meta.width, meta.height) < 540) return null;
  return { buf, meta };
}

async function openverseSearch(query) {
  try {
    const u = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&license=cc0,pdm&category=photograph&page_size=15&mature=false&aspect_ratio=tall`;
    const r = await fetch(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return [];
    const data = await r.json();
    return (data.results || []).map((x) => ({
      url: x.url,
      pageURL: x.foreign_landing_url || x.detail_url || "",
      tags: `${x.title || ""} ${(x.tags || []).map((t) => t.name).join(" ")}`,
      sourceId: `openverse:${x.id}`,
      credit: "Openverse",
      w: x.width,
      h: x.height,
    }));
  } catch (e) {
    log(`openverse ${e.message}`);
    return [];
  }
}

async function commonsSearch(query) {
  try {
    const u = `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=20&gsrsearch=${encodeURIComponent(query + " filetype:bitmap filemime:jpeg")}&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=1600`;
    const r = await fetch(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return [];
    const pages = Object.values((await r.json()).query?.pages || {});
    return pages
      .map((p) => ({ p, ii: p.imageinfo?.[0] }))
      .filter(({ ii }) => ii && /^(cc0|public domain|pd)/i.test(ii.extmetadata?.LicenseShortName?.value || ""))
      .map(({ p, ii }) => ({
        url: ii.thumburl || ii.url,
        pageURL: ii.descriptionshorturl || ii.descriptionurl || "",
        tags: `${p.title} ${(ii.extmetadata?.ImageDescription?.value || "").replace(/<[^>]+>/g, "").slice(0, 200)}`,
        sourceId: `commons:${p.pageid}`,
        credit: "Wikimedia Commons",
        w: ii.width,
        h: ii.height,
      }));
  } catch (e) {
    log(`commons ${e.message}`);
    return [];
  }
}

async function aiImage(prompt, seed) {
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1280&height=1707&nologo=true&model=flux&seed=${seed}&enhance=true`;
  try {
    const got = await download(url);
    if (!got) return null;
    return { ...got, pageURL: "https://pollinations.ai/", tags: prompt, sourceId: `ai:${seed}`, credit: "AI illustration" };
  } catch (e) {
    log(`ai image failed: ${e.message}`);
    return null;
  }
}

function altFrom(tags, query, title) {
  const clean = String(tags || "")
    .split(/[,;]/)
    .map((s) => s.replace(/^File:/, "").replace(/\.\w+$/, "").trim())
    .filter((s) => s && !JUNK.test(s) && s.length < 60)
    .slice(0, 5)
    .join(", ");
  if (clean) return `Photograph: ${clean}.`;
  return `Photograph related to ${title || query}.`;
}

async function pickPhoto(queries, cardTitle) {
  const tried = [];
  for (const query of queries) {
    for (const orientation of ["vertical", "horizontal"]) {
      await sleep(200);
      const cats = /truck|semi|diesel|trailer|flatbed|highway|freight|fuel/.test(query)
        ? ["transportation", "industry", ""]
        : ["business", "computer", "industry", "transportation", ""];
      let hits = [];
      for (const category of cats) {
        hits = await pixabaySearch(query, { orientation, perPage: 20, category: category || undefined });
        if (hits.length) break;
      }
      const need = requiredTerms(query);
      const ranked = hits
        .filter((h) => {
          const id = String(h.id || "");
          const url = h.largeImageURL || h.webformatURL;
          const tags = h.tags || "";
          if (!url || !id || usedIds.has(`pixabay:${id}`) || usedIds.has(url) || JUNK.test(tags)) return false;
          if (need && !need.test(tags)) return false;
          return true;
        })
        .sort((a, b) => scoreHit(b, query) - scoreHit(a, query));
      for (const hit of ranked.slice(0, 8)) {
        const url = hit.largeImageURL || hit.webformatURL;
        const got = await download(url);
        if (!got) continue;
        const sha = sha256(got.buf);
        if (usedSha.has(sha)) continue;
        usedIds.add(`pixabay:${hit.id}`);
        usedIds.add(url);
        if (hit.pageURL) usedIds.add(hit.pageURL);
        usedSha.add(sha);
        return {
          buf: got.buf,
          source: "Pixabay",
          pageURL: hit.pageURL || "https://pixabay.com/",
          sourceId: String(hit.id),
          query,
          alt: altFrom(hit.tags, query, cardTitle),
          tags: hit.tags,
        };
      }
      tried.push(`${query} (${orientation}, ${hits.length} hits)`);
    }
  }
  // Free Commons / Openverse fallback
  for (const query of queries) {
    const extras = [...(await openverseSearch(query)), ...(await commonsSearch(query))];
    for (const hit of extras) {
      if (!hit.url || usedIds.has(hit.sourceId) || usedIds.has(hit.url) || JUNK.test(hit.tags || "")) continue;
      if (Math.min(hit.w || 9999, hit.h || 9999) < 600) continue;
      const got = await download(hit.url);
      if (!got) continue;
      const sha = sha256(got.buf);
      if (usedSha.has(sha)) continue;
      usedIds.add(hit.sourceId);
      usedIds.add(hit.url);
      usedSha.add(sha);
      return {
        buf: got.buf,
        source: hit.credit,
        pageURL: hit.pageURL || "",
        sourceId: hit.sourceId,
        query,
        alt: altFrom(hit.tags, query, cardTitle),
        tags: hit.tags,
      };
    }
  }
  // Last resort: free AI photo
  const scene = queries[0] || cardTitle;
  const prompt = `Photorealistic documentary photograph of ${scene}, United States trucking or dispatch office setting, natural lighting, no text, no logos, no watermark, no recognizable brand, no celebrity face`;
  const seed = Math.abs(parseInt(sha256(Buffer.from(scene + cardTitle)).slice(0, 8), 16));
  const ai = await aiImage(prompt, seed);
  if (ai) {
    const sha = sha256(ai.buf);
    if (!usedSha.has(sha)) {
      usedSha.add(sha);
      usedIds.add(ai.sourceId);
      return {
        buf: ai.buf,
        source: "AI illustration",
        pageURL: ai.pageURL,
        sourceId: ai.sourceId,
        query: scene,
        alt: `Photograph-style image of ${scene}.`,
        tags: scene,
      };
    }
  }
  throw new Error(`no unused photo for "${cardTitle}" (tried ${tried.join("; ")})`);
}

function yamlQuote(s) {
  return `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function updatePages(raw, slug, pages) {
  // Replace each page's image, dimensions, and alt in place, keyed by id.
  let out = raw;
  for (const page of pages) {
    const id = page.id;
    const re = new RegExp(
      `(- id: ${id}\\n(?:      (?:title|text|tone): .*\\n)*)      image: .*\\n      imageWidth: \\d+\\n      imageHeight: \\d+\\n      alt: .*\\n`
    );
    const next = `$1      image: /assets/images/stories/${slug}/p${page.n}.webp\n      imageWidth: 720\n      imageHeight: 960\n      alt: ${yamlQuote(page.alt)}\n`;
    if (!re.test(out)) throw new Error(`could not update page id=${id} in ${slug}`);
    out = out.replace(re, next);
  }
  return out;
}

async function main() {
  if (!PIXABAY) log("PIXABAY_API_KEY not found; will try Openverse, Commons, then AI fallback");
  else log("Pixabay key loaded");

  const guides = walk(SRC)
    .filter((f) => f.endsWith(".md"))
    .map(parseGuide)
    .filter(Boolean);

  if (!guides.length) throw new Error("no guides with stories found");
  log(`found ${guides.length} stories`);

  // Seed already-used Pixabay ids so replacements stay unique.
  if (existsSync(LOG)) {
    try {
      for (const row of JSON.parse(readFileSync(LOG, "utf8"))) {
        if (row.sourceId) usedIds.add(row.sourceId.startsWith("pixabay:") || String(row.sourceId).includes(":") ? String(row.sourceId) : `pixabay:${row.sourceId}`);
        if (row.pageURL) usedIds.add(row.pageURL);
      }
    } catch {}
  }

  const only = new Set(process.argv.slice(2).filter((a) => a !== "--only" && !a.startsWith("--")));
  // args look like slug:pN
  if (only.size) log(`replacing only: ${[...only].join(", ")}`);

  for (const g of guides) {
    const slug = g.data.story.slug;
    const pages = g.data.story.pages;
    const querySet = QUERIES[slug];
    if (!querySet || querySet.length !== pages.length) {
      throw new Error(`query map missing or length mismatch for ${slug} (pages=${pages.length})`);
    }
    const targets = [];
    for (let i = 0; i < pages.length; i++) {
      if (!only.size || only.has(`${slug}:p${i + 1}`)) targets.push(i);
    }
    if (!targets.length) continue;
    log(`filling ${slug} (${targets.map((i) => "p" + (i + 1)).join(", ")})`);
    const updated = [];
    for (const i of targets) {
      const card = pages[i];
      const photo = await pickPhoto(querySet[i], card.title);
      const n = i + 1;
      const out = join(STORIES, slug, `p${n}.webp`);
      await portrait(photo.buf, out);
      updated.push({ id: card.id, n, alt: photo.alt });
      report.push({
        slug,
        page: n,
        id: card.id,
        title: card.title,
        source: photo.source,
        pageURL: photo.pageURL,
        sourceId: photo.sourceId,
        query: photo.query,
        file: `src/assets/images/stories/${slug}/p${n}.webp`,
      });
      log(`  p${n} ${card.id}: ${photo.source} — ${photo.query}`);
    }
    const next = updatePages(g.raw, slug, updated);
    writeFileSync(g.file, next);
    if (updated.some((p) => p.n === 1)) {
      // Byte-for-byte copy: sharp().toFile() re-encodes WebP and would fail a Buffer.equals cover check.
      copyFileSync(join(STORIES, slug, "p1.webp"), join(STORIES, `${slug}.webp`));
    }
  }

  mkdirSync(dirname(LOG), { recursive: true });
  let all = report;
  if (only.size && existsSync(LOG)) {
    try {
      const prev = JSON.parse(readFileSync(LOG, "utf8"));
      const keys = new Set(report.map((r) => `${r.slug}:p${r.page}`));
      all = [...prev.filter((r) => !keys.has(`${r.slug}:p${r.page}`)), ...report];
    } catch {}
  }
  writeFileSync(LOG, JSON.stringify(all, null, 2) + "\n");
  log(`wrote ${report.length} images`);
}

main().catch((e) => {
  console.error("[fill-stories] FATAL:", e.message || e);
  process.exit(1);
});
