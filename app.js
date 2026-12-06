import {
  ALGOLIA_FEED_PAGE_SIZE,
  ALGOLIA_ITEM,
  FIREBASE_ITEM,
  FIREBASE_USER,
  GAP_FILL_MAX,
  activityRange,
  buildAlgoliaAuthorUrl,
  buildAlgoliaAuthorsUrl,
  buildHash,
  cacheKey,
  chunkHandlesForAlgolia,
  countKinds,
  describeGap,
  filterItems,
  formatDate,
  hnItemUrl,
  hnUserUrl,
  isPostType,
  mergeAuthorChunkPages,
  mergeItems,
  missingSubmittedIds,
  nextAlgoliaUntil,
  parentIsStory,
  parseAlgoliaHit,
  parseCache,
  parseFirebaseItem,
  parseFirebaseUser,
  parseHash,
  sanitizeHnHtml,
  serializeCache,
  shouldContinueAlgolia,
  typeLabel,
} from "./lib.js";

const PAGE_SIZE = 40;
const FETCH_CONCURRENCY = 6;
const FILL_PAGES_MAX = 5;

const els = {
  founders: document.getElementById("founders"),
  founderPick: document.getElementById("founderPick"),
  founderFilter: document.getElementById("founderFilter"),
  types: document.getElementById("types"),
  q: document.getElementById("q"),
  refresh: document.getElementById("refresh"),
  count: document.getElementById("count"),
  stats: document.getElementById("stats"),
  status: document.getElementById("status"),
  list: document.getElementById("list"),
  empty: document.getElementById("empty"),
  more: document.getElementById("more"),
  title: document.getElementById("title"),
};

const state = {
  founders: [],
  byHandle: {},
  allFeed: { items: [], until: null, complete: false, nbHits: null, fromCache: false },
  founder: "",
  type: "all",
  q: "",
  chipQuery: "",
  shown: PAGE_SIZE,
  loading: false,
};

function founderRecord(handle) {
  return state.founders.find((f) => f.handle.toLowerCase() === String(handle).toLowerCase()) || null;
}

function currentBucket() {
  if (state.founder) return state.byHandle[state.founder] || { items: [], complete: false };
  return state.allFeed;
}

function visibleItems() {
  const handle = state.founder || "";
  return filterItems(currentBucket().items || [], { handle, type: state.type, query: state.q });
}

function feedComplete() {
  return Boolean(currentBucket().complete);
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.json();
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    for (;;) {
      const idx = i++;
      if (idx >= items.length) return;
      out[idx] = await fn(items[idx], idx);
    }
  }
  const n = Math.min(limit, items.length) || 0;
  await Promise.all(Array.from({ length: n }, worker));
  return out;
}

async function fetchMissingItems(ids) {
  const recovered = [];
  let unavailable = 0;
  await mapPool(ids, FETCH_CONCURRENCY, async (id) => {
    try {
      const raw = await fetchJson(`${FIREBASE_ITEM}/${id}.json`);
      const item = parseFirebaseItem(raw);
      if (item) recovered.push(item);
      else unavailable++;
    } catch {
      unavailable++;
    }
  });
  return { recovered, unavailable };
}

