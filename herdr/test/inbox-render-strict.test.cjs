// #226: main.js drawn for real on a strict fake of the UI runtime. The runtime treats elements as single-use values: once an element is
// given to a parent (child / children / any method that takes an element) it is consumed, and any later call on it throws
// "element `v_flex` was already added to a parent; elements are single-use values". The other render tests use one loose Proxy for
// every element, so a parent built with `card.child(box)` and then filled with `box.child(...)` passed there and broke every report card
// in the installed app (a channel room and a thread opened from 받은함 drew nothing).
// The fixture is a copy of a real herdr-mods channel: one leader log (lead-agent-templates: start, decision with options, auto, answered,
// verify) and the channel's PO log (neutral lines written for the test), read by the real collector (inbox.cjs) through load().
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const MAIN = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
// #241: the real spacelist.js (an ES module with no imports) for the main.js loaders below: its exports turned into one object
const SPACELIST = (() => {
  const s = fs.readFileSync(path.join(__dirname, "../mods/inbox/spacelist.js"), "utf8");
  const names = [...s.matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]);
  return new Function(`"use strict";\n${s.replace(/^export /gm, "")}\nreturn { ${names.join(", ")} };`)();
})();
// #242: the real agenttree.js (an ES module with no imports), loaded the same way
const AGENTTREE = (() => {
  const s = fs.readFileSync(path.join(__dirname, "../mods/inbox/agenttree.js"), "utf8");
  const names = [...s.matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]);
  return new Function(`"use strict";\n${s.replace(/^export /gm, "")}\nreturn { ${names.join(", ")} };`)();
})();
const ROOT = path.join(__dirname, ".."); // appHome(): HELPER() = <ROOT>/mods/inbox/inbox.cjs
const FIX = path.join(__dirname, "fixtures/render-herdr-mods");
// The collector runs sealed off from this PC: an empty HOME (no ~/.herdr-inbox, no ~/.claude) and the fixture's own profile (preset "po", the
// PO team the fixture was copied from). Without them the profile followed the PC: no ~/.claude/skills/leader/herdr-team.sh (a CI runner) picked
// the "none" preset, so no lead-* agent and no PO room was read and every test below failed on CI only.
const os = require("node:os");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-render-home-"));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
const HELPER_JS = path.resolve(ROOT, "mods/inbox/inbox.cjs"); // main.js builds `${appHome()}/mods/inbox/inbox.cjs`: compared resolved, so `\` on Windows matches

// ---- the strict element fake
const STATE = new WeakMap(); // element proxy -> {tag, added}
const single = (tag) => new Error(`element \`${tag}\` was already added to a parent; elements are single-use values`);
function adopt(a) {
  if (Array.isArray(a)) { a.forEach(adopt); return; }
  const st = a && (typeof a === "object" || typeof a === "function") ? STATE.get(a) : null;
  if (!st) return;
  if (st.added) throw single(st.tag);
  st.added = true;
}
const HELD = new Set(["on_key_down", "track_focus", "on_mouse_down_out"]);
function el(tag, log) {
  const st = { tag, added: false };
  log.push(st);
  const p = new Proxy(function () {}, {
    get(_t, k) {
      if (k === Symbol.toPrimitive) return () => `[${tag}]`;
      if (k === "then") return undefined;
      return (...args) => {
        if (st.added) throw single(tag);
        if (k === "when") return args[0] ? args[1](p) : p; // the callback gets this element and returns it (or a chain from it)
        if (k === "child" && typeof args[0] === "string") (st.texts ??= []).push(args[0]); // the plain text children, for tests that read what was drawn
        if (k === "id") st.id = String(args[0]);
        if (HELD.has(k)) st[k] = args[0]; // #233: the keyboard hooks, for tests that call them as the runtime would
        if ((k === "on_mouse_down" || k === "on_mouse_up") && typeof args[0] === "string") (st.mouse ??= {})[`${k}:${args[0]}`] = args[1]; // #243: the row's mouse handlers
        if (k === "on_mouse_move") (st.mouse ??= {}).move = args[0];
        if (k === "on_click") st.click = args[0]; // #243: a button's click, for tests that press it
        args.forEach(adopt);
        return p;
      };
    },
  });
  STATE.set(p, st);
  return p;
}
const loose = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => "" : k === "then" ? undefined : loose), apply: () => loose, construct: () => loose });

// the live terminals: the channel's PO and its leader (the hub labels the collector and poList read)
const TERMS = [
  { name: "po-herdr-mods", address: "1:po", title: "PO · herdr-mods", labels: { role: "po", po: "herdr-mods" }, status: "idle", where: "herdr-mods / PO · herdr-mods" },
  { name: "lead-agent-templates", address: "t1kn", parent: "1:po", title: "lead-agent-templates", labels: { role: "leader" }, status: "idle" },
];
// the same, with the leader waiting on the person (its last report, a 검증 요청, stays a card in the room and in the thread)
const WAITING = [
  TERMS[0],
  { ...TERMS[1], labels: { role: "leader", wait: "verify" } },
];
const execCut = { n: null }; // #226: when set, the collector's stdout reaches load() cut to this many characters (as an exec past its output cap)
const execDir = { dir: null }; // #226: when set, the collector reads this inbox folder instead of the fixture (the real-size perf test)
// #233: when set, layout() returns this tree (the terminal area of the UI-mode layout), and the text box states (TextareaState.new) are live
// boxes whose listeners fire (liveBox) instead of the loose stand-in
const host = { layout: null, live: false, runs: null, spaces: null, git: null, panes: null, agents: null, machines: null, overlays: null }; // runs / overlays: when an array, every run(...) / openOverlay(...) call is pushed to it
const liveCx = new Proxy({}, { get: () => () => {} });
function liveBox(value = "") {
  const on = {};
  const s = { v: String(value ?? "") };
  const fire = (ev) => (on[ev] ?? []).slice().forEach((f) => f({}, liveCx));
  const own = {
    on: (ev, fn) => { (on[ev] ??= []).push(fn); }, fire, value: () => s.v, content: () => s.v,
    set_value: (x) => { s.v = typeof x === "string" ? x : String(x?.text ?? ""); fire("change"); }, // the widget reports its own change at once
    type: (x) => { s.v = x; fire("change"); }, // the person typing
  };
  return new Proxy(own, { get: (o, k) => (k in o ? o[k] : k === "then" ? undefined : () => undefined) });
}
function loadInbox(log, mode, terms = TERMS) {
  const store = new Map();
  const mk = (tag) => () => el(tag, log);
  const factory = (tag) => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : () => el(tag, log)), apply: () => el(tag, log) });
  class View {}
  const exec = (cmd, args, opts) => {
    if (cmd === "node" && typeof args?.[0] === "string" && path.resolve(args[0]) === HELPER_JS) {
      const env = { ...process.env, HOME, USERPROFILE: HOME, HERDR_INBOX_DIR: execDir.dir ?? FIX, HERDR_INBOX_PROFILE: path.join(FIX, "profile.json") };
      const stdout = execFileSync("node", args, { env, encoding: "utf8", maxBuffer: 64 << 20 });
      return Promise.resolve({ code: 0, stdout: execCut.n == null ? stdout : stdout.slice(0, execCut.n), stderr: "" }); // execCut: a stdout cut short (#226)
    }
    if (cmd === "git" && host.git) return host.git(args, opts); // #241: the 스페이스 rows' ahead/behind read
    if (cmd === "osascript" && host.osa) return host.osa(args); // #362: the folder picker / the close question
    return Promise.resolve({ code: 1, stdout: "", stderr: "not in the test" });
  };
  const mods = {
    "gpui-kit": { View, div: mk("div"), svg: mk("svg"), image: mk("image") },
    "./spacelist.js": SPACELIST,
    "./agenttree.js": AGENTTREE,
    "./spotifycard.js": { SpotifyCard: class {}, spotifyStyle: {} },
    "./newspace.js": { newSpaceArgs: () => null, reopenSpaceArgs: () => null, withAccount: (a) => a, PICK_FOLDER: [] },
    "gpui-base": { v_flex: mk("v_flex"), h_flex: mk("h_flex"), TextView: factory("TextView"), Input: factory("Input"), Textarea: factory("Textarea"), InputState: loose, TextareaState: host.live ? { new: (o) => liveBox(o?.value) } : loose, ScrollHandle: loose },
    herdr: {
      settings: () => ({}), theme: () => ({}), exec, appHome: () => ROOT, checking: () => false, window: () => ({ platform: "macos" }), run: (...a) => { host.runs?.push(a); if (host.runThrow?.(a)) throw new Error("boom"); return loose(...a); }, hc: () => Promise.resolve({}), layout: () => host.layout, layouts: () => [],
      terminals: () => terms, panes: () => host.panes ?? [], agents: () => host.agents ?? [], focused: () => null, setBadge: () => {}, shared: (k) => store.get(k), setShared: (k, v) => store.set(k, v), props: () => ({ mode }),
      openOverlay: (spec) => { if (host.overlayFails) throw new Error("no overlay"); host.overlays?.push(spec); return "ov"; }, closeOverlay: () => {}, watchFolder: () => {}, pickFiles: () => Promise.resolve([]), home: () => "/nonexistent-home", readTextFile: () => Promise.resolve(""), spaces: () => host.spaces ?? [], machines: () => host.machines ?? [],
    },
  };
  let src = MAIN.replace(/^import \{([^}]*)\} from "([^"]+)";/gm, (_m, names, mod) => `const {${names}} = __mods[${JSON.stringify(mod)}];`);
  src = src.replace("export default class Inbox", "class Inbox") + "\nreturn Inbox;";
  return { Inbox: new Function("__mods", `"use strict";\n${src}`)(mods), store };
}
function makeCx() {
  const jobs = [];
  const base = { jobs, notify() {}, stop_propagation() {}, write_to_clipboard() {}, bind_keys: (l) => l.length, timer: { every() {}, after() {} }, spawn(fn) { const p = Promise.resolve().then(() => fn(cx)); jobs.push(p); return p; } };
  const any = new Proxy(function () {}, { get: () => any, apply: () => any });
  const cx = new Proxy(base, { get: (t, k) => (k in t ? t[k] : any) });
  return cx;
}
async function ready(mode, terms) {
  const log = [];
  const { Inbox, store } = loadInbox(log, mode, terms);
  const d = new Inbox();
  const cx = makeCx();
  d.init({}, cx);
  d.load(cx);
  await Promise.all(cx.jobs);
  assert.ok(d.data?.leaders?.length, `the collector read the fixture (${d.error ?? ""})`);
  return { d, cx, log, store };
}
// counts the report cards drawn: every one goes through bubble()
function countBubbles(d) {
  const n = { v: 0 };
  const orig = d.bubble.bind(d);
  d.bubble = (...a) => { n.v++; return orig(...a); };
  return n;
}

test("the collector on a fresh HOME (no ~/.herdr-inbox, no profile, no PO script) exits 0 with empty data", () => {
  const env = { ...process.env, HOME, USERPROFILE: HOME };
  delete env.HERDR_INBOX_DIR;
  delete env.HERDR_INBOX_PROFILE;
  const out = JSON.parse(execFileSync("node", [HELPER_JS], { env, encoding: "utf8" })); // throws on a non-zero exit
  assert.deepEqual(out.leaders, []);
  assert.deepEqual(out.po, {});
  assert.equal(out.profileError, "");
  assert.equal(out.names.agentName, "^lead-[a-z0-9_-]+$", "no profile: the po preset (#297)");
});

test("strict fake: giving an element to a parent consumes it", () => {
  const log = [];
  const a = el("v_flex", log), b = el("h_flex", log);
  b.child(a);
  assert.throws(() => a.child(el("div", log)), /element `v_flex` was already added to a parent; elements are single-use values/);
  assert.throws(() => el("div", log).child(a), /already added/);
});

// #226 (D): a waiting card is no channel row; it draws inside the thread its root's chip opens
async function cardInThread(d, cx) {
  const n = countBubbles(d);
  d.render(cx);
  assert.equal(n.v, 0, `no report card is drawn in the channel: ${n.v}`);
  const th = (d.view().roots ?? []).find((x) => x.open?.length);
  assert.ok(th, "a thread holds the waiting card");
  d.jumpToCard(th, cx);
  assert.equal(d.nav.thread, th.key);
  d.render(cx);
  assert.ok(n.v >= 1, `the card drawn through bubble inside its thread: ${n.v}`);
}
test("herdr-mods channel (UI mode): the room's report cards draw through full -> entryRow -> bubble on the single-use runtime", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  d.nav = { ...d.nav, section: "channel", channel: "herdr-mods", thread: null };
  const v = d.view();
  assert.equal(v.pick, "herdr-mods");
  await cardInThread(d, cx);
});

test("herdr-mods channel, whole history (전체, every report a card): every entry row draws", async () => {
  const { d, cx, store } = await ready("main");
  store.set("inbox.po", "herdr-mods");
  const v = d.view();
  const t = {};
  const n = countBubbles(d);
  for (const e of v.raw) d.entryRow(t, e, v, cx);
  assert.ok(n.v >= 3, `report cards drawn through bubble: ${n.v}`);
});

test("a thread opened from 받은함 (UI mode): clicking the leader's row draws its thread", async () => {
  const { d, cx, store } = await ready("main");
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "inbox", channel: null, thread: null };
  d.render(cx); // the Inbox view itself
  const rows = d.inboxThreads(d.view());
  const r = [...rows.rows, ...rows.past].find((x) => x.lead === "lead-agent-templates");
  assert.ok(r, "the leader has a row in 받은함");
  d.openInboxItem(r, cx); // the row's own click handler
  assert.equal(d.nav.thread, "lead-agent-templates");
  const n = countBubbles(d);
  d.render(cx);
  assert.ok(n.v >= 1, `the thread's report cards drawn through bubble: ${n.v}`);
});

test("terminal mode -> 대화 (UI mode): the first render of a fresh chat view draws", async () => {
  // layout.switch to `<name>-ui` makes a new main-area view: it draws once before the first load, then with the data
  const log = [];
  const { Inbox, store } = loadInbox(log, "main", WAITING);
  store.set("inbox.po", "herdr-mods");
  const d = new Inbox();
  const cx = makeCx();
  d.init({}, cx);
  d.render(cx);
  d.load(cx);
  await Promise.all(cx.jobs);
  assert.ok(d.data?.leaders?.length, "the collector read the fixture");
  await cardInThread(d, cx);
});

test("the dock / window copy (no UI mode): the room draws", async () => {
  const { d, cx, store } = await ready("window");
  store.set("inbox.po", "herdr-mods");
  const n = countBubbles(d);
  d.render(cx);
  assert.ok(n.v >= 1, `report cards drawn through bubble: ${n.v}`);
});

test("every UI-mode section (channel, 에이전트, 받은함) draws on the single-use runtime", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  for (const section of ["channel", "agents", "inbox"]) {
    d.nav = { section, channel: section === "channel" ? "herdr-mods" : null, thread: null };
    d.render(cx);
  }
});

