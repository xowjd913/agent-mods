// #219 (Inbox could not open: "interrupted"): timeline()'s <hc> copy pairing, roomLeaders(), threadsOf() and the pure inboxThreads() were made cheaper
// without changing any result. The reference is the module itself with those pieces put back as they were (OLD_CODE): on a large synthetic channel the
// results must be equal, and the new code must stay well inside a generous time budget. Also the Inbox's to-do filter (inboxSplit) and its liveness (inboxLive).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const I = require("../mods/inbox/inbox.cjs");

const FILE = path.join(__dirname, "../mods/inbox/inbox.cjs");
const CJS = fs.readFileSync(FILE, "utf8").replace(/\r\n/g, "\n");
const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const grabM = (a, b) => { const i = MAIN.indexOf(a), j = MAIN.indexOf(b, i + 1); assert.ok(i >= 0 && j > i, a); return MAIN.slice(i, j); };

// [the code now, the code before #219's speed-up]
const OLD_CODE = [
  [ // the <hc> copy pairing (hcCopyOf, #226 moved it out of timeline())
    "  const used = new Set();\n  const byLead = new Map(); // leader -> the indexes of its reports in `reps`, ascending (the scan order below, so a tie in time goes to the same report as a scan of all)\n  reps.forEach((p, k) => { const b = byLead.get(p.leader); if (b) b.push(k); else byLead.set(p.leader, [k]); });\n  for (const need of [2, 1]) for (const { x, i, from } of lines) {\n    if (copy.has(i)) continue;\n    let r = -1; // the nearest in time among the reports of that leader this line can be a copy of (two reports of one kind in a row: each line takes its own)\n    for (const k of byLead.get(from) ?? []) { const p = reps[k]; if (!used.has(k) && Math.abs(x.ms - p.ms) <= HC_REPORT_MS && hcMatch(x.text, p.it) >= need && (r < 0 || Math.abs(x.ms - p.ms) < Math.abs(x.ms - reps[r].ms))) r = k; }",
    "  const used = new Set();\n  for (const need of [2, 1]) for (const { x, i, from } of lines) {\n    if (copy.has(i)) continue;\n    let r = -1; // the nearest in time among the reports of that leader this line can be a copy of (two reports of one kind in a row: each line takes its own)\n    reps.forEach((p, k) => { if (!used.has(k) && p.leader === from && Math.abs(x.ms - p.ms) <= HC_REPORT_MS && hcMatch(x.text, p.it) >= need && (r < 0 || Math.abs(x.ms - p.ms) < Math.abs(x.ms - reps[r].ms))) r = k; });",
  ],
  [ // roomLeaders()
    "  const out = [];\n  const by = new Map(); // id -> its row in `out` (one lookup per entry, not a scan of the rows)\n  for (const e of entries ?? []) {\n    const id = entryLeader(e);\n    if (!id) continue;\n    const had = by.get(id);\n    if (had) had.waiting = had.waiting || Boolean(e.waiting);\n    else { const x = { id, label: String(label(id) ?? id), waiting: Boolean(e.waiting) }; by.set(id, x); out.push(x); }",
    "  const out = [];\n  for (const e of entries ?? []) {\n    const id = entryLeader(e);\n    if (!id) continue;\n    const had = out.find((x) => x.id === id);\n    if (had) had.waiting = had.waiting || Boolean(e.waiting);\n    else out.push({ id, label: String(label(id) ?? id), waiting: Boolean(e.waiting) });",
  ],
  [ // threadsOf()'s grouping
    "  list.sort((a, b) => (Number(a.ms) || 0) - (Number(b.ms) || 0));\n  // One pass puts each entry into the thread of every leader it belongs to (the same test as leaderEntries(list, lead), entries kept in order), instead of a\n  // scan of the whole list per leader: a channel with hundreds of reports and leaders made that quadratic.\n  const leads = roomLeaders(list).map((x) => x.id);\n  const bucket = new Map(leads.map((l) => [l, []]));\n  for (const e of list) {\n    const to = new Set();\n    const own = entryLeader(e);\n    if (own) to.add(own);\n    if (e?.who === \"me\") {\n      if (bucket.has(e.to)) to.add(e.to);\n      const tos = e.tos ?? [], fwd = e.fwd ?? [];\n      if (Array.isArray(tos) && Array.isArray(fwd)) {\n        for (const x of tos) if (bucket.has(x)) to.add(x);\n        for (const x of fwd) if (bucket.has(x?.to)) to.add(x.to);\n      } else for (const l of leads) if (tos.includes(l) || fwd.some((x) => x.to === l)) to.add(l); // not lists (old or hand-made records): the test exactly as leaderEntries makes it\n    } else if (e?.who === \"po\") {\n      if (bucket.has(e.to)) to.add(e.to);\n      if (bucket.has(e.about)) to.add(e.about);\n    }\n    for (const l of to) bucket.get(l)?.push(e);\n  }\n  const out = [];\n  for (const lead of leads) {\n    const items = bucket.get(lead);\n    const reports = items.filter((e) => entryLeader(e) === lead);\n    const since = Number(seen?.[lead]) || 0;\n    let last = 0;\n    for (const e of items) if (!e.wait) last = Math.max(last, Number(e.ms) || 0);\n    out.push({\n      lead, items, reports: reports.length, replies: Math.max(0, items.length - 1), last,",
    "  list.sort((a, b) => (Number(a.ms) || 0) - (Number(b.ms) || 0));\n  const out = [];\n  for (const lead of roomLeaders(list).map((x) => x.id)) {\n    const items = leaderEntries(list, lead);\n    const reports = items.filter((e) => entryLeader(e) === lead);\n    const since = Number(seen?.[lead]) || 0;\n    out.push({\n      lead, items, reports: reports.length, replies: Math.max(0, items.length - 1), last: Math.max(0, ...items.filter((e) => !e.wait).map((e) => Number(e.ms) || 0)),",
  ],
  [ // the pure inboxThreads()'s rows
    "    out.push(...inboxRowsOf(c, threadsOf(entries, (mine ?? []).filter((m) => m?.po === c.po), sn)));\n  }\n  return inboxOrder(out);",
    "    for (const th of threadsOf(entries, (mine ?? []).filter((m) => m?.po === c.po), sn)) {\n      const newest = [...th.items].reverse().find((e) => !e.wait);\n      if (!newest) continue;\n      out.push({ key: `${c.id}|${th.lead}`, channel: c.id, lead: th.lead, source: threadSource(newest, th.lead), ms: th.last, preview: threadPreview(newest), unread: th.unread, since: th.since, waiting: th.waiting, replies: th.replies });\n    }\n  }\n  return out.map((r, i) => ({ r, i })).sort((a, b) => b.r.ms - a.r.ms || a.i - b.i).map((x) => x.r);",
  ]
];
const OLD = (() => {
  let src = CJS;
  for (const [now, before] of OLD_CODE) {
    assert.equal(src.split(now).length, 2, `the current code changed: ${now.slice(0, 60)}`);
    src = src.replace(now, () => before);
  }
  const m = new Module(FILE, module);
  m.filename = FILE;
  m.paths = Module._nodeModulePaths(path.dirname(FILE));
  m._compile(src, FILE);
  return m.exports;
})();

