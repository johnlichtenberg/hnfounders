import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAlgoliaAuthorUrl,
  nextAlgoliaUntil,
  shouldContinueAlgolia,
  missingSubmittedIds,
  parseCache,
  serializeCache,
  cacheKey,
  describeGap,
  CACHE_TTL_MS,
  ALGOLIA_PAGE_SIZE,
} from "../lib.js";

test("buildAlgoliaAuthorUrl pages by created_at_i after the first 1000", () => {
  const first = buildAlgoliaAuthorUrl("pc");
  assert.ok(first.startsWith("https://hn.algolia.com/api/v1/search_by_date?"));
  assert.match(first, /tags=author_pc/);
  assert.match(first, /hitsPerPage=1000/);
  assert.doesNotMatch(first, /numericFilters/);

  const next = buildAlgoliaAuthorUrl("pc", { until: 1171868090 });
  assert.match(next, /numericFilters=created_at_i%3C1171868090/);
});

test("nextAlgoliaUntil is the oldest created_at_i on the page", () => {
  assert.equal(nextAlgoliaUntil([]), null);
  assert.equal(
    nextAlgoliaUntil([{ created_at_i: 300 }, { created_at_i: 100 }, { created_at_i: 200 }]),
    100
  );
});

test("shouldContinueAlgolia only when a full page was returned", () => {
  const full = Array.from({ length: ALGOLIA_PAGE_SIZE }, (_, i) => ({ created_at_i: 1000 - i }));
  assert.equal(shouldContinueAlgolia(full), true);
  assert.equal(shouldContinueAlgolia(full.slice(0, 10)), false);
  assert.equal(shouldContinueAlgolia(Array.from({ length: ALGOLIA_PAGE_SIZE }, () => ({}))), false);
});

test("pagination walks multiple windows until a short page", () => {
  const windows = [
    Array.from({ length: 1000 }, (_, i) => ({ objectID: String(2000 - i), created_at_i: 2000 - i })),
    Array.from({ length: 1000 }, (_, i) => ({ objectID: String(1000 - i), created_at_i: 1000 - i })),
    Array.from({ length: 12 }, (_, i) => ({ objectID: String(12 - i), created_at_i: 12 - i })),
  ];
  const collected = [];
  let until;
  let page = 0;
  for (;;) {
    const url = buildAlgoliaAuthorUrl("pg", until != null ? { until } : {});
    if (until == null) assert.doesNotMatch(url, /numericFilters/);
    else assert.match(url, new RegExp(`created_at_i%3C${until}`));
    const hits = windows[page++];
    collected.push(...hits);
    if (!shouldContinueAlgolia(hits)) break;
    until = nextAlgoliaUntil(hits);
  }
  assert.equal(page, 3);
  assert.equal(collected.length, 2012);
  assert.equal(until, 1);
});

test("missingSubmittedIds reports ids Algolia did not return", () => {
  assert.deepEqual(missingSubmittedIds([1, 2, 3, 4], ["1", "3"]), ["2", "4"]);
  assert.deepEqual(missingSubmittedIds(["10", "11"], [10, 11]), []);
  assert.deepEqual(missingSubmittedIds(null, ["1"]), []);
});

test("describeGap explains Algolia vs submitted counts", () => {
  const text = describeGap({ algoliaCount: 717, submittedCount: 775, recovered: 12, unavailable: 46 });
  assert.match(text, /Algolia returned 717 items/);
  assert.match(text, /submitted list has 775/);
  assert.match(text, /Recovered 12 more/);
  assert.match(text, /46 submitted items were deleted or unavailable/);
});

test("cache serializes and expires after the TTL", () => {
  const now = 1_700_000_000_000;
  const raw = serializeCache({
    profile: { handle: "pc", karma: 1 },
    items: [{ id: "1" }],
    gap: { recovered: 0 },
  }, now);
  const fresh = parseCache(raw, now + 60_000);
  assert.equal(fresh.profile.handle, "pc");
  assert.equal(fresh.items.length, 1);
  assert.equal(parseCache(raw, now + CACHE_TTL_MS + 1), null);
  assert.equal(parseCache("not-json"), null);
  assert.equal(parseCache(null), null);
  assert.equal(cacheKey("pc"), "hnfounders.v1.pc");
});
