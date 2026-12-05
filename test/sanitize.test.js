import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeHnHtml, escapeText, escapeTextPreserveEntities } from "../lib.js";

test("passes through plain text", () => {
  assert.equal(sanitizeHnHtml("Hello world"), "Hello world");
});

test("escapes stray tags that are not HTML", () => {
  assert.equal(sanitizeHnHtml("3 < 4 and 5 > 1"), "3 &lt; 4 and 5 &gt; 1");
});

test("allows a small set of HN tags", () => {
  const html = "Hello <i>there</i><p>next <b>para</b> and <code>x</code>";
  assert.equal(sanitizeHnHtml(html), "Hello <i>there</i><p>next <b>para</b> and <code>x</code></p>");
});

test("closes unclosed tags", () => {
  assert.equal(sanitizeHnHtml("<i>oops"), "<i>oops</i>");
});

test("strips script tags and their content", () => {
  const out = sanitizeHnHtml('safe<script>alert(1)</script>text');
  assert.equal(out, "safetext");
  assert.doesNotMatch(out, /alert/);
});

test("strips onerror and other attributes", () => {
  const out = sanitizeHnHtml('<p onclick="alert(1)" class="x">hi</p>');
  assert.equal(out, "<p>hi</p>");
});

test("allows http and https links and adds rel", () => {
  const out = sanitizeHnHtml('<a href="https://example.com/a">ex</a>');
  assert.equal(
    out,
    '<a href="https://example.com/a" rel="nofollow noopener noreferrer" target="_blank">ex</a>'
  );
});

test("allows mailto links", () => {
  const out = sanitizeHnHtml('<a href="mailto:pc@example.com">mail</a>');
  assert.match(out, /^<a href="mailto:pc@example.com"/);
  assert.match(out, />mail<\/a>$/);
});

test("drops javascript and data URLs", () => {
  assert.equal(sanitizeHnHtml('<a href="javascript:alert(1)">x</a>'), "x");
  assert.equal(sanitizeHnHtml('<a href="JAVASCRIPT:alert(1)">x</a>'), "x");
  assert.equal(sanitizeHnHtml('<a href="data:text/html,hi">x</a>'), "x");
  assert.equal(sanitizeHnHtml('<a href="vbscript:foo">x</a>'), "x");
});

test("drops relative and protocol-relative hrefs", () => {
  assert.equal(sanitizeHnHtml('<a href="/item?id=1">x</a>'), "x");
  assert.equal(sanitizeHnHtml('<a href="//evil.example">x</a>'), "x");
});

test("strips unknown tags but keeps their text", () => {
  assert.equal(sanitizeHnHtml("<div>hello <span>there</span></div>"), "hello there");
});

test("strips HTML comments", () => {
  assert.equal(sanitizeHnHtml("a<!-- hidden <script>alert(1)</script> -->b"), "ab");
});

test("preserves existing entities in HN text", () => {
  const out = sanitizeHnHtml("we&#x27;ve seen this");
  assert.equal(out, "we&#x27;ve seen this");
});

test("does not turn encoded tags into real tags", () => {
  const out = sanitizeHnHtml("a &lt;script&gt;alert(1)&lt;/script&gt; b");
  assert.equal(out, "a &lt;script&gt;alert(1)&lt;/script&gt; b");
});

test("handles empty and null input", () => {
  assert.equal(sanitizeHnHtml(""), "");
  assert.equal(sanitizeHnHtml(null), "");
  assert.equal(sanitizeHnHtml(undefined), "");
});

test("escapeText encodes markup", () => {
  assert.equal(escapeText('<img src=x onerror="y">'), "&lt;img src=x onerror=&quot;y&quot;&gt;");
});

test("escapeTextPreserveEntities leaves well-formed entities", () => {
  assert.equal(escapeTextPreserveEntities("a &amp; b & c"), "a &amp; b &amp; c");
});

test("strips style tags and content", () => {
  assert.equal(sanitizeHnHtml("x<style>body{background:url(javascript:1)}</style>y"), "xy");
});