test("#226 pills: '@lead-x' of a known leader in a 나 / 코디네이터 / say row draws as a pill (inline code) on the single-use runtime", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  const v = d.view();
  const srcs = [];
  const orig = d.pills.bind(d);
  d.pills = (src, vv) => { const out = orig(src, vv); srcs.push(out); return out; }; // what md() is handed after the pills
  const text = "@lead-agent-templates 확인 부탁, @lead-nobody 는 모르는 이름";
  const want = "`🤖 agent templates` 확인 부탁, @lead-nobody 는 모르는 이름"; // #304: the pill shows the leaderName display name, not the hc name
  const t = {};
  d.entryRow(t, { key: "pill-po", who: "po", head: true, ms: 1, ts: "", text, to: "" }, v, cx);
  d.entryRow(t, { key: "pill-me", who: "me", head: true, ms: 1, ts: "", text, status: "sent" }, v, cx);
  d.entryRow(t, { key: "pill-say", who: "l:lead-agent-templates", leader: "lead-agent-templates", head: true, it: { kind: "say", body: text, ms: 1, ts: "" } }, v, cx);
  assert.deepEqual(srcs, [want, want, want]);
  assert.equal(d.pillV, null, "the one-shot flag never leaks into a later md() (a report body)");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  d.render(cx); // the whole room still draws
});

test("#226 room buttons: Claude 새로 시작 / 터미널 보기 (#233) / 코디네이터 새로 시작 are icons in the input's toolbar after the attach icon; no restart row; 멈추기 in the chat box head", async () => {
  const BUSY = [{ ...TERMS[0], status: "working" }, TERMS[1]];
  const { d, cx, store } = await ready("main", BUSY);
  store.set("inbox.po", "herdr-mods");
  const ids = [], icons = [];
  const ob = d.button.bind(d);
  d.button = (t, id, ...rest) => { ids.push(id); return ob(t, id, ...rest); };
  const oi = d.iconBtn.bind(d);
  const meta = {};
  d.iconBtn = (t, id, ...rest) => { icons.push(id); meta[id] = { path: rest[0], tip: rest[1] }; return oi(t, id, ...rest); };
  const rows = [];
  const orow = d.restartRow.bind(d);
  d.restartRow = (...a) => { const r = orow(...a); rows.push(r); return r; };
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  d.render(cx);
  assert.ok(icons.includes("cr-open") && icons.includes("rs-open"), "the restart icons are drawn");
  const at = icons.indexOf("chat-attach");
  assert.ok(at >= 0 && icons.indexOf("cr-open") > at && icons.indexOf("rs-open") > icons.indexOf("cr-open"), "after the attach icon, Claude first");
  assert.ok(!ids.includes("cr-open") && !ids.includes("rs-open"), "no restart button row");
  assert.ok(rows.length > 0 && rows.every((r) => r === null), "idle: restartRow draws nothing above the input");
  assert.equal(icons.filter((x) => x === "chat-stop").length, 1, "멈추기 once (an icon in the toolbar)"); assert.ok(!ids.includes("chat-stop"), "no 멈추기 button row");
  assert.ok(!ids.includes("chat-term") && !icons.includes("chat-term"), "no 터미널 보기 button row (#233: it is the cr-term icon now)");
  assert.ok(icons.indexOf("cr-term") === icons.indexOf("cr-open") + 1, "#233: 터미널 보기 right after Claude 새로 시작");
  // #226 batch 2: three clearly different shapes, and each tooltip names exactly what is reset
  assert.match(meta["cr-open"].path, /icons\/power\.svg$/);
  assert.match(meta["rs-open"].path, /icons\/eraser\.svg$/);
  assert.match(meta["chat-stop"].path, /icons\/stop\.svg$/);
  assert.equal(new Set([meta["cr-open"].path, meta["rs-open"].path, meta["chat-stop"].path]).size, 3, "no two of them share an icon");
  assert.match(meta["cr-open"].tip, /^Claude 새로 시작 \(코디네이터 터미널의 Claude를 끄고 다시 실행한 뒤 코디네이터 시작 줄 보내기\)/);
  assert.match(meta["rs-open"].tip, /^코디네이터 새로 시작 \(코디네이터의 대화를 지움: \/clear 뒤 시작 줄\)/);
  // the restart in its confirm phase: its box draws above the input, the icons step aside, 멈추기 stays in the head
  ids.length = 0; icons.length = 0; rows.length = 0;
  d.rs.set("herdr-mods", { phase: "confirm", gen: 1 });
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  d.render(cx);
  assert.ok(rows.some((r) => r !== null), "the confirm box is drawn");
  assert.ok(!icons.includes("cr-open") && !icons.includes("rs-open"), "no icons while a restart is open");
  assert.equal(icons.filter((x) => x === "chat-stop").length, 1, "멈추기 once (an icon in the toolbar)"); assert.ok(!ids.includes("chat-stop"), "no 멈추기 button row");
  d.rs.delete("herdr-mods");
  // a thread's input goes to the leader: no restart icons there
  icons.length = 0;
  d.nav = { section: "inbox", channel: "herdr-mods", thread: "lead-agent-templates", threadRoom: "herdr-mods" };
  d.render(cx);
  assert.ok(icons.includes("chat-attach"), "the thread's input is drawn");
  assert.ok(!icons.includes("cr-open") && !icons.includes("rs-open"), "no restart icons in a thread's input");
});

test("#226 thread follow: an open thread's list goes to its end when opened, after a send (even from higher up) and on a new row while at its end; one who scrolled up keeps the place", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  const jumps = [];
  const at = { y: 700, vh: 300, ch: 1000 }; // at the end
  d.tscroll = { offset: () => ({ x: 0, y: at.y }), viewport_size: () => ({ width: 400, height: at.vh }), content_size: () => ({ width: 400, height: at.ch }), scroll_to_item: (i) => jumps.push(i) };
  const later = [];
  cx.timer = { every() {}, after: (_ms, fn) => later.push(fn) };
  const drawn = [];
  const tv = d.threadView.bind(d);
  d.threadView = (...a) => { drawn.push(1); return tv(...a); };
  d.nav = { section: "inbox", channel: "herdr-mods", thread: "lead-agent-templates", threadRoom: "herdr-mods" }; // as openInboxItem sets it
  d.render(cx);
  assert.ok(drawn.length, "the 받은함 thread view is drawn");
  assert.ok(d.tLast >= 1 && jumps.length >= 1 && jumps.every((i) => i === d.tLast), `a thread just opened goes to its end sentinel: ${jumps} / ${d.tLast}`);
  for (const f of later.splice(0)) f();
  assert.ok(jumps.length >= 2, "and once more after the new layout");
  const seen = d.tSeen, room = seen.split("|")[0];
  // nothing new: no jump
  jumps.length = 0;
  d.render(cx);
  assert.deepEqual(jumps, []);
  // a new row while the person reads higher up: the place is kept
  at.y = 0;
  d.tSeen = `${room}|0|`;
  d.render(cx);
  assert.deepEqual(jumps, [], "scrolled up: a new row does not pull the list");
  // a new row while at the end: it follows
  at.y = 700;
  d.tSeen = `${room}|0|`;
  d.render(cx);
  assert.equal(jumps.length, 1, "at the end: a new row follows");
  // a send from the thread, read from higher up: the next draw goes to the end at once, and once more when its row lands
  jumps.length = 0; at.y = 0;
  d.tJump = true; d.tSentAt = Date.now(); // what send() sets for a thread send (checked on the source below)
  d.render(cx);
  assert.equal(jumps.length, 1, "the send jumps at once");
  assert.equal(d.tJump, false, "once");
  d.tSeen = `${room}|0|`; // the sent row lands
  d.render(cx);
  assert.equal(jumps.length, 2, "and follows its row once it lands");
  assert.equal(d.tSentAt, 0, "the send's follow is used up");
  d.tSeen = `${room}|0|`; // later, another row while the person scrolled back up
  d.render(cx);
  assert.equal(jumps.length, 2, "after that a new row does not pull a list read higher up");
  assert.match(MAIN, /if \(th \|\| mt\) \{ this\.tSentAt = this\.sentAt2; this\.tJump = true; \}/, "a send from an open thread sets the thread's follow");
});

// #226 (the thread model): the fixture's PO log starts with the person's own message (09:10); every later line of the leader answers it
const rootOf = (v) => (v.roots ?? []).find((x) => x.kind === "m");

test("#226 thread model, channel: only the person's message and its meta row are drawn (D: no waiting card either); the replies sit in the thread", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const v = d.view();
  const th = rootOf(v);
  assert.ok(th, "the person's message is a thread root");
  assert.ok(th.replies >= 3, `the leader's lines are its replies: ${th.replies}`);
  assert.deepEqual(th.repliers.includes("lead-agent-templates"), true);
  const who = v.entries.map((e) => e.who);
  assert.ok(who.includes("me") && who.includes("root-meta"), `channel rows: ${who}`);
  assert.ok(who.indexOf("root-meta") > who.indexOf("me"), "the meta row sits under the message");
  const others = v.entries.filter((e) => e.who.startsWith("l:"));
  assert.deepEqual(others, [], "#226 (D): no leader line stays in the channel, not even a card that waits on the person");
  assert.ok(th.open.length >= 1, "the card waits inside the thread");
  assert.ok(!v.entries.some((e) => e.hc || e.it?.kind === "auto"), "자동 전달 is never a channel row");
  const metas = [];
  const om = d.rootMeta.bind(d);
  d.rootMeta = (...a) => { metas.push(a[1].key); return om(...a); };
  d.render(cx);
  assert.ok(metas.length >= 1, "the meta row is drawn");
});

test("#226 thread model, thread: a message's thread draws the message, the replies as messages, 자동 전달 as one muted line (never a bubble / 나)", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const th = rootOf(d.view());
  d.openThread(th.key, cx, "m");
  assert.equal(d.nav.threadKind, "m");
  assert.equal(d.nav.thread, th.key);
  assert.equal(d.nav.threadLead, "lead-agent-templates", "the input is pre-tagged with the newest replier");
  const autos = [], mv = [];
  const oa = d.autoRow.bind(d);
  d.autoRow = (...a) => { autos.push(a[1].key); return oa(...a); };
  const ov = d.msgThreadView.bind(d);
  d.msgThreadView = (...a) => { mv.push(1); return ov(...a); };
  const n = countBubbles(d);
  const auto = [];
  const ob = d.bubble;
  d.bubble = (t, s, it, ...rest) => { if (it?.kind === "auto") auto.push(it); return ob(t, s, it, ...rest); };
  const folds = [], rr = [];
  const of = d.foldRow.bind(d);
  d.foldRow = (...a) => { folds.push(a[1]); return of(...a); };
  const orr = d.reportReply.bind(d);
  d.reportReply = (...a) => { rr.push(a[1].it.kind); return orr(...a); };
  d.render(cx);
  assert.ok(mv.length >= 1, "the message thread view is drawn");
  assert.ok(rr.length >= 1, `#226 (F): a leader's report (시작 ...) is drawn as its plain reply in the thread: ${rr}`);
  assert.ok(!rr.includes("auto"), "a 자동 전달 is never a reply");
  // #226 (F): raw AI-to-AI lines (자동 전달, a leader's plain <hc> words) fold into one muted line; open, they go through autoRow
  const raw = folds.find((e) => e.raw);
  assert.ok(raw && raw.n >= 1, `one "에이전트 간 메시지 N개" line: ${JSON.stringify(folds)}`);
  assert.equal(autos.length, 0, "folded: no 자동 전달 row");
  d.foldOpen.add(raw.key);
  d.render(cx);
  assert.ok(autos.length >= 1, `opened, 자동 전달 rows go through autoRow: ${autos.length}`);
  assert.equal(auto.length, 0, "no 자동 전달 bubble");
  assert.ok(n.v >= 1, "the leader's reports are drawn as its messages");
  // the chip's x sends to the 코디네이터 instead; the thread still draws
  d.nav = { ...d.nav, threadLead: "" };
  d.render(cx);
});

test("#226 fix 9: a Claude Code error in an auto-forward is a short ⚠️ message from that agent with what to do; the root's chip turns ⚠️", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const v = d.view();
  const t = {};
  const rows = [];
  const of = d.flatRow.bind(d);
  d.flatRow = (...a) => { rows.push(a[1]); return of(...a); };
  const e = { key: "hc|err", who: "l:lead-agent-templates", leader: "lead-agent-templates", hc: true, head: true, ms: 1, it: { kind: "auto", title: "[lead-agent-templates] 자동 전달", body: "- 핵심: API Error: 529 overloaded_error" } };
  d.entryRow(t, e, v, cx);
  assert.ok(rows.some((k) => String(k).startsWith("au-")), "the error is drawn as the agent's own row");
  const ok = { ...e, key: "hc|ok", it: { kind: "auto", title: "[lead-agent-templates] 자동 전달", body: "- 핵심: still on it" } };
  rows.length = 0;
  d.entryRow(t, ok, v, cx);
  assert.equal(rows.length, 0, "a plain auto-forward is one muted line, not a message row");
  // the root's meta row with an error reply
  const th = { ...rootOf(v), err: "API Error: 529 overloaded_error" };
  d.entryRow(t, { key: `rm|${th.key}`, who: "root-meta", thread: th, ms: th.ms }, v, cx);
  assert.match(MAIN, /MSG_ERR_HINT = "다시 보내기 또는 터미널 확인"/);
});

test("#226 fix 10: every message header reads 'name · time' right after the name; the right side keeps the time only on a follow-up row (copy stays on hover)", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const v = d.view();
  const t = {};
  const heads = [];
  const sides = [];
  const oh = d.headTime.bind(d);
  d.headTime = (tt, ms) => { heads.push(ms); return oh(tt, ms); };
  const os = d.sideTools.bind(d);
  d.sideTools = (tt, id, text, ms, lead) => { sides.push(ms); return os(tt, id, text, ms, lead); };
  const L = "lead-agent-templates";
  const rows = [
    { key: "h-me", who: "me", head: true, ms: 11, ts: "", text: "hi", status: "sent" },
    { key: "h-po", who: "po", head: true, ms: 12, ts: "", text: "ok", to: "" },
    { key: "h-say", who: `l:${L}`, leader: L, head: true, it: { kind: "say", body: "yo", ms: 13, ts: "" } },
    { key: "h-rep", who: `l:${L}`, leader: L, s: { leader: L }, head: true, it: { kind: "progress", title: "t", body: "b", ms: 14, ts: "a" } },
  ];
  for (const e of rows) d.entryRow(t, e, v, cx);
  assert.deepEqual(heads, [11, 12, 13, 14], "each header row draws its time after the name");
  assert.deepEqual(sides, [0, 0, 0, 0], "a header row has no time at the right");
  heads.length = 0; sides.length = 0;
  for (const e of rows) d.entryRow(t, { ...e, key: `${e.key}-f`, head: false }, v, cx);
  assert.deepEqual(heads, [], "a follow-up row has no name line");
  assert.deepEqual(sides, [11, 12, 13, 14], "a follow-up row keeps its time at the right");
  assert.match(MAIN, /headTime\(t, ms\) \{\n    return ms \? div\(\)\.flex_none\(\)\.text_size\(fz\(10\.5\)\)\.text_color\(t\.dim\)\.child\(`· \$\{clock\(ms\)\}`\) : null;/);
  d.render(cx); // the whole room still draws
});