// A seeded random source, so a failure repeats.
const rnd = (seed) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const iso = (ms) => new Date(ms).toISOString();
const KINDS = ["done", "decision", "verify", "start", "answered", "stop", "done", "resume"];
// A channel of `nLead` leaders (and a few Workers / Reviewers) with `per` items each, PO lines, <hc> copies of reports (exact, partial, misleading, two of
// one kind in a row, ties in time) and desk records addressed with to / tos / fwd, spread over the rooms A and B.
function fixture({ nLead = 40, per = 10, seed = 7 } = {}) {
  const r = rnd(seed), T0 = Date.UTC(2026, 10, 1);
  const names = [...Array.from({ length: nLead }, (_, i) => `lead-x${i}`), "worker-1", "reviewer-2", "lead-solo"];
  const sums = [], says = { A: [], B: [] }, mine = [];
  let t = T0;
  for (const [n, name] of names.entries()) {
    const room = n % 3 === 2 ? "B" : "A", items = [];
    for (let k = 0; k < per; k++) {
      t += Math.floor(r() * 90000) + 1000;
      const kind = KINDS[Math.floor(r() * KINDS.length)], title = `${name} 작업 ${k % 4}`;
      items.push({ ts: iso(t), ms: t, kind, title, text: `${title} 본문`, head: `머리 ${k}` });
      const copy = r();
      if (copy < 0.5) says[room].push({ ts: iso(t + 2000), ms: t + 2000, kind: "say", me: true, from: name, text: `[${name}] ${title} 본문` });
      else if (copy < 0.65) says[room].push({ ts: iso(t + 3000), ms: t + 3000, kind: "say", me: true, from: name, text: `작업 ${k % 4}` }); // only some words
      else if (copy < 0.75) says[room].push({ ts: iso(t), ms: t, kind: "say", me: true, from: name, text: `결정 필요 ${title}` }); // the kind line, same ms
      else if (copy < 0.8) says[room].push({ ts: iso(t + 400000), ms: t + 400000, kind: "say", me: true, from: name, text: `[${name}] ${title}` }); // too late
      if (r() < 0.3) says[room].push({ ts: iso(t + 5000), ms: t + 5000, kind: "say", text: `@${name} 확인했습니다`, ...(r() < 0.5 ? { to: name } : { about: name }) });
      if (r() < 0.25) {
        const other = names[Math.floor(r() * names.length)];
        const rec = { id: `${t}-${k}`, at: t + 7000, ts: iso(t + 7000), ms: t + 7000, text: `@${name} 다음 할 일 ${k}`, line: `@${name} 다음 할 일 ${k}`, po: room, kind: "chat", status: "sent", to: name };
        if (r() < 0.3) rec.tos = [name, other];
        if (r() < 0.2) rec.fwd = [{ to: other }];
        mine.push(rec);
        if (r() < 0.5) says[room].push({ ts: iso(t + 7100), ms: t + 7100, kind: "say", me: true, text: rec.text });
      }
    }
    sums.push({ leader: name, terminal: `t${n}`, po: room, items: items.slice().reverse(), ask: null, open: null, last: null });
  }
  for (let k = 0; k < 30; k++) { t += 1000; says.A.push({ ts: iso(t), ms: t, kind: "say", text: `PO 알림 ${k}`, ...(k % 7 === 0 ? { sid: `s${k}` } : {}) }); }
  const leaders = sums.map((s) => ({ s, owner: s.po }));
  const waits = { A: [{ leader: "lead-x0", ts: sums[0].items[0].ts, kind: "decision" }, { leader: "lead-x9", ts: "", kind: "verify" }], B: [] };
  return { sums, leaders, says, mine, waits, now: t + 60000 };
}