function readCache(key) {
  try {
    return parseCache(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function writeCache(key, payload) {
  try {
    localStorage.setItem(key, serializeCache(payload));
  } catch {
    // quota or private mode
  }
}

function handlesList() {
  return state.founders.map((f) => f.handle);
}

async function fetchAlgoliaPage(handles, until) {
  const chunks = chunkHandlesForAlgolia(handles, { hitsPerPage: ALGOLIA_FEED_PAGE_SIZE, until });
  const pages = await Promise.all(
    chunks.map((chunk) => {
      const url = chunk.length === 1
        ? buildAlgoliaAuthorUrl(chunk[0], { hitsPerPage: ALGOLIA_FEED_PAGE_SIZE, until })
        : buildAlgoliaAuthorsUrl(chunk, { hitsPerPage: ALGOLIA_FEED_PAGE_SIZE, until });
      return fetchJson(url);
    })
  );
  const lists = [];
  let nbHits = 0;
  for (const data of pages) {
    const page = Array.isArray(data.hits) ? data.hits : [];
    lists.push(page.map(parseAlgoliaHit).filter(Boolean));
    if (typeof data.nbHits === "number") nbHits += data.nbHits;
  }
  const merged = mergeAuthorChunkPages(lists, ALGOLIA_FEED_PAGE_SIZE);
  return {
    items: merged.items,
    until: merged.until,
    nbHits,
    complete: merged.complete,
  };
}

async function loadAllFeed({ more = false, bustCache = false } = {}) {
  if (!more && !bustCache && state.allFeed.items.length) return state.allFeed;
  if (!more && !bustCache) {
    const cached = readCache(cacheKey("all"));
    if (cached) {
      state.allFeed = {
        items: cached.items,
        until: cached.until,
        complete: cached.complete,
        nbHits: cached.nbHits,
        fromCache: true,
      };
      return state.allFeed;
    }
  }
  const until = more ? state.allFeed.until : null;
  const page = await fetchAlgoliaPage(handlesList(), until);
  const items = more ? mergeItems([state.allFeed.items, page.items]) : page.items;
  const newUntil = page.until != null ? page.until : nextAlgoliaUntil(page.items);
  const complete = page.complete || (more && !page.items.length);
  state.allFeed = {
    items,
    until: newUntil != null ? newUntil : state.allFeed.until,
    complete,
    nbHits: !more && page.nbHits ? page.nbHits : state.allFeed.nbHits,
    fromCache: false,
  };
  if (!more) writeCache(cacheKey("all"), state.allFeed);
  return state.allFeed;
}

async function loadFounderStats(handle) {
  const rec = state.byHandle[handle] || (state.byHandle[handle] = { items: [], complete: false });
  if (rec.stats && rec.stats.stories != null && rec.stats.first != null) return rec.stats;
  const stats = rec.stats ? { ...rec.stats } : {};
  try {
    const base = "https://hn.algolia.com/api/v1/search_by_date";
    const [storyData, commentData] = await Promise.all([
      fetchJson(`${base}?${new URLSearchParams({ tags: `author_${handle},story`, hitsPerPage: "0" })}`),
      fetchJson(`${base}?${new URLSearchParams({ tags: `author_${handle},comment`, hitsPerPage: "0" })}`),
    ]);
    stats.stories = storyData.nbHits;
    stats.comments = commentData.nbHits;
    stats.algoliaTotal = (storyData.nbHits || 0) + (commentData.nbHits || 0);
  } catch {
    // leave counts to loaded items
  }
  if (stats.last == null && rec.items && rec.items[0]) stats.last = rec.items[0].createdAt;
  if (stats.first == null && rec.profile && rec.profile.submitted && rec.profile.submitted.length) {
    const oldestId = rec.profile.submitted[rec.profile.submitted.length - 1];
    try {
      const raw = await fetchJson(`${FIREBASE_ITEM}/${oldestId}.json`);
      const item = parseFirebaseItem(raw);
      if (item && item.createdAt) stats.first = item.createdAt;
      else if (raw && raw.time) stats.first = Number(raw.time);
    } catch {
      // ignore
    }
  }
  rec.stats = stats;
  return stats;
}

async function loadFounderPage(handle, { more = false, bustCache = false } = {}) {
  let rec = state.byHandle[handle];
  if (!rec || bustCache) {
    rec = { items: [], until: null, complete: false, profile: rec && !bustCache ? rec.profile : null, stats: rec && !bustCache ? rec.stats : null, gap: null, fromCache: false };
    state.byHandle[handle] = rec;
  }
  if (!more && !bustCache && rec.items.length) return rec;
  if (!more && !bustCache) {
    const cached = readCache(cacheKey(handle));
    if (cached) {
      state.byHandle[handle] = {
        items: cached.items,
        until: cached.until,
        complete: cached.complete,
        profile: cached.profile,
        stats: cached.stats,
        gap: cached.gap,
        fromCache: true,
      };
      rec = state.byHandle[handle];
      if (!rec.profile || !rec.stats) loadFounderMeta(handle);
      return rec;
    }
  }
  await loadFounderMeta(handle);
  rec = state.byHandle[handle];
  const until = more ? rec.until : null;
  const page = await fetchAlgoliaPage([handle], until);
  rec.items = more ? mergeItems([rec.items, page.items]) : page.items;
  rec.until = page.until != null ? page.until : (nextAlgoliaUntil(page.items) != null ? nextAlgoliaUntil(page.items) : rec.until);
  rec.complete = page.complete || (more && !page.items.length);
  rec.fromCache = false;
  if (page.nbHits != null) rec.nbHits = page.nbHits;
  if (rec.complete) await maybeFillGaps(handle);
  writeCache(cacheKey(handle), rec);
  return rec;
}

async function loadFounderMeta(handle) {
  const rec = state.byHandle[handle] || (state.byHandle[handle] = { items: [], complete: false });
  if (!rec.profile) {
    const userRaw = await fetchJson(`${FIREBASE_USER}/${encodeURIComponent(handle)}.json`);
    rec.profile = parseFirebaseUser(userRaw);
    if (!rec.profile) throw new Error(`HN user ${handle} was not found`);
  }
  // Stats are lazy and should not block the feed.
  loadFounderStats(handle).then(() => {
    if (state.founder === handle) renderStats();
    writeCache(cacheKey(handle), rec);
  }).catch(() => {});
  return rec;
}

async function maybeFillGaps(handle) {
  const rec = state.byHandle[handle];
  if (!rec || !rec.profile || rec.gapFilled) return;
  const missing = missingSubmittedIds(rec.profile.submitted, (rec.items || []).map((it) => it.id));
  if (missing.length === 0) {
    rec.gap = { algoliaCount: rec.items.length, submittedCount: rec.profile.submitted.length, recovered: 0, unavailable: 0 };
    rec.gapFilled = true;
    return;
  }
  if (missing.length > GAP_FILL_MAX) {
    rec.gap = {
      algoliaCount: rec.items.length,
      submittedCount: rec.profile.submitted.length,
      recovered: 0,
      unavailable: missing.length,
    };
    rec.gapFilled = true;
    return;
  }
  const { recovered, unavailable } = await fetchMissingItems(missing);
  if (recovered.length) rec.items = mergeItems([rec.items, recovered]);
  rec.gap = {
    algoliaCount: rec.items.length - recovered.length,
    submittedCount: rec.profile.submitted.length,
    recovered: recovered.length,
    unavailable,
  };
  rec.gapFilled = true;
}

function setStatus(text) {
  els.status.textContent = text || "";
}

function setLoading(on) {
  state.loading = on;
  els.refresh.disabled = on;
  els.refresh.classList.toggle("spin", on);
}

function escapeAttr(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

function chipMatches(f, q) {
  if (!q) return true;
  const hay = `${f.name} ${f.handle} ${f.company}`.toLowerCase();
  return hay.includes(q);
}

function renderFounderChips() {
  const q = state.chipQuery.trim().toLowerCase();
  const buttons = [`<button type="button" data-handle="" aria-pressed="${state.founder ? "false" : "true"}">All</button>`];
  for (const f of state.founders) {
    if (!chipMatches(f, q)) continue;
    const on = state.founder.toLowerCase() === f.handle.toLowerCase();
    buttons.push(
      `<button type="button" data-handle="${escapeAttr(f.handle)}" aria-pressed="${on ? "true" : "false"}">${escapeAttr(f.name)}</button>`
    );
  }
  els.founders.innerHTML = buttons.join("");
  const options = [`<option value="">All founders</option>`];
  for (const f of state.founders) {
    const label = f.company ? `${f.name} (${f.company})` : f.name;
    const sel = state.founder === f.handle ? " selected" : "";
    options.push(`<option value="${escapeAttr(f.handle)}"${sel}>${escapeAttr(label)}</option>`);
  }
  if (els.founderPick) {
    els.founderPick.innerHTML = options.join("");
    els.founderPick.value = state.founder;
  }
  const active = els.founders.querySelector('button[aria-pressed="true"]');
  if (active && typeof active.scrollIntoView === "function") {
    active.scrollIntoView({ inline: "center", block: "nearest" });
  }
}

function renderTypeChips() {
  for (const btn of els.types.querySelectorAll("button[data-type]")) {
    btn.setAttribute("aria-pressed", btn.dataset.type === state.type ? "true" : "false");
  }
}

function renderStats() {
  if (!state.founder) {
    const loaded = state.allFeed.items || [];
    const counts = countKinds(loaded);
    const range = activityRange(loaded);
    const n = state.founders.length;
    const total = state.allFeed.nbHits;
    els.stats.hidden = false;
    els.stats.innerHTML = `
      <h2>All founders</h2>
      <div>Newest posts and comments from ${n} account${n === 1 ? "" : "s"}. Older items load when you tap Show more.</div>
      <dl>
        <dt>Loaded</dt><dd>${loaded.length.toLocaleString("en-US")}${total ? " of about " + Number(total).toLocaleString("en-US") : ""}</dd>
        <dt>Stories loaded</dt><dd>${counts.stories}</dd>
        <dt>Comments loaded</dt><dd>${counts.comments}</dd>
        ${range.last != null ? `<dt>Latest</dt><dd>${formatDate(range.last)}</dd>` : ""}
      </dl>`;
    return;
  }
  const rec = founderRecord(state.founder);
  const data = state.byHandle[state.founder] || {};
  const profile = data.profile;
  const stats = data.stats || {};
  const loaded = data.items || [];
  const loadedCounts = countKinds(loaded);
  const range = activityRange(loaded);
  if (!profile && !rec) {
    els.stats.hidden = true;
    els.stats.innerHTML = "";
    return;
  }
  const name = rec ? rec.name : state.founder;
  const company = rec && rec.company ? rec.company : "";
  const note = rec && rec.note ? rec.note : "";
  const handle = profile ? profile.handle : state.founder;
  const stories = stats.stories != null ? stats.stories : loadedCounts.stories;
  const comments = stats.comments != null ? stats.comments : loadedCounts.comments;
  const first = stats.first || range.first;
  const last = stats.last || range.last;
  const gapText = describeGap(data.gap);
  const partial = !data.complete && loaded.length
    ? `<p class="gap">${loaded.length.toLocaleString("en-US")} item${loaded.length === 1 ? "" : "s"} loaded so far. Older posts appear when you tap Show more.</p>`
    : "";
  els.stats.hidden = false;
  els.stats.innerHTML = `
    <h2>${escapeAttr(name)} <span class="who">(<a href="${hnUserUrl(handle)}">${escapeAttr("@" + handle)}</a>${company ? ", " + escapeAttr(company) : ""})</span></h2>
    ${note ? `<div>${escapeAttr(note)}</div>` : ""}
    <dl>
      <dt>Karma</dt><dd>${profile && profile.karma != null ? profile.karma.toLocaleString("en-US") : "—"}</dd>
      <dt>Account created</dt><dd>${profile && profile.created ? formatDate(profile.created) : "—"}</dd>
      <dt>Stories</dt><dd>${stories != null ? Number(stories).toLocaleString("en-US") : "—"}</dd>
      <dt>Comments</dt><dd>${comments != null ? Number(comments).toLocaleString("en-US") : "—"}</dd>
      <dt>First activity</dt><dd>${first ? formatDate(first) : "—"}</dd>
      <dt>Last activity</dt><dd>${last ? formatDate(last) : "—"}</dd>
    </dl>
    ${partial}
    ${gapText ? `<p class="gap">${escapeAttr(gapText)}</p>` : ""}
  `;
}

function metricsLine(item) {
  const bits = [];
  if (isPostType(item.kind) && item.points != null) bits.push(`${item.points} point${item.points === 1 ? "" : "s"}`);
  if (isPostType(item.kind) && item.numComments != null) {
    bits.push(`${item.numComments} comment${item.numComments === 1 ? "" : "s"}`);
  }
  return bits.length ? `<div class="metrics">${bits.map(escapeAttr).join(" · ")}</div>` : "";
}

function itemHtml(item) {
  const author = item.author || "unknown";
  const rec = founderRecord(author);
  const who = rec ? rec.name : author;
  const when = formatDate(item.createdAt);
  const kind = typeLabel(item.kind);
  const hn = hnItemUrl(item.id);
  const title = item.title || item.storyTitle || "";
  const titleHref = isPostType(item.kind) && item.url ? item.url : hn;
  let heading = "";
  if (isPostType(item.kind) && title) {
    heading = `<h2><a href="${escapeAttr(titleHref)}" rel="nofollow noopener noreferrer" target="_blank">${escapeAttr(title)}</a></h2>`;
  }
  let context = "";
  if (item.kind === "comment" && item.storyTitle) {
    const storyHref = item.storyId ? hnItemUrl(item.storyId) : item.storyUrl || hn;
    context = `<div class="context">On: <a href="${escapeAttr(storyHref)}" rel="noopener noreferrer" target="_blank">${escapeAttr(item.storyTitle)}</a></div>`;
  } else if (item.kind === "comment") {
    context = `<div class="context">On a <a href="${escapeAttr(hn)}" rel="noopener noreferrer" target="_blank">Hacker News thread</a></div>`;
  }
  const body = item.text ? `<div class="body">${sanitizeHnHtml(item.text)}</div>` : "";
  const showParent = item.kind === "comment" && item.parentId && !parentIsStory(item)
    ? `<button type="button" class="show-parent" data-parent="${escapeAttr(item.parentId)}">Show parent</button>`
    : "";
  return `<article class="item" data-id="${escapeAttr(item.id)}" data-kind="${escapeAttr(item.kind)}">
    <div class="meta">
      <a href="${hnUserUrl(author)}">${escapeAttr(who)}</a>
      <span>${escapeAttr(when)}</span>
      <span>${escapeAttr(kind)}</span>
    </div>
    ${heading}
    ${context}
    ${body}
    ${metricsLine(item)}
    <div class="actions">
      ${showParent}
      <a href="${escapeAttr(hn)}" rel="noopener noreferrer" target="_blank">${item.kind === "comment" ? "HN comment" : "HN discussion"}</a>
    </div>
    <div class="parent-slot" hidden></div>
  </article>`;
}

function renderList() {
  const items = visibleItems();
  const slice = items.slice(0, state.shown);
  els.list.innerHTML = slice.map(itemHtml).join("");
  const canFetch = !feedComplete();
  const moreVisible = items.length > state.shown;
  els.empty.hidden = slice.length > 0 || state.loading;
  els.more.hidden = !moreVisible && !canFetch;
  if (moreVisible) {
    const left = items.length - state.shown;
    els.more.textContent = `Show more (${left} older loaded)`;
  } else if (canFetch) {
    els.more.textContent = "Show more (load older)";
  }
  const noun = state.type === "posts" ? "posts" : state.type === "comments" ? "comments" : "items";
  const totalHint = !state.founder && state.allFeed.nbHits
    ? ` of about ${Number(state.allFeed.nbHits).toLocaleString("en-US")}`
    : state.founder && (state.byHandle[state.founder] || {}).nbHits && !feedComplete()
      ? ` of about ${Number(state.byHandle[state.founder].nbHits).toLocaleString("en-US")}`
      : "";
  els.count.textContent = `${items.length.toLocaleString("en-US")} ${noun}${totalHint}`;
}

function renderAll() {
  renderFounderChips();
  renderTypeChips();
  renderStats();
  renderList();
}

function writeHash() {
  const next = buildHash({ founder: state.founder, type: state.type, q: state.q });
  if (location.hash !== next && (location.hash || next !== "#")) {
    history.replaceState(null, "", next === "#" ? location.pathname + location.search : next);
  }
}

function applyHash() {
  const parsed = parseHash(location.hash);
  const rec = parsed.founder ? founderRecord(parsed.founder) : null;
  state.founder = rec ? rec.handle : "";
  state.type = parsed.type;
  state.q = parsed.q;
  if (els.q.value !== state.q) els.q.value = state.q;
  state.shown = PAGE_SIZE;
}

function statusAfterLoad({ fromCache } = {}) {
  const items = visibleItems();
  const bucket = currentBucket();
  const loaded = (bucket.items || []).length;
  const who = state.founder ? "@" + state.founder : "all founders";
  let text = `${loaded.toLocaleString("en-US")} item${loaded === 1 ? "" : "s"} loaded for ${who}${fromCache ? " from cache" : ""}.`;
  if (!bucket.complete) text += " Older items load when you tap Show more.";
  if (state.q || state.type !== "all") text += ` ${items.length.toLocaleString("en-US")} match the current filter.`;
  setStatus(text);
}

async function bootView({ bustCache = false, more = false } = {}) {
  const already = !bustCache && !more && ((state.founder
    ? ((state.byHandle[state.founder] || {}).items || [])
    : state.allFeed.items).length > 0);
  if (!already) setLoading(true);
  try {
    if (state.founder) {
      setStatus(more ? `Loading older @${state.founder} items…` : `Loading @${state.founder}…`);
      const rec = await loadFounderPage(state.founder, { more, bustCache });
      statusAfterLoad({ fromCache: rec.fromCache && !more });
    } else {
      setStatus(more ? "Loading older items…" : `Loading newest items from ${state.founders.length} founders…`);
      const feed = await loadAllFeed({ more, bustCache });
      statusAfterLoad({ fromCache: feed.fromCache && !more });
    }
  } catch (err) {
    setStatus(err && err.message ? err.message : "Could not load items.");
  } finally {
    setLoading(false);
    renderAll();
  }
}

async function fillVisible() {
  let guard = 0;
  while (
    visibleItems().length < state.shown &&
    !feedComplete() &&
    guard++ < FILL_PAGES_MAX &&
    !state.loading
  ) {
    await bootView({ more: true });
  }
}

async function onFiltersChanged() {
  state.shown = PAGE_SIZE;
  writeHash();
  renderAll();
  await bootView();
  await fillVisible();
}

async function showMore() {
  const items = visibleItems();
  if (items.length > state.shown) {
    state.shown += PAGE_SIZE;
    renderList();
    return;
  }
  if (feedComplete()) {
    renderList();
    return;
  }
  const before = (currentBucket().items || []).length;
  await bootView({ more: true });
  await fillVisible();
  if ((currentBucket().items || []).length >= before) state.shown += PAGE_SIZE;
  renderList();
}

async function showParent(button) {
  const id = button.dataset.parent;
  const slot = button.closest(".item").querySelector(".parent-slot");
  if (!id || !slot) return;
  button.disabled = true;
  slot.hidden = false;
  slot.innerHTML = `<div class="parent"><div class="who">Loading parent…</div></div>`;
  try {
    let raw = null;
    try {
      raw = await fetchJson(`${FIREBASE_ITEM}/${id}.json`);
    } catch {
      raw = null;
    }
    if (!raw || raw.deleted || raw.dead) {
      try {
        const alt = await fetchJson(`${ALGOLIA_ITEM}/${id}`);
        if (alt && !alt.deleted) {
          raw = {
            id: alt.id || id,
            type: alt.type,
            by: alt.author,
            time: alt.created_at_i,
            text: alt.text,
            title: alt.title,
            url: alt.url,
            parent: alt.parent_id,
            score: alt.points,
          };
        }
      } catch {
        // keep raw
      }
    }
    const item = parseFirebaseItem(raw) || (raw && raw.id ? parseAlgoliaHit({
      objectID: raw.id,
      author: raw.by || raw.author,
      title: raw.title,
      url: raw.url,
      comment_text: raw.text,
      created_at_i: raw.time,
      parent_id: raw.parent,
      _tags: raw.type === "comment" ? ["comment"] : ["story"],
    }) : null);
    if (!item) {
      slot.innerHTML = `<div class="parent"><div class="missing">This post is unavailable.</div></div>`;
      button.remove();
      return;
    }
    const who = item.author || "unknown";
    const when = formatDate(item.createdAt);
    const heading = item.title
      ? `<div class="body"><strong>${escapeAttr(item.title)}</strong></div>`
      : "";
    const body = item.text ? `<div class="body">${sanitizeHnHtml(item.text)}</div>` : heading || `<div class="missing">No text.</div>`;
    const next = item.parentId && item.kind === "comment"
      ? `<div class="actions"><button type="button" class="show-parent" data-parent="${escapeAttr(item.parentId)}">Show parent</button>
         <a href="${escapeAttr(hnItemUrl(item.id))}" rel="noopener noreferrer" target="_blank">HN comment</a></div>`
      : `<div class="actions"><a href="${escapeAttr(hnItemUrl(item.id))}" rel="noopener noreferrer" target="_blank">HN discussion</a></div>`;
    slot.innerHTML = `<div class="parent">
      <div class="who"><a href="${hnUserUrl(who)}">${escapeAttr(who)}</a> · ${escapeAttr(when)}</div>
      ${item.title && item.text ? heading : ""}
      ${item.title && item.text ? `<div class="body">${sanitizeHnHtml(item.text)}</div>` : body}
      ${next}
    </div>`;
    button.remove();
  } catch (err) {
    slot.innerHTML = `<div class="parent"><div class="missing">Could not load the parent comment.</div></div>`;
    button.disabled = false;
  }
}

els.founders.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-handle]");
  if (!btn) return;
  state.founder = btn.dataset.handle || "";
  onFiltersChanged();
});

if (els.founderPick) {
  els.founderPick.addEventListener("change", () => {
    state.founder = els.founderPick.value || "";
    onFiltersChanged();
  });
}

if (els.founderFilter) {
  els.founderFilter.addEventListener("input", () => {
    state.chipQuery = els.founderFilter.value;
    renderFounderChips();
  });
}

els.types.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-type]");
  if (!btn) return;
  state.type = btn.dataset.type;
  onFiltersChanged();
});

