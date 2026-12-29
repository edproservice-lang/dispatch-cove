import { ensureReverseLinks } from "./reverse-links.mjs";
// Dispatch Cove autowriter: writes N guides with Gemini (primary) and Groq (fallback). Web Stories are enabled (7 unique images per story).
// Usage: GEMINI_API_KEY=... GROQ_API_KEY=... node scripts/autowriter/write.mjs [count]
// FORCE_PROVIDER=groq|gemini skips the other writer (for tests).
import { readFileSync, writeFileSync, copyFileSync, readdirSync, mkdirSync, appendFileSync, mkdtempSync, rmSync, existsSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { execSync, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import yaml from "js-yaml";
import { assignAuthor } from "../../src/_data/authors.js";
import { storyAngle } from "./story-angle.mjs";
import { grammarTitle } from "./grammar-title.mjs";
import sharp from "sharp";

const ROOT = join(import.meta.dirname, "..", "..");
const SRC = join(ROOT, "src");
const QUEUE = join(import.meta.dirname, "queue.json");
const STRATEGY_FILE = join(import.meta.dirname, "strategy.json");
let STRATEGY = { clusters: {}, refill: { minTodo: 5 } };
try { STRATEGY = JSON.parse(readFileSync(STRATEGY_FILE, "utf8")); } catch {}
let QUEUE_ITEMS = [];
const SUMMARY = join(import.meta.dirname, "..", "..", "autowriter-summary.md");
const KEY = (process.env.GEMINI_API_KEY || "").trim();
const MODELS = (process.env.GEMINI_MODELS || "gemini-3.5-flash-lite,gemini-3.8-flash,gemini-3.5-flash,gemini-3.7-flash,gemini-flash-latest").split(",").map((s) => s.trim()).filter(Boolean);
const LITE = (process.env.GEMINI_LITE_MODELS || "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash").split(",").map((x) => x.trim()).filter(Boolean);
const COUNT = Number(process.argv[2] || process.env.ARTICLES || 1);
const GROQ_KEY = (process.env.GROQ_API_KEY || "").trim();
const GROQ_MODELS = (process.env.GROQ_MODELS || "openai/gpt-oss-120b,openai/gpt-oss-20b,qwen/qwen3.8-27b").split(",").map((s) => s.trim()).filter(Boolean);
const FORCE_PROVIDER = (process.env.FORCE_PROVIDER || "").trim().toLowerCase();
// Free-tier gpt-oss models: 8K TPM / 200K TPD. One long article draft can fill a minute.
const GROQ_TPM = Math.max(1000, Number(process.env.GROQ_TPM || 8000) || 8000);
const GROQ_RATE_BUDGET_MS = Math.max(30_000, Number(process.env.GROQ_RATE_BUDGET_MS || 180_000) || 180_000);
const UA = "DispatchCoveBot/1.0 (+https://dispatchcove.com/contact/)";
const ENABLE_STORIES = true;
// Article body length standard (same pattern as Clave Practica): prompt aims
// for 1,900-2,300 words; drafts outside 1,750-2,510 are rejected and the
// repair/redraft feedback tells the model how to expand or trim.
const MIN_WORDS = 1750;
const MAX_WORDS = 2510;
const TEST_PIXABAY = process.argv[2] === "--test-pixabay";
function loadPixabayKey() {
  const fromEnv = (process.env.PIXABAY_API_KEY || "").trim();
  if (fromEnv) return fromEnv;
  const p = join(process.env.HOME || "", ".secrets", "pixabay_api_key");
  if (existsSync(p)) return readFileSync(p, "utf8").trim();
  return "";
}
const PIXABAY = loadPixabayKey();
const PEXELS = (process.env.PEXELS_API_KEY || "").trim(); // dormant; Pexels paused new API keys
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Fortaleza" }).format(new Date());
const AFFIL_HOSTS = ["clickrtrckr.com", "clickomundo.com", "treejammer.com", "tricklyn.com"];

if (!TEST_PIXABAY) {
  if (FORCE_PROVIDER === "groq" && !GROQ_KEY) { console.error("GROQ_API_KEY is missing"); process.exit(1); }
  else if (FORCE_PROVIDER === "gemini" && !KEY) { console.error("GEMINI_API_KEY is missing"); process.exit(1); }
  else if (!FORCE_PROVIDER && !KEY && !GROQ_KEY) { console.error("GEMINI_API_KEY is missing (and no GROQ_API_KEY fallback)"); process.exit(1); }
}
const T0 = Date.now();
const log = (...a) => console.log(`[autowriter +${Math.round((Date.now() - T0) / 1000)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd) => execSync(cmd, { cwd: ROOT, stdio: "pipe", encoding: "utf8", maxBuffer: 64 << 20 });
const JOB_LIMIT_MS = Math.max(5 * 60_000, (Number(process.env.JOB_LIMIT_MIN || 75) || 75) * 60_000);
const ARTICLE_LIMIT_MS = Math.max(3 * 60_000, (Number(process.env.ARTICLE_LIMIT_MIN || 22) || 22) * 60_000);
const GEMINI_CURL_MAX_SEC = Math.max(60, Number(process.env.GEMINI_CURL_TIMEOUT || 240) || 240);
let ARTICLE_T0 = 0;
function jobRemainingMs() {
  return JOB_LIMIT_MS - (Date.now() - T0);
}
function remainingMs() {
  const caps = [jobRemainingMs()];
  if (ARTICLE_T0) caps.push(ARTICLE_LIMIT_MS - (Date.now() - ARTICLE_T0));
  return Math.min(...caps);
}
function budgetMessage() {
  if (jobRemainingMs() <= 0) return `job time budget (${Math.round(JOB_LIMIT_MS / 60_000)}m) exhausted`;
  if (ARTICLE_T0 && ARTICLE_LIMIT_MS - (Date.now() - ARTICLE_T0) <= 0) return `article time budget (${Math.round(ARTICLE_LIMIT_MS / 60_000)}m) exhausted`;
  return "";
}
function assertBudget(where) {
  const msg = budgetMessage();
  if (msg) throw Object.assign(new Error(`${where}: ${msg}`), { budget: true });
}

function slugify(value) {
  return String(value).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/&/g, " and ").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

// ---------- site inventory ----------
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name.startsWith("_") || e.name === "assets" ? [] : walk(join(dir, e.name))) : [join(dir, e.name)]);
}
function readGuide(file) {
  const raw = readFileSync(file, "utf8");
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return null;
  const data = yaml.load(m[1]);
  if (!data || data.tags !== "guide") return null;
  return { file, raw, fm: m[1], body: m[2], data, url: data.permalink };
}
const guides = () => walk(SRC).filter((f) => f.endsWith(".md")).map(readGuide).filter(Boolean);
const productsMod = await import(join(SRC, "_data", "products.js") + `?t=${Date.now()}`);
const PRODUCTS = productsMod.default;
const silos = (await import(join(SRC, "_data", "silos.js"))).default;
const toolItems = (await import(join(SRC, "_data", "tools.js"))).default;

function linkablePages() {
  const pages = guides();
  const seen = new Set(pages.map((g) => g.url));
  const add = (url, title, description) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    pages.push({ url, data: { title, description }, file: "" });
  };
  add("/tools/", "Free trucking calculators", "True rate per mile, dispatch fee, and factoring cost calculators.");
  for (const tool of toolItems) {
    add(`/tools/${tool.slug}/`, `${tool.name} calculator`, tool.description || tool.short || "");
  }
  for (const shelf of silos) {
    add(`/${shelf.slug}/`, `${shelf.name} guides`, shelf.summary || shelf.description || "");
  }
  return pages;
}

function suggestedTools(item) {
  const hay = `${item.topic || ""} ${item.keyword || ""} ${item.slug || ""} ${item.id || ""}`.toLowerCase();
  const out = [];
  if (/rate per mile|deadhead|negotiat(?:e|ing) (?:freight )?rates|cost per mile|true rate|break-even/.test(hay)) {
    out.push("/tools/true-rate-per-mile/");
  }
  if (/cost per mile|break-even|true rate/.test(hay)) {
    out.push("/tools/cost-per-mile/");
  }
  if (/load profit|deadhead|cost per mile|true rate|negotiat(?:e|ing) (?:freight )?rates/.test(hay)) {
    out.push("/tools/load-profit/");
  }
  if (/dispatch fee|how much do truck dispatchers charge|how dispatch services charge|percentage vs flat|flat-fee dispatcher|dispatch and factoring fees/.test(hay)) {
    out.push("/tools/dispatch-fee/");
  }
  if (/factoring|notice of assignment|short pay|recourse/.test(hay)) {
    out.push("/tools/factoring-cost/");
  }
  return [...new Set(out)];
}

// ---------- LLM writers (Gemini primary, Groq fallback) ----------
let GEMINI_DEAD = "";
let GROQ_DEAD = "";
const GEMINI_MODEL_503 = new Map(); // consecutive overload hits per model
const GEMINI_COOL_UNTIL = new Map(); // model -> timestamp; overload pauses a model, never bans it for the run
const GEMINI_COOLDOWN_MS = Math.max(30_000, Number(process.env.GEMINI_COOLDOWN_MS || 180_000) || 180_000);
function geminiCooling(model) { return (GEMINI_COOL_UNTIL.get(model) || 0) > Date.now(); }
function coolGeminiModel(model) {
  const hits = (GEMINI_MODEL_503.get(model) || 0) + 1;
  GEMINI_MODEL_503.set(model, hits);
  const ms = Math.min(GEMINI_COOLDOWN_MS * hits, 8 * 60_000);
  GEMINI_COOL_UNTIL.set(model, Date.now() + ms);
  log(`${model} cooling down for ${Math.round(ms / 1000)}s (overload hit ${hits}); it is retried after that`);
}
function geminiAllCooling(models = MODELS) {
  const all = [...new Set([...models, ...MODELS])];
  return all.length > 0 && all.every((m) => geminiCooling(m));
}
let GROQ_OVERLOAD_HITS = 0;
let groqLastTokens = 0;
let groqLastAt = 0;
let groqRateWaitMs = 0;
async function groqCooldown() {
  if (!groqLastTokens || !groqLastAt) return;
  const minInterval = Math.ceil((groqLastTokens / GROQ_TPM) * 60_000) + 8000;
  const wait = minInterval - (Date.now() - groqLastAt);
  if (wait > 500) {
    log(`groq cooldown ${Math.round(wait / 1000)}s to stay under ${GROQ_TPM} TPM (last call ~${groqLastTokens} tokens)`);
    await sleep(Math.min(wait, 90_000));
  }
}
function rememberGroqUsage(data, textLen) {
  const used = Number(data?.usage?.total_tokens) || Math.max(500, Math.ceil((textLen || 0) / 3) + 1500);
  groqLastTokens = used;
  groqLastAt = Date.now();
  GROQ_OVERLOAD_HITS = 0;
}
function killGroq(reason) {
  GROQ_DEAD = reason;
  return Object.assign(new Error("Groq unavailable: " + reason), { fatal: FORCE_PROVIDER === "groq" || !KEY });
}
function canUseGroq() { return Boolean(GROQ_KEY) && !GROQ_DEAD && FORCE_PROVIDER !== "gemini"; }
const GROQ_RUN_BUDGET_MS = Math.max(60_000, Number(process.env.GROQ_RUN_BUDGET_MS || 8 * 60_000) || 8 * 60_000);
let groqSpentMs = 0;
function geminiUsable() { return Boolean(KEY) && !GEMINI_DEAD && FORCE_PROVIDER !== "groq" && !geminiAllCooling(); }
function writerProviders() {
  if (FORCE_PROVIDER === "groq") return GROQ_KEY ? ["groq"] : [];
  if (FORCE_PROVIDER === "gemini") return KEY ? ["gemini"] : [];
  const list = [];
  if (KEY && !GEMINI_DEAD && !geminiAllCooling()) list.push("gemini");
  else if (KEY && !GEMINI_DEAD && geminiAllCooling()) log("all Gemini models are cooling down; using Groq for this attempt");
  if (GROQ_KEY && !GROQ_DEAD && !geminiUsable() && groqSpentMs < GROQ_RUN_BUDGET_MS) list.push("groq");
  return list;
}

// Robust JSON parsing for model output: fences, prose around the object,
// raw newlines/tabs inside strings, trailing commas, bad backslash escapes.
function parseModelJson(text) {
  if (text && typeof text === "object") return text;
  let s = String(text || "").replace(/^\uFEFF/, "").trim();
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const tries = [s];
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start >= 0 && end > start) tries.push(s.slice(start, end + 1));
  for (const t of tries) {
    try { return JSON.parse(t); } catch {}
    const fixed = repairJsonText(t);
    try { return JSON.parse(fixed); } catch {}
    try { return JSON.parse(fixed.replace(/,\s*([}\]])/g, "$1")); } catch {}
  }
  return undefined;
}

function repairJsonText(src) {
  let out = "";
  let inStr = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (!inStr) {
      if (c === "\"") inStr = true;
      out += c;
      continue;
    }
    if (c === "\\") {
      const n = src[i + 1];
      if (n === undefined) { out += "\\\\"; continue; }
      if ('"\\/bfnrt'.includes(n)) { out += c + n; i++; continue; }
      if (n === "u" && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) { out += src.slice(i, i + 6); i += 5; continue; }
      out += "\\\\";
      continue;
    }
    if (c === "\"") {
      let j = i + 1;
      while (j < src.length && /\s/.test(src[j])) j++;
      const nx = src[j];
      if (nx === undefined || ",}]:".includes(nx)) { inStr = false; out += c; }
      else out += '\\"';
      continue;
    }
    if (c === "\n") { out += "\\n"; continue; }
    if (c === "\r") { out += "\\r"; continue; }
    if (c === "\t") { out += "\\t"; continue; }
    if (c.charCodeAt(0) < 0x20) { out += "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"); continue; }
    out += c;
  }
  return out;
}

async function gemini(prompt, { json = true, temperature = 0.8, models = MODELS, parts = [] } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "aw-"));
  const hdr = join(tmp, "h"), req = join(tmp, "req.json");
  writeFileSync(hdr, `x-goog-api-key: ${KEY}\nContent-Type: application/json\n`, { mode: 0o600 });
  writeFileSync(req, JSON.stringify({
    contents: [{ role: "user", parts: [{ text: prompt }, ...parts] }],
    generationConfig: { temperature, maxOutputTokens: 32000, ...(json ? { responseMimeType: "application/json" } : {}) },
  }));
  let lastErr = "";
  if (GEMINI_DEAD) throw Object.assign(new Error("Gemini unavailable (stopped earlier this run): " + GEMINI_DEAD), { fatal: !canUseGroq() });
  try {
    let anyModelTried = false;
    for (const model of models) {
      if (geminiCooling(model)) continue;
      anyModelTried = true;
      for (let attempt = 0; attempt < 2; attempt++) {
        assertBudget(`gemini ${model}`);
        const timeoutSec = Math.max(20, Math.min(GEMINI_CURL_MAX_SEC, Math.floor(remainingMs() / 1000) - 20));
        if (timeoutSec < 45) throw Object.assign(new Error(`gemini ${model}: not enough time left for a call`), { budget: true });
        let raw = "", code = 0;
        try {
          raw = execFileSync("curl", ["-sS", "-m", String(timeoutSec), "-H", `@${hdr}`, "--data-binary", `@${req}`, "-w", "\n%{http_code}",
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`], { encoding: "utf8", maxBuffer: 64 << 20 });
          const cut = raw.lastIndexOf("\n");
          code = Number(raw.slice(cut + 1)); raw = raw.slice(0, cut);
        } catch (e) {
          lastErr = `${model} curl failed (${String(e.message).split("\n")[0].slice(0, 120)})`;
          log(lastErr);
          coolGeminiModel(model);
          break;
        }
        let data = {};
        try { data = JSON.parse(raw); } catch {}
        if (code !== 200) {
          lastErr = `${model} HTTP ${code} ${data?.error?.status || ""}`;
          log(lastErr);
          const bodyTxt = JSON.stringify(data);
          if (code === 429 && /RESOURCE_EXHAUSTED/i.test(bodyTxt) && /per ?day|PerDay|limit: 0/i.test(bodyTxt)) {
            GEMINI_DEAD = lastErr;
            throw Object.assign(new Error("Gemini daily quota exhausted: " + lastErr), { fatal: !canUseGroq() });
          }
          if ([400, 403, 404].includes(code)) break;
          if (code === 503 || code === 429 || code === 500) {
            coolGeminiModel(model);
            await sleep(3_000);
            break;
          }
          await sleep(5000);
          continue;
        }
        const text = (data.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
        if (!text) { lastErr = `${model} empty response (${data.candidates?.[0]?.finishReason || "?"})`; log(lastErr); continue; }
        GEMINI_MODEL_503.set(model, 0);
        GEMINI_COOL_UNTIL.delete(model);
        log(`gemini model ${model} answered (${text.length} chars)`);
        if (!json) return { provider: "gemini", model, out: text };
        const parsed = parseModelJson(text);
        if (parsed !== undefined) return { provider: "gemini", model, out: parsed };
        lastErr = `${model} returned invalid JSON`; log(lastErr);
      }
    }
    if (!anyModelTried) {
      throw Object.assign(new Error("All Gemini models cooling down after overload"), { cooldown: true, geminiUnavailable: true });
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  throw Object.assign(new Error(`All Gemini models failed: ${lastErr}`), { geminiUnavailable: geminiAllCooling() || /HTTP (503|429|500)|curl failed|cooling/.test(lastErr) });
}

