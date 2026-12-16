# Social auto-posting

After a new guide is added on `main`, GitHub Actions runs `post-articles.mjs`. It posts to the article author's Facebook Page and Instagram, then to the site page when that is configured. A posted log at `posted-log.json` keeps the job idempotent.

## Author accounts

These GitHub Actions secrets are already set:

- `META_EMMA_PAGE_ID`, `META_EMMA_PAGE_TOKEN`, `META_EMMA_IG_ID`
- `META_NATE_PAGE_ID`, `META_NATE_PAGE_TOKEN`, `META_NATE_IG_ID`

They are Page tokens (they do not expire) for Emma Collins and Nate Brooks. Do not print them.

## Site Facebook Page and Instagram

These GitHub Actions secrets are already set for the Dispatch Cove Page and Instagram (`@dispatchcove`):

- `META_SITE_PAGE_ID`
- `META_SITE_PAGE_TOKEN`
- `META_SITE_IG_ID`

`social-post.yml` posts each new article to the author’s accounts, then to the site Page and Instagram. Already-logged author posts are not repeated.

## Manual run

In Actions, run **Post new articles to Facebook and Instagram** and pass one or more slugs, for example `how-to-get-garlic-smell-out-of-cutting-board`.

## Backfill of older guides

Existing guides that were published before auto-posting are queued in `backfill-plan.json`. The **Backfill older articles to Facebook and Instagram** workflow runs at four varied times per day in America/Fortaleza: 09:17, 12:41, 16:08, and 19:53. The dated plan ran 1–5 December 2026; after it ended, the script drains any remaining backlog oldest first, one article per slot, until none is left unposted. Already-logged posts are skipped.

## Pacing (anti-spam, since 2026-12-16)

Emma Collins and Nate Brooks are the same author accounts on this site and on dailyinsightdesk.com, and both repos share the same schedule, so `post-articles.mjs` spreads posts out with random waits: Dispatch waits 8–15 minutes before a backfill post (4–9 minutes on push runs) while Daily waits 1–6 minutes (0–3 on push), so the shared author accounts never get both sites in one burst. Destinations of one article are 30–90 seconds apart, articles in one run are 2–5 minutes apart, a push run posts at most 3 articles (at most one of them a retry of a recent unposted guide), and backlog is capped at 2 articles per author per day on this site, held entirely when the author already has 4 posts today here. Dispatch posts backlog in all four slots; Daily uses only slots 1 and 3. `SOCIAL_SPACING=off` disables the waits for a manual run.
