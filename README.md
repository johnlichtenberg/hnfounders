# HN Founders

A mobile-first list of Hacker News posts and comments by a whitelist of founders, at [johnlichtenberg.github.io/hnfounders](https://johnlichtenberg.github.io/hnfounders).

The page loads data in the browser from the official [HN Firebase API](https://github.com/HackerNews/API) and the [HN Algolia Search API](https://hn.algolia.com/api). There is no server, schedule, or paid service.

The All view fetches the newest page of items across every founder (Algolia author tags OR'd together, split into chunks if the URL would get too long) and loads older pages when you tap Show more. Opening one founder loads that account's history the same way, a page at a time, so a busy account like `pg` does not download thousands of comments on first paint. Stats (karma, created date, story and comment totals) load in the background.

## Add a founder

Edit `founders.json` and add one object. `handle` must be the exact Hacker News username (case-sensitive in the API):

```json
{
  "handle": "pc",
  "name": "Patrick Collison",
  "company": "Stripe",
  "note": "Short note about who they are."
}
```

Then commit and push to `main`. GitHub Pages will serve the update.

## Develop

Open `index.html` over HTTP (GitHub Pages, or any static file server). Tests:

```bash
npm test
```
