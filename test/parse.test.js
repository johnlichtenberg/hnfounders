import test from "node:test";
import assert from "node:assert/strict";
import {
  parseAlgoliaHit,
  parseFirebaseItem,
  parseFirebaseUser,
  classifyItem,
  filterItems,
  mergeItems,
  countKinds,
  activityRange,
  formatDate,
  parseHash,
  buildHash,
  typeLabel,
  parentIsStory,
  itemMatchesQuery,
} from "../lib.js";

test("classifies Algolia comments, stories, Ask, and Show", () => {
  assert.equal(classifyItem({ _tags: ["comment"] }), "comment");
  assert.equal(classifyItem({ _tags: ["story"], title: "Hello" }), "story");
  assert.equal(classifyItem({ _tags: ["story", "ask_hn"], title: "Ask HN: x" }), "ask");
  assert.equal(classifyItem({ _tags: ["story", "show_hn"], title: "Show HN: y" }), "show");
  assert.equal(classifyItem({ title: "Ask HN: no tags" }), "ask");
  assert.equal(classifyItem({ type: "poll" }), "poll");
});

test("parseAlgoliaHit maps a comment", () => {
  const item = parseAlgoliaHit({
    objectID: "50774770",
    author: "lukaspetersson",
    comment_text: "We keep an eye on them.",
    created_at_i: 1796486197,
    parent_id: 50771515,
    story_id: 50769052,
    story_title: "Make Me a Million-Bench",
    story_url: "https://andonlabs.com/evals/mmm-bench",
    _tags: ["comment", "author_lukaspetersson", "story_50769052"],
  });
  assert.equal(item.id, "50774770");
  assert.equal(item.author, "lukaspetersson");
  assert.equal(item.kind, "comment");
  assert.equal(item.text, "We keep an eye on them.");
  assert.equal(item.storyId, "50769052");
  assert.equal(item.storyTitle, "Make Me a Million-Bench");
  assert.equal(item.parentId, "50771515");
  assert.equal(item.createdAt, 1796486197);
  assert.equal(item.source, "algolia");
});

test("parseAlgoliaHit maps a story with points and comment count", () => {
  const item = parseAlgoliaHit({
    objectID: 50769052,
    author: "lukaspetersson",
    title: "Show HN: Make Me a Million-Bench",
    url: "https://andonlabs.com/evals/mmm-bench",
    points: 226,
    num_comments: 157,
    created_at_i: 1796432570,
    _tags: ["story", "show_hn", "author_lukaspetersson"],
  });
  assert.equal(item.kind, "show");
  assert.equal(item.title, "Show HN: Make Me a Million-Bench");
  assert.equal(item.points, 226);
  assert.equal(item.numComments, 157);
  assert.equal(item.storyId, "50769052");
  assert.equal(item.url, "https://andonlabs.com/evals/mmm-bench");
});

test("parseAlgoliaHit returns null without an id", () => {
  assert.equal(parseAlgoliaHit({ title: "none" }), null);
  assert.equal(parseAlgoliaHit(null), null);
});

test("parseFirebaseItem skips deleted and dead items", () => {
  assert.equal(parseFirebaseItem({ id: 1, deleted: true }), null);
  assert.equal(parseFirebaseItem({ id: 2, dead: true, by: "pc" }), null);
  assert.equal(parseFirebaseItem(null), null);
});

test("parseFirebaseItem skips purged stub items with no author or content", () => {
  assert.equal(parseFirebaseItem({ id: 8949201, type: "story" }), null);
});

test("parseFirebaseItem maps a comment and a story", () => {
  const comment = parseFirebaseItem({
    id: 22371977,
    type: "comment",
    by: "pc",
    time: 1582210000,
    text: "(I'm one of Stripe's cofounders.)",
    parent: 22371800,
  });
  assert.equal(comment.kind, "comment");
  assert.equal(comment.author, "pc");
  assert.equal(comment.parentId, "22371800");
  assert.equal(comment.source, "firebase");

  const story = parseFirebaseItem({
    id: 100,
    type: "story",
    by: "pc",
    time: 1171868090,
    title: "Ask HN: Hello",
    score: 10,
    descendants: 3,
  });
  assert.equal(story.kind, "ask");
  assert.equal(story.points, 10);
  assert.equal(story.numComments, 3);
});

