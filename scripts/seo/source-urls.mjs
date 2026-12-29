// Map Eleventy source files to the public URLs they produce, without running
// Eleventy. Shared by scripts/seo/redirects.mjs and scripts/indexnow.mjs.
// Pure functions + git helpers, Node built-ins only.
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..", "..");

function frontMatter(text) {
  const match = String(text || "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return match ? match[1] : "";
}

/** URL of a page source file ("src/x/y.md" -> "/x/y/"), or null if it is not a plain HTML page. */
export function fileToUrlPath(file, text = "") {
  if (!file.startsWith("src/") || file.includes("/_") || !/\.(md|njk)$/.test(file)) return null;
  const permalink = frontMatter(text).match(/^permalink:\s*["']?([^\n\r"']+)/m);
  if (permalink) {
    const value = permalink[1].trim();
    if (value.includes("{")) return null; // computed/paginated permalink
    if (/\.(xml|txt|html)$/i.test(value)) return null; // feeds, 404.html, ...
    if (value.startsWith("/")) return value.endsWith("/") ? value : `${value}/`;
  }
  const rel = file.replace(/^src\//, "").replace(/\.(md|njk)$/, "");
  if (rel === "index") return "/";
  if (rel.endsWith("/index")) return `/${rel.slice(0, -"index".length)}`;
  return `/${rel}/`;
}

/** Web Story URL declared in a guide's front matter, if any. */
export function storyUrlPath(text = "") {
  const fm = frontMatter(text);
  if (!/^tags:.*\bguide\b/m.test(fm) && !/^\s*-\s*guide\s*$/m.test(fm)) return null;
  const match = fm.match(/^story:[ \t]*\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+slug:[ \t]*["']?([^\s"'\r\n]+)/m);
  return match ? `/stories/${match[1]}/` : null;
}

/** All URLs (page + story) one source file produces. */
export function urlsFromSource(file, text = "") {
  const urls = [];
  const page = fileToUrlPath(file, text);
  if (page) urls.push(page);
  const story = page ? storyUrlPath(text) : null;
  if (story) urls.push(story);
  return urls;
}

export function git(args, { cwd = ROOT } = {}) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
}

export function gitShow(rev, file) {
  try {
    return git(["show", `${rev}:${file}`]);
  } catch {
    return null;
  }
}

/**
 * URLs that existed at `base` but are no longer produced at `head` (git revisions),
 * judged from the page source files that changed between them:
 *   - deleted or renamed source files (old URL),
 *   - files whose permalink/story slug changed (old URL).
 * A URL that another changed file now produces is not "removed".
 * Returns [] when `base` does not exist (shallow clone, first commit).
 */
export function removedUrlsBetween(base = "HEAD~1", head = "HEAD") {
  try {
    git(["rev-parse", "--verify", base]);
  } catch {
    return [];
  }
  const out = git(["diff", "--name-status", "-M", "--diff-filter=ADRM", base, head, "--", "src"]);
  const before = new Set();
  const after = new Set();
  for (const line of out.split("\n").filter(Boolean)) {
    const [status, oldFile, newFile] = line.split("\t");
    if (status === "A") {
      const addedText = gitShow(head, oldFile);
      if (addedText !== null) for (const url of urlsFromSource(oldFile, addedText)) after.add(url);
      continue;
    }
    const oldText = gitShow(base, oldFile);
    if (oldText !== null) for (const url of urlsFromSource(oldFile, oldText)) before.add(url);
    const target = status.startsWith("R") ? newFile : status === "M" ? oldFile : null;
    if (target) {
      const newText = gitShow(head, target);
      if (newText !== null) for (const url of urlsFromSource(target, newText)) after.add(url);
    }
  }
  return [...before].filter((url) => !after.has(url)).sort();
}

/** Plain-path redirect sources newly added to vercel.json between two revisions. */
export function newRedirectSourcesBetween(base = "HEAD~1", head = "HEAD") {
  const read = (rev) => {
    const text = gitShow(rev, "vercel.json");
    try {
      return text ? JSON.parse(text).redirects || [] : [];
    } catch {
      return [];
    }
  };
  const oldSources = new Set(read(base).map((rule) => rule.source));
  return read(head)
    .map((rule) => rule.source)
    .filter((source) => typeof source === "string" && !oldSources.has(source))
    .filter((source) => /^\/[A-Za-z0-9._~\/-]*$/.test(source)); // skip patterns like "/(.*)"
}
