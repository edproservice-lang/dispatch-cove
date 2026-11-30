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

Existing guides that were published before auto-posting are queued in `backfill-plan.json`. The **Backfill older articles to Facebook and Instagram** workflow posts each queued Dispatch article to the author’s Facebook Page and Instagram, and to the Dispatch Cove Page and Instagram, at four varied times per day in America/Fortaleza: 09:17, 12:41, 16:08, and 19:53. Author posts are capped at four per author per day across dailyinsightdesk.com and dispatchcove.com combined. Site Page and Instagram posts are capped at about four per day. The plan starts on 1 December 2026 and the Dispatch backlog finishes on 5 December 2026. Already-logged test posts are skipped.
