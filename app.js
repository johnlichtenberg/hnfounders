import {
  ALGOLIA_ITEM,
  FIREBASE_ITEM,
  FIREBASE_USER,
  activityRange,
  buildAlgoliaAuthorUrl,
  buildHash,
  cacheKey,
  countKinds,
  describeGap,
  filterItems,
  formatDate,
  hnItemUrl,
  hnUserUrl,
  isPostType,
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

const els = {
  founders: document.getElementById("founders"),
  types: document.getElementById("types"),
  q: document.getElementById("q"),
  refresh: document.getElementById("refresh"),
  count: document.getElementById("count"),
  stats: document.getElementById("stats"),
  status: document.getElementById("status"),
  list: document.getElementById("list"),
  empty: document.getElementById("empty"),
  more: document.getElementById("more"),
};

const state = {
  founders: [],
  byHandle: {}, // handle -> { profile, items, gap, error }
  founder: "",
  type: "all",
  q: "",
  shown: PAGE_SIZE,
  loading: false,
};

function founderRecord(handle) {
  return state.founders.find((f) => f.handle.toLowerCase() === String(handle).toLowerCase()) || null;
}

function allItems() {
  const lists = state.founders.map((f) => (state.byHandle[f.handle] || {}).items || []);
  return mergeItems(lists);
}

function visibleItems() {
  return filterItems(allItems(), { handle: state.founder, type: state.type, query: state.q });
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Request failed (${res.status})`);
  return res.json();
}

async function fetchAlgoliaHistory(handle) {
  const hits = [];
  let until = null;
  for (;;) {
    const url = buildAlgoliaAuthorUrl(handle, until != null ? { until } : {});
    const data = await fetchJson(url);
    const page = Array.isArray(data.hits) ? data.hits : [];
    hits.push(...page);
    if (!shouldContinueAlgolia(page)) {
      return { hits, nbHits: typeof data.nbHits === "number" ? data.nbHits : hits.length };
    }
    until = nextAlgoliaUntil(page);
    if (until == null) return { hits, nbHits: data.nbHits };
  }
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

async function loadFounder(handle, { bustCache } = {}) {
  if (!bustCache) {
    try {
      const cached = parseCache(localStorage.getItem(cacheKey(handle)));
      if (cached) {
        return { profile: cached.profile, items: cached.items, gap: cached.gap, fromCache: true };
      }
    } catch {
      // private mode or blocked storage
    }
  }
  const userRaw = await fetchJson(`${FIREBASE_USER}/${encodeURIComponent(handle)}.json`);
  const profile = parseFirebaseUser(userRaw);
  if (!profile) throw new Error(`HN user ${handle} was not found`);
  const { hits, nbHits } = await fetchAlgoliaHistory(handle);
  const algoliaItems = hits.map(parseAlgoliaHit).filter(Boolean);
  const missing = missingSubmittedIds(
    profile.submitted,
    algoliaItems.map((it) => it.id)
  );
  const { recovered, unavailable } = await fetchMissingItems(missing);
  const items = mergeItems([algoliaItems, recovered]);
  const gap = {
    algoliaCount: algoliaItems.length,
    algoliaReported: nbHits,
    submittedCount: profile.submitted.length,
    recovered: recovered.length,
    unavailable,
  };
  try {
    localStorage.setItem(cacheKey(handle), serializeCache({ profile, items, gap }));
  } catch {
    // quota or private mode
  }
  return { profile, items, gap, fromCache: false };
}

function setStatus(text) {
  els.status.textContent = text || "";
}

function renderFounderChips() {
  const buttons = [`<button type="button" data-handle="" aria-pressed="${state.founder ? "false" : "true"}">All</button>`];
  for (const f of state.founders) {
    const on = state.founder.toLowerCase() === f.handle.toLowerCase();
    buttons.push(
      `<button type="button" data-handle="${escapeAttr(f.handle)}" aria-pressed="${on ? "true" : "false"}">${escapeAttr(f.name)}</button>`
    );
  }
  els.founders.innerHTML = buttons.join("");
}

function escapeAttr(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

function renderTypeChips() {
  for (const btn of els.types.querySelectorAll("button[data-type]")) {
    btn.setAttribute("aria-pressed", btn.dataset.type === state.type ? "true" : "false");
  }
}

function renderStats() {
  if (!state.founder) {
    const items = visibleItems();
    const all = filterItems(allItems(), { handle: "", type: "all", query: "" });
    const counts = countKinds(all);
    const range = activityRange(all);
    els.stats.hidden = all.length === 0;
    els.stats.innerHTML = all.length
      ? `<h2>All founders</h2>
         <dl>
           <dt>Stories</dt><dd>${counts.stories}</dd>
           <dt>Comments</dt><dd>${counts.comments}</dd>
           ${range.first != null ? `<dt>Activity</dt><dd>${formatDate(range.first)} – ${formatDate(range.last)}</dd>` : ""}
         </dl>`
      : "";
    return;
  }
  const rec = founderRecord(state.founder);
  const data = state.byHandle[state.founder] || {};
  const profile = data.profile;
  const items = data.items || [];
  const counts = countKinds(items);
  const range = activityRange(items);
  if (!profile && !rec) {
    els.stats.hidden = true;
    els.stats.innerHTML = "";
    return;
  }
  const name = rec ? rec.name : state.founder;
  const company = rec && rec.company ? rec.company : "";
  const note = rec && rec.note ? rec.note : "";
  const handle = profile ? profile.handle : state.founder;
  const gapText = describeGap(data.gap);
  els.stats.hidden = false;
  els.stats.innerHTML = `
    <h2>${escapeAttr(name)} <span class="who">(<a href="${hnUserUrl(handle)}">${escapeAttr("@" + handle)}</a>${company ? ", " + escapeAttr(company) : ""})</span></h2>
    ${note ? `<div>${escapeAttr(note)}</div>` : ""}
    <dl>
      <dt>Karma</dt><dd>${profile && profile.karma != null ? profile.karma.toLocaleString("en-US") : "—"}</dd>
      <dt>Account created</dt><dd>${profile && profile.created ? formatDate(profile.created) : "—"}</dd>
      <dt>Stories</dt><dd>${counts.stories}</dd>
      <dt>Comments</dt><dd>${counts.comments}</dd>
      <dt>First activity</dt><dd>${range.first ? formatDate(range.first) : "—"}</dd>
      <dt>Last activity</dt><dd>${range.last ? formatDate(range.last) : "—"}</dd>
    </dl>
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
  els.empty.hidden = slice.length > 0 || state.loading;
  els.more.hidden = items.length <= state.shown;
  els.more.textContent = `Show more (${items.length - state.shown} older)`;
  const noun = state.type === "posts" ? "posts" : state.type === "comments" ? "comments" : "items";
  els.count.textContent = state.loading && !items.length ? "" : `${items.length} ${noun}`;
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

async function loadAll({ bustCache } = {}) {
  state.loading = true;
  els.refresh.disabled = true;
  els.refresh.classList.add("spin");
  const pending = state.founders.map((f) => f.handle);
  setStatus(pending.length ? `Loading ${pending.map((h) => "@" + h).join(", ")}…` : "No founders in founders.json.");
  renderAll();
  const results = await Promise.allSettled(
    state.founders.map(async (f) => {
      const data = await loadFounder(f.handle, { bustCache });
      state.byHandle[f.handle] = data;
      renderStats();
      renderList();
      setStatus(`Loaded @${f.handle}…`);
      return f.handle;
    })
  );
  const errors = [];
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      const handle = state.founders[i].handle;
      errors.push(`@${handle}: ${r.reason && r.reason.message ? r.reason.message : "failed"}`);
      if (!state.byHandle[handle]) state.byHandle[handle] = { profile: null, items: [], gap: null, error: true };
    }
  });
  state.loading = false;
  els.refresh.disabled = false;
  els.refresh.classList.remove("spin");
  const total = allItems().length;
  const fromCache = state.founders.every((f) => (state.byHandle[f.handle] || {}).fromCache);
  let status = total ? `${total} item${total === 1 ? "" : "s"} loaded${fromCache ? " from cache" : ""}.` : "No items found.";
  if (errors.length) status += " " + errors.join(" ");
  setStatus(status);
  renderAll();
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
    // Algolia item endpoint as a fallback for text/title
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

function onFiltersChanged() {
  state.shown = PAGE_SIZE;
  writeHash();
  renderAll();
}

els.founders.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-handle]");
  if (!btn) return;
  state.founder = btn.dataset.handle || "";
  onFiltersChanged();
});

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

els.more.addEventListener("click", () => {
  state.shown += PAGE_SIZE;
  renderList();
});

els.refresh.addEventListener("click", () => loadAll({ bustCache: true }));

els.list.addEventListener("click", (e) => {
  const btn = e.target.closest("button.show-parent");
  if (!btn) return;
  showParent(btn);
});

window.addEventListener("hashchange", () => {
  applyHash();
  renderAll();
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
  await loadAll();
}

start();