test("#226 look: the main screen is rounded panels on the tinted window background (channel, channel + thread, 받은함, 에이전트, narrow); the send button is solid", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  const ids = [];
  const op = d.shellPanel.bind(d);
  d.shellPanel = (t, id, ...rest) => { ids.push(id); return op(t, id, ...rest); };
  const draw = (nav) => { ids.length = 0; d.nav = nav; d.render(cx); return [...ids]; };
  assert.deepEqual(draw({ section: "channel", channel: "herdr-mods", thread: null }), ["channel-panel"]);
  d.onSize(1400, cx);
  const th = rootOf(d.view());
  d.openThread(th.key, cx, "m");
  ids.length = 0;
  d.render(cx);
  assert.deepEqual(ids, ["room-panel", "thread-pane"], "the channel and the thread pane are two panels side by side");
  assert.deepEqual(draw({ section: "inbox", channel: "herdr-mods", thread: null }), ["inbox-panel"]);
  assert.deepEqual(draw({ section: "agents", channel: "herdr-mods", thread: null }), ["agents-panel"]);
  d.narrow = true;
  assert.deepEqual(draw({ section: "channel", channel: "herdr-mods", thread: null }), ["channel-panel"]);
  d.narrow = false;
  const shell = MAIN.slice(MAIN.indexOf("  mainShell(t, v, cx) {"), MAIN.indexOf("\n  openChDlg(c) {"));
  assert.match(shell, /\.bg\(t\.shell\)\.p\(SHELL_PAD\)/);
  assert.match(shell, /this\.onSize\(size\.width - 2 \* SHELL_PAD, c\)/, "the column math gets the width inside the outer padding");
  assert.match(MAIN, /id\("nav-rail"\)[^\n]*\.rounded\(PANEL_R\)\.bg\(t\.chrome\)/);
  assert.match(MAIN, /id\("nav-slim"\)[^\n]*\.rounded\(PANEL_R\)\.bg\(t\.chrome\)/);
  assert.match(MAIN, /id\("chat-send"\)[^\n]*\.rounded\(fz\(ICON_TIER\.bar\.box\) \/ 2\)[^\n]*\.bg\(off \? t\.hover : t\.solid\)/);
  assert.match(MAIN, /svg\(OWN\("send"\)\)[^\n]*\.text_color\(off \? t\.dim : t\.solid_foreground\)/);
});

// the same channel with its 코디네이터 and leader working now (hc status only)
const WORKING = [{ ...TERMS[0], status: "working" }, { ...TERMS[1], status: "working" }];

test("#226 fix + G: working agents are no '···' row anywhere; their open message reads ⚙️ in the channel and right under it inside its thread", async () => {
  const { d, cx, store, log } = await ready("main", WORKING);
  store.set("inbox.po", "herdr-mods");
  for (const x of WORKING) d.steps.set(x.address, { msg: `Reading ~/work/${x.name}.png`, at: Date.now() + 60000, busy: false }); // the current step (hc status.msg)
  const drawn = (id) => log.filter((s) => s.id?.startsWith(id)).flatMap((s) => s.texts ?? []);
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const v = d.view();
  assert.equal(v.msgModel, true, "the whole channel uses the thread model");
  const th = rootOf(v);
  assert.ok(th, "the person's message is a thread root");
  assert.ok(th.holds.length >= 1, `an agent's open message is this one: ${th.holds}`);
  const live = d.liveOf(v);
  assert.ok(th.holds.some((n) => live.working.has(n)), `an agent holding the message works: ${[...live.working]}`);
  const typed = [], tags = [];
  const oy = d.typingRow.bind(d);
  d.typingRow = (t, x) => { typed.push(x); return oy(t, x); };
  const ot = d.tag.bind(d);
  d.tag = (t, text, ...rest) => { tags.push(text); return ot(t, text, ...rest); };
  log.length = 0;
  d.render(cx);
  assert.deepEqual(typed, [], "no typing bubble in the channel");
  assert.ok(tags.includes("🔄 진행 중"), `the root's chip is ⚙️: ${tags}`);
  // the thread is closed: the meta row under the message says what its agent does now
  const act = drawn("rm-act-");
  assert.equal(act.length, 1, `one live activity line under the message: ${act}`);
  assert.match(act[0], /^작업 중… Reading ~\/work\/.+\.png$/);
  assert.ok(log.filter((s) => s.id?.startsWith("typing-")).length === 0, "no '···' row element anywhere in the channel");
  // the thread beside the channel (#226 G): the status of the message sits right under it inside the thread (⚙️ + "작업 중… <activity>", once);
  // no '···' bubble at the thread's end, no status text in the thread's header, and still none in the channel
  d.onSize(1400, cx);
  d.openThread(th.key, cx, "m");
  typed.length = 0;
  tags.length = 0;
  const ends = [], seq = [];
  const om = d.msgThreadView.bind(d);
  d.msgThreadView = (...a) => { seq.length = 0; const out = om(...a); ends.push(d.tLast); return out; };
  const oe = d.entryRow.bind(d);
  d.entryRow = (tt, e, ...rest) => { seq.push(e.key); return oe(tt, e, ...rest); };
  const ops = d.paneStatus.bind(d);
  d.paneStatus = (...a) => { const out = ops(...a); if (out) seq.push("STATUS"); return out; };
  log.length = 0;
  d.render(cx);
  assert.ok(ends.length >= 1, "the thread is drawn");
  assert.deepEqual(drawn("rm-act-"), [], "the thread is open: the meta row no longer repeats the activity");
  const ids = log.map((s) => s.id).filter(Boolean);
  assert.equal(seq.filter((x) => x === "STATUS").length, 1, `one status row in the thread: ${seq}`);
  assert.equal(seq[seq.indexOf("STATUS") - 1], th.root.key, `the status row sits right under the root: ${seq}`);
  assert.ok(tags.includes("🔄 진행 중"), `the root inside the thread reads ⚙️: ${tags}`);
  const tact = drawn("thread-act");
  assert.equal(tact.length, 1, `'작업 중…' once in the thread: ${tact}`);
  assert.match(tact[0], /^작업 중… Reading ~\/work\/.+\.png$/);
  assert.ok(!ids.some((x) => x.startsWith("typing-")), "no '···' bubble in the thread");
  assert.equal(typed.length, 0, "no typing row drawn");
  assert.ok(!/const sub = st \?/.test(MAIN), "no status text in the thread's header");
  // the thread's bottom is the composer only: no target row, no 멈추기 row; its addressee chip and 멈추기 sit in the composer's toolbar
  assert.ok(!ids.includes("thread-to"), `no '받는 대상' row under the thread: ${ids.filter((x) => x.startsWith("thread-to"))}`);
  const toolbar = log.find((s) => s.id === "chat-attach");
  assert.ok(ids.includes("thread-to-chip") && toolbar, "the addressee chip and the composer toolbar are drawn");
  assert.ok(!log.some((s) => s.id === "chat-stop" && (s.texts ?? []).includes("멈추기")), "no text 멈추기 button");
  assert.ok(log.filter((s) => s.id === "chat-stop").length >= 1, "멈추기 is an icon in the toolbar while the agent works");
  assert.ok(ends.at(-1) >= seq.length, "the thread's end sentinel comes after the message rows and the status row");
  // the dock / window copy (no thread model) keeps its bubbles at the end of the room
  const w = await ready("window", WORKING);
  w.store.set("inbox.po", "herdr-mods");
  const wt = [];
  const wy = w.d.typingRow.bind(w.d);
  w.d.typingRow = (t, x) => { wt.push(x.who); return wy(t, x); };
  w.d.render(w.cx);
  assert.ok(wt.length >= 1, `the dock / window draws the bubbles: ${wt}`);
});

// #226 (E, G): a reply the person types inside a thread carries the thread's status: the root's chips come back in the channel (next to "답 N개")
// and the chip sits right under that reply inside the thread; an agent's answer after it clears them.
test("#226 E/G: a reply typed in the thread brings ⚙️ back (channel meta row and under the reply in the thread); an answer after it clears the chips", async () => {
  const drawThread = (d, cx, v, th) => {
    const seq = [], tags = [];
    const oe = d.entryRow.bind(d), ops = d.paneStatus.bind(d), ot = d.tag.bind(d);
    d.entryRow = (tt, e, ...rest) => { seq.push(e.key); return oe(tt, e, ...rest); };
    d.paneStatus = (...a) => { const out = ops(...a); if (out) seq.push("STATUS"); return out; };
    d.tag = (tt, text, ...rest) => { tags.push(text); return ot(tt, text, ...rest); };
    try {
      d.nav = { section: "channel", channel: "herdr-mods", thread: th.key, threadKind: "m", threadLead: "" };
      d.msgThreadView({}, v, cx);
      const meta = []; d.tag = (tt, text, ...rest) => { meta.push(text); return ot(tt, text, ...rest); };
      d.nav = { section: "channel", channel: "herdr-mods", thread: null };
      d.rootMeta({}, { key: `rm|${th.key}`, who: "root-meta", thread: th }, v);
      return { seq, tags, meta };
    } finally { d.entryRow = oe; d.paneStatus = ops; d.tag = ot; }
  };
  const swap = (v, th) => ({ ...v, roots: v.roots.map((x) => (x.key === th.key ? th : x)) });
  // an agent holding the message works: ⚙️ under the reply (not under the root), and in the channel next to "답 N개"
  const w = await ready("main", WORKING);
  w.store.set("inbox.po", "herdr-mods");
  w.d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const v = w.d.view();
  const th = rootOf(v);
  const last = Math.max(...th.items.map((e) => Number(e.ms) || 0));
  const reply = { key: "me|reply-eg", who: "me", id: "reply-eg", ms: last + 1000, at: last + 1000, ts: "", text: "하나 더 물어볼게", kind: "chat", status: "sent", re: th.key };
  const thW = { ...th, items: [...th.items, reply], mine: reply, answered: false, replies: th.replies + 1 };
  const a = drawThread(w.d, w.cx, swap(v, thW), thW);
  assert.equal(a.seq.filter((x) => x === "STATUS").length, 1, `one status row: ${a.seq}`);
  assert.equal(a.seq[a.seq.indexOf("STATUS") - 1], reply.key, `the status row sits under the reply being worked on: ${a.seq}`);
  assert.ok(a.tags.includes("🔄 진행 중"), `the reply reads ⚙️ inside the thread: ${a.tags}`);
  assert.ok(a.meta.includes("🔄 진행 중"), `the channel's meta row reads ⚙️ again next to the reply count: ${a.meta}`);
  // nobody works now: the unanswered reply reads 👀; once an agent answers after it, no chip anywhere
  const i = await ready("main");
  i.store.set("inbox.po", "herdr-mods");
  i.d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const vi = i.d.view();
  const ti = rootOf(vi);
  const thI = { ...ti, items: [...ti.items, reply], mine: reply, answered: false, holds: [], auto: null, err: null }; // no auto-forward (its ⚙️) in this case
  const b = drawThread(i.d, i.cx, swap(vi, thI), thI);
  assert.equal(b.seq[b.seq.indexOf("STATUS") - 1], reply.key, `👀 under the reply: ${b.seq}`);
  assert.ok(b.tags.includes("👀 전달됨") && b.meta.includes("👀 전달됨"), `${b.tags} / ${b.meta}`);
  const ans = { key: "po|ans-eg", who: "po", ms: last + 2000, ts: "", text: "답했습니다", to: "" };
  const thA = { ...thI, items: [...thI.items, ans], answered: true };
  const c = drawThread(i.d, i.cx, swap(vi, thA), thA);
  assert.ok(!c.seq.includes("STATUS"), `the answer clears the thread's status row: ${c.seq}`);
  assert.deepEqual(c.meta, [], "and the channel's chip");
});

// #251: a session working on a message: its reaction row reads "🔄 진행 중" and the step (short Korean only); the channel's meta row and the thread's
// status row then leave out their own ⚙️ chip and "작업 중… <step>" (not shown twice). A raw English step shows only the chip (full line on hover).
test("#251: the reaction row carries ⚙️ 작업 중 and the Korean step; the meta row and the thread status skip their ⚙️ then", async () => {
  const { d, cx, log, store } = await ready("main", WORKING);
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const v = d.view();
  const th = rootOf(v);
  const last = Math.max(...th.items.map((e) => Number(e.ms) || 0));
  const reply = { key: "me|reply-251", who: "me", id: "reply-251", ms: last + 1000, at: last + 1000, ts: "", text: "하나 더", kind: "chat", status: "sent", re: th.key };
  const thW = { ...th, items: [...th.items, reply], mine: reply, answered: false, replies: th.replies + 1 };
  const addr = TERMS[1].address;
  const who = [{ actor: "l:lead-agent-templates", addr }];
  const vw = { ...v, roots: v.roots.map((x) => (x.key === th.key ? thW : x)), rxWork: new Map([[th.root.key, who], [reply.key, who]]) };
  const tags = [], inPane = [], ot = d.tag.bind(d), ops = d.paneStatus.bind(d);
  let pane = false;
  d.tag = (tt, text, ...rest) => { (pane ? inPane : tags).push(text); return ot(tt, text, ...rest); };
  d.paneStatus = (...a) => { pane = true; try { return ops(...a); } finally { pane = false; } };
  try {
    d.steps.set(addr, { msg: "테스트 실행 중", at: Date.now(), busy: false });
    const from = log.length;
    d.entryRow({}, th.root, vw, cx);
    const drawn = log.slice(from);
    assert.ok(drawn.some((x) => String(x.id ?? "").startsWith("rxw-")), "the work piece is drawn in the message's reaction row");
    assert.ok(tags.includes("🔄 진행 중"), `the piece's chip: ${tags}`);
    assert.ok(drawn.some((x) => (x.texts ?? []).includes("테스트 실행 중")), "the Korean step next to it");
    tags.length = 0;
    d.rootMeta({}, { key: `rm|${thW.key}`, who: "root-meta", thread: thW }, vw);
    assert.ok(!tags.includes("🔄 진행 중"), `the meta row leaves its ⚙️ out: ${tags}`);
    assert.ok(!log.some((x) => String(x.id ?? "").startsWith("rm-act-")), "and its 작업 중… line");
    d.nav = { section: "channel", channel: "herdr-mods", thread: thW.key, threadKind: "m", threadLead: "" };
    const at = log.length;
    d.msgThreadView({}, vw, cx);
    assert.ok(!inPane.includes("🔄 진행 중"), `the thread status leaves its ⚙️ out: ${inPane}`);
    assert.ok(!log.slice(at).some((x) => x.id === "thread-act"), "and its 작업 중… line");
    assert.ok(log.slice(at).some((x) => String(x.id ?? "").startsWith("rxw-")), "the reply's own reaction row reads ⚙️ inside the thread");
    // an English step: the chip only (the line is its tooltip)
    d.steps.set(addr, { msg: "Running npm test", at: Date.now(), busy: false });
    const en = log.length;
    d.nav = { section: "channel", channel: "herdr-mods", thread: null };
    d.entryRow({}, th.root, vw, cx);
    assert.ok(!log.slice(en).some((x) => (x.texts ?? []).includes("Running npm test")), "no English step inline");
    // nobody works: no piece, and the meta row reads ⚙️ again from the live status
    tags.length = 0;
    const off = { ...vw, rxWork: new Map() };
    const n0 = log.length;
    d.entryRow({}, th.root, off, cx);
    assert.ok(!log.slice(n0).some((x) => String(x.id ?? "").startsWith("rxw-")), "no piece without a working session");
    d.rootMeta({}, { key: `rm|${thW.key}`, who: "root-meta", thread: thW }, off);
    assert.ok(tags.includes("🔄 진행 중"), `the meta row's own chip is back: ${tags}`);
  } finally { d.tag = ot; d.paneStatus = ops; }
});