test("timeline / roomLeaders / threadsOf: 빨라진 코드의 결과는 옛 코드와 같다(합성 채널, 여러 씨앗)", () => {
  for (const seed of [1, 7, 42, 99]) {
    const f = fixture({ nLead: 30, per: 12, seed });
    for (const room of ["A", "B"]) {
      const tl = I.timeline(room, f.leaders, f.says[room], f.mine, f.waits[room], f.now);
      assert.deepEqual(tl, OLD.timeline(room, f.leaders, f.says[room], f.mine, f.waits[room], f.now), `timeline ${room} seed=${seed}`);
      assert.ok(tl.length > 100);
      assert.deepEqual(I.roomLeaders(tl, (id) => id.toUpperCase()), OLD.roomLeaders(tl, (id) => id.toUpperCase()));
      const own = f.mine.filter((m) => m.po === room);
      for (const seen of [{}, { "lead-x0": f.now - 600000, "lead-x3": f.now }]) assert.deepEqual(I.threadsOf(tl, own, seen), OLD.threadsOf(tl, own, seen), `threadsOf ${room} seed=${seed}`);
    }
  }
});

test("threadsOf: tos / fwd 가 목록이 아닌 옛 기록도 옛 코드와 같게 묶는다", () => {
  const rep = (lead, ms) => ({ key: `l|${lead}|${ms}`, who: `l:${lead}`, ms, leader: lead, it: { kind: "done", ms, title: lead } });
  const list = [rep("lead-a", 10), rep("lead-b", 20), { key: "me|30", who: "me", ms: 30, text: "x", to: "", tos: "lead-a lead-b", fwd: [] }, { key: "me|40", who: "me", ms: 40, text: "y", to: "", tos: [], fwd: [{ to: "lead-b" }] }, { key: "po|50", who: "po", ms: 50, text: "z", to: "lead-a", about: "lead-a" }];
  assert.deepEqual(I.threadsOf(list), OLD.threadsOf(list));
});

