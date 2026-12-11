// node --test herdr/test/inbox-restate-fast.test.cjs
// #291: restatedSays looks only at the reports within RESTATE_MS before a line (sorted, binary search) and keeps its per-line decisions; the result must be
// the one the plain scan of every report gave. The reference below is that plain scan.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const I = require("../mods/inbox/inbox.cjs");

const FILL = new Set(["보고", "보고가", "보고를", "보고입니다", "리더", "리더가", "리더의", "왔습니다", "보냈습니다", "받았습니다", "올렸습니다", "했습니다", "입니다", "요청", "전달", "알림", "내용", "from"]);
const sq = (v) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase();
function refRestates(text, r, card) {
  const words = sq(I.unwrapTags(text)).split(/[\s.,:;!?()[\]{}"'`*_~>#|/\\<=·…—]+/).filter((w) => w.length >= 2);
  if (!words.length) return false;
  const stem = (w) => w.replace(/(으로|에서|에게|께서|은|는|이|가|을|를|의|에|도|로|과|와|요)$/, "");
  const extra = words.filter((w) => !FILL.has(w) && !card.includes(w) && !(stem(w).length >= 2 && card.includes(stem(w))));
  return extra.length <= 2 && extra.length * 4 <= words.length;
}
function refRestatedSays(reps, says, copy) {
  const formal = (r) => r?.it && r.it.kind !== "auto";
  const pidRep = new Map(), drop = new Set();
  const cands = (reps ?? []).filter(formal).map((c) => ({ c, ms: Number(c.ms) || 0 }));
  for (const [i, r] of copy) { const x = says[i]; if (x?.pid && formal(r)) pidRep.set(x.pid, r); }
  for (const [i, x] of (says ?? []).entries()) {
    if (!x || x.me) continue;
    const ms = Number(x.ms) || 0;
    let r = x.pid ? pidRep.get(x.pid) : null;
    if (!r) {
      const text = String(x.text ?? "");
      for (const k of cands) {
        const d = ms - k.ms;
        if (d < 0 || d > I.RESTATE_MS || !I.leadNames(k.c.leader).some((n) => text.includes(n)) || !text.includes(I.reportWord(k.c.it))) continue;
        if (!r || k.c.ms > r.ms) r = k.c;
      }
    }
    if (r && refRestates(x.text, r, I.restateCard(r))) drop.add(i);
  }
  return drop;
}

let seed = 1;
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const LEADS = ["lead-alpha", "lead-beta", "lead-gamma", "lead-ab"];
const KINDS = ["start", "decision", "verify", "done", "stop", "auto"];
const WORDS = ["빌드가", "테스트를", "결과는", "문서에서", "통과했고", "확인이", "필요합니다", "추천은", "그대로", "진행", "보고가", "왔습니다", "작업", "이슈로", "남겼습니다"];

function scenario(nRep, nSay) {
  const T0 = 1_700_000_000_000, R = I.RESTATE_MS;
  const reps = [];
  for (let i = 0; i < nRep; i++) {
    const kind = pick(KINDS), leader = pick(LEADS);
    const ms = T0 + Math.floor(rnd() * 6) * (R / 2) + (rnd() < 0.5 ? 0 : Math.floor(rnd() * 5)); // ties and exact window edges
    reps.push({ leader, ms, it: { kind, title: `[${leader}] ${pick(WORDS)}`, head: "", lead: pick(WORDS), body: Array.from({ length: 6 }, () => pick(WORDS)).join(" "), link: "", ts: String(ms) } });
  }
  const says = [];
  for (let i = 0; i < nSay; i++) {
    const rep = pick(reps);
    const kw = rnd() < 0.7 ? I.reportWord(rep.it) : pick(["완료", "결정 필요", "시작"]);
    const text = `${rnd() < 0.8 ? rep.leader : pick(LEADS)} ${kw} ${Array.from({ length: 2 + Math.floor(rnd() * 8) }, () => (rnd() < 0.8 ? pick(rep.it.body.split(" ")) : pick(WORDS))).join(" ")}`;
    const x = { ms: T0 + Math.floor(rnd() * 8) * (R / 2) + (rnd() < 0.3 ? R : 0) + (rnd() < 0.5 ? 0 : Math.floor(rnd() * 5)) - (rnd() < 0.2 ? 1 : 0), text }; // not sorted
    if (rnd() < 0.1) x.me = true;
    if (rnd() < 0.15) x.pid = `p${Math.floor(rnd() * 4)}`;
    if (rnd() < 0.05) x.ms = undefined;
    says.push(x);
  }
  const copy = new Map();
  for (let i = 0; i < says.length; i++) if (says[i].pid && rnd() < 0.5) copy.set(i, pick(reps));
  return { reps, says, copy };
}

test("restatedSays: the same set as the plain scan of every report, on randomized rooms (twice: the second call reads the memo)", () => {
  let dropped = 0, total = 0;
  for (let n = 0; n < 300; n++) {
    const { reps, says, copy } = scenario(1 + Math.floor(rnd() * 25), Math.floor(rnd() * 60));
    const want = [...refRestatedSays(reps, says, copy)].sort((a, b) => a - b);
    assert.deepEqual([...I.restatedSays(reps, says, copy)].sort((a, b) => a - b), want, `scenario ${n}`);
    assert.deepEqual([...I.restatedSays(reps, says, copy)].sort((a, b) => a - b), want, `scenario ${n} (memo)`);
    dropped += want.length; total += says.length;
  }
  assert.ok(dropped > 100 && dropped < total, `the scenarios must drop some lines and keep some (${dropped}/${total})`);
});

test("restatedSays: an item whose card changed is decided again (the memo is per card)", () => {
  const it = { kind: "done", title: "[lead-a] 완료", head: "", lead: "", body: "빌드 통과", link: "", ts: "1" };
  const r = { leader: "lead-a", ms: 1000, it };
  const line = { ms: 2000, text: "lead-a 완료 빌드 통과 문서 갱신 배포 준비 알림" };
  const first = I.restatedSays([r], [line], new Map()).size;
  it.body = "빌드 통과 문서 갱신 배포 준비 알림"; // the same object, a new card
  const second = I.restatedSays([r], [line], new Map()).size;
  assert.equal(first, 0);
  assert.equal(second, 1);
});

test("restatedSays: an odd (infinite) time falls back to the plain scan and still agrees", () => {
  const it = { kind: "done", title: "[lead-a] 완료", head: "", lead: "", body: "빌드 통과", link: "", ts: "1" };
  const reps = [{ leader: "lead-a", ms: 1000, it }, { leader: "lead-a", ms: Infinity, it: { ...it, body: "다른 내용" } }];
  const says = [{ ms: 2000, text: "lead-a 완료 빌드 통과" }, { ms: Infinity, text: "lead-a 완료 빌드 통과" }];
  assert.deepEqual([...I.restatedSays(reps, says, new Map())], [...refRestatedSays(reps, says, new Map())]);
});

test("roomBuildOk: the first timeline of a draw always goes, the rest only within the draw budget", () => {
  const NOW = 1_000_000_000_000;
  assert.equal(I.roomBuildOk(0, NOW - 500, NOW), true); // nothing built yet: always
  assert.equal(I.roomBuildOk(1, NOW - 10, NOW), true);
  assert.equal(I.roomBuildOk(1, NOW - I.DRAW_BUDGET_MS, NOW), false);
  assert.equal(I.roomBuildOk(3, NOW - 500, NOW), false);
  assert.equal(I.roomBuildOk(1, 0, NOW), true); // no draw open (a call outside render): no limit
});

const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const method = (name) => { const a = src.indexOf(`\n  ${name}(`); assert.ok(a > 0, name); return src.slice(a, src.indexOf("\n  }\n", a)); };

test("inboxThreads: leaves uncached channels for the next frame once the draw is over budget, also with the Inbox open", () => {
  const m = method("inboxThreads");
  assert.match(m, /budget = this\.mained && this\.nav\?\.section === "inbox" \? Infinity : INBOX_LAZY_ROOMS, lag = false, built = 0/);
  assert.match(m, /\(!\(budget > 0\) \|\| !roomBuildOk\(built, this\.rOpen, Date\.now\(\)\)\) && !\(this\.tlCache\.get\(id\) \?\? \[\]\)\.some/);
  assert.match(m, /budget--; built\+\+;/);
  assert.match(m, /lag = true;\s*\n\s*parts\.push\(this\.inRows\.get\(c\.id\) \?\? \[\]\)/); // the last rows stay, pinTick redraws
});

test("roomTl: a slow timeline build is named in diag (counts and the room id only)", () => {
  const m = method("roomTl");
  assert.match(m, /took >= TL_BUILD_LOG_MS/);
  assert.match(m, /this\.diag\(`timeline build: room=\$\{id\} says=\$\{says\?\.length \?\? 0\} reps=\$\{[^}]+\} \$\{took\}ms`\)/);
  assert.match(src, /const TL_BUILD_LOG_MS = 15;/);
});