function groqRetryMs(headerText, errMsg, attempt) {
  let sec = 0;
  const h = String(headerText || "").match(/retry-after:\s*(\d+)/i);
  if (h) sec = Number(h[1]);
  const m = String(errMsg || "").match(/try again in (\d+(?:\.\d+)?)\s*s/i);
  if (m) sec = Math.max(sec, Math.ceil(Number(m[1])));
  if (!sec) sec = Math.min(60, 12 * (attempt + 1));
  return Math.min(90_000, Math.max(8_000, sec * 1000));
}

async function groq(prompt, { json = true, temperature = 0.8, reasoning = "low" } = {}) {
  if (!GROQ_KEY) throw new Error("GROQ_API_KEY is missing");
  if (GROQ_DEAD) throw Object.assign(new Error("Groq unavailable (stopped earlier this run): " + GROQ_DEAD), { fatal: true });
  if (groqSpentMs >= GROQ_RUN_BUDGET_MS) throw Object.assign(new Error(`Groq time budget for this run exhausted (${Math.round(groqSpentMs / 1000)}s)`), { budget: true });
  const groqCallStart = Date.now();
  try {
    return await groqInner(prompt, { json, temperature, reasoning });
  } finally {
    groqSpentMs += Date.now() - groqCallStart;
  }
}

async function groqInner(prompt, { json = true, temperature = 0.8, reasoning = "low" } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), "aw-groq-"));
  const hdr = join(tmp, "h"), req = join(tmp, "req.json"), respH = join(tmp, "rh"), respB = join(tmp, "rb");
  writeFileSync(hdr, `Authorization: Bearer ${GROQ_KEY}\nContent-Type: application/json\nUser-Agent: ${UA}\n`, { mode: 0o600 });
  const system = json
    ? "You are a careful article writer. Return only valid JSON that matches the requested schema. No markdown fences and no commentary. When a body field is requested, write a long, complete article of 1,900-2,300 words in that field (hard limits 1,750-2,510; short drafts are rejected and retried). Always include faq (4-6 items), story (exactly 7 cards) and storyMetaTitle (own short, catchy Web Story title, 25-45 chars, different from the article title) as top-level JSON keys, never only as body sections."
    : "You are a careful article writer. Follow the instructions exactly.";
  let lastErr = "";
  try {
    for (const model of GROQ_MODELS) {
      let useJsonFormat = json;
      const payload = {
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: prompt },
        ],
        temperature,
        max_tokens: /qwen/i.test(model) ? 16384 : 32768,
      };
      if (/gpt-oss/i.test(model)) {
        payload.reasoning_effort = reasoning;
        payload.include_reasoning = false;
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        if (GROQ_DEAD) throw killGroq(GROQ_DEAD);
        assertBudget(`groq ${model}`);
        await groqCooldown();
        if (budgetMessage()) throw Object.assign(new Error(`groq ${model}: ${budgetMessage()}`), { budget: true });
        if (useJsonFormat) payload.response_format = { type: "json_object" };
        else delete payload.response_format;
        writeFileSync(req, JSON.stringify(payload));
        let code = 0, raw = "", headerText = "";
        try {
          const printed = execFileSync("curl", ["-sS", "-m", "180", "-H", `@${hdr}`, "--data-binary", `@${req}`,
            "-D", respH, "-o", respB, "-w", "%{http_code}",
            "https://api.groq.com/openai/v1/chat/completions"], { encoding: "utf8", maxBuffer: 64 << 20 });
          code = Number(printed.trim());
          raw = existsSync(respB) ? readFileSync(respB, "utf8") : "";
          headerText = existsSync(respH) ? readFileSync(respH, "utf8") : "";
        } catch (e) { lastErr = `${model} curl failed (${String(e.message).split("\n")[0].slice(0, 120)})`; log(lastErr); continue; }
        let data = {};
        try { data = JSON.parse(raw); } catch {}
        if (code !== 200) {
          const errMsg = String(data?.error?.message || "").replace(/\s+/g, " ").slice(0, 400);
          lastErr = `${model} HTTP ${code} ${data?.error?.code || data?.error?.type || ""} ${errMsg}`.trim();
          log(lastErr);
          if (code === 400 && /json_validate_failed/i.test(raw) && useJsonFormat) {
            useJsonFormat = false;
            log(`${model} json_validate_failed; retrying without strict JSON mode`);
            continue;
          }
          if ([400, 401, 403, 404].includes(code)) break;
          if (code === 429 && /tokens per day|\bTPD\b|requests per day|\bRPD\b/i.test(`${errMsg} ${raw}`)) {
            log(`${model} daily quota exhausted; skipping to the next Groq model`);
            break;
          }
          // 413 or 429 "Request too large" / OTPM limit exceeded: waiting cannot help, skip model immediately.
          if (code === 413 || (code === 429 && /Request too large|expected output tokens exceed|\bOTPM\b/i.test(`${errMsg} ${raw}`))) {
            const capMatch = `${errMsg} ${raw}`.match(/Limit\s+(\d+),\s*Requested\s+(\d+)/i);
            if (capMatch && Number(capMatch[2]) > Number(capMatch[1])) {
              log(`${model} request (${capMatch[2]} tokens) exceeds model limit (${capMatch[1]}); skipping to next Groq model`);
              break;
            }
          }
          if (code === 413 && /tokens per minute|\bTPM\b|rate_limit/i.test(`${errMsg} ${raw}`)) {
            groqLastTokens = Math.max(groqLastTokens, GROQ_TPM);
            groqLastAt = Date.now() - 1000;
            GROQ_OVERLOAD_HITS++;
            const wait = Math.max(groqRetryMs(headerText, errMsg, attempt), 65_000);
            groqRateWaitMs += wait;
            if (GROQ_OVERLOAD_HITS >= 4 || groqRateWaitMs >= GROQ_RATE_BUDGET_MS) {
              throw killGroq(`${lastErr} (rate-limit budget exhausted)`);
            }
            log(`waiting ${Math.round(wait / 1000)}s after Groq TPM 413 (budget ${Math.round(groqRateWaitMs / 1000)}s/${Math.round(GROQ_RATE_BUDGET_MS / 1000)}s)`);
            await sleep(wait);
            continue;
          }
          if (code === 503 || code === 429 || code === 500) {
            GROQ_OVERLOAD_HITS++;
            const wait = groqRetryMs(headerText, errMsg, attempt);
            groqRateWaitMs += wait;
            if (GROQ_OVERLOAD_HITS >= 4 || groqRateWaitMs >= GROQ_RATE_BUDGET_MS) {
              throw killGroq(`${lastErr} (rate-limit budget exhausted)`);
            }
            log(`waiting ${Math.round(wait / 1000)}s for Groq rate limit (budget ${Math.round(groqRateWaitMs / 1000)}s/${Math.round(GROQ_RATE_BUDGET_MS / 1000)}s)`);
            await sleep(wait);
            continue;
          }
          await sleep(5000);
          continue;
        }
        const msg = data.choices?.[0]?.message || {};
        const text = String(msg.content || "").trim();
        if (!text) { lastErr = `${model} empty response (${data.choices?.[0]?.finish_reason || "?"})`; log(lastErr); continue; }
        if (json && text.length < 400) { lastErr = `${model} response too short (${text.length} chars)`; log(lastErr); continue; }
        rememberGroqUsage(data, text.length);
        log(`groq model ${model} answered (${text.length} chars, ${groqLastTokens} tokens)`);
        if (!json) return { provider: "groq", model, out: text };
        const parsed = parseModelJson(text);
        if (parsed !== undefined) return { provider: "groq", model, out: parsed };
        lastErr = `${model} returned invalid JSON`; log(lastErr);
      }
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  throw new Error(`All Groq models failed: ${lastErr}`);
}

async function complete(prompt, { json = true, temperature = 0.8, models, parts = [], provider, reasoning } = {}) {
  const order = provider ? [provider] : writerProviders();
  if (!order.length) throw new Error("No article writer available (need GEMINI_API_KEY or GROQ_API_KEY)");
  let lastErr;
  for (const p of order) {
    if (p === "gemini") {
      if (!KEY) { lastErr = new Error("GEMINI_API_KEY is missing"); continue; }
      try {
        return await gemini(prompt, { json, temperature, models: models || MODELS, parts });
      } catch (e) {
        lastErr = e;
        if (canUseGroq() && !parts.length && (!geminiUsable() || e.geminiUnavailable || e.cooldown)) {
          log(`Gemini unavailable for this attempt (${e.message}); falling back to Groq`);
          try {
            return await groq(prompt, { json, temperature, reasoning });
          } catch (ge) {
            throw ge;
          }
        }
        throw e;
      }
    }
    if (p === "groq") {
      if (!GROQ_KEY) { lastErr = new Error("GROQ_API_KEY is missing"); continue; }
      if (parts.length) { lastErr = new Error("Groq fallback does not support image parts"); continue; }
      try {
        return await groq(prompt, { json, temperature, reasoning });
      } catch (e) {
        lastErr = e;
        if (provider) throw e;
      }
    }
  }
  throw lastErr || new Error("No article writer succeeded");
}