test("inboxThreads: 옛 코드와 같은 줄을 같은 순서로 낸다(합성 채널)", () => {
  const f = fixture({ nLead: 40, per: 10, seed: 5 });
  const ch = [{ id: "c1", po: "A" }, { id: "c2", po: "B" }, { id: "c3", po: "" }];
  const tseen = { "A|lead-x0": f.now - 900000, "B|lead-x2": f.now };
  const a = I.inboxThreads(ch, f.leaders, f.says, f.mine, tseen, { A: f.now - 3000000 }, f.now, f.waits);
  assert.deepEqual(a, OLD.inboxThreads(ch, f.leaders, f.says, f.mine, tseen, { A: f.now - 3000000 }, f.now, f.waits));
  assert.ok(a.length > 30);
  // the rows the UI builds from a channel's threads (inboxRowsOf over threadsOf, inboxOrder) are the same rows
  const per = ch.filter((c) => c.po).flatMap((c) => {
    const tl = I.timeline(c.po, f.leaders, f.says[c.po], f.mine, f.waits[c.po], f.now);
    const sn = {};
    for (const l of I.roomLeaders(tl)) sn[l.id] = Number(tseen[`${c.po}|${l.id}`] ?? ({ A: f.now - 3000000 })[c.po]) || 0;
    return I.inboxRowsOf(c, I.threadsOf(tl, f.mine.filter((m) => m.po === c.po), sn)); // with the session dividers left in, as the channel view passes them
  });
  assert.deepEqual(I.inboxOrder(per), a);
});

test("inboxThreads: 큰 합성 데이터(리더 150명 × 글 40개)도 넉넉한 시간 안에 끝난다", () => {
  const f = fixture({ nLead: 150, per: 40, seed: 11 });
  const ch = [{ id: "c1", po: "A" }, { id: "c2", po: "B" }];
  const t0 = process.hrtime.bigint();
  const rows = I.inboxThreads(ch, f.leaders, f.says, f.mine, {}, {}, f.now, f.waits);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(rows.length >= 150);
  assert.ok(ms < 3000, `inboxThreads took ${ms.toFixed(0)}ms`); // about 100 ms here; the quadratic code took several times that
});

const row = (key, ms, extra = {}) => { const [channel, lead] = key.split("|"); return { key, channel, lead, source: "thread", ms, preview: "p", unread: 0, waiting: "", replies: 0, ...extra }; };

test("inboxSplit: 기본 줄은 나를 기다리는 리더 먼저, 그다음 살아 있는 리더(최근 활동 순); 워커·리뷰어는 줄이 없다", () => {
  const rows = I.inboxOrder([
    row("c1|lead-a", 50), row("c1|lead-b", 40, { waiting: "verify" }), row("c2|lead-c", 60), row("c1|worker-1", 99, { waiting: "decision" }),
    row("c2|lead-d", 30, { waiting: "decision" }), row("c1|reviewer-2", 98), row("c2|lead-e", 10), row("c1|lead-f", 70),
  ]);
  const s = I.inboxSplit(rows, new Set(["c1|lead-a", "c2|lead-c", "c1|worker-1", "c1|reviewer-2"]));
  assert.deepEqual(s.rows.map((r) => r.key), ["c1|lead-b", "c2|lead-d", "c2|lead-c", "c1|lead-a"]);
  assert.deepEqual(s.past.map((r) => r.key), ["c1|lead-f", "c2|lead-e"]); // finished leaders, newest first; Workers / Reviewers nowhere
  assert.deepEqual(I.inboxSplit(rows, ["c1|lead-a"]).rows.map((r) => r.key), ["c1|lead-b", "c2|lead-d", "c1|lead-a"]); // a list works too
  assert.deepEqual(I.inboxSplit([], new Set()), { rows: [], past: [] });
  assert.deepEqual(I.inboxSplit(null, null), { rows: [], past: [] });
});