test("parseFirebaseUser collects profile fields", () => {
  const u = parseFirebaseUser({
    id: "pc",
    karma: 17202,
    created: 1171868090,
    about: "http://patrickcollison.com",
    submitted: [1, 2, 3],
  });
  assert.equal(u.handle, "pc");
  assert.equal(u.karma, 17202);
  assert.deepEqual(u.submitted, ["1", "2", "3"]);
});

test("filterItems filters by founder, type, and query", () => {
  const items = [
    { id: "1", author: "pc", kind: "story", title: "Stripe Atlas", text: "", createdAt: 3 },
    { id: "2", author: "pc", kind: "comment", text: "Refunds policy", storyTitle: "Fees", createdAt: 2 },
    { id: "3", author: "lukaspetersson", kind: "show", title: "Show HN: bench", text: "Andon", createdAt: 1 },
  ];
  assert.equal(filterItems(items, { handle: "pc" }).length, 2);
  assert.equal(filterItems(items, { type: "posts" }).map((i) => i.id).join(), "1,3");
  assert.equal(filterItems(items, { type: "comments" }).map((i) => i.id).join(), "2");
  assert.equal(filterItems(items, { query: "andon" }).map((i) => i.id).join(), "3");
  assert.equal(filterItems(items, { handle: "PC", query: "stripe" }).map((i) => i.id).join(), "1");
});

test("itemMatchesQuery looks in title, story title, and text", () => {
  const comment = { author: "pc", kind: "comment", text: "patrick@stripe.com", storyTitle: "Refunds" };
  assert.equal(itemMatchesQuery(comment, "STRIPE"), true);
  assert.equal(itemMatchesQuery(comment, "refunds"), true);
  assert.equal(itemMatchesQuery(comment, "shopify"), false);
  assert.equal(itemMatchesQuery(comment, "  "), true);
});

test("mergeItems dedupes and prefers richer Algolia copies", () => {
  const merged = mergeItems([
    [{ id: "1", author: "pc", kind: "comment", text: "x", createdAt: 10, source: "firebase" }],
    [{ id: "1", author: "pc", kind: "comment", text: "x", storyTitle: "Hello", createdAt: 10, source: "algolia" },
     { id: "2", author: "pc", kind: "story", title: "Two", createdAt: 20, source: "algolia" }],
  ]);
  assert.equal(merged.map((i) => i.id).join(), "2,1");
  assert.equal(merged[1].source, "algolia");
  assert.equal(merged[1].storyTitle, "Hello");
});

test("countKinds and activityRange summarize a feed", () => {
  const items = [
    { kind: "story", createdAt: 100 },
    { kind: "ask", createdAt: 50 },
    { kind: "comment", createdAt: 300 },
    { kind: "comment", createdAt: 200 },
  ];
  assert.deepEqual(countKinds(items), { stories: 2, comments: 2, total: 4 });
  assert.deepEqual(activityRange(items), { first: 50, last: 300 });
});

test("formatDate prints a date without a time", () => {
  // 1171868090 = 2007-02-19T06:54:50Z
  const s = formatDate(1171868090, "UTC");
  assert.equal(s, "Feb 19, 2007");
  assert.doesNotMatch(s, /\d{1,2}:\d{2}/);
  assert.equal(formatDate(null), "");
});

test("parseHash and buildHash round-trip founder, type, and query", () => {
  assert.deepEqual(parseHash("#founder=pc&type=comments&q=stripe"), {
    founder: "pc",
    type: "comments",
    q: "stripe",
  });
  assert.deepEqual(parseHash("#"), { founder: "", type: "all", q: "" });
  assert.deepEqual(parseHash("#/lukaspetersson"), {
    founder: "lukaspetersson",
    type: "all",
    q: "",
  });
  assert.equal(buildHash({ founder: "pc", type: "posts", q: "atlas" }), "#founder=pc&type=posts&q=atlas");
  assert.equal(buildHash({ founder: "", type: "all", q: "" }), "#");
});

test("typeLabel and parentIsStory helpers", () => {
  assert.equal(typeLabel("ask"), "Ask HN");
  assert.equal(typeLabel("comment"), "Comment");
  assert.equal(parentIsStory({ kind: "comment", parentId: "10", storyId: "10" }), true);
  assert.equal(parentIsStory({ kind: "comment", parentId: "11", storyId: "10" }), false);
  assert.equal(parentIsStory({ kind: "story", parentId: null }), true);
});
