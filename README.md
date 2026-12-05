# HN Founders

A mobile-first list of Hacker News posts and comments by a small whitelist of founders, at [johnlichtenberg.github.io/hnfounders](https://johnlichtenberg.github.io/hnfounders).

The page loads data in the browser from the official [HN Firebase API](https://github.com/HackerNews/API) and the [HN Algolia Search API](https://hn.algolia.com/api). There is no server, schedule, or paid service.

## Add a founder

Edit `founders.json` and add one object:

```json
{
  "handle": "pc",
  "name": "Patrick Collison",
  "company": "Stripe",
  "note": "Short note about who they are."
}
```

`handle` is the Hacker News username. Then commit and push to `main`. GitHub Pages will serve the update.

## Develop

Open `index.html` over HTTP (GitHub Pages, or any static file server). Tests:

```bash
npm test
```

## Data

For each founder the page:

1. Loads the HN user profile (karma, created date, submitted ids) from Firebase.
2. Pages through Algolia `search_by_date?tags=author_<handle>`, using `created_at_i` when there are more than 1,000 hits.
3. Fetches any submitted ids missing from Algolia via the Firebase item API, and notes deleted or unavailable items.

Results are cached in `localStorage` so repeat visits are faster. Tap Refresh to fetch again.