test("#226 D: the root's chip reads ❓ 결정 필요 / ✅ 확인 필요; a click opens the thread scrolled to the card, whose answer buttons work there", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const v = d.view();
  const th = (v.roots ?? []).find((x) => x.open?.length);
  assert.ok(th, "a thread holds the card");
  const kind = th.open[th.open.length - 1].waiting;
  const want = kind === "verify" ? "🙋 확인 필요" : "🙋 결정 필요";
  const tags = [];
  const ot = d.tag.bind(d);
  d.tag = (...a) => { tags.push(a[1]); return ot(...a); };
  d.render(cx);
  assert.ok(tags.includes(want), `the root's meta chip: ${tags}`);
  // the meta row's click (jumpToCard) opens the thread at its end, not at the card (#273)
  const jumps = [];
  d.tscroll = { offset: () => ({ x: 0, y: 0 }), viewport_size: () => ({ width: 400, height: 300 }), content_size: () => ({ width: 400, height: 1000 }), scroll_to_item: (i) => jumps.push(i) };
  const later = [];
  cx.timer = { every() {}, after: (_ms, fn) => later.push(fn) };
  const keys = [];
  const oe = d.entryRow.bind(d);
  d.entryRow = (...a) => { keys.push(a[1].key); return oe(...a); };
  d.jumpToCard(th, cx);
  assert.equal(d.tCard, null, "#273: jumpToCard does not set tCard to a card key");
  assert.equal(d.nav.thread, th.key);
  assert.equal(d.nav.threadKind, "m");
  tags.length = 0;
  const n = countBubbles(d);
  d.render(cx);
  assert.ok(n.v >= 1, "the card is drawn in the thread");
  const card = th.open[th.open.length - 1].key;
  assert.ok(keys.includes(card), "the card's row is in the thread");
  assert.ok(jumps.length >= 1 && jumps.every((j) => j === d.tLast), `#273: scrolled to the end sentinel (${d.tLast}), not a card row: ${jumps}`);
  for (const f of later.splice(0)) f();
  assert.equal(d.tCard, null, "#273: still no card");
  jumps.length = 0;
  d.render(cx); // #255: the first draw was the short one (threadFirst): this one builds the rest and goes to the end again
  assert.ok(jumps.length >= 1 && jumps.every((j) => j === d.tLast), `the rest of the thread lands: at the end again: ${jumps}`);
  later.splice(0);
  jumps.length = 0;
  d.render(cx);
  assert.deepEqual(jumps, [], "the next draw keeps the place");
  // the card's answer buttons are drawn in the pane and send from there
  const ids = [];
  const ob = d.button.bind(d);
  d.button = (...a) => { ids.push(a[1]); return ob(...a); };
  d.render(cx);
  const lead = th.open[th.open.length - 1].leader;
  assert.ok(ids.some((x) => x.startsWith(`opt-${lead}`) || x === `ok-${lead}` || x.includes(lead)), `the card's buttons in the thread: ${ids}`);
});

// #226 (D) follow-up. User report (original): "메인 화면이랑 쓰레드의 결정 부분 댓글다는부분이랑 동기화 되던데 그럴 필요가 있을까싶네 ?" The old
// build drew the waiting card twice (channel + thread) on one answer box, so a draft typed in one showed in the other. Pinned for both kinds: the
// channel draws no card (no bubble, no askActions, no card button), the thread pane draws it once, and the card's answer box, the thread's composer
// and the channel's composer keep their own drafts.
const textBox = (text = "") => {
  const s = { v: text, r: { start: text.length, end: text.length } };
  const own = {
    value: () => s.v, content: () => s.v, selected_range: () => s.r, set_selected_range: (x) => { s.r = x; },
    set_value: (x) => { s.v = typeof x === "string" ? x : String(x?.text ?? ""); s.r = { start: s.v.length, end: s.v.length }; },
  };
  return new Proxy(own, { get: (o, k) => (k in o ? o[k] : k === "then" ? undefined : () => undefined) });
};
for (const kind of ["verify", "decision"]) {
  test(`#226 D (${kind}): the card and its answer box draw only in the thread pane, never in the channel; the drafts do not mirror`, async () => {
    const { d, cx, store } = await ready("main", [TERMS[0], { ...TERMS[1], labels: { role: "leader", wait: kind } }]);
    store.set("inbox.po", "herdr-mods");
    d.nav = { section: "channel", channel: "herdr-mods", thread: null };
    const lead = "lead-agent-templates";
    const th = (d.view().roots ?? []).find((x) => x.open?.length);
    assert.ok(th, `a thread holds the ${kind} card`);
    assert.equal(th.open[th.open.length - 1].waiting, kind);
    const log = [];
    for (const m of ["bubble", "askActions"]) { const o = d[m].bind(d); d[m] = (...a) => { log.push({ m, pane: Boolean(d.inPane) }); return o(...a); }; }
    const ob = d.button.bind(d);
    d.button = (...a) => { log.push({ m: "button", id: String(a[1]), pane: Boolean(d.inPane) }); return ob(...a); };
    const cardPart = (x) => x.m !== "button" || [`ok-${lead}`, `write-${lead}`, `send-${lead}`].includes(x.id) || x.id.startsWith(`opt-${lead}`);
    d.chat = textBox("");
    d.render(cx);
    d.chat.set_value("채널 초안");
    d.keep("chat", d.chat);
    d.writing = lead; // the answer box would be open wherever the card is drawn
    d.inputs.set(lead, textBox(""));
    log.length = 0;
    d.render(cx);
    assert.deepEqual(log.filter(cardPart), [], `the channel draws no ${kind} card, button or answer box`);
    // open the thread at the card; the window is wide, so the channel column and the thread pane are drawn in one frame
    d.jumpToCard(th, cx);
    assert.ok(d.threadBeside(), "the thread is a pane beside the channel");
    log.length = 0;
    d.render(cx);
    const parts = log.filter(cardPart);
    assert.equal(parts.filter((x) => x.m === "askActions").length, 1, `the card's actions are drawn once: ${JSON.stringify(parts)}`);
    assert.ok(parts.every((x) => x.pane), `every card part is inside the thread pane: ${JSON.stringify(parts)}`);
    assert.ok(parts.some((x) => x.id === `send-${lead}`), "the answer box (보내기) is in the pane");
    if (kind === "verify") assert.ok(parts.some((x) => x.id === `ok-${lead}`), "확인 완료 is in the pane");
    // drafts: the thread's composer has its own slot, the card's box is its own state
    assert.equal(d.chat.value(), "", "the thread's composer does not show the channel's draft");
    const card = d.inputs.get(lead);
    assert.notEqual(card, d.chat, "the answer box is not the composer");
    card.set_value("카드 답");
    d.keep(lead, card);
    d.render(cx);
    assert.equal(d.chat.value(), "", "typing in the card's box leaves the thread's composer alone");
    d.chat.set_value("스레드 글");
    d.keep("chat", d.chat);
    d.render(cx);
    assert.equal(card.value(), "카드 답", "typing in the thread's composer leaves the card's box alone");
    d.closeThread(cx);
    log.length = 0;
    d.render(cx);
    assert.equal(d.chat.value(), "채널 초안", "the channel's own draft comes back");
    assert.equal(card.value(), "카드 답", "and the card's box kept its own");
    assert.deepEqual(log.filter(cardPart), [], "back in the channel: still no card");
  });
}

// #226: the collector's answer cut short (an exec past its output cap: "Unexpected end of JSON input") keeps the last good data with a soft note;
// the red banner only when there is no data at all. The data a load keeps is the compact wire form filled back (fillWire): the recent entries draw.
test("#226 load: a cut stdout keeps the last data and says so softly; with no data yet it is the red 불러오기 실패", async () => {
  const { d, cx } = await ready("main");
  const before = d.data;
  const lead = before.leaders.find((s) => s.items?.length);
  assert.ok(lead, "a leader with recent entries");
  assert.ok(lead.items.every((it) => Array.isArray(it.parts) && typeof it.headHtml === "string"), "fillWire rebuilt what the wire form dropped");
  assert.ok("last" in lead && "open" in lead && "ask" in lead, "last / open / ask are back on the leader");
  try {
    execCut.n = 200;
    d.load(cx);
    await Promise.all(cx.jobs);
    assert.equal(d.data, before, "the last good data stays");
    assert.ok(!/불러오기 실패/.test(String(d.error ?? "")), `no red banner: ${d.error}`);
    assert.match(String(d.msg?.text ?? ""), /마지막 내용을 보여 줍니다/);
    const log = [];
    const { Inbox } = loadInbox(log, "main");
    const f = new Inbox();
    const fx = makeCx();
    f.init({}, fx);
    f.load(fx);
    await Promise.all(fx.jobs);
    assert.ok(!f.data?.leaders?.length, "nothing to keep");
    assert.match(String(f.error ?? ""), /^불러오기 실패: /);
  } finally { execCut.n = null; }
  d.load(cx);
  await Promise.all(cx.jobs);
  assert.notEqual(d.data, before, "a whole answer replaces the data again");
  assert.ok(d.data.leaders.length >= 1);
});

// #226: a thread must never look empty after a 전달. With only folded AI-to-AI lines after the person's message, the status row under it names whom it
// went to with ⚙️; a leader's 재개 report that came only as <hc> is a visible reply (reportReply), never folded.
test("#226 thread after a 전달: only folded raw lines -> 'x 에 전달됨 · ⚙️ 작업 중' under the message; an hc-only 재개 report draws as a reply", async () => {
  const { d, cx, log, store } = await ready("main");
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const v = d.view();
  const t0 = rootOf(v);
  assert.ok(t0, "a message of the person");
  const last = Math.max(...t0.items.map((e) => Number(e.ms) || 0));
  const root = { ...t0.root, fwd: [{ to: "lead-quiet" }] };
  const raw = { key: `hc|${last + 1000}|lead-quiet|x`, who: "l:lead-quiet", ms: last + 1000, ts: "", hc: true, leader: "lead-quiet", s: { leader: "lead-quiet", items: [] }, it: { kind: "say", ms: last + 1000, title: "internal note", body: "internal note" } };
  const swap = (th) => ({ ...v, roots: v.roots.map((x) => (x.key === th.key ? th : x)) });
  const draw = (th) => {
    const seq = [], tags = [], replies = [];
    const oe = d.entryRow.bind(d), ops = d.paneStatus.bind(d), ot = d.tag.bind(d), orr = d.reportReply.bind(d);
    d.entryRow = (tt, e, ...rest) => { seq.push(e.key); return oe(tt, e, ...rest); };
    d.paneStatus = (...a) => { const out = ops(...a); if (out) seq.push("STATUS"); return out; };
    d.tag = (tt, text, ...rest) => { tags.push(text); return ot(tt, text, ...rest); };
    d.reportReply = (tt, e, ...rest) => { replies.push(e); return orr(tt, e, ...rest); };
    try {
      d.nav = { section: "channel", channel: "herdr-mods", thread: th.key, threadKind: "m", threadLead: "" };
      log.length = 0;
      d.msgThreadView({}, swap(th), cx);
      return { seq, tags, replies };
    } finally { d.entryRow = oe; d.paneStatus = ops; d.tag = ot; d.reportReply = orr; }
  };
  const texts = (id) => log.filter((s) => s.id?.startsWith(id)).flatMap((s) => s.texts ?? []);
  // (1) answered only by a raw line: not "answered" for the eye
  const thQ = { ...t0, root, items: [root, raw], mine: root, answered: true, replies: 0, holds: [], auto: null, err: null };
  const a = draw(thQ);
  assert.equal(a.seq.filter((x) => x === "STATUS").length, 1, `one status row: ${a.seq}`);
  assert.equal(a.seq[a.seq.indexOf("STATUS") - 1], root.key, `under the message: ${a.seq}`);
  assert.ok(!a.seq.includes(raw.key), "the raw line is not drawn as a row");
  const sent = texts("thread-sent");
  assert.equal(sent.length, 1, `${sent}`);
  assert.match(sent[0], /quiet.* 에 전달됨 ·$/);
  assert.ok(a.tags.includes("🔄 진행 중"), `${a.tags}`);
  assert.ok(log.some((s) => (s.texts ?? []).includes("에이전트 간 메시지 1개")), "the raw line stays folded");
  // (2) the leader's 재개 report that came only as <hc>: a reply in the thread, its words drawn, no fold for it
  const res = { key: `hc|${last + 2000}|lead-agent-templates|r`, who: "l:lead-agent-templates", ms: last + 2000, ts: "", hc: true, leader: "lead-agent-templates", s: { leader: "lead-agent-templates", items: [] }, it: { kind: "resume", ms: last + 2000, ts: "", title: "[lead-agent-templates] 재개", body: "원인: 설정 파일이 빠져 다시 시작합니다" } };
  const thR = { ...thQ, items: [root, raw, res], replies: 1 };
  const b = draw(thR);
  assert.deepEqual(b.replies.map((e) => e.key), [res.key], "the report draws through reportReply");
  assert.ok(b.seq.includes(res.key));
  assert.ok(!b.seq.includes("STATUS"), `a visible reply clears the 전달됨 row: ${b.seq}`);
  assert.deepEqual(texts("thread-sent"), []);
  assert.ok(b.tags.includes("재개"), `the reply's kind tag: ${b.tags}`);
});

// #434: inside a thread a worker's 완료 report and its own "[이름] 리뷰 반영" line draw as the 코디네이터's card (poCard): fields as sections, the PR as a button.
test("#434 thread: a 완료 report and a worker's field lines draw as the 코디네이터 card", async () => {
  const { d, cx, log, store } = await ready("main");
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const v = d.view();
  const t0 = rootOf(v);
  const last = Math.max(...t0.items.map((e) => Number(e.ms) || 0));
  const lead = "lead-agent-templates", s = { leader: lead, items: [] };
  const pr = "https://github.com/o/r/pull/7";
  const done = { key: `l|${last + 1000}|${lead}|done`, who: `l:${lead}`, ms: last + 1000, ts: "", leader: lead, s, it: { kind: "done", ms: last + 1000, ts: "", title: `[${lead}] 완료`, head: "완료", body: `브랜치: feature/1\nSHA: abc1234\nPR: ${pr}\n검증: 통과`, link: pr } };
  const say = { key: `hc|${last + 2000}|${lead}|s`, who: `l:${lead}`, ms: last + 2000, ts: "", hc: true, leader: lead, s, it: { kind: "say", ms: last + 2000, ts: "", title: `[${lead}] 리뷰 반영`, body: "리뷰 반영\n브랜치: feature/1\n검증: 다시 통과" } };
  const stop = { key: `l|${last + 3000}|${lead}|stop`, who: `l:${lead}`, ms: last + 3000, ts: "", leader: lead, s, it: { kind: "stop", ms: last + 3000, ts: "", title: `[${lead}] 막힘`, head: "막힘", body: "막힘\n원인: 설정 파일 없음" } };
  const th = { ...t0, items: [t0.root, done, say, stop], mine: t0.root, replies: 3, holds: [], auto: null, err: null };
  const tags = [], ot = d.tag.bind(d);
  d.tag = (tt, text, ...rest) => { tags.push(text); return ot(tt, text, ...rest); };
  const cards = [], op = d.poCard.bind(d), odc = d.doneCard.bind(d), dc = [];
  d.poCard = (tt, id, card) => { cards.push(card); return op(tt, id, card); };
  d.doneCard = (...a) => { dc.push(a[1]); return odc(...a); };
  try {
    d.nav = { section: "channel", channel: "herdr-mods", thread: th.key, threadKind: "m", threadLead: "" };
    d.foldOpen.add(`raw|m:${th.key}`);
    log.length = 0;
    d.msgThreadView({}, { ...v, roots: v.roots.map((x) => (x.key === th.key ? th : x)) }, cx);
  } finally { d.poCard = op; d.doneCard = odc; d.tag = ot; d.foldOpen.delete(`raw|m:${th.key}`); }
  assert.deepEqual(dc, [], "no compact 완료 card inside a thread");
  const heads = (c) => c.parts.filter((p) => p.t === "h").map((p) => p.text);
  const dCard = cards.find((c) => heads(c).includes("SHA"));
  assert.ok(dCard, `the 완료 report is a card: ${JSON.stringify(cards)}`);
  assert.deepEqual(heads(dCard), ["브랜치", "SHA", "PR", "검증"]);
  assert.equal(dCard.title, "", "the kind tag already says 완료");
  assert.deepEqual(dCard.links, [{ url: pr, label: "PR #7" }]);
  const sCard = cards.find((c) => c.title === "리뷰 반영");
  assert.ok(sCard, `the worker's own line is a card: ${JSON.stringify(cards)}`);
  assert.deepEqual(heads(sCard), ["브랜치", "검증"]);
  const bCard = cards.find((c) => c.title === "막힘");
  assert.ok(bCard, `the 막힘 report keeps its own word as the title: ${JSON.stringify(cards)}`);
  assert.deepEqual(bCard.parts, [{ t: "h", text: "원인" }, { t: "prose", md: "설정 파일 없음" }], "the body's repeat of the title is gone");
  assert.ok(tags.includes("완료") && tags.includes("멈춤"), `kind tags: ${tags}`);
  assert.ok(!tags.includes("리뷰 반영"), `a card titled with the tag's words gets the kind word as its tag instead: ${tags}`);
  const drawn = log.flatMap((x) => x.texts ?? []);
  assert.equal(drawn.filter((x) => x === "막힘").length, 1, "막힘 drawn once");
  for (const w of ["브랜치", "검증", "리뷰 반영", "PR #7 보기"]) assert.ok(drawn.includes(w), `${w} drawn: ${drawn}`);
});

