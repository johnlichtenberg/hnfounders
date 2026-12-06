// Shared parsing, sanitizing, and pagination helpers.
// Used by the page and by Node tests.

export const ALGOLIA_SEARCH = "https://hn.algolia.com/api/v1/search_by_date";
export const ALGOLIA_ITEM = "https://hn.algolia.com/api/v1/items";
export const FIREBASE_USER = "https://hacker-news.firebaseio.com/v0/user";
export const FIREBASE_ITEM = "https://hacker-news.firebaseio.com/v0/item";
export const HN_ITEM = "https://news.ycombinator.com/item?id=";
export const HN_USER = "https://news.ycombinator.com/user?id=";
export const CACHE_PREFIX = "hnfounders.v5.";
export const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const ALGOLIA_PAGE_SIZE = 1000;
export const ALGOLIA_FEED_PAGE_SIZE = 100;
/** Conservative max URL length for Algolia requests (chunk author lists if longer). */
export const ALGOLIA_URL_BUDGET = 1800;
/** Algolia stops returning exhaustive hit counts around 40 OR'd author tags; stay under that. */
export const ALGOLIA_AUTHOR_CHUNK = 30;
export const GAP_FILL_MAX = 80;

const ALLOWED_TAGS = new Set(["a", "p", "i", "b", "em", "strong", "pre", "code", "br"]);
const VOID_TAGS = new Set(["br"]);

