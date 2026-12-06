import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAlgoliaAuthorUrl,
  buildAlgoliaAuthorsUrl,
  authorTagsExpr,
  chunkHandlesForAlgolia,
  mergeAuthorChunkPages,
  nextAlgoliaUntil,
  shouldContinueAlgolia,
  missingSubmittedIds,
  parseCache,
  serializeCache,
  cacheKey,
  describeGap,
  CACHE_TTL_MS,
  ALGOLIA_PAGE_SIZE,
  ALGOLIA_FEED_PAGE_SIZE,
  ALGOLIA_URL_BUDGET,
  ALGOLIA_AUTHOR_CHUNK,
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
  assert.equal(cacheKey("pc"), "hnfounders.v5.pc");
});

test("authorTagsExpr ORs multiple authors and keeps exact case", () => {
  assert.equal(authorTagsExpr(["pc"]), "author_pc");
  assert.equal(authorTagsExpr(["pg", "sama"]), "(author_pg,author_sama)");
  assert.equal(authorTagsExpr(["Rauchg", "DarioAmodei"]), "(author_Rauchg,author_DarioAmodei)");
  assert.equal(authorTagsExpr([]), "");
});

test("buildAlgoliaAuthorsUrl encodes an OR tag list and until filter", () => {
  const url = buildAlgoliaAuthorsUrl(["pc", "Rauchg"], { hitsPerPage: 100, until: 1700000000 });
  assert.ok(url.startsWith("https://hn.algolia.com/api/v1/search_by_date?"));
  assert.match(url, /tags=%28author_pc%2Cauthor_Rauchg%29/);
  assert.match(url, /hitsPerPage=100/);
  assert.match(url, /numericFilters=created_at_i%3C1700000000/);
});

test("chunkHandlesForAlgolia keeps a short list in one chunk", () => {
  const handles = ["pc", "pg", "sama", "collision"];
  const chunks = chunkHandlesForAlgolia(handles);
  assert.deepEqual(chunks, [handles]);
  assert.ok(buildAlgoliaAuthorsUrl(handles).length < ALGOLIA_URL_BUDGET);
});

test("chunkHandlesForAlgolia splits when the URL would exceed the budget", () => {
  const handles = ["Rauchg", "DarioAmodei", "lukaspetersson", "natfriedman", "codinghorror"];
  const chunks = chunkHandlesForAlgolia(handles, { budget: 140, hitsPerPage: 100 });
  assert.ok(chunks.length >= 2);
  assert.deepEqual(chunks.flat(), handles);
  for (const chunk of chunks) {
    assert.ok(chunk.length >= 1);
    assert.ok(buildAlgoliaAuthorsUrl(chunk, { hitsPerPage: 100 }).length <= 140 || chunk.length === 1);
  }
  // Exact case survives chunking
  assert.ok(chunks.flat().includes("Rauchg"));
  assert.ok(chunks.flat().includes("DarioAmodei"));
});

test("chunkHandlesForAlgolia never drops or remaps a handle", () => {
  const handles = ["pg", "xal", "levie", "kn0thing"];
  const chunks = chunkHandlesForAlgolia(handles, { budget: 0, hitsPerPage: ALGOLIA_FEED_PAGE_SIZE });
  // budget 0 forces one handle per chunk after the first trial may still overflow
  assert.equal(chunks.flat().length, handles.length);
  assert.deepEqual(chunks.flat(), handles);
});

test("a 66-handle author list is split so each Algolia request stays exhaustive", async () => {
  const { readFile } = await import("node:fs/promises");
  const data = JSON.parse(await readFile(new URL("../founders.json", import.meta.url), "utf8"));
  const handles = data.founders.map((f) => f.handle);
  assert.equal(handles.length, 66);
  assert.ok(!handles.includes("patio11"));
  assert.ok(handles.includes("Rauchg"));
  assert.ok(handles.includes("DarioAmodei"));
  assert.ok(handles.includes("KentBeck"));
  assert.ok(handles.includes("BrendanEich"));
  assert.ok(handles.includes("Jarred"));
  const urlLen = buildAlgoliaAuthorsUrl(handles, { hitsPerPage: 100, until: 1700000000 }).length;
  assert.ok(urlLen < ALGOLIA_URL_BUDGET, `66-author URL length ${urlLen}`);
  const chunks = chunkHandlesForAlgolia(handles, { hitsPerPage: 100, until: 1700000000 });
  assert.ok(chunks.length >= 2);
  assert.deepEqual(chunks.flat(), handles);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= ALGOLIA_AUTHOR_CHUNK);
    assert.ok(buildAlgoliaAuthorsUrl(chunk, { hitsPerPage: 100, until: 1700000000 }).length <= ALGOLIA_URL_BUDGET);
  }
});

test("chunkHandlesForAlgolia caps authors per request even when the URL is short", () => {
  const handles = Array.from({ length: 66 }, (_, i) => `u${i}`);
  const chunks = chunkHandlesForAlgolia(handles, { maxAuthors: 30, budget: 10000 });
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks.map((c) => c.length), [30, 30, 6]);
  assert.deepEqual(chunks.flat(), handles);
});

test("serializeCache stores progressive-load fields and parseCache honors v3", () => {
  const now = 1_700_000_000_000;
  const raw = serializeCache({
    profile: { handle: "pg" },
    items: [{ id: "1" }],
    until: 100,
    complete: false,
    nbHits: 10684,
  }, now);
  const data = JSON.parse(raw);
  assert.equal(data.v, 3);
  const parsed = parseCache(raw, now);
  assert.equal(parsed.until, 100);
  assert.equal(parsed.complete, false);
  assert.equal(parsed.nbHits, 10684);
  assert.equal(parseCache(JSON.stringify({ v: 1, fetchedAt: now, items: [] }), now), null);
});

test("mergeAuthorChunkPages keeps only the complete newest window", () => {
  const busy = [
    { id: "a1", createdAt: 300, kind: "comment", source: "algolia" },
    { id: "a2", createdAt: 250, kind: "comment", source: "algolia" },
    { id: "a3", createdAt: 200, kind: "comment", source: "algolia" },
  ];
  const quiet = [
    { id: "b1", createdAt: 280, kind: "comment", source: "algolia" },
    { id: "b2", createdAt: 50, kind: "comment", source: "algolia" },
  ];
  // hitsPerPage 2 means quiet is a full page ending at 50, busy full page ending at 200
  const { items, until, complete } = mergeAuthorChunkPages([busy.slice(0, 2), quiet], 2);
  assert.equal(complete, false);
  assert.equal(until, 250); // max of chunk horizons (250 from busy's oldest, 50 from quiet)
  assert.deepEqual(items.map((i) => i.id), ["a1", "b1", "a2"]);
  assert.ok(!items.some((i) => i.id === "b2")); // older than the complete window
});

test("mergeAuthorChunkPages keeps everything when every chunk is short", () => {
  const a = [{ id: "1", createdAt: 10, kind: "story", source: "algolia" }];
  const b = [{ id: "2", createdAt: 20, kind: "story", source: "algolia" }];
  const { items, until, complete } = mergeAuthorChunkPages([a, b], 100);
  assert.equal(complete, true);
  assert.deepEqual(items.map((i) => i.id), ["2", "1"]);
  assert.equal(until, 10);
});