// #226 perf: a real-size inbox folder (the user's had ~200 leaders, ~900 reports and 100 hub lines per channel, many of them <hc from=...> copies).
// 30 channels x 100 hub lines = 3000 lines; every report has its <hc> copy and a hub line that restates it. Written to a temp folder, read by the
// real collector. -> the channel ids.
function perfInbox(dir) {
  const ROOMS = 30, LEADERS = 200, MIN = 60e3;
  const t0 = Date.now() - 2 * 24 * 60 * MIN;
  const iso = (ms) => new Date(ms).toISOString();
  const rooms = Array.from({ length: ROOMS }, (_, r) => `perf-room-${String(r).padStart(2, "0")}`);
  fs.mkdirSync(path.join(dir, "po"), { recursive: true });
  fs.writeFileSync(path.join(dir, "channels.json"), JSON.stringify({ v: 1, channels: rooms.map((id, r) => ({ id, name: id, space: `sp${String(r).padStart(32, "0")}`, po: id, created: iso(t0) })) }));
  const KINDS = [["start", "시작"], ["auto", "자동 전달"], ["decision", "결정 필요"], ["resume", "재개"], ["auto", "자동 전달"], ["verify", "최종 확인 요청"], ["done", "완료"], ["stop", "멈춤"]];
  const hub = new Map(rooms.map((id) => [id, []]));
  for (let i = 0; i < LEADERS; i++) {
    const leader = `lead-perf-${String(i).padStart(3, "0")}`, room = rooms[i % ROOMS], h = hub.get(room);
    const items = [...KINDS, ...KINDS].map(([kind, word], k) => { // the leaders of one channel report close together (bursts, as in the real one)
      const ms = t0 + Math.floor(i / ROOMS) * 3 * MIN + (i % ROOMS) * 7 * MIN + k * 2 * MIN, title = `[${leader}] ${word}`;
      const body = `- 핵심: ${leader} 작업 ${k}단계 진행 (이슈 #${1000 + i}, 브랜치 feature/${i}-perf)\n- 다음: 테스트 ${k}개 확인 뒤 보고`;
      h.push({ ms: ms + 20e3, o: { ts: iso(ms + 20e3), kind: "me", text: `<hc from="${leader}">${title}\n${body}</hc>`, src: "hook", pid: `p-${i}-${k}` } });
      h.push({ ms: ms + MIN, o: { ts: iso(ms + MIN), kind: "say", text: `${leader} ${word} 보고 왔습니다. ${leader} 작업 ${k}단계 진행`, src: "hook", pid: `p-${i}-${k}` } });
      if (k % 3 === 0) h.push({ ms: ms + 2 * MIN, o: { ts: iso(ms + 2 * MIN), kind: "me", text: `${leader} 진행 상황 알려 줘 ${k}`, src: "hook", pid: `q-${i}-${k}` } });
      return JSON.stringify({ v: 1, ts: iso(ms), leader, terminal: `t${i}`, kind, title, body, link: "", po: room });
    });
    fs.writeFileSync(path.join(dir, `${leader}.jsonl`), `${items.join("\n")}\n`);
  }
  for (const [id, h] of hub) fs.writeFileSync(path.join(dir, "po", `${id}.jsonl`), `${h.sort((a, b) => a.ms - b.ms).map((x) => JSON.stringify(x.o)).join("\n")}\n`);
  return rooms;
}
test("#226 perf: a real-size history renders within the host's time for one render, later frames reuse the work (unread counts included)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-perf-"));
  try {
    const rooms = perfInbox(dir);
    const terms = rooms.map((id, r) => ({ name: `po-${id}`, address: `${r}:po`, title: `PO · ${id}`, labels: { role: "po", po: id }, status: "idle" }));
    for (let i = 0; i < 20; i++) terms.push({ name: `lead-perf-${String(i).padStart(3, "0")}`, address: `t${i}`, parent: `${i % rooms.length}:po`, title: `lead-perf-${i}`, labels: { role: "leader" }, status: "idle" });
    execDir.dir = dir;
    const { d, cx, store } = await ready("main", terms);
    const po = d.data.po ?? {}, all = Object.values(po).flat();
    assert.ok(d.data.leaders.length >= 190, `leaders read: ${d.data.leaders.length}`);
    assert.ok(all.length >= 2500, `hub lines read: ${all.length}`);
    assert.ok(all.filter((x) => x.me && x.from).length >= 1000, "most of them <hc> copies");
    store.set("inbox.po", rooms[0]);
    const ms = (f) => { const a = performance.now(); f(); return performance.now() - a; };
    const runs = {};
    for (const section of ["channel", "inbox", "agents"]) {
      d.nav = { section, channel: section === "channel" ? rooms[0] : null, thread: null };
      runs[section] = Array.from({ length: 5 }, () => ms(() => d.render(cx)));
    }
    // every room's unread count from scratch (what each frame did for every tab before #226), then the tabs' kept counts
    const H = require(path.join(ROOT, "mods/inbox/inbox.cjs"));
    const leaders = d.data.leaders.map((s) => ({ s, owner: s.po }));
    const pure = ms(() => { for (const id of rooms) H.roomUnread(id, leaders, po[id] ?? [], 0); });
    d.unCache?.clear();
    const cold = ms(() => d.view());
    const warm = Array.from({ length: 5 }, () => ms(() => d.view()));
    const f = (a) => a.map((x) => x.toFixed(1)).join(" ");
    t.diagnostic(`render ms: channel ${f(runs.channel)} | inbox ${f(runs.inbox)} | agents ${f(runs.agents)}`);
    t.diagnostic(`roomUnread x${rooms.length} rooms ${pure.toFixed(1)} ms; view() with no kept counts ${cold.toFixed(1)} ms, then ${f(warm)}`);
    assert.ok(runs.channel[0] < 300, `first render ${runs.channel[0]} ms`);
    for (const [s, r] of Object.entries(runs)) {
      const later = Math.max(...r.slice(1));
      assert.ok(later < Math.max(25, runs.channel[0] / 3), `${s}: later frames reuse the work: ${f(r)}`);
    }
    assert.ok(Math.max(...warm) < Math.max(10, cold / 3), `view() reuses the tabs' unread counts: cold ${cold}, warm ${f(warm)}`);
  } finally {
    execDir.dir = null;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- #267: in the app every shared() read copies the stored value out of the host (inbox.chat ~50 KB); one draw read leader.names ~24 times
// and inbox.chat 3 times, and the cold draw after a load ran past the host's ~50 ms cut. A draw now reads each key from the host at most once.
test("#267 a draw reads each shared key from the host at most once; outside a draw every read goes to the host", async () => {
  const { d, cx, store } = await ready("main");
  store.set("inbox.po", "herdr-mods");
  const reads = new Map();
  const get = Map.prototype.get;
  store.get = (k) => { reads.set(k, (reads.get(k) ?? 0) + 1); return get.call(store, k); };
  for (const section of ["channel", "inbox", "agents"]) {
    for (const thread of section === "channel" ? [null, "lead-agent-templates"] : [null]) {
      d.nav = { section, channel: "herdr-mods", thread, threadRoom: thread ? "herdr-mods" : undefined };
      d.render(cx);
      reads.clear();
      d.render(cx);
      const many = [...reads].filter(([, n]) => n > 1);
      assert.deepEqual(many, [], `${section}${thread ? " thread" : ""}: keys read more than once in one draw`);
      assert.ok(reads.has("inbox.chat") && reads.has("leader.names"), `${section}: the draw still reads the host: ${[...reads.keys()]}`);
    }
  }
  reads.clear(); // after the draw: a timer or a click reads the host fresh (a write since then shows)
  store.set("inbox.chat", [{ id: "x267", po: "herdr-mods", text: "새 글", ts: new Date().toISOString() }]);
  assert.equal(d.recordOf("x267")?.text, "새 글");
  assert.equal(d.recordOf("x267")?.text, "새 글");
  assert.equal(reads.get("inbox.chat"), 2);
});
test("#267 a write drops the draw's copy of its key, a cut draw stops serving its copies, and slow draws log the shared reads", () => {
  const put = /function putShared\(key, value\) \{\n  SHARED_EPOCH\+\+;\n  SH\.m\.delete\(key\);/;
  assert.match(MAIN, put);
  assert.match(MAIN, /function sharedNow\(key\) \{\n  if \(!SH\.on \|\| Date\.now\(\) - SH\.at > SH_MAX_MS\) return shared\(key\);/);
  assert.match(MAIN, /drawStart\(\); shStart\(t0\);/);
  assert.match(MAIN, /drawEnd\(\); shEnd\(\); \}/);
  assert.match(MAIN, /this\.rOpen = 0; shEnd\(\);/);
  assert.match(MAIN, /shared=\$\{SH\.n\}x\/\$\{SH\.ms\}ms/);
  assert.match(MAIN, /reads=\$\{SH\.n\}x\/\$\{SH\.ms\}ms/);
  // a read-modify-write still reads the host: no put of a key after a sharedNow read of the same key
  for (const line of MAIN.split("\n")) {
    const m = /putShared\((\w+),/.exec(line);
    if (m) assert.ok(!line.includes(`sharedNow(${m[1]})`), `read-modify-write through the draw cache: ${line.trim().slice(0, 120)}`);
  }
});

// ---- #233: 터미널 보기 in both toolbars, and Esc closes an open thread from any focus inside the inbox
// the icons drawn in one render: id -> {path, tip, click}
function iconsOf(d) {
  const got = {};
  const oi = d.iconBtn.bind(d);
  d.iconBtn = (t, id, path, tip, onClick, o) => { got[id] = { path, tip, click: onClick }; return oi(t, id, path, tip, onClick, o); };
  return got;
}
function tpCalls(d) {
  const calls = [];
  d.tpOpen = (...a) => { calls.push(a.slice(0, 2).concat(a.slice(3))); return "preview"; };
  return calls;
}
const ESC = { key: "escape" };
const keyCx = () => { const c = { stops: 0, notifies: 0, stop_propagation() { c.stops++; }, notify() { c.notifies++; } }; return c; };
// a text box state with real listeners (the test runtime's states are one loose stand-in)
function fakeBox(value = "") {
  const on = {};
  const st = { v: value, on: (ev, fn) => { (on[ev] ??= []).push(fn); }, value: () => st.v, fire: (ev) => (on[ev] ?? []).forEach((f) => f({}, {})) };
  return st;
}
function fakeHandle() { const h = { focused: false, calls: 0, focus() { h.calls++; h.focused = true; }, is_focused: () => h.focused }; return h; }
async function leadThread(terms = TERMS) {
  const r = await ready("main", terms);
  r.store.set("inbox.po", "herdr-mods");
  r.d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  r.d.openThread("lead-agent-templates", r.cx);
  r.d.render(r.cx);
  assert.equal(r.d.nav.thread, "lead-agent-templates");
  return r;
}

test("#233 room toolbar: 터미널 보기 (cr-term) draws beside the power icon and its click opens the room's 코디네이터 terminal", async () => {
  const { d, cx, store } = await ready("main");
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const got = iconsOf(d), calls = tpCalls(d);
  d.render(cx);
  assert.ok(got["cr-term"], "drawn");
  assert.match(got["cr-term"].path, /icons\/terminal\.svg$/);
  assert.match(got["cr-term"].tip, /^터미널 보기 \(코디네이터 터미널\): /);
  got["cr-term"].click(cx);
  assert.deepEqual(calls, [["herdr-mods", "1:po"]]);
});

test("#233 room toolbar: in a thread and in solo mode there is no cr-term (the same rule as the power icon)", async () => {
  const { d, cx } = await leadThread();
  const got = iconsOf(d);
  d.render(cx);
  assert.ok(!got["cr-term"] && !got["cr-open"], "a thread's toolbar has no room icons");
  assert.ok(got["thread-term"], "it has its own 터미널 보기");
});

test("#233 thread toolbar: a leader's thread has 터미널 보기 (thread-term) and its click opens that leader's terminal in the thread", async () => {
  const { d, cx } = await leadThread();
  const got = iconsOf(d), calls = tpCalls(d);
  d.render(cx);
  assert.ok(got["thread-term"], "drawn");
  assert.match(got["thread-term"].path, /icons\/terminal\.svg$/);
  assert.match(got["thread-term"].tip, /^터미널 보기 \(agent templates 터미널\): /);
  got["thread-term"].click(cx);
  assert.deepEqual(calls, [["herdr-mods", "t1kn", "herdr-mods\u0001t:lead-agent-templates", "agent templates"]]);
});

test("#233 thread toolbar: a message's thread opens its tagged leader's terminal; with the 코디네이터 chip, the room's 코디네이터 terminal", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  const th = rootOf(d.view());
  d.openThread(th.key, cx, "m");
  let got = iconsOf(d);
  const calls = tpCalls(d);
  d.render(cx);
  got["thread-term"].click(cx);
  assert.deepEqual(calls.at(-1), ["herdr-mods", "t1kn", `herdr-mods\u0001m:${th.key}`, "agent templates"]);
  d.nav = { ...d.nav, threadLead: "", threadPin: true }; // the 코디네이터 chip (its x pins the choice)
  got = iconsOf(d);
  d.render(cx);
  assert.match(got["thread-term"].tip, /^터미널 보기 \(코디네이터 터미널\): /);
  got["thread-term"].click(cx);
  assert.deepEqual(calls.at(-1), ["herdr-mods", "1:po", `herdr-mods\u0001m:${th.key}`, "코디네이터"]);
});

test("#233 no terminal: both 터미널 보기 icons are dim, say why and do nothing", async () => {
  const { d, cx } = await leadThread([TERMS[0]]); // the leader's terminal is gone
  let got = iconsOf(d);
  const calls = tpCalls(d);
  d.render(cx);
  assert.match(got["thread-term"].tip, / — agent templates의 터미널이 지금 없습니다$/);
  got["thread-term"].click(cx);
  assert.equal(calls.length, 0);
  // the room with its 코디네이터 known but its terminal gone for a moment: the icon stays, dim
  d.closeThread(cx);
  const k = d.restartCtx(d.view());
  d.restartCtx = () => ({ ...k, po: "", offRoom: false });
  got = iconsOf(d);
  d.render(cx);
  assert.match(got["cr-term"].tip, / — 이 방의 코디네이터 터미널이 지금 없습니다$/);
  got["cr-term"].click(cx);
  assert.equal(calls.length, 0);
});

test("#233 the main screen's shell holds the keyboard: it tracks navH, its key handler closes the thread on Esc, a press outside it is noted", async () => {
  const { d, cx, log } = await leadThread();
  d.navH = fakeHandle();
  log.length = 0;
  d.render(cx);
  const shell = log.filter((st) => st.track_focus);
  assert.equal(shell.length, 1, "one element tracks a focus handle");
  assert.equal(shell[0].track_focus, d.navH, "the shell tracks its own handle");
  assert.equal(typeof shell[0].on_key_down, "function", "and takes the keys on its focus path");
  d.pressOut = false;
  shell[0].on_mouse_down_out({}, cx);
  assert.equal(d.pressOut, true, "a press outside the shell is noted");
  const c = keyCx();
  shell[0].on_key_down(ESC, c);
  assert.equal(d.nav.thread, null, "Esc through the shell's handler closes the thread");
  assert.equal(c.stops, 1);
});

test("#233 Esc root cause: after a press on the list / a bubble / a button (no text box takes the keyboard) the shell takes it, and Esc closes the thread", async () => {
  const { d, cx } = await leadThread();
  const later = [];
  cx.timer = { every() {}, after: (ms, fn) => { if (ms === 150) later.push(fn); } }; // NAV_FOCUS_MS only
  d.navH = fakeHandle();
  d.render(cx);
  assert.equal(d.shellOn, true, "the main screen drew its shell");
  d.pointerUp(cx, { click_count: 1 }); // a click on a bubble or the list
  assert.equal(later.length, 1);
  later[0]();
  assert.equal(d.navH.calls, 1, "the shell took the keyboard");
  const c = keyCx();
  d.navKey(ESC, c);
  assert.equal(d.nav.thread, null, "the thread closed");
  assert.equal(c.stops, 1);
});

test("#233 shell focus is not taken: a press outside the shell, a held selection, a drawn text box with the keyboard, the panel copy", async () => {
  const { d, cx } = await leadThread();
  const later = [];
  cx.timer = { every() {}, after: (ms, fn) => { if (ms === 150) later.push(fn); } }; // NAV_FOCUS_MS only
  d.navH = fakeHandle();
  d.render(cx);
  d.pressOut = true; d.pointerUp(cx, {}); // a press outside (on another pane)
  assert.equal(later.length, 0);
  d.pointerUp(cx, {}); later.pop()();
  d.navH.focused = false; d.navH.calls = 0;
  d.ui.sel = true; assert.equal(d.navFocus(), false, "a held selection keeps its place"); d.ui.sel = false;
  const box = fakeBox(); d.kbWatch(box, "card", "lead-agent-templates"); box.fire("focus"); d.kbDrawn.add(box);
  assert.equal(d.navFocus(), false, "a drawn text box keeps the keyboard");
  d.kbDrawn = new Set(); assert.equal(d.navFocus(), true, "a box no longer drawn does not hold it back");
  box.fire("blur"); assert.equal(d.kbBox, null);
  d.shellOn = false; d.navH.focused = false; assert.equal(d.navFocus(), false, "not drawn by mainShell (the panel copy)");
});

test("#233 Esc in a thread from the thread's input, the card answer box, the main input (channel + side thread), and with nothing focused", async () => {
  for (const kind of ["chat", "card", "main", "none"]) {
    host.live = kind === "main";
    let r;
    try { r = await leadThread(); } finally { host.live = false; }
    const { d, cx } = r;
    if (kind === "main") {
      // the real composer: in a wide window the thread is a pane beside the channel and carries the one composer (d.chat)
      d.navH = fakeHandle();
      d.render(cx);
      assert.equal(d.threadBeside(), true, "main: the thread is a side pane of the channel");
      assert.ok(d.kbDrawn.has(d.chat), "main: the composer is drawn");
      d.chat.fire("focus");
      d.chat.type("다 됐어요?");
      assert.equal(d.chatFocus, true);
      assert.equal(d.navFocus(), false, "main: the composer keeps the keyboard");
    }
    if (kind === "chat" || kind === "card") { const box = fakeBox("다 됐어요?"); d.kbWatch(box, kind, "lead-agent-templates"); box.fire("focus"); d.kbDrawn.add(box); }
    const c = keyCx();
    d.navKey(ESC, c);
    assert.equal(d.nav.thread, null, `${kind}: closed`);
    assert.equal(c.stops, 1, `${kind}: the Esc is used`);
  }
});

test("#233 Esc: a popup closes first (chDlg, chMenu, menu), a busy dialog holds it, the next Esc closes the thread", async () => {
  for (const key of ["chDlg", "chMenu", "menu"]) {
    const { d } = await leadThread();
    d[key] = { kind: "x" };
    d.navKey(ESC, keyCx());
    assert.equal(d[key], null, `${key} closed first`);
    assert.equal(d.nav.thread, "lead-agent-templates", `${key}: the thread stays`);
    d.navKey(ESC, keyCx());
    assert.equal(d.nav.thread, null, `${key}: then the thread`);
  }
  const { d } = await leadThread();
  d.chDlg = { busy: true };
  const c = keyCx();
  d.navKey(ESC, c);
  assert.ok(d.chDlg && d.nav.thread, "a busy dialog holds everything");
});

test("#233 Esc: the thread's preview closes first, then the thread; a room preview is not the thread's", async () => {
  const { d } = await leadThread();
  d.tp = { room: "herdr-mods", po: "t1kn", where: d.tpThreadWhere(d.view()), who: "agent templates", text: "x", failed: false };
  assert.equal(d.tpVisible(d.view()), true);
  d.navKey(ESC, keyCx());
  assert.equal(d.tp, null, "the preview closed");
  assert.equal(d.nav.thread, "lead-agent-templates");
  d.navKey(ESC, keyCx());
  assert.equal(d.nav.thread, null);
  // a room preview (not drawn in the thread) does not take the Esc, and stays for the room
  const r = await leadThread();
  r.d.tp = { room: "herdr-mods", po: "1:po", where: "herdr-mods", who: "코디네이터", text: "x", failed: false };
  r.d.navKey(ESC, keyCx());
  assert.equal(r.d.nav.thread, null);
  assert.ok(r.d.tp, "the room's preview stays");
  // the thread's preview goes with its thread
  const q = await leadThread();
  q.d.tp = { room: "herdr-mods", po: "t1kn", where: q.d.tpThreadWhere(q.d.view()), who: "agent templates", text: "x", failed: false };
  q.d.closeThread(q.cx);
  assert.equal(q.d.tp, null);
});

test("#233 Esc: an IME composition takes the first Esc (fresh Hangul in the focused box), the next one closes the thread", async () => {
  const { d } = await leadThread();
  const box = fakeBox(""); d.kbWatch(box, "chat"); box.fire("focus"); d.kbDrawn.add(box);
  box.v = "안녕"; box.fire("change");
  const c = keyCx();
  d.navKey(ESC, c);
  assert.equal(d.nav.thread, "lead-agent-templates", "the composition got it");
  assert.equal(c.stops, 0, "not used here: it goes on to the box");
  d.navKey(ESC, keyCx());
  assert.equal(d.nav.thread, null, "the second Esc closes the thread");
  // Latin text, or Hangul typed a while ago: no hold
  const r = await leadThread();
  const b2 = fakeBox(""); r.d.kbWatch(b2, "chat"); b2.fire("focus"); r.d.kbDrawn.add(b2);
  b2.v = "hello"; b2.fire("change");
  r.d.navKey(ESC, keyCx());
  assert.equal(r.d.nav.thread, null);
});

// the shell's timers (NAV_FOCUS_MS) of a draw, in order
function navTimers(cx) {
  const later = [];
  cx.timer = { every() {}, after: (ms, fn) => { if (ms === 150) later.push(fn); } };
  return later;
}
const AREA = { id: "root", children: [{ id: "desk" }, { id: "inbox-term" }] }; // a UI-mode layout with the terminal area (TERM_AREA_ID)

test("#233 터미널 보기 gives the keyboard to the terminal: that click's release does not take it back for the shell (area and window, either order)", async () => {
  for (const area of [true, false]) {
    for (const upFirst of [false, true]) {
      const tag = `${area ? "area" : "window"}, ${upFirst ? "release first" : "click first"}`;
      host.layout = area ? AREA : null;
      host.runs = [];
      try {
        const { d, cx } = await leadThread();
        const later = navTimers(cx);
        d.navH = fakeHandle();
        const got = iconsOf(d);
        d.render(cx);
        if (upFirst) d.pointerUp(cx, { click_count: 1 });
        got["thread-term"].click(cx); // the real tpOpen -> tpWindow -> termKeys
        if (!upFirst) d.pointerUp(cx, { click_count: 1 });
        assert.ok(host.runs.some(([m, a]) => m === "pane.focus" && a?.terminal === "t1kn"), `${tag}: the leader's terminal got the keyboard`);
        assert.equal(host.runs.some(([m]) => m === "layout.show"), area, `${tag}: the area is shown only on the area path`);
        assert.equal(later.length, 1);
        later[0]();
        assert.equal(d.navH.calls, 0, `${tag}: the shell did not take the keyboard back`);
        // a click some time later (past NAV_TERM_MS) on the list gives it to the shell again
        const now = Date.now;
        Date.now = () => now() + 700;
        try { d.pointerUp(cx, {}); later.at(-1)(); } finally { Date.now = now; }
        assert.equal(d.navH.calls, 1, `${tag}: a later click does`);
      } finally { host.layout = null; host.runs = null; }
    }
  }
});

test("#233 shell focus: only the last release's timer acts, and a drag's release clears a press-outside mark", async () => {
  const { d, cx } = await leadThread();
  const later = navTimers(cx);
  d.navH = fakeHandle();
  d.render(cx);
  d.pointerUp(cx, {});
  d.pointerUp(cx, {});
  assert.equal(later.length, 2);
  later[0]();
  assert.equal(d.navH.calls, 0, "an older release's timer does nothing");
  later[1]();
  assert.equal(d.navH.calls, 1, "the last one does");
  // a press outside, then a release that ends a drag (it returns early): the mark is cleared anyway
  d.navH.focused = false;
  d.pressOut = true;
  d.rdrag = { x: 0 };
  d.roomDragEnd = () => { d.rdrag = null; };
  d.pointerUp(cx, {});
  assert.equal(d.pressOut, false, "the drag's release cleared the mark");
  assert.equal(later.length, 2, "a drag's release schedules nothing");
  d.pointerUp(cx, {}); // the next click inside the shell
  assert.equal(later.length, 3);
  later[2]();
  assert.equal(d.navH.calls, 2, "the next click inside gives the shell the keyboard");
});

test("#233 Esc and the IME hold: the mod's own set_value is no edit, and a Hangul edit a moment before is no composition", async () => {
  host.live = true;
  let r;
  try { r = await leadThread(); } finally { host.live = false; }
  const { d, cx } = r;
  d.render(cx);
  d.chat.fire("focus");
  // the mod writes Hangul into the composer (a draft restore): its change event comes inside set_value
  d.ownSet(d.chat, "안녕하세요");
  let c = keyCx();
  d.navKey(ESC, c);
  assert.equal(d.nav.thread, null, "set_value inside: one Esc closes the thread");
  assert.equal(c.stops, 1);
  // a box whose change event comes just after the set_value (not inside it)
  const q = await leadThread();
  const box = fakeBox("");
  box.set_value = (x) => { box.v = x; };
  q.d.kbWatch(box, "card", "lead-agent-templates"); box.fire("focus"); q.d.kbDrawn.add(box);
  q.d.ownSet(box, "답을 적는 중");
  box.fire("change");
  q.d.navKey(ESC, keyCx());
  assert.equal(q.d.nav.thread, null, "change right after set_value: one Esc closes the thread");
  // the person typed Hangul and paused: the Esc 200 ms later is not the composition's
  const p = await leadThread();
  const b2 = fakeBox(""); p.d.kbWatch(b2, "chat"); b2.fire("focus"); p.d.kbDrawn.add(b2);
  b2.v = "안녕"; b2.fire("change");
  p.d.kbBox.at = Date.now() - 200;
  c = keyCx();
  p.d.navKey(ESC, c);
  assert.equal(p.d.nav.thread, null, "a pause before the Esc: one Esc closes the thread");
  assert.equal(c.stops, 1);
  // the person's own Hangul edit right before the Esc is still held once
  const h = await leadThread();
  const b3 = fakeBox(""); h.d.kbWatch(b3, "chat"); h.d.kbDrawn.add(b3); b3.fire("focus");
  b3.v = "안녕"; b3.fire("change");
  h.d.navKey(ESC, keyCx());
  assert.equal(h.d.nav.thread, "lead-agent-templates", "a fresh composition still takes the first Esc");
});

test("#233 Esc keeps the drafts: the thread's input text and a card's answer stay", async () => {
  const { d, cx } = await leadThread();
  let chatSet = 0;
  const chat = d.chat;
  d.chat = new Proxy(chat, { get: (t, k) => (k === "set_value" ? () => { chatSet++; } : t[k]) });
  const roomDrafts = JSON.stringify([...(d.roomDrafts?.entries?.() ?? [])]);
  d.navKey(ESC, keyCx());
  assert.equal(d.nav.thread, null);
  assert.equal(chatSet, 0, "the input's text is not touched");
  assert.equal(JSON.stringify([...(d.roomDrafts?.entries?.() ?? [])]), roomDrafts);
  d.chat = chat;
  d.render(cx);
});

test("#241 스페이스 section: the rows draw in the wide and the narrow sidebar on the single-use runtime; a click selects the space and opens its channel; the counts come in the background", async () => {
  const SP = "sp0000000000000000000000000000test"; // the fixture channel's space
  host.spaces = [
    { id: "sp-other", index: 2, name: "🚀 other", folder: "/repo/other", machine: null, branch: "main", active: false, status: "working", tabs: [] },
    { id: SP, index: 1, name: "herdr-mods", folder: "/repo/herdr-mods", machine: null, branch: "feature/x", active: true, status: null, tabs: [] },
    { id: "sp-remote", index: 3, name: "remote", folder: "/r", machine: "mac-2", branch: "main", active: false, status: null, tabs: [] },
  ];
  const reads = [];
  host.git = (args, opts) => { reads.push(opts?.cwd); return Promise.resolve(opts?.cwd === "/repo/herdr-mods" ? { code: 0, stdout: "2\t5\n", stderr: "" } : { code: 128, stdout: "", stderr: "fatal: no upstream" }); };
  host.runs = [];
  try {
    const { d, cx, log, store } = await ready("main", WAITING);
    store.set("inbox.po", "herdr-mods");
    d.nav = { section: "inbox", channel: null, thread: null };
    d.onSize(1400, cx);
    d.narrow = false;
    const drawn = () => log.filter((x) => /^sp-/.test(x.id ?? "")).map((x) => x.id);
    const soon = []; // #313: the git reads start from a 0ms timer after the draw, not inside it
    cx.timer = { every() {}, after: (ms, fn) => { if (ms === 0) soon.push(fn); } };
    log.length = 0;
    d.render(cx);
    assert.equal(reads.length, 0, "#313: the draw itself starts no git read");
    assert.deepEqual(drawn(), ["sp-head", "sp-fold", "sp-add", "sp-m-local", "sp-add-local", `sp-${SP}`, "sp-sp-other", "sp-m-r-mac-2", "sp-add-r-mac-2", "sp-sp-remote"],
      "#243: every machine's spaces, in index order, under a sub-header per machine (this computer first)");
    while (soon.length) soon.shift()(cx);
    await Promise.all(cx.jobs);
    assert.deepEqual(reads.sort(), ["/repo/herdr-mods", "/repo/other"], "one git read per local folder");
    log.length = 0;
    d.render(cx);
    assert.ok(log.some((x) => (x.texts ?? []).includes("feature/x ↑2 ↓5")), "the counts show under the row once read");
    assert.ok(log.some((x) => (x.texts ?? []).includes("main")), "a failed read leaves the plain branch");
    const n = reads.length;
    d.render(cx);
    await Promise.all(cx.jobs);
    assert.equal(reads.length, n, "no new read within SP_GIT_MS");
    const r = d.spRows(d.navFacts(d.view())).find((x) => x.id === SP);
    assert.equal(r.channel?.id, "herdr-mods");
    d.spaceOpen(r, cx);
    assert.deepEqual(host.runs.find((a) => a[0] === "space.select"), ["space.select", { id: SP }]);
    assert.equal(d.nav.section, "channel");
    assert.equal(d.nav.channel, "herdr-mods");
    host.osa = () => Promise.resolve({ code: 1, stdout: "", stderr: "User canceled." }); // #362: the picker cancelled makes nothing
    await d.spaceNew();
    assert.equal(host.runs.find((a) => a[0] === "space.new"), undefined);
    host.osa = () => Promise.resolve({ code: 0, stdout: "/tmp/new-repo/\n", stderr: "" });
    await d.spaceNew();
    assert.deepEqual(host.runs.find((a) => a[0] === "space.new"), ["space.new", { folder: "/tmp/new-repo" }]);
    d.spFold = true;
    log.length = 0;
    d.render(cx);
    assert.deepEqual(drawn().filter((x) => x.startsWith("sp-sp")), [`sp-${SP}`], "folded: only the active space");
    d.spFold = false;
    d.narrow = true;
    log.length = 0;
    d.render(cx);
    assert.deepEqual(drawn(), ["sp-add", `sp-${SP}`, "sp-sp-other", "sp-sp-remote"], "narrow: the + and one cell per space, a flat list");
    d.narrow = false;
  } finally {
    host.spaces = null; host.git = null; host.runs = null; host.osa = null;
  }
});

test("#243 스페이스 section: drag to reorder runs space.move; a release on the same row selects it; right-click opens the space menu; remote machines get sub-headers with their own +", async () => {
  const A = "sp-a", B = "sp-b", C = "sp-c";
  host.spaces = [
    { id: A, index: 1, name: "a", folder: "/repo/a", machine: null, branch: "main", active: true, status: null, tabs: [] },
    { id: B, index: 2, name: "b", folder: "/repo/b", machine: null, branch: "main", active: false, status: null, tabs: [] },
    { id: C, index: 3, name: "c", folder: "/repo/c", machine: null, branch: "main", active: false, status: null, tabs: [] },
  ];
  host.runs = [];
  host.overlays = [];
  try {
    const { d, cx, log, store } = await ready("main", WAITING);
    store.set("inbox.po", "herdr-mods");
    d.nav = { section: "inbox", channel: null, thread: null };
    d.onSize(1400, cx);
    d.narrow = false;
    const drawn = () => log.filter((x) => /^sp-/.test(x.id ?? "")).map((x) => x.id);
    const draw = () => { log.length = 0; d.render(cx); };
    const row = (id) => { const st = log.find((x) => x.id === `sp-${id}`); assert.ok(st?.mouse, `row ${id} has mouse handlers`); return st.mouse; };
    draw();
    assert.deepEqual(drawn(), ["sp-head", "sp-fold", "sp-add", `sp-${A}`, `sp-${B}`, `sp-${C}`], "local spaces only: no machine sub-header, the old look");
    // drag A onto C: the move goes to C's place in the host's list (index 3)
    row(A)["on_mouse_down:left"]({}, cx);
    row(C).move({ pressed_button: "left" }, cx);
    assert.equal(d.spOver, C, "C is the drop target");
    draw();
    row(C)["on_mouse_up:left"]({}, cx);
    assert.deepEqual(host.runs.filter((a) => a[0] === "space.move"), [["space.move", { id: A, index: 3 }]]);
    assert.equal(host.runs.some((a) => a[0] === "space.select"), false, "a drop is no click");
    assert.equal(d.spPress, null, "the press ends with the drop");
    // a press and release on the same row: the click (space.select), no move
    host.runs.length = 0;
    draw();
    row(B)["on_mouse_down:left"]({}, cx);
    row(B)["on_mouse_up:left"]({}, cx);
    assert.deepEqual(host.runs.find((a) => a[0] === "space.select"), ["space.select", { id: B }]);
    assert.equal(host.runs.some((a) => a[0] === "space.move"), false);
    // a press released outside the rows (the next move with no button held) ends without a move
    host.runs.length = 0;
    draw();
    row(B)["on_mouse_down:left"]({}, cx);
    d.pointer({ pressed_button: null }, cx);
    assert.equal(d.spPress, null);
    assert.equal(host.runs.length, 0);
    // a release between the rows: the section's own on_mouse_up ends the press
    draw();
    row(B)["on_mouse_down:left"]({}, cx);
    log.find((x) => x.id === "spaces-section").mouse["on_mouse_up:left"]({}, cx);
    assert.equal(d.spPress, null);
    assert.equal(host.runs.length, 0);
    // right-click: the menu mod's space popup
    draw();
    row(B)["on_mouse_down:right"]({}, cx);
    assert.deepEqual(host.overlays, [{ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: B } } }]);
    assert.equal(d.spMenu, null);
    // without the overlay: the small menu under the row, its items run space.rename / space.close
    host.overlayFails = true;
    row(B)["on_mouse_down:right"]({}, cx);
    draw();
    assert.deepEqual(drawn().filter((x) => x.startsWith("sp-menu")), [`sp-menu-${B}`, "sp-menu-rename", "sp-menu-folder", "sp-menu-close"]);
    host.runs.length = 0;
    d.spRun("space.rename", { id: B }, "x", cx);
    d.spRun("space.close", { id: B }, "x", cx);
    assert.deepEqual(host.runs, [["space.rename", { id: B }], ["space.close", { id: B }]]);
    d.navKey({ key: "Escape" }, cx);
    assert.equal(d.spMenu, null, "Esc closes the menu");
    host.overlayFails = false;
    // a connected remote machine with no spaces yet: sub-headers, each with its own +
    host.machines = [{ name: null, layout: "ready" }, { name: "mac-2", layout: "ready" }, { name: "mac-3", layout: "unavailable" }];
    host.spaces.push({ id: "sp-r", index: 4, name: "r", folder: "/repo/a", machine: "mac-3", branch: "main", active: false, status: null, tabs: [] });
    draw();
    assert.deepEqual(drawn(), ["sp-head", "sp-fold", "sp-add", "sp-m-local", "sp-add-local", `sp-${A}`, `sp-${B}`, `sp-${C}`, "sp-m-r-mac-2", "sp-add-r-mac-2", "sp-m-r-mac-3", "sp-sp-r"],
      "this computer first, then the machines by name; no + on a machine that is not connected");
    assert.ok(log.some((x) => (x.texts ?? []).includes("이 컴퓨터")) && log.some((x) => (x.texts ?? []).includes("mac-2")), "the sub-header names");
    host.runs.length = 0;
    host.osa = () => Promise.resolve({ code: 0, stdout: "/repo/new/", stderr: "" }); // #362: this computer's + picks the folder first
    log.find((x) => x.id === "sp-add-r-mac-2").click({}, cx);
    log.find((x) => x.id === "sp-add-local").click({}, cx);
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(host.runs.filter((a) => a[0] === "space.new"), [["space.new", { machine: "mac-2" }], ["space.new", { folder: "/repo/new" }]], "each machine's + makes a space there");
    // a drag across machines has no drop target; a remote space's click only selects it
    row(A)["on_mouse_down:left"]({}, cx);
    row("sp-r").move({ pressed_button: "left" }, cx);
    assert.equal(d.spOver, null, "another machine's row is no drop target");
    d.spDragEnd(cx);
    host.runs.length = 0;
    d.nav = { section: "inbox", channel: null, thread: null };
    d.spaceOpen(d.spRows(d.navFacts(d.view())).find((r) => r.id === "sp-r"), cx);
    assert.deepEqual(host.runs.map((a) => a[0]), ["space.select"]);
    assert.equal(d.nav.section, "inbox", "a remote space opens no channel");
    // narrow: a flat list, the remote cell's tooltip names its machine
    d.narrow = true;
    draw();
    assert.deepEqual(drawn().filter((x) => x.startsWith("sp-m-")), [], "narrow: no machine sub-headers");
    assert.ok(drawn().includes("sp-sp-r"));
    assert.match(d.spTip(d.spRows(d.navFacts(d.view())).find((r) => r.id === "sp-r"), "", false), /mac-3의 스페이스/);
    d.narrow = false;
  } finally {
    host.spaces = null; host.runs = null; host.overlays = null; host.machines = null; host.overlayFails = false; host.osa = null;
  }
});
test("#362 폴더 바꾸기: a space in the new folder (same name), moved to the old place; the old space's channels move; the old one closes only when asked and no agent works there", async () => {
  const A = "sp-a", B = "sp-b", NA = "sp-a2", NB = "sp-b2";
  const sp = (id, index, name, folder, status = null) => ({ id, index, name, named: true, folder, machine: null, branch: "main", active: false, status, tabs: [] });
  const base = [sp(A, 1, "a", "/repo/a"), sp(B, 2, "b", "/repo/b", "working")];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-spfolder-"));
  fs.writeFileSync(path.join(dir, "channels.json"), JSON.stringify({ channels: [{ id: "c1", name: "하나", space: A }, { id: "c2", name: "둘", space: B }] }));
  host.spaces = base;
  host.runs = [];
  try {
    const { d, cx } = await ready("main", WAITING);
    cx.timer = { every() {}, after(_ms, f) { setImmediate(f); } };
    execDir.dir = dir;
    const out = [];
    const fin = (text, bad = false) => out.push({ text, bad });
    d.spaceFolderRun(A, "/repo/a", true, cx, fin);
    assert.deepEqual(out, [{ text: "지금과 같은 폴더입니다", bad: true }], "the same folder: nothing runs");
    assert.equal(host.runs.length, 0);
    out.length = 0;
    d.spaceFolderRun(A, "/repo/a2/", true, cx, fin, false);
    assert.deepEqual(host.runs, [["space.new", { folder: "/repo/a2", name: "a", focus: false }]]);
    host.spaces = [...base, sp(NA, 3, "a", "/repo/a2")];
    await Promise.all(cx.jobs);
    assert.deepEqual(host.runs.slice(1), [["space.move", { id: NA, index: 1 }], ["space.close", { id: A }]]);
    assert.equal(out.length, 1); assert.equal(out[0].bad, false);
    assert.match(out[0].text, /채널 1개를 옮겼습니다 · 예전 스페이스를 닫았습니다/);
    const chans = () => JSON.parse(fs.readFileSync(path.join(dir, "channels.json"), "utf8")).channels;
    assert.deepEqual(chans().map((c) => [c.id, c.space]), [["c1", NA], ["c2", B]]);
    // an agent works in the old space: the new space is made and the channels move, but the old one stays open
    host.runs.length = 0; out.length = 0;
    host.spaces = base;
    d.spaceFolderRun(B, "/repo/b2", true, cx, fin, false);
    host.spaces = [...base, sp(NB, 3, "b", "/repo/b2")];
    await Promise.all(cx.jobs);
    assert.deepEqual(host.runs.map((a) => a[0]), ["space.new", "space.move"]);
    assert.match(out[0].text, /에이전트가 일하고 있어 예전 스페이스는 닫지 않았습니다/);
    assert.deepEqual(chans().map((c) => [c.id, c.space]), [["c1", NA], ["c2", NB]]);
    // another machine's space cannot change its folder
    out.length = 0;
    host.spaces = [{ ...sp("sp-r", 1, "r", "/x"), machine: "mac-2" }];
    d.spaceFolderRun("sp-r", "/y", true, cx, fin);
    assert.deepEqual(out, [{ text: "다른 컴퓨터의 스페이스는 폴더를 바꿀 수 없습니다", bad: true }]);
  } finally {
    execDir.dir = null; host.spaces = null; host.runs = null;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#242 실행 중인 에이전트 section: grouped rows draw on the single-use runtime; fold hides the rows; a click opens the terminal; the menu runs its commands", async () => {
  const SP = "sp0000000000000000000000000000test";
  host.spaces = [
    { id: "sp-other", index: 2, name: "other", folder: "/repo/other", machine: null, branch: "main", active: false, status: null, tabs: [{ id: "tab-o" }] },
    { id: SP, index: 1, name: "herdr-mods", folder: "/repo/herdr-mods", machine: null, branch: "main", active: true, status: null, tabs: [{ id: "tab-h" }] },
  ];
  const terms = [
    ...WAITING.map((t) => ({ ...t, agent: "claude-code" })),
    { name: "dev", address: "t9", parent: "t1kn", title: "개발", labels: {}, status: "working", program: { agent: true } }, // a paneless child of the leader
    { name: "lead-solo", address: "t5", title: "lead-solo", agent: "codex", labels: { role: "leader", "herdr.space": "sp-other" }, status: "done" },
    { name: "lead-quit", address: "t7", agent: "zsh", foreground: { name: "zsh", argv: ["/bin/zsh", "-l"] }, labels: { role: "leader", "herdr.space": "sp-other" }, status: "done" }, // its AI quit: a bare shell
    { name: "zsh", address: "t6", labels: {}, status: "idle", program: { agent: false, shell: true }, where: "other / shell" }, // not an agent
  ];
  host.panes = [{ pane: "p1", terminal: "1:po", tab: "tab-h" }, { pane: "p2", terminal: "t1kn", tab: "tab-h" }, { pane: "p3", terminal: "t5", tab: "tab-o" }];
  host.agents = [{ address: "t1kn", space: SP, since: Date.now() - 5 * 60000 }];
  host.runs = [];
  try {
    const { d, cx, log, store } = await ready("main", terms);
    store.set("inbox.po", "herdr-mods");
    d.nav = { section: "inbox", channel: null, thread: null };
    d.onSize(1400, cx);
    d.narrow = false;
    const drawn = () => log.filter((x) => /^ag-/.test(x.id ?? "")).map((x) => x.id);
    // #250: render reads no live host list: the rows come from agPoll (a timer)
    d.agCache = null;
    d.agSig = undefined;
    log.length = 0;
    d.render(cx);
    assert.deepEqual(drawn(), ["ag-head", "ag-fold"], "no poll yet: the header only");
    let asks = 0;
    const soft = d.softNotify.bind(d);
    d.softNotify = (c) => { asks++; soft(c); };
    d.agPoll(cx);
    assert.equal(asks, 1, "the first poll asks for a redraw");
    d.agPoll(cx);
    assert.equal(asks, 1, "the same rows ask for none");
    log.length = 0;
    d.render(cx);
    assert.deepEqual(drawn(), ["ag-head", "ag-fold", `ag-sp-${SP}`, "ag-1:po", "ag-t1kn", "ag-t9", "ag-sp-sp-other", "ag-t5"], "spaces in index order, PO first, children under their parent");
    assert.ok(log.some((x) => (x.texts ?? []).includes("실행 중인 에이전트")), "the header");
    assert.ok(log.some((x) => (x.texts ?? []).includes("4")), "the count");
    assert.ok(log.some((x) => (x.texts ?? []).includes("5m")), "the age from agents().since");
    assert.ok(log.some((x) => (x.texts ?? []).includes("└")), "the tree line");
    const rows = d.agRows();
    assert.deepEqual(rows.map((r) => [r.address, r.depth, r.lead, r.status, r.paneless]), [["1:po", 0, "", "idle", false], ["t1kn", 1, "└", "idle", false], ["t9", 2, " └", "working", true], ["t5", 0, "", "done", false]]);
    // a terminal's title changing (a spinner) is no row change; its status is, and only the next poll sees it
    const t9 = terms.find((x) => x.address === "t9");
    t9.title = "✳ 개발";
    d.agPoll(cx);
    assert.equal(asks, 1, "a title-only change asks for no redraw");
    t9.status = "idle";
    assert.equal(d.agRows().find((r) => r.address === "t9").status, "working", "render keeps the polled rows");
    d.agPoll(cx);
    assert.equal(asks, 2, "a status change asks for one redraw");
    assert.equal(d.agRows().find((r) => r.address === "t9").status, "idle");
    t9.status = "working";
    d.agPoll(cx);
    d.softNotify = soft;
    // fold: the header stays, the rows go
    d.agFold = true;
    log.length = 0;
    d.render(cx);
    assert.deepEqual(drawn(), ["ag-head", "ag-fold"], "folded: only the header");
    d.agFold = false;
    // a click with the terminal area: agent.focus + layout.show, then the keyboard
    host.layout = AREA;
    d.agOpen(rows.find((r) => r.address === "t9"), cx);
    assert.deepEqual(host.runs.find((a) => a[0] === "agent.focus"), ["agent.focus", { terminal: "t9" }]);
    assert.deepEqual(host.runs.find((a) => a[0] === "layout.show"), ["layout.show", { id: "inbox-term" }]);
    assert.ok(host.runs.some(([m, a]) => m === "pane.focus" && a?.terminal === "t9"));
    // without the area: the window (openOverlay), no layout.show
    host.layout = null;
    host.runs.length = 0;
    d.agOpen(rows.find((r) => r.address === "t5"), cx);
    assert.equal(host.runs.some(([m]) => m === "layout.show"), false);
    assert.ok(host.runs.some(([m, a]) => m === "pane.focus" && a?.terminal === "t5"));
    // the right-click menu: drawn under its row; 고정 only for the paneless one
    d.openAgMenu(rows.find((r) => r.address === "t9"), cx);
    log.length = 0;
    d.render(cx);
    assert.deepEqual(drawn().filter((x) => x.startsWith("ag-menu-")), ["ag-menu-t9", "ag-menu-peek", "ag-menu-focus", "ag-menu-keep", "ag-menu-close"]);
    d.openAgMenu(rows.find((r) => r.address === "t5"), cx);
    log.length = 0;
    d.render(cx);
    assert.deepEqual(drawn().filter((x) => x.startsWith("ag-menu-")), ["ag-menu-t5", "ag-menu-peek", "ag-menu-focus", "ag-menu-close"], "a terminal with a pane has no 고정");
    // 닫기: asks first (a working agent gets the warning), cancel keeps it, confirm runs terminal.kill and drops the row at once
    host.runs.length = 0;
    d.openAgMenu(rows.find((r) => r.address === "t9"), cx);
    d.agMenu = { address: "t9", confirm: true };
    log.length = 0;
    d.render(cx);
    assert.deepEqual(drawn().filter((x) => x.startsWith("ag-close-")), ["ag-close-ask", "ag-close-warn", "ag-close-no", "ag-close-yes"], "a working agent: the warning shows");
    d.closeAgMenu(cx, "t9");
    assert.equal(host.runs.some(([m]) => m === "terminal.kill"), false, "cancel runs nothing");
    assert.ok(d.agRows().some((r) => r.address === "t9"), "cancel keeps the row");
    d.agMenu = { address: "t5", confirm: true };
    log.length = 0;
    d.render(cx);
    assert.deepEqual(drawn().filter((x) => x.startsWith("ag-close-")), ["ag-close-ask", "ag-close-no", "ag-close-yes"], "an idle agent: no warning");
    const warnOf = (addr) => { d.agMenu = { address: addr, confirm: true }; log.length = 0; d.render(cx); return log.find((x) => x.id === "ag-close-warn")?.texts?.[0] ?? ""; };
    assert.match(warnOf("1:po"), /중재자/, "the hub gets its own warning");
    assert.match(warnOf("t1kn"), /서브에이전트/, "a leader with sub-agents gets its own warning");
    const blockedRow = d.agRows().find((r) => r.address === "t5");
    blockedRow.status = "blocked";
    assert.match(warnOf("t5"), /답을 기다리는/, "a waiting agent is warned");
    blockedRow.status = "done";
    // the menu's 닫기 item opens the ask and keeps the menu (no command yet)
    d.openAgMenu(rows.find((r) => r.address === "t5"), cx);
    log.length = 0;
    d.render(cx);
    log.find((x) => x.id === "ag-menu-close").click(null, cx);
    assert.deepEqual(d.agMenu, { address: "t5", confirm: true });
    assert.equal(host.runs.some(([m]) => m === "terminal.kill"), false);
    // a failed kill keeps the row
    host.runThrow = ([m]) => m === "terminal.kill";
    d.agClose(rows.find((r) => r.address === "t5"), cx);
    host.runThrow = null;
    assert.ok(d.agRows().some((r) => r.address === "t5"), "a failed kill keeps the row");
    host.runs.length = 0;
    d.agClose(rows.find((r) => r.address === "t5"), cx);
    assert.deepEqual(host.runs.filter(([m]) => m === "terminal.kill"), [["terminal.kill", { terminal: "t5" }]]);
    assert.equal(d.agMenu, null);
    assert.equal(d.agRows().some((r) => r.address === "t5"), false, "the closed row leaves the list at once");
    host.runs.length = 0;
    d.agRun("terminal.keep", { terminal: "t9" }, "x", cx);
    d.agRun("terminal.peek", { terminal: "t9" }, "x", cx);
    assert.deepEqual(host.runs.map((a) => a[0]), ["terminal.keep", "terminal.peek"]);
    d.navKey({ key: "Escape" }, cx);
    assert.equal(d.agMenu, null, "Esc closes the menu");
    // the narrow sidebar draws none of it
    d.narrow = true;
    log.length = 0;
    d.render(cx);
    assert.deepEqual(drawn(), [], "narrow: no agent tree");
    d.narrow = false;
  } finally {
    host.spaces = null; host.panes = null; host.agents = null; host.layout = null; host.runs = null;
  }
});

// #255: opening a long thread (40 replies, 2 pictures in its message) cut its first draw off ("render cut off: ... text views so far=42"). The open
// now writes no shared key (markThread is queued for lateTick), and its first draw builds only the newest THREAD_FIRST_N rows and the root, with no
// picture; the next draw builds the rest and decodes the pictures.
test("#255: a 40-reply thread's first draw is short (root + newest rows, no picture, no shared write, under the cut budget); the next draw has the rest", async () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-render-app-"));
  const old = process.env.HERDR_APP_HOME;
  process.env.HERDR_APP_HOME = app; // the collector's app root: a temp folder, never ~/.config/herdr-app
  try {
    const { d, cx, store, log } = await ready("main");
    store.set("inbox.po", "herdr-mods");
    d.nav = { section: "channel", channel: "herdr-mods", thread: null };
    const v = d.view();
    const th0 = rootOf(v);
    assert.ok(th0?.root, "the person's message is a thread root");
    const L = "lead-agent-templates", root = d.data?.root ?? app;
    const img = (n) => `${String(root).replace(/\/+$/, "")}/data/inbox/img/${n}.png`;
    const top = { ...th0.root, imgs: [img("a1b2c3d4"), img("e5f6a7b8")] };
    const t0 = (Number(top.ms) || Date.now()) + 1000;
    const replies = Array.from({ length: 39 }, (_, i) => ({ key: `say|r${i}`, who: `l:${L}`, leader: L, head: true, ms: t0 + i * 1000, it: { kind: "say", body: `답 ${i}\n둘째 줄`, ms: t0 + i * 1000, ts: "" } }));
    const th = { ...th0, root: top, items: [top, ...replies], replies: 39, mine: undefined };
    const big = { ...v, roots: v.roots.map((x) => (x.key === th0.key ? th : x)) };
    const writes = [];
    const set = store.set.bind(store);
    store.set = (k, x) => { writes.push(k); return set(k, x); };
    d.drawnAt = Date.now();
    d.openThread(th.key, cx, "m");
    const keys = [];
    const oe = d.entryRow.bind(d);
    d.entryRow = (tt, e, ...rest) => { keys.push(e.key); return oe(tt, e, ...rest); };
    d.moreN = new Map([[`${big.pick}\u0001m:${th.key}`, 36]]); // "이전 보기" opened: the full draw has the root too
    log.length = 0;
    const at = Date.now();
    d.rOpen = at;
    d.msgThreadView({}, big, cx);
    d.rOpen = 0;
    const ms = Date.now() - at;
    assert.ok(ms < 600, `the first build is far under CUT_MS: ${ms}ms`);
    assert.deepEqual(writes, [], "no setShared during the open and its first draw");
    const rowKeys = keys.filter((k) => !/^(more|day|new)\|/.test(String(k))); // #324: day dividers and the 새 메시지 line are marks, not rows
    assert.ok(rowKeys.length <= 1 + 4, `the root and the newest THREAD_FIRST_N rows only: ${rowKeys}`);
    assert.equal(rowKeys[0], top.key, "the root is drawn first");
    assert.ok(rowKeys.includes("say|r38"), "the newest reply is drawn");
    assert.equal(log.filter((s) => s.tag === "image").length, 0, "no picture is decoded on the first draw");
    assert.equal(d.dirty, true, "the rest is asked for (the redraw gap applies)");
    assert.equal(d.dirtyWhy, "thread-rest");
    // the next draw: every row and both pictures, and it goes to the end once more
    keys.length = 0;
    log.length = 0;
    d.msgThreadView({}, big, cx);
    const all = keys.filter((k) => !/^(more|day|new)\|/.test(String(k))); // #324: marks are not rows
    assert.equal(all.length, 40, `the root and every reply: ${all.length}`);
    assert.equal(log.filter((s) => s.tag === "image").length, 2, "the root's pictures are drawn now");
    assert.deepEqual(writes, [], "still no setShared while drawing");
    // the queued read marker is written by lateTick once no draw is open and the gap allows
    d.drawnAt = 0;
    d.lateTick(Date.now());
    assert.ok(writes.includes("inbox.threadseen"), `the thread's read marker is written afterwards: ${writes}`);
  } finally {
    if (old === undefined) delete process.env.HERDR_APP_HOME; else process.env.HERDR_APP_HOME = old;
    fs.rmSync(app, { recursive: true, force: true });
  }
});

