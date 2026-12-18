"use strict";
// The phone rebuilds meta field by field (onDesk): a field the bridge sends but onDesk does not copy never reaches derive() or the views.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const APP = fs.readFileSync(path.join(__dirname, "../pwa/app.js"), "utf8");
const BRIDGE = fs.readFileSync(path.join(__dirname, "../bridge/bridge.cjs"), "utf8");

test("phone meta: every meta field the app reads is copied in onDesk, and the bridge sends it", () => {
  const start = APP.indexOf('else if (m?.t === "meta") {'), end = APP.indexOf('else if (m?.t === "live")', start);
  const copy = APP.slice(start, end);
  const read = new Set([...APP.matchAll(/\b(?:A|d)\.meta\??\.(\w+)/g)].map((m) => m[1]));
  for (const k of read) assert.match(copy, new RegExp(`\\b${k}\\b`), `onDesk drops meta.${k}`);
  const sent = BRIDGE.slice(BRIDGE.indexOf('send({ t: "meta"'), BRIDGE.indexOf("}, false);", BRIDGE.indexOf('send({ t: "meta"')));
  for (const k of ["gone", "preset", "strip", "hubOf", "repos", "answerLine"]) { assert.match(sent, new RegExp(`\\b${k}\\b`), `bridge does not send ${k}`); assert.ok(read.has(k), `app never reads ${k}`); }
});

test("phone build stamp: APP_VERSION is the service worker's cache name", () => {
  const sw = fs.readFileSync(path.join(__dirname, "../pwa/sw.js"), "utf8");
  assert.equal(/const APP_VERSION = "([^"]+)"/.exec(APP)?.[1], /const CACHE = "([^"]+)"/.exec(sw)?.[1]);
});

test("#489 a new service worker never reloads a page that already runs its version (no second splash); an older page reloads once", async () => {
  const { swReloadNeeded } = await import(require("url").pathToFileURL(path.join(__dirname, "../pwa/chat.js")).href);
  const V = "herdr-remote-v84";
  assert.equal(swReloadNeeded(V, { t: "sw", v: V }), false); // the usual update: the page loaded the new files from the network
  assert.equal(swReloadNeeded(V, { t: "sw", v: "herdr-remote-v85" }), true); // opened from an old cache
  assert.equal(swReloadNeeded(V, { t: "sw", v: "herdr-remote-v85" }, "herdr-remote-v85"), false); // once per version: no reload loop
  for (const m of [null, {}, { t: "open", v: "x" }, { t: "sw" }, { t: "sw", v: "" }, { t: "sw", v: 5 }]) assert.equal(swReloadNeeded(V, m), false, JSON.stringify(m));
  const sw = fs.readFileSync(path.join(__dirname, "../pwa/sw.js"), "utf8"), app = fs.readFileSync(path.join(__dirname, "../pwa/app.js"), "utf8");
  assert.match(sw, /clients\.claim\(\)\)\.then\(\(\) => self\.clients\.matchAll\([^)]*\)\)\.then\(\(all\) => all\.forEach\(\(c\) => c\.postMessage\(\{ t: "sw", v: CACHE \}\)\)\)/);
  assert.doesNotMatch(app, /controllerchange/); // the unconditional reload on every controller change was the second intro
  assert.match(app, /swReloadNeeded\(APP_VERSION, e\.data, swDone\(\)\)/);
});
