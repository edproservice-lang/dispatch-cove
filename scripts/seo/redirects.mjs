// Redirect safety net for article URLs.
//
//   node scripts/seo/redirects.mjs            (= --check, runs in `npm run build`)
//     Warns (never fails) about every previously known URL that no longer
//     exists in the build and has no redirect in vercel.json, about redirects
//     that point at pages that do not exist, and about redirects whose source
//     is a live page.
//
//   node scripts/seo/redirects.mjs --update   (run `npx eleventy` first; add --dry-run to preview)
//     Adds 301 redirects to vercel.json for known URLs that disappeared, but
//     only when the new location is unambiguous:
//       - git detected a rename of the source file,
//       - the permalink / story slug of the same file changed (found via git history),
//       - or exactly one live page has the same slug under another path.
//     Anything else is flagged and left alone. Existing redirects are never
//     modified or reordered; new ones are appended. The manifest
//     (scripts/seo/known-urls.json) is refreshed with every current URL.
//     URLs that were removed on purpose and need no redirect can be listed in
//     the manifest's "gone" array to silence the check.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, gitShow, ROOT, urlsFromSource } from "./source-urls.mjs";
import { indexablePages, loadPages, printWarning, siteBuilt } from "./lib.mjs";

const MANIFEST = join(ROOT, "scripts", "seo", "known-urls.json");
const VERCEL = join(ROOT, "vercel.json");
const MANIFEST_NOTE =
  "URLs that existed on dispatchcove.com. scripts/seo/redirects.mjs warns if one disappears without a redirect in vercel.json. Refresh with `node scripts/seo/redirects.mjs --update`. Add URLs removed on purpose (no redirect wanted) to \"gone\".";

const args = new Set(process.argv.slice(2));
const mode = args.has("--update") ? "update" : "check";
const dryRun = args.has("--dry-run");

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

const sortUrls = (urls) => [...new Set(urls)].sort();

/** Convert a Vercel redirect `source` to a RegExp (supports :name, :name*, :name+ and raw (groups)). */
function sourceToRegExp(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "(") {
      let depth = 0;
      let j = i;
      for (; j < source.length; j += 1) {
        if (source[j] === "(") depth += 1;
        else if (source[j] === ")" && (depth -= 1) === 0) break;
      }
      out += source.slice(i, j + 1);
      i = j + 1;
    } else if (ch === ":") {
      const name = source.slice(i + 1).match(/^[A-Za-z_]\w*/);
      if (!name) {
        out += ":";
        i += 1;
        continue;
      }
      i += 1 + name[0].length;
      const mod = source[i];
      if (mod === "*") (out += ".*"), (i += 1);
      else if (mod === "+") (out += ".+"), (i += 1);
      else if (mod === "?") (out += "[^/]*"), (i += 1);
      else out += "[^/]+";
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
    }
  }
  return new RegExp(`^${out}$`);
}

