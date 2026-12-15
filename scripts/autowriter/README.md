# Autowriter

`scripts/autowriter/write.mjs` drafts the next `todo` items in `queue.json` with the free Gemini API first (secret `GEMINI_API_KEY`, defaulting to `gemini-3.5-flash-lite`) and Groq as the fallback (secret `GROQ_API_KEY`). It uses the same quality checks as Daily Insight Desk: word count (body must be 1,750-2,510 words, prompt aims for 1,900-2,300 with a short-answer opening plus 6-8 H2 sections; drafts outside the range are rejected and the repair/redraft feedback says how to expand or trim), the Web Story's own short title (`storyMetaTitle`, 12-48 chars, different from the article title, written to `story.metaTitle` in the front matter), heading structure, in-sentence internal links (including on-topic `/tools/` calculators), no invented tests or statistics, no “we have not tested” disclaimers, benefits-only product copy, no legal or tax advice claims, and unique heroes via `hero-registry.json`.

The GitHub Action `.github/workflows/daily-articles.yml` runs every day at 12:17 UTC (09:17 America/Fortaleza) and publishes two articles to `main`. You can also run it manually. Locally:

```bash
GEMINI_API_KEY=... GROQ_API_KEY=... PIXABAY_API_KEY=... node scripts/autowriter/write.mjs 1
```

Web Stories are enabled (`ENABLE_STORIES = true`). Each new guide gets a 7-card Web Story with a different photo on every slide (Pixabay first, then other free stock). Existing stories can be backfilled with `node scripts/autowriter/fill-story-images.mjs`. The Pixabay key is read from `PIXABAY_API_KEY` or `~/.secrets/pixabay_api_key`. Affiliate URLs in `src/_data/products.js` are marked TODO until the applications are approved; the writer must not invent offer links. The site inserts the affiliate disclosure before the first offer link. The insurance checklist topic is an explainer, not advice.

## SEO strategy and the queue (added 2026-11-28)

The queue is no longer a flat list. `strategy.json` defines seven topic clusters (a pillar plus supporting guides each), and `queue.json` holds 43 `pinned` items in publish order: the six main pillars first, then the supporting guides cluster by cluster. Each item has `cluster`, `role` (`pillar` or `spoke`), `intent`, `order`, and `demand.evidence` (the autocomplete or Reddit evidence behind it).

- `keyword-check.mjs` leaves pinned items alone: it does not rewrite their keyword and does not reorder them. Items without `pinned` are still checked and ordered by demand.
- The writer adds a cluster block to the prompt: it must link the cluster pillar once the pillar is published, and commercial guides get a "How to choose" section plus a checklist. Every article gets a "Who this is for" line and one table that contains only facts it can verify.
- Optional `facts` on an item are verified statements (with source URLs) the writer is allowed to use. Use them for fees or timelines that came from an official page.
- A product with no live affiliate URL is described without any link, and the site renders no offer box until `products.js` has a real `href`.
- Refill: when fewer than `refill.minTodo` (5) items are `todo`, the run summary says so. New items must follow `strategy.json` `refill`: buyer-intent long-tail topics tied to a planned affiliate category or a calculator, an equipment angle, and one line of evidence per item (autocomplete, People Also Ask, or a Reddit/TruckersReport thread). No evidence means `demand.level` is `weak` and the item goes after the evidence-backed ones.
- Internal links to other pages are written without `#fragments`, because a missing anchor fails the site check.