test("thread list panel: the 스레드 button opens the channel's thread list beside the timeline; a row opens its thread", async () => {
  const { d, cx, store, log } = await ready("main", WORKING);
  store.set("inbox.po", "herdr-mods");
  d.nav = { section: "channel", channel: "herdr-mods", thread: null };
  d.winW = 2400;
  d.thList = true;
  log.length = 0;
  d.render(cx);
  assert.ok(log.some((s) => s.id === "thread-list"), "the list pane is drawn");
  assert.ok(log.some((s) => String(s.id ?? "").startsWith("thl-") && s.id !== "thl-head" && s.id !== "thl-items" && s.id !== "thl-open" && s.id !== "thl-close"), "a thread row");
  const v = d.view();
  const r = threadListOf(v, d);
  assert.ok(r.open.length + r.done.length > 0, "the channel has worker threads");
});
function threadListOf(v, d) { return require("../mods/inbox/inbox.cjs").threadList(v.roots ?? [], d.liveOf(v)); }

test("subchat: a worker's subagent ask (with reaction chips) and answer draw on the single-use runtime", async () => {
  const { d, cx, store } = await ready("main", WAITING);
  store.set("inbox.po", "herdr-mods");
  const v = d.view();
  const L = "lead-agent-templates";
  const t = {};
  const ask = { key: `sub|${L}|a1|${L}`, who: `l:${L}`, leader: L, sub: true, ms: 21, ts: "", head: true, it: { kind: "sub", ms: 21, ts: "", title: "", body: "**PR 리뷰**\ndiff를 봐 줘", from: L, to: "리뷰어", type: "general-purpose", ask: true, rx: [{ emoji: "✅", by: "리뷰어" }] } };
  const ans = { key: `sub|${L}|a1|리뷰어`, who: `l:${L}`, leader: L, sub: true, ms: 22, ts: "", head: true, it: { kind: "sub", ms: 22, ts: "", title: "", body: "지적 1건", from: "리뷰어", to: L, type: "general-purpose", ask: false, rx: [] } };
  const a = d.entryRow(t, ask, v, cx), b = d.entryRow(t, ans, v, cx);
  assert.ok(a && b);
  d.render(cx);
});