test("inboxSplit: 지난 스레드는 최근 것 20개까지만", () => {
  const rows = I.inboxOrder(Array.from({ length: 35 }, (_, i) => row(`c1|lead-p${i}`, 1000 + i)));
  const s = I.inboxSplit(rows, new Set());
  assert.equal(I.INBOX_PAST_MAX, 20);
  assert.equal(s.rows.length, 0);
  assert.equal(s.past.length, 20);
  assert.equal(s.past[0].key, "c1|lead-p34");
  assert.equal(s.past[19].key, "c1|lead-p15");
  assert.equal(I.inboxSplit(rows, new Set(), 3).past.length, 3);
});

test("inboxLive: 에이전트 구역(channelLeaders)과 같은 리더를 살아 있다고 본다", () => {
  const term = (name, address, po, extra = {}) => ({ name, address, labels: { "herdr.po": po }, ...extra });
  const terms = [
    { name: "po-a", address: "pa", labels: { "herdr.role": "po" } }, { name: "po-b", address: "pb", labels: { "herdr.role": "po" } },
    term("lead-a", "ta", "po-a"), term("lead-b", "tb", "po-b"), term("worker-1", "tw", "po-a"), term("lead-c", "tc", ""), term("lead-d", "td", "po-old"),
  ];
  const sums = [{ leader: "lead-c", terminal: "tc", po: "po-a", items: [] }, { leader: "x", terminal: "td", po: "po-b", items: [] }];
  const channels = [{ id: "c1", po: "po-a" }, { id: "c2", po: "po-b" }, { id: "c3", po: "" }, { id: "c4", po: "po-new" }];
  for (const alias of [null, { "po-old": "po-new" }, { "po-b": "po-a" }]) {
    const want = new Set(channels.flatMap((c) => I.channelLeaders(c, terms, sums, {}, alias).map((a) => `${c.id}|${a.id}`)));
    assert.deepEqual([...I.inboxLive(channels, terms, sums, alias)].sort(), [...want].sort(), JSON.stringify(alias));
  }
  assert.ok(!I.inboxLive(channels, terms, sums).has("c1|worker-1"));
});

