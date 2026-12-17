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