// ---------- link + content checks ----------
async function urlOk(url) {
  let host = "";
  try { host = new URL(url).hostname; } catch { return false; }
  if (AFFIL_HOSTS.some((h) => host.endsWith(h))) return false;
  const trusted = AUTH_HOST.test(host);
  const headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
  };
  for (const method of ["HEAD", "GET"]) {
    try {
      const r = await fetch(url, { method, redirect: "follow", headers, signal: AbortSignal.timeout(20000) });
      if (r.status >= 200 && r.status < 300) return true;
      // known .gov/.edu hosts often block datacenter runners with 403/405: the page exists, so accept it
      if (trusted && (r.status === 403 || r.status === 405)) return true;
    } catch { /* try GET next */ }
  }
  return false;
}
const BANNED_HOST = /(^|\.)(amazon\.|amzn\.to|walmart\.|ebay\.|target\.com|bestbuy\.|homedepot\.|lowes\.|wayfair\.|etsy\.|aliexpress\.|costco\.|temu\.|shein\.)/i;
const AUTH_HOST = /\.(gov|edu|mil)$|\.gov\.uk$|\.ac\.uk$/i;
const RISKY = [
  /\bwe (?:tested|tried|used|reviewed)\b/i, /\b(?:our|my) (?:test|tests|testing|team tested)\b/i, /\bin our (?:testing|experience|kitchen|home)\b/i,
  /\bhands-on\b/i, /\b\d(?:\.\d)?\s?(?:out of|\/)\s?(?:5|10)\b/i, /\b\d(?:\.\d)?[- ]stars?\b/i, /\btestimonial/i,
  /\bcustomers (?:say|love|rave|report)\b/i, /\breviewers (?:say|love|rave|report)\b/i, /\bcures?\b/i, /\bclinically\b/i,
  /\bdoctor[- ]recommended\b/i, /\bkills? (?:99|germs|bacteria|viruses)/i, /\bguaranteed results\b/i,
];
function riskyHits(text) {
  const hits = [];
  for (const re of RISKY) {
    const g = new RegExp(re.source, "gi");
    for (const m of text.matchAll(g)) {
      const before = text.slice(Math.max(0, m.index - 30), m.index).toLowerCase();
      if (/\b(not|never|no|n't|haven't|didn't)\b|n't /.test(before)) continue;
      hits.push(m[0]);
    }
  }
  return [...new Set(hits)];
}
const UNTESTED = [
  /\b(?:we|this desk|dispatch cove)\s+(?:have|has|had)\s+not\s+(?:tested|used|run|tried|measured|held|ordered|watched)/i,
  /\bwe\s+(?:did not|didn't|do not|don't)\s+(?:test|use|run|measure|hold|order|watch|try)\b/i,
  /\b(?:have|has|had)(?:n't| not)\s+tested\b/i,
  /\bnot\s+hands-?on\b/i,
  /\bhands-?on\s+tested\b/i,
  /\bnot a test(?:\s+by|\s+we|\s+from|\s+of|\s+this)?\b/i,
  /\bthis desk has not\b/i,
  /\bwe have not (?:stood|confirmed|repeated|been)\b/i,
];
function untestedHits(text) {
  const hits = [];
  for (const re of UNTESTED) {
    const g = new RegExp(re.source, "gi");
    for (const m of text.matchAll(g)) hits.push(m[0]);
  }
  return [...new Set(hits)];
}
const ADVICE_CLAIMS = [
  /\bthis (?:guide|article|page) (?:is|provides|constitutes|gives) (?:legal|tax|insurance|financial) advice\b/i,
  /\b(?:legal|tax|insurance|financial) advice (?:on|about|for|to)\b/i,
];
function adviceHits(text) {
  const hits = [];
  for (const re of ADVICE_CLAIMS) {
    const g = new RegExp(re.source, "gi");
    for (const m of text.matchAll(g)) {
      const before = text.slice(Math.max(0, m.index - 40), m.index).toLowerCase();
      if (/\b(not|never|no|n't)\b/.test(before)) continue;
      hits.push(m[0]);
    }
  }
  return [...new Set(hits)];
}
// Seller-benefit hedges. Care-instruction conditionals ("if the maker says so") and
// pointers to current price/terms/care on the seller's page are allowed.
const SELLER_HEDGES = [
  /\baccording to the (?:seller|manufacturer|brand|maker|vendor|listing|product page)\b/i,
  /\bper the (?:seller|maker|manufacturer|brand|vendor|listing|product(?: page)?)\b/i,
  /\b(?:is |are |was |were )?marketed as\b/i,
  /\bsold as\b/i,
  /\bon its product page\b/i,
  /\bthe (?:seller|manufacturer|brand|maker|vendor) (?:says|claims|states|lists|notes|reports|describes|presents|calls)\b/i,
];
function sellerHedgeHits(text) {
  const hits = [];
  for (const re of SELLER_HEDGES) {
    const g = new RegExp(re.source, "gi");
    for (const m of text.matchAll(g)) {
      const before = text.slice(Math.max(0, m.index - 48), m.index).toLowerCase();
      const around = text.slice(Math.max(0, m.index - 48), Math.min(text.length, m.index + m[0].length + 48)).toLowerCase();
      if (/\b(if|unless|when|whether)\b/.test(before)) continue;
      if (/\b(says so|says otherwise|not to soak|stay out|care instructions|care steps|placement guidance|maker allows)\b/.test(around)) continue;
      hits.push(m[0]);
    }
  }
  return [...new Set(hits)];
}
function sameOffer(a, b) {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    const norm = (u) => `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}${u.search}`;
    return norm(ua) === norm(ub);
  } catch {
    return false;
  }
}
const words = (md) => md.replace(/\{%[\s\S]*?%\}/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[#*_>`|-]/g, " ").split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;
const mdLinks = (md) => [...md.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)].map((m) => ({ full: m[0], text: m[1], href: m[2], index: m.index }));

// Web Story title: the model returns it as storyMetaTitle and frontMatter()
// writes it to story.metaTitle in the front matter (story.njk reads it).
// It must be its own short, catchy English title, different from the article
// title/metaTitle; checkArticle() rejects drafts that reuse the title.
function cleanStoryTitle(s) {
  return String(s || "").replace(/\s+/g, " ").trim().replace(/…+$/, "").trim();
}
function normalizedTitle(s) {
  return cleanStoryTitle(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, "").trim();
}


// Mechanical fixes done in code so we never spend a Gemini call re-prompting for them.
function autoFix(a, ctx) {
  if (!a || typeof a.body !== "string") return a;
  const stripped = a.body.replace(/\n## (?:Sources|FAQ|Frequently asked questions)\b[\s\S]*?(?=\n## |$)/gi, "\n");
  if (stripped !== a.body) {
    a.body = stripped.trim() + "\n";
    log("auto-removed Sources/FAQ section from body");
  }
  const known = new Set(ctx.existing.map((g) => g.url));
  const seen = new Set();
  let internalCount = 0;
  // drop internal links that are not existing article URLs, duplicates, and extras beyond 6
  a.body = a.body.replace(/\[([^\]]+)\]\((\/[^)\s]*)\)/g, (m, t, href) => {
    const target = href.split("#")[0];
    if (!known.has(target) || seen.has(target) || internalCount >= 6) return t;
    seen.add(target); internalCount++;
    // heading anchors on other pages are not stable, and a missing one fails the site check
    return href.includes("#") ? `[${t}](${target})` : m;
  });
  // insert one in-sentence affiliate CTA when missing
  const product = ctx.product ? PRODUCTS[ctx.product] : null;
  if (product && product.href) {
    const has = mdLinks(a.body).some((l) => sameOffer(l.href, product.href));
    if (!has) {
      const short = a.body.search(/\{%\s*product\s+"[a-z0-9-]+"\s*%\}/);
      const limit = short === -1 ? a.body.length : short;
      const paras = [...a.body.slice(0, limit).matchAll(/(^|\n\n)([^\n#{|>*-][^\n]*[.!?])(?=\n\n|\s*$)/g)];
      const pick = paras.reverse().find((m) => !/^\d+\./.test(m[2]) && !/\]\(https?:/.test(m[2]));
      if (pick) {
        const name = product.name || "this product";
        const sentence = ` If this sounds like what you need, [take a look at what ${name} offers](${product.href}).`;
        const start = pick.index + pick[1].length;
        a.body = a.body.slice(0, start) + pick[2] + sentence + a.body.slice(start + pick[2].length);
        log("auto-inserted affiliate CTA");
      }
    }
    const n = (a.body.match(new RegExp(`\\{%\\s*product\\s+"${ctx.product}"\\s*%\\}`, "g")) || []).length;
    if (n === 0) {
      a.body = a.body.replace(/\s*$/, `\n\n{% product "${ctx.product}" %}\n`);
      log("auto-inserted product shortcode");
    }
  }
  for (const k of ["title", "metaTitle"]) {
    if (typeof a[k] === "string" && a[k].trim()) {
      const fixed = grammarTitle(a[k]);
      if (fixed !== a[k]) {
        log(`auto-fixed ${k}: "${a[k]}" -> "${fixed}"`);
        a[k] = fixed;
      }
    }
  }
  if (typeof a.metaTitle === "string" && a.metaTitle.length > 60) {
    const cut = a.metaTitle.slice(0, 60).replace(/\s+\S*$/, "").replace(/[:–—|,;-]+$/, "").trim();
    if (cut.length >= 25) {
      log(`auto-trimmed metaTitle (${a.metaTitle.length} -> ${cut.length} chars)`);
      a.metaTitle = cut;
    }
  }
  if (ENABLE_STORIES) {
    const rawStoryTitle = cleanStoryTitle(a.storyMetaTitle);
    const articleLen = String(a.title || "").trim().length;
    const maxLen = Math.min(48, articleLen > 17 ? articleLen - 5 : 48);
    const badStoryTitle = !rawStoryTitle
      || rawStoryTitle.length < 12
      || rawStoryTitle.length > maxLen
      || normalizedTitle(rawStoryTitle) === normalizedTitle(a.title)
      || normalizedTitle(rawStoryTitle) === normalizedTitle(a.metaTitle);
    if (badStoryTitle) {
      const fixedAngle = storyAngle({
        slug: a.slug,
        articleTitle: a.title,
        articleMetaTitle: a.metaTitle,
        coverTitle: Array.isArray(a.story) ? a.story[0]?.title : "",
        cards: Array.isArray(a.story) ? a.story : [],
        proposed: { title: "", description: a.storyMetaDescription },
      });
      if (fixedAngle.metaTitle && fixedAngle.metaTitle.length >= 12 && fixedAngle.metaTitle.length <= maxLen) {
        log(`auto-fixed storyMetaTitle: "${rawStoryTitle}" -> "${fixedAngle.metaTitle}"`);
        a.storyMetaTitle = fixedAngle.metaTitle;
        if (!a.storyMetaDescription) a.storyMetaDescription = fixedAngle.metaDescription;
      }
    }
  }
  return a;
}

function checkArticle(a, ctx) {
  const errs = [];
  for (const k of ["title", "metaTitle", "description", "dek", "slug", "body", "faq", "sources", "related", "heroQuery", "heroAlt"]) if (!a[k]) errs.push(`missing field ${k}`);
  if (ENABLE_STORIES && !a.story) errs.push("missing field story");
  if (errs.length) return errs;
  const body = a.body;
  const wc = words(body);
  if (wc < MIN_WORDS) errs.push(`body has ${wc} words, under the ${MIN_WORDS}-word minimum: expand it to 1,900-2,300 words by adding or deepening H2 sections with practical steps, worked examples, checklists and the table, written for an independent dispatcher or owner-operator; no filler and no repeating the same point in other words`);
  if (wc > MAX_WORDS) errs.push(`body has ${wc} words, over the ${MAX_WORDS}-word maximum: trim it to 1,900-2,300 words, keeping the short answer, the practical steps, the table, pros/good-to-know and who-it-is-ideal-for sections`);
  if (/^# /m.test(body)) errs.push("body must not contain an H1 (# ). Start sections with ## ");
  if ((body.match(/^## /gm) || []).length < 5) errs.push("body needs at least 5 H2 sections");
  if (!/^### /m.test(body)) errs.push("body needs at least one H3 (###) subsection");
  if (!/^## .*pros and cons/im.test(body)) errs.push('body needs a "## Pros and cons" section (or "## ... pros and cons ...")');
  if (!/\*\*Pros:?\*\*/.test(body)) errs.push('Pros and cons section must lead with a **Pros** list');
  if (!/\*\*Good to know:?\*\*|\*\*Best results(?: when)?:?\*\*|^### Good to know|^### Best results/im.test(body)) {
    errs.push('Pros and cons section needs a **Good to know** or **Best results when** list, not a drawback-style **Cons** list');
  }
  if (/^###?\s+Cons\b/m.test(body) || /\*\*Cons:?\*\*/.test(body)) {
    errs.push('use **Good to know** or **Best results when** instead of a **Cons** heading');
  }
  if (!/^## .*who .{0,40}(ideal for|(it|this) is for)/im.test(body)) {
    errs.push('body needs a "## Who it\'s ideal for" section (or similar positive fit wording)');
  }
  if (/^## .*who should skip/im.test(body) || /^###?\s+Who should skip/im.test(body)) {
    errs.push('reframe "who should skip it" as "## Who it\'s ideal for" with a positive fit note');
  }
  if (/^## (sources|faq|frequently asked)/im.test(body)) errs.push("do not write Sources or FAQ sections in body; they come from fields");
  if (!/^## The short answer\n/i.test(body.trimStart())) errs.push('body must open with "## The short answer"');
  else {
    const afterHeading = body.trimStart().replace(/^##[^\n]*\n+/, "");
    const opening = (afterHeading.split(/\n\s*\n/)[0] || "")
      .replace(/\[([^\]]+)\](\([^)]*\))/g, "$1")
      .replace(/[*_`]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const openingWords = opening.split(/\s+/).filter(Boolean).length;
    if (openingWords < 40 || openingWords > 60) {
      errs.push(`opening answer is ${openingWords} words; it must be a 40-60 word direct answer to the title`);
    }
  }
  if (ctx.product) {
    const n = (body.match(new RegExp(`\\{%\\s*product\\s+"${ctx.product}"\\s*%\\}`, "g")) || []).length;
    if (n !== 1) errs.push(`body must contain the line {% product "${ctx.product}" %} exactly once`);
    const short = body.search(/\{%\s*product\s+"[a-z0-9-]+"\s*%\}/);
    if (short !== -1) {
      const start = body.lastIndexOf("\n## ", short);
      const slice = body.slice(start === -1 ? 0 : start, short);
      const cons = slice.match(/\b(trade-?offs?|drawbacks?|limitations?|not a replacement|it is not for|who should skip|does not add a pump|not a pressure washer|treat it as a second surface|hard on (?:a |the )?knife)\b/i);
      if (cons) errs.push(`sales section must be benefits-only (remove "${cons[0]}" from the paragraphs above the product box)`);
    }
  } else if (/\{%\s*product/.test(body)) errs.push("this article has no product; remove the product shortcode");
  if (/\{%(?!\s*product\s+"[a-z0-9-]+"\s*%\})/.test(body)) errs.push("no Nunjucks tags other than the product shortcode");
  const internal = mdLinks(body).filter((l) => l.href.startsWith("/"));
  const known = new Set(ctx.existing.map((g) => g.url));
  const targets = internal.map((l) => l.href.split("#")[0]);
  for (const t of targets) if (!known.has(t)) errs.push(`internal link ${t} is not an existing article URL`);
  if (new Set(targets).size !== targets.length) errs.push("each internal target may be linked only once in body");
  if (new Set(targets).size < Math.min(3, known.size)) errs.push(`only ${new Set(targets).size} in-sentence internal links; need 3-6 different articles`);
  if (new Set(targets).size > 6) errs.push("more than 6 internal links");
  for (const l of internal) {
    const line = body.slice(body.lastIndexOf("\n", l.index) + 1, body.indexOf("\n", l.index) === -1 ? undefined : body.indexOf("\n", l.index));
    if (/^#/.test(line)) errs.push(`internal link inside a heading: ${l.full}`);
    if (/^(click here|here|this|read more|this guide)$/i.test(l.text.trim())) errs.push(`weak anchor text "${l.text}"`);
  }
  const productHref = (ctx.product && PRODUCTS[ctx.product] && /^https?:\/\//i.test(String(PRODUCTS[ctx.product].href || "").trim())) ? PRODUCTS[ctx.product].href : "";
  for (const l of mdLinks(body).filter((x) => /^https?:/i.test(x.href))) {
    let host = ""; try { host = new URL(l.href).hostname.replace(/^www\./, ""); } catch {}
    if (BANNED_HOST.test(host)) errs.push(`forbidden external link ${host}`);
    else if (AFFIL_HOSTS.includes(host) && !sameOffer(l.href, productHref)) errs.push(`forbidden external link ${host}`);
  }
  if (ctx.product && productHref) {
    const ctas = mdLinks(body).filter((l) => sameOffer(l.href, productHref));
    if (!ctas.length) errs.push("body needs at least one in-sentence call to action linking to the product's affiliate URL");
    for (const l of ctas) {
      if (/^(click here|here|this|read more|this guide|buy now)$/i.test(l.text.trim())) errs.push(`weak affiliate anchor text "${l.text}"`);
    }
  }
  const hay = [body, ...a.faq.map((f) => `${f.q} ${f.a}`), a.description, a.dek, a.storyMetaTitle || "", a.storyMetaDescription || "", ...(Array.isArray(a.story) ? a.story.map((s) => `${s.title || ""} ${s.text || ""}`) : [])].join("\n");
  const hits = riskyHits(hay);
  if (hits.length) errs.push(`remove these claims (no tests, ratings, testimonials or medical claims): ${hits.join("; ")}`);
  const untested = untestedHits(hay);
  if (untested.length) errs.push(`do not say or imply we did not test or use the product (remove: ${untested.join("; ")})`);
  const advice = adviceHits(hay);
  if (advice.length) errs.push(`do not claim to give legal, tax, insurance, or financial advice (remove: ${advice.join("; ")}); this is general information`);
  if (ctx.pillarUrl && !targets.includes(ctx.pillarUrl)) errs.push(`link the cluster pillar inside a sentence: ${ctx.pillarUrl}`);
  if (/\bcommercial\b/.test(ctx.intent || "") && !/^## .*(how to choose|what to look for|what to check|compare)/im.test(body)) errs.push('buyer-intent guide needs a "## How to choose" (or "What to look for") section');
  if (Array.isArray(ctx.suggestedTools) && ctx.suggestedTools.length) {
    const have = new Set(targets);
    const missing = ctx.suggestedTools.filter((url) => !have.has(url));
    if (missing.length) errs.push(`on-topic calculator(s) must be linked inside a sentence: ${missing.join(", ")}`);
  }
  const hedges = sellerHedgeHits(hay);
  if (hedges.length) errs.push(`state product benefits confidently as what the product is designed to do; do not hedge with seller-attribution phrases (remove: ${hedges.join("; ")})`);
  if (ENABLE_STORIES && (!Array.isArray(a.story) || a.story.length !== 7)) errs.push("story must have exactly 7 cards");
  if (ENABLE_STORIES) {
    const storyTitle = cleanStoryTitle(a.storyMetaTitle);
    if (storyTitle.length < 12 || storyTitle.length > 48) errs.push(`storyMetaTitle must be 12-48 chars (got ${storyTitle.length}): give the Web Story its own short, catchy English title, different from the article title, e.g. "Rate Confirmation Red Flags in Slides"`);
    if (storyTitle && storyTitle.length > String(a.title || "").trim().length - 5) errs.push(`storyMetaTitle must be clearly shorter than the article title (${String(a.title).trim().length} chars): use at most ${String(a.title).trim().length - 5} chars`);
    if (storyTitle && (normalizedTitle(storyTitle) === normalizedTitle(a.title) || normalizedTitle(storyTitle) === normalizedTitle(a.metaTitle))) errs.push("storyMetaTitle must differ from the article title and metaTitle: write a shorter, catchier Web Story title with a different angle");
  }
  if (a.faq.length < 4) errs.push("faq needs 4-6 items");
  if (a.metaTitle.length > 65) errs.push("metaTitle must be at most 60 characters");
  if (a.description.length < 110 || a.description.length > 170) errs.push("description must be 140-160 characters");
  if (!/^[a-z0-9-]{8,80}$/.test(a.slug)) errs.push("slug must be lowercase-hyphenated");
  if (ctx.existing.some((g) => g.url.endsWith(`/${a.slug}/`))) errs.push("slug already exists");
  return errs;
}

// ---------- cluster context (pillar + siblings) ----------
function clusterContext(item) {
  const cl = item.cluster && STRATEGY.clusters ? STRATEGY.clusters[item.cluster] : null;
  if (!cl) return null;
  const published = QUEUE_ITEMS.filter((x) => x.status === "done" && x.cluster === item.cluster && x.id !== item.id && x.url);
  const pillar = item.role === "pillar" ? null : published.find((x) => x.id === cl.pillar) || null;
  const siblings = published.filter((x) => !pillar || x.id !== pillar.id);
  return { name: cl.name, pillarUrl: pillar ? pillar.url : "", pillarTopic: pillar ? pillar.topic : "", siblingUrls: siblings.map((x) => x.url), isPillar: item.role === "pillar", intent: item.intent || cl.intent || "" };
}

function selectRelevantGuides(item, existing, limit = 30) {
  const queryText = `${item.topic || ""} ${item.keyword || ""} ${item.cluster || ""} ${item.silo || ""}`.toLowerCase();
  const qTokens = new Set(queryText.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length > 2));
  const cluster = clusterContext(item);
  const mustUrls = new Set([
    ...(cluster?.pillarUrl ? [cluster.pillarUrl] : []),
    ...(cluster?.siblingUrls || []),
    ...suggestedTools(item),
  ]);
  const scored = existing.map((g) => {
    const text = `${g.url} ${g.data?.title || ""}`.toLowerCase();
    let score = mustUrls.has(g.url) ? 100 : 0;
    if (item.silo && g.url.startsWith(`/${item.silo}/`)) score += 10;
    for (const tok of qTokens) if (text.includes(tok)) score += 3;
    return { g, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((x) => x.g);
}

// ---------- prompt ----------
function buildPrompt(item, existing, feedback) {
  const product = item.product ? PRODUCTS[item.product] : null;
  const promptGuides = selectRelevantGuides(item, existing, 30);
  const list = promptGuides.map((g) => `- ${g.url} | ${g.data.title}`).join("\n");
  const requiredTools = suggestedTools(item);
  const toolNudge = requiredTools.length
    ? `This topic MUST include an in-sentence Markdown link to each of these calculators: ${requiredTools.join(", ")}.`
    : "If a calculator in the list is clearly on-topic (true rate per mile or deadhead, dispatch fees, or factoring cost), link it inside a sentence.";
  const liveHref = Boolean(product && /^https?:\/\//i.test(String(product.href || "").trim()));
  const cctx = clusterContext(item);
  const productBlock = product ? `
PRODUCT FOR THIS ARTICLE (the only facts you may state about it; do NOT invent a price, spec, size, rating, or review):
key: ${item.product}
name: ${product.name}
${liveHref ? `affiliate URL (use this exact URL for in-text calls to action): ${product.href}` : "affiliate URL: NONE YET. The affiliate program is not live. Do not link the product's name or website anywhere, do not write any URL for it, and do not mention an affiliate program, application, or approval."}
facts: ${product.summary} ${product.points.join(" ")}
State these facts confidently as what the product is designed to do or does. Do not hedge them with "according to the seller," "per the seller," "the manufacturer says," "the brand claims," "per the product page," "the seller presents," or "is marketed as."
Write a short section near the end titled "Where ${product.name} fits" (or similar). In that section, and in every paragraph that sells the product, mention ONLY benefits and persuade the reader to look at the offer. Never mention cons, trade-offs, drawbacks, limitations, or what the product is not. Do not undercut the product there (no "but it won't...", no "treat it as a second surface", no "not a replacement for..."). Elsewhere in the article, keep the how-to honest, but do not undercut the product: the "## Pros and cons" section should lead with strong **Pros**, then a **Good to know** or **Best results when** list of constructive usage, care, or fit tips (not a drawback list). Frame the audience section as "## Who it's ideal for" (or similar), with a short positive fit note rather than a "who should skip it" or "it is not for" block.
Place this exact line on its own line, once, at the end of that benefits-only sales section: {% product "${item.product}" %}
${liveHref ? `The product box already includes a button to the same offer. Still include in-sentence Markdown links to the affiliate URL: [natural, specific anchor](${product.href}). Write at least two of these CTAs in benefit-focused sentences, where a reader who is ready to look at the offer would naturally want them. Never use "click here", "buy now", or "this guide" as the anchor. Do not place a CTA immediately after a list of drawbacks.` : "Keep the product section about what the product does for this reader. There is no link to place yet; the site adds the offer box when the link exists."}
Do not write an affiliate disclosure, a commission notice, or a "we may earn" line; the site inserts a short note automatically before the first offer link.` : `
This is a helpful guide with no product box. Do not include any product shortcode or affiliate URL. Do not present any single vendor as the answer and do not invent vendor facts. Load boards, agencies, and tools may be named when they are the subject; leave plan details and prices to their official pages.`;
  const factsBlock = Array.isArray(item.facts) && item.facts.length ? `
VERIFIED FACTS YOU MAY STATE (use these and no other numbers, fees, or timelines):
${item.facts.map((f) => `- ${f}`).join("\n")}` : "";
  const clusterBlock = cctx ? `
TOPIC CLUSTER: ${cctx.name}${cctx.intent ? ` (search intent: ${cctx.intent})` : ""}.
${cctx.isPillar ? `This is the PILLAR guide for the cluster. It should be the most complete answer on the subject and link to published sibling guides where they fit.` : cctx.pillarUrl ? `The cluster pillar is already published. You MUST link to it inside a normal sentence: ${cctx.pillarUrl} ("${cctx.pillarTopic}").` : `The cluster pillar is not published yet; do not link to it.`}
${cctx.siblingUrls.length ? `Published sibling guides in this cluster you should link to where they genuinely fit (at least one): ${cctx.siblingUrls.join(", ")}.` : ""}` : "";
  const commercial = /commercial/.test(item.intent || "");
  const intentBlock = commercial ? `
BUYER-INTENT SHAPE: this reader is choosing something. Include (a) a "## How to choose" section with 4-6 concrete criteria, each tied to a decision the reader can make, and (b) a short "## Ask before you sign" or "## Check before you commit" checklist. Say who each option fits ("best for") in plain terms. Never rank vendors, never call anything "the best" without a stated criterion, and never state a price, fee, or percentage unless it is in a block above; send the reader to the official pricing or terms page instead.` : "";
  return `You write for Dispatch Cove (dispatchcove.com), a US English guide site for truck dispatchers and owner-operators. US English, US units. Audience: dispatchers, small fleets, and owner-operators in the United States.

Every article must balance three goals. The piece should read as a useful guide first, not as an ad:
1) ATTRACT TRAFFIC (SEO). Write for this target long-tail search and the real intent behind it: "${item.keyword}". Put the target keyword, or a very close natural variant, in the title (the title becomes the on-page H1), in the 40-60 word opening answer, and in exactly one H2. Use descriptive, specific H2/H3s a searcher would scan. The first paragraph must be a direct 40-60 word answer to the title question, so a search or AI system can quote it. The FAQ field should cover related questions people actually search.
2) ADD REAL VALUE. The guide must stand on its own as practical how-to help even if the reader never clicks a product link. Give clear steps, constructive "good to know" tips, and advice they can use today. Be specific, never filler.
3) SELL, WITHOUT READING AS AN AD. When a product is provided, give it a benefits-only sales section: concrete benefits, a next step, and in-sentence calls to action to the affiliate URL. In that section, and in any paraphrase of the product box, never mention cons, trade-offs, or drawbacks. Do not write a sales letter, and do not treat the product as the only possible answer in the rest of the guide.

Voice: plain, specific, confident, a little dry; short declarative sentences; practical steps; in Pros and cons, lead with benefits and frame the rest as gentle "good to know" or "best results when" tips, not drawbacks; in the product sales section, only benefits. Persuasive because it is useful, never bland filler, never hype.

ARTICLE TOPIC: ${item.topic}
TARGET LONG-TAIL SEARCH: "${item.keyword}"
SILO: ${item.silo}
TODAY: ${TODAY}
${clusterBlock}${intentBlock}${factsBlock}
${productBlock}

HARD RULES
1. Body: 1,750-2,510 words of Markdown, aiming for 1,900-2,300 (drafts outside 1,750-2,510 are rejected and sent back to be expanded or trimmed, so count as you write). Use ## for sections and ### for subsections. No H1. Open with "## The short answer", then immediately a single 40-60 word paragraph that directly answers the title question in plain English. No preamble, no "in this guide", no throat-clearing. Then write 6-8 more H2 sections of roughly 230-320 words each, with practical steps, worked examples, checklists or lists where they help an independent dispatcher or owner-operator, so the length comes from substance; never pad or repeat the same point in other words. The 4-6 FAQ questions stay in the "faq" field, not the body. Include "## Pros and cons" that leads with a strong bold **Pros** list, then a bold **Good to know** or **Best results when** list of constructive usage, care, or fit tips (never a drawback-style **Cons** list). Include "## Who it's ideal for" (or similar positive wording) with a short positive fit note; do not write a "who should skip it" or "it is not for" block. Do NOT write a Sources or FAQ section in the body.
1b. SHAPE: right after the 40-60 word answer, add one short bold line starting "**Who this is for:**" that names the reader in one sentence. Include one Markdown table (3-6 rows, 2-4 columns) somewhere useful: a comparison, a checklist, or a worked-example layout. Every table cell must be a fact you can stand behind: definitions, criteria, steps, formulas, or facts from the blocks above or from an official source you cite. No prices, fees, rates, plan names, or percentages in a table unless they appear in a block above. If a number would help, use an obvious round example and label it "Example". Never invent statistics.
2. Never claim we tested, tried, used, measured, or reviewed anything. Also never state or imply that we did not test or use a product. Do not write phrases such as "we haven't tested", "we have not used", "we did not use", "not hands-on", "this desk has not tested", or "not a test by Dispatch Cove." No testimonials, quotes from customers, review counts, star ratings, or invented statistics. No medical or health claims. No prices or specs unless given above. Attribute official publications (.gov, .edu, or a care/manual page) clearly. For the featured product, state the given benefits confidently as what the product is designed to do or does (for example, "Summar Shield is designed to protect approved invoices when a broker fails to pay," not "according to the seller, Summar Shield..."). Never write hedging phrases such as "according to the seller," "the manufacturer says," "the brand claims," "per the product page," "per the seller," "per the maker," "the seller says," "the seller presents," or "is marketed as." You may still point readers to the current offer, price, or care instructions on the seller's page.
2b. PRODUCT SALES SECTION: when a product is provided, the "Where X fits" section (or equivalent) and any paragraph that sells the product must be benefits-only and should persuade the reader to look at the offer. Write those benefits as facts about what the product is designed to do, not as attributed claims. Never mention cons, trade-offs, drawbacks, or what the product cannot do in that section.
2c. PROS AND AUDIENCE: do not undercut the product in "## Pros and cons" or the audience section either. Lead with strong benefits. Turn any limitations into gentle, constructive "good to know" / "best results when" tips (usage, care, or fit). Frame the audience as "who it's ideal for," not "who should skip it." Stay honest: no false claims, no medical claims, no fake testimonials, and never say or imply that we did not test or use the product.
3. INTERNAL LINKS: put 3-6 links to DIFFERENT existing pages from the list below INSIDE normal sentences, as Markdown links [descriptive anchor](/path/). Anchors are 2-6 natural words describing the target topic (vary them; never "click here"/"this guide"). Each target at most once. Never inside headings. Only use URLs from this list:
${list}
${toolNudge} Calculator pages live under /tools/ and count toward the 3-6 internal links. Prefer a relevant calculator and a guide in the same silo when both fit naturally.
4. EXTERNAL SOURCES: cite 2-3 real, neutral authority pages (US .gov, .edu extension services, or an official manufacturer care/manual page) that you are confident exist at that exact URL; link each once inside a sentence in the body and list it in "sources". Also add 2 extra backup candidates at the end of "sources" with "inline": false (prefer stable official pages like fmcsa.dot.gov, transportation.gov, or the official product or agency page that is certain to exist). Mark the linked ones "inline": true. Never link to stores, Amazon, marketplaces, or blogs/roundups with affiliate links.
5. FAQ: 4-6 real questions people search, answers 2-4 sentences.
5b. STYLE: US spelling (color, not colour). Named agencies, load boards, and official tools are fine when they are the subject. Do not invent brands. Do not copy the product facts word for word; paraphrase briefly and let the product box carry the details. Only attribute a claim to a source if that page is specifically about it; otherwise state general advice without attribution. Internal links must read naturally: if a target is only loosely related, write a short bridging sentence that gives the reader a real reason to click.
5c. ADVICE: this is general information, not legal, tax, insurance, or financial advice. Do not claim the guide is advice of that kind, and do not invent deadlines, tax rates, penalties, coverage outcomes, or case results. When you mention rules or filings, point readers to the official source and, if a decision is at stake, to a qualified professional or their base jurisdiction.
6. Web Story: exactly 7 cards. Card 1 is a cover. The last card invites reading the full guide. Card titles 3-7 words, text max 18 words. For each card give a concrete stock-photo search query (2-4 plain words, a real scene from U.S. trucking or a dispatch office, no brand names, no logos, no text in the scene) and alt text describing that scene. Every card must have a different imageQuery so the publisher can fetch a different photo for each slide. ${product ? 'Set "kind":"product" on exactly one card about the product itself; other cards "kind":"stock".' : 'All cards "kind":"stock".'} Also give the Web Story its own SEO angle so it does not compete with the article in Google: "storyMetaTitle" is the Web Story's own short, catchy English title: 25-45 chars (never over 48; the page adds " — Web Story"), clearly different wording from "title" and "metaTitle" so the Story does not compete with the article, for example "5 Quick Steps: ...", "... at a Glance", "... in Slides", "... Checklist in Slides". No ellipsis, no invented numbers, no income promises, no misleading clickbait. "storyMetaDescription" is a 110-155 char meta description for the Story that presents it as a quick visual story and ends with "Swipe through, then read the full guide." Benefits-only, no invented numbers, no testing claims.
7. "related": choose the 3 most related existing articles (href from the list) with a one-sentence note on why.
8. Mid-article photo: do not put any image, figure, or HTML in the body (the publisher inserts one photo later). Set "midImageSection" to the exact H2 text of a practical how-to section near the middle (not "The short answer", not pros/cons, not "who it's ideal for" or "who it is for"). Set "midImageQuery" to a 2-4 word stock-photo search for a real scene that illustrates that section (no brand names, no text in the scene). Set "midImageAlt" to one descriptive sentence for that photo that naturally includes the target keyword.

Return ONLY JSON with this shape:
{"title": "question or how-to headline, max 70 chars", "metaTitle": "max 60 chars", "description": "meta description 140-160 chars", "dek": "1-2 sentence standfirst", "slug": "lowercase-hyphen-slug", "readTimeNote": "", "heroQuery": "stock photo search for a wide hero image, 2-4 words", "heroAlt": "alt text for that hero", "midImageSection": "exact H2 text", "midImageQuery": "2-4 word photo search", "midImageAlt": "descriptive alt including the keyword", "body": "markdown", "toc": [{"heading": "exact H2 text", "label": "2-4 word label"}], "faq": [{"q": "", "a": ""}], "sources": [{"name": "Publisher, page title", "url": "https://...", "note": "one sentence on what it supports"}], "related": [{"href": "/path/", "title": "", "note": ""}], "storyMetaTitle": "the Web Story's own short, catchy English title, 25-45 chars, different wording from the article title", "storyMetaDescription": "110-155 chars, quick visual story, ends: Swipe through, then read the full guide.", "story": [{"id": "short-id", "title": "", "text": "", "imageQuery": "", "alt": "", "kind": "stock"}]}
${feedback ? `\nYOUR PREVIOUS DRAFT FAILED THESE CHECKS. Fix every one:\n- ${feedback.join("\n- ")}\n` : ""}`;
}


function esc(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
function midFigureHtml({ src, src800, src1600, alt, width, height, caption, captionHtml, product }) {
  const img = src
    ? `<img src="${src}" alt="${esc(alt)}" width="${width}" height="${height}" loading="lazy" decoding="async">`
    : `<img src="${src800}" srcset="${src800} 800w, ${src1600} 1600w" sizes="(min-width: 1040px) 40rem, calc(100vw - 2.5rem)" alt="${esc(alt)}" width="${width}" height="${height}" loading="lazy" decoding="async">`;
  const photo = product
    ? `<a class="product-photo-link affiliate-link" data-product="${esc(product.name)}" href="${esc(product.href)}" rel="sponsored nofollow noopener" target="_blank">${img}</a>`
    : img;
  return `<figure class="frame mid-figure">\n${photo}\n<figcaption>${captionHtml || esc(caption)}</figcaption>\n</figure>`;
}
function insertMidImage(body, figure, headingHint) {
  const headings = [...body.matchAll(/^## .+$/gm)];
  const skip = /the short answer|who (it|this) is for|who it.?s ideal for|pros and cons|good to know|best results/i;
  const usable = headings.filter((h) => !skip.test(h[0]));
  const pool = usable.length ? usable : headings.slice(1);
  if (!pool.length) {
    const midAt = Math.max(0, Math.floor(body.length / 2));
    const cut = body.indexOf("\n\n", midAt);
    const at = cut === -1 ? midAt : cut;
    return `${body.slice(0, at)}\n\n${figure}\n${body.slice(at)}`;
  }
  let target;
  const hint = String(headingHint || "").trim().toLowerCase();
  if (hint) target = pool.find((h) => h[0].slice(3).trim().toLowerCase() === hint);
  if (!target) {
    const midAt = Math.floor(body.length / 2);
    target = pool.reduce((best, h) => Math.abs(h.index - midAt) < Math.abs(best.index - midAt) ? h : best);
  }
  let at = target.index + target[0].length;
  const rest = body.slice(at);
  const lead = rest.match(/^\n+(?:\{%[\s\S]*?%\}[ \t]*\n+|[^#\n][^\n]*(?:\n(?!## |### |$)[^\n]*)*\n*)/);
  if (lead) at += lead[0].length;
  return `${body.slice(0, at).replace(/\n*$/, "\n\n")}${figure}\n\n${body.slice(at).replace(/^\n*/, "")}`;
}
function resolveExistingFile(p) {
  if (!p) return "";
  const file = join(SRC, String(p).replace(/^\//, ""));
  try {
    if (statSync(file).isFile()) return file;
  } catch {}
  return "";
}

function producerMidPath(product) {
  if (!product) return "";
  for (const p of [...(product.storyImages || []), product.image]) {
    const file = resolveExistingFile(p);
    if (file) return file;
  }
  return "";
}

// ---------- images ----------
const usedImages = new Set();
const REGISTRY = join(import.meta.dirname, "hero-registry.json");
const HERO_DHASH_MAX = 8; // 64-bit dHash; this close usually means the same photo
const usedHeroes = []; // { slug, file, sha256, dhash, sourceUrl, sourceId, role }

function srcAsset(p, suffix = "") {
  const rel = String(p || "").replace(/^\//, "");
  if (!rel) return "";
  if (suffix) return join(SRC, `${rel}${suffix}`);
  return join(SRC, rel);
}
function pixabayId(url) {
  const m = String(url || "").match(/-(\d+)\/?(?:[?#].*)?$/);
  return m ? m[1] : "";
}
function sha256Buf(buf) {
  return createHash("sha256").update(buf).digest("hex");
}
async function dhashHex(buf, size = 8) {
  const { data } = await sharp(buf).rotate().grayscale().resize(size + 1, size, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  let bits = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) bits += data[y * (size + 1) + x] < data[y * (size + 1) + x + 1] ? "1" : "0";
  }
  return BigInt(`0b${bits}`).toString(16).padStart((size * size) / 4, "0");
}
function hammingHex(a, b) {
  if (!a || !b) return 64;
  return (BigInt(`0x${a}`) ^ BigInt(`0x${b}`)).toString(2).replace(/0/g, "").length;
}
function rememberSource(url, id) {
  if (url) usedImages.add(url);
  if (id) usedImages.add(`pixabay:${id}`);
}
function heroSharp(buf, w = 1600) {
  return sharp(buf).rotate().resize(w, Math.round((w * 9) / 16), { fit: "cover", position: "attention" }).webp({ quality: 72 });
}
const usedContentSha = new Set();
const usedContentDhash = [];
function rememberContent(sha, dhash) {
  if (sha) usedContentSha.add(sha);
  if (dhash) usedContentDhash.push(dhash);
}
function heroLooksUsed(dhash, sha) {
  if (sha && (usedContentSha.has(sha) || usedHeroes.some((h) => h.sha256 === sha))) return true;
  if (!dhash) return false;
  return usedHeroes.some((h) => hammingHex(h.dhash, dhash) <= HERO_DHASH_MAX)
    || usedContentDhash.some((h) => hammingHex(h, dhash) <= HERO_DHASH_MAX);
}
async function bufferLooksUsed(buf) {
  const variants = [buf];
  // Re-encode with the hero pipeline so a source file is caught when it would
  // produce a hero already on the site (SHA of the raw file often differs).
  try { variants.push(await heroSharp(buf, 1600).toBuffer()); } catch { /* raw-hash checks still apply */ }
  for (const v of variants) {
    const sha = sha256Buf(v);
    if (usedContentSha.has(sha) || usedHeroes.some((h) => h.sha256 === sha)) return true;
    const dhash = await dhashHex(v);
    if (heroLooksUsed(dhash, sha)) return true;
  }
  return false;
}
async function indexPublishedImages() {
  usedContentSha.clear();
  usedContentDhash.length = 0;
  for (const h of usedHeroes) rememberContent(h.sha256, h.dhash);
  const dir = join(SRC, "assets", "images");
  const files = [];
  const walk = (p) => {
    if (!existsSync(p)) return;
    for (const ent of readdirSync(p, { withFileTypes: true })) {
      const fp = join(p, ent.name);
      if (ent.isDirectory()) walk(fp);
      else if (/\.(webp|jpe?g|png)$/i.test(ent.name)) files.push(fp);
    }
  };
  walk(dir);
  for (const fp of files) {
    const rel = (fp.startsWith(`${ROOT}/`) ? fp.slice(ROOT.length + 1) : fp).replaceAll("\\", "/");
    const published = /(^|\/)guide-/.test(rel) || rel.includes("/articles/") || rel.includes("/stories/");
    if (!published) continue;
    const buf = readFileSync(fp);
    const sha = sha256Buf(buf);
    if (usedContentSha.has(sha)) continue;
    usedContentSha.add(sha);
    usedContentDhash.push(await dhashHex(buf));
  }
}
function loadHeroRegistry() {
  // Merge the on-disk registry (source URLs/IDs) with a fresh scan of published heroes.
  let stored = [];
  try {
    if (existsSync(REGISTRY)) stored = JSON.parse(readFileSync(REGISTRY, "utf8")).heroes || [];
  } catch (e) { log(`hero registry read failed: ${e.message}`); }
  const byFile = new Map(stored.map((h) => [h.file, h]));
  usedHeroes.length = 0;
  for (const g of guides()) {
    const hero = g.data?.hero;
    if (!hero) continue;
    const file = srcAsset(hero, "-1600.webp");
    if (!existsSync(file)) continue;
    const buf = readFileSync(file);
    const rel = file.startsWith(`${ROOT}/`) ? file.slice(ROOT.length + 1) : file;
    const prev = byFile.get(rel) || {};
    const slug = g.data.slug || String(g.data.permalink || "").replace(/^\/|\/$/g, "").split("/").pop() || prev.slug || "";
    usedHeroes.push({
      slug,
      file: rel,
      sha256: sha256Buf(buf),
      dhash: "",
      sourceUrl: prev.sourceUrl || "",
      sourceId: prev.sourceId || pixabayId(prev.sourceUrl),
      role: "hero",
    });
    rememberSource(prev.sourceUrl, prev.sourceId || pixabayId(prev.sourceUrl));
  }
  // Keep source URLs for heroes that were replaced (file gone) so we still skip that stock photo.
  for (const h of stored) {
    rememberSource(h.sourceUrl, h.sourceId || pixabayId(h.sourceUrl));
    if (h.role === "hero" && h.file && !usedHeroes.some((x) => x.file === h.file) && h.sourceUrl) {
      /* URL already remembered */
    }
  }
  // Mid-article Pixabay links must not be reused as a later hero either? Mid may reuse? Task: mid must not duplicate a hero. Seed mid source URLs into usedImages too if they appear in bodies.
  for (const g of guides()) {
    for (const m of String(g.raw || "").matchAll(/https:\/\/pixabay\.com\/photos\/[^"'\s)]+/g)) {
      rememberSource(m[0], pixabayId(m[0]));
    }
  }
}
async function fillHeroDhashes() {
  for (const h of usedHeroes) {
    if (h.dhash) continue;
    const abs = h.file.startsWith("/") ? h.file : join(ROOT, h.file);
    if (!existsSync(abs)) continue;
    h.dhash = await dhashHex(readFileSync(abs));
  }
}
function writeHeroRegistry() {
  const payload = {
    _readme: "Hero images already used on the site. The autowriter skips these by source URL/ID and by file or perceptual hash when picking a new hero. Mid-article photos also skip any hero.",
    heroes: usedHeroes.map((h) => ({
      slug: h.slug,
      file: h.file,
      sha256: h.sha256,
      dhash: h.dhash,
      sourceUrl: h.sourceUrl || "",
      sourceId: h.sourceId || "",
      role: h.role || "hero",
    })),
  };
  writeFileSync(REGISTRY, `${JSON.stringify(payload, null, 2)}\n`);
}
async function rememberHero({ slug, file, buf, sourceUrl, sourceId }) {
  const sha = sha256Buf(buf);
  const dhash = await dhashHex(buf);
  const rel = file.startsWith(`${ROOT}/`) ? file.slice(ROOT.length + 1) : file;
  const rec = { slug: slug || "", file: rel, sha256: sha, dhash, sourceUrl: sourceUrl || "", sourceId: sourceId || pixabayId(sourceUrl), role: "hero" };
  const i = usedHeroes.findIndex((h) => h.file === rel || h.slug === rec.slug);
  if (i >= 0) usedHeroes[i] = rec; else usedHeroes.push(rec);
  rememberSource(rec.sourceUrl, rec.sourceId);
  rememberContent(rec.sha256, rec.dhash);
  writeHeroRegistry();
  return rec;
}

let openverseBlocked = false;
const JUNK = /poster|painting|drawing|illustration|engraving|lithograph|map\b|specimen|logo|diagram|coat of arms|flag|film|movie|catalog|catalogue|page \d|book|scan|statue|temple|church|cathedral|saint|god|goddess|shrine|buddha|krishna|shiva|ganesh|idol|deity|religio|bible|cross\b|portrait of|stamp|coin|advert|\bad\b|magazine|newspaper/i;

async function pixabaySearch(query, { orientation = "horizontal", perPage = 10 } = {}) {
  if (!PIXABAY || !query) return [];
  const params = new URLSearchParams({
    key: PIXABAY,
    q: query,
    image_type: "photo",
    orientation,
    safesearch: "true",
    per_page: String(perPage),
  });
  const r = await fetch(`https://pixabay.com/api/?${params}`, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) { log(`pixabay ${r.status}`); return []; }
  const data = await r.json();
  return Array.isArray(data.hits) ? data.hits : [];
}
function scorePixabayHit(hit, query) {
  const terms = String(query || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const tags = String(hit.tags || "").toLowerCase();
  let score = 0;
  for (const t of terms) if (tags.includes(t)) score += 3;
  if ((hit.imageWidth || 0) >= 1200) score += 1;
  score += Math.log10((hit.downloads || 0) + 1) / 10;
  score += Math.log10((hit.likes || 0) + 1) / 20;
  if (JUNK.test(tags)) score -= 5;
  return score;
}
async function downloadPixabayHit(hit) {
  const url = hit.largeImageURL || hit.webformatURL;
  if (!url) return null;
  const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  const meta = await sharp(buf).metadata();
  if (!meta.width || Math.min(meta.width, meta.height) < 540) return null;
  return { buf, meta, url, pageURL: hit.pageURL, tags: hit.tags, w: hit.imageWidth, h: hit.imageHeight, credit: "Pixabay" };
}
async function pixabayMidImage(query) {
  try {
    const hits = await pixabaySearch(query, { orientation: "horizontal", perPage: 20 });
    const ranked = hits
      .filter((h) => {
        const url = h.largeImageURL || h.webformatURL;
        const id = String(h.id || pixabayId(h.pageURL));
        return url && !usedImages.has(url) && !usedImages.has(h.pageURL) && !usedImages.has(`pixabay:${id}`);
      })
      .sort((a, b) => scorePixabayHit(b, query) - scorePixabayHit(a, query));
    for (const hit of ranked) {
      const got = await downloadPixabayHit(hit);
      if (!got) continue;
      if (await bufferLooksUsed(got.buf)) { log(`pixabay mid skipped, matches an existing hero: ${hit.pageURL || got.url}`); continue; }
      usedImages.add(got.url);
      if (hit.pageURL) usedImages.add(hit.pageURL);
      rememberSource(hit.pageURL, String(hit.id || pixabayId(hit.pageURL)));
      return { ...got, source: "Pixabay", pixabay: true };
    }
    if (!hits.length) log("pixabay: no hits for query");
  } catch (e) { log(`pixabay ${e.message}`); }
  return null;
}
async function jpegUnder(buf, width = 1200, maxBytes = 200 * 1024) {
  let quality = 82;
  let out = await sharp(buf).rotate().resize({ width, withoutEnlargement: true }).jpeg({ quality, mozjpeg: true }).toBuffer();
  let w = width;
  while (out.length > maxBytes && quality > 48) {
    quality -= 8;
    out = await sharp(buf).rotate().resize({ width: w, withoutEnlargement: true }).jpeg({ quality, mozjpeg: true }).toBuffer();
  }
  while (out.length > maxBytes && w > 800) {
    w -= 100;
    out = await sharp(buf).rotate().resize({ width: w, withoutEnlargement: true }).jpeg({ quality: 60, mozjpeg: true }).toBuffer();
  }
  return out;
}

async function candidates(query, aspect, n = 4, { skipPixabay = false } = {}) {
  const out = [];
  const qs = [...new Set([query, query.split(" ").slice(0, 2).join(" ")])];
  for (const q of qs) {
    const lists = [];
    if (PIXABAY && !skipPixabay) {
      try {
        const orient = aspect === "tall" ? "vertical" : "horizontal";
        const hits = await pixabaySearch(q, { orientation: orient, perPage: 15 });
        lists.push(hits.map((p) => ({
          url: p.largeImageURL || p.webformatURL,
          w: p.imageWidth,
          h: p.imageHeight,
          title: p.tags || "",
          credit: "Pixabay",
          pageURL: p.pageURL,
          sourceId: String(p.id || ""),
        })).filter((x) => x.url && !usedImages.has(x.url) && !usedImages.has(x.pageURL) && !usedImages.has(`pixabay:${x.sourceId}`)));
      } catch (e) { log(`pixabay ${e.message}`); }
    }
    if (PEXELS) {
      try {
        const orient = aspect === "tall" ? "portrait" : "landscape";
        const u = `https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&per_page=15&orientation=${orient}`;
        const r = await fetch(u, { headers: { Authorization: PEXELS, "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
        if (r.ok) lists.push((await r.json()).photos.map((p) => ({
          url: p.src?.large2x || p.src?.large || p.src?.original,
          w: p.width,
          h: p.height,
          title: `${p.alt || ""} ${p.photographer || ""}`,
          credit: `Photo by ${p.photographer} on Pexels`,
        })).filter((x) => x.url));
        else log(`pexels ${r.status}`);
      } catch (e) { log(`pexels ${e.message}`); }
    }
    if (!openverseBlocked) {
      try {
        const u = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(q)}&license=cc0,pdm&category=photograph&page_size=20&mature=false${aspect ? `&aspect_ratio=${aspect}` : ""}`;
        const r = await fetch(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
        if (r.status === 403 || r.status === 429) { openverseBlocked = true; log(`openverse ${r.status}; using Wikimedia Commons only`); }
        else if (r.ok) lists.push((await r.json()).results.map((x) => ({ url: x.url, w: x.width, h: x.height, title: `${x.title} ${(x.tags || []).map((t) => t.name).join(" ")}`, credit: `${x.title || "Photo"}${x.creator ? ` by ${x.creator}` : ""}, ${String(x.license).toUpperCase()} via Openverse` })));
        else log(`openverse ${r.status}`);
      } catch (e) { log(`openverse ${e.message}`); }
    }
    try {
      const u = `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrlimit=30&gsrsearch=${encodeURIComponent(q + " filetype:bitmap filemime:jpeg")}&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=1600`;
      const r = await fetch(u, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
      if (r.ok) {
        const pages = Object.values((await r.json()).query?.pages || {});
        lists.push(pages.map((p) => ({ p, ii: p.imageinfo?.[0] })).filter(({ ii }) => ii && /^(cc0|public domain|pd)/i.test(ii.extmetadata?.LicenseShortName?.value || ""))
          .map(({ p, ii }) => ({ url: ii.thumburl || ii.url, w: ii.width, h: ii.height, title: `${p.title} ${(ii.extmetadata?.ImageDescription?.value || "").replace(/<[^>]+>/g, "").slice(0, 200)}`, credit: `${p.title.replace(/^File:/, "").replace(/\.\w+$/, "")}, ${ii.extmetadata.LicenseShortName.value}, Wikimedia Commons` })));
      }
    } catch (e) { log(`commons ${e.message}`); }
    for (const x of lists.flat()) {
      if (out.length >= n) break;
      if (!x.url || usedImages.has(x.url) || usedImages.has(x.pageURL) || (x.sourceId && usedImages.has(`pixabay:${x.sourceId}`)) || out.some((o) => o.url === x.url) || JUNK.test(x.title) || Math.min(x.w || 0, x.h || 0) < 600) continue;
      try {
        const r = await fetch(x.url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30000) });
        if (!r.ok) continue;
        const buf = Buffer.from(await r.arrayBuffer());
        const meta = await sharp(buf).metadata();
        if (!meta.width || Math.min(meta.width, meta.height) < 540) continue;
        if (await bufferLooksUsed(buf)) continue;
        const thumb = await sharp(buf).rotate().resize(320, 320, { fit: "inside" }).jpeg({ quality: 60 }).toBuffer();
        out.push({ ...x, buf, thumb });
      } catch { /* next */ }
    }
    if (out.length >= n) break;
  }
  return out;
}
// One Gemini vision call picks a fitting photo for every slot (or none).
async function pickImages(slots) {
  const parts = [];
  let text = "Pick photos for a US truck-dispatch article. For each slot below, choose the ONE candidate that is a real photograph clearly showing the described scene (or very close). Reject drawings, posters, scans, documents, specimens, religious or political imagery, close-up faces of identifiable people, images with visible text or logos, and anything off-topic. If no candidate fits, answer -1. Never pick the same candidate for two slots.\n";
  let k = 0;
  for (const s of slots) {
    text += `\nSLOT ${s.key}: "${s.want}". Candidates: ${s.cands.map((c) => { c.id = k++; return `#${c.id}`; }).join(", ") || "none"}`;
    for (const c of s.cands) parts.push({ text: `Candidate #${c.id}:` }, { inline_data: { mime_type: "image/jpeg", data: c.thumb.toString("base64") } });
  }
  text += `\n\nReturn JSON {"picks": {"<slot key>": <candidate number or -1>}}`;
  if (FORCE_PROVIDER === "groq" || GEMINI_DEAD || !KEY) {
    log("image pick skipped (Gemini vision unavailable); using first unused candidate");
    return {};
  }
  try {
    const { out } = await gemini(text, { temperature: 0, models: LITE, parts });
    return out.picks || {};
  } catch (e) { log(`image pick failed: ${e.message}`); return {}; }
}
async function portrait(buf, out, contain = false) {
  mkdirSync(dirname(out), { recursive: true });
  if (!contain) return sharp(buf).rotate().resize(720, 960, { fit: "cover", position: "attention" }).webp({ quality: 72 }).toFile(out);
  const bg = await sharp(buf).rotate().resize(720, 960, { fit: "cover" }).blur(30).modulate({ brightness: 0.85 }).toBuffer();
  const fg = await sharp(buf).rotate().resize(680, 900, { fit: "inside" }).toBuffer();
  return sharp(bg).composite([{ input: fg, gravity: "centre" }]).webp({ quality: 74 }).toFile(out);
}

// ---------- writing an article ----------
// Distinct visual SEO angle for the Web Story (story.metaTitle / story.metaDescription).
function storyAngleFields(a, storyPages) {
  const angle = storyAngle({
    slug: a.slug,
    articleTitle: a.title,
    articleMetaTitle: a.metaTitle,
    coverTitle: storyPages?.[0]?.title,
    cards: storyPages || [],
    proposed: { title: a.storyMetaTitle, description: a.storyMetaDescription },
  });
  return { metaTitle: angle.metaTitle, metaDescription: angle.metaDescription };
}


function frontMatter(a, item, wc, heroCredit, storyPages) {
  const silo = silos.find((s) => s.slug === item.silo);
  const tocMap = new Map((a.toc || []).map((t) => [t.heading.trim(), t.label]));
  const toc = [...a.body.matchAll(/^## (.+)$/gm)].map((m) => ({ id: slugify(m[1].trim()), label: tocMap.get(m[1].trim()) || m[1].trim() }));
  toc.push({ id: "sources", label: "Sources" });
  const fm = {
    layout: "layouts/article.njk", tags: "guide", title: a.title, metaTitle: a.metaTitle, description: a.description, dek: a.dek,
    silo: item.silo, siloName: silo ? silo.name : item.silo, date: TODAY, updated: TODAY, readTime: `${Math.max(4, Math.round(wc / 200))} min read`,
    authorId: assignAuthor(item.silo, a.slug),
    hero: `/assets/images/guide-${a.slug}`, heroHeight: 900, heroAlt: a.heroAlt, heroCaption: heroCredit.startsWith("Dispatch Cove") ? "Illustration by Dispatch Cove." : `Stock photo: ${heroCredit}`,
    ogImage: `/assets/images/guide-${a.slug}-1600.webp`, ogAlt: a.heroAlt, permalink: `/${item.silo}/${a.slug}/`,
    related: a.related.slice(0, 3), toc, faq: a.faq.map((f) => ({ q: f.q, a: f.a })),
    autowriter: { provider: a._provider || "gemini", model: a._model, queueId: item.id },
  };
  if (ENABLE_STORIES) {
    // Cover headline must be clearly shorter than the article title (João, 17/12/2026).
    if (storyPages?.[0] && String(storyPages[0].title || "").trim().length > String(a.title || "").trim().length - 5) storyPages[0].title = storyAngleFields(a, storyPages).metaTitle;
    fm.story = {
      slug: a.slug,
      ...storyAngleFields(a, storyPages),

      ...(item.product ? { product: item.product } : {}),
      pages: storyPages,
    };
  }
  return yaml.dump(fm, { lineWidth: -1, noRefs: true, quotingType: '"' }).replace(/^(date|updated): ["']?(\d{4}-\d\d-\d\d)["']?$/gm, "$1: $2");
}

const GROQ_DRAFT_HINT = `
CRITICAL FOR THIS DRAFT:
- The "body" field MUST be 1,900-2,300 words of markdown (never under 1,750 or over 2,510). Count the words before you return. A short body will be rejected and sent back to be expanded: open with "## The short answer" plus a 40-60 word answer, then 6-8 H2 sections of roughly 230-320 words each with steps and examples.
- "storyMetaTitle" must be the Web Story's own short, catchy English title (25-45 chars), different from "title" and "metaTitle".
- Do not put "## Sources", "## FAQ", or "## Frequently asked questions" in the body; those belong in the faq and sources JSON fields.
- Include at least one ### heading, 5+ ## sections, and open with "## The short answer" followed by a 40-60 word paragraph.
- "faq" must have 4-6 items and "story" must have exactly 7 cards as top-level JSON fields (not body sections).
- "description" must be 140-160 characters.
- If a product is provided, include the exact {% product "..." %} line once and at least two in-sentence affiliate Markdown CTAs.
- Include 3-6 in-sentence internal links to existing article URLs from the list.
`;

async function draft(item, existing, feedback, provider) {
  let prompt = buildPrompt(item, existing, feedback);
  if (provider === "groq" || FORCE_PROVIDER === "groq") prompt += GROQ_DRAFT_HINT;
  const { provider: usedProvider, model, out } = process.env.AW_FAKE_DRAFT
    ? { provider: "fake", model: "fake", out: JSON.parse(readFileSync(process.env.AW_FAKE_DRAFT, "utf8")) }
    : await complete(prompt, { provider, reasoning: provider === "groq" ? "medium" : undefined });
  out._provider = usedProvider;
  out._model = model;
  for (const k of ["title", "metaTitle"]) {
    if (typeof out[k] === "string" && out[k].trim()) out[k] = grammarTitle(out[k]);
  }
  out.slug = slugify(out.slug || out.title || item.topic);
  out.related = (out.related || []).filter((r) => existing.some((g) => g.url === r.href));
  // verify sources; unlink any failing or non-authority URL
  const okSources = [];
  for (const s of (out.sources || []).slice(0, 6)) {
    if (okSources.length >= 3) break;
    let host = ""; try { host = new URL(s.url).hostname; } catch {}
    const allowed = host && !BANNED_HOST.test(host) && !AFFIL_HOSTS.some((h) => host.endsWith(h));
    if (allowed && await urlOk(s.url)) { if (new URL(s.url).pathname.replace(/\/+$/, "") === "") s.name = String(s.name).split(",")[0] + " (home page)"; okSources.push(s); } else log(`dropping source ${s.url}`);
  }
  out.sources = okSources;
  const okSet = new Set(okSources.map((s) => s.url));
  out.body = String(out.body || "").replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (m, t, u) => (okSet.has(u) ? m : t));
  return out;
}

async function rescueSources(a) {
  log("no source verified; asking for replacement sources");
  try {
    const { out } = await complete(`For a US truck-dispatch article titled "${a.title}" (${a.description}), list 8 real, stable, neutral authority web pages (specific pages, not home pages) (US .gov such as FMCSA, official agency pages, or official vendor documentation) that support general advice in it. Prefer top-level pages that certainly exist. Return JSON {"sources":[{"name":"Publisher, page title","url":"https://...","note":"one sentence on what it supports"}]}`, { temperature: 0.2, models: LITE });
    const ok = [];
    for (const s of out.sources || []) {
      if (ok.length >= 2) break;
      let host = ""; try { host = new URL(s.url).hostname; } catch {}
      if (host && new URL(s.url).pathname.replace(/\/+$/, "") !== "" && !BANNED_HOST.test(host) && await urlOk(s.url)) ok.push(s);
    }
    return ok;
  } catch (e) { log(`rescue failed: ${e.message}`); return []; }
}

// ---------- deterministic fixes (no LLM call) ----------
function splitBodySections(body) {
  return String(body).split(/\n(?=## )/);
}
function sectionHeading(sec) {
  const m = String(sec).match(/^## (.+)$/m);
  return m ? m[1].trim() : "";
}
function isProtectedSection(sec) {
  const h = sectionHeading(sec).toLowerCase();
  return /^the short answer/.test(h) || /^bottom line/.test(h) || /pros and cons/.test(h) || /who .{0,40}(ideal for|(it|this) is for)/.test(h) || /\{%\s*product/.test(sec);
}
function internalTargets(body) {
  return [...new Set(mdLinks(body).filter((l) => l.href.startsWith("/")).map((l) => l.href.split("#")[0]))];
}
function anchorFor(g) {
  let t = String(g.data?.title || "").split(/[?:!|]/)[0].replace(/\s+/g, " ").trim();
  const w = t.split(" ");
  if (w.length > 7) t = w.slice(0, 7).join(" ");
  t = t.split(" ").map((w) => (/^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase())).join(" ");
  return t || "a related guide";
}

function ensureInternalLinks(a, ctx) {
  if (!a || typeof a.body !== "string") return a;
  const existing = (ctx.existing || []).filter((g) => g.url);
  if (!existing.length) return a;
  const byUrl = new Map(existing.map((g) => [g.url, g]));
  const known = new Set(byUrl.keys());
  const item = ctx.item || {};
  const linked = () => internalTargets(a.body).filter((t) => known.has(t));
  const wanted = [];
  const pushUrl = (u) => {
    if (!u || !byUrl.has(u) || linked().includes(u) || wanted.some((w) => w.url === u)) return;
    wanted.push(byUrl.get(u));
  };
  if (ctx.pillarUrl) pushUrl(ctx.pillarUrl);
  for (const t of ctx.suggestedTools || []) pushUrl(t);
  for (const g of selectRelevantGuides(item, existing, 20)) {
    if (new Set([...linked(), ...wanted.map((w) => w.url)]).size >= 3) break;
    pushUrl(g.url);
  }
  const todo = wanted.filter((g) => !linked().includes(g.url));
  const room = Math.max(0, 6 - linked().length);
  todo.length = Math.min(todo.length, room);
  if (!todo.length) return a;
  const phrases = todo.map((g) => `[${anchorFor(g)}](${g.url})`);
  const list = phrases.length === 1 ? phrases[0] : `${phrases.slice(0, -1).join(", ")} and ${phrases[phrases.length - 1]}`;
  const sentence = `For more detail on related steps, see ${list}.`;
  let idx = a.body.lastIndexOf("\n## Bottom line");
  const prod = a.body.search(/\n\{%\s*product/);
  const cut = [prod >= 0 && (idx < 0 || prod < idx) ? prod : -1].filter((x) => x >= 0);
  if (cut.length) idx = Math.min(...cut);
  if (idx >= 0) a.body = a.body.slice(0, idx).replace(/\s*$/, "") + `\n\n${sentence}\n` + a.body.slice(idx);
  else a.body = a.body.replace(/\s*$/, "") + `\n\n${sentence}\n`;
  log(`auto-inserted internal links: ${todo.map((g) => g.url).join(", ")}`);
  return a;
}

function shortAnswerWords(x) {
  return String(x).replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`]/g, "").split(/\s+/).filter(Boolean).length;
}

function shortenParagraph(para, min, max, count) {
  const text = String(para || "").trim();
  if (count(text) <= max) return text;
  const finish = (x) => {
    let y = x.trim().replace(/[,;:\u2013\u2014-]+$/, "").trim();
    if (!/[.!?]$/.test(y)) y += ".";
    return y;
  };
  const sentences = text.match(/[^.!?]+[.!?]+(\s+|$)/g) || [text];
  let keep = "";
  let next = "";
  for (const snt of sentences) {
    const cand = (keep + " " + snt).trim();
    if (count(cand) > max) { next = snt.trim(); break; }
    keep = cand;
  }
  if (keep && count(keep) >= min) return keep.trim();
  if (next) {
    const pieces = next.split(/(?<=[,;:\u2014])\s+|\s+\u2013\s+/);
    let part = keep;
    for (const piece of pieces) {
      const cand = (part + " " + piece).trim();
      if (count(finish(cand)) > max) break;
      part = cand;
    }
    const cut = finish(part);
    if (part && part !== keep && count(cut) >= min && count(cut) <= max) return cut;
  }
  const tokens = text.split(/\s+/).filter(Boolean);
  for (let n = tokens.length - 1; n > 0; n--) {
    const cand = finish(tokens.slice(0, n).join(" "));
    const c = count(cand);
    if (c > max) continue;
    if (c < min) break;
    const last = tokens[n - 1].replace(/[^a-z']/gi, "").toLowerCase();
    if (/^(a|an|the|and|or|but|to|of|for|with|in|on|at|by|from|as|that|which|is|are|be|your|its|their)$/.test(last)) continue;
    return cand;
  }
  return "";
}

function fixShortAnswerLength(a) {
  const body = a.body;
  const m = body.match(/^(\s*## The short answer\n+)([^\n]+)/i);
  if (!m) return;
  const para = m[2];
  const n = shortAnswerWords(para);
  if (n <= 60) return;
  const keep = shortenParagraph(para, 40, 60, shortAnswerWords);
  if (keep && shortAnswerWords(keep) >= 40 && shortAnswerWords(keep) <= 60) {
    a.body = body.replace(m[0], () => m[1] + keep);
    log(`auto-trimmed short answer from ${n} to ${shortAnswerWords(keep)} words`);
  }
}

function fixBottomLineLength(a) {
  const secs = splitBodySections(a.body);
  const i = secs.findIndex((sec, k) => k > 0 && /^bottom line$/i.test(sectionHeading(sec)));
  if (i < 0 || i !== secs.length - 1) return;
  const lines = secs[i].split("\n");
  const content = lines.slice(1).join("\n").trim();
  if (!content || /\n\s*\n/.test(content) || /^([-*]|\d+\.|\||#)/m.test(content)) return;
  const n = words(content);
  if (n <= 80 || n > 120) return;
  const keep = shortenParagraph(content.replace(/\s*\n\s*/g, " "), 25, 80, words);
  if (keep && words(keep) >= 25 && words(keep) <= 80) {
    secs[i] = lines[0] + "\n\n" + keep + "\n";
    a.body = secs.join("\n");
    log(`auto-trimmed Bottom line from ${n} to ${words(keep)} words`);
  }
}

function ensureH3(a) {
  if (/^### /m.test(a.body)) return;
  const secs = splitBodySections(a.body);
  let best = -1, bestLen = 0;
  secs.forEach((sec, i) => {
    if (i === 0 || isProtectedSection(sec) || !/^## /.test(sec)) return;
    if (sec.split(/\n\s*\n/).length < 3) return;
    const len = words(sec);
    if (len > bestLen) { bestLen = len; best = i; }
  });
  if (best < 0) return;
  const paras = secs[best].split(/\n\s*\n/);
  let at = -1;
  for (let i = Math.max(2, Math.floor(paras.length / 2)); i < paras.length; i++) {
    if (paras[i] && !/^(#|-|\*|\||\{%|>|\d+\.)/.test(paras[i].trim())) { at = i; break; }
  }
  if (at < 0) return;
  paras.splice(at, 0, "### A closer look");
  secs[best] = paras.join("\n\n");
  a.body = secs.join("\n");
  log("auto-inserted an H3 subsection");
}

function trimLongBody(a) {
  const start = words(a.body);
  let guard = 0;
  while (words(a.body) > MAX_WORDS && guard++ < 40) {
    const secs = splitBodySections(a.body);
    const order = secs.map((sec, i) => ({ i, len: words(sec) }))
      .filter(({ i }) => i > 0 && /^## /.test(secs[i]) && !isProtectedSection(secs[i]))
      .sort((x, y) => y.len - x.len);
    let removed = false;
    for (const { i } of order) {
      const blocks = secs[i].split(/\n\s*\n/);
      for (let b = blocks.length - 1; b >= 1; b--) {
        const blk = blocks[b].trim();
        if (!blk || /^(#|\||\{%|<)/.test(blk)) continue;
        const bw = words(blk);
        if (bw < 20 || bw > 200) continue;
        if (words(a.body) - bw < 1950) continue;
        const trial = secs.map((sec, k) => (k === i ? blocks.filter((_, j) => j !== b).join("\n\n") : sec)).join("\n");
        const before = internalTargets(a.body).length;
        if (internalTargets(trial).length < Math.min(before, 3)) continue;
        a.body = trial;
        removed = true;
        break;
      }
      if (removed) break;
    }
    if (!removed) break;
  }
  if (words(a.body) !== start) log(`auto-trimmed long body from ${start} to ${words(a.body)} words`);
}

function deterministicFixes(a, ctx) {
  if (!a || typeof a.body !== "string") return a;
  ensureInternalLinks(a, ctx);
  fixShortAnswerLength(a);
  fixBottomLineLength(a);
  ensureH3(a);
  trimLongBody(a);
  const known = new Set(ctx.existing.map((g) => g.url));
  const seen = new Set();
  let n = 0;
  a.body = a.body.replace(/\[([^\]]+)\]\((\/[^)\s]*)\)/g, (m, t, href) => {
    const target = href.split("#")[0];
    if (!known.has(target) || seen.has(target) || n >= 6) return t;
    seen.add(target); n++;
    return m;
  });
  return a;
}

function lengthScore(a) {
  const wc = words(a?.body || "");
  if (wc < MIN_WORDS) return MIN_WORDS - wc;
  if (wc > MAX_WORDS) return wc - MAX_WORDS;
  return 0;
}

function bodyOutline(body) {
  return splitBodySections(body).map((sec, i) => `${i}: ## ${sectionHeading(sec) || "(intro)"} (${words(sec)} words)`).join("\n");
}

async function repairDraft(a, errs, item, existing, provider) {
  log(`repairing ${provider} draft (${errs.length} checks)`);
  const curWc = words(a.body || "");
  const target = 2100;
  const wcNote = curWc < MIN_WORDS
    ? `Current body word count is ${curWc} words. It must be ${MIN_WORDS}-${MAX_WORDS}. ADD about ${target - curWc} words (at least ${MIN_WORDS + 60 - curWc}, and do not push the body past 2,400): expand 1-3 existing middle sections with practical freight-dispatch steps, worked math examples, checklists or criteria, and/or insert 1-2 new H2 sections before "## Bottom line". Do not shorten other sections.`
    : curWc > MAX_WORDS
      ? `Current body word count is ${curWc} words. It must be ${MIN_WORDS}-${MAX_WORDS}. REMOVE about ${curWc - target} words by replacing 1-3 long middle sections with shorter versions. Keep "## The short answer", "## Pros and cons", "## Who it's ideal for", and "## Bottom line".`
      : `Current body word count is ${curWc} words, already within ${MIN_WORDS}-${MAX_WORDS}. Do NOT change the length by more than about 80 words in total.`;
  const prompt = `You previously wrote a Dispatch Cove article as JSON. It failed these quality checks:
- ${errs.join("\n- ")}
${wcNote}

Do NOT rewrite the whole article. Return ONLY a JSON patch with the pieces that must change:
{
  "replace_sections": [{"heading": "exact existing H2 text without ##", "markdown": "the full replacement section, starting with its ## heading"}],
  "insert_sections": [{"markdown": "a full new section starting with ## heading (inserted just before ## Bottom line)"}],
  "short_answer": "optional: replacement paragraph for the 40-60 word paragraph under ## The short answer",
  "fields": {"optional replacements for": "title, metaTitle, description, dek, storyMetaTitle, storyMetaDescription, faq, story, sources, related, heroQuery, heroAlt, midImageSection, midImageQuery, midImageAlt"}
}
Omit arrays/keys you do not need. Never replace "## The short answer" or "## Bottom line" unless a listed check is about them.
Rules: final body must be ${MIN_WORDS}-${MAX_WORDS} words of markdown (aim 1,900-2,300), written for independent U.S. truck dispatchers and owner-operators; no filler or repetition. Body opens with "## The short answer" followed by a 40-60 word paragraph, has at least 5 H2 sections and at least one ### subsection, a "## Pros and cons" section with **Pros** and **Good to know** (never a **Cons** heading), and a "## Who it's ideal for" section. No Sources/FAQ in body. Never claim tests, ratings, hands-on trials, or legal/tax/insurance advice. "storyMetaTitle" is a short, catchy English Web Story title, 12-48 chars, clearly shorter than and different from the article title. faq has 4-6 items; story has exactly 7 cards; metaTitle <= 60 chars; description is 140-160 chars. Keep existing internal links and affiliate CTAs and add missing ones. ${item.product ? `Keep {% product "${item.product}" %} once, and in-sentence CTAs to ${PRODUCTS[item.product]?.href || "the product URL"}.` : "Do not add a product shortcode."}

BODY OUTLINE (section index: heading (words)):
${bodyOutline(a.body || "")}

CURRENT JSON:
${JSON.stringify({ ...a, _model: undefined, _provider: undefined, _imageReport: undefined })}
`;
  const { provider: usedProvider, model, out } = await complete(prompt, { provider, temperature: 0.4, reasoning: provider === "groq" ? "medium" : undefined });
  const isPatch = out && (Array.isArray(out.replace_sections) || Array.isArray(out.insert_sections) || typeof out.short_answer === "string" || (out.fields && typeof out.fields === "object"));
  if (!isPatch) {
    const merged = { ...a, ...(out || {}), _provider: usedProvider, _model: model, slug: slugify(out?.slug || a.slug || item.topic) };
    if (!Array.isArray(merged.sources) || !merged.sources.length) merged.sources = a.sources || [];
    if (typeof merged.body !== "string") merged.body = a.body;
    return merged;
  }
  const next = { ...a, _provider: usedProvider, _model: model };
  const fields = out.fields && typeof out.fields === "object" ? out.fields : {};
  for (const k of ["title", "metaTitle", "description", "dek", "storyMetaTitle", "storyMetaDescription", "faq", "story", "sources", "related", "heroQuery", "heroAlt", "midImageSection", "midImageQuery", "midImageAlt"]) {
    const v = fields[k] !== undefined ? fields[k] : out[k];
    if (v !== undefined && v !== null && v !== "") next[k] = v;
  }
  if (!Array.isArray(next.sources) || !next.sources.length) next.sources = a.sources || [];
  let secs = splitBodySections(String(a.body || ""));
  const norm = (h) => String(h || "").replace(/^#+\s*/, "").replace(/\s+/g, " ").trim().toLowerCase();
  for (const r of Array.isArray(out.replace_sections) ? out.replace_sections : []) {
    if (!r || typeof r.markdown !== "string" || !/^## /m.test(r.markdown.trim())) continue;
    const idx = secs.findIndex((sec, i) => i > 0 && norm(sectionHeading(sec)) === norm(r.heading));
    if (idx < 0) { log(`repair: section "${r.heading}" not found; skipped replacement`); continue; }
    secs[idx] = r.markdown.trim() + "\n";
  }
  for (const ins of Array.isArray(out.insert_sections) ? out.insert_sections : []) {
    const md = typeof ins === "string" ? ins : ins?.markdown;
    if (typeof md !== "string" || !/^## /m.test(md.trim())) continue;
    const bl = secs.findIndex((sec, i) => i > 0 && /^bottom line$/i.test(sectionHeading(sec)));
    secs.splice(bl >= 0 ? bl : secs.length, 0, md.trim() + "\n");
  }
  let body = secs.join("\n").replace(/\n{3,}/g, "\n\n");
  if (typeof out.short_answer === "string" && out.short_answer.trim()) {
    body = body.replace(/^(\s*## The short answer\n+)([^\n]+)/i, (m, h) => h + out.short_answer.trim());
  }
  secs = splitBodySections(body);
  const bl = secs.findIndex((sec, i) => i > 0 && /^bottom line$/i.test(sectionHeading(sec)));
  if (bl >= 0 && bl !== secs.length - 1) {
    const [b] = secs.splice(bl, 1);
    secs.push(b.trim() + "\n");
    body = secs.join("\n");
  }
  next.body = body;
  log(`targeted repair applied: ${curWc} -> ${words(next.body)} words`);
  return next;
}

function checkCtx(item, existing) {
  const cluster = clusterContext(item);
  return { product: item.product, existing, item, pillarUrl: cluster?.pillarUrl || "", intent: cluster?.intent || item.intent || "", suggestedTools: suggestedTools(item) };
}

async function draftPassing(item, existing, feedback, provider) {
  log(`drafting with ${provider}`);
  const ctx = checkCtx(item, existing);
  let a = await draft(item, existing, feedback, provider);
  a = autoFix(a, ctx);
  a = deterministicFixes(a, ctx);
  let errs = checkArticle(a, ctx);
  if (!a.sources.length) a.sources = await rescueSources(a);
  if (!a.sources.length) errs.push("none of your source URLs returned HTTP 200; give real, stable .gov/.edu/industry URLs");
  for (let rep = 1; rep <= 2 && errs.length; rep++) {
    log(`${rep === 1 ? "draft 1" : "repair 1"} issues (${provider}): ${errs.join(" | ")}`);
    try {
      const prev = a;
      const prevErrs = errs;
      a = await repairDraft(a, errs, item, existing, provider);
      a = autoFix(a, ctx);
      a = deterministicFixes(a, ctx);
      errs = checkArticle(a, ctx);
      if (errs.length && (lengthScore(a) > lengthScore(prev) || errs.length > prevErrs.length + 1)) {
        log(`repair did not improve the draft (${words(prev.body)} -> ${words(a.body)} words, ${prevErrs.length} -> ${errs.length} issues); keeping the previous draft`);
        a = prev;
        errs = prevErrs;
      }
      if (!a.sources.length) a.sources = await rescueSources(a);
      if (!a.sources.length) errs.push("no verified sources");
    } catch (e) {
      log(`repair ${rep} failed (${provider}): ${e.message}`);
      break;
    }
  }
  if (errs.length && provider !== "groq") {
    try {
      log(`repair still has issues (${provider}): ${errs.join(" | ")}; one more targeted repair`);
      const prev = a, prevErrs = errs;
      let b = await repairDraft(a, errs, item, existing, provider);
      b = autoFix(b, ctx);
      b = deterministicFixes(b, ctx);
      let bErrs = checkArticle(b, ctx);
      if (!b.sources.length) b.sources = await rescueSources(b);
      if (!b.sources.length) bErrs.push("no verified sources");
      if (!bErrs.length || lengthScore(b) < lengthScore(prev) || (lengthScore(b) === lengthScore(prev) && bErrs.length < prevErrs.length)) {
        a = b; errs = bErrs;
      }
    } catch (e) {
      log(`targeted repair 3 failed (${provider}): ${e.message}`);
    }
  }
  if (errs.length) {
    log(`repair still has issues (${provider}): ${errs.join(" | ")}; doing a full redraft`);
    const prev = a, prevErrs = errs;
    a = await draft(item, existing, errs, provider);
    a = autoFix(a, ctx);
    a = deterministicFixes(a, ctx);
    errs = checkArticle(a, ctx);
    if (!a.sources.length) a.sources = await rescueSources(a);
    if (!a.sources.length) errs.push("no verified sources");
    if (errs.length && (lengthScore(prev) < lengthScore(a) || (lengthScore(prev) === lengthScore(a) && prevErrs.length < errs.length))) {
      log(`redraft is worse than the earlier draft (${words(a.body)} vs ${words(prev.body)} words); keeping the earlier draft`);
      a = prev; errs = prevErrs;
    }
    if (errs.length) throw new Error(`draft 2 still fails (${provider}): ${errs.join(" | ")}`);
  }
  return a;
}

async function writeArticle(item, existing) {
  assertBudget("writeArticle");
  const providers = writerProviders();
  if (!providers.length) throw Object.assign(new Error("No article writer available (need GEMINI_API_KEY or GROQ_API_KEY)"), { fatal: true });
  let a;
  let lastDraftErr;
  const initialFeedback = item._buildError ? [`The site build failed on the last try; avoid whatever caused this: ${item._buildError.slice(-1200)}`] : undefined;
  for (const provider of providers) {
    try {
      a = await draftPassing(item, existing, initialFeedback, provider);
      log(`accepted draft from ${a._provider} / ${a._model}`);
      break;
    } catch (e) {
      lastDraftErr = e;
      log(`${provider} did not produce a passing draft: ${e.message}`);
      if (e.fatal && !writerProviders().filter((p) => p !== provider).length) throw e;
    }
  }
  if (!a) throw lastDraftErr || new Error("no provider produced a passing draft");
  // images
  const imgDir = join(SRC, "assets", "images");
  const product = item.product ? PRODUCTS[item.product] : null;
  const productImgs = product ? [resolveExistingFile(product.image), ...(product.storyImages || []).map(resolveExistingFile)].filter(Boolean) : [];
  const midProducerFile = producerMidPath(product);
  const midQuery = a.midImageQuery || a.heroQuery;
  let midPixabay = null;
  if (!midProducerFile) midPixabay = await pixabayMidImage(midQuery);
  const slots = [{ key: "hero", want: a.heroAlt || a.heroQuery, cands: await candidates(a.heroQuery, "wide") }];
  for (const c of slots[0].cands) usedImages.add(c.url);
  for (const [i, card] of (ENABLE_STORIES ? a.story || [] : []).entries()) {
    if (card.kind === "product" && productImgs.length) continue;
    const cands = await candidates(card.imageQuery || a.heroQuery, "tall", 3);
    for (const c of cands) usedImages.add(c.url);
    slots.push({ key: `card${i + 1}`, want: card.alt || card.imageQuery, cands });
  }
  if (!midProducerFile && !midPixabay) {
    const midCands = await candidates(midQuery, "wide", 4, { skipPixabay: true });
    for (const c of midCands) usedImages.add(c.url);
    slots.push({ key: "mid", want: a.midImageAlt || midQuery, cands: midCands });
  }
  const picks = await pickImages(slots);
  const chosen = {};
  const taken = new Set();
  for (const s of slots) {
    const c = s.cands.find((x) => x.id === Number(picks[s.key]));
    if (c && !taken.has(c.url)) { chosen[s.key] = c; taken.add(c.url); }
  }
  const silo = silos.find((x) => x.slug === item.silo);
  const fallbacks = [silo?.image, "/assets/images/hero-home", "/assets/images/shelf-getting-started", "/assets/images/shelf-load-boards", "/assets/images/shelf-factoring", "/assets/images/shelf-software", "/assets/images/shelf-owner-operators", "/assets/images/shelf-compliance"].filter(Boolean)
    .map((b) => srcAsset(b, "-1600.webp")).filter((f, i, arr) => arr.indexOf(f) === i && existsSync(f));
  const unusedFallbacks = [];
  let fb = 0;
  for (const f of fallbacks) {
    if (!(await bufferLooksUsed(readFileSync(f)))) unusedFallbacks.push(f);
  }
  const heroTries = [];
  if (chosen.hero) heroTries.push(chosen.hero);
  for (const c of (slots[0].cands || [])) {
    if (c && !heroTries.includes(c)) heroTries.push(c);
  }
  let hero = null;
  for (const c of heroTries) {
    if (!c?.buf) continue;
    if (await bufferLooksUsed(c.buf)) {
      log(`hero candidate skipped, already used: ${c.pageURL || c.url || "stock"}`);
      continue;
    }
    hero = c;
    break;
  }
  if (!hero && unusedFallbacks.length) {
    hero = { buf: readFileSync(unusedFallbacks.shift()), credit: "Dispatch Cove illustration", house: true };
  }
  if (!hero) throw new Error("no unused hero image available (stock and site illustrations already used)");
  for (const w of [1600, 800]) {
    await heroSharp(hero.buf, w).toFile(join(imgDir, `guide-${a.slug}-${w}.webp`));
  }
  await sharp(hero.buf).rotate().resize(1600, Math.round((1600 * 9) / 16), { fit: "cover", position: "attention" }).jpeg({ quality: 84 }).toFile(join(imgDir, `guide-${a.slug}-1600.jpg`));
  await rememberHero({
    slug: a.slug,
    file: join(imgDir, `guide-${a.slug}-1600.webp`),
    buf: readFileSync(join(imgDir, `guide-${a.slug}-1600.webp`)),
    sourceUrl: hero.pageURL || "",
    sourceId: hero.sourceId || pixabayId(hero.pageURL),
  });
  const imageReport = [`hero: ${hero.house ? "site illustration (no fitting stock photo)" : "stock photo"}`];
  const storyPages = [];
  const tones = ["ink", "moss"];
  for (const [i, card] of (ENABLE_STORIES ? a.story || [] : []).entries()) {
    const out = join(imgDir, "stories", a.slug, `p${i + 1}.webp`);
    let alt = card.alt;
    if (card.kind === "product" && productImgs.length) {
      await portrait(readFileSync(productImgs.shift()), out, true);
      alt = `Seller photo: ${product.name}. ${product.alt || ""}`.trim();
      imageReport.push(`card ${i + 1}: seller photo`);
    } else if (chosen[`card${i + 1}`]) {
      await portrait(chosen[`card${i + 1}`].buf, out);
      imageReport.push(`card ${i + 1}: stock photo`);
    } else {
      const f = fallbacks[fb++ % fallbacks.length];
      await portrait(readFileSync(f), out, true);
      alt = "Photograph related to truck dispatch work";
      imageReport.push(`card ${i + 1}: site illustration (no fitting stock photo)`);
    }
    storyPages.push({ id: slugify(card.id || `card-${i + 1}`) || `card-${i + 1}`, title: card.title, text: card.text, image: `/assets/images/stories/${a.slug}/p${i + 1}.webp`, imageWidth: 720, imageHeight: 960, alt, tone: tones[i % 2] });
  }
  const wc = words(a.body);
  let mid = null;
  if (midProducerFile) {
    mid = { buf: readFileSync(midProducerFile), credit: product.caption || "Seller photo.", product, source: "producer photo" };
  } else if (midPixabay) {
    mid = midPixabay;
  } else if (chosen.mid) {
    mid = { ...chosen.mid, source: "stock photo" };
  } else if (fallbacks.length) {
    mid = unusedFallbacks.length
      ? { buf: readFileSync(unusedFallbacks.shift()), credit: "Dispatch Cove illustration", house: true, source: "site illustration (no fitting stock photo)" }
      : null;
  }
  if (mid && await bufferLooksUsed(mid.buf)) {
    log(`mid image skipped, matches an existing hero`);
    mid = null;
  }
  if (mid) {
    const alt = a.midImageAlt || (mid.product && product.alt) || a.heroAlt || "Photograph illustrating this guide";
    if (mid.pixabay) {
      const dir = join(imgDir, "articles");
      mkdirSync(dir, { recursive: true });
      const jpg = await jpegUnder(mid.buf);
      writeFileSync(join(dir, `${a.slug}.jpg`), jpg);
      const meta = await sharp(jpg).metadata();
      const page = mid.pageURL || "https://pixabay.com/";
      a.body = insertMidImage(a.body, midFigureHtml({
        src: `/assets/images/articles/${a.slug}.jpg`,
        alt,
        width: meta.width,
        height: meta.height,
        captionHtml: `Photo: <a href="${esc(page)}" rel="nofollow noopener" target="_blank">Pixabay</a>`,
      }), a.midImageSection);
      imageReport.push(`mid-article: Pixabay (${page})`);
    } else {
      const midBase = `guide-${a.slug}-mid`;
      const midH = Math.round((1600 * 9) / 16);
      const fit = mid.product || mid.house ? "contain" : "cover";
      for (const w of [1600, 800]) {
        await sharp(mid.buf).rotate().resize(w, Math.round((w * 9) / 16), {
          fit,
          position: "attention",
          background: { r: 247, g: 243, b: 234, alpha: 1 },
        }).webp({ quality: 72 }).toFile(join(imgDir, `${midBase}-${w}.webp`));
      }
      const caption = mid.product
        ? (product.caption || "Seller photo.")
        : (mid.house || String(mid.credit || "").startsWith("Dispatch Cove"))
          ? "Illustration by Dispatch Cove."
          : `Stock photo: ${mid.credit}`;
      a.body = insertMidImage(a.body, midFigureHtml({
        src800: `/assets/images/${midBase}-800.webp`,
        src1600: `/assets/images/${midBase}-1600.webp`,
        alt,
        width: 1600,
        height: midH,
        caption,
        product: mid.product || null,
      }), a.midImageSection);
      imageReport.push(`mid-article: ${mid.source}`);
    }
  }
  a._imageReport = imageReport;
  if (hero.house) a.heroAlt = silo?.alt || "Photograph related to truck dispatch work";
  if (ENABLE_STORIES && storyPages.length) {
    // Byte-for-byte copy: sharp().toFile() re-encodes WebP and would fail a Buffer.equals cover check.
    copyFileSync(join(imgDir, "stories", a.slug, "p1.webp"), join(imgDir, "stories", `${a.slug}.webp`));
  }
  // body + sources section
  const sourcesNote = item.product ? "\n\nProduct details come from the seller's page and can change.\n" : "\n";
  const sourcesMd = `## Sources\n\n${a.sources.map((s) => `- [${s.name}](${s.url}). ${s.note}`).join("\n")}${sourcesNote}`;
  const md = `---\n${frontMatter(a, item, wc, hero.credit, storyPages)}---\n\n${a.body.trim()}\n\n${sourcesMd}`;
  const dir = join(SRC, item.silo);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${a.slug}.md`), md);
  const internal = new Set(mdLinks(a.body).filter((l) => l.href.startsWith("/")).map((l) => l.href)).size;
  return { a, url: `/${item.silo}/${a.slug}/`, file: join(dir, `${a.slug}.md`), wc, internal };
}

// ---------- backlinks from older articles ----------
async function addBacklinks(newUrl, a, existing) {
  const cands = [];
  for (const g of existing) {
    if (g.raw.includes(`](${newUrl})`)) continue;
    const paras = g.body.split("\n").map((t, i) => ({ i, t })).filter((p) => p.t.length > 120 && !/^(#|-|\*|\{%|\||>|\d+\.|<)/.test(p.t) && (p.t.match(/\]\(/g) || []).length < 2);
    for (const p of paras.slice(0, 8)) cands.push({ file: g.file.slice(ROOT.length + 1), line: p.i, text: p.t });
  }
  if (!cands.length) return [];
  const qTokens = new Set(`${a.title || ""} ${a.description || ""}`.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length > 3));
  const pool = [...cands]
    .map((c) => {
      const low = c.text.toLowerCase();
      let sc = 0;
      for (const tok of qTokens) if (low.includes(tok)) sc++;
      return { c, sc };
    })
    .sort((x, y) => y.sc - x.sc)
    .slice(0, 18)
    .map((x) => x.c);
  const prompt = `A new article was published: "${a.title}" at ${newUrl}. Summary: ${a.description}
From the paragraphs below (from OTHER articles on the same site), pick up to 3 where a reader would genuinely benefit from a link to the new article. For each, return an EXACT phrase copied character-for-character from that paragraph (2-7 words, not already inside [...](...), not a heading) that naturally describes the new article's topic. At most one per file. If nothing fits naturally, return fewer or none. Do not rewrite anything.
Return JSON: {"links":[{"file":"","line":0,"phrase":""}]}
PARAGRAPHS:
${pool.map((c) => JSON.stringify(c)).join("\n")}`;
  let out;
  try { out = (await complete(prompt, { temperature: 0.2, models: LITE })).out; } catch (e) { log(`backlink call failed: ${e.message}`); return []; }
  const done = [];
  const seen = new Set();
  for (const l of (out.links || []).slice(0, 3)) {
    const c = cands.find((x) => x.file === l.file && x.line === l.line);
    const phrase = String(l.phrase || "");
    if (!c || seen.has(c.file) || phrase.split(/\s+/).length < 2 || phrase.split(/\s+/).length > 8) continue;
    const idx = c.text.indexOf(phrase);
    if (idx < 0 || c.text.indexOf(phrase, idx + 1) >= 0) continue;
    const inLink = mdLinks(c.text).some((m) => idx < m.index + m.full.length && idx + phrase.length > m.index);
    if (inLink) continue;
    const path = join(ROOT, c.file);
    const raw = readFileSync(path, "utf8");
    if (raw.split(c.text).length !== 2) continue;
    const newText = c.text.slice(0, idx) + `[${phrase}](${newUrl})` + c.text.slice(idx + phrase.length);
    writeFileSync(path, raw.replace(c.text, () => newText));
    seen.add(c.file);
    done.push({ file: c.file, phrase });
  }
  return done;
}

function removeSoon(topic) {
  const p = join(SRC, "_data", "silos.js");
  const raw = readFileSync(p, "utf8");
  const lines = raw.split("\n").filter((l) => l.trim() !== `${JSON.stringify(topic)},` && l.trim() !== JSON.stringify(topic));
  writeFileSync(p, lines.join("\n"));
}

function build() {
  try { sh("rm -rf _site && npx eleventy --quiet && node scripts/check-site.js"); return null; }
  catch (e) { return `${e.stdout || ""}\n${e.stderr || ""}`.trim().slice(-3000); }
}

// ---------- main ----------
if (TEST_PIXABAY) {
  const query = process.argv.slice(3).join(" ").trim() || "garden hose";
  if (!PIXABAY) { console.error("PIXABAY_API_KEY is missing"); process.exit(1); }
  log(`pixabay dry run, query: ${query}`);
  const hit = await pixabayMidImage(query);
  if (!hit) { console.error("No Pixabay photo found"); process.exit(1); }
  const tmp = mkdtempSync(join(tmpdir(), "pixabay-test-"));
  const jpg = await jpegUnder(hit.buf);
  const dest = join(tmp, "sample.jpg");
  writeFileSync(dest, jpg);
  const meta = await sharp(jpg).metadata();
  console.log(JSON.stringify({
    query,
    pageURL: hit.pageURL,
    tags: hit.tags,
    sourceWidth: hit.w,
    sourceHeight: hit.h,
    output: dest,
    outputWidth: meta.width,
    outputHeight: meta.height,
    bytes: jpg.length,
  }, null, 2));
  process.exit(0);
}

loadHeroRegistry();
await fillHeroDhashes();
await indexPublishedImages();
writeHeroRegistry();
const queue = JSON.parse(readFileSync(QUEUE, "utf8"));
QUEUE_ITEMS = queue.items;
const results = [];
let made = 0;
let fatalStop = "";
log(`writers ready: gemini=${KEY ? "yes" : "no"} groq=${GROQ_KEY ? "yes" : "no"} force=${FORCE_PROVIDER || "off"} groqModels=${GROQ_MODELS.join(",")} groqTpm=${GROQ_TPM}`);
let itemsStarted = 0;
const maxStart = FORCE_PROVIDER === "groq" || !KEY ? COUNT : COUNT + 2;
for (const item of queue.items) {
  if (made >= COUNT) break;
  if (fatalStop) { log("stopping run: " + fatalStop); break; }
  if (GROQ_DEAD && (FORCE_PROVIDER === "groq" || !KEY || GEMINI_DEAD)) {
    log("stopping run: Groq rate-limited, " + GROQ_DEAD);
    break;
  }
  if (item.status !== "todo") continue;
  if ((process.env.SKIP_IDS || "").split(",").includes(item.id)) { log(`skip ${item.id}: already drafted in an open PR`); continue; }
  if (item.demand?.level === "none") { log(`skip ${item.id}: no search demand and no usable on-topic variant`); continue; }
  if (item.product && !PRODUCTS[item.product]) { log(`skip ${item.id}: product ${item.product} is not in products.js`); continue; }
  if (itemsStarted >= maxStart) {
    log(`stopping after ${itemsStarted} attempted topic(s); not walking the rest of the queue`);
    break;
  }
  const minToStart = made > 0 ? Math.min(ARTICLE_LIMIT_MS, 12 * 60_000) : 3 * 60_000;
  if (jobRemainingMs() < minToStart) {
    log(`stopping with ${Math.round(jobRemainingMs() / 1000)}s left in job; not enough time to start ${item.id}`);
    break;
  }
  itemsStarted++;
  ARTICLE_T0 = Date.now();
  log(`writing ${item.id}: ${item.topic}`);
  let ok = false;
  let attemptNote = null;
  for (let attempt = 0; attempt < 2 && !ok && !fatalStop; attempt++) {
    try {
      const existing = guides();
      const linkable = linkablePages();
      if (attemptNote) item._buildError = attemptNote;
      const r = await writeArticle(item, linkable);
      const backs = await addBacklinks(r.url, r.a, existing);
      try {
        const extra = ensureReverseLinks(r.file, { minimum: 2 });
        backs.push(...extra);
        if (extra.length) log("reverse links added: " + extra.map((x) => x.file).join(", "));
      } catch (e) {
        log("reverse links failed: " + e.message);
      }
      removeSoon(item.topic);
      const err = build();
      if (err) throw Object.assign(new Error("build failed"), { buildLog: err });
      item.status = "done"; item.slug = r.a.slug; item.url = r.url; item.date = TODAY; delete item._buildError;
      writeFileSync(QUEUE, `{\n  "_readme": ${JSON.stringify(queue._readme)},\n  "items": [\n${queue.items.map((x) => `    ${JSON.stringify(x)}`).join(",\n")}\n  ]\n}\n`);
      sh(`git add -A src scripts/autowriter/queue.json scripts/autowriter/hero-registry.json && git commit -q -m ${JSON.stringify(`Autowriter: ${r.a.title}`)}`);
      results.push({ ...r, backs, provider: r.a._provider, model: r.a._model, sources: r.a.sources.length, images: r.a._imageReport });
      made++; ok = true;
      log(`done ${r.url} via ${r.a._provider}/${r.a._model} (${r.wc} words, ${r.internal} internal links, ${backs.length} backlinks)`);
    } catch (e) {
      log(`attempt ${attempt + 1} failed for ${item.id}: ${e.message}${e.buildLog ? `\n${e.buildLog}` : ""}`);
      attemptNote = e.buildLog || e.message;
      if (e.fatal) fatalStop = e.message;
      if (e.budget && jobRemainingMs() < 90_000) fatalStop = fatalStop || e.message;
      sh("git checkout -q -- src scripts/autowriter/queue.json scripts/autowriter/hero-registry.json && git clean -fdq src");
      usedImages.clear();
      loadHeroRegistry();
      await fillHeroDhashes();
      await indexPublishedImages();
    }
  }
  if (!ok) results.push({ failed: item.id, topic: item.topic, reason: String(attemptNote).slice(0, 300) });
}

const lines = [`## Autowriter run ${TODAY}`, "", "Articles written with Gemini (primary) or Groq (fallback) and published to main. IndexNow runs on that push.", "",
  "| Article | Words | In-text internal links | Backlinks added | Verified sources | Provider | Model |", "|---|---|---|---|---|---|---|"];
for (const r of results.filter((x) => !x.failed)) {
  lines.push(`| [${r.a.title}](https://dispatchcove.com${r.url}) (\`${r.file.slice(ROOT.length + 1)}\`) | ${r.wc} | ${r.internal} | ${r.backs.length} | ${r.sources} | ${r.provider} | ${r.model} |`);
}
for (const r of results.filter((x) => x.failed)) lines.push("", `Skipped **${r.topic}** (${r.failed}): ${r.reason.replace(/\n/g, " ")}`);
const imgLines = results.filter((r) => r.images).map((r) => `- ${r.a.title}: ${r.images.join("; ")}`);
if (imgLines.length) lines.push("", "### Images", ...imgLines);
const backs = results.flatMap((r) => (r.backs || []).map((b) => `- ${b.file}: linked “${b.phrase}” → ${r.url}`));
if (backs.length) lines.push("", "### Backlinks inserted in older articles", ...backs);
const todoLeft = queue.items.filter((x) => x.status === "todo").length;
const minTodo = Number(STRATEGY.refill?.minTodo || 5);
if (todoLeft < minTodo) lines.push("", `**Queue low: ${todoLeft} todo item(s) left (minimum ${minTodo}).** Refill with evidence-backed, buyer-intent long-tail topics from scripts/autowriter/strategy.json before the next run.`);
lines.push("", "Checklist: confirm no invented specs, prices, or legal/tax-advice claims. The article is already committed for publish.");
writeFileSync(SUMMARY, lines.join("\n") + "\n");
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `made=${made}\n`);
log(`made ${made} article(s)`);
if (COUNT > 0 && made === 0) {
  log("ERROR: 0 articles published in this run; exiting with status 1 so the workflow is not marked successful.");
  process.exitCode = 1;
}
