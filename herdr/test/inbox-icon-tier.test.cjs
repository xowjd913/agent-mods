// #263: every icon button uses one of three sizes (ICON_TIER): node --test herdr/test/inbox-icon-tier.test.cjs
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
const line = src.split("\n").find((l) => l.startsWith("const ICON_TIER = "));
const ICON_TIER = new Function(`${line}\nreturn ICON_TIER;`)();

test("아이콘 버튼 크기는 bar·row·chip 세 단계이고, 예전보다 크다", () => {
  assert.deepEqual(Object.keys(ICON_TIER), ["bar", "row", "chip"]);
  assert.ok(ICON_TIER.bar.box >= 30 && ICON_TIER.bar.size >= 18);
  assert.ok(ICON_TIER.row.box >= 26 && ICON_TIER.row.size >= 16);
  for (const k of Object.values(ICON_TIER)) assert.ok(k.size < k.box);
});

test("iconBtn 호출은 크기를 숫자로 넘기지 않고 tier로만 고른다", () => {
  const calls = src.split("\n").filter((l) => /this\.iconBtn\(/.test(l));
  assert.ok(calls.length > 10);
  for (const l of calls) assert.doesNotMatch(l, /\{\s*(box|size):/, l.trim());
  assert.match(src, /const k = ICON_TIER\[o\.tier\] \?\? ICON_TIER\.bar;/);
});

test("반응 단추는 글자(☺)가 아니라 smile 아이콘 버튼이다", () => {
  assert.match(src, /this\.iconBtn\(t, `rxo-\$\{id\}`, OWN\("smile"\)/);
  assert.ok(fs.existsSync(path.join(__dirname, "../mods/inbox/icons/smile.svg")));
});