els.q.addEventListener("input", () => {
  state.q = els.q.value;
  onFiltersChanged();
});

els.q.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    state.q = els.q.value;
    onFiltersChanged();
  }
});

els.more.addEventListener("click", () => showMore());

els.refresh.addEventListener("click", () => bootView({ bustCache: true }));

if (els.title) {
  els.title.addEventListener("click", (e) => {
    e.preventDefault();
    state.founder = "";
    state.type = "all";
    state.q = "";
    els.q.value = "";
    onFiltersChanged();
  });
}

els.list.addEventListener("click", (e) => {
  const btn = e.target.closest("button.show-parent");
  if (!btn) return;
  showParent(btn);
});

window.addEventListener("hashchange", () => {
  const prev = state.founder;
  applyHash();
  renderAll();
  if (prev !== state.founder) bootView().then(() => fillVisible());
});

async function start() {
  applyHash();
  try {
    const data = await fetchJson("founders.json");
    const list = Array.isArray(data) ? data : data.founders;
    state.founders = (list || []).filter((f) => f && f.handle).map((f) => ({
      handle: String(f.handle),
      name: f.name || f.handle,
      company: f.company || "",
      note: f.note || "",
    }));
  } catch (err) {
    setStatus("Could not load founders.json.");
    return;
  }
  applyHash();
  renderAll();
  await bootView();
  await fillVisible();
}

start();