/** The first redirect that applies to `urlPath` regardless of host/header conditions, or undefined. */
function redirectFor(urlPath, redirects) {
  const bare = urlPath.replace(/\/$/, "") || "/";
  for (const rule of redirects) {
    if (typeof rule.source !== "string" || rule.has || rule.missing) continue;
    const sourceBare = rule.source.replace(/\/$/, "") || "/";
    if (sourceBare === bare) return rule;
    if (/[:(*]/.test(rule.source)) {
      try {
        const re = sourceToRegExp(rule.source);
        if (re.test(urlPath) || re.test(bare)) return rule;
      } catch {
        /* ignore unparsable patterns */
      }
    }
  }
  return undefined;
}

function currentUrls() {
  return sortUrls(indexablePages(loadPages()).map((page) => page.urlPath));
}

// ---------------------------------------------------------------- check mode
function check() {
  if (!siteBuilt()) {
    console.log("SEO redirect check skipped: _site/ has not been built.");
    return;
  }
  const manifest = readJson(MANIFEST, null);
  if (!manifest) {
    printWarning(`Redirect manifest ${MANIFEST} is missing or invalid; run node scripts/seo/redirects.mjs --update`);
    return;
  }
  const vercel = readJson(VERCEL, {});
  const redirects = Array.isArray(vercel.redirects) ? vercel.redirects : [];
  const current = new Set(currentUrls());
  const gone = new Set(manifest.gone || []);
  let warnings = 0;

  for (const url of manifest.urls || []) {
    if (current.has(url) || gone.has(url)) continue;
    if (redirectFor(url, redirects)) continue;
    warnings += 1;
    printWarning(`Known URL ${url} no longer exists and has no redirect in vercel.json (run node scripts/seo/redirects.mjs --update, or add it to "gone" in scripts/seo/known-urls.json if removal is intended)`);
  }
  for (const rule of redirects) {
    if (typeof rule.source !== "string" || rule.has || rule.missing) continue;
    if (current.has(rule.source.endsWith("/") ? rule.source : `${rule.source}/`) && !/[:(*]/.test(rule.source)) {
      warnings += 1;
      printWarning(`Redirect ${rule.source} -> ${rule.destination} shadows a page that still exists`);
    }
    if (typeof rule.destination === "string" && rule.destination.startsWith("/")) {
      const dest = rule.destination.split(/[?#]/)[0];
      const destSlash = dest.endsWith("/") ? dest : `${dest}/`;
      if (!/[:(*$]/.test(dest) && !current.has(destSlash) && !current.has(dest) && !redirectFor(destSlash, redirects)) {
        warnings += 1;
        printWarning(`Redirect ${rule.source} points at ${rule.destination}, which is not a live page`);
      }
    }
  }
  const known = new Set(manifest.urls || []);
  const fresh = [...current].filter((url) => !known.has(url));
  console.log(
    `SEO redirect check: ${known.size} known URLs, ${current.size} live URLs, ${redirects.length} redirects, ${warnings} warning(s).` +
      (fresh.length ? ` ${fresh.length} live URL(s) are not in the manifest yet (node scripts/seo/redirects.mjs --update records them).` : "")
  );
}

// --------------------------------------------------------------- update mode
let renameMap; // old URL -> new URL, from git rename detection over the whole history
function loadRenames() {
  if (renameMap) return renameMap;
  renameMap = new Map();
  let log = "";
  try {
    log = git(["log", "-M", "--diff-filter=R", "--name-status", "--format=@@%H", "--", "src"]);
  } catch {
    return renameMap;
  }
  let commit = "";
  // git log is newest first; walk oldest first so later renames overwrite earlier ones in chains.
  const entries = [];
  for (const line of log.split("\n")) {
    if (line.startsWith("@@")) commit = line.slice(2);
    else if (line.startsWith("R")) {
      const [, oldFile, newFile] = line.split("\t");
      entries.push({ commit, oldFile, newFile });
    }
  }
  for (const { commit: sha, oldFile, newFile } of entries.reverse()) {
    const oldText = gitShow(`${sha}^`, oldFile);
    const newText = gitShow(sha, newFile);
    if (oldText === null || newText === null) continue;
    const before = urlsFromSource(oldFile, oldText);
    const after = urlsFromSource(newFile, newText);
    before.forEach((url, index) => {
      if (after[index] && after[index] !== url) renameMap.set(url, after[index]);
    });
  }
  // Also inspect staged/working-tree renames against HEAD so `--update` works before committing a `git mv`.
  try {
    const wt = git(["diff", "-M", "--diff-filter=R", "--name-status", "HEAD", "--", "src"]);
    for (const line of wt.split("\n").filter(Boolean)) {
      if (!line.startsWith("R")) continue;
      const [, oldFile, newFile] = line.split("\t");
      const oldText = gitShow("HEAD", oldFile);
      const newPath = join(ROOT, newFile);
      if (oldText === null || !existsSync(newPath)) continue;
      const newText = readFileSync(newPath, "utf8");
      const before = urlsFromSource(oldFile, oldText);
      const after = urlsFromSource(newFile, newText);
      before.forEach((url, index) => {
        if (after[index] && after[index] !== url) renameMap.set(url, after[index]);
      });
    }
  } catch {
    /* ignore if HEAD does not exist */
  }
  return renameMap;
}

function followRenames(url, current) {
  const map = loadRenames();
  let target = map.get(url);
  for (let hops = 0; target && !current.has(target) && map.has(target) && hops < 10; hops += 1) target = map.get(target);
  return target && current.has(target) ? target : null;
}

/** Files (still existing) whose front matter mentioned `key: value` in some commit. */
function filesThatMentioned(key, value) {
  const escaped = value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  try {
    const out = git(["log", "-G", `^[ \\t]*${key}:[ \\t]*[\"']?${escaped}[\"']?[ \\t]*$`, "--name-only", "--format=", "--", "src"]);
    return sortUrls(out.split("\n").filter(Boolean)).filter((file) => existsSync(join(ROOT, file)));
  } catch {
    return [];
  }
}

function resolveTarget(oldUrl, current) {
  const isStoryUrl = oldUrl.startsWith("/stories/");
  const candidates = new Map(); // target -> reasons
  const add = (target, reason) => {
    if (!target || target === oldUrl || !current.has(target)) return;
    if (!candidates.has(target)) candidates.set(target, []);
    candidates.get(target).push(reason);
  };

  // 1. git detected a rename of the source file.
  add(followRenames(oldUrl, current), "git rename");

  // 2. The same source file now declares a different permalink / story slug.
  const segments = oldUrl.split("/").filter(Boolean);
  const key = isStoryUrl ? "slug" : "permalink";
  const value = isStoryUrl ? segments[1] : oldUrl;
  for (const file of filesThatMentioned(key, value)) {
    const urls = urlsFromSource(file, readFileSync(join(ROOT, file), "utf8"));
    add(isStoryUrl ? urls.find((url) => url.startsWith("/stories/")) : urls[0], `permalink changed in ${file}`);
  }

  // 3. Exactly one live page has the same slug under another path.
  const slug = segments[segments.length - 1];
  const sameSlug = [...current].filter(
    (url) => url !== oldUrl && url.split("/").filter(Boolean).pop() === slug && url.startsWith("/stories/") === isStoryUrl
  );
  if (sameSlug.length === 1) add(sameSlug[0], "same slug");
  else if (sameSlug.length > 1) return { ambiguous: sameSlug };

  if (candidates.size === 1) return { target: [...candidates.keys()][0], reason: [...candidates.values()][0][0] };
  if (candidates.size > 1) return { ambiguous: [...candidates.keys()] };
  return { ambiguous: [] };
}

function update() {
  if (!siteBuilt()) {
    console.error("Build the site first (npx eleventy): _site/ is missing.");
    process.exit(1);
  }
  const vercelText = readFileSync(VERCEL, "utf8");
  const vercel = JSON.parse(vercelText);
  const redirects = Array.isArray(vercel.redirects) ? vercel.redirects : [];
  const manifest = readJson(MANIFEST, { urls: [], gone: [] });
  const currentList = currentUrls();
  const current = new Set(currentList);
  const gone = new Set(manifest.gone || []);
  const added = [];
  const flagged = [];

  for (const url of manifest.urls || []) {
    if (current.has(url) || gone.has(url) || redirectFor(url, redirects)) continue;
    if (!/^\/[A-Za-z0-9._~\/-]*$/.test(url)) {
      flagged.push({ url, why: "URL has characters that need a hand-written redirect pattern" });
      continue;
    }
    const result = resolveTarget(url, current);
    if (result.target) added.push({ url, target: result.target, reason: result.reason });
    else
      flagged.push({
        url,
        why: result.ambiguous.length ? `ambiguous, candidates: ${result.ambiguous.join(", ")}` : "no unambiguous replacement found",
      });
  }

  for (const { url, target, reason } of added) {
    redirects.push({ source: url, destination: target, statusCode: 301 });
    console.log(`+ 301 ${url} -> ${target} (${reason})`);
    const chain = redirects.find((rule) => rule.destination === url);
    if (chain) console.log(`  note: existing redirect ${chain.source} -> ${url} now chains; update it by hand if you want a single hop`);
  }
  for (const { url, why } of flagged) console.log(`! flagged ${url}: ${why}`);

  if (added.length && !dryRun) {
    vercel.redirects = redirects;
    const eol = vercelText.includes("\r\n") ? "\r\n" : "\n";
    const trailing = /\r?\n$/.test(vercelText) ? eol : "";
    writeFileSync(VERCEL, JSON.stringify(vercel, null, 2).replace(/\n/g, eol) + trailing);
  }
  const nextManifest = {
    description: MANIFEST_NOTE,
    urls: sortUrls([...(manifest.urls || []), ...currentList]),
    gone: sortUrls(manifest.gone || []),
  };
  const nextText = `${JSON.stringify(nextManifest, null, 2)}\n`;
  const manifestChanged = !existsSync(MANIFEST) || readFileSync(MANIFEST, "utf8") !== nextText;
  if (manifestChanged && !dryRun) writeFileSync(MANIFEST, nextText);
  console.log(
    `${dryRun ? "[dry run] " : ""}Redirects added: ${added.length}, flagged: ${flagged.length}, manifest ${manifestChanged ? "updated" : "unchanged"} (${nextManifest.urls.length} URLs).`
  );
}

try {
  if (mode === "update") update();
  else check();
} catch (error) {
  console.log(`SEO redirect ${mode} crashed: ${error?.stack || error}`);
  // check mode must never fail the build; update mode is a manual tool and may.
  if (mode === "update") process.exit(1);
}