export function escapeText(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Escape text but keep already-well-formed HTML entities (HN text uses both). */
export function escapeTextPreserveEntities(s) {
  return String(s)
    .replace(/&(?![a-zA-Z][a-zA-Z0-9]*;|#\d+;|#x[0-9a-fA-F]+;)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function decodeBasicEntities(s) {
  return String(s)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function isSafeHref(href) {
  if (href == null) return false;
  const trimmed = String(href).trim();
  if (!trimmed || /[\s\\]/.test(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("https://") || lower.startsWith("http://")) return true;
  if (lower.startsWith("mailto:")) {
    const rest = trimmed.slice(7);
    return rest.length > 0 && !/[\s<>]/.test(rest);
  }
  return false;
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(raw))) {
    attrs[m[1].toLowerCase()] = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4] != null ? m[4] : "";
  }
  return attrs;
}

/**
 * Sanitize HN comment/story HTML. Allows a small tag list, http(s)/mailto links,
 * and strips scripts, event handlers, and unsafe URLs.
 */
export function sanitizeHnHtml(html) {
  if (html == null || html === "") return "";
  const input = String(html);
  let out = "";
  const open = [];
  let i = 0;
  while (i < input.length) {
    if (input.startsWith("<!--", i)) {
      const end = input.indexOf("-->", i + 4);
      i = end === -1 ? input.length : end + 3;
      continue;
    }
    if (input[i] !== "<") {
      const next = input.indexOf("<", i);
      const text = next === -1 ? input.slice(i) : input.slice(i, next);
      out += escapeTextPreserveEntities(text);
      i = next === -1 ? input.length : next;
      continue;
    }
    const gt = input.indexOf(">", i);
    if (gt === -1) {
      out += escapeTextPreserveEntities(input.slice(i));
      break;
    }
    const raw = input.slice(i + 1, gt);
    i = gt + 1;
    // Declaration / doctype / processing instruction
    if (raw.startsWith("!") || raw.startsWith("?")) continue;
    const closing = raw.startsWith("/");
    const body = closing ? raw.slice(1).trim() : raw.trim();
    const tagMatch = body.match(/^([a-zA-Z][a-zA-Z0-9]*)/);
    if (!tagMatch) {
      out += escapeTextPreserveEntities("<" + raw + ">");
      continue;
    }
    const tag = tagMatch[1].toLowerCase();
    // Drop script/style (and their contents until the matching close)
    if (!closing && (tag === "script" || tag === "style")) {
      const closeRe = new RegExp(`</${tag}\\b`, "i");
      const rest = input.slice(i);
      const cm = closeRe.exec(rest);
      if (cm) {
        const closeGt = input.indexOf(">", i + cm.index + cm[0].length);
        i = closeGt === -1 ? input.length : closeGt + 1;
      } else {
        i = input.length;
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) continue;
    if (closing) {
      const idx = open.lastIndexOf(tag);
      if (idx !== -1) {
        for (let j = open.length - 1; j >= idx; j--) out += `</${open[j]}>`;
        open.length = idx;
      }
      continue;
    }
    const selfClose = raw.endsWith("/") || VOID_TAGS.has(tag);
    if (tag === "a") {
      const attrs = parseAttrs(body.slice(tagMatch[1].length));
      const href = attrs.href ? decodeBasicEntities(attrs.href) : "";
      if (!isSafeHref(href)) continue;
      out += `<a href="${escapeText(href.trim())}" rel="nofollow noopener noreferrer" target="_blank">`;
      if (!selfClose) open.push("a");
      else out += "</a>";
      continue;
    }
    if (VOID_TAGS.has(tag)) {
      out += `<${tag}>`;
      continue;
    }
    out += `<${tag}>`;
    if (!selfClose) open.push(tag);
  }
  while (open.length) out += `</${open.pop()}>`;
  return out;
}

export function formatDate(epochSeconds, timeZone) {
  if (epochSeconds == null || !Number.isFinite(Number(epochSeconds))) return "";
  const d = new Date(Number(epochSeconds) * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const opts = { year: "numeric", month: "short", day: "numeric" };
  if (timeZone) opts.timeZone = timeZone;
  return d.toLocaleDateString("en-US", opts);
}

export function classifyItem(hit) {
  const tags = Array.isArray(hit && hit._tags) ? hit._tags : [];
  const type = hit && hit.type;
  const title = (hit && (hit.title || hit.story_title)) || "";
  if (type === "comment" || tags.includes("comment")) return "comment";
  if (type === "poll" || tags.includes("poll")) return "poll";
  if (tags.includes("ask_hn") || /^ask hn\b/i.test(title)) return "ask";
  if (tags.includes("show_hn") || /^show hn\b/i.test(title)) return "show";
  if (type === "story" || tags.includes("story") || hit && hit.title) return "story";
  if (hit && (hit.comment_text || hit.text) && !hit.title) return "comment";
  return "story";
}

export function isPostType(kind) {
  return kind === "story" || kind === "ask" || kind === "show" || kind === "poll";
}

function num(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function idString(value) {
  if (value == null || value === "") return null;
  return String(value);
}

export function parseAlgoliaHit(hit) {
  if (!hit) return null;
  const id = idString(hit.objectID || hit.id);
  if (!id) return null;
  const kind = classifyItem(hit);
  const createdAt = num(hit.created_at_i);
  const text = hit.comment_text || hit.story_text || hit.text || "";
  return {
    id,
    author: hit.author || null,
    kind,
    title: hit.title || null,
    url: hit.url || null,
    text,
    points: num(hit.points),
    numComments: num(hit.num_comments),
    storyId: idString(hit.story_id) || (isPostType(kind) ? id : null),
    storyTitle: hit.story_title || (isPostType(kind) ? hit.title : null) || null,
    storyUrl: hit.story_url || (isPostType(kind) ? hit.url : null) || null,
    parentId: idString(hit.parent_id),
    createdAt,
    source: "algolia",
  };
}

export function parseFirebaseItem(item) {
  if (!item || item.deleted || item.dead || item.id == null) return null;
  // Purged submissions sometimes remain as a bare {id, type} with no author or content.
  if (!item.by && !item.title && !item.text && item.time == null) return null;
  const id = idString(item.id);
  const kind = classifyItem(item);
  const text = item.text || "";
  return {
    id,
    author: item.by || null,
    kind,
    title: item.title || null,
    url: item.url || null,
    text,
    points: num(item.score),
    numComments: num(item.descendants),
    storyId: kind === "comment" ? null : id,
    storyTitle: isPostType(kind) ? item.title || null : null,
    storyUrl: isPostType(kind) ? item.url || null : null,
    parentId: idString(item.parent),
    createdAt: num(item.time),
    source: "firebase",
  };
}

export function parseFirebaseUser(user) {
  if (!user || !user.id) return null;
  const submitted = Array.isArray(user.submitted) ? user.submitted.map(String) : [];
  return {
    handle: String(user.id),
    karma: num(user.karma),
    created: num(user.created),
    about: user.about || "",
    submitted,
  };
}

export function buildAlgoliaAuthorUrl(handle, opts = {}) {
  const hitsPerPage = opts.hitsPerPage == null ? ALGOLIA_PAGE_SIZE : opts.hitsPerPage;
  const params = new URLSearchParams();
  params.set("tags", `author_${handle}`);
  params.set("hitsPerPage", String(hitsPerPage));
  if (opts.page != null) params.set("page", String(opts.page));
  if (opts.until != null) params.set("numericFilters", `created_at_i<${opts.until}`);
  return `${ALGOLIA_SEARCH}?${params.toString()}`;
}

/** Algolia OR expression over author tags, preserving exact handle case. */
export function authorTagsExpr(handles) {
  const parts = (handles || []).filter(Boolean).map((h) => `author_${h}`);
  if (!parts.length) return "";
  if (parts.length === 1) return parts[0];
  return `(${parts.join(",")})`;
}

export function buildAlgoliaAuthorsUrl(handles, opts = {}) {
  const hitsPerPage = opts.hitsPerPage == null ? ALGOLIA_FEED_PAGE_SIZE : opts.hitsPerPage;
  const params = new URLSearchParams();
  params.set("tags", authorTagsExpr(handles));
  params.set("hitsPerPage", String(hitsPerPage));
  if (opts.page != null) params.set("page", String(opts.page));
  if (opts.until != null) params.set("numericFilters", `created_at_i<${opts.until}`);
  return `${ALGOLIA_SEARCH}?${params.toString()}`;
}

/**
 * Split handles into groups whose Algolia URLs stay under the length budget
 * and under the author-tag cap (so hit counts stay exhaustive).
 * Exact handle casing is preserved; a handle is never split across chunks.
 */
export function chunkHandlesForAlgolia(handles, opts = {}) {
  const list = (handles || []).filter(Boolean);
  const budget = opts.budget == null ? ALGOLIA_URL_BUDGET : opts.budget;
  const maxAuthors = opts.maxAuthors == null ? ALGOLIA_AUTHOR_CHUNK : opts.maxAuthors;
  const hitsPerPage = opts.hitsPerPage == null ? ALGOLIA_FEED_PAGE_SIZE : opts.hitsPerPage;
  const until = opts.until;
  const chunks = [];
  let current = [];
  for (const handle of list) {
    const trial = current.concat([handle]);
    const url = buildAlgoliaAuthorsUrl(trial, { hitsPerPage, until });
    const tooLong = current.length && url.length > budget;
    const tooMany = current.length && maxAuthors > 0 && trial.length > maxAuthors;
    if (tooLong || tooMany) {
      chunks.push(current);
      current = [handle];
    } else {
      current = trial;
    }
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export function nextAlgoliaUntil(hits) {
  if (!hits || !hits.length) return null;
  let min = Infinity;
  for (const h of hits) {
    const t = num(h && h.created_at_i) ?? num(h && h.createdAt);
    if (t != null && t < min) min = t;
  }
  return min === Infinity ? null : min;
}

export function shouldContinueAlgolia(hits, hitsPerPage = ALGOLIA_PAGE_SIZE) {
  return Boolean(hits && hits.length >= hitsPerPage && nextAlgoliaUntil(hits) != null);
}

export function missingSubmittedIds(submitted, fetchedIds) {
  const have = new Set((fetchedIds || []).map(String));
  const missing = [];
  for (const id of submitted || []) {
    const s = String(id);
    if (!have.has(s)) missing.push(s);
  }
  return missing;
}

export function mergeItems(lists) {
  const byId = new Map();
  for (const list of lists || []) {
    for (const item of list || []) {
      if (!item || !item.id) continue;
      const prev = byId.get(item.id);
      // Prefer the copy that has more context (story title, text, points).
      if (!prev || itemScore(item) > itemScore(prev)) byId.set(item.id, item);
    }
  }
  return [...byId.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

/**
 * Merge Algolia pages from disjoint author chunks into a complete newest window.
 * Each full chunk's oldest timestamp is a horizon; items older than the latest
 * horizon may be missing from busier chunks, so they are dropped. until is that horizon.
 */
export function mergeAuthorChunkPages(chunkLists, hitsPerPage = ALGOLIA_FEED_PAGE_SIZE) {
  const lists = (chunkLists || []).map((list) => list || []);
  const horizons = [];
  let allShort = true;
  for (const items of lists) {
    if (items.length >= hitsPerPage) {
      allShort = false;
      const t = nextAlgoliaUntil(items);
      if (t != null) horizons.push(t);
    }
  }
  const merged = mergeItems(lists);
  if (allShort || !horizons.length) {
    return { items: merged, until: nextAlgoliaUntil(merged), complete: true };
  }
  const horizon = Math.max(...horizons);
  const items = merged.filter((it) => (it.createdAt ?? it.created_at_i ?? 0) >= horizon);
  return { items, until: horizon, complete: false };
}

function itemScore(item) {
  let n = 0;
  if (item.source === "algolia") n += 2;
  if (item.storyTitle) n += 2;
  if (item.text) n += 1;
  if (item.points != null) n += 1;
  if (item.title) n += 1;
  return n;
}

export function countKinds(items) {
  let stories = 0;
  let comments = 0;
  for (const it of items || []) {
    if (it.kind === "comment") comments++;
    else if (isPostType(it.kind)) stories++;
  }
  return { stories, comments, total: (items || []).length };
}

export function activityRange(items) {
  let first = null;
  let last = null;
  for (const it of items || []) {
    const t = it.createdAt;
    if (t == null) continue;
    if (first == null || t < first) first = t;
    if (last == null || t > last) last = t;
  }
  return { first, last };
}

export function itemMatchesQuery(item, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  const parts = [
    item.author,
    item.title,
    item.storyTitle,
    item.url,
    item.storyUrl,
    item.text,
    item.kind,
  ];
  const hay = parts.map((p) => (p ? decodeBasicEntities(String(p)).toLowerCase() : "")).join("\n");
  return hay.includes(q);
}

export function filterItems(items, opts = {}) {
  const handle = opts.handle ? String(opts.handle).toLowerCase() : null;
  const type = opts.type || "all";
  const query = opts.query || "";
  const out = [];
  for (const it of items || []) {
    if (handle && String(it.author || "").toLowerCase() !== handle) continue;
    if (type === "posts" && !isPostType(it.kind)) continue;
    if (type === "comments" && it.kind !== "comment") continue;
    if (!itemMatchesQuery(it, query)) continue;
    out.push(it);
  }
  return out;
}

export function parseHash(hash) {
  const raw = String(hash || "").replace(/^#/, "");
  const params = new URLSearchParams(raw.startsWith("?") ? raw.slice(1) : raw);
  // Also support #/handle
  let founder = params.get("founder") || "";
  const path = raw.split("?")[0];
  const m = path.match(/^\/?u?\/?([A-Za-z0-9_-]+)$/);
  if (!founder && m && m[1] && m[1].toLowerCase() !== "all") founder = m[1];
  const type = params.get("type") || "all";
  const q = params.get("q") || "";
  return {
    founder: founder === "all" ? "" : founder,
    type: type === "posts" || type === "comments" ? type : "all",
    q,
  };
}

export function buildHash(state) {
  const params = new URLSearchParams();
  if (state.founder) params.set("founder", state.founder);
  if (state.type && state.type !== "all") params.set("type", state.type);
  if (state.q) params.set("q", state.q);
  const s = params.toString();
  return s ? `#${s}` : "#";
}

export function cacheKey(handle) {
  return `${CACHE_PREFIX}${handle}`;
}

export function parseCache(raw, now = Date.now()) {
  if (!raw) return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || data.v !== 3 || !Array.isArray(data.items)) return null;
  if (typeof data.fetchedAt !== "number") return null;
  if (now - data.fetchedAt > CACHE_TTL_MS) return null;
  return data;
}

export function serializeCache(payload, now = Date.now()) {
  return JSON.stringify({
    v: 3,
    fetchedAt: now,
    profile: payload.profile || null,
    items: payload.items || [],
    gap: payload.gap || null,
    stats: payload.stats || null,
    until: payload.until == null ? null : payload.until,
    complete: Boolean(payload.complete),
    nbHits: payload.nbHits == null ? null : payload.nbHits,
  });
}

export function describeGap(gap) {
  if (!gap) return "";
  const parts = [];
  if (gap.algoliaCount != null && gap.submittedCount != null) {
    parts.push(`Algolia returned ${gap.algoliaCount} item${gap.algoliaCount === 1 ? "" : "s"}; the official submitted list has ${gap.submittedCount}.`);
  }
  if (gap.recovered) parts.push(`Recovered ${gap.recovered} more from the official item API.`);
  if (gap.unavailable) parts.push(`${gap.unavailable} submitted item${gap.unavailable === 1 ? " was" : "s were"} deleted or unavailable.`);
  return parts.join(" ");
}

export function typeLabel(kind) {
  switch (kind) {
    case "ask": return "Ask HN";
    case "show": return "Show HN";
    case "poll": return "Poll";
    case "comment": return "Comment";
    default: return "Story";
  }
}

export function hnItemUrl(id) {
  return `${HN_ITEM}${id}`;
}

export function hnUserUrl(handle) {
  return `${HN_USER}${encodeURIComponent(handle)}`;
}

export function parentIsStory(item) {
  if (!item || item.kind !== "comment") return true;
  if (item.parentId && item.storyId && String(item.parentId) === String(item.storyId)) return true;
  if (!item.parentId) return true;
  return false;
}