test("UI: 받은함은 기본 줄 + '지난 스레드' 접기를 그리고 머리 수와 받은함 알약은 기본 줄만 센다", () => {
  const it = grabM("  inboxThreads(v) {", "  // Is the window wide enough");
  assert.match(it, /this\.roomTl\(id, leaders, /); // the per-room caches the channel view also uses
  assert.match(it, /this\.roomThreads\(id, memo\.key, /);
  assert.match(it, /inboxLive\(chans, v\.terms, sums, alias\)/);
  assert.match(it, /inboxSplit\(inboxOrder\(parts\.flat\(\)\), live\)/);
  assert.doesNotMatch(it, /this\.dataGen/); // no rebuild on a change anywhere
  const iv = grabM("  inboxView(t, v, cx) {", "  // The UI mode's whole screen");
  assert.match(iv, /const all = this\.inboxThreads\(v\)/);
  assert.match(iv, /const rows = inboxFilter\(all\.rows, fk\), past = inboxFilter\(all\.past, fk\)/); // #226
  assert.match(iv, /지난 스레드 \$\{past\.length\}개/);
  assert.match(iv, /this\.inPast = !this\.inPast/); // the toggle really closes it, also while the opened thread is a past one
  assert.match(iv, /if \(on && this\.inPastAuto !== on && past\.some\(\(r\) => r\.key === on\)\) \{ this\.inPast = true; this\.inPastAuto = on; \}/); // opened by itself once per thread
  assert.match(iv, /const pastOpen = this\.inPast;/);
  assert.match(iv, /rows\.length \? `스레드 \$\{rows\.length\}개` : ""/);
  assert.match(iv, /past\.length > 0 && pastOpen, \(el\) => el\.children\(past\.map\(\(r\) => item\(r, true\)\)\)/);
  assert.match(MAIN, /this\.inPast = false;/); // closed by default
  const nf = grabM("  navFacts(v) {", "  navBadges(t, st) {");
  assert.match(nf, /const inbox = this\.inboxThreads\(v\)/);
  assert.equal(MAIN.split("f.inbox.unread > 0 ? this.navPill(t, String(f.inbox.unread), t.working)").length, 3); // the wide and the narrow sidebar
  assert.doesNotMatch(MAIN, /f\.total\.unread/);
});

test("UI: 방의 타임라인과 스레드는 방마다 그 방이 읽는 것의 판(version)으로 기억한다", () => {
  const ds = grabM("  dataSig(d, shown) {", "  roomVer(id, leaders, alias, solo) {");
  assert.match(ds, /const same = old && old\.str === str;/);
  assert.match(ds, /const ver = same \? old\.ver : \+\+this\.verSeq;/);
  assert.match(ds, /this\.vers\.set\(obj, ver\)/);
  const rv = grabM("  roomVer(id, leaders, alias, solo) {", "  roomTl(");
  assert.match(rv, /if \(solo\) return `g\$\{this\.dataGen\}`/);
  assert.match(rv, /this\.vers\.get\(o\) \?\? `g\$\{this\.dataGen\}`/);
  const rt = grabM("  roomTl(id, leaders, says, mineIn, wl, now, alias, solo) {", "  roomThreads(");
  assert.match(rt, /tlMemoKey\(this\.roomVer\(id, leaders, alias, solo\), id, /);
  assert.match(rt, /this\.tlCache\.set\(id, \[memo, \.\.\.list\]\.slice\(0, 2\)\)/);
  const vw = grabM("  view() {", "  markSeen() {");
  assert.match(vw, /const memo = this\.tlMemo = this\.roomTl\(id, leaders, says\(id\), mineIn, waits\(id\), now, alias, solo\);\s*return tlRetime\(memo\.out, now\);/);
});

// ---- the Inbox method (main.js) run over a fake desk: once per frame, a lazy build while the Inbox is not shown, retimed only on a rebuild
const method = (head, end, names, vals) => {
  const src = grabM(head, end).replace(/^ {2}(\w+)\(/, "function $1(");
  return new Function(...names, `return ${src}`)(...vals);
};
const count = { tl: 0, retime: 0 };
const G = {
  timeline: (...a) => { count.tl++; return I.timeline(...a); },
  tlRetime: (...a) => { count.retime++; return I.tlRetime(...a); },
  tlMemoKey: I.tlMemoKey, threadsOf: I.threadsOf, roomLeaders: I.roomLeaders, inboxRowsOf: I.inboxRowsOf, inboxMentionsOf: I.inboxMentionsOf, inboxMentions: I.inboxMentions, inboxSearchOf: I.inboxSearchOf, inboxLive: I.inboxLive, inboxSplit: I.inboxSplit, inboxOrder: I.inboxOrder,
  shared: () => ({}), THREAD_SEEN_KEY: "ts", SEEN_KEY: "s", INBOX_LAZY_ROOMS: 1, roomBuildOk: I.roomBuildOk, TL_BUILD_LOG_MS: 15,
};
const GN = Object.keys(G), GV = Object.values(G);
const M = {
  roomVer: method("  roomVer(id, leaders, alias, solo) {", "  // A room's timeline, kept per room", GN, GV),
  roomTl: method("  roomTl(id, leaders, says, mineIn, wl, now, alias, solo) {", "  // roomTl's cache key", GN, GV),
  roomTlKey: method("  roomTlKey(id, leaders, mineIn, wl, now, alias, solo) {", "  // A room's threads", GN, GV),
  roomThreads: method("  roomThreads(id, tlKey, entries, mineIn, sn) {", "\n  // #226: a room's message threads", GN, GV),
  inboxThreads: method("  inboxThreads(v) {", "  // Is the window wide enough", GN, GV),
};
const inDesk = (f, chans, section) => ({ ...M, tlCache: new Map(), thCache: new Map(), vers: new WeakMap(), partVer: new Map(), dataGen: 1, data: { leaders: f.sums, po: {} },
  mained: true, nav: { section }, diag: () => {}, inMemo: null, inFrame: null, inRows: new Map(), dirty: false, chCur: () => ({ rows: chans }) });
const inView = (f) => ({ solo: false, terms: [], inb: { leaders: f.leaders, all: [], alias: {}, mineIn: f.mine, poData: f.says } });
const zero = () => { count.tl = 0; count.retime = 0; };

test("받은함 메서드: 한 프레임(같은 view)에는 한 번만 만들고, 바뀐 것 없는 다음 프레임은 다시 만들지도 다시 맞추지도 않는다", () => {
  const f = fixture({ nLead: 12, per: 6, seed: 3 }), chans = [{ id: "c1", po: "A" }, { id: "c2", po: "B" }];
  const d = inDesk(f, chans, "inbox"), v = inView(f);
  zero();
  const a = d.inboxThreads(v);
  assert.equal(count.tl, 2);
  assert.equal(count.retime, 2); // the threads were built: the timeline was retimed for them
  assert.equal(d.inboxThreads(v), a); // the pill and the Inbox view of one frame
  assert.equal(count.tl, 2);
  zero();
  const b = d.inboxThreads(inView(f)); // the next frame, nothing changed
  assert.equal(b, a);
  assert.deepEqual(count, { tl: 0, retime: 0 }); // a cache hit is not retimed
  assert.equal(d.dirty, false);
});

test("받은함 메서드: 받은함이 안 보일 때는 한 프레임에 채널 하나만 만들고 나머지는 다음 프레임들이 채운다(결과는 같다)", () => {
  const f = fixture({ nLead: 12, per: 6, seed: 4 }), chans = [{ id: "c1", po: "A" }, { id: "c2", po: "B" }, { id: "c3", po: "C" }];
  f.says.C = [];
  const open = inDesk(f, chans, "inbox").inboxThreads(inView(f));
  const d = inDesk(f, chans, "agents");
  zero();
  d.inboxThreads(inView(f));
  assert.equal(count.tl, 1);
  assert.equal(d.dirty, true); // pinTick draws again
  d.dirty = false;
  d.inboxThreads(inView(f));
  assert.equal(count.tl, 2);
  d.dirty = false;
  const last = d.inboxThreads(inView(f));
  assert.equal(count.tl, 3);
  assert.equal(d.dirty, false); // all built: no more redraws asked
  assert.deepEqual(last, open);
  zero();
  d.inboxThreads(inView(f));
  assert.equal(count.tl, 0);
});

test("받은함 메서드: PO 방 하나를 두 채널이 함께 써도 줄이 프레임마다 바뀌지 않는다", () => {
  const f = fixture({ nLead: 8, per: 5, seed: 6 }), chans = [{ id: "c1", po: "A", name: "하나" }, { id: "c2", po: "A", name: "둘" }];
  const d = inDesk(f, chans, "inbox");
  const a = d.inboxThreads(inView(f));
  zero();
  const b = d.inboxThreads(inView(f));
  assert.equal(b, a); // the memo holds: each channel keeps its own rows on the shared threads entry
  assert.deepEqual(count, { tl: 0, retime: 0 });
  assert.ok(a.rows.concat(a.past).some((r) => r.channel === "c1") && a.rows.concat(a.past).some((r) => r.channel === "c2"));
});

test("받은함 메서드(#291): 그리기가 예산을 넘겼으면 받은함이 열려 있어도 새 채널은 프레임당 하나씩, 나머지는 직전 줄로 두고 다시 그리기를 부탁한다", () => {
  const f = fixture({ nLead: 12, per: 6, seed: 5 }), chans = [{ id: "c1", po: "A" }, { id: "c2", po: "B" }, { id: "c3", po: "C" }];
  f.says.C = [];
  const want = inDesk(f, chans, "inbox").inboxThreads(inView(f)); // no draw open: everything at once
  const d = inDesk(f, chans, "inbox");
  const late = () => { d.rOpen = Date.now() - 1000; }; // this draw is long past DRAW_BUDGET_MS
  zero(); late();
  d.inboxThreads(inView(f));
  assert.equal(count.tl, 1); // the first uncached one always goes
  assert.equal(d.dirty, true);
  d.dirty = false; late();
  d.inboxThreads(inView(f));
  assert.equal(count.tl, 2); // a hit costs nothing and is not limited; one more is built
  d.dirty = false; late();
  const last = d.inboxThreads(inView(f));
  assert.equal(count.tl, 3);
  assert.equal(d.dirty, false);
  assert.deepEqual(last, want);
  zero(); late();
  d.inboxThreads(inView(f));
  assert.equal(count.tl, 0); // all cached: nothing built, nothing limited
});