test("#492 a coordinator subagent's thread: listed in the thread panel (진행 중 / 해결됨) and its thread view draws on the single-use runtime", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-subt-"));
  try {
    fs.cpSync(FIX, dir, { recursive: true });
    const S = require(path.join(ROOT, "mods/inbox/subchat.cjs"));
    const now = Date.now(), rec = (desc) => ({ type: "general-purpose", desc });
    S.threadRecord(dir, { hook_event_name: "SubagentStart", agent_id: "x1" }, "herdr-mods", rec("리뷰: 문서 현행성"), { now: now - 60000, terminal: "1:po", spawnFill: null });
    S.threadRecord(dir, { hook_event_name: "SubagentStart", agent_id: "x2" }, "herdr-mods", rec("조사: 훅 순서"), { now: now - 50000, terminal: "1:po", spawnFill: null });
    S.threadRecord(dir, { hook_event_name: "SubagentStop", agent_id: "x2", last_assistant_message: "po-hook.cjs 첫 줄" }, "herdr-mods", rec("조사: 훅 순서"), { now: now - 40000, terminal: "1:po" });
    execDir.dir = dir;
    const { d, cx, store } = await ready("main");
    assert.equal(d.data.subThreads.length, 2);
    store.set("inbox.po", "herdr-mods");
    d.nav = { section: "channel", channel: "herdr-mods", thread: null };
    const drawn = { list: 0, sub: 0 }, tl = d.threadListPanel.bind(d), sv = d.subThreadView.bind(d);
    d.threadListPanel = (...a) => { drawn.list++; return tl(...a); };
    d.subThreadView = (...a) => { drawn.sub++; return sv(...a); };
    d.thList = true;
    d.render(cx);
    assert.ok(drawn.list >= 1, "the thread panel drew");
    const v = d.view();
    const H = require(path.join(ROOT, "mods/inbox/inbox.cjs"));
    const list = H.threadList(v.roots ?? [], d.liveOf(v), "", Date.now());
    assert.deepEqual(list.open.filter((r) => r.sub).map((r) => [r.lead, r.task, r.sub.role]), [["sub-x1", "문서 현행성", "리뷰어"]]);
    assert.deepEqual(list.done.filter((r) => r.sub).map((r) => [r.lead, r.summary]), [["sub-x2", "po-hook.cjs 첫 줄"]]);
    d.thList = false;
    for (const id of ["sub-x1", "sub-x2"]) {
      d.openThread(id, cx);
      d.render(cx);
      assert.equal(d.nav.thread, id);
      d.closeThread(cx);
    }
    assert.ok(drawn.sub >= 2, `both sub thread views drew: ${drawn.sub}`);
  } finally {
    execDir.dir = null;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
