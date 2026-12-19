// 대화 화면 (mod id "inbox"): the leaders' reports (~/.herdr-inbox/<leader>.jsonl, written by `report`) and the PO's own lines
// (~/.herdr-inbox/po/<po id>.jsonl).
//  - One PO at a time: a PO terminal carries the labels role=po and po=<id>; the picker lists the live ones and the pick (kept in
//    shared state) decides which leaders' cards, wait counts, "@" menu, chat target and PO lines are shown. A leader belongs to the PO
//    that is its live terminal's parent (else the PO its reports name); the rest sits under "코디네이터 모름", which cannot chat.
//  - The right pane is ONE list: open decision/verify asks pinned on top, then the latest reports (newest first), one short row each
//    (leader, kind badge, first line). A row opens the floating window at that item; the counts are small badges in the pane header.
//  - The window is the chat view, in two lanes:
//  - "결정 필요": leaders whose terminal has a wait label (decision|verify): their last decision/verify report, with
//    "링크 열기", "확인 완료" (verify only) and "답 쓰기".
//  - "결과 보고": every other report (done, stop, ...) as per-leader bubbles, newest first.
// A leader's name opens `terminal.peek` on its terminal. An answer is delivered as real user input: the line goes on the clipboard,
// the PO pane (the leader terminal's parent, only when it has the label role=po) is focused and the clipboard is pasted into it
// (terminal.paste). The answer buttons leave Enter to the person, which doubles as a last check. Files are read by inbox.cjs; this mod
// only reads them.
// The chat box is different: Enter there sends AND submits. The text goes in the same way (clipboard, focus, terminal.paste: the PO sees
// it as the person's own typing), then Enter is pressed with `hc keys <PO> enter` (herdr.d.ts hc(); `hc keys --help`: "Press named
// keys", no <hc from=...> tag, which the tagged send command adds). Shift+Enter is a line break; the line breaks stay in the paste.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, TextView, ScrollHandle, Scrollbar } from "gpui-base";
import { newSpaceArgs, reopenSpaceArgs, withAccount, PICK_FOLDER } from "./newspace.js";
import { spaceRows, spaceGroups, spaceMove, spaceDropSide, anySpace, spaceBadge, gitTail, parseAheadBehind, spaceColor, spaceStatus, SP_GIT_MS, AHEAD_BEHIND, spaceFolder, spaceBusy, spaceFolderPlan, spaceMade, spaceCwd } from "./spacelist.js";
import { agentRows, hubChannelName, agentGroups, agentSplit, agStamps, agAge, roomSubtitle, roomWorkers, AG_STATUS_LABEL, AG_KIND_FULL, agKind, agBadge, agRunning } from "./agenttree.js";
import { SpotifyCard, spotifyStyle } from "./spotifycard.js";
import { settings, theme, exec, appHome, checking, window, run, hc, layout, terminals, panes, focused, setBadge, shared, layouts, setShared, props, openOverlay, closeOverlay, watchFolder, pickFiles, home, readTextFile, spaces, agents, machines } from "herdr";

const HELPER = () => `${appHome()}/mods/inbox/inbox.cjs`;
const PROMPTS = () => `${appHome()}/mods/inbox/prompts.cjs`; // #297: the line a new 코디네이터 gets ("/PO" when the private skill exists, else the bundled rules file)
const AGENT_CLI = () => `${appHome()}/mods/inbox/agent-cli.cjs`; // which agent CLI (Claude, Codex, Antigravity) a new coordinator starts with (agent-cli.json)
const ACCT = () => `${appHome()}/mods/inbox/claude-account.cjs`; // which Claude account a session runs on (#121); bundled by the installer
const AACCT = () => `${appHome()}/mods/inbox/agent-account.cjs`;
const CODEX_RC = () => `${appHome()}/mods/inbox/codex-remote.cjs`; // a Codex room's remote control: the app-server daemon and the phone pairing code // the Codex account a new Codex session starts on; bundled by the installer
// #434: reportCard / sayCard kept by their words (a thread redraws every bubble on each draw)
const threadCard = (title, body, link) => tlMemoGet("rc", `${title ?? ""}\u0001${link ?? ""}\u0001${body ?? ""}`, () => reportCard(title, body, link));
const threadSayCard = (title, body) => tlMemoGet("sc", `${title ?? ""}\u0001${body ?? ""}`, () => sayCard(title, body));
const AGENTS = () => `${appHome()}/mods/inbox/agents.cjs`, LAUNCH = () => `${appHome()}/mods/inbox/agent-launch.cjs`; // #224: agent templates and their launch; bundled by the installer
const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
// #263: the icon button sizes (box = the square you press, size = the icon in it, both in px before the font scale fz). Every icon button uses one.
const ICON_TIER = { bar: { box: 30, size: 18 }, row: { box: 26, size: 16 }, chip: { box: 18, size: 12 } };
const OWN = (n) => "mods/inbox/icons/" + n + ".svg"; // this mod's own icons (24x24, stroke = currentColor); the installer copies the whole mod folder
const LOAD_TIMEOUT = 20000, LOAD_STALL_MS = 30000, WINDOW_REFRESH_MS = 5000, PANE_REFRESH_MS = 30000, STATUS_POLL_MS = 1500, WATCH_DEBOUNCE_MS = 250;
const KIND = { done: ["완료", "working"], decision: ["결정", "blocked"], verify: ["확인", "blocked"], stop: ["중단", "idle"], resume: ["재개", "dim"], other: ["알림", "dim"], start: ["시작", "dim"] };
const WINDOW = { mod: "inbox", kind: "window", key: "inbox", keep: true, width: 960, height: 720, props: { mode: "window" } };
const SENT_KEY = "inbox.sent";
const SOLO_PICK_KEY = "inbox.solo"; // #90: the room picked in solo mode (kept apart, so a PO appearing for a moment does not lose the PO pick)
const PICK_KEY = "inbox.po"; // the PO id the person picked last (shared, so it also holds across window reopens)
const REACT_KEY = "inbox.react"; // #237: the person's own reactions [{k: message id (rxKey), e: [emoji], at}] (the desk's own record; never sent to a session)
const REACT_PHONE_KEY = "inbox.reactPhone"; // #289: the ms of the newest phone reaction op (remote/react.jsonl) already applied to REACT_KEY; missing = 0
const ACT_PHONE_KEY = "inbox.actPhone"; // #324: the ms of the newest phone desk-action op (remote/act.jsonl) already taken; missing = none taken yet (the first load only sets it)
const ACT_DONE_KEY = "inbox.actDone"; // #324: what came of each phone desk action [{id, text, bad, at}] (the bridge tells the phone that sent it)
const SPACES_KEY = "inbox.spaces"; // #324: the live spaces [{id, name, folder, busy}] for the phone's 새 채널 sheet (#362: and its 스페이스 sheets)
const ACT_STALE_MS = 5 * 60 * 1000, ACT_WATCH_MS = 6 * 60 * 1000, ACT_DONE_MAX = 30;
const LEFT_SHOWN = 20; // #421 the 보관함 lists this many of the sessions left, newest first
const CHAT_KEY = "inbox.chat"; // the lines the person sent through the chat box [{ts, ms, text, to, po}] (po: the PO id they went to)
const MAX_CHAT = 100, MAX_ENTRIES = 12, MORE_STEP = 12; // MAX_ENTRIES: the newest timeline entries drawn per redraw (a waiting one is always drawn); "이전 보기" adds MORE_STEP. Every drawn bubble is rebuilt on each redraw (a keystroke, a click), and 80+ of them made the host cut the render off ("interrupted")
const SOFT_GAP_MS = 700; // a background redraw waits until the last draw is this old, so it never lands on top of a draw still being laid out (the host drops a superseded draw: "interrupted")
const SETTLE_MS = 3000, SETTLE_GAP_MS = 2000; // after the person's own action (a room switch, a send) background redraws wait SETTLE_GAP_MS since the last draw for SETTLE_MS: the room switch is the heaviest draw, and a background one landing on it made the host drop it ("interrupted", #171)
// True when a background redraw may go: the last draw is old enough (longer right after the person's own action).
const gapOk = (v) => { const now = Date.now(); return !(now - v.drawnAt < (v.settleAt && now - v.settleAt < SETTLE_MS ? SETTLE_GAP_MS : SOFT_GAP_MS)); };
// #255: a terminal status change comes in a burst (the worker's status, then its leader's and the PO's as the report lands, each seen by a
// different poll a second apart), and a draw built while the next change of the burst lands is cut off by the host. So a redraw for a host
// change (host:…, agents, status) waits until no such change came for BURST_QUIET_MS, and at most BURST_MAX_MS since the first one: one draw per burst.
const BURST_QUIET_MS = 1200, BURST_MAX_MS = 2500;
const burstWhy = (why) => /^(host|agents$|status$)/.test(String(why ?? ""));
const burstOk = (v, now = Date.now()) => !v.burst0 || now - (v.burstAt ?? 0) >= BURST_QUIET_MS || now - v.burst0 >= BURST_MAX_MS;
const SLOW_DRAW_MS = 25; // a redraw whose script side takes at least this long is written to diag.log
const SNAP_KEY = "inbox.snap"; // {<room id>: {seen, ts}}: the "안 읽은 것" base of a room as it was when opened, shared by every copy for a while
const SEEN_KEY = "inbox.seen"; // {<room id>: ms of the newest message the person had on screen when last opening that room}
const THREAD_SEEN_KEY = "inbox.threadseen"; // #219: {"<room id>|<leader>": ms}: what a leader's thread unread pill counts from. Seeded once from the room's marker (old history is not all unread), then set when the thread is open on screen; the room marker is never used after that, so reports collapsed in the channel stay unread
const WIDE_MIN = 520; // two columns (rooms | room) from this width; narrower: the window shows the rooms as a strip on top, the dock and a pane as the slim column
const THREAD_W = 380; // #225: the width of the thread side pane beside the channel timeline
const PANEL_R = 10, SHELL_PAD = 6; // #226: the corner radius of the main screen's panels and the tinted window margin around them
const TL_BUILD_LOG_MS = 15; // #291: a channel timeline that takes this long to build is named in diag.log
const INBOX_LAZY_ROOMS = 1; // #219: with the Inbox not shown, the channels whose timeline a frame may build for the 받은함 pill (the rest follow on the next frames)
const INBOX_LIST_W = 280, INBOX_SPLIT_W = 680; // #219: the Inbox list column / the least width (beside the sidebar) that shows the list and an open thread side by side
const ROOM_W = 168, SLIM_W = 58; // the window's room list / the dock's slim room column (initial circle + badges, the project as the tooltip)
const PASTE_SETTLE_MS = 350; // the PO terminal takes the paste before Enter is pressed
const PANE_POLL_MS = 300, PANE_WAIT_MS = 6000; // a send to a PO with no pane: how often / how long to wait for the pane the send opened
const PROMPT_TIMEOUT_MS = 5000, PROMPT_RETRY_MS = 2000; // a screen read that has not answered by then ends as "could not read" and is tried again after PROMPT_RETRY_MS
const BANG_READ_MS = 6000; // a '!' command's screen read must answer within this, else it is refused and the busy flag is released
const PROMPT_REFRESH_MS = 3000, PROMPT_LINES = 40; // a blocked PO's screen is re-read this often while shown (the last PROMPT_LINES lines are read)
const CODEX_ASK_LINES = 160, CODEX_KEY_SETTLE_MS = 400;
const BADGE_KEY = "inbox.badge"; // {id, ts}: the copy (dock / pane) that writes the app icon badge
const OPEN_KEY = "inbox.expanded"; // cards the person opened ("자세히"), shared so they stay open across re-renders and window reopens
const MAX_OPEN = 60;
// The labels that make a hub terminal (profile: labels.role = hub.role, hub.idLabel = <id>); text built when shown, since the profile loads after the module.
const hubTag = () => `${NAMES.labelRole}=${NAMES.hubRole}`;
const NO_PO = () => `이 워커의 코디네이터 터미널을 찾지 못했습니다(워커 터미널의 부모가 ${hubTag()} 라벨이어야 합니다).`;
const OTHER_LABEL = "코디네이터 모름";
const NO_MEDIATOR = "이 채널에는 코디네이터가 없습니다 · @워커로 바로 보내세요"; // #226
const ARCHIVE_KEY = "inbox.archive"; // #192: {po id: archivedAtMs, negative = restored at}: the rooms put away in the 보관함 (shared: every copy agrees)
const SLASH_TTL_MS = 60000; // #212: how long a loaded "/" command list is reused
const ROOM_OFF_HINT = "코디네이터가 꺼져 있습니다. 'Claude 새로 시작'을 누르면 이어서 대화할 수 있어요";
const ROOM_CLOSED_HINT = "코디네이터가 꺼져 있습니다. '새 세션 시작'은 이 방의 마지막 폴더에서 새 코디네이터를 시작하며 다른 방으로 이어질 수 있어요. 채널이면 '코디네이터 켜기'로 이 방에서 이어 갈 수 있어요";
const ROOM_OFF_WHY = "코디네이터가 꺼져 있어 보낼 수 없습니다";
const OTHER_TIP = "코디네이터를 알 수 없는 워커와 보고: 이미 닫힌 워커인데 보고 줄에 po가 없고 그 코디네이터도 지금 없는 것(이 변경 전에 쓴 보고 줄 등). 여기서는 채팅을 보낼 수 없습니다";
const CLIP = "답을 클립보드에 담아 코디네이터 터미널에 붙여 넣고 Enter까지 눌러 보냅니다(코디네이터가 질문 중이면 붙여 넣기만 합니다). 클립보드 내용이 바뀝니다.";
const CLIP_LEAD = "답을 클립보드에 담아 워커 터미널에 붙여 넣고 Enter까지 눌러 보냅니다(워커가 질문 중이면 붙여 넣기만 합니다). 클립보드 내용이 바뀝니다.";

// names:begin
// The names this desk recognizes: which terminals are reporting agents and hubs, the labels it reads, the answer line (the profile, docs/inbox-contract.md
// §9-§10). The defaults are today's behavior; `node inbox.cjs` prints the loaded profile as `names` (profile.cjs namesOf) and the desk applies it
// with setNames(). The mods cannot require a .cjs file, so this block is copied verbatim between the markers into inbox/main.js and every other mod that reads names
// (leader-tabs, agent-groups, work, tabs-mine, prs; a test keeps them identical and checks DEFAULT_NAMES against profile.cjs).
const DEFAULT_NAMES = Object.freeze({
  agentName: "^lead-[a-z0-9_-]+$", agentRole: "leader", titlePrefix: "^\\s*리더\\s*·\\s*", titlePrefixText: "리더 · ", strip: "^lead-", // a reporting agent: its name, its `role` label value, what is cut off a title (pattern + the literal text to put back) / a name
  hubRole: "po", hubIdLabel: "po", hubId: "^[a-z0-9-]{1,40}$", hubDir: "po", // the hub (PO): its `role` value, id label, id pattern, folder
  labelRole: "role", labelWait: "wait", labelWaitLink: "wait-link", labelSession: "session",
  answerLine: 'Panel answer ({kind}) for {agent}: "{text}".{ Target: {link}}',
  preset: "po", arrangeScript: "~/.claude/skills/leader/herdr-team.sh", // the profile's preset ("none" = no agent / hub naming rules at all, #124) and the PO arrange script ("" = not there: the features that need it hide)
});
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/; // a hub id becomes a file name whatever its pattern says
function compileNames(n) {
  const re = (s) => { try { return new RegExp(s); } catch { return null; } };
  const c = { ...n, agentRe: re(n.agentName), stripRe: n.strip ? re(n.strip) : null, prefixRe: n.titlePrefix ? re(n.titlePrefix) : null, hubIdRe: re(n.hubId) };
  return c.agentRe && c.hubIdRe && (!n.strip || c.stripRe) && (!n.titlePrefix || c.prefixRe) ? c : null;
}
let NAMES = compileNames(DEFAULT_NAMES);
let NAMES_JSON = "";
// Applies the names the profile gave (null = defaults). Compiles only when they changed (the mods call this on every render); true when they did.
const setNames = (n) => {
  const key = JSON.stringify(n ?? null);
  if (key === NAMES_JSON && NAMES) return false;
  NAMES_JSON = key;
  NAMES = compileNames({ ...DEFAULT_NAMES, ...(n && typeof n === "object" ? n : {}) }) ?? compileNames(DEFAULT_NAMES);
  return true;
};
// Sharing: the desk and the work board load the profile (their helper prints `names`) and publish it; every other mod follows what is shared. In the helper
// (node) there is no `shared`, so both are inert there.
const NAMES_SHARED = "inbox.names";
const adoptNames = (n) => {
  const changed = setNames(n);
  try { if (typeof setShared === "function" && JSON.stringify(shared(NAMES_SHARED) ?? {}) !== JSON.stringify(n ?? {})) setShared(NAMES_SHARED, n ?? {}); } catch {}
  return changed;
};
const syncNames = () => { try { return typeof shared === "function" ? setNames(shared(NAMES_SHARED)) : false; } catch { return false; } };
const isAgentName = (v) => NAMES.agentRe.test(String(v ?? ""));
const labelOf = (t, key) => String(t?.labels?.[NAMES[key]] ?? "").trim(); // key: labelRole | labelWait | labelWaitLink | labelSession | hubIdLabel
const roleIs = (t, role) => Boolean(role) && labelOf(t, "labelRole").toLowerCase() === String(role).toLowerCase();
const isHubTerm = (t) => roleIs(t, NAMES.hubRole);
const isAgentTerm = (t) => roleIs(t, NAMES.agentRole);
const cleanPoId = (v) => { const s = String(v ?? "").trim(); return SAFE_ID.test(s) && NAMES.hubIdRe.test(s) ? s : ""; };
const poId = (t) => (isHubTerm(t) ? cleanPoId(labelOf(t, "hubIdLabel")) : "");
// The line pasted into the hub terminal. One line (newlines folded to spaces) so the submit keeps it as a single user message. A `{… {link} …}`
// group of the template is kept (without its braces) only when there is a link.
function answerLine(kind, leader, text, link) {
  const body = String(text ?? "").replace(/\s*\n\s*/g, " ").trim();
  const vals = { kind: String(kind ?? ""), agent: String(leader ?? ""), text: body, link: String(link ?? "") };
  return NAMES.answerLine.replace(/\{([^{}]*)\{link\}([^{}]*)\}/g, (_, a, b) => (vals.link ? `${a}{link}${b}` : "")).replace(/\{(kind|agent|text|link)\}/g, (_, k) => vals[k]);
}
// names:end
const AGENT_RX_TIP = { "👀": "확인 중", "⚠️": "답 없이 끝남", "✅": "확인·반영함", "👍": "지적 없음", "🔧": "고칠 점 있음", "🎉": "병합됨" }; // #482

// Which terminal is a waiting leader. Copied verbatim from inbox.cjs (a test keeps them identical); tabs-mine uses the same line.
const waitingKind = (t) => (isAgentName(t?.name) ? (["decision", "verify"].find((k) => k === labelOf(t, "labelWait").toLowerCase()) ?? "") : "");

// #226 (F): the leaders whose wait label was set only by an auto-forward's guess (summarize's autoWait): that label is no wait. Filled on each load.
let AUTO_WAITS = new Set();
const setAutoWaits = (leaders) => { AUTO_WAITS = new Set((leaders ?? []).filter((s) => s?.autoWait).map((s) => s.leader)); };
const leaderWait = (t) => (AUTO_WAITS.has(t?.name) ? "" : waitingKind(t));

// leaderName:begin
// The name a person knows a leader by: its Herdr session name. ONE rule for the inbox (cards, rows), agent-groups (leader headers), leader-tabs (tab text) and work (session rows).
// The mods cannot require a .cjs file, so this block is copied verbatim between the markers into inbox/main.js, agent-groups, leader-tabs and work
// (a test keeps them identical). Order: the `session` label -> the live terminal title -> the last name remembered for that leader
// (`memo`, {<hc name>: name}) -> the hc name ("lead-po-inbox" -> "po inbox"). The "리더 · " prefix is dropped: the place already says
// it is a leader, and the name then reads as its task.
const sessionName = (s) => String(s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}#]+/u, "").replace(NAMES.prefixRe ?? /$^/, "").trim();
const liveName = (term) => [labelOf(term, "labelSession"), term?.title].map(sessionName).find((n) => n && n !== term?.name && n !== term?.address && !["claude", "codex", "agy", "antigravity"].includes(n.toLowerCase())) ?? "";
const leaderName = (leader, term, memo) => liveName(term) || sessionName(memo?.[leader]) || String(leader ?? "").replace(NAMES.stripRe ?? /$^/, "").replace(/-/g, " ").trim() || String(term?.address ?? "");
// The memo with the live names of `terms` merged in; null when nothing changed. At most `max` leaders are kept (oldest dropped).
function rememberNames(memo, terms, max = 60) {
  const next = { ...(memo ?? {}) };
  let changed = false;
  for (const t of terms ?? []) {
    const n = isAgentName(t?.name) ? liveName(t) : "";
    if (!n || next[t.name] === n) continue;
    delete next[t.name]; // re-added last: the newest stay when the cap drops the oldest
    next[t.name] = n;
    changed = true;
  }
  if (!changed) return null;
  for (const k of Object.keys(next).slice(0, Math.max(0, Object.keys(next).length - max))) delete next[k];
  return next;
}
// leaderName:end

// The PO of a leader: its terminal's parent, only when that parent has the label role=po (no guessing). Same rule as inbox.cjs
// findPo; kept here because the mod cannot require a .cjs file.
function findPo(terms, leaderName, address) {
  const list = terms ?? [];
  const leader = (leaderName && list.find((t) => t.name === leaderName)) || (address && list.find((t) => t.address === address)) || null;
  const parent = leader?.parent ? list.find((t) => t.address === leader.parent) : null;
  return parent && isHubTerm(parent) ? parent.address : null;
}
// #275: a record sent into a leader's own terminal: an "@<leader>" chat line, or a card answer of a direct leader (no parent, so no 코디네이터; rec.direct).
const toLead = (r) => Boolean(r?.to && (r.kind === "chat" || r.direct));
const whoGets = (r, po) => (toLead(r) ? `${shortName(r.to)} 워커` : `코디네이터(${po})`);


const ARCHIVE_EVERY_MS = 86400e3, ARCHIVE_FIRST_MS = 120000; // #308: old leader logs are moved to the archive once a day, the first time 2 minutes after the desk starts (the terminal list has settled)
const SEED_EVERY_MS = 60000; // #200: the session records of already-open sessions are looked for at most this often
// chat:begin
// Cutting and passing on text (#113): JS strings are UTF-16, so a plain slice(0, n) can split an emoji (a surrogate pair) and leave a lone
// half, which is not valid UTF-8: a TextView / element id that carries one makes the whole view fail ("invalid utf-8 sequence").
// cutPoint(s, n) is n, or n - 1 when n falls between the two halves of a pair; cutHead/cutTail never leave half a pair; wellFormed turns
// any lone half into U+FFFD (the engine's toWellFormed when it has one). Every cut of a person's / a PO's text goes through these.
function cutPoint(s, n) {
  const a = s.charCodeAt(n - 1), b = s.charCodeAt(n);
  return n > 0 && n < s.length && a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff ? n - 1 : n;
}
const cutHead = (v, n) => { const s = String(v ?? ""); return s.slice(0, cutPoint(s, Math.max(0, n))); };
const cutTail = (v, n) => { const s = String(v ?? ""); const at = s.length - Math.max(0, n); return at <= 0 ? s : s.slice(at === cutPoint(s, at) ? at : at + 1); };
const HALF_SURROGATE = /[\ud800-\udfff]/, SURROGATES = /([\ud800-\udbff][\udc00-\udfff])|[\ud800-\udfff]/g;
const wellFormed = (v) => { const s = String(v ?? ""); return HALF_SURROGATE.test(s) ? s.replace(SURROGATES, (m, pair) => (pair ? m : "\ufffd")) : s; };
// The first character as a capital (an avatar letter), a whole emoji when it starts with one, never half of it.
const initial = (v) => (Array.from(String(v ?? ""))[0] ?? "").toUpperCase();
// The chat box of the window: "@" mentions, the menu of live leaders and which PO a line goes to. Pure. The mods cannot require a
// .cjs file, so this block is copied verbatim between the markers into inbox/main.js (a test keeps them identical).
const MENTION_END = "(?=$|[\\s.,!?:;)])";
// The agent pattern without its anchors, for finding "@<name>" inside a text.
const mentionRe = () => new RegExp(`(^|\\s)@(here|(?:${NAMES.agentName.replace(/^\^/, "").replace(/(?<!\\)\$$/, "")}))${MENTION_END}`, "g");
const HERE = new RegExp(`(^|\\s)@here${MENTION_END}`, "g");
const HERE_PUNCT = /(^|\s)@here(?=[.,!?:;)])/g; // "@here" before punctuation takes its leading space with it: "hi @here, ok" -> "hi, ok"
// The box text with each mention chip written out as its text ("@lead-x"), whether or not the chip's range already holds that text.
function composeChat(content) {
  let text = String(content?.text ?? "");
  for (const s of [...(content?.tokens ?? [])].sort((a, b) => b.range.start - a.range.start)) text = text.slice(0, s.range.start) + String(s.token?.text ?? "") + text.slice(s.range.end);
  return text;
}
// What goes to the PO: the text with its line breaks kept (Shift+Enter in the box), "@here" dropped (it only means "to the PO"), and the
// live leaders (`known`, hc names) it names. `empty` is true when nothing is left once the mentions are taken out, so a lone "@lead-x"
// is not sent. Spaces are tidied per line; runs of blank lines become one blank line; the ends are trimmed.
function parseMention(raw, known = []) {
  const flat = String(raw ?? "").replace(/\r\n?/g, "\n").replace(/[ \t\f\v]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const to = [];
  let here = false;
  const empty = flat.replace(mentionRe(), (m, pre, name) => {
    if (name === "here") here = true;
    else if (known.includes(name)) { if (!to.includes(name)) to.push(name); } else return m;
    return pre;
  }).trim() === "";
  const text = flat.replace(/(^|\n)@here[.,!?:;)]+ ?/g, "$1").replace(HERE_PUNCT, "").replace(HERE, "$1").replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/^[\s,.:;!?)]+/, (m) => (flat.startsWith("!") ? m : "")).trim(); // a "!" the person started with is theirs (a "!cmd" line, #93); only punctuation left by a removed mention goes
  return { text, to, here, empty };
}
// #226: the known leaders a message names, drawn as pills. A TextView takes no inline element and no CSS, so a pill is a Markdown inline code
// span (drawn on the view's own gray, rounded code background) holding a bot glyph and the name: "@lead-x" -> "`🤖 lead-x`". Only `names` (the
// leaders known to the mod) change; "@here", an unknown name and text inside a code span or a fenced block stay as written, and a line with a
// stray backtick is left alone (a pill there could pair with it). Pure.
const PILL_BOT = "🤖";
// #304: the optional `label` (hc name -> shown name, e.g. the leader's Korean name like the @ menu) is what the pill shows; a missing or empty label keeps the hc name.
const pillLabel = (label, name) => { let t = ""; try { t = typeof label === "function" ? String(label(name) ?? "") : ""; } catch {} t = t.replace(/[`\r\n]+/g, " ").replace(/\s+/g, " ").trim(); return t || name; };
function mentionPills(src, names = [], label) {
  const s = String(src ?? "");
  const known = new Set([...(names ?? [])].map((n) => String(n ?? "")).filter(Boolean));
  if (!known.size || !s.includes("@")) return s;
  let fence = false;
  return s.split("\n").map((line) => {
    if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; return line; }
    if (fence || !line.includes("@")) return line;
    const parts = line.split(/(`+[^`]*`+)/);
    if (parts.some((p, i) => i % 2 === 0 && p.includes("`"))) return line;
    return parts.map((p, i) => (i % 2 ? p : p.replace(mentionRe(), (m, pre, name) => (known.has(name) ? `${pre}\`${PILL_BOT} ${pillLabel(label, name)}\`` : m)))).join("");
  }).join("\n");
}
// #226: neutral inline pills in a chat message's Markdown (one block of mdBlocks). A TextView takes no inline element and no CSS, so a pill is a
// Markdown inline code span, which the view draws on its own theme-aware gray rounded box (no per-kind colors; bold stays plain, #66).
// Kinds: "mention" (the `🤖 name` code span of mentionPills; a known leader's bare name becomes the same span), "issue" (#123, left as plain text,
// not linked), "sha" (7-40 hex with a digit and a letter, set in code; linked to its commit when the repo is known), "branch" (feature/..., fix/..., ...),
// "path" (a relative file path like herdr/x.js:12 set in code; a file:/// link of linkPathsMd gets its label in code), "term" (a terminal id like t1kt) and "version" (v1.2, v1.2.3-rc.1).
// Nothing inside a fence; inside a code span only a whole sha / branch / version / terminal id (a sha gets its link); URLs and ordinary links stay as written.
// -> {s: the new Markdown, spans: [{start, end, kind}]} with UTF-16 offsets into s covering the visible token (code content or link label). Pure.
const PILL_KINDS = ["mention", "issue", "sha", "branch", "path", "term", "version"];
const PILL_KEEP = /(`+[^`\n]*?`+|\[[^\]\n]{0,300}\]\([^)\n]{0,2000}\)|<https?:\/\/[^>\s]{0,2000}>|https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/;
const PILL_SHA = /^(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}$/;
const PILL_BRANCH = /^(?:feature|feat|fix|hotfix|bugfix|release|chore|docs|refactor)\/[A-Za-z0-9._/-]*[A-Za-z0-9_]$/;
const PILL_VERSION = /^v\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const PILL_TERM = /^t\d[a-z]{2}$/;
// The repo ("owner/name") most of the given GitHub links point at, "" when none does. Pure.
function pillRepo(links) {
  const n = new Map();
  for (const l of links ?? []) { const m = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\//i.exec(String(l ?? "")); if (m) n.set(m[1], (n.get(m[1]) ?? 0) + 1); }
  let best = "", hi = 0;
  for (const [k, c] of n) if (c > hi) { best = k; hi = c; }
  return best;
}
// Every repo ("owner/name") the given GitHub links point at, in first-seen order. Pure.
function pillRepos(links) {
  const out = [];
  for (const l of links ?? []) { const m = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\//i.exec(String(l ?? "")); if (m && !out.includes(m[1])) out.push(m[1]); }
  return out;
}
// #312: the leader ids of a room's entries as one string (equal strings = same leaders, so pillRepoNow's memo holds across draws). Pure.
function roomLeadKey(entries) { return roomLeaders(entries).map((x) => x.id).sort().join("\n"); }
// #312: the report logs of the leaders named in roomLeadKey's string. Pure.
function roomRepoLeaders(leaders, key) {
  const ids = new Set(String(key ?? "").split("\n").filter(Boolean));
  return (leaders ?? []).filter((l) => ids.has(l?.leader));
}
function chatPills(md, { names = [], repo = "", repos = [], label } = {}) {
  const src = String(md ?? "");
  const known = [...new Set((names ?? []).map((x) => String(x ?? "")).filter((x) => /^[\w.-]{2,}$/.test(x)))].sort((a, b) => b.length - a.length);
  const rp = /^[\w.-]+\/[\w.-]+$/.test(String(repo ?? "")) ? String(repo) : "";
  const byName = new Map([...(repos ?? []), rp].map((x) => String(x ?? "")).filter((x) => /^[\w.-]+\/[\w.-]+$/.test(x)).map((x) => [x.split("/")[1].toLowerCase(), x])); // "name#N" -> its repo (the main one wins)
  const kindOf = (w) => (PILL_SHA.test(w) ? "sha" : PILL_BRANCH.test(w) ? "branch" : PILL_VERSION.test(w) ? "version" : PILL_TERM.test(w) ? "term" : "");
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = new RegExp(`(?<![\\w#&/@.~-])(?:(?<ref>(?:[\\w.-]{1,100}\\/)?[\\w.-]{0,100}[A-Za-z][\\w.-]{0,100})#(?<refn>\\d{1,6})(?!\\w)|#(?<issue>\\d{1,6})(?!\\w)|(?<path>(?:[\\w.-]{1,100}\\/){1,40}[\\w-][\\w.-]{0,100}\\.[A-Za-z]{1,6}(?::\\d{1,7}){0,2})(?![\\w/-])|(?<branch>(?:feature|feat|fix|hotfix|bugfix|release|chore|docs|refactor)\\/[A-Za-z0-9._/-]*[A-Za-z0-9_])(?![\\w/-])|(?<version>v\\d+\\.\\d+(?:\\.\\d+)?(?:-[0-9A-Za-z]+(?:\\.[0-9A-Za-z]+)*)?)(?![\\w.-]*\\w)|(?<sha>[0-9a-f]{7,40})(?![\\w-])|(?<term>t\\d[a-z]{2})(?![\\w-])${known.length ? `|(?<mention>${known.map(esc).join("|")})(?![\\w-])` : ""})`, "g");
  const spans = [];
  let out = "", fence = false, found = 0;
  const put = (text, kind, from = 0, len = text.length) => { if (kind) spans.push({ start: out.length + from, end: out.length + from + len, kind }); out += text; };
  const lines = src.split("\n");
  lines.forEach((line, li) => {
    if (li) out += "\n";
    if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; out += line; return; }
    if (fence) { out += line; return; }
    const segs = line.split(PILL_KEEP);
    if (segs.some((p, i) => i % 2 === 0 && p.includes("`"))) { out += line; return; } // a stray backtick could pair with a new code span
    segs.forEach((seg, i) => {
      if (!seg) return;
      if (i % 2) {
        const code = /^(`+)([^`]*)\1$/.exec(seg);
        if (code) {
          const c = code[2], tk = code[1].length;
          if (c.startsWith(`${PILL_BOT} `)) return put(seg, "mention", tk, c.length);
          const k = kindOf(c.trim());
          if (k === "sha" && rp) return put(`[${seg}](https://github.com/${rp}/commit/${c.trim()})`, "sha", 1 + tk, c.length);
          return put(seg, k, tk, c.length);
        }
        const link = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(seg);
        if (link && /^file:\/\/\//i.test(link[2]) && link[1]) {
          const lab = link[1], coded = /^(`+)[^`]*\1$/.test(lab);
          return put(coded ? seg : `[\`${lab}\`](${link[2]})`, "path", coded ? 1 + lab.match(/^`+/)[0].length : 2, coded ? lab.replace(/^`+|`+$/g, "").length : lab.length);
        }
        return put(seg, ""); // other links and URLs stay as written
      }
      let at = 0;
      for (const m of seg.matchAll(word)) {
        if (++found > 500) break; // a paste of thousands of #N makes thousands of links: the rest stays plain
        out += seg.slice(at, m.index);
        at = m.index + m[0].length;
        const g = m.groups;
        if (g.ref) { const full = g.ref.includes("/") ? g.ref : byName.get(g.ref.toLowerCase()); if (full) put(`[${m[0]}](https://github.com/${full}/issues/${g.refn})`, "issue", 1, m[0].length); else out += m[0]; }
        else if (g.issue) { if (rp) put(`[${m[0]}](https://github.com/${rp}/issues/${g.issue})`, "issue", 1, m[0].length); else put(m[0], "issue"); }
        else if (g.sha) { if (PILL_SHA.test(g.sha)) put(rp ? `[\`${g.sha}\`](https://github.com/${rp}/commit/${g.sha})` : `\`${g.sha}\``, "sha", rp ? 2 : 1, g.sha.length); else out += m[0]; }
        else if (g.mention) { const lb = pillLabel(label, m[0]); put(`\`${PILL_BOT} ${lb}\``, "mention", 1 + PILL_BOT.length + 1, lb.length); } // #304: the span covers the shown label
        else put(`\`${m[0]}\``, g.path ? "path" : g.branch ? "branch" : g.version ? "version" : "term", 1, m[0].length);
      }
      out += seg.slice(at);
    });
  });
  return { s: out, spans };
}
// What an Enter does in the box: Shift+Enter is a line break, a plain Enter (or Cmd/Ctrl+Enter) sends, any other key nothing.
const enterIntent = (key, shift) => (/^(enter|return)$/i.test(String(key ?? "")) ? (shift ? "newline" : "send") : "");
// The widget may or may not add the line break itself for Shift+Enter, so one is added only when no edit landed around the key press
// (`changedAt`, `at`: ms); and the stray line break a sent Enter leaves in the emptied box is cleared (`sentAt`, `now`).
const needsNewline = (changedAt, at) => !(Number(changedAt) >= Number(at) - 25);
const strayBreak = (value, sentAt, now) => String(value ?? "").length > 0 && String(value).trim() === "" && Number(now) - Number(sentAt) < 200;
// A Korean/Japanese/Chinese IME's confirming Enter reaches the box as a plain Enter (KeyEvent has no composing flag), so the first Enter is held, once, when
// the text was edited within IME_MS before it, or ends in a script an IME composes in; the second Enter (no edit since the held one, give or take the
// commit's own 100 ms edit) sends. `heldAt`: when an Enter was last held (0 = never); `changedAt`, `now`: ms.
const IME_MS = 500;
const IME_TAIL = /[\u1100-\u11FF\u3130-\u318F\uA960-\uA97F\uAC00-\uD7AF\u3040-\u30FF\u3400-\u9FFF]$/;
const imeHold = (value, changedAt, heldAt, now, atEnd = true) => {
  if (Number(heldAt) > 0 && Number(changedAt) <= Number(heldAt) + 100) return false;
  if (Number(now) - Number(changedAt) < IME_MS) return true;
  return atEnd !== false && IME_TAIL.test(String(value ?? "").trimEnd()); // a syllable still being composed sits at the cursor: with the cursor inside the text the tail is settled
};
// The line break the widget itself puts in the box for a held Enter (it may add it before or after the key handler runs): the held Enter
// must not leave it there, or the person sees a blank line appear before the second Enter. `heldAt`, `now`: ms; HELD_BREAK_MS covers both orders.
const HELD_BREAK_MS = 150;
const strayHeld = (value, heldAt, now) => Number(heldAt) > 0 && Number(now) - Number(heldAt) < HELD_BREAK_MS && /\n$/.test(String(value ?? ""));
// The text with its trailing line breaks cut: what "an edit" is measured on (the widget's own line break for an Enter is not an edit).
const editCore = (value) => String(value ?? "").replace(/\n+$/, "");
// #83: Enter sends from any cursor position. The widget may also put its own line break at the cursor (anywhere in the text, not only at the end):
// `strayAt(prev, value)` is where exactly one "\n" was inserted into `prev` (-1 if the change is anything else), `withoutAt` takes it out again,
// `enterPending(enterAt, now)` says an Enter was pressed just before (or up to 25 ms after) `now`, and `atTextEnd(value, cursor)` is whether the
// cursor is at the end of the text (an unknown cursor counts as the end, the careful side for the IME hold).
const strayAt = (prev, value) => {
  const a = String(prev ?? ""), b = String(value ?? "");
  if (b.length !== a.length + 1) return -1;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return b[i] === "\n" && b.slice(0, i) + b.slice(i + 1) === a ? i : -1;
};
const withoutAt = (value, i) => String(value ?? "").slice(0, i) + String(value ?? "").slice(i + 1);
// An Enter pressed with text selected makes the widget REPLACE the selection by "\n" (not insert one): `replacedAt(prev, value)` is {idx, end} when
// `value` is `prev` with the span [idx, end) (at least one character) swapped for one "\n", else null. The span is the selected text to put back.
const replacedAt = (prev, value) => {
  const a = String(prev ?? ""), b = String(value ?? "");
  for (let i = b.indexOf("\n"); i >= 0; i = b.indexOf("\n", i + 1)) {
    const end = a.length - (b.length - i - 1);
    if (end > i && b.slice(0, i) === a.slice(0, i) && b.slice(i + 1) === a.slice(end)) return { idx: i, end };
  }
  return null;
};
const enterPending = (enterAt, now) => Number(enterAt) > 0 && Number(now) - Number(enterAt) >= -25 && Number(now) - Number(enterAt) < HELD_BREAK_MS;
const atTextEnd = (value, cursor) => cursor == null || !Number.isFinite(Number(cursor)) || Number(cursor) >= editCore(value).length;
const holdShown = (changedAt, heldAt) => Number(heldAt) > 0 && Number(changedAt) <= Number(heldAt) + 100; // a held Enter is still waiting for its second one
// The "@query" being typed right before `cursor` (offsets into the box text), or null. Not inside a chip, not in the middle of a word.
function mentionQuery(text, cursor, tokens = []) {
  const before = String(text ?? "").slice(0, cursor);
  const m = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!m) return null;
  const start = before.length - m[2].length - 1;
  if (tokens.some((t) => start >= t.range.start && start < t.range.end)) return null;
  return { start, end: cursor, query: m[2] };
}
// #212: the "/command" being typed at the start of the box (offsets into the box text), or null. Only the first word counts: a "/" later in the text is a path.
function slashQuery(text, cursor) {
  const m = /^(\s*)\/(\S*)$/.exec(String(text ?? "").slice(0, cursor));
  return m ? { start: m[1].length, end: cursor, query: m[2] } : null;
}
// #212: the menu rows for a typed "/query": names that start with it first, then those that contain it (case-insensitive), at most `max`.
function slashMenu(cmds, query = "", max = 8) {
  const q = String(query ?? "").toLowerCase();
  const rows = (cmds ?? []).map((c) => ({ id: c.name, label: c.name, sub: c.desc ?? "", kind: "slash", at: c.name.toLowerCase().indexOf(q) })).filter((r) => r.at >= 0);
  return [...rows.filter((r) => r.at === 0), ...rows.filter((r) => r.at > 0)].slice(0, max).map(({ at, ...r }) => r);
}
// #212: the built-in command (lowercase, as typed) the text starts with, else "". The desk sends it like any line and does NOT block it; the PO terminal runs it and
// shows the result (often a panel that takes every key until it is closed) only there, so the desk opens the terminal preview after such a send. `own` names the
// account/project/plugin commands of the room: a command of the same name there is theirs, not the built-in. Every SLASH_BUILTIN name is in this set.
const SLASH_NATIVE = new Set(["clear", "compact", "init", "review", "model", "cost", "usage", "context", "help", "memory", "resume", "status", "config", "settings", "mcp", "agents", "hooks",
  "permissions", "plugin", "plugins", "login", "logout", "doctor", "export", "bug", "feedback", "terminal-setup", "release-notes", "rewind", "theme",
  "statusline", "ide", "upgrade", "privacy-settings", "output-style", "todos", "tasks", "skills", "keybindings", "add-dir", "vim", "effort", "fast",
  "sandbox", "remote-control", "exit", "quit"]);
function slashNative(text, own = []) {
  const m = /^\s*\/([^\s/]+)(?:\s|$)/.exec(String(text ?? ""));
  const name = m ? m[1].toLowerCase() : "";
  return name && SLASH_NATIVE.has(name) && !(own ?? []).some((n) => String(n).toLowerCase() === name) ? name : "";
}
// The terminal preview of the desk (#212): how many lines of the PO terminal it shows (`hc read --lines`), how often it is read again while open, and the line it
// says when a send did not get into the PO's input (a window of the terminal may be holding the keys).
const TERM_PREVIEW_LINES = 40, TERM_PREVIEW_MS = 2000;
const TERM_STUCK_HINT = "코디네이터 터미널에 창이 떠 있으면 글이 들어가지 않습니다 — 터미널 보기에서 확인하고 Esc 보내기로 닫은 뒤 다시 보내세요.";
// The last `max` lines of a terminal read: CR and control characters (tab kept) dropped, blank lines at the end cut.
function termTail(text, max = TERM_PREVIEW_LINES) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").split("\n");
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.slice(-Math.max(1, Number(max) || TERM_PREVIEW_LINES));
}
// Why the preview's "Esc 보내기" sends nothing ("" when it can): the terminal must be known and running, and not working (Esc would stop its turn). Same safety as remoteClose.
function termEscBlock(term) {
  if (!term) return "코디네이터 터미널의 상태를 읽지 못해 Esc를 보내지 않았습니다";
  if (!term.live) return "코디네이터 터미널이 실행 중이 아니라 Esc를 보내지 않았습니다";
  if (term.status === "working") return "코디네이터가 일하는 중이라 Esc를 보내지 않았습니다(Esc가 작업을 멈춥니다)";
  return "";
}
// #212: the interactive PO terminal as a floating window (Herdr openOverlay {kind: "window"} with a layout of a small bar + a `{terminal: <address>}` block). Esc goes to a terminal block
// (agents use it), so the bar (this mod, props {mode: "termbar"}) has the way to close. The block takes the terminal's `address` (terminals() record: "t7", "<machine>/t7").
const TERM_WIN_KEY = "inbox-po-term", TERM_WIN_W = 0.6, TERM_WIN_H = 0.7, TERM_BAR_PX = 30;
const TERM_WINDOW_HINT = "코디네이터 터미널 창을 띄웠습니다 — 떠 있는 선택창이 있으면 그 창에서 Esc로 닫은 뒤 글을 다시 보내세요.";
// The overlay spec for one terminal record (null without an address: nothing to show). `title` is the bar's PO name.
function termWindowSpec(term, title = "") {
  const address = String(term?.address ?? "").trim();
  if (!address) return null;
  const name = String(title ?? "").trim().slice(0, 60) || address;
  return {
    kind: "window", key: TERM_WIN_KEY, width: TERM_WIN_W, height: TERM_WIN_H,
    layout: { type: "column", children: [
      { type: "block", size: { px: TERM_BAR_PX }, content: { mod: "inbox", props: { mode: "termbar", po: address, title: name } } },
      { type: "block", content: { terminal: address } },
    ] },
  };
}
// The id of the hidden terminal area the installer adds under the desk of the UI-mode layout (install.cjs TERM_AREA_ID), and whether a layout tree (layout()) has it.
const TERM_AREA_ID = "inbox-term";
function termAreaPresent(tree, id = TERM_AREA_ID) {
  const seen = new Set();
  const has = (n) => { if (!n || typeof n !== "object" || seen.has(n)) return false; seen.add(n); return n.id === id || (Array.isArray(n.children) && n.children.some(has)); };
  return has(tree);
}
// How "터미널 보기" shows the PO terminal `po` (an address), best first. `caps` = {area: the layout has the area, overlay: the host has openOverlay}.
//  - {mode: "area", terminal, id}: the area under the desk (`agent.focus {terminal}` then `layout.show {id}`; its agent block shows that terminal),
//  - {mode: "window", spec}: the floating window,
//  - {mode: "preview"}: the read-only screen tail (needs neither).
// Area and window need `terms` (terminals()) to hold that terminal. The bar of the window names the PO by its picker label, else `room`.
function termViewPlan(terms, po, room = "", caps = {}) {
  const addr = String(po ?? "").trim();
  const term = addr ? (Array.isArray(terms) ? terms : []).find((t) => t?.address === addr) : null;
  if (!term) return { mode: "preview", why: addr ? "terminal" : "address" };
  if (caps?.area) return { mode: "area", terminal: addr, id: TERM_AREA_ID };
  const spec = caps?.overlay ? termWindowSpec(term, poList(terms).find((p) => p.address === addr)?.label || room) : null;
  return spec ? { mode: "window", spec } : { mode: "preview", why: "overlay" };
}
// ---- The PO picker. A PO terminal carries the labels role=po and po=<id>; the id is lowercase [a-z0-9-], 1-40 long (never the terminal
// address, which changes on a restart). Everything in the window is for the one picked PO.
const PO_OTHER = "~"; // the pick that holds leaders and reports no live PO owns ("코디네이터 모름"); not a valid id, so it never clashes
// The project a PO terminal is for: its tab's name "PO · <project>" (`where` is "<space> / <tab>"), else "" (the caller falls back to the id).
// The word a hub's tab and row start with (tabs of older sessions may still start with "PO").
const hubWord = () => "코디네이터";
const poProject = (t) => {
  const tab = String(t?.where ?? "").split(" / ").slice(1).join(" / ").trim();
  const m = /^(?:PO|코디네이터)\s*[·:\-]?\s*(\S.*)$/.exec(tab);
  return m ? m[1].trim() : "";
};
// The live PO terminals that have a po id, in terminal order: [{id, address, label, n}]. `label` is the terminal title ("PO · DevNotes"),
// else the id; `n` the live lead-* terminals under it. Two terminals with the same id: the first one is the PO.
// #255: one draw asks the same things of the same terminal list many times (on a busy setup poList ~60 and leaderOwner ~540 times a draw), and Herdr
// stops a draw that runs past about 50 ms ("This view could not be re-rendered"). So while render runs (DRAW.on) these answers are kept per list
// object; render starts each draw with empty maps, and nothing outside a draw keeps them (timers and clicks read the host fresh).
const DRAW = { on: false, po: new WeakMap(), solo: new WeakMap(), idx: new WeakMap(), remote: new WeakMap() };
const drawStart = () => { DRAW.on = true; DRAW.po = new WeakMap(); DRAW.solo = new WeakMap(); DRAW.idx = new WeakMap(); DRAW.remote = new WeakMap(); };
const drawEnd = () => { DRAW.on = false; };
const drawMemo = (map, key, make) => {
  if (!DRAW.on || !key || typeof key !== "object") return make();
  if (map.has(key)) return map.get(key);
  const v = make();
  map.set(key, v);
  return v;
};
// The terminals of a list by name and by address (the first one wins, as list.find does), kept for the draw.
const termIdx = (list) => drawMemo(DRAW.idx, list, () => {
  const byName = new Map(), byAddr = new Map();
  for (const t of list ?? []) {
    if (t?.name != null && !byName.has(t.name)) byName.set(t.name, t);
    if (t?.address != null && !byAddr.has(t.address)) byAddr.set(t.address, t);
  }
  return { byName, byAddr };
});
function poList(terms) { return drawMemo(DRAW.po, terms, () => poListOf(terms)); }
function poListOf(terms) {
  const list = terms ?? [];
  const out = [];
  const kids = new Map(); // live lead-* terminals per parent, counted once (not a filter per PO)
  for (const x of list) if (isAgentName(x?.name) && x.parent) kids.set(x.parent, (kids.get(x.parent) ?? 0) + 1);
  for (const t of list) {
    const id = poId(t);
    if (!id || out.some((p) => p.id === id)) continue;
    const title = String(t.title ?? "").trim();
    out.push({ id, address: t.address, label: poProject(t) || id, title: title && title !== t.name && title !== t.address ? title : "", n: kids.get(t.address) ?? 0 });
  }
  return out;
}
// Which PO a leader belongs to: that PO's id, else PO_OTHER. A live leader belongs to the PO that is its terminal's parent (the terminals are
// the truth: the id a report names may be old); a leader that is not live, to the PO its reports name (`reportPo`),
// even when that PO is off now (#192: its room stays; only a leader nothing names goes to PO_OTHER).
// #226: a leader whose `channel` label (a live leader) or report line (`reportCh`, a leader that is not live) names a channel belongs to that channel's room (its PO, else the
// channel id itself: a direct-mode room with no PO). The channels are set by the desk on every view (setChannelRooms).
let CHANNEL_ROOMS = new Map(); // channel id -> room id
const setChannelRooms = (channels) => { CHANNEL_ROOMS = new Map((channels ?? []).filter((c) => c?.id && !c.deleted).map((c) => [c.id, c.po || c.id])); setHubNames(channels); };
// #475 the terminal names a channel's coordinator gets: po-<id>, coord-<channel name or id> (mediatorName; "-N" when the name was taken).
let HUB_NAMES = new Set();
const setHubNames = (channels) => {
  const slug = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  HUB_NAMES = new Set((channels ?? []).filter((c) => c?.id).flatMap((c) => [`po-${c.id}`, `po-${c.po || c.id}`, `coord-${slug(c.id)}`, `coord-${slug(c.name) || slug(c.id)}`.slice(0, 32).replace(/-+$/, "")]));
};
const isHubName = (n) => { const s = String(n ?? ""); return /^(?:po|coord)-ch-[a-z0-9]+(?:-\d+)?$/.test(s) || HUB_NAMES.has(s) || HUB_NAMES.has(s.replace(/-\d+$/, "")); };
function leaderOwner(terms, leaderName, address, reportPo = "", reportCh = "") {
  const list = terms ?? [];
  const ix = DRAW.on ? termIdx(list) : null; // #255: called for every leader of every room on each draw
  const byName = (n) => (ix ? ix.byName.get(n) : list.find((t) => t.name === n)), byAddr = (a) => (ix ? ix.byAddr.get(a) : list.find((t) => t.address === a));
  const leader = (leaderName && byName(leaderName)) || (address && byAddr(address)) || null;
  const named = CHANNEL_ROOMS.get(leader ? String(leader.labels?.channel ?? "").trim() : String(reportCh ?? "")); // the channel label wins over the parent PO
  if (named) return named;
  return (leader ? poId(leader.parent ? byAddr(leader.parent) : null) : cleanPoId(reportPo)) || PO_OTHER;
}
// The PO shown when the window opens: the last one picked while it is still live (PO_OTHER while something still belongs there), else
// the PO with the most live leaders (the first one on a tie), else PO_OTHER when only that exists, else "".
function choosePick(pos, last, hasOther) {
  const l = String(last ?? "");
  if ((pos ?? []).some((p) => p.id === l) || (l === PO_OTHER && hasOther)) return l;
  const best = (pos ?? []).map((p, i) => ({ p, i })).sort((a, b) => b.p.n - a.p.n || a.i - b.i)[0];
  return best ? best.p.id : hasOther ? PO_OTHER : "";
}

// #57: the room the person picked stays until they pick another. The PO list comes from `terminals()`, which can miss a PO for a moment
// (a redraw, a restart of its pane): `choosePick` would then fall to another room, and the chat box would aim at that PO. A picked room
// that was live within PICK_GRACE_MS is held as a "ghost" room (no PO to send to, but the pick, the draft and the room list stay).
// `liveAt` = the last time `last` was seen live (ms, 0 = unknown). -> {pick, ghost}
const PICK_GRACE_MS = 30000;
function settlePick(pos, last, hasOther, liveAt, now) {
  const l = String(last ?? "");
  const pick = choosePick(pos, last, hasOther);
  if (pick === l || !l || !(liveAt > 0) || now - liveAt >= PICK_GRACE_MS) return { pick, ghost: false };
  return { pick: l, ghost: true };
}
// #192 room lifecycle: a room stays after its PO goes away, gray ("꺼짐") with its history. Pure rules (view() feeds them; nothing here reads a terminal).
// sessionBreaks: where a new Claude session began in a room's lines, [{index, ms, ts}]: the first line of each non-empty `sid` not seen earlier in the room (not the very first sid). A line without sid never breaks; returning to a seen sid does not.
function sessionBreaks(lines) {
  const out = [];
  const seen = new Set();
  (lines ?? []).forEach((x, index) => {
    const sid = typeof x?.sid === "string" ? x.sid : "";
    if (!sid || seen.has(sid)) return;
    if (seen.size) out.push({ index, ms: Number(x.ms) || 0, ts: x.ts });
    seen.add(sid);
  });
  return out;
}
// offRooms: of the ids with history (`histIds`), the ones with no live PO (`liveIds`; a PO whose Claude is gone is not in it). -> {off (shown gray), archived (the 보관함), auto (archived by age; also in archived)}.
// `archive` = {id: archivedAtMs, or -restoredAtMs after 꺼내기}. Archived by hand stays until the room has newer activity (`lastMsById`); archived by age when the room's newest activity
// (or its restore, whichever is later) is more than `days` days old. No activity time = never by age. A live room is never off or archived.
const ROOM_ARCHIVE_DAYS = 7;
function offRooms({ histIds = [], liveIds = [], archive = {}, now = 0, lastMsById = {}, days = ROOM_ARCHIVE_DAYS } = {}) {
  const live = new Set(liveIds ?? []);
  const out = { off: [], archived: [], auto: [] };
  for (const id of new Set(histIds ?? [])) {
    if (live.has(id)) continue;
    const at = Number(archive?.[id]) || 0, last = Number(lastMsById?.[id]) || 0;
    const active = Math.max(last, at < 0 ? -at : 0);
    const auto = active > 0 && Number(now) - active > days * 86400000;
    if (auto) out.auto.push(id);
    (auto || (at > 0 && last <= at) ? out.archived : out.off).push(id);
  }
  return out;
}
// An absolute folder path of any OS: "/x", "C:\x" or "C:/x", "\\server\x" (the sandbox has no node:path).
const isAbsFolder = (p) => typeof p === "string" && /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(p);
// #57: an answer-box draft of a leader that stopped waiting is cleared only after the leader has been gone for DRAFT_GRACE_MS (a leader
// missing from one poll must not wipe what the person was typing). `seen`: leader -> last ms it was waiting. -> the leaders to clear.
const DRAFT_GRACE_MS = 60000;
function staleDrafts(keys, live, seen, now) {
  return [...keys].filter((k) => !live.has(k) && !(now - (seen.get(k) ?? 0) < DRAFT_GRACE_MS));
}
// #226: a Backspace (or Delete) that touched a mention chip takes the whole chip. `prev` / `next` are the box content ({text, tokens}) before and
// after one change, `range` the cursor before it. When the change only removed text and the removed span overlaps a chip of `prev`, the result is
// `prev` without the chip's whole range and its token entry (the other chips shifted), the cursor at the chip's start: {text, tokens, at, gone}.
// null when nothing is to fix (no chip touched, or `next` already is that result). Pure; the host's own handling of a chip is not known here.
function chipErase(prev, next, range = null) {
  const a = String(prev?.text ?? ""), b = String(next?.text ?? "");
  const toks = Array.isArray(prev?.tokens) ? prev.tokens.filter((x) => x?.range && x.range.end > x.range.start) : [];
  const d = a.length - b.length;
  if (!toks.length || !(d > 0)) return null;
  let p = 0; while (p < b.length && a[p] === b[p]) p++;
  let s = 0; while (s < b.length && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const lo = Math.max(0, b.length - s), hi = p; // the removed span starts somewhere in [lo, hi] (repeated characters leave it open)
  if (lo > hi) return null; // not one removed span: a replace, not a delete
  const c = range && range.start === range.end ? Number(range.start) : NaN;
  const st = c - d >= lo && c - d <= hi ? c - d : c >= lo && c <= hi ? c : hi; // a Backspace at the cursor, else a Delete, else the last place
  const hit = toks.filter((x) => x.range.start < st + d && x.range.end > st);
  if (!hit.length) return null;
  const from = Math.min(st, ...hit.map((x) => x.range.start)), to = Math.max(st + d, ...hit.map((x) => x.range.end));
  const text = a.slice(0, from) + a.slice(to);
  const tokens = toks.filter((x) => !hit.includes(x)).map((x) => (x.range.start >= to ? { range: { start: x.range.start - (to - from), end: x.range.end - (to - from) }, token: x.token } : x));
  const left = Array.isArray(next?.tokens) ? next.tokens.length : 0;
  if (b === text && left === tokens.length) return null; // the box already took the whole chip
  return { text, tokens, at: from, gone: to - from };
}
// #74: a draft mirror. Every change of a text box is copied (`mirror`: {text, content, range}); when the box comes back empty without the
// person's own key press (`keyAt`, within DRAFT_KEY_MS) and without a clear of ours (which empties the mirror first), the text is put back.
const DRAFT_KEY_MS = 1000;
// #112: a mirror of ONE character is never taken for a wipe. A Korean/Japanese/Chinese IME that is composing takes the Backspace itself (the key press
// never reaches `keyAt`), so deleting the first, still-composed character empties the box with no key just before it: that is the person's edit, and
// putting the character back made it impossible to delete. (Losing a one-character draft to a rebuild is cheap.)
// #162: select-all + Backspace/Cut/Delete is the person's edit, not a wipe, even when no key reached `keyAt` (the key was older than DRAFT_KEY_MS since
// Cmd+A, or an IME took it). The mirror's range is refreshed on every look (guard), so a mirror whose range covers the whole text means the person had selected it all.
const allSelected = (mirror) => {
  const r = mirror?.range, n = String(mirror?.text ?? "").length;
  return Boolean(r) && n > 0 && Math.min(r.start, r.end) <= 0 && Math.max(r.start, r.end) >= n;
};
// #226: a box whose text was one mention chip (plus spaces) that goes empty is the person's Backspace on the chip, not a wipe (the host may take a chip whole).
const chipOnly = (mirror, value) => {
  if (String(value ?? "") !== "") return false;
  const a = String(mirror?.content?.text ?? ""), toks = Array.isArray(mirror?.content?.tokens) ? mirror.content.tokens : [];
  return toks.some((x) => x?.range && x.range.end > x.range.start && a.slice(0, x.range.start).trim() === "" && a.slice(x.range.end).trim() === "");
};
const draftWiped = (mirror, value, keyAt, now) => Boolean(mirror) && [...String(mirror.text ?? "")].length > 1 && String(value ?? "") === "" && !(Number(now) - Number(keyAt) < DRAFT_KEY_MS) && !allSelected(mirror) && !chipOnly(mirror, value);
// #66 (draft per room): the unsent chat text each room holds while another room is shown. `cur` = what the box holds now {text, content, range, pics};
// leaving `from` stores it there (nothing to keep = the room's entry goes), arriving at `to` takes that room's entry out (it is the box again) and
// returns it as `load` (null = an empty box). A room that was left empty keeps no entry; the map is capped (oldest dropped). Pure (no mutation of `map`).
const ROOM_DRAFTS_MAX = 24;
function swapDraft(map, from, to, cur) {
  const out = new Map(map);
  if (from != null) {
    out.delete(from);
    if (cur && (String(cur.text ?? "") !== "" || (cur.pics ?? []).length > 0)) out.set(from, cur);
  }
  const load = to != null && to !== from ? out.get(to) ?? null : null;
  if (to != null && to !== from) out.delete(to);
  while (out.size > ROOM_DRAFTS_MAX) out.delete(out.keys().next().value);
  return { map: out, load };
}
// #277: does a place hold an unsent draft that is not on screen? `drafts` = roomDrafts (the places NOT shown), `shown` = draftRoom (the box on screen never counts).
// A draft counts when its text is not blank or it has a picture. A place's key: its room id (the channel's main box) or `${room}\u0001t:${thread}` (an open thread).
// #281: the box's chips (an auto-filled "@leader" mention) are not typed text: a draft of chips and spaces alone is not "작성 중".
const draftTyped = (d) => {
  const c = d?.content, toks = Array.isArray(c?.tokens) ? c.tokens.filter((x) => x?.range && x.range.end > x.range.start) : null;
  if (!toks || typeof c.text !== "string") return String(d?.text ?? "").trim() !== "";
  let s = c.text;
  for (const x of [...toks].sort((a, b) => b.range.start - a.range.start)) s = s.slice(0, x.range.start) + s.slice(x.range.end);
  return s.trim() !== "";
};
const draftHeld = (d) => Boolean(d) && ((d.pics ?? []).length > 0 || draftTyped(d));
// #281: one leader thread opens as "lead:<name>" (its card in the main chat) and as "<name>" (the thread list, 받은함): both are the same draft slot.
const draftThreadId = (th) => { const s = String(th ?? ""); return s.startsWith("lead:") ? s.slice(5) : s; };
const draftThreadKey = (room, th) => `${room}\u0001t:${draftThreadId(th)}`;
const draftKept = (drafts, shown, key) => key != null && key !== shown && draftHeld(drafts?.get?.(key));
const threadDraftKept = (drafts, shown, room, ...ths) => room != null && ths.some((th) => th != null && th !== "" && draftKept(drafts, shown, draftThreadKey(room, th)));
const roomDraftKept = (drafts, shown, room) => room != null && [...(drafts?.keys?.() ?? [])].some((k) => (k === room || String(k).startsWith(`${room}\u0001t:`)) && draftKept(drafts, shown, k));
// #285: where in a room the drafts not on screen wait: "" = the channel's main box, else the thread id (a message's key or a leader's name).
const draftSpots = (drafts, shown, room) => room == null ? [] : [...(drafts?.keys?.() ?? [])].filter((k) => (k === room || String(k).startsWith(`${room}\u0001t:`)) && draftKept(drafts, shown, k)).map((k) => (k === room ? "" : String(k).slice(String(room).length + 3)));
// The "@" menu: "@here" first, then the live leaders of the picked PO (`pick`, a PO id; none for PO_OTHER), by shown name. `query`
// filters by hc name or shown name.
function leaderMenu(terms, memo, query = "", limit = 8, pick = "") {
  const list = terms ?? [];
  const q = String(query ?? "").trim().toLowerCase();
  const leaders = list.filter((t) => pick && pick !== PO_OTHER && isAgentName(t?.name) && leaderOwner(list, t.name, t.address) === pick)
    .map((t) => ({ id: t.name, label: leaderName(t.name, t, memo), sub: t.name }))
    .filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i)
    .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0)); // code-unit order: the same on every platform
  return [{ id: "here", label: "here", sub: "" }, ...leaders].filter((x) => !q || x.id.toLowerCase().includes(q) || x.label.toLowerCase().includes(q)).slice(0, limit);
}
// #90 solo mode: with NO live PO and NO live lead-* leader, every plain Claude terminal the hook has written lines for is a room of its own (the room id
// is the terminal's address). One PO or one leader anywhere and the desk is the PO structure again (solo rooms are hidden, nothing else changes).
// The coordinator preset never is a solo desk: no coordinator running yet keeps the channels.
const soloMode = (terms) => drawMemo(DRAW.solo, terms, () => { const l = terms ?? []; if (NAMES.preset === "coordinator") return false; return poList(l).length === 0 && !l.some((t) => isAgentName(t?.name)); });
// A terminal the solo hook records: no agent name, no parent, no role label (the same test the hook makes).
const soloTerm = (t) => Boolean(t?.address) && !isAgentName(t.name) && !t.parent && !t.labels?.role;
// The solo rooms, in terminal order, as poList's rows ({id, address, label, title, n}): a live plain terminal with at least one recorded line
// (`solo` = the collector's {<terminal id>: [lines]}). The name is the terminal's name, else its title, else its address. A closed terminal has no room (its file stays).
function soloRooms(terms, solo) {
  const have = solo ?? {};
  const out = [];
  for (const t of terms ?? []) {
    if (!soloTerm(t) || !Array.isArray(have[t.address]) || !have[t.address].length || out.some((r) => r.id === t.address)) continue;
    const name = String(t.name ?? "").trim(), title = String(t.title ?? "").trim();
    out.push({ id: t.address, address: t.address, label: name || (title && title !== t.address ? title : "") || t.address, title: "", n: 0 });
  }
  return out;
}
// The terminal a line is pasted into: the leader it names (#226: its own live terminal, `lead` = its name), else the picked room's 코디네이터 (`pick`, a PO id).
// {po} or {po:null, why:"orphan"|"many"|"none"}.
function chatTarget(terms, to = [], pick = "") {
  const list = terms ?? [];
  if (to.length) { // #226: a line that names a leader goes straight into that leader's own terminal (one leader per line; there is no PO relay)
    const names = [...new Set(to)];
    if (names.length > 1) return { po: null, why: "many" };
    const term = list.find((t) => t?.name === names[0] && t.address);
    return term ? { po: term.address, lead: term.name } : { po: null, why: "orphan" };
  }
  const p = pick && pick !== PO_OTHER ? poList(list).find((x) => x.id === pick) : null;
  if (p) return { po: p.address };
  const s = pick && pick !== PO_OTHER && soloMode(list) ? list.find((t) => t.address === pick && soloTerm(t)) : null; // #90: a solo room's terminal
  return s ? { po: s.address } : { po: null, why: "none" };
}
// ---- The messenger timeline of one room (= one PO). Everything below is pure.
// `leaders` [{s, owner}]: s = a leader's summary (s.leader, s.items), owner = its room (a PO id or PO_OTHER). `says`: the PO's own lines
// (po/<id>.jsonl). `mine`: what the person sent through the chat box [{ts, ms, text, to, po}]. `waits` [{leader, ts, kind}]: the leaders
// of this room that wait on a decision/verify (ts = the report time of the waited-on ask, "" when no report is known). Entries come
// oldest first: {key, who ("l:<leader>" | "po" | "me"), ms, ts, s?, leader?, it?, text?, to?, waiting?, wait?}. `waiting` marks the report a
// waiting leader is blocked on (it carries the answer buttons); `wait` is a made-up entry for a waiting leader with no report in the
// list (its label alone), placed at `now` (the newest). Reports of kind answered are not messages. #226 (F): a 시작 report is one: the leader's first
// reply in the thread of the message that started it.
const TL_GAP_MS = 5 * 60 * 1000; // the same sender within this gap shares one header
const tlShown = (it) => Boolean(it) && it.kind !== "answered";
// Memo for the text work a redraw repeats (#47): every render compares each of the person's messages with each sent record and strips the
// wrapper tags (regex) of every bubble again; one very long paste made that slow enough that the host cut the render off ("interrupted").
// Keyed by kind + the text itself, bounded (cleared when full). Only for pure functions of the text.
const TL_MEMO_MAX = 2000;
const tlMemo = new Map(); // kind -> Map(text -> result); the text itself is the key (no joined key string built per lookup)
function tlMemoGet(kind, v, make) {
  const s = String(v ?? "");
  let m = tlMemo.get(kind);
  if (!m) tlMemo.set(kind, (m = new Map()));
  let r = m.get(s);
  if (r !== undefined) return r;
  r = make(s);
  if (m.size >= TL_MEMO_MAX) m.clear();
  m.set(s, r);
  return r;
}
// #305: is the result for this text already in the memo? Asks only, never builds (md() decides on it whether a Markdown conversion is still to be paid for).
const tlMemoHas = (kind, v) => tlMemo.get(kind)?.has(String(v ?? "")) === true;
const TL_CUT_MIN = 500;
// #80: the UI mode's text follows Herdr's text size. Every size written in the code is for FONT_BASE (13, Herdr's setting when #80 was made) and is
// multiplied by settings().font_size / FONT_BASE, so 13 looks as before. A missing or odd value is 13; the factor is held within 0.6..2.5.
// #126: the settings window can fix the UI mode's size instead (shared "settings.uiFontSize", persisted by Herdr): a number of px within 10..24 wins over
// Herdr's value; anything else (unset, null, text, out of range) is ignored and the UI mode follows Herdr as before.
const FONT_BASE = 13;
const FONT_KEY = "settings.uiFontSize", FONT_MIN = 10, FONT_MAX = 24;
const fontOverride = (v) => { const n = typeof v === "number" ? v : NaN; return Number.isFinite(n) && n >= FONT_MIN && n <= FONT_MAX ? Math.round(n) : null; };
const fontScale = (st, override) => {
  const o = fontOverride(override);
  if (o !== null) return o / FONT_BASE;
  const n = Number(st?.font_size);
  return Number.isFinite(n) && n > 0 ? Math.min(2.5, Math.max(0.6, n / FONT_BASE)) : 1;
};
// #87: a report that is an announcement (finished / started / resumed / stopped) is drawn as one centered line, not a bubble; the ones that
// need an answer (decision, verify) stay cards. #226 (F): inside a thread they are drawn as the leader's plain replies with a kind tag (reportReply).
const NOTICE_KINDS = new Set(["start", "done", "resume", "stop"]);
const isNotice = (e) => String(e?.who ?? "").startsWith("l:") && Boolean(e.it) && NOTICE_KINDS.has(e.it.kind) && !e.waiting && !e.wait;
// "<name> · <kind> · <first line>" ("kind" = the shown kind word); the first line is the report's headline, whitespace squeezed.
// A headline that is only the kind word (a leader report titled "[leader] 재개") says nothing new: the first non-empty body line takes its place.
const noticeLine = (s) => String(s ?? "").replace(/^\s*\[[^\]]*\]\s*/, "").replace(/\s+/g, " ").trim();
// The body line that stands in for the headline is shown as plain text: leading markdown markers (#'s, quote >, list - * + 1.) are taken off the start of the
// line, and a **bold** or `code` pair is unwrapped, so the user never sees "## " or "**". Nothing mid-line is touched on its own (__init__, a ** b, >= 5 stay).
// A line that is only markers (a "---" rule) or starts a code fence (```) is empty and skipped.
const noticePlain = (l) => {
  let s = String(l ?? "").replace(/\s+/g, " ").trim();
  if (s.startsWith("```")) return ""; // a code fence line says nothing
  for (let p = null; p !== s;) { p = s; s = s.replace(/^(?:#{1,6}(?=\s|$)|>+(?=\s|$)|[-*+](?=\s|$)|\d{1,3}[.)](?=\s|$)|-{3,}$|\*{3,}$|_{3,}$)\s*/, ""); }
  return s.replace(/\*\*(\S|\S.*?\S)\*\*/g, "$1").replace(/`(\S|\S[^`]*?\S)`/g, "$1").replace(/\s+/g, " ").trim();
};
const noticeText = (name, kind, it) => {
  let head = noticeLine(it?.head || it?.lead || it?.title);
  if (!head || head === kind) head = kind === "시작" ? startHead(it?.body) : String(it?.body ?? "").replace(/\r/g, "").split("\n").map(noticePlain).find(Boolean) ?? "";
  return [name, kind, head].filter(Boolean).join(" · ");
};
// #378: a 시작 prompt opens with a "요약:" block (a Korean one-liner, then its non-blank lines) right after the "# Task" heading. -> {title, rest, more}:
// with the block, the card shows it and the prompt is `more` (folded); without, `head` (first plain line, `english` when it has no Hangul) and up to two plain lines in `rest` show, `more` says whether anything is cut.
const START_BLOCK_LINES = 8, START_PREVIEW_LINES = 3, START_PREVIEW_CHARS = 140;
const startCard = (body) => {
  const lines = String(body ?? "").replace(/\r/g, "").split("\n");
  const at = lines.findIndex((l) => /^\s*요약\s*[:：]/.test(l));
  if (at >= 0 && !lines.slice(0, at).some((l) => l.trim() && !/^\s*#/.test(l))) {
    const block = [];
    for (const l of lines.slice(at)) { if (!l.trim() || (block.length && /^\s*#/.test(l)) || block.length >= START_BLOCK_LINES) break; block.push(l.trim()); }
    const title = block[0].replace(/^요약\s*[:：]\s*/, "").trim();
    if (title) return { title, rest: block.slice(1).join("\n"), more: true };
  }
  const kept = lines.map(noticePlain).filter(Boolean);
  const cut = (l) => (l.length > START_PREVIEW_CHARS ? `${l.slice(0, START_PREVIEW_CHARS)}…` : l);
  const shown = kept.slice(0, START_PREVIEW_LINES);
  const head = shown[0] ?? "";
  return { title: "", head: cut(head), english: /[A-Za-z]/.test(head) && !/[가-힣ㄱ-ㅎ]/.test(head), rest: shown.slice(1).map(cut).join("\n"), more: kept.length > shown.length || shown.some((l) => l.length > START_PREVIEW_CHARS) };
};
// The start line in a one-line notice: the card's 요약 title, else the prompt's first plain line, marked when it is English.
const startHead = (body) => { const c = startCard(body); return c.title || (c.head && c.english ? `${c.head} (영어 원문)` : c.head); };
// A line pasted into the PO terminal that another terminal sent (`<hc from="t137 lead-x">`) is that terminal's words, not the person's. -> the sender's
// hc name ("lead-x", the last word of `from`), "" when the line is not such a message.
// #174: a long report is pasted as <pasted_content ...>\n<hc from=...>, so that wrapper may come first.
const hcSender = (text) => { const m = /^\s*(?:<[\\/]{0,2}pasted_content\b[^<>\n]*>\s*)?<hc\s+from="([^"]*)"/.exec(String(text ?? "")); return m ? (m[1].trim().split(/\s+/).pop() ?? "") : ""; };
// #264: an <hc> whose from is a bare terminal id ("t1jm": another room's 코디네이터, an unnamed agent) and not "<id> <name>" (a leader: "t1kt lead-x").
const hcAnon = (text) => { const m = /^\s*(?:<[\\/]{0,2}pasted_content\b[^<>\n]*>\s*)?<hc\s+from="([^"]*)"/.exec(String(text ?? "")); return Boolean(m && m[1].trim() && !/\s/.test(m[1].trim())); };
// A worker report's field lines ("브랜치: x", "검증: y", "인수인계:" + lines under it) as a card's list: each label bold, a line under a bare label nested.
function reportMd(body) {
  let under = false;
  return String(body ?? "").replace(/\r/g, "").split("\n").map((raw) => {
    const l = raw.trim();
    if (!l) return "";
    const m = /^[-*•]?\s*([^:：\s/][^:：/\n]{0,15}?)\s*[:：](?!\/)\s*(.*)$/.exec(l);
    if (m) { under = !m[2]; return `- **${m[1]}**${m[2] ? ` ${m[2]}` : ""}`; }
    return under ? `  - ${l.replace(/^[-*•]\s*/, "")}` : l;
  }).filter(Boolean).join("\n");
}
// A coordinator reply drawn as a report card (the leader cards' look): "# 제목" or a lone "**제목**" first line is the title; "## 라벨" and the project's
// "- **라벨**" outer bullets are section headings (their indented bullets move up one level); beside a choice card (one question with 2+ "N안:" lines; otherwise the lines stay in the text) the option and 추천 lines go.
// -> { title, body, links } or null for a plain chat line (no title and no heading).
function poCardText(text) {
  const OPT = /^\s*(?:[-*]\s*)?(?:\*\*)?[1-3]안(?:\*\*)?\s*(?:[(（\[［][^)）\]］\n]{0,24}[)）\]］])?\s*(?:\*\*)?\s*[:：)]\s*\S/;
  const REC = /^\s*(?:[-*]\s*)?(?:\*\*)?추천(?:\*\*)?\s*[:：]/;
  let lines = String(text ?? "").replace(/\r/g, "").split("\n");
  const view = decisionView(String(text ?? ""));
  if (view?.groups?.length === 1 && view.groups[0].options.length >= 2) lines = lines.filter((l) => !OPT.test(l) && !REC.test(l)); // only when poDecision draws buttons
  let title = "";
  const first = lines.findIndex((l) => l.trim());
  const tm = first >= 0 ? /^\s*(?:#\s+(.+?)|\*\*([^*\n]+)\*\*)\s*$/.exec(lines[first]) : null;
  if (tm) { title = (tm[1] ?? tm[2]).trim(); lines.splice(first, 1); }
  let heads = 0, inSec = false;
  const out = [];
  for (const l of lines) {
    const lab = /^[-*]\s+\*\*([^*\n]+)\*\*\s*[:：]?\s*(.*)$/.exec(l);
    if (lab) { heads++; inSec = true; out.push(`## ${lab[1].trim()}`); if (lab[2]) out.push(lab[2]); continue; }
    const lone = /^\s*\*\*([^*\n]+?)\*\*\s*[:：]?\s*$/.exec(l); // a bold line of its own ("**방법 두 가지**") is a section head too
    if (lone) { heads++; inSec = false; out.push(`## ${lone[1].trim()}`); continue; }
    if (/^#{2,3}\s+\S/.test(l)) { heads++; inSec = false; out.push(l.replace(/^###/, "##")); continue; }
    if (inSec && /^ {2,4}\S/.test(l)) { out.push(l.replace(/^ {2,4}/, "")); continue; }
    if (/^\S/.test(l)) inSec = false;
    out.push(l);
  }
  if (!title && !heads) return null;
  const body = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const links = [...new Set(String(text ?? "").match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g) ?? [])].slice(0, 4);
  return { title, body, links };
}

// #434: a worker report as a coordinator card (poCardText): its title without "[이름]" on top (none when it is only a kind word, which the bubble's tag
// already says), each top-level "라벨: 값" line (a short label, outside a code block) one section. A first body line that repeats the title is dropped.
// -> { title, body, links } or null when it has neither a title nor a section.
function reportCardText(title, body) {
  const head = String(title ?? "").replace(/^\s*\[[^\]]*\]\s*/, "").replace(/\*/g, "").trim();
  const src = String(body ?? "").replace(/\r/g, "").replace(/^\s+/, "").split("\n");
  if (head && src[0].replace(/\*/g, "").trim() === head) src.shift();
  const shown = /^(결정 필요|확인 요청|최종 확인 요청|완료|시작|멈춤|중단|재개|자동 전달|알림)$/.test(head) ? "" : head;
  let fence = false;
  const lines = src.map((l) => {
    if (/^\s*```/.test(l)) { fence = !fence; return l; }
    const m = fence ? null : /^(?:[-*•]\s+)?([^\s:：/*`#\[][^:：/*`\n]{0,15}?)\s*[:：](?:\s+(.*))?$/.exec(l);
    return m ? `- **${m[1]}**${m[2] ? `: ${m[2]}` : ""}` : l;
  });
  return poCardText(`${shown ? `**${shown}**\n` : ""}${lines.join("\n")}`);
}
// #434: a card text's parts for the desk card (poCard): "## 라벨" a heading, a ``` block code, the lines between them one Markdown part.
function cardParts(body) {
  const parts = [];
  let prose = [], code = null;
  const flush = () => { const md = prose.join("\n").trim(); if (md) parts.push({ t: "prose", md }); prose = []; };
  for (const l of String(body ?? "").split("\n")) {
    if (code) { if (/^\s*```/.test(l)) { parts.push({ t: "code", text: code.join("\n") }); code = null; } else code.push(l); continue; }
    if (/^\s*```/.test(l)) { flush(); code = []; continue; }
    const h = /^#{1,3}\s+(.+)$/.exec(l);
    if (h) { flush(); parts.push({ t: "h", text: h[1].trim() }); continue; }
    prose.push(l);
  }
  if (code) parts.push({ t: "code", text: code.join("\n") });
  flush();
  return parts;
}
// #434: a report's card in poCard's shape; the report's own PR link joins the card's PR buttons.
function reportCard(title, body, link = "") {
  const c = reportCardText(title, body);
  if (!c) return null;
  const pr = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(String(link ?? "")) ? [String(link)] : [];
  const urls = [...new Set([...pr, ...c.links])].slice(0, 4);
  return { title: c.title, parts: cardParts(c.body), links: urls.map((url) => ({ url, label: `PR #${url.split("/").pop()}` })) };
}
// #434: a worker's own line to the 코디네이터 ("[이름] 완료" first, then "브랜치: x" lines) as a card when it has a section; null for a plain line.
function sayCard(title, body) {
  const t = String(title ?? "");
  const c = reportCard(/^\s*\[[^\]]*\]/.test(t) ? t : "", body);
  return c && c.parts.some((p) => p.t === "h") ? c : null;
}

// hc's own notice pasted into the coordinator ("t1pn <title> exited (exit 127). Last lines:\n...\nRead: hc read t1pn"): no line of the person. -> one Korean
// line for a divider row, "" when the text is not such a notice.
function hcExitNotice(text) {
  const m = /^\s*(t[a-z0-9]+)\s+([^\n]*?)\s+exited\s+\(exit\s+(-?\d+)\)\.?\s*(?:Last lines:)?([\s\S]*)$/i.exec(String(unwrapTags(text) ?? ""));
  if (!m) return "";
  const name = m[2].replace(/^[^\p{L}\p{N}#]+/u, "").trim() || m[1];
  const tail = m[4].split("\n").map((l) => l.trim()).filter((l) => l && !/^Read:\s*hc read/i.test(l));
  const why = m[3] === "0" ? "" : m[3] === "127" || tail.some((l) => /No such file or directory|command not found/i.test(l)) ? "실행 파일을 찾지 못해 시작하지 못함" : cutHead(tail[tail.length - 1] ?? "", 80);
  return `${m[3] === "0" ? "" : "⚠️ "}터미널 종료: ${name} (exit ${m[3]}${why ? `, ${why}` : ""})`;
}
const HANDOFF_NOTICE = "다른 코디네이터에게 인수인계합니다";
// hc-handoff.sh types "/coordinator resume" into the successor with hc keys: a command, not a line of the person.
function handoffNotice(text) { return /^\s*[/$]coordinator\s+resume\s*$/.test(String(text ?? "")) ? HANDOFF_NOTICE : ""; }
const HC_REPORT_MS = 5 * 60 * 1000; // an hc line and the report it carries are written within this gap
// Is this <hc> line a copy of that report? Its words (wrapper and a leading "[leader]" tag removed, spaces squeezed, case ignored) must overlap the
// report's title / head / lead (one contains the other, at least 3 characters): the same leader within 5 minutes is not enough, since an unrelated
// message of that leader (a question, say) must stay on the desk.
// #210: how sure the match is: 2 = the card's whole words or its kind line ("결정 필요") open the line, 1 = only some words overlap, 0 = not that report.
// #226: the squeezed words of an <hc> line and of a report are made once, not per pair: hcCopyOf pairs each line with each report of its leader, and
// redoing this for every pair on every draw pushed a real history past the host's time for one render. A line is kept by its text (tlMemoGet), a
// report's forms on its item object (made again when its title / body / head / lead are not the same values).
const hcSq = (v) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase().replace(/^\[[^\]]*\]\s*/, "");
const hcBody = (text) => tlMemoGet("h", text, (s) => hcSq(unwrapTags(s)));
const HC_FORMS = new WeakMap();
function hcForms(it) {
  const t = it?.title, b = it?.body, h = it?.head, l = it?.lead, keep = it !== null && typeof it === "object";
  const f = keep ? HC_FORMS.get(it) : undefined;
  if (f && f.t === t && f.b === b && f.h === h && f.l === l) return f;
  const out = { t, b, h, l, whole: hcSq(`${t ?? ""} ${b ?? ""}`), kind: hcSq(t), words: [t, h, l].map(hcSq).map((r) => r.replace(/…$/, "").trim()).filter((r) => r.length >= 3) };
  if (keep) HC_FORMS.set(it, out);
  return out;
}
const hcMatch = (text, it) => {
  const body = hcBody(text);
  if (body.length < 3) return 0;
  const f = hcForms(it);
  // the card's own words, whole: the hc line is "[leader] title" + body, so a short title ("재개") alone is too short to match and the lead is cut with "…"
  const whole = f.whole;
  const cut = body.endsWith("…") ? body.slice(0, -1).trim() : ""; // the hook keeps 2000 characters and ends such a line with "…"
  if (whole.length >= 3 && (body === whole || whole.includes(body) || (cut.length >= 3 && whole.startsWith(cut)))) return 2;
  // a report line is "[leader] <kind>" + its text: when the card's own kind line ("결정 필요", "재개") opens the hc line, it is that report, whatever else
  // was cut, reflowed or reworded on the way (the same leader and the 5 minutes are checked by the caller, one card covers one line)
  const kind = f.kind;
  if (kind.length >= 2 && kind.length <= 24 && (body === kind || body.startsWith(`${kind} `))) return 2;
  return f.words.some((r) => body.includes(r) || r.includes(body)) ? 1 : 0;
};
const hcSame = (text, it) => hcMatch(text, it) > 0;
// The PO hook's copy of a submitted line (kind "me") against a desk record: compared without wrapper tags, whitespace squeezed, and (second chance) by words +
// pictures; a hook line ending in "…" (the hook keeps 2000 characters, #49) matches a record that starts with what is left. The hook line is the proof that a
// line really reached the PO's model, whatever the desk's own status says.
const tlNorm = (v) => cutHead(String(v ?? "").replace(/\s+/g, " ").trim(), 2000);
const tlFull = (v) => tlMemoGet("f", v, (s) => tlNorm(unwrapTags(s)));
const tlCore = (v) => tlMemoGet("c", v, (s) => { const sp = splitImgs(s); const sf = splitFiles(sp.text); return `${tlNorm(sf.text)}|${sp.imgs.join(",")}${sf.files.length ? `|${sf.files.join(",")}` : ""}`; });
// "" when the line is not such a cut (a short line that merely ends in "…" must not hide a longer send).
// The hook cuts the wrapped paste at 2000 characters, so the cut often lands inside the closing tag ("…\n</pasted_…"): a half tag at the end is not text the desk
// record has, so it is dropped before the prefix is compared (unwrapTags only strips whole tags).
const TL_HALF_TAG = /[ \t\n]*<\\?\/?[A-Za-z_]{0,14}$/;
const tlCut = (v) => { const s = String(v ?? ""); if (!s.endsWith("…")) return ""; const p = tlFull(s.slice(0, -1).replace(TL_HALF_TAG, "")); return p.length >= TL_CUT_MIN ? p : ""; };
const hookKey = (v) => ({ t: tlFull(v), c: tlCore(v), p: tlCut(v) });
const tlMatches = (k, m) => tlFull(m.line) === k.t || tlFull(m.text) === k.t || (k.c.length > 1 && (tlCore(m.line) === k.c || tlCore(m.text) === k.c)) || (k.p && (tlFull(m.line).startsWith(k.p) || tlFull(m.text).startsWith(k.p)));
// A hook line belongs to a desk record when it came from up to 11 minutes (the Enter button's life) after the record's time to 1 minute before it.
const tlWindow = (xms, mms, back = 60000) => (xms - mms) >= -back && (xms - mms) <= 11 * 60000;
// recs = [{ms, text}] (the PO's "me" lines); m = the desk record ({line, text, ms}); since = where its window starts (default: the record's own time).
// True when the PO's hook saw that record's text submitted (#111: a send that looked failed but reached the PO is proven by this). `back` = how far before `since` a line still counts (the send path passes a few seconds: an identical line from before this send, e.g. a repeated "네", proves nothing).
function hookProved(recs, m, since = Number(m?.ms ?? m?.at) || 0, back = 60000) {
  return (recs ?? []).some((x) => x && typeof x.text === "string" && tlWindow(Number(x.ms) || 0, since, back) && tlMatches(hookKey(x.text), m ?? {}));
}
// #87/#210: which hub lines (`says` indexes, kind me with a sender) are a report's <hc> copy -> Map(index -> that report of `reps` [{leader, ms, it}]).
// One report covers one such line. Lines whose kind line or whole words match a report are paired first, word overlap only after: a 시작 line that merely
// mentions "결정 필요" must not take the decision card's place and leave the real copy drawn.
function hcCopyOf(reps, says) {
  const copy = new Map();
  const lines = (says ?? []).map((x, i) => ({ x, i, from: x?.me ? x.from || hcSender(x.text) : "" })).filter((l) => l.from); // the live data carries the sender (parsePoLines): its text has no <hc> wrapper left
  const used = new Set();
  const byLead = new Map(); // leader -> the indexes of its reports in `reps`, ascending (the scan order below, so a tie in time goes to the same report as a scan of all)
  reps.forEach((p, k) => { const b = byLead.get(p.leader); if (b) b.push(k); else byLead.set(p.leader, [k]); });
  for (const need of [2, 1]) for (const { x, i, from } of lines) {
    if (copy.has(i)) continue;
    let r = -1; // the nearest in time among the reports of that leader this line can be a copy of (two reports of one kind in a row: each line takes its own)
    for (const k of byLead.get(from) ?? []) { const p = reps[k]; if (!used.has(k) && Math.abs(x.ms - p.ms) <= HC_REPORT_MS && hcMatch(x.text, p.it) >= need && (r < 0 || Math.abs(x.ms - p.ms) < Math.abs(x.ms - reps[r].ms))) r = k; }
    if (r >= 0) { used.add(r); copy.set(i, reps[r]); }
  }
  return copy;
}
// #226: a leader's line the hub received as <hc from=...> that is no report's copy: the leader's own words (kind say) or an auto-forward (kind auto).
// #226: a report a leader sent the hub only as <hc from=...> (no formal item in this room) whose first line is "[name] 시작 / 재개 / 멈춤": still that report
// (its kind), so the thread shows it as the leader's reply (isReply) and it never folds away with the raw lines (isRaw). Its words follow that line.
const HC_REPORT = { "시작": "start", "재개": "resume", "멈춤": "stop" };
const hcReport = (e) => Boolean(e?.hc) && Object.values(HC_REPORT).includes(e?.it?.kind);
function hcLineItem(x) {
  const body = unwrapTags(x.text).trim();
  const first = body.split("\n")[0].trim();
  const auto = /^\[[^\]]*\]\s*자동 전달/.test(first);
  const rep = /^\[[^\]]*\]\s*(시작|재개|멈춤)\s*$/.exec(first);
  if (rep) return { kind: HC_REPORT[rep[1]], ts: x.ts, ms: Number(x.ms) || 0, title: first, body: body.split("\n").slice(1).join("\n").trim() };
  return { kind: auto ? "auto" : "say", ts: x.ts, ms: Number(x.ms) || 0, title: first, body: auto ? body.split("\n").slice(1).join("\n").trim() : body.replace(/^\[[^\]]*\]\s*/, "") };
}
// #226 (F): one report = one entry. A 코디네이터 (hub) line that only restates a leader's report is not drawn and not counted: the report is already the
// leader's own reply in its thread. Dedupe key, in order:
//  (1) the hook's prompt id: the hub's reply (`pid`) to the prompt that was a formal report's <hc> copy restates it;
//  (2) without one: the newest formal report at most RESTATE_MS before the line whose leader name and kind word ("결정 필요", "완료", "Opus 필요" ...)
//      the line both names.
// Only formal reports (herdr-team.sh report: the leader's summary items) are keys: a leader's raw line to the hub (<hc> say, 자동 전달) is hidden in the
// thread (rawFold), so the 코디네이터's words about it are the one copy the person reads.
// Either way the line is dropped only when it adds nothing beyond the card: at most RESTATE_EXTRA of its words, and at most a quarter of them, are not
// found in the card's leader / title / body / link / kind word (words of 2+ characters, a trailing particle cut off, relay filler like "보고" ignored).
// A line that adds a recommendation, a question or an answer stays.
const RESTATE_MS = 10 * 60 * 1000, RESTATE_EXTRA = 2;
const REPORT_WORD = { start: "시작", decision: "결정 필요", verify: "최종 확인 요청", done: "완료", stop: "멈춤", resume: "재개", auto: "자동 전달" };
const RESTATE_FILL = new Set(["보고", "보고가", "보고를", "보고입니다", "워커", "워커가", "워커의", "왔습니다", "보냈습니다", "받았습니다", "올렸습니다", "했습니다", "입니다", "요청", "전달", "알림", "내용", "from"]);
// the names a line may call a leader by: its hc name, that without "lead-", and (in the app) its shown session name
const leadNames = (l) => [...new Set([String(l ?? ""), (String(l ?? "").startsWith("lead-") ? String(l).slice(5) : ""), typeof shortName === "function" ? String(shortName(l) ?? "") : ""].filter((n) => n.length >= 2))];
const reportWord = (it) => REPORT_WORD[it?.kind] ?? (noticeLine(it?.title) || "알림");
const restateSq = (v) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase();
// the words a restating line may use: the report's leader names, title, head, lead, body, link and kind word (restatedSays makes it once per report)
const restateCard = (r) => { const it = r?.it ?? {}; return restateSq(`${leadNames(r?.leader).join(" ")} ${it.title ?? ""} ${it.head ?? ""} ${it.lead ?? ""} ${it.body ?? ""} ${it.link ?? ""} ${reportWord(it)}`); };
// a hub line's words, kept by its text (read only)
const restateWords = (text) => tlMemoGet("w", text, (s) => restateSq(unwrapTags(s)).split(/[\s.,:;!?()[\]{}"'`*_~>#|/\\<=·…—]+/).filter((w) => w.length >= 2));
// a word with its trailing particle cut off (kept by the word: the regex ran for every word of every hub line on every call)
const restateStem = (w) => tlMemoGet("st", w, (s) => s.replace(/(으로|에서|에게|께서|은|는|이|가|을|를|의|에|도|로|과|와|요)$/, ""));
// the decision per (line text, card), kept on the report's item while its card is the same string (a redraw of a room asks the same pairs again)
const restateMemo = new WeakMap(), RESTATE_MEMO_MAX = 400;
function restates(text, r, card = restateCard(r)) {
  const it = r?.it, keep = it && typeof it === "object";
  let m = null;
  if (keep) {
    let e = restateMemo.get(it);
    if (!e || e.card !== card) restateMemo.set(it, (e = { card, m: new Map() }));
    m = e.m;
    const hit = m.get(text);
    if (hit !== undefined) return hit;
  }
  const words = restateWords(text);
  let res = false;
  if (words.length) {
    const extra = words.filter((w) => !RESTATE_FILL.has(w) && !card.includes(w) && !(restateStem(w).length >= 2 && card.includes(restateStem(w))));
    res = extra.length <= RESTATE_EXTRA && extra.length * 4 <= words.length;
  }
  if (m) { if (m.size >= RESTATE_MEMO_MAX) m.clear(); m.set(text, res); }
  return res;
}
// -> the indexes of `says` (hub lines, not me) that restate a report of `reps` (see above). `copy` = hcCopyOf(reps, says).
function restatedSays(reps, says, copy) {
  const formal = (r) => r?.it && r.it.kind !== "auto"; // raw traffic (자동 전달) is no key: the 코디네이터's summary of it stays
  const pidRep = new Map(), drop = new Set();
  // a report's names, kind word and card are made once per call, not once per hub line (one call sees one names profile)
  const cands = (reps ?? []).filter(formal).map((c, i) => ({ c, i, ms: Number(c.ms) || 0, names: null, word: null })), cards = new Map();
  const sorted = [...cands].sort((a, b) => a.ms - b.ms || a.i - b.i);
  const lowerMs = (t) => { let lo = 0, hi = sorted.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid].ms < t) lo = mid + 1; else hi = mid; } return lo; };
  const plain = !cands.every((k) => Number.isFinite(k.ms)) || !(says ?? []).every((x) => !x || Number.isFinite(Number(x.ms) || 0)); // an odd time (Infinity): scan every report, as before
  const cardOf = (r) => { let k = cards.get(r); if (k === undefined) cards.set(r, (k = restateCard(r))); return k; };
  for (const [i, r] of copy) { const x = says[i]; if (x?.pid && formal(r)) pidRep.set(x.pid, r); }
  for (const [i, x] of (says ?? []).entries()) {
    if (!x || x.me) continue;
    const ms = Number(x.ms) || 0;
    let r = x.pid ? pidRep.get(x.pid) : null;
    if (!r) {
      const text = String(x.text ?? "");
      // only the reports from RESTATE_MS before the line up to it can match (`sorted` by time, binary search; 1ms of slack, the exact test below decides); the
      // matches are folded in the reports' own order, so the newest one wins and a tie keeps the first, as a plain scan of every report did
      const hit = [];
      if (plain) { for (const k of cands) hit.push(k); }
      else { for (let j = lowerMs(ms - RESTATE_MS - 1); j < sorted.length && sorted[j].ms <= ms + 1; j++) hit.push(sorted[j]); hit.sort((a, b) => a.i - b.i); }
      const named = new Map(), worded = new Map(); // leader -> does the line name it, kind word -> is it in the line (reports share the answers)
      for (const k of hit) {
        const d = ms - k.ms;
        if (d < 0 || d > RESTATE_MS) continue;
        const who = k.c.leader;
        let nm = named.get(who);
        if (nm === undefined) named.set(who, (nm = (k.names ??= leadNames(who)).some((n) => text.includes(n))));
        if (!nm) continue;
        const w = (k.word ??= reportWord(k.c.it));
        let wh = worded.get(w);
        if (wh === undefined) worded.set(w, (wh = text.includes(w)));
        if (!wh) continue;
        if (!r || k.c.ms > r.ms) r = k.c;
      }
    }
    if (r && restates(x.text, r, cardOf(r))) drop.add(i);
  }
  return drop;
}
function timeline(room, leaders, says, mine, waits = [], now = 0) {
  const out = [];
  const seen = new Set();
  for (const { s, owner } of leaders ?? []) {
    if (owner !== room) continue;
    for (const it of s?.items ?? []) {
      const key = `l|${s.leader}|${it.ts}|${it.kind}`; // two reports of one second (a verify and a decision) are two cards
      if (!tlShown(it) || seen.has(key)) continue;
      seen.add(key);
      const w = (waits ?? []).find((x) => x.leader === s.leader && x.ts === it.ts);
      out.push({ key, who: `l:${s.leader}`, ms: Number(it.ms) || 0, ts: it.ts, s, leader: s.leader, it, ...(w ? { waiting: w.kind } : {}) });
    }
    for (const x of s?.subs ?? []) { // a worker's subagent ask / answer (subchat.cjs): a bubble in its thread only, never unread, never a report
      if (!x?.key || seen.has(x.key)) continue;
      seen.add(x.key);
      out.push({ key: x.key, who: `l:${s.leader}`, ms: Number(x.ms) || 0, ts: x.ts, s, leader: s.leader, sub: true, it: { kind: "sub", ts: x.ts, ms: Number(x.ms) || 0, title: "", body: x.text, task: x.title ?? "", from: x.from, to: x.to, type: x.type, ask: Boolean(x.ask), rx: x.rx ?? [] } });
    }
  }
  for (const w of waits ?? []) {
    if (out.some((e) => e.leader === w.leader && e.it?.ts === w.ts)) continue;
    const s = (leaders ?? []).find((l) => l.owner === room && l.s?.leader === w.leader)?.s ?? { leader: w.leader, items: [] };
    out.push({ key: `w|${w.leader}`, who: `l:${w.leader}`, ms: Number(now) || 0, ts: "", s, leader: w.leader, waiting: w.kind, wait: true });
  }
  // A line the person typed into the PO terminal itself arrives from the PO hook as {me: true} and is shown as their own bubble. The desk's
  // own sends are pasted into that terminal too, so the hook sees them as well: such a line is dropped when a desk record that reached the PO
  // (not failed / nopane / gone) has the same text (its `line` or its `text`, whitespace ignored) and came from up to 11 minutes (the Enter
  // button's life) before to 1 minute after it. One desk record covers one typed line.
  // A record the desk marked failed / nopane / gone did not reach the PO as far as the desk knew, so it is matched only after every other record (a hand
  // retyped copy must not turn a failed bubble "sent" while a good record has the same text). When the hook did see its text (#111: the desk's check of
  // the PO's screen can miss a line the PO queued while it was busy), the record IS delivered: it is covered like any other and shown "sent".
  const DESK_BAD = ["failed", "nopane", "gone"];
  const own = (mine ?? []).filter((m) => m.po === room);
  const sentBy = own.filter((m) => !DESK_BAD.includes(m.status)).concat(own.filter((m) => DESK_BAD.includes(m.status)));
  const proven = new Set();
  const pidOf = new Map(); // desk record -> the prompt id of the hook line it matched (#237: a PO reaction names the prompt)
  const taken = new Set();
  const full = tlFull, core = tlCore, cut = tlCut;
  // The PO's reply to a line the desk sent to a leader (#58): the hook gives a prompt and its reply the same pid, and the prompt matched a desk
  // record that has a `to`. Only the 1:1 view reads it (`about`); the bubble does not say "→ leader", since the reply is to the person.
  const about = new Map();
  const fwdOf = new Map(); // desk record -> the forwards of the hook line it matched (the hook line is not drawn then, so the mark moves onto the desk bubble)
  if (room && room !== PO_OTHER) for (const b of sessionBreaks(says)) out.push({ key: `sep|${b.ms}`, who: "sep", ms: b.ms, ts: b.ts, text: `새 세션 시작 · ${NAMES.preset === "coordinator" ? "코디네이터" : "중재자"}`, wait: true }); // #192: a divider where a new Claude session began (wait: it never counts as unread)
  // #87: the PO hook also records a leader's report that arrived as `<hc from=...>`; the report is already on the desk (card or notice), so that copy is not a bubble of the person. One report covers one such line (hcCopyOf).
  // #226 (F): a hub line that only restates a report is not drawn either (restatedSays).
  let hcCopies = new Set(), restated = new Set(); // indexes into `says`
  const turns = []; // #259: the hook's me / say lines in file order ({pid, ms, hc (leader traffic), rec (desk record), ent (the entry drawn)}), paired below
  if (room && room !== PO_OTHER) {
    const reps = out.filter((e) => e.it).map((e) => ({ leader: e.leader, ms: e.ms, it: e.it })); // every shown report, 시작 included
    const copy = hcCopyOf(reps, says);
    hcCopies = new Set(copy.keys());
    restated = restatedSays(reps, says, copy);
  }
  if (room && room !== PO_OTHER) for (const [n, x] of (says ?? []).entries()) {
    if (x.me) {
      if (hcCopies.has(n)) { turns.push({ me: true, pid: x.pid, ms: Number(x.ms) || 0, hc: true, from: x.from || hcSender(x.text) }); continue; }
      const k = hookKey(x.text);
      const i = sentBy.findIndex((m, j) => !taken.has(j) && tlWindow(x.ms, Number(m.ms) || 0) && tlMatches(k, m));
      if (i >= 0) { taken.add(i); proven.add(sentBy[i]); turns.push({ me: true, pid: x.pid, ms: Number(x.ms) || 0, rec: sentBy[i] }); if (x.pid) pidOf.set(sentBy[i], x.pid); if (x.pid && sentBy[i].to) about.set(x.pid, sentBy[i].to); if (x.fwd?.length) fwdOf.set(sentBy[i], x.fwd); continue; }
      const exit = hcExitNotice(x.text) || handoffNotice(x.text);
      if (exit) { out.push({ key: `sys|${x.ms}|${x.text}`, who: "sep", sys: true, ms: Number(x.ms) || 0, ts: x.ts, text: exit, wait: true }); turns.push({ me: true, pid: x.pid, ms: Number(x.ms) || 0, hc: true }); continue; }
      const from = x.from || hcSender(x.text);
      if (from) { // #226: a leader's line the hub received as <hc from=...> that matched no report: the leader's own (an auto-forward is a status, see msgThreads), never "나"
        const s = (leaders ?? []).find((l) => l.owner === room && l.s?.leader === from)?.s ?? { leader: from, items: [] };
        const anon = Boolean(x.anon) || hcAnon(x.text); // #264: no leader of this room, kept out of the person's threads (parsePoLines sets x.anon: the live text has no <hc> wrapper left)
        out.push({ key: `hc|${x.ms}|${from}|${x.text}`, who: `l:${from}`, ms: Number(x.ms) || 0, ts: x.ts, s, leader: from, hc: true, ...(anon ? { anon } : {}), it: hcLineItem(x) });
        turns.push({ me: true, pid: x.pid, ms: Number(x.ms) || 0, hc: true, from, anon });
        continue;
      }
      const ent = { key: `me|${x.ms}|${x.text}`, who: "me", id: "", at: Number(x.ms) || 0, ms: Number(x.ms) || 0, ts: x.ts, text: unwrapTags(x.text), to: "", kind: "chat", status: "sent", typed: true, ...(x.pid ? { pid: x.pid } : {}), ...(x.imgs?.length ? { imgs: x.imgs } : {}), ...(x.files?.length ? { files: x.files } : {}), ...(x.fwd?.length ? { fwd: x.fwd } : {}) };
      out.push(ent);
      turns.push({ me: true, pid: x.pid, ms: ent.ms, ent });
      continue;
    }
    if (restated.has(n)) { turns.push({ pid: x.pid, ms: Number(x.ms) || 0 }); continue; } // #226 (F): only restates a report that is already the leader's reply (#259: it still answered a prompt)
    const po = { key: `po|${x.ms}|${x.text}`, who: "po", ms: Number(x.ms) || 0, ts: x.ts, text: unwrapTags(x.text), to: x.to || "", ...(!x.to && x.pid && about.get(x.pid) ? { about: about.get(x.pid) } : {}), ...(x.card ? { card: x.card } : {}) };
    out.push(po);
    turns.push({ pid: x.pid, ms: po.ms, ent: po });
  }
  const recEnt = new Map(); // desk record -> the entry drawn for it
  for (const x of mine ?? []) if (x.po === room) { const ent = { key: `me|${x.ms}|${x.text}`, who: "me", id: x.id || "", at: Number(x.at ?? x.ms) || 0, ms: Number(x.ms) || 0, ts: x.ts, text: x.text, to: x.to || "", ...(x.tos?.length ? { tos: x.tos } : {}), kind: x.kind || "chat", ...(x.direct ? { direct: true } : {}), ...(x.re ? { re: String(x.re) } : {}), status: proven.has(x) ? "sent" : liveStatus(x.status || "sent", x.at ?? x.ms, now), ...(x.imgs?.length ? { imgs: x.imgs } : {}), ...(x.files?.length ? { files: x.files } : {}), ...(fwdOf.get(x)?.length ? { fwd: fwdOf.get(x) } : {}), ...(pidOf.get(x) ? { pid: pidOf.get(x) } : {}), ...(x.phone ? { phone: true } : {}), ...(x.rq ? { rq: String(x.rq) } : {}) }; out.push(ent); recEnt.set(x, ent); }
  // #260: a card the person already answered is no longer waiting, though the leader's wait label is still set (waitAnswered).
  const lines = out.filter((e) => e.who === "me");
  for (const e of out) if (e.waiting && !e.wait && waitAnswered(e.leader, e.ms, lines)) delete e.waiting;
  // Two entries with the same key (the same text at the same ms) would share one element id: the later ones get a #n suffix.
  const used = new Map();
  for (const e of out) {
    const n = used.get(e.key) ?? 0;
    used.set(e.key, n + 1);
    if (n) e.key = `${e.key}#${n}`;
  }
  // #259: a hook `say` answers one of the person's `me` lines; the 코디네이터's reply goes to the thread of the one it answers (`ans` = that entry's final key). The hook gives a
  // prompt typed while a turn runs the pid of that running turn, and the reply to the queued line comes later under a new pid with no `me` line of its own. So a say with
  // pid P answers (a) the oldest unanswered me line of pid P, else (b) the oldest unanswered me line of a pid that already had its say (a leftover queued line), else
  // nothing (the old placement stays). A leader's traffic (<hc>) is a line in the queue but never an answer target (#264: the say answering it gets hcFrom = its sender). A pid that never said (an interrupted turn) leaves no
  // leftover, and a leftover older than a line that was just answered is dropped (its answer, if any, was folded into an earlier reply).
  const waiting = [], said = new Set();
  for (const t of turns) {
    if (t.me) { waiting.push(t); continue; }
    if (!t.pid) continue;
    let i = waiting.findIndex((m) => m.pid === t.pid);
    const direct = i >= 0;
    if (!direct) i = waiting.findIndex((m) => m.pid && said.has(m.pid) && m.ms <= t.ms);
    said.add(t.pid);
    if (i < 0) continue;
    const [m] = waiting.splice(i, 1);
    if (direct) for (let j = waiting.length - 1; j >= 0; j--) if (waiting[j].pid !== t.pid && waiting[j].ms < m.ms) waiting.splice(j, 1);
    const target = m.hc ? null : m.ent ?? recEnt.get(m.rec);
    if (t.ent && target) t.ent.ans = target.key;
    else if (t.ent && m.hc) { t.ent.hcFrom = m.from || "?"; if (m.anon) t.ent.hcAnon = true; } // #264: the turn began with another agent's <hc>, not with a line of the person
  }
  return out.map((e, i) => ({ e, i })).sort((a, b) => a.e.ms - b.e.ms || a.i - b.i).map((x) => x.e);
}
// #237 reactions: the chips under a message. Three sources, one pure model (reactModel), drawn by the desk at render time (never inside the memoized timeline,
// the automatic ones change with the clock and the live terminal):
//  - react lines: a leader's {kind:"react"} line in its own file (herdr-team.sh react: the target is the newest message sent TO that leader at or before the line's ts),
//    the PO hook's {kind:"react", pid} line (the target is the person's line with that prompt id); op "clear" drops every reaction that actor has on the target,
//    the automatic 👀 / ✅ included;
//  - automatic ones, nothing written: for the NEWEST message to a session, 👀 while the turn that began at / after it is running, ✅ when that turn ended and the
//    session has said nothing since (a 자동 전달 is no reply); a reply (a report or a line of that session after the message) means no automatic reaction;
//  - the person's own: a small fixed set (REACT_SET), kept in the desk's own records (REACT_KEY, main.js), never sent to any session.
const REACT_SET = ["👍", "✅", "❌", "👀", "❤️", "🎉", "🙏"]; // #250: ❌ marks a message as "won't do"
const REACT_MAX = 400; // how many messages keep the person's own reactions (the oldest go first)
const REACT_SLACK_MS = 1000; // a react line's ts has whole seconds, and the hook stamps a prompt a little after the desk pasted it
const rxHash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); };
const RX_KEYS = new WeakMap();
// The id the person's reactions on a message are stored under: a desk record's id, else a hash of the entry key (who, time and words), stable across restarts.
function rxKey(e) {
  if (!e) return "";
  if (e.id) return `m:${e.id}`;
  let k = RX_KEYS.get(e);
  if (k === undefined) RX_KEYS.set(e, (k = rxHash(String(e.key ?? "").replace(/#\d+$/, ""))));
  return k;
}
// The stored list [{k, e: [emoji], at}] after the person toggled `emoji` on message `k` (a chip of their own clicked again removes it). An emoji outside REACT_SET changes nothing.
// Newest-touched first and at most REACT_MAX messages are kept; a message left with none is dropped.
function reactToggle(list, k, emoji, now = 0) {
  const src = (Array.isArray(list) ? list : []).filter((x) => x && typeof x.k === "string" && Array.isArray(x.e));
  if (!k || !REACT_SET.includes(emoji)) return src;
  const old = src.find((x) => x.k === k);
  const has = old ? old.e.includes(emoji) : false;
  const e = has ? old.e.filter((x) => x !== emoji) : [...(old?.e ?? []), emoji];
  const rest = src.filter((x) => x.k !== k);
  return (e.length ? [{ k, e, at: Number(now) || 0 }, ...rest] : rest).slice(0, REACT_MAX);
}
// {<message id>: [emoji]} of a stored list (only emoji of REACT_SET).
function reactMine(list) {
  const out = {};
  for (const x of Array.isArray(list) ? list : []) if (x && typeof x.k === "string" && Array.isArray(x.e)) { const e = x.e.filter((m) => REACT_SET.includes(m)); if (e.length) out[x.k] = e; }
  return out;
}
// #289: the phone's SET ops [{ms, k, e, on}] (inbox.cjs readRemoteReact) applied to the stored list: only ops newer than `mark` (the newest ms already
// applied), in ms order; an op whose state already holds changes nothing. -> {list (the same array when nothing changed), mark (the newest ms seen, else mark)}.
function reactApplyPhone(list, ops, mark = 0) {
  let out = Array.isArray(list) ? list : [], m = Number(mark) || 0;
  const todo = (Array.isArray(ops) ? ops : []).filter((o) => o && typeof o.ms === "number" && o.ms > m && typeof o.k === "string" && o.k && REACT_SET.includes(o.e) && typeof o.on === "boolean");
  for (const o of todo.sort((a, b) => a.ms - b.ms)) {
    if ((reactMine(out)[o.k] ?? []).includes(o.e) !== o.on) out = reactToggle(out, o.k, o.e, o.ms);
    m = o.ms;
  }
  return { list: out, mark: m };
}
// entries: the room's timeline. ctx: {lr: [{leader, ms, emoji, op}] (leader files), pr: [{ms, emoji, op, pid}] (PO files), mine: reactMine(...),
//   turnOf(actor): the session of actor "po" | "l:<leader>" as {prompt, stop (ms), live ("working" | "blocked" | "idle" | "" when unknown)} or null}.
// The parts reactModel and reactWork share: the room's lines that can carry a reaction (list), the react lines applied (cells: entry key -> {by: Map(actor ->
// Map(emoji -> auto)), off: Set(actor)}, made by cell(e)) and the automatic targets (auto: [{actor, key, open}], open = the turn is running = 👀, else ✅).
function rxBase(entries, ctx = {}) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && e.key && !e.wait && e.who !== "sep" && e.who !== "more" && e.who !== "thread" && e.who !== "root-meta");
  const lastReply = new Map(); // "po" | "l:<leader>" -> the newest line of that actor (an auto-forward is none)
  const msgs = [];
  for (const e of list) {
    if (e.who === "me") { msgs.push(e); continue; }
    const who = e.who === "po" || (typeof e.who === "string" && e.who.startsWith("l:")) ? e.who : "";
    const ms = Number(e.ms) || 0;
    if (who && e.it?.kind !== "auto" && !e.sub && ms > (lastReply.get(who) ?? 0)) lastReply.set(who, ms);
  }
  const cells = new Map(); // entry key -> {by: Map(actor -> Map(emoji -> auto)), off: Set(actor)}
  const cell = (e) => { let c = cells.get(e.key); if (!c) cells.set(e.key, (c = { by: new Map(), off: new Set() })); return c; };
  const namesOf = (m) => [...new Set((m.tos?.length ? m.tos : [m.to]).filter(Boolean))];
  // the session a message went to: the leaders it names (a chat line), else the PO (the person's own line in the PO terminal, an answer, a choice)
  const actorsOf = (m) => (m.typed || (m.kind ?? "chat") !== "chat" || !namesOf(m).length ? ["po"] : namesOf(m).map((n) => `l:${n}`));
  // 1. the react lines, oldest first, so a "clear" followed by an "add" keeps the add
  const events = [];
  for (const r of ctx.lr ?? []) if (r?.leader) events.push({ ms: Number(r.ms) || 0, actor: `l:${r.leader}`, emoji: r.emoji, op: r.op, leader: r.leader });
  for (const r of ctx.pr ?? []) if (r?.pid) events.push({ ms: Number(r.ms) || 0, actor: "po", emoji: r.emoji, op: r.op, pid: r.pid });
  events.sort((a, b) => a.ms - b.ms);
  for (const ev of events) {
    let target = null;
    if (ev.pid) target = msgs.find((m) => m.pid === ev.pid) ?? null;
    else for (const m of msgs) if (!m.typed && namesOf(m).includes(ev.leader) && (Number(m.ms) || 0) <= ev.ms + REACT_SLACK_MS && (!target || (Number(m.ms) || 0) >= (Number(target.ms) || 0))) target = m;
    if (!target) continue;
    const c = cell(target);
    if (ev.op === "clear") { c.by.delete(ev.actor); c.off.add(ev.actor); } else if (ev.emoji) { if (!c.by.has(ev.actor)) c.by.set(ev.actor, new Map()); c.by.get(ev.actor).set(ev.emoji, false); }
  }
  // 2. the automatic ones: only the newest message to each session (an older one was answered or passed over), and only a message that reached it
  const newest = new Map();
  for (const m of msgs) if (m.status === "sent") for (const a of actorsOf(m)) if (!newest.has(a) || (Number(m.ms) || 0) >= (Number(newest.get(a).ms) || 0)) newest.set(a, m);
  const auto = [];
  for (const [actor, m] of newest) {
    const ms = Number(m.ms) || 0;
    const c = cell(m);
    const t = typeof ctx.turnOf === "function" ? ctx.turnOf(actor) : null;
    if (c.off.has(actor) || (lastReply.get(actor) ?? 0) > ms || !t || !((Number(t.prompt) || 0) >= ms - REACT_SLACK_MS)) continue; // none yet: no turn began after the message
    // Running: the live terminal status when it is known (a turn the person interrupted fires no Stop hook, the hook times alone would show 👀 forever), else the hook times.
    auto.push({ actor, key: m.key, open: t.live ? t.live === "working" || t.live === "blocked" : (Number(t.prompt) || 0) > (Number(t.stop) || 0) });
  }
  return { list, cells, cell, auto };
}
// -> Map(entry key -> [{emoji, count, mine?, auto?}]): the automatic ones first, then in the order they were added; a message with none is absent.
function reactModel(entries, ctx = {}) {
  const out = new Map();
  const { list, cells, cell, auto } = rxBase(entries, ctx);
  for (const { actor, key, open } of auto) {
    const c = cells.get(key), emoji = open ? "👀" : "✅";
    if (!c.by.has(actor)) c.by.set(actor, new Map());
    if (!c.by.get(actor).has(emoji)) c.by.get(actor).set(emoji, true);
  }
  // 3. the person's own
  const mine = ctx.mine ?? {};
  if (Object.keys(mine).length) for (const e of list) { const em = mine[rxKey(e)]; if (em?.length) { const c = cell(e); c.by.set("me", new Map(em.map((x) => [x, false]))); } }
  for (const [key, c] of cells) {
    const chips = new Map();
    for (const [actor, set] of c.by) for (const [emoji, auto] of set) {
      const x = chips.get(emoji) ?? { emoji, count: 0, auto: true, mine: false };
      x.count++;
      if (!auto) x.auto = false;
      if (actor === "me") x.mine = true;
      chips.set(emoji, x);
    }
    const arr = [...chips.values()].map((x) => ({ emoji: x.emoji, count: x.count, ...(x.mine ? { mine: true } : {}), ...(x.auto ? { auto: true } : {}) }));
    if (arr.length) out.set(key, [...arr.filter((x) => x.auto), ...arr.filter((x) => !x.auto)]);
  }
  return out;
}
// #251: the sessions working on a message right now: Map(entry key -> [actor]) for each automatic target whose turn runs (where reactModel puts the automatic 👀,
// also when the session's own 👀 stands in for it); a cleared, answered or ended one is absent. The desk draws "⚙️ 작업 중" and the step line next to its chips.
function reactWork(entries, ctx = {}) {
  const out = new Map();
  for (const { actor, key, open } of rxBase(entries, ctx).auto) if (open) out.set(key, [...(out.get(key) ?? []), actor]);
  return out;
}
// What the person sent from the desk, one record per send (answer buttons, option chips and the chat box all go through deliver()):
// {id, ts, ms, text (what the person wrote: "확인 완료", "1안 선택", the answer, the chat line - never the long "Panel answer" wrapper), line (what was
// pasted: the retry sends exactly this), to (leader), po (the room), kind: answer | verify | choice | chat, status}. Null when there is nothing to record.
// status follows the real outcome: sending (pasted, Enter on its way) -> sent | noenter (pasted, Enter did not go);
// opening (no PO pane yet, sent by itself once it opens) -> nopane (it did not open in time); held (PO blocked: pasted only); gone (the Enter button found
// the pasted line no longer in the PO's input: send it again); failed (paste failed).
const CHAT_KINDS = ["answer", "verify", "choice", "chat", "shell"];
const CHAT_STATUS = ["sending", "opening", "sent", "noenter", "held", "gone", "nopane", "failed"];
// Control characters (except line break and tab), zero-width and bidi-override characters out of text that is shown or sent: a PO screen read
// back with `hc read` or a typed line must not carry terminal escapes or text-direction tricks into the desk or the PO's input.
const CTRL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const cleanText = (s) => String(s ?? "").replace(/\r\n?/g, "\n").replace(CTRL_CHARS, "");
// ak: the key of the leader's ask card this send answers ("" for none): a resend that goes through marks that card sent again.
function chatRecord(rec, status, now = 0, seq = "") {
  const text = cleanText(rec?.text).trim();
  const imgs = (Array.isArray(rec?.imgs) ? rec.imgs : []).filter((x) => typeof x === "string" && x).slice(0, 4);
  const files = (Array.isArray(rec?.files) ? rec.files : []).filter((x) => typeof x === "string" && x).slice(0, MAX_FILES);
  if ((!text && !imgs.length && !files.length) || !rec?.po) return null;
  const ms = Number(now) || 0;
  const tos = [...new Set((Array.isArray(rec?.tos) ? rec.tos : []).map((x) => String(x ?? "")).filter(Boolean))].slice(0, 8); // every leader the line names (#58); `to` stays the first
  return { id: `${ms}-${String(seq ?? "")}`, at: ms, ts: new Date(ms).toISOString(), ms, text, ...(imgs.length ? { imgs } : {}), ...(files.length ? { files } : {}), line: cutHead(cleanText(rec.line ?? text), 4000), to: String(rec.to ?? ""), ...(tos.length > 1 ? { tos } : {}), po: String(rec.po), kind: CHAT_KINDS.includes(rec.kind) ? rec.kind : "chat", ak: String(rec.ak ?? ""), ...(rec.direct ? { direct: true } : {}), ...(rec.re ? { re: String(rec.re) } : {}), status: CHAT_STATUS.includes(status) ? status : "failed" };
}
// The list with record `id` set to `status` at `now` (null when there is no such record or it already has it).
function setChatStatus(list, id, status, now = 0) {
  if (!CHAT_STATUS.includes(status) || !Array.isArray(list)) return null;
  const i = list.findIndex((x) => x && x.id === id);
  if (i < 0 || list[i].status === status) return null;
  return list.map((x, j) => (j === i ? { ...x, status, at: Number(now) || 0 } : x));
}
// The list without record `id` (null when there is no such record). Only a bubble that failed to send may go (see mineActs' "delete").
function dropChat(list, id) {
  if (!Array.isArray(list) || !list.some((x) => x && x.id === id)) return null;
  return list.filter((x) => !(x && x.id === id));
}
// The person's sends from the phone (inbox.cjs readRemoteSent: remote/sent.jsonl) as read-only "me" records, merged into the desk's own at render time and
// never written to the shared chat store: status "sent" (mineActs gives no resend / delete) and an `r-` id no desk record has. `leaders` = [{s, owner}] as
// view() builds them: a record to a leader goes to the room that owns that leader now, else to the hub it names; one with neither is dropped.
function remoteMine(list, leaders) {
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r !== "object") continue;
    const owner = r.to ? (leaders ?? []).find((l) => l?.s?.leader === r.to)?.owner : "";
    const po = String(owner || r.po || "");
    if (po) out.push({ ...r, status: "sent", phone: true, at: Number(r.ms) || 0, po });
  }
  return out;
}
// #324: what the person read on the phone (inbox.cjs readRemoteSeen: remote/seen.json, {"ch:<channel id>" | "ag:<leader>": ms}) as the desk's marks:
// {rooms: {<room>: ms}, leads: {<leader>: ms}}. A channel's mark is its room's (the channel's po; a key no channel has is taken as a
// room id, as the bridge also sends a room's mark as "ch:<room>"); a leader's covers its thread in any room. Never written to the desk's own marks.
function phoneSeen(map, channels = []) {
  const rooms = {}, leads = {};
  const list = Array.isArray(channels) ? channels : Array.isArray(channels?.channels) ? channels.channels : [];
  for (const [k, v0] of Object.entries(map && typeof map === "object" && !Array.isArray(map) ? map : {})) {
    const v = Number(v0), m = /^(ch|ag):([A-Za-z0-9._-]{1,64})$/.exec(k);
    if (!m || !Number.isFinite(v) || v <= 0) continue;
    let o = leads, id = m[2];
    if (m[1] === "ch") { o = rooms; id = String(list.find((c) => c?.id === id)?.po || id); }
    if (id && v > (o[id] ?? 0)) o[id] = v;
  }
  return { rooms, leads };
}
// A mark map with the phone's laid on: the newer of the two per key (the desk's map is not changed).
function seenMax(desk, phone) {
  const out = { ...(desk && typeof desk === "object" ? desk : {}) };
  for (const [k, v] of Object.entries(phone ?? {})) if (Number(v) > (Number(out[k]) || 0)) out[k] = Number(v);
  return out;
}
// The small dim note under a bubble that is not (fully) sent: "" when it was sent. `blocked`: the PO still waits on a prompt; `age`: ms since
// the status last changed (an Enter button older than ENTER_TTL_MS is gone: the pasted line may not be in the input any more).
const ENTER_TTL_MS = 10 * 60 * 1000;
const MINE_NOTE = { sending: "보내는 중…", opening: "코디네이터 칸을 여는 중 — 열리면 자동으로 보냅니다", held: "코디네이터가 질문 중이라 붙여 넣기만 했습니다 — 아래 질문에 먼저 답하세요", noenter: "붙여 넣었지만 Enter가 눌리지 않았습니다", gone: "보낸 글이 입력창에 없습니다 — 다시 보내세요", nopane: "보내지 못함 — 코디네이터 칸이 열리지 않았습니다", failed: "보내지 못함 — 붙여 넣기 실패" };
function mineNote(status, blocked = true, age = 0) {
  const old = Number(age) > ENTER_TTL_MS;
  if (status === "held" && !blocked) return old ? "오래되어 입력창에 없을 수 있습니다 — 다시 보내세요" : "질문에 답했습니다 — Enter를 눌러 보내거나 다시 보내세요";
  if (status === "noenter" && old) return "오래되어 입력창에 없을 수 있습니다 — 다시 보내세요";
  return MINE_NOTE[status] ?? "";
}
// The buttons a bubble offers, in order: "resend" (nothing reached the PO, or its pasted line is gone: send it again; a bubble that failed also offers "delete": drop it for good) and "enter" (it is pasted
// into a normal prompt: only Enter is missing). A held one offers none while the PO still waits on its question (Enter there would answer the
// question; that is only offered next to the question itself), and Enter and resend after it was answered. An Enter older than ENTER_TTL_MS
// becomes a resend.
function mineActs(status, blocked = false, age = 0) {
  if (status === "nopane" || status === "failed" || status === "gone") return ["resend", "delete"];
  const fresh = !(Number(age) > ENTER_TTL_MS);
  if (status === "noenter") return fresh ? ["enter"] : ["resend"];
  if (status === "held" && !blocked) return fresh ? ["enter", "resend"] : ["resend"];
  return [];
}
// A record that stayed "sending" / "opening" (the desk that was sending it went away) no longer waits: sending -> noenter (maybe pasted, Enter
// unknown: the Enter button is safe, an empty Enter does nothing), opening -> nopane.
const SENDING_STALE_MS = 20000;
const liveStatus = (status, ms, now) => (now - (Number(ms) || 0) <= SENDING_STALE_MS ? status : status === "sending" ? "noenter" : status === "opening" ? "nopane" : status);
// Who writes the app icon badge: one copy at a time (`lease` {id, ts}, shared). "write" when this copy holds it or its holder went quiet
// (ttl: a little over two 30 s refreshes, so a closed pane gives the badge to the next copy within about a minute).
const badgeTurn = (lease, id, now, ttl = 65000) => (!lease || lease.id === id || now - (Number(lease.ts) || 0) > ttl ? "write" : "skip");
// A PO that waits on a prompt: the last lines of its screen, and the numbered choices on it ("❯ 1. Yes" / "2. No ..."). The desk shows them and the
// person presses one; nothing is ever pressed by itself. The choices are the last contiguous run of numbered rows (1, 2, ...) once the footer
// (hint lines like "Esc to cancel · Tab to amend", box borders) at the bottom of the screen is skipped; else none.
// A spinner / timer row of the PO ("✻ Waiting (12s)", "✻ Thinking… (3s · esc to interrupt)"): it changes every second without the question
// changing, so it is neither shown nor part of the signature.
const PROMPT_TIMER = /^[\s│┃|]*[^\p{L}\p{N}\s]?\s*\p{L}[\p{L}\s'-]{0,30}[….]*\s*\((?:\d+\s*[hms]\s*)+[^)]*\)[\s│┃|]*$/u;
const promptTail = (text, n = 10) => cleanText(text).split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() && !PROMPT_TIMER.test(l)).slice(-n).map((l) => (l.length > 140 ? `${cutHead(l, 139)}…` : l));
const PROMPT_NUM = /^[\s│┃|]*([❯>›])?\s*(\d{1,2})[.)]\s+(\S.*?)[\s│┃|]*$/;
const promptFooter = (l) => /^[^\p{L}\p{N}]*$/u.test(l) || (l.length <= 140 && /\b(esc|enter|tab|ctrl|shift|alt)\b|^\s*[↑↓←→]|\? for shortcuts/i.test(l));
// {options: [{key, label, on}], head: the up to 2 lines right above the choices, tabs: the tab bar line of a multi-question prompt or ""}.
// Options only when they are 1..N (2 or more). A choice may carry description lines under it (AskUserQuestion: the row is indented deeper than the
// number): those belong to the choice above and do not break the run. The tab bar ("← ☐ Scope  ☐ Priority  ✔ Submit →") is the line with arrows and
// checkbox marks somewhere above the choices; it is kept so the desk can offer the tab keys.
const promptCol = (l) => l.length - l.replace(/^[\s│┃|]*/, "").length;
const PROMPT_TABS = /←.*→|→.*←/; // the bar has both arrows (and a checkbox mark, below)
const PROMPT_MARK = /[☐☒☑✔✓□■]/;
function promptParse(text) {
  const lines = promptTail(text, 24);
  const num = lines.map((l) => PROMPT_NUM.exec(l));
  const none = { options: [], head: [], tabs: "" };
  // the numbered row that owns line i: itself, or the one up to 4 lines above it when every line between is a description (indented deeper than its number)
  const owner = (i) => {
    for (let j = i; j >= 0 && i - j <= 4; j--) {
      if (!num[j]) continue;
      const col = lines[j].search(/\d/);
      for (let k = j + 1; k <= i; k++) if (promptCol(lines[k]) <= col && !/^[^\p{L}\p{N}]*$/u.test(lines[k])) return -1; // a rule line (no letters or digits) between choices is skipped
      return j;
    }
    return -1;
  };
  let end = lines.length - 1;
  for (let skip = 0; end >= 0 && !num[end] && skip < 6 && promptFooter(lines[end]); skip++) end--;
  if (end < 0) return none;
  end = owner(end);
  if (end < 0) return none;
  const rows = [end];
  while (Number(num[rows[rows.length - 1]][2]) > 1) {
    const prev = owner(rows[rows.length - 1] - 1);
    if (prev < 0) break;
    rows.push(prev);
  }
  rows.reverse();
  const options = rows.map((j) => { const m = num[j]; return { key: m[2], label: cutHead(m[3].trim(), 80), on: m[1] === "❯" || m[1] === "›" }; });
  if (options.length < 2 || !options.every((o, i) => Number(o.key) === i + 1)) return none;
  const start = rows[0];
  const tabs = lines.slice(Math.max(0, start - 5), start).reverse().find((l) => PROMPT_TABS.test(l) && PROMPT_MARK.test(l)) ?? ""; // only near the question: an arrow line far up is output
  return { options: options.slice(0, 8), head: lines.slice(Math.max(0, start - 2), start), tabs: tabs.replace(/[│┃|]/g, " ").replace(/\s+/g, " ").trim() };
}
const promptOptions = (text) => promptParse(text).options;
// Codex's full-screen review of changed hooks ("2 hooks need review before they can run" / "1 hook needs review before it can run", footer "t trust · esc back"
// or "t trust all · enter review · esc close"). hc does not report it as blocked. {all} = the footer offers "t trust all"; null when the screen is not that review.
const CODEX_HOOK_HEAD = /\b\d+ hooks? needs? review before (?:it|they) can run\b/i;
function codexHookReview(text) {
  const squeeze = (lines) => lines.join("\n").replace(/[│┃]/g, " ").replace(/[ \t]+/g, " ");
  if (!CODEX_HOOK_HEAD.test(squeeze(promptTail(text, 40))) || !/\bt trust\b/i.test(squeeze(promptTail(text, 6)))) return null;
  return { all: /\bt trust all\b/i.test(squeeze(promptTail(text, 6))) };
}
// What identifies the question on screen: the choices (without which one is highlighted) and the lines above them, whitespace squeezed; when
// there are no choices, the last 6 lines. Equal before and after means the same question, whatever the status line below it does.
function promptSig(text) {
  const p = promptParse(text);
  const lines = p.options.length ? [...p.head, ...p.options.map((o) => `${o.key}. ${o.label}`)] : promptTail(text, 6);
  return lines.map((l) => l.replace(/\s+/g, " ").trim()).join("\n");
}
// Whether two reads of a PO's screen show the same thing (the last 40 rows, whitespace squeezed, timer rows left out): then the panel is not redrawn.
const promptSame = (a, b) => promptTail(a, 40).map((l) => l.replace(/\s+/g, " ").trim()).join("\n") === promptTail(b, 40).map((l) => l.replace(/\s+/g, " ").trim()).join("\n");
// Whether the pasted `line` is still in the PO's input: the start or the end of its text is among the last 14 screen lines (box borders and
// whitespace ignored), or, for a long / multi-line paste the PO folds into "[Pasted text …]", that marker is.
function inputHas(screen, line) {
  const squeeze = (s) => s.replace(/[│┃|]/g, " ").replace(/\s+/g, " ").trim();
  const want = squeeze(cleanText(line)).replace(/^!\s*/, ""); // bash mode draws the "!" apart from the command
  if (!want) return false;
  const hay = squeeze(cleanText(screen).split("\n").filter((l) => l.trim()).slice(-14).join("\n"));
  if (/\n/.test(cleanText(line).trim()) || want.length > 200) return /\[Pasted text/i.test(hay) || hay.includes(cutHead(want, 24)) || hay.includes(cutTail(want, 24));
  return hay.includes(cutHead(want, 24)) || hay.includes(cutTail(want, 24));
}
// A desk line that is a shell command for the PO's own prompt ("!ls": Claude Code's bash mode starts with "!"). null for any other text,
// "" for a bare "!"; "!!" is not one. The command is the rest of the line, trimmed.
const bangCommand = (text) => { const m = /^\s*!(?!!)([\s\S]*)$/.exec(String(text ?? "")); return m ? m[1].trim() : null; };
// #163: UI mode runs a desk line that starts with "!" as a shell command in the PO's working folder (it is NOT sent to the PO).
// shellIntent(text): {mode: "run", cmd} for "!cmd", {mode: "hint"} for a lone "!" (or "!" + blanks), {mode: "escape", text} for "\!..." (the person wants a literal "!":
// the backslash is dropped and the text goes to the PO as usual), null for anything else ("!!" included: it was never a command).
// The "running" bubble text of a '!' command (same text as inbox.cjs shellRunning; the 30 s limit is SHELL_TIMEOUT_MS there).
function shellRunningText(cmd, dir) {
  return `$ ${String(cmd ?? "").trim().replace(/```/g, "ˋˋˋ")}\n${dir ? `폴더: ${dir}\n` : ""}⏳ 실행 중… (최대 30초) 끝나면 이 말풍선이 결과로 바뀝니다`;
}
function shellIntent(text) {
  const s = String(text ?? "");
  const esc = /^\s*\\(![\s\S]*)$/.exec(s);
  if (esc) return { mode: "escape", text: esc[1] };
  const cmd = bangCommand(s);
  if (cmd === null) return null;
  return cmd ? { mode: "run", cmd } : { mode: "hint" };
}
// What stands in the PO's input box on its screen: the text after the last prompt mark (❯ > ›) among the last 14 lines (box borders ignored), "" for an empty
// box, null when no prompt line is there. A dim placeholder hint reads as text (colors are not on the screen), so the desk then refuses: it never types over text.
function promptInput(screen) {
  const lines = cleanText(screen).split("\n").filter((l) => l.trim()).slice(-14);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^[\s│┃|]*([❯>›])(?:\s+(.*?))?[\s│┃|]*$/.exec(lines[i]);
    if (m) return (m[2] ?? "").trim();
  }
  return null;
}
// Codex 0.179 async questions (request_user_input_async) as measured on its screen; `live` = the ⇧← answer panel can still open (the turn runs).
// After the turn ends the panel is gone and any later prompt line is the reply.
const CX_SQ = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const cxSame = (a, b) => { const x = CX_SQ(a).replace(/…$/, ""), y = CX_SQ(b).replace(/…$/, ""); return Boolean(x && y) && (x.startsWith(y) || y.startsWith(x)); };
function codexAsk(text) {
  const lines = cleanText(text).split("\n").map((l) => l.replace(/[\s│┃]+$/, ""));
  const filled = lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
  const composer = filled.slice(-6).reverse().find((i) => /^› /.test(lines[i])) ?? -1;
  let from = 0;
  lines.forEach((l, i) => { if (i !== composer && /^› /.test(l) && !/^› <hc\b/.test(l)) from = i + 1; });
  const qs = [], res = [];
  for (let i = from; i < lines.length; i++) {
    const l = lines[i];
    const re = /^↪ Re: (.+)$/.exec(l);
    if (re) { res.push(re[1]); continue; }
    const q = /^\? (\S.*)$/.exec(l);
    if (!q) continue;
    let title = q[1];
    let j = i + 1;
    for (; j < lines.length && /^ {2}(?![•·] )\S/.test(lines[j]); j++) title += ` ${lines[j].trim()}`;
    const options = [];
    for (; j < lines.length; j++) {
      const o = /^ {2}[•·] (\S.*)$/.exec(lines[j]);
      if (o) { options.push(o[1].trim()); continue; }
      if (options.length && /^ {4}\S/.test(lines[j])) { options[options.length - 1] += ` ${lines[j].trim()}`; continue; }
      if (!lines[j].trim() && !options.length) continue;
      break;
    }
    qs.push({ title: CX_SQ(title), options: options.slice(0, 9) });
    i = j - 1;
  }
  const open = qs.filter((q) => !res.some((r) => cxSame(q.title, r)));
  if (!open.length) return null;
  const tail = lines.slice(-14).join("\n");
  return { qs: open, live: /⇧← to answer/.test(tail) || Boolean(codexPanel(text)) };
}
function codexPanel(text) {
  const lines = cleanText(text).split("\n").map((l) => l.replace(/[\s│┃]+$/, ""));
  let foot = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 8); i--) if (/enter submit\s+⌃\] skip/.test(lines[i])) { foot = i; break; }
  if (foot < 0) return null;
  let head = -1;
  for (let i = foot - 1; i >= Math.max(0, foot - 30); i--) if (/^• Queued follow-up inputs/.test(lines[i])) { head = i; break; }
  if (head < 0) return null;
  const body = lines.slice(head + 1, foot).filter((l) => l.trim() && !/^\s*\d+ of \d+$/.test(l));
  const first = body.findIndex((l) => /^\s*(?:›\s*)?\d+\.\s/.test(l) || /^\s*Type your answer$/.test(l));
  const title = CX_SQ(body.slice(0, first < 0 ? body.length : first).join(" "));
  const options = first < 0 ? [] : body.slice(first).map((l) => /^\s*(?:›\s*)?\d+\.\s+(.+)$/.exec(l)?.[1]?.trim()).filter(Boolean);
  return title ? { title, options, free: !options.length } : null;
}
const codexAnswerLine = (title, answer) => `질문 "${cutHead(CX_SQ(title), 120)}"에 대한 답: ${CX_SQ(answer)}`;
// Slack-style headers: `head` is true for the first entry and whenever the sender changes or the gap to the entry before is over `gap`.
const groupTimeline = (entries, gap = TL_GAP_MS) => (entries ?? []).map((e, i, a) => ({ ...e, head: i === 0 || a[i - 1].who !== e.who || e.ms - a[i - 1].ms > gap }));
// Messages of a room that came after the person last opened it (`seen`, ms; 0/missing = never opened). The person's own lines and
// the made-up "waiting" entry do not count (a waiting leader has its own count).
const unreadCount = (entries, seen) => (entries ?? []).filter((e) => e.who !== "me" && !e.wait && !e.hc && !e.sub && e.it?.kind !== "auto" && e.ms > (Number(seen) || 0)).length; // #226: a leader's <hc> copy (e.hc) is a hub "me" line: roomUnread never counts it either
// #195: unreadCount(timeline(room, leaders, says, mine, waits, now), seen) without building the entries (the tabs of the other rooms are drawn on every
// view()). Only the room's leader reports and the PO's own lines (not the person's: `me`) can be unread: the person's lines, the made-up "waiting" entry and
// the session divider never count, so `mine`, `waits` and `now` do not matter. Same owner match, same de-duplication key as timeline().
function roomUnread(room, leaders, says, seen) {
  const since = Number(seen) || 0;
  const keys = new Set();
  let n = 0;
  for (const { s, owner } of leaders ?? []) {
    if (owner !== room) continue;
    for (const it of s?.items ?? []) {
      const key = `l|${s.leader}|${it.ts}|${it.kind}`;
      if (!tlShown(it) || keys.has(key)) continue;
      keys.add(key);
      if ((Number(it.ms) || 0) > since && it.kind !== "auto") n++; // #226 (F): an auto-forward is never unread
    }
  }
  if (room && room !== PO_OTHER) {
    const reps = [];
    for (const { s, owner } of leaders ?? []) if (owner === room) for (const it of s?.items ?? []) if (tlShown(it)) reps.push({ leader: s.leader, ms: Number(it.ms) || 0, it });
    const drop = restatedSays(reps, says, hcCopyOf(reps, says)); // #226 (F): a restated report counts once (as the report)
    for (const [i, x] of (says ?? []).entries()) if (!x.me && !drop.has(i) && (Number(x.ms) || 0) > since) n++;
  }
  return n;
}
// #195: what the picked room's timeline() result depends on, as one string (the caller adds `gen`: the data generation, and `extra`: the owners
// part it knows). The room's own desk records enter whole; for those still "sending"/"opening" the string also says whether liveStatus() has
// already turned them stale. Equal strings = timeline() would return the same entries (except the made-up waiting ones: see tlRetime).
function tlMemoKey(gen, room, extra, mine, waits, now) {
  const own = (mine ?? []).filter((m) => m.po === room);
  const stale = own.map((m) => ((m.status === "sending" || m.status === "opening") && now - (Number(m.at ?? m.ms) || 0) > SENDING_STALE_MS ? 1 : 0)).join("");
  return `${gen}|${room}|${extra}|${stale}|${JSON.stringify(own)}|${JSON.stringify(waits ?? [])}`;
}
// #195: a memoized timeline() result drawn at another `now`: the made-up waiting entries (key "w|...") carry `now` as their time, so they move to the
// new one and take their place again (after the leader reports of the same ms, before the other entries of it, as timeline() sorts them).
function tlRetime(out, now) {
  const t = Number(now) || 0;
  const made = (e) => e.wait && String(e.key).startsWith("w|");
  if (!out.some((e) => made(e) && e.ms !== t)) return out;
  const rest = out.filter((e) => !made(e));
  const at = rest.findIndex((e) => e.ms > t || (e.ms === t && !e.it));
  const moved = out.filter(made).map((e) => ({ ...e, ms: t }));
  return at < 0 ? rest.concat(moved) : rest.slice(0, at).concat(moved, rest.slice(at));
}
// #420 모두 읽음: every room's marker (SEEN_KEY) and every thread marker (THREAD_SEEN_KEY, the ones kept and `threads` = "<room>|<leader>" of the listed rows) at `now`.
// A marker already past `now` stays. -> {seen, tseen}
function allReadMarks(seen, tseen, rooms, threads, now) {
  const up = (o, keys) => { const out = { ...(o ?? {}) }; for (const k of keys) if (k && !((Number(out[k]) || 0) >= now)) out[k] = now; return out; };
  return { seen: up(seen, rooms ?? []), tseen: up(tseen, [...Object.keys(tseen ?? {}), ...(threads ?? [])]) };
}
// The new {room: last opened ms} after opening `room` with these entries; null when nothing changes.
function seenNext(seenMap, room, entries) {
  const latest = Math.max(0, ...(entries ?? []).filter((e) => !e.wait).map((e) => e.ms));
  if (!room || !(latest > 0) || (Number(seenMap?.[room]) || 0) >= latest) return null;
  return { ...(seenMap ?? {}), [room]: latest };
}
// The chat filter chips, in order: [key, label]. 전체 = everything; 안 읽은 것 = messages newer than the room's seen marker as it was when the
// room was opened (`seen`, a snapshot: opening a room moves the live marker to now, which would empty this filter at once); the rest are the
// leader reports of one kind (결정 필요 = decision, 최종 확인 요청 = verify, 결과 = done, 멈춤 = stop). resume/start/other show only under
// 전체. The person's own lines are only under 전체; the made-up "waiting" entry (no report) counts by the kind the leader waits on.
const CHAT_FILTERS = [["all", "전체"], ["unread", "안 읽은 것"], ["decision", "결정 필요"], ["verify", "최종 확인 요청"], ["done", "결과"], ["stop", "멈춤"]];
const entryKind = (e) => (e?.who === "po" || e?.who === "me" ? "" : e?.waiting || e?.it?.kind || "");
// #140: a decision report is closed (so it leaves the 결정 필요 chip and its count; it stays under 전체) when (1) its own `it.answered` is set (a later
// "answered" line of that leader, markAnswered), or (2) a LATER line of the person is addressed to that leader: a chat line (`to` / `tos`) or one the PO
// forwarded (`fwd`, #82), judged from `entries` (the same set the chips are made from). A later report (done/resume/stop) or a PO line without `fwd`
// does not close it, and neither does a line to another leader. The made-up "waiting" entry is never closed. Any later line to that leader closes it,
// even one that is not an answer: a stale count is better than a hidden question only when it is rare, so this stays this narrow.
function decisionClosed(e, entries) {
  if (e?.waiting || e?.wait || entryKind(e) !== "decision") return false;
  if (e.it?.answered) return true;
  const leader = entryLeader(e);
  const ms = Number(e.ms) || 0;
  return Boolean(leader) && (entries ?? []).some((x) => x?.who === "me" && (Number(x.ms) || 0) > ms && buttonAnswer(x) && toLeader(x, leader));
}
// #377: only an answer made with a card's button (kind answer / verify / choice) answers the card; a chat line to the leader does not.
const buttonAnswer = (x) => ["answer", "verify", "choice"].includes(x.kind);
// #422: the coordinator's "N안" card closes only on a later press of its own button; other lines leave it answerable.
const choicePressed = (lines, ms) => (lines ?? []).some((x) => x?.who === "me" && (Number(x.ms) || 0) > (Number(ms) || 0) && (x.kind === "choice" || /^\d+안 선택$/.test(String(x.text ?? "").trim())));
// #260: a line of the person is addressed to `leader` (`to` / `tos`, or forwarded by the PO: `fwd`).
const toLeader = (x, leader) => x.to === leader || (x.tos ?? []).includes(leader) || (x.fwd ?? []).some((f) => f.to === leader);
// #260: the person already answered the wait on a report of `leader` made at `ms`: a LATER button answer of theirs went to that leader (the desk's answer / choice / verify;
// #377: a chat line or a PO-forwarded one is no answer), judged from `lines` (the timeline's "me" entries or the desk's own records). A leader that never ran `answered` keeps its wait label,
// so the label alone must not keep the card open. A line that did not reach the PO (failed / nopane / gone) is no answer. A NEWER report has a newer `ms`, so it waits again.
function waitAnswered(leader, ms, lines) {
  const at = Number(ms) || 0;
  return Boolean(leader) && at > 0 && (lines ?? []).some((x) => x && (!x.who || x.who === "me") && (Number(x.ms) || 0) > at && buttonAnswer(x) && !["failed", "nopane", "gone"].includes(x.status) && toLeader(x, leader));
}
function filterEntries(entries, filter, seen) {
  const list = entries ?? [];
  if (!filter || filter === "all" || !CHAT_FILTERS.some((f) => f[0] === filter)) return list;
  if (filter === "unread") return list.filter((e) => e.who !== "me" && !e.wait && e.ms > (Number(seen) || 0));
  if (filter === "decision") return list.filter((e) => entryKind(e) === "decision" && !decisionClosed(e, list));
  return list.filter((e) => entryKind(e) === filter);
}
// What the timeline draws under a filter: the filtered entries, and always the pending "waiting" ones (a leader still waiting on the person must not
// vanish because a chip hides its kind). `raw` order is kept. The chip counts are not changed by this.
function keepWaiting(raw, shown) {
  const have = new Set(shown ?? []);
  return (raw ?? []).filter((e) => have.has(e) || e.waiting);
}
// #58: "특정 워커만" — the 1:1 view of one leader inside the picked room, on top of the chips (the chip then filters that leader's entries).
// A leader's entries are its reports (who "l:<leader>", also the made-up waiting one) and the person's lines to it (who "me", `to` = the leader).
const entryLeader = (e) => (String(e?.who ?? "").startsWith("l:") ? String(e.who).slice(2) : "");
// The leaders that have an entry in the room, by shown name: [{id, label, waiting}] (waiting = one of its entries waits on the person).
function roomLeaders(entries, label = (id) => id) {
  const out = [];
  const by = new Map(); // id -> its row in `out` (one lookup per entry, not a scan of the rows)
  for (const e of entries ?? []) {
    const id = entryLeader(e);
    if (!id) continue;
    const had = by.get(id);
    if (had) had.waiting = had.waiting || Boolean(e.waiting);
    else { const x = { id, label: String(label(id) ?? id), waiting: Boolean(e.waiting) }; by.set(id, x); out.push(x); }
  }
  return out.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}
// The leader to filter by: `leader` while the room still has it, else "" (= everyone; a leader that left the room goes back to 전체).
const settleLeader = (choices, leader) => (leader && (choices ?? []).length >= 1 && (choices ?? []).some((x) => x.id === leader) ? String(leader) : "");
// Only the leaders whose terminal is open now stay as choices (a closed leader's session is gone: its history stays under "전체"). A leader is live when a
// terminal carries its hc name, or sits at the address its summary recorded. `sums` = [{leader, terminal}].
const aliveLeaders = (choices, terms, sums) => { // #255: sets, not a scan of every terminal and summary per choice (a busy draw ran past the host's limit)
  const names = new Set((terms ?? []).map((t) => t?.name)), addrs = new Set((terms ?? []).map((t) => t?.address).filter(Boolean));
  const atAddr = new Set((sums ?? []).filter((s) => addrs.has(s?.terminal)).map((s) => s.leader));
  return (choices ?? []).filter((c) => names.has(c.id) || atAddr.has(c.id));
};
// Attributed by a field only, never by guessing from the text: the person's line whose `to` / `tos` names the leader (a chat with @lead-x, an
// answer button of its card, or a line the PO forwarded to it: `fwd`, #82), and the PO's line whose `to` names it or whose `about` does (its reply to a prompt the desk sent to that leader).
const leaderEntries = (entries, leader) => (leader ? (entries ?? []).filter((e) => entryLeader(e) === leader
  || (e?.who === "me" && (e.to === leader || (e.tos ?? []).includes(leader) || (e.fwd ?? []).some((x) => x.to === leader))) || (e?.who === "po" && (e.to === leader || e.about === leader))) : entries ?? []);
// The small line over a bubble of the person's words that the PO passed on (#82): "→ x 그대로 전달" (the same words) or "→ x 다듬어 전달" (reworded). In
// one leader's 1:1 view (`leader`) only that leader's mark shows; in 전체 every leader it went to. `label` = the shown name of a leader. [] when none.
const fwdMarks = (e, leader = "", label = (n) => n) => (e?.who === "me" ? (e.fwd ?? []) : []).filter((x) => !leader || x.to === leader).map((x) => `→ ${label(x.to)} ${x.exact ? "그대로" : "다듬어"} 전달`);
// The "안 읽은 것" base, shared by every copy of the mod (Dock, window, pane): {<room>: {seen, ts}}. The first copy to draw a room takes the room's
// last-opened marker before it moves, and the others use that same value for SNAP_TTL_MS after it was last drawn (each draw renews it).
const SNAP_TTL_MS = 30000;
const snapBase = (snaps, room, seen, now, ttl = SNAP_TTL_MS) => {
  const s = snaps?.[room];
  return s && now - (Number(s.ts) || 0) <= ttl ? Number(s.seen) || 0 : Number(seen?.[room]) || 0;
};
// -> {base, next}: `next` = the map to store (expired rooms dropped, this room renewed at most every ttl/3), null when nothing changes.
function snapStep(snaps, room, seen, now, ttl = SNAP_TTL_MS) {
  if (!room) return { base: 0, next: null };
  const cur = snaps && typeof snaps === "object" ? snaps : {};
  const fresh = Object.fromEntries(Object.entries(cur).filter(([, s]) => now - (Number(s?.ts) || 0) <= ttl));
  const had = fresh[room];
  const base = had ? Number(had.seen) || 0 : Number(seen?.[room]) || 0;
  const touch = !had || now - (Number(had.ts) || 0) > ttl / 3;
  if (!touch && Object.keys(fresh).length === Object.keys(cur).length) return { base, next: null };
  return { base, next: { ...fresh, [room]: { seen: base, ts: touch ? now : had.ts } } };
}
// The element id of a timeline row: the entry key, which ends in the "#n" of a duplicate; a long key keeps its start and gets a hash of the whole.
function tlId(key) {
  const k = String(key ?? "");
  if (k.length <= 80) return `tl-${wellFormed(k)}`;
  let h = 5381;
  for (const ch of k) h = (Math.imul(h, 33) ^ ch.codePointAt(0)) >>> 0;
  return `tl-${wellFormed(cutHead(k, 64))}~${h.toString(16).padStart(8, "0")}`;
}
// {all, unread, decision, verify, done, stop}: how many entries each chip shows.
const filterCounts = (entries, seen) => Object.fromEntries(CHAT_FILTERS.map(([k]) => [k, filterEntries(entries, k, seen).length]));
// Follow-the-newest rule: scroll to the bottom when the room changes or the window opens (`seen` is the last key drawn, "" at first),
// and when a new message arrived while the list was at its bottom; never while the person has scrolled up to read.
const tlKey = (room, entries) => { const l = (entries ?? [])[(entries ?? []).length - 1]; return `${room}|${(entries ?? []).length}|${l ? `${l.ms}|${l.key}` : ""}`; };
const tlFollow = (seen, key, atEnd) => key !== (seen ?? "") && (String(seen ?? "").split("|")[0] !== key.split("|")[0] || Boolean(atEnd));
// Whether a scroll area is at its end (ScrollPosition: offset().y + viewport height >= content height - 1).
const atBottom = (y, viewport, content) => (Number(y) || 0) + (Number(viewport) || 0) >= (Number(content) || 0) - 1;
// A message text as HTML for a TextView: escaped, one paragraph per line, http(s) links clickable (trailing punctuation stays outside).
const escHtml = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function chatHtml(text) { return tlMemoGet("h", text, chatHtmlRaw); }
function chatHtmlRaw(text) {
  return unwrapTags(text).replace(/\r\n?/g, "\n").split("\n").map((line) => {
    const marks = [];
    for (const m of line.matchAll(/https?:\/\/[^\s<>"]+/g)) {
      const url = m[0].replace(/[.,!?:;)\]]+$/, "");
      if (url) marks.push({ start: m.index, end: m.index + url.length, html: `<a href="${escHtml(url)}">${escHtml(url)}</a>` });
    }
    for (const sp of pathSpans(line)) {
      const url = pathUrl(sp.path);
      if (url) marks.push({ start: sp.start, end: sp.end, html: `${sp.ticks}<a href="${escHtml(url)}">${escHtml(sp.text)}</a>${sp.ticks}` });
    }
    let out = "", at = 0;
    for (const mk of marks.sort((x, y) => x.start - y.start)) {
      if (mk.start < at) continue;
      out += escHtml(line.slice(at, mk.start)) + mk.html;
      at = mk.end;
    }
    return `<p>${out + escHtml(line.slice(at)) || "&nbsp;"}</p>`;
  }).join("");
}
// Where "옆에 열기" puts the PO desk. `here`: the panes of the tab being shown (panes() filtered by tab), `f`: focused(), `terms`: terminals().
// Beside the focused pane if it is a leader, else the newest leader of the tab (created_ms, else the higher base-36 address), else the
// focused terminal, else any focused pane. A tab that already has an inbox mod pane gets that one focused instead (one per tab).
// Returns {action: "focus", pane} | {action: "split", pane?}. Pure.
function dockTarget(here, f, terms) {
  const list = Array.isArray(here) ? here : [];
  const byAddr = new Map((Array.isArray(terms) ? terms : []).map((t) => [t.address, t]));
  const leaders = list.filter((p) => p.terminal && isAgentTerm(byAddr.get(p.terminal)));
  const age = (p) => { const ms = Number(byAddr.get(p.terminal)?.created_ms); return Number.isFinite(ms) ? ms : parseInt(String(p.terminal).replace(/^t/, ""), 36) || 0; };
  const leader = leaders.find((p) => p.pane === f?.pane) ?? [...leaders].sort((a, b) => age(b) - age(a))[0];
  const beside = leader ?? list.find((p) => p.pane === f?.pane) ?? list.find((p) => p.focused && p.terminal) ?? list.find((p) => p.focused);
  const have = list.find((p) => p.mod === "inbox");
  if (beside && have) return { action: "focus", pane: have.pane };
  return beside ? { action: "split", pane: beside.pane } : { action: "split" };
}
// The options of a decision report, read strictly from its body (the leader report rule: one "N안: ..." line per option, N = 1..3, and
// optionally a "추천: N안" line). At least two distinct numbers, otherwise none (nothing is guessed: "A:", "1)", "①", "1. step" are not options).
// -> { options: [1, 2], recommended: 2 | 0 }
// "추천"/"권장"/"recommend" mark a recommended option, but not when negated: "비추천", "비권장", "추천하지 않", "권장하지 않", "not recommended",
// "don't recommend" (a negated option is one the report says NOT to pick, so it never gets the "(추천)" mark).
const REC_MARK = /추천|권장|recommend/i;
const REC_NEG = /비\s*추천|비\s*권장|(?:추천|권장)\s*(?:하지\s*(?:않|말)|안\s*함|드리지\s*않|할\s*수\s*없)|(?:not|n['’]t|never)\s+(?:be\s+)?recommend|un-?recommend/i;
const OPT_LINE = /^\s*(?:[-*]\s*)?(?:\*\*)?([1-3])안(?:\*\*)?\s*(?:[(（\[［]([^)）\]］\n]{0,24})[)）\]］])?\s*(?:\*\*)?\s*[:：)]\s*(\S.*)$/; // 1 = number, 2 = marker between number and colon, 3 = the option text
const recMarked = (txt) => REC_MARK.test(String(txt ?? "")) && !REC_NEG.test(String(txt ?? ""));
function decisionOptions(body) {
  const nums = new Set();
  let rec = 0;
  for (const line of String(body ?? "").split(/\r?\n/)) {
    // "1안: …", "1안) …", and with a marker between the number and the colon: "1안(추천): …", "1안 (추천): …", "**1안** [권장]: …"
    let m = line.match(OPT_LINE);
    if (m) {
      const n = Number(m[1]);
      nums.add(n);
      // the recommendation marked on the option itself: "1안(추천):" or "… (추천)" / "★" at the end of its line
      if (!rec && (recMarked(m[2]) || recMarked(line.match(/[(（\[［]([^)）\]］\n]{0,24})[)）\]］]\s*$/)?.[1]) || /[★⭐]\s*$/.test(line))) rec = n;
      continue;
    }
    m = line.match(/^\s*(?:[-*]\s*)?추천\s*[:：]\s*([1-3])안/);
    if (m && !rec) rec = Number(m[1]);
  }
  const options = [...nums].sort((x, y) => x - y);
  if (options.length < 2) return { options: [], recommended: 0 };
  return { options, recommended: options.includes(rec) ? rec : 0 };
}
// #157: the option the PO recommends for a decision card, read from the PO's own chat lines (the PO's timeline entries, `who: "po"`) that
// came after the report: only lines meant for this leader (`to` / `about` names it, or neither is set: the room's own talk). Per sentence: it names
// exactly one "N안" (an offered one) and carries a recommendation mark (not negated, same rule as the leader's) -> that option. The newest such
// line wins. 0 when there is none (nothing is guessed). `entries` = timeline entries, `leader` = the report's leader, `ms` = the report's time,
// `options` = the offered numbers, `only` = this is the room's only open decision (a line with no recipient then belongs to it). -> 1..3 | 0
function poRecommend(entries, leader, ms, options, only = false) {
  const offered = new Set(options ?? []);
  const rows = (entries ?? []).filter((e) => e?.who === "po" && Number(e.ms) > Number(ms) && (e.to ? e.to === leader : e.about ? e.about === leader : only));
  for (const e of rows.sort((x, y) => y.ms - x.ms)) {
    const text = String(e.text ?? "");
    if (text.split(/\r?\n/).filter((l) => OPT_LINE.test(l)).length > 1) continue; // the PO passing the leader's options on, not its own pick
    const hits = [];
    let neg = false;
    for (const seg of text.match(/[^\n.。!?！？]+[.。!?！？]*/g) ?? []) {
      const ns = new Set([...seg.matchAll(/([1-3])\s*안/g)].map((m) => Number(m[1])));
      if (ns.size !== 1 || !REC_MARK.test(seg) || /리더|워커|보고/.test(seg) || /[?？]\s*$/.test(seg)) continue;
      if (!recMarked(seg) || /추천\s*(?:이|은|는)?\s*아[니닙]|취소|철회/.test(seg)) neg = true;
      else hits.push([...ns][0]);
    }
    const n = hits.filter((x) => offered.has(x)).pop();
    if (n) return n;
    if (neg) return 0; // the newest word is a retraction: an older recommendation no longer stands
  }
  return 0;
}
// A decision report that asks several questions (#76): a header line starting with a circled digit ("① 병합 시점", "**② 순서**", "- ③ …") opens a
// question, and the "N안:" lines below it (until the next header) are that question's options. Only when at least two questions each have
// at least two options; otherwise [] and the card reads the whole body as one question (decisionOptions). Options above the first header
// belong to no question and make the body ambiguous, so they also give [].
// -> [{ label: "①", options: [1, 2], recommended: 2 | 0 }, ...]
// A redraw reads the same report bodies again and again (every bubble, every send); the result is a pure function of the body, so it is kept
// (bounded; callers only read it).
const DEC_MEMO_MAX = 600;
function decMemo(fn) {
  const m = new Map();
  return (body) => {
    const k = String(body ?? "");
    if (m.has(k)) return m.get(k);
    const r = fn(k);
    if (m.size >= DEC_MEMO_MAX) m.clear();
    m.set(k, r);
    return r;
  };
}
const decisionGroups = decMemo(decisionGroupsRaw), decisionLayout = decMemo(decisionLayoutRaw), decisionView = decMemo(decisionViewRaw), decisionHints = decMemo(decisionHintsRaw);
const GROUP_HEAD = /^\s*(?:[-*#>]+\s*)?(?:\*\*)?([①②③④⑤⑥⑦⑧⑨⑩])/;
function decisionGroupsRaw(body) {
  const segs = [{ label: "", lines: [] }];
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const m = line.match(GROUP_HEAD);
    if (m) segs.push({ label: m[1], lines: [] });
    else segs[segs.length - 1].lines.push(line);
  }
  if (segs.length < 3 || decisionOptions(segs[0].lines.join("\n")).options.length) return [];
  const groups = segs.slice(1).map((s) => ({ label: s.label, ...decisionOptions(s.lines.join("\n")) }));
  return groups.every((g) => g.options.length >= 2) && new Set(groups.map((g) => g.label)).size === groups.length ? groups : [];
}
// The answer for picks {label: N}: "①1안, ②2안" in the questions' order; "" until every question has a pick that is one of its options.
function groupAnswer(groups, picks) {
  const parts = [];
  for (const g of groups ?? []) {
    const n = picks?.[g.label];
    if (!g.options.includes(n)) return "";
    parts.push(`${g.label}${n}안`);
  }
  return parts.join(", ");
}
// #152: a decision report as a view for the bubble: the question on top, one row per option, the recommended one marked, the "추천: N안" line
// folded into the row it names. Read with the same rules as decisionOptions / decisionGroups (nothing is guessed): -> null when the body has no
// options, or when something that is not an option line, a "추천" line or an indented detail sits between the options (then the bubble draws
// the body as before). A line below the last option that is not its detail stays under the options as "rest".
// decisionLayout(body) -> { question, options: [{ n, text, detail, recommended }], rest, recommended, reason } | null   (one question)
// decisionView(body) -> { intro, groups: [{ label, title, question, options, rest, recommended, reason }] } | null   (label "" = a single question)
const REC_LINE = /^\s*(?:[-*]\s*)?추천\s*[:：]\s*([1-3])안(.*)$/;
const optText = (s) => String(s ?? "").replace(/\s*[(（\[［][^)）\]］\n]{0,24}[)）\]］]\s*$/, (x) => (recMarked(x.replace(/^\s*[(（\[［]|[)）\]］]\s*$/g, "")) ? "" : x)).replace(/\s*[★⭐]+\s*$/, "").trim();
const recReason = (s) => {
  const t = String(s ?? "").trim().replace(/^[\s:：,，.。\-–—~]+/, "").trim();
  return /^[(（].*[)）]$/.test(t) ? t.slice(1, -1).trim() : t;
};
// A text without Markdown marks (bold, `code`, [label](url)) for the option rows, which are drawn as plain text so a press on a row never starts a text selection.
const mdPlain = (s) => String(s ?? "").replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1").replace(/(\*\*|__|`)/g, "");
function decisionLayoutRaw(body) {
  const { options, recommended } = decisionOptions(body);
  if (!options.length) return null;
  const lines = String(body ?? "").split(/\r?\n/);
  const found = lines.map((l) => l.match(OPT_LINE));
  const first = found.findIndex(Boolean);
  const last = found.length - 1 - [...found].reverse().findIndex(Boolean);
  const question = [], rest = [], opts = [];
  let cur = null, gap = false, reason = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = found[i];
    if (m) {
      const n = Number(m[1]);
      if (opts.some((o) => o.n === n)) return null; // the same number twice: not clear which is meant
      cur = { n, text: optText(m[3]) || m[3].trim(), detail: [], recommended: n === recommended };
      opts.push(cur);
      gap = false;
      continue;
    }
    if (recommended && i > last && /^\s*#{1,6}\s+(?:\d+[.)]\s*)?추천\s*$/.test(line)) continue; // the "추천" section heading: its one line is drawn as the tag on the option
    const r = line.match(REC_LINE);
    if (r && Number(r[1]) === recommended) { const t = recReason(r[2]); if (t) reason = reason ? reason + " " + t : t; gap = true; continue; }
    if (!line.trim()) { if (i < first) question.push(line); else if (i > last) rest.push(line); gap = true; continue; }
    if (i < first) { question.push(line); continue; }
    if (cur && !gap && /^(?:\t|\s{2,})\S/.test(line)) { cur.detail.push(line.trim()); continue; }
    if (i < last) return null;
    rest.push(line);
    cur = null;
  }
  const join = (a) => a.join("\n").trim();
  return { question: join(question), options: opts.sort((x, y) => x.n - y.n).map((o) => ({ ...o, detail: o.detail.join("\n") })), rest: join(rest), recommended, reason };
}
function decisionViewRaw(body) {
  const groups = decisionGroups(body);
  if (!groups.length) {
    const l = decisionLayout(body);
    return l ? { intro: "", groups: [{ label: "", title: "", ...l }] } : null;
  }
  const segs = [{ label: "", head: "", lines: [] }];
  for (const line of String(body ?? "").split(/\r?\n/)) {
    const m = line.match(GROUP_HEAD);
    if (m) segs.push({ label: m[1], head: line, lines: [] });
    else segs[segs.length - 1].lines.push(line);
  }
  const out = [];
  for (const sg of segs.slice(1)) {
    const l = decisionLayout(sg.lines.join("\n"));
    if (!l) return null;
    const title = sg.head.replace(/^\s*(?:[-*#>]+\s*)?(?:\*\*)?/, "").replace(sg.label, "").replace(/^[\s.:：)]+/, "").replace(/\*\*/g, "").trim();
    out.push({ label: sg.label, title, ...l });
  }
  return { intro: segs[0].lines.join("\n").trim(), groups: out };
}
// #204: a decision card with options folds like the other long reports. `dropHeadLine(q, head)`: the text without its first line when that line only repeats the
// card's heading. decisionFoldPlan(view, head) -> { multi, intro, groups: [{ q, tail, lead, rest }], foldable }: per group the question `q` split into
// its last non-empty line `tail` (the ask right above the options, always drawn) and `lead` (the background before it); `intro` and `rest` come from the view.
// Collapsed, a card draws the tails and the option cards and hides intro, lead and rest; expanded it draws everything. `foldable` = something is hidden then.
const dropHeadLine = (q, head) => { const ls = String(q ?? "").split("\n"); return head && mdPlain(ls[0]).replace(/^[#>\s*-]+/, "").trim() === head ? ls.slice(1).join("\n").trim() : String(q ?? "").trim(); };
function decisionFoldPlan(view, head) {
  const gs = view?.groups ?? [];
  const multi = gs.length > 0 && gs[0].label !== "";
  const intro = dropHeadLine(view?.intro, head);
  const groups = gs.map((g, gi) => {
    const q = gi === 0 && !multi ? dropHeadLine(g.question, head) : String(g.question ?? "").trim();
    const ls = q.split("\n");
    let at = ls.length - 1;
    while (at > 0 && !ls[at].trim()) at--;
    return { q, tail: ls[at].trim(), lead: ls.slice(0, at).join("\n").trim(), rest: String(g.rest ?? "").trim() };
  });
  return { multi, intro, groups, foldable: Boolean(intro) || groups.some((g) => Boolean(g.lead) || Boolean(g.rest)) };
}
// #379: the question line a coordinator choice card draws above its options. A reply card holds the whole text, so the question is not repeated; only when the card is
// folded (more than 4 parts, not open) is its last non-empty line kept, so the buttons never stand alone. Without a card the whole question is drawn.
function poAskLine(question, card, open) {
  const q = String(question ?? "").trim();
  if (!card) return q;
  if (open || (card.parts?.length ?? 0) <= 4) return "";
  return q.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";
}
// What a decision report offers when it has no "N안:" lines (#62): its "추천: ..." and "답: ..." lines, shown on the card without opening it,
// and the quoted answers after "답:" ("둘 다 진행" / "#59만" / "보류", also “…” and 「…」) as answer buttons when there are at least two.
// Read strictly from the body; "답" must start a word (not "정답:" / "답변:"). The "추천" line may carry the "답:" part after it on the same line.
// -> { lines: ["추천: ...", "답: ..."], answers: ["둘 다 진행", ...], recommended: "<the answer the 추천 text names>" | "" }
function decisionHintsRaw(body) {
  const lines = [];
  let answers = [];
  let rec = "";
  const cut = (s) => (s.length > 160 ? `${cutHead(s, 159)}…` : s);
  for (const raw of String(body ?? "").split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[-*]\s*)?/, "").trim();
    const r = line.match(/^추천\s*[:：]\s*(.*?)(?:\s*[.。]?\s+답\s*[:：].*)?$/);
    if (r && r[1] && !rec) { rec = r[1].trim(); lines.push(cut(`추천: ${rec}`)); }
    const a = line.match(/(?:^|[\s.。,)])답\s*[:：]\s*(\S.*)$/);
    if (a && !answers.length && !lines.some((x) => x.startsWith("답:"))) {
      const got = [];
      for (const m of a[1].matchAll(/"([^"\n]{1,40})"|“([^”\n]{1,40})”|「([^」\n]{1,40})」/g)) {
        const w = (m[1] ?? m[2] ?? m[3]).trim();
        if (w && !got.includes(w)) got.push(w);
      }
      answers = got.length >= 2 && got.length <= 6 ? got : [];
      lines.push(cut(`답: ${a[1].trim()}`));
    }
  }
  return { lines, answers, recommended: rec ? (answers.find((w) => rec.includes(w)) ?? "") : "" };
}
// Who is writing right now: the room's PO (its own terminal is working) and its leaders that have work going on -> [{who, name}] (PO first,
// then the leaders by shown name). `who` is the timeline owner key ("po" or "l:<hc name>"), the same the entries use. Pure; the dots
// bubbles read this, never the unread counts. For the "코디네이터 모름" room only leaders count (there is no PO terminal to watch).
// A leader's own hc status is "working" only during its own turns: while it waits for a team member it reads "done" or idle. So a leader has
// work going on when its terminal OR any terminal below it (the `parent` chain) is working or blocked (waiting for a permission), and for
// TYPING_GRACE_MS after the last such moment (`track`, kept by typingSync) so a short gap does not make the dots flicker. The grace ends
// earlier when the leader posts a report (the report bubble replaces the dots) or its terminal is gone. Status only, never screen text.
const isWorking = (t) => String(t?.status ?? "").trim().toLowerCase() === "working";
// #478: a terminal whose agent still runs (hc ls drops a closed one and gives a shell whose agent exited no status), so its worker can take more work.
const termAlive = (t) => Boolean(String(t?.status ?? "").trim()) && (t?.state === undefined || t.state === "live");
const isBusy = (t) => { const s = String(t?.status ?? "").trim().toLowerCase(); return s === "working" || s === "blocked"; };
const TYPING_GRACE_MS = 30000;
const TYPING_HOPS = 8; // how far up the parent chain a busy terminal marks its owners (and a loop guard)
// The addresses with work at or below them: every busy terminal and each terminal on its parent chain.
function busyAddrs(terms) {
  const list = terms ?? [];
  const byAddr = new Map();
  for (const t of list) if (t?.address) byAddr.set(t.address, t);
  const hot = new Set();
  for (const t of list) {
    if (!isBusy(t) || !t.address) continue;
    let cur = t;
    for (let i = 0; cur && i <= TYPING_HOPS; i++) {
      if (hot.has(cur.address)) break; // its owners are marked already (also ends a loop)
      hot.add(cur.address);
      cur = cur.parent ? byAddr.get(cur.parent) : null;
    }
  }
  return hot;
}
// What each address has at or below it, from the hc status of the terminals only: Map<address, {self, work, block}> where self is its own
// "working"/"blocked" (or null), work/block say that it or any terminal below it (the `parent` chain) is working / blocked.
function workStates(terms) {
  const list = terms ?? [];
  const byAddr = new Map();
  for (const t of list) if (t?.address) byAddr.set(t.address, t);
  const st = new Map();
  const get = (a) => { let e = st.get(a); if (!e) { e = { self: null, work: false, block: false }; st.set(a, e); } return e; };
  for (const t of list) {
    if (!isBusy(t) || !t.address) continue;
    const s = String(t.status).trim().toLowerCase();
    get(t.address).self = s;
    let cur = t;
    for (let i = 0; cur && i <= TYPING_HOPS; i++) {
      const e = get(cur.address);
      if (s === "blocked") e.block = true; else e.work = true;
      cur = cur.parent ? byAddr.get(cur.parent) : null;
    }
  }
  return st;
}
// The short label (5 chars at most) beside the dots, from real status only; "" when nothing is worth saying. Priority: waiting for an
// approval (itself or a member) > its own work > a team member's work > only the grace of the last work left (nobody works now).
const LABEL_BLOCKED = "승인 대기", LABEL_WORKING = "작업중", LABEL_TEAM = "팀원 작업", LABEL_GRACE = "잠시 대기";
function typingLabel(states, address) {
  const e = states?.get(address);
  if (e?.block) return LABEL_BLOCKED;
  if (e?.self === "working") return LABEL_WORKING;
  if (e?.work) return LABEL_TEAM;
  return LABEL_GRACE;
}
// The newest shown report of every leader as ms: Map<hc name, ms> from the loaded summaries [{leader, items}].
function leaderSaid(leaders) {
  const m = new Map();
  for (const s of leaders ?? []) {
    let x = 0;
    for (const it of s?.items ?? []) if (tlShown(it) && it.kind !== "start") x = Math.max(x, Number(it.ms) || 0); // #226: a 시작 report opens the work, so the dots go on
    if (x && s?.leader) m.set(s.leader, x);
  }
  return m;
}
// Keeps `track` (Map<hc name, {at, rep, stop, on}>) up to date: at = when work was last seen, on = it was seen at the last sync, rep = the newest
// report seen, stop = a report came after the work began (no grace). Call it with the same terminals and `said` (leaderSaid) the dots are drawn from.
function typingSync(track, terms, said, now) {
  const list = terms ?? [];
  const hot = busyAddrs(list);
  const busy = new Set(), live = new Set();
  for (const t of list) {
    const n = String(t?.name ?? "");
    if (!isAgentName(n)) continue;
    live.add(n);
    if (hot.has(t.address)) busy.add(n);
  }
  for (const n of live) {
    const r = Number(said?.get(n)) || 0;
    let e = track.get(n);
    if (!e) {
      if (!busy.has(n)) continue;
      e = { at: 0, rep: r, stop: false, on: false };
      track.set(n, e);
    }
    if (busy.has(n) && !e.on) e.stop = false; // new work after a quiet moment starts a fresh grace
    if (r > e.rep) { e.rep = r; e.stop = true; }
    if (busy.has(n)) { e.on = true; e.at = now; }
    else { e.on = false; if (e.stop || now - e.at > TYPING_GRACE_MS) track.delete(n); }
  }
  for (const n of [...track.keys()]) if (!live.has(n)) track.delete(n); // the terminal is gone
}
const typingGrace = (e, now) => Boolean(e) && !e.on && !e.stop && e.at > 0 && now - e.at <= TYPING_GRACE_MS;
// The leaders that are only in their grace now, as one text: the poll adds it to statusSig so the dots go away at the end of the grace.
function graceKey(track, now) {
  const out = [];
  for (const [n, e] of track ?? []) if (typingGrace(e, now)) out.push(n);
  return out.sort().join(",");
}
function typingNow(terms, room, memo, track = null, now = 0, subs = null) {
  const list = terms ?? [];
  const out = [];
  if (!room) return out;
  if (room !== PO_OTHER) {
    const po = poList(list).find((p) => p.id === room);
    const term = po ? list.find((t) => t.address === po.address) : null;
    if (term && isWorking(term)) out.push({ who: "po", name: po.label, label: LABEL_WORKING, ...(subs ? { addr: term.address } : {}) });
  }
  if (soloMode(list)) { // #90: the room is one plain Claude terminal: a single "working" line while it works, and nothing about leaders
    const row = soloRooms(list, { [room]: [""] })[0];
    const term = row ? list.find((t) => t.address === row.address) : null;
    return term && isWorking(term) ? [{ who: "po", solo: true, name: row.label, label: LABEL_WORKING }] : [];
  }
  const hot = busyAddrs(list), states = workStates(list);
  const seen = new Set();
  const leaders = [];
  for (const t of list) {
    const n = String(t?.name ?? "");
    if (!isAgentName(n) || seen.has(n) || leaderOwner(list, n, t.address) !== room) continue;
    if (!hot.has(t.address) && !typingGrace(track?.get(n), now)) continue;
    seen.add(n);
    leaders.push({ who: `l:${n}`, name: leaderName(n, t, memo), label: typingLabel(states, t.address), ...(subs ? { addr: t.address } : {}) });
  }
  leaders.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return [...out, ...leaders, ...(subs ? crewRows(list, room, subs, now) : [])]; // #171: team members and subagents under the room's leaders
}
// #171-begin group-chat look: role avatars, the current-step line, the 완료 card and the fold line (pure; copied verbatim into inbox/main.js, a test keeps both the same)
// The role of a team member by its hc name: dev-* / worker-* -> 개발자, review-* -> 검토자, anything else under a leader -> 팀원. `glyph` is the letter in its avatar.
const ROLES = { dev: { label: "개발자", glyph: "개" }, review: { label: "검토자", glyph: "검" }, member: { label: "팀원", glyph: "팀" }, sub: { label: "서브에이전트", glyph: "서" } };
function roleOf(name) {
  const n = String(name ?? "").trim().toLowerCase();
  const key = /^(dev|worker|impl)(-|$)/.test(n) ? "dev" : /^review(er)?(-|$)/.test(n) ? "review" : "member";
  return { key, ...ROLES[key] };
}
// The leader terminal above `t` (its `parent` chain, at most TYPING_HOPS up) or null.
function leaderAbove(list, t) {
  const byAddr = new Map();
  for (const x of list ?? []) if (x?.address) byAddr.set(x.address, x);
  let cur = t?.parent ? byAddr.get(t.parent) : null;
  for (let i = 0; cur && i < TYPING_HOPS; i++) {
    if (isAgentName(cur.name)) return cur;
    cur = cur.parent ? byAddr.get(cur.parent) : null;
  }
  return null;
}
// One line of a hc status message for the grey step line: control characters out, spaces squeezed, at most `max` characters ("…" when cut); "" when there is none.
const STEP_MAX = 100;
function stepLine(msg, max = STEP_MAX) {
  const s = String(typeof msg === "string" ? msg : "").replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2060-\u2069\uFEFF]/g, " ").replace(/\s+/g, " ").trim();
  const a = Array.from(s);
  return a.length > max ? `${a.slice(0, max - 1).join("").trimEnd()}…` : s;
}
// The step line from `hc get <t> --json` ({code, stdout}): its status.msg while the terminal is working / blocked, else "" (nothing is read from the screen).
function stepFromGet(r) {
  if (!r || Number(r.code) !== 0) return "";
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return ""; }
  const st = j?.status;
  const s = String(st?.state ?? "").trim().toLowerCase();
  return st && typeof st === "object" && (s === "working" || s === "blocked") ? stepLine(st.msg) : "";
}
// The addresses whose `hc get` status.msg is worth reading: busy terminals that are a hub, a leader or a team member under a leader (at most `cap`).
function stepTargets(terms, cap = 8) {
  const list = terms ?? [];
  const out = [];
  for (const t of list) {
    if (out.length >= cap) break;
    if (!t?.address || !isBusy(t)) continue;
    if (isAgentName(t.name) || isHubTerm(t) || leaderAbove(list, t)) out.push(t.address);
  }
  return out;
}
// #181: what a running subagent does, for its bubble and for the leader's grey line. `task` is the stored description (else the type) up to 80 characters,
// `name` is the same text cut at 40 (the leader line names its subagents with it); the title above a subagent's own bubble is the fixed role label instead.
const SUB_TASK_MAX = 80;
const SUB_NAMES = 2; // the leader line names at most this many running subagents, the rest are "외 N개"
// "45초째" / "1분 20초째" / "2시간 5분째" (nothing for an unknown or future start).
function elapsedText(ms) {
  const s = Math.floor(ms / 1000);
  if (!Number.isFinite(s) || s < 0) return "";
  if (s < 60) return `${s}초째`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}분 ${s % 60}초째` : `${m}분째`;
  return m % 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분째` : `${Math.floor(m / 60)}시간째`;
}
// The bubble text of a subagent row ({task, started}): {head, time}. `head` is always the task text (up to 80 characters) when there is one, else the generic
// "서브에이전트 작업 중 ··" (neither description nor type); `time` is the running time ("" when the start is unknown).
function subBubble(x, now = 0) {
  const task = String(x?.task ?? "");
  const started = Number(x?.started) || 0;
  return { head: task || "서브에이전트 작업 중 ··", time: started > 0 ? elapsedText(now - started) : "" };
}
// The leader's grey line about its running subagents (the `subRunning` list, newest first): "서브 3개: 가 · 나 외 1개"; "" when none runs.
function subSummary(run) {
  const list = Array.isArray(run) ? run : [];
  if (!list.length) return "";
  const names = list.slice(0, SUB_NAMES).map((r) => r.name);
  const rest = list.length - names.length;
  return `서브 ${list.length}개: ${names.join(" · ")}${rest > 0 ? ` 외 ${rest}개` : ""}`;
}
// Running subagents of one terminal address from `inbox.cjs subagents` ({address: [{id, type, desc, state, started}]}): newest first, stale ones (an hour) dropped.
const SUB_RUN_TTL = 60 * 60000, SUB_ROWS = 6;
function subRunning(map, addr, now = 0) {
  const raw = map && typeof map === "object" && Object.prototype.hasOwnProperty.call(map, addr) && Array.isArray(map[addr]) ? map[addr] : [];
  return raw.filter((r) => r && typeof r.id === "string" && r.id && r.state !== "done" && !(now - (Number(r.started) || 0) > SUB_RUN_TTL))
    .sort((a, b) => (Number(b.started) || 0) - (Number(a.started) || 0) || (a.id < b.id ? -1 : 1))
    .map((r) => ({ id: r.id, name: stepLine(r.desc, 40) || stepLine(r.type, 40) || ROLES.sub.label, task: stepLine(r.desc, SUB_TASK_MAX) || stepLine(r.type, SUB_TASK_MAX), started: Number(r.started) || 0 }));
}
// #251: the step text next to a message's "⚙️ 작업 중" chip: the first line of a status message, at most `max` characters ("…" when cut), and only when it has
// Korean in it (the person reads short Korean; a raw English terminal line is not shown inline); "" otherwise.
const WORK_STEP_MAX = 40;
function workStep(msg, max = WORK_STEP_MAX) {
  const s = stepLine(String(typeof msg === "string" ? msg : "").split("\n")[0], max);
  return /[가-힣]/.test(s) ? s : "";
}
// The "working" rows of the team members and subagents of a room's leaders (the leaders' own rows come from typingNow): [{who: "m:<address>" | "s:<address>#<id>",
// name, role, glyph, addr, label}]. A member counts while it is busy itself; a subagent while it runs (the hook records it per owning terminal).
function crewRows(terms, room, subs, now = 0) {
  const list = terms ?? [];
  const out = [];
  if (!room) return out;
  const mine = (t) => { const l = leaderAbove(list, t); return l && leaderOwner(list, l.name, l.address) === room ? l : null; };
  const owned = [];
  for (const t of list) {
    if (!t?.address) continue;
    if (isAgentName(t.name) ? leaderOwner(list, t.name, t.address) === room : !isHubTerm(t) && mine(t)) owned.push(t);
  }
  for (const t of owned.filter((x) => !isAgentName(x.name) && isBusy(x))) {
    const r = roleOf(t.name);
    out.push({ who: `m:${t.address}`, name: r.label, role: r.key, glyph: r.glyph, addr: t.address, label: String(t.status).trim().toLowerCase() === "blocked" ? LABEL_BLOCKED : LABEL_WORKING });
  }
  // #190: running subagents get no rows of their own; the leader's own bubble carries them (subSummary, see typingRow)
  return out;
}
// The short task id of a 완료 card: the report's PR / issue number (#171) when its link has one, else the leader's hc name without the agent prefix.
function taskId(e) {
  const m = /#\d+$/.exec(String(e?.it?.linkRef ?? ""));
  return m ? m[0] : String(e?.leader ?? "").replace(/^[a-z]+-(?=.)/, "");
}
const isDoneCard = (e) => isNotice(e) && e.it.kind === "done";
// #226 (F): in a thread, a report that needs no answer and is no 완료 card (시작, 멈춤, 재개, Opus 필요, other notes) is the leader's plain reply.
const isReply = (e) => String(e?.who ?? "").startsWith("l:") && Boolean(e.it) && !e.waiting && !e.wait && (!e.hc || hcReport(e)) && ["start", "stop", "resume", "other"].includes(e.it.kind);
// The one-line result of a 완료 card (the notice text without the leader's name and the kind word).
const doneResult = (it) => noticeText("", "완료", it).replace(/^완료(?: · )?/, "");
// Folds old announcements: a run of 2+ neighbouring notice rows (any leaders) (resume / stop notices and finished 완료 cards) becomes one
// {who: "fold", key, n (완료 cards), m (other notices), hidden: [entries]}. Never folded: a leader's newest row of any kind, its newest 완료 card, a waiting row,
// anything that is not a notice, and a row `keep(e)` asks to keep (an opened card). `open(key)` says that a fold is expanded: its rows follow the fold line.
function foldRuns(entries, open = () => false, keep = () => false) {
  const list = entries ?? [];
  const newest = new Map(), newestDone = new Map();
  list.forEach((e, i) => {
    if (!e?.leader || !String(e.who ?? "").startsWith("l:")) return;
    newest.set(e.leader, i);
    if (isDoneCard(e)) newestDone.set(e.leader, i);
  });
  const foldable = (e, i) => isNotice(e) && newest.get(e.leader) !== i && newestDone.get(e.leader) !== i && !keep(e);
  const out = [];
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j < list.length && foldable(list[j], j)) j++;
    if (j - i >= 2) {
      const hidden = list.slice(i, j);
      const n = hidden.filter(isDoneCard).length;
      const key = `fold|${hidden[0].leader}|${hidden[0].key}`;
      const isOpen = Boolean(open(key));
      out.push({ key, who: "fold", ms: hidden[0].ms, leader: hidden[0].leader, n, m: hidden.length - n, open: isOpen, count: hidden.length });
      if (isOpen) out.push(...hidden);
      i = j;
    } else { out.push(list[i]); i += 1; }
  }
  return out;
}
const foldLabel = (n, m) => [n > 0 ? `작업 ${n}개` : "", m > 0 ? `중간 메시지 ${m}개` : ""].filter(Boolean).join(" · ");
// #219: the opened 완료 report without its first line when that line is the card's own result (the 핵심 line, with or without "핵심:", markers and
// ** ignored, case ignored): the card already shows it. Any other report is left as it is; a part that is left empty goes.
const doneKey = (s) => noticePlain(s).replace(/^핵심\s*[:：]\s*/, "").replace(/\s+/g, " ").trim().toLowerCase();
function doneParts(parts, result) {
  const list = parts ?? [], p = list[0], want = doneKey(result);
  if (!want || p?.t !== "prose" || typeof p.md !== "string") return list;
  const lines = p.md.split("\n");
  if (doneKey(lines[0]) !== want) return list;
  const md = lines.slice(1).join("\n");
  const h = String(p.html ?? "");
  const html = h.startsWith("<ul>") ? h.replace(/^<ul><li>[\s\S]*?<\/li>/, "<ul>").replace(/^<ul><\/ul>/, "") : h.replace(/^<p>[\s\S]*?<\/p>/, "");
  return md.trim() ? [{ ...p, html, md }, ...list.slice(1)] : list.slice(1);
}
// #171-end
// #69: the rooms with work going on, as a Set of room ids (a PO's id, or PO_OTHER): a room is working when its PO, a leader of it, or a team
// member below them is "working" right now. Status only (the terminals the poll already reads), no grace: it goes out as soon as all stop.
// Waiting for an approval ("blocked") is not working: the room's red count / "질문" chip says that.
function roomWorking(terms) {
  const list = terms ?? [];
  const out = new Set();
  const states = workStates(list);
  for (const p of poList(list)) if (states.get(p.address)?.work) out.add(p.id);
  for (const t of list) {
    if (!isAgentName(t?.name) || !states.get(t.address)?.work) continue;
    if (leaderOwner(list, t.name, t.address) === PO_OTHER) { out.add(PO_OTHER); break; }
  }
  return out;
}
// #119: the rooms whose PO has remote on, as a Set of room ids, from the desk's remote states (room -> {phase}). Only "on" / "already" count: sending, failed and
// unknown (and a room with no state yet) are off, so the mark never claims more than the last screen check or restore saw.
function remoteRooms(rc) {
  const out = new Set();
  for (const [room, r] of rc ?? []) if (r && (r.phase === "on" || r.phase === "already")) out.add(room);
  return out;
}
// A short text that changes exactly when something the desk shows from the terminals changes: the status, the wait label and the shown
// name of every PO and leader, and whether a leader has work below it (a team member working). The 1.5 s poll redraws a copy only when this
// differs from the last one (no redraw on a quiet second).
function statusSig(terms, remote) {
  const rows = [];
  const hot = busyAddrs(terms), states = workStates(terms);
  for (const t of terms ?? []) {
    const lead = isAgentName(t?.name);
    if (!lead && !poId(t)) continue;
    rows.push(`${t.address}|${String(t.status ?? "")}|${lead ? leaderWait(t) : ""}|${lead ? liveName(t) : ""}|${lead && hot.has(t.address) ? 1 : 0}|${lead && hot.has(t.address) ? typingLabel(states, t.address) : ""}`);
  }
  const w = [...roomWorking(terms)].sort().join(",");
  const r = [...(remote ?? [])].sort().join(","); // #119: a room's remote mark comes and goes with the desk's own state, not with a terminal
  return rows.sort().join("\n") + (w ? `\n#w:${w}` : "") + (r ? `\n#r:${r}` : ""); // #69: a working terminal that is no PO/leader (a member right under a PO) still moves a room dot
}
// ---- images (pasted, picked or dropped in the box; or pasted in the PO terminal and read back by the hook)
// A picture lives in <app root>/data/inbox/img/ (0600, written by this helper); a line of the desk's message names it as "[image: <path> — ...]"
// so the PO (Claude) can open it with Read, and the bubble shows the picture (`image()` takes the path relative to the app root, imgRel).
// Only a path inside that folder is ever drawn.
const IMG_EXT = /\.(png|jpe?g|gif|webp)$/i;
const MAX_IMGS = 4;
const imgLine = (p) => `[image: ${p} — open it with the Read tool]`;
const IMG_LINE = /^\[image: (.+?)(?: — [^\]]*)?\]$/;
const slashed = (x) => String(x ?? "").replace(/\\/g, "/");
const IMG_SUB = "data/inbox/img/";
function imgOk(root, p) {
  const d = slashed(root).replace(/\/+$/, "");
  const s = slashed(p);
  if (!d || !s || s.includes("..") || /[\u0000-\u001F]/.test(s)) return false;
  const pre = `${d}/${IMG_SUB}`;
  return s.startsWith(pre) && IMG_EXT.test(s) && s.length > pre.length && !s.slice(pre.length).includes("/");
}
// The path `image()` loads: relative to the app root ("data/inbox/img/<file>"), or "" when the picture may not be drawn.
function imgRel(root, p) { return imgOk(root, p) ? IMG_SUB + slashed(p).slice(slashed(root).replace(/\/+$/, "").length + 1 + IMG_SUB.length) : ""; }
// ---- other files (#179: pasted, picked or dropped in the box). A file is copied to <app root>/data/inbox/file/<8 hex>-<name> by the helper; a line of the
// message names it as "[file: <path> — ...]" so the PO (Claude) opens it with Read, and the bubble shows a chip with its name. Only a path in that folder
// counts as a file line (any other "[file: ...]" stays plain text).
const MAX_FILES = 4;
const fileLine = (p) => `[file: ${p} — open it with the Read tool]`;
const FILE_LINE = /^\[file: (.+?)(?: — [^\]]*)?\]$/;
const FILE_SUB = "data/inbox/file/";
const FILE_TAIL = /^[0-9a-f]{8}-[^/]+$/;
const noCtl = (s) => !!s && !s.includes("..") && !/[\u0000-\u001F]/.test(s);
function fileOk(root, p) {
  const d = slashed(root).replace(/\/+$/, "");
  const s = slashed(p);
  if (!d || !noCtl(s)) return false;
  const pre = `${d}/${FILE_SUB}`;
  return s.startsWith(pre) && FILE_TAIL.test(s.slice(pre.length));
}
// Without the app root (a hook line, a record): the path must still end in "/data/inbox/file/<8 hex>-<name>".
function fileShaped(p) {
  const s = slashed(p);
  const i = s.lastIndexOf(`/${FILE_SUB}`);
  return noCtl(s) && i >= 0 && FILE_TAIL.test(s.slice(i + 1 + FILE_SUB.length));
}
// The name a file is shown by: the saved name without its "<8 hex>-" prefix.
const fileName = (p) => slashed(p).split("/").pop().replace(/^[0-9a-f]{8}-/, "");
// A message text -> {text without its "[file: ...]" lines, files: the paths those lines named}. `root` (the app root) makes the check exact.
function splitFiles(text, root) {
  const s = String(text ?? "");
  if (!s.includes("[file: ")) return { text: s, files: [] };
  const files = [];
  const keep = [];
  for (const ln of s.split("\n")) {
    const m = FILE_LINE.exec(ln.trim());
    if (m && files.length < MAX_FILES && (root ? fileOk(root, m[1]) : fileShaped(m[1]))) files.push(m[1]); else keep.push(ln);
  }
  return { text: keep.join("\n").trim(), files };
}
// The attachments waiting in a box ([{path, file?: true}], pictures and files mixed) -> what goes out: the pictures and files (each capped) and the lines naming them.
function attachParts(list) {
  const a = Array.isArray(list) ? list : [];
  const imgs = a.filter((x) => x && !x.file).slice(0, MAX_IMGS);
  const files = a.filter((x) => x && x.file).slice(0, MAX_FILES);
  return { imgs, files, lines: [...imgs.map((x) => imgLine(x.path)), ...files.map((x) => fileLine(x.path))] };
}
// What a file chip shows: its size ("812 B", "34 KB", "1.5 MB") and an extension badge ("PDF"; "FILE" when the name has none).
const sizeText = (n) => { const b = Number(n) || 0; return b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`; };
const fileExt = (name) => { const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(name ?? "")); return m ? m[1].toUpperCase() : "FILE"; };
// Wrapper tags that are not part of a message: <hc from="..."> ... </hc> (a message another terminal sent to this one) and
// <pasted_content id="..."> ... </pasted_content id="..."> (what the terminal puts around a paste), also with the backslash forms
// (<\pasted_content ...>, <\/pasted_content ...>). Only a tag that opens a line, or a closing tag that ends one, is removed: a text that
// merely mentions a tag in the middle of a sentence keeps it. Pure. WRAP_CLOSE starts with (?<![ \t]) so a long run of blanks is tried from its
// first blank only (without it every blank starts a new attempt that runs to the end: quadratic).
const WRAP_OPEN = /^[ \t]*<[\\/]{0,2}(?:hc|pasted_content)\b[^<>\n]*>[ \t]*/gim;
const WRAP_CLOSE = /(?<![ \t])[ \t]*<\\?\/(?:hc|pasted_content)\b[^<>\n]*>[ \t]*$/gim;
function unwrapTags(text) {
  const t = String(text ?? "");
  if (!t.includes("<")) return t;
  return tlMemoGet("u", t, (s) => s.replace(/\r\n?/g, "\n").replace(WRAP_OPEN, "").replace(WRAP_CLOSE, "").replace(/\n{3,}/g, "\n\n").trim());
}
// A long message drawn in a bubble (#47): at most LONG_LINES lines and LONG_CHARS characters until the person presses "더 보기", so one huge
// paste (a whole log) cannot make every redraw lay out thousands of lines. -> {text, cut: true when something was left out, more: chars left out}.
// The 복사 chip still copies the whole text. Pure.
const LONG_LINES = 14, LONG_CHARS = 1500;
function clipLong(text) {
  const s = String(text ?? "");
  let end = Math.min(s.length, LONG_CHARS), n = 0, i = -1;
  while ((i = s.indexOf("\n", i + 1)) !== -1 && i < end) if (++n >= LONG_LINES) { end = i; break; }
  end = cutPoint(s, end);
  if (end >= s.length) return { text: s, cut: false, more: 0 };
  return { text: s.slice(0, end).trimEnd(), cut: true, more: s.length - end };
}
const moreLabel = (more) => `더 보기 · ${String(Math.max(0, Number(more) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}자 더`;
// A list item line of a Markdown source: "-", "*" or "+", or "1." / "1)", then a blank and some text.
const MD_ITEM = /^\s*(?:[-*+]|(\d{1,9})[.)])\s+\S/;
// A first line like "[lead-po-inbox] 최종 확인 요청": a [tag], a blank, a short title.
const MD_HEAD = /^\s*\[(?![ xX✓✔]?\])[^\]\n]{1,60}\][ \t]+\S[^\n]{0,60}$/; // not a checkbox line: "[ ] 할 일", "[x] 끝"
// pathLink:begin
// #202: a file or folder path in a bubble becomes a link (file:/// URL, percent-encoded) that onLink opens. Copied verbatim into inbox/main.js and inbox.cjs
// (a test keeps both the same). Recognized: /a/b (2+ segments), ~/x, C:\x or C:/x, each with an optional :line[:col] that is shown but not opened; a path with
// spaces only as the whole content of a `code` span. Never: relative paths, fenced code, inside a URL or an existing [..](..) link, [file: ..]/[image: ..] lines.
const PATH_CODE_LINK = true; // a `code` path keeps its code look as [`path`](url); false draws plain link text
const PATH_BAD = "<>\"'`|*?\\[\\](){}:;,，、。：；！？（）［］【】「」『』“”‘’…·"; // never inside a bare path: ends it
const PATH_SEG = `[^\\s/\\\\${PATH_BAD}]+`;
const PATH_BODY = `(?:[A-Za-z]:[\\\\/]${PATH_SEG}(?:[\\\\/]${PATH_SEG})*[\\\\/]?|~(?:/${PATH_SEG})+/?|(?:/${PATH_SEG}){2,}/?)`;
const PATH_LINE = "(?::\\d{1,7}(?::\\d{1,7})?)?";
const PATH_BARE = new RegExp(`(?<![^\\s(\\[{"'“‘=*|「『（［【])${PATH_BODY}${PATH_LINE}`, "g");
const PATH_ONLY = new RegExp(`^${PATH_BODY}$`);
const PATH_CSEG = `[^/\\\\<>"|*?:\\[\\]\\x00-\\x1f]+`; // inside a code span a space and ( ) , are fine
const PATH_CODE = new RegExp(`^(?:[A-Za-z]:[\\\\/]${PATH_CSEG}(?:[\\\\/]${PATH_CSEG})*[\\\\/]?|~(?:/${PATH_CSEG})+/?|(?:/${PATH_CSEG}){2,}/?)${PATH_LINE}$`);
const PATH_KEEP = /(`+[^`\n]*`+|\[[^\]\n]*\]\([^)\n]*\)|<?https?:\/\/[^\s<>"]*>?|www\.[^\s<>"]*)/;
const PATH_PARTICLE = /^(?:에서|에는|에도|에게|으로|부터|까지|처럼|보다|이다|입니다|이고|이며|이라|이나|에|은|는|이|가|을|를|의|와|과|로|도|만|랑|나)+$/; // a Korean particle glued to a path
// The paths of one line: [{start, end, path (without :line), text (shown), ticks ("" or the backticks around a code span)}], in order. Pure.
function pathSpans(line) {
  const out = [];
  if (!/[/\\]/.test(line) || /^\s*(?:[-*]\s+)?\[(?:file|image): /.test(line)) return out;
  let at = 0;
  line.split(PATH_KEEP).forEach((seg, i) => {
    if (i % 2) {
      const c = /^(`+)([^`]+)\1$/.exec(seg), t = c ? c[2].trim() : "";
      if (c && PATH_CODE.test(t)) out.push({ start: at, end: at + seg.length, path: t.replace(/:\d{1,7}(?::\d{1,7})?$/, ""), text: t, ticks: c[1] });
    } else {
      for (const m of seg.matchAll(PATH_BARE)) {
        const sfx = /:\d{1,7}(?::\d{1,7})?$/.exec(m[0])?.[0] ?? "";
        let p = m[0].slice(0, m[0].length - sfx.length);
        if (!sfx) {
          p = p.replace(/[.!]+$/, "");
          const h = /^(.*[A-Za-z0-9_-])([가-힣]+)$/.exec(p);
          if (h && PATH_PARTICLE.test(h[2])) p = h[1];
        }
        if (PATH_ONLY.test(p)) out.push({ start: at + m.index, end: at + m.index + p.length + sfx.length, path: p, text: p + sfx, ticks: "" });
      }
    }
    at += seg.length;
  });
  return out;
}
// The link URL of a path ("" when it cannot be encoded): file:///Users/x%20y/a.md, file:///C:/Users/x, file:///~/x. ( ) ' ! * are encoded too so the Markdown destination stays whole.
function pathUrl(p) {
  try {
    const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    const drive = /^[A-Za-z]:[\\/]/.test(p);
    const parts = (drive ? p : p.replace(/^\//, "")).split(drive ? /[\\/]/ : "/");
    const head = drive ? `${parts.shift()}/` : "";
    return `file:///${head}${parts.map(enc).join("/")}`;
  } catch { return ""; }
}
// The path a pathUrl link carries ("" for any other URL): /Users/x, C:/Users/x, ~/x.
function pathFromUrl(url) {
  const m = /^file:\/\/\/(.*)$/is.exec(String(url ?? ""));
  if (!m) return "";
  const parts = m[1].split("/").map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  const p = parts.join("/");
  if (/[\0\r\n]/.test(p)) return "";
  return /^[A-Za-z]:$/.test(parts[0]) || parts[0] === "~" ? p : `/${p}`;
}
// A Markdown source line with its paths written as links; a line without a path comes back as it is. Link text is backslash-escaped where Markdown would act on it.
function linkPathsMd(line) {
  const spans = pathSpans(line);
  if (!spans.length) return line;
  let out = "", at = 0;
  for (const sp of spans) {
    const url = pathUrl(sp.path);
    if (!url) continue;
    const label = sp.ticks && PATH_CODE_LINK ? `${sp.ticks}${sp.text}${sp.ticks}` : sp.text.replace(/[\\[\]*_`<&~]/g, "\\$&");
    out += `${line.slice(at, sp.start)}[${label}](${url})`;
    at = sp.end;
  }
  return out + line.slice(at);
}
// pathLink:end
// A message text as Markdown for a TextView.markdown(...).raw_html(false): wrapper tags removed first (they would print literally), a line that
// is only 【...】 made bold, images switched off (![x](y) -> a plain link), single line breaks kept as line breaks (Markdown would join them), and
// the list marks people type ("•", "1)") written as real Markdown items with a blank line before the list and after it (#66), so the view draws
// them as a list whose wrapped lines sit under the item text. The words themselves are never changed. Code fences are left as written.
// Never produces HTML: the view shows tags as text. Pure.
// A single "~" is written "\~" so the view does not strike text through between two of them ("3~4.5일 ... 1.5~2일" is a range, not a
// strikethrough); "~~text~~" stays a strikethrough. `code` spans and links/URLs are left as they are (an escape would show inside them). Pure.
const TILDE_KEEP = /(\[[^\]\n]*\]\(file:\/\/\/[^)\n]*\)|`+[^`\n]*`+|\]\([^)\n]*\)|<?(?:https?:\/\/|www\.)[^\s<>)]*>?)/;
function escTilde(ln) {
  if (!ln.includes("~")) return ln;
  return ln.split(TILDE_KEEP).map((seg, i) => (i % 2 ? seg : seg.replace(/(?<![~\\])~(?!~)/g, "\\~"))).join("");
}
function mdText(text) { return tlMemoGet("m", text, mdTextRaw); }
// #305: a message text as the cheap stand-in for its Markdown (the first draws after a restart, when the memo is empty and every bubble would be converted at once):
// the same words, line breaks kept, every character escaped (never raw HTML), no Markdown pass. TextView.html draws it, selectable like the real one. Pure.
function mdColdHtml(text) {
  const s = unwrapTags(text).replace(/\r\n?/g, "\n");
  return `<p>${escHtml(s).replace(/\n/g, "<br>")}</p>`;
}
function mdTextRaw(text) {
  const norm = (ln) => ln.replace(/!\[/g, "!\\[").replace(/^(\s*)[•‣▪◦●・]\s+/, "$1- ").replace(/^(\s*)(\d{1,3})[)）]\s+/, "$1$2. ");
  const src = unwrapTags(text).replace(/\r\n?/g, "\n").split("\n");
  // a first line like "[이름] 종류" over more text is the header of the message: shown bold, as a line of its own
  const first = src.findIndex((l) => l.trim());
  const head = first >= 0 && src.length > first + 1 && src.slice(first + 1).some((l) => l.trim()) && MD_HEAD.test(src[first]) && !src[first].includes("**") && !MD_ITEM.test(norm(src[first]));
  let fence = false, inList = false;
  const rows = [];
  for (let i = 0; i < src.length; i++) {
    const ln = src[i];
    if (/^\s*(?:```|~~~)/.test(ln)) { fence = !fence; inList = false; rows.push({ s: ln, flow: false }); continue; }
    if (fence) { rows.push({ s: ln, flow: false }); continue; }
    let s = escTilde(linkPathsMd(norm(ln)));
    if (head && i === first) s = `**${s.trim()}**`;
    else if (/^\s*【[^】\n]*】[:：]?\s*$/.test(s)) s = `**${s.trim()}**`;
    const m = MD_ITEM.exec(s);
    const item = Boolean(m) && (inList || m[1] === undefined || m[1] === "1"); // a "2025. 11" line is text, not a list that starts at 2025
    const prev = rows[rows.length - 1];
    const blank = !s.trim();
    // blank lines between two items of one list are dropped: a list with a gap between its items is drawn as paragraphs, and a numbered
    // list people write as "1. a", blank, "2. b" must look like the "-" list (compact); a gap only separates real paragraphs
    if (blank && inList) {
      let j = i + 1;
      while (j < src.length && !src[j].trim()) j++;
      if (j < src.length && !/^\s*(?:```|~~~)/.test(src[j]) && MD_ITEM.test(norm(src[j]))) continue;
    }
    // a list needs a blank line before it to be one, and the line after it a blank line to be out of it again
    if (prev?.flow && prev.s.trim() && ((item && !inList) || (!item && !blank && inList && !/^\s/.test(s)))) rows.push({ s: "", flow: true });
    if (blank) inList = false;
    else if (item) inList = true;
    else if (!/^\s{2,}/.test(s)) inList = false;
    rows.push({ s, flow: true, item });
  }
  return rows.map((r, i) => (r.flow && r.s.trim() && rows[i + 1]?.flow && rows[i + 1].s.trim() && !rows[i + 1].item && !/ {2}$/.test(r.s) ? r.s + "  " : r.s)).join("\n");
}
// A whole line that is only **bold** text.
const BOLD_LINE = /^\*\*(\S(?:(?:(?!\*\*).)*?\S)?)\*\*[ \t]*$/;
// The mdText source cut into what is drawn as its own TextView: [{s, bold}]. A line that is only **bold** text is its own block (bold: true, the
// ** removed), because the TextView draws no heavier weight inside a text but the whole view can be given one. Everything between stays
// Markdown as one block. A **bold** run inside a sentence is shown at the normal weight, without markers. Fences are skipped. Pure.
function mdBlocks(md) {
  const out = [];
  let cur = [], fence = false;
  const flush = () => { const s = cur.join("\n").replace(/^\n+|\n+$/g, ""); if (s.trim()) out.push({ s, bold: false }); cur = []; };
  for (const ln of String(md ?? "").split("\n")) {
    if (/^\s*(?:```|~~~)/.test(ln)) { fence = !fence; cur.push(ln); continue; }
    const m = fence ? null : BOLD_LINE.exec(ln);
    if (m) { flush(); out.push({ s: m[1], bold: true }); continue; }
    cur.push(ln);
  }
  flush();
  return out;
}
// A message text -> {text without its "[image: ...]" lines, imgs: the paths those lines named}.
function splitImgs(text) { return tlMemoGet("s", unwrapTags(text), splitImgsRaw); }
function splitImgsRaw(text) {
  const imgs = [];
  const keep = [];
  for (const ln of String(text).split("\n")) {
    const m = IMG_LINE.exec(ln.trim());
    if (m && imgs.length < MAX_IMGS) imgs.push(m[1]); else keep.push(ln);
  }
  return { text: keep.join("\n").trim(), imgs };
}
// What a bubble draws for `text` (+ `extra`, the paths the hook read back): the words, the pictures that may be drawn, and the numbers of
// "[Image #N]" placeholders (a picture pasted in the PO terminal) that have no picture to show - drawn as a small chip, never as raw text.
function bubbleParts(text, extra, root, extraFiles) {
  const si = splitImgs(text);
  const sf = splitFiles(si.text, root); // #179: "[file: ...]" lines (and the record's files) become name chips
  const sp = { text: sf.text, imgs: si.imgs };
  const files = [...sf.files, ...(Array.isArray(extraFiles) ? extraFiles : [])].filter((x, i, a) => a.indexOf(x) === i && fileOk(root, x)).slice(0, MAX_FILES).map((p) => ({ path: p, name: fileName(p) }));
  const nums = [...sp.text.matchAll(/\[Image #(\d+)\]/g)].map((m) => Number(m[1]));
  const words = sp.text.replace(/\[Image #\d+\][ \t]*/g, "").replace(/\n{3,}/g, "\n\n").trim();
  const all = [...sp.imgs, ...(Array.isArray(extra) ? extra : [])].filter((x, i, a) => a.indexOf(x) === i);
  const imgs = all.filter((x) => imgOk(root, x)).slice(0, MAX_IMGS);
  // pictures that may not be drawn (saved by an older version outside the app folder) and placeholders without one stay small chips
  const lost = all.length - imgs.length;
  const chips = [...nums.slice(imgs.length), ...Array.from({ length: Math.max(0, lost - nums.length) }, (_, i) => nums.length + i + 1)].slice(0, MAX_IMGS);
  return { text: words, imgs, chips, files };
}
// The shape a picture is drawn in: fits [w,h] into maxW x maxH keeping its proportions (never enlarged); unknown size -> 4:3.
function fitImg(w, h, maxW = 240, maxH = 200) {
  if (!(Number(w) > 0 && Number(h) > 0)) return { w: Math.min(200, maxW), h: Math.min(150, maxH) };
  const ow = Number(w), oh = Number(h);
  const k = Math.min(1, maxW / ow, maxH / oh);
  return { w: Math.max(24, Math.round(ow * k)), h: Math.max(18, Math.round(oh * k)) };
}
// The width (px) a message bubble asks for: the text's longest line at 12.5px (Korean and other wide glyphs ~13.5px, Latin ~7.4px) plus the
// bubble's padding and border, never under `min`. The bubble is then `w(this).max_w(80%)`: it hugs a short line and stops at the same
// share of the row as the left bubbles on a long one, and does not depend on how a text view reports its own intrinsic width.
function bubbleWidth(text, min = 64) {
  let widest = 0;
  for (const ln of String(text ?? "").split("\n")) {
    let w = 0;
    for (const ch of ln) w += ch.charCodeAt(0) < 0x250 ? 7.4 : 13.5;
    widest = Math.max(widest, w);
  }
  return Math.max(min, Math.ceil(widest * 1.05) + 28);
}
// ---- scroll: stay pinned to the newest while it is at the bottom
const PIN_SLACK = 40; // "at the bottom" means within this many px of it
// One look at the timeline's scroll handle: `st` = {pinned, ct} from the last look, `o` = {y, vh, ch} (offset, viewport and content height now).
// Content that grew while the view was pinned (a row came, the dots appeared, a picture loaded) -> go: scroll to the end again. A view the
// person scrolled up (nothing grew, yet it is not near the end) is not pinned any more and keeps its place.
function pinStep(st, o) {
  const y = Number(o?.y) || 0, vh = Number(o?.vh) || 0, ch = Number(o?.ch) || 0;
  const was = st ? st.pinned !== false : true;
  const prev = Number(st?.ct) || 0;
  const grew = ch > prev + 1;
  const near = y + vh >= ch - PIN_SLACK;
  // The growth only counts for a view that was at the END OF WHAT IT SHOWED before it (the handle's y is still the old layout's): a person
  // reading higher up (an expanded long bubble) is not dragged down by a new row, however often the content grows (#54).
  const nearPrev = prev > 0 ? y + vh >= prev - PIN_SLACK : true;
  // #67: the viewport got shorter (the input box grew under the list) while the view sat at the end of its old size: the end must stay on screen,
  // so it goes to the end again. A view reading higher up (not pinned, or not near the old end) keeps its place.
  const pvh = Number(st?.vh) || 0;
  const shrunk = pvh > 0 && vh < pvh - 1 && y + pvh >= (prev > 0 ? prev : ch) - PIN_SLACK;
  if (near) return { pinned: true, ct: ch, vh, go: was && (grew || shrunk) && y + vh < ch - 1 };
  if (was && grew && nearPrev) return { pinned: true, ct: ch, vh, go: true };
  if (was && shrunk) return { pinned: true, ct: ch, vh, go: true };
  return { pinned: false, ct: ch, vh, go: false };
}
// #72: the "jump to the newest" button shows while the view is scrolled up by more than JUMP_MIN px from the end (more than PIN_SLACK, so it is never
// there while the view follows), and a list that fits its viewport never shows it.
const JUMP_MIN = 80;
const jumpShown = (y, vh, ch) => (Number(ch) || 0) > (Number(vh) || 0) + 1 && (Number(y) || 0) + (Number(vh) || 0) < (Number(ch) || 0) - JUMP_MIN;
// #67: the box grows to this many rows, then scrolls inside itself (the list above keeps the rest of the height).
const INPUT_MAX_LINES = 4;
// A message the person just sent follows to the newest even from higher up: the first draw that shows a new last entry within SEND_FOLLOW_MS of the
// send (`at` = when it was sent, 0 = none) goes to the end once.
const SEND_FOLLOW_MS = 5000;
const sendFollow = (at, now, key, seen) => Number(at) > 0 && now - Number(at) < SEND_FOLLOW_MS && key !== (seen ?? "");
// ScrollHandle.scroll_to_item with an index reveals that row with the smallest scroll, so on a row TALLER than the viewport (an expanded long bubble, #54)
// it lands on the row's top, then on its bottom, then on its top again: every call flips the view. A re-pin call is therefore made only while the
// view is not at its end AND the content grew since the last call (`seen` = the content height at that call): within PIN_SLACK of the end, with
// nothing new to catch up on, a view stays where it is (a call there would flip it just the same).
// #183: and only while the view still sat at the end of the height of that last call (`seen` > 0): a draw's catch-up call fires 60/220ms after the draw
// from a pin that may be stale, so a person who has wheeled up since (reading an expanded long bubble) was pulled to the bottom and the view jumped.
const pinCall = (o, seen) => !atBottom(o?.y, o?.vh, o?.ch) && (Number(o?.ch) || 0) > (Number(seen) || 0) + 1 && !((Number(seen) || 0) > 0 && (Number(o?.y) || 0) + (Number(o?.vh) || 0) < Number(seen) - PIN_SLACK);
// #181: the host cuts a render off when the script takes too long ("This view could not be re-rendered"); a JS catch cannot see it. render() sets a breadcrumb
// (`open` = when the draw began, 0 = none) before building the view and clears it after: a breadcrumb still set after more than CUT_MS means that draw never came back.
const CUT_MS = 100; // #280: render is synchronous, so a breadcrumb open at a timer tick is already dead; this is only a margin (it was 600)
const renderCut = (open, now, ms = CUT_MS) => Number(open) > 0 && now - Number(open) > ms;
// #280: the banner stays until the mod asks for a redraw, and the old check (every PIN_TICK_MS, after CUT_MS) made it last 0.6-0.85s. JS is single-threaded and render() is
// synchronous, so a timer callback that still finds ITS draw's breadcrumb set (`drawCut`) knows that draw never came back: a short one-shot timer armed at the draw's start
// (RECOVER_MS) redraws at once; pinTick stays as the fallback (it only runs between draws, so an open breadcrumb there is dead too: CUT_MS is just a clock-skew margin).
// A cut draw's retry is "lite" (the optional decorations are skipped: LITE_* below) and `cutPlan` backs repeated cuts off so a draw that keeps failing cannot loop.
const RECOVER_MS = 24;
const DRAW_BUDGET_MS = 30; // a draw this far in (script side) drops the optional decorations for the rest of it
const CUT_WINDOW_MS = 20000, LITE_MIN_MS = 1500, LITE_MAX_MS = 30000, BUDGET_LITE_MAX_MS = 3000; // a run of slow (not cut) draws keeps the view lite for 3s at most
const drawCut = (open, id) => Number(id) > 0 && Number(open) === Number(id); // is the breadcrumb still the one of draw `id` (opened at id, never cleared)?
const overBudget = (open, now, ms = DRAW_BUDGET_MS) => Number(open) > 0 && now - Number(open) >= ms;
// #291: may another channel timeline be built in this draw? The first one always (the lists progress frame by frame); the rest only while the draw is within DRAW_BUDGET_MS
// (a channel left out keeps its last rows and the next frame goes on). `built` = how many this draw has built so far.
const roomBuildOk = (built, open, now, ms = DRAW_BUDGET_MS) => !(Number(built) >= 1) || !overBudget(open, now, ms);
// #305: a message's Markdown conversion that is not memoized yet (the first draws after a restart or a reload) runs inside a draw only while the draw is young.
// #309: not even the first one once the draw is past MD_COLD_MS: a load-triggered draw that had already spent ~24ms on the shell still converted one bubble and the host
// cut it off at ~50ms. A bubble left out is drawn as plain text (mdColdHtml), queued (MD_WARM_MAX at most) and converted after the draw in MD_WARM_SLICE_MS slices (mdWarm).
const MD_COLD_MS = 20, MD_WARM_MAX = 40, MD_WARM_SLICE_MS = 8;
const mdBuildOk = (open, now, ms = MD_COLD_MS) => !overBudget(open, now, ms);
// hist = the times of the recent cuts. -> {hist (pruned + now), n (cuts inside CUT_WINDOW_MS), redrawMs (wait before the retry draw: now, then 100ms doubling up to 2s), liteMs (how long draws stay lite: 1.5s doubling up to 30s)}
const cutPlan = (hist, now, liteMax = LITE_MAX_MS) => {
  const h = [...(Array.isArray(hist) ? hist : []).filter((x) => Number(x) <= now && now - Number(x) < CUT_WINDOW_MS), now];
  const n = h.length;
  return { hist: h, n, redrawMs: n <= 1 ? 0 : Math.min(2000, 100 * 2 ** Math.min(n - 2, 5)), liteMs: Math.min(liteMax, LITE_MIN_MS * 2 ** Math.min(n - 1, 5)) };
};
const liteNow = (until, now) => Number(until) > 0 && now < Number(until);
// steps = [[name, ms since the draw began], ...] (numbers and fixed names only, never message text) -> "view@4ms entries@9ms ..."; the last one is where a cut draw stopped
const stepText = (steps) => (Array.isArray(steps) ? steps : []).map(([n, ms]) => `${n}@${Math.max(0, Math.round(Number(ms) || 0))}ms`).join(" ");
// the same steps as the time each one took (from the previous step), the biggest sections of a slow draw's tail: "chat=9ms usage=3ms ..."
const stepSpans = (steps, end) => {
  const a = Array.isArray(steps) ? steps : [];
  return a.map(([n, ms], i) => `${n}=${Math.max(0, Math.round((i + 1 < a.length ? Number(a[i + 1][1]) : Number(end)) - Number(ms)) || 0)}ms`).join(" ");
};
// ---- selection: a drag-selected text must not be rebuilt under the pointer
const SEL_HOLD_MS = 120000, PRESS_HOLD_MS = 8000;
// st = {sel: a selection is settled, selAt, press: the pointer is down in the list, pressAt}. While true, background redraws wait.
const quietNow = (st, now) => Boolean((st?.sel && now - (st.selAt || 0) < SEL_HOLD_MS) || (st?.press && now - (st.pressAt || 0) < PRESS_HOLD_MS));
// #204: a row of the timeline list reports a new height (size-change event, after layout). A tall row can lay out much shorter for a moment (fresh text views) and
// re-expand: gpui clamps the offset to the short content, so the view ends up above the end until the late 60/220/250ms catch-ups. A view that is pinned (and not in
// the 더 보기/자세히 hold, not under a drag/selection) goes back to the end sentinel at once; one the person scrolled up from does not move. `prev` = this row's
// last height (0/missing = first report: nothing to compare), `h` = its height now; both are the row's own numbers (never mixed with the scroll handle's).
// -> { go: scroll to the end now, drop: the row fell by more than ROW_DROP_LOG (worth a diag line) }
const ROW_DROP_LOG = 200, ROW_MOVE = 1, ROW_LOG_MS = 2000;
function sizeFollow(o) {
  const prev = Number(o?.prev), h = Number(o?.h);
  if (!(prev > 0) || !Number.isFinite(h)) return { go: false, drop: false };
  return { go: Math.abs(h - prev) > ROW_MOVE && Boolean(o?.pinned) && !o?.reading && !o?.quiet, drop: prev - h > ROW_DROP_LOG };
}
// #208: the person's own bubble draws its whole text (#178), and its TextView can lay out (near) empty for a frame on a redraw and come back: a 1440px
// bubble reported 60px every few seconds, so the pinned list showed the messages above it and moved twice (the jump up and back). The same words in a
// bubble of the same width and text size cannot get shorter, so its text box keeps the tallest height seen for that (words, width, size) as its min height.
// `prev` = the floor so far (0/missing = none), `h` = the height just reported -> the new floor (never lower; an odd h keeps prev).
const TEXT_FLOOR_MAX = 800;
function textFloor(prev, h) {
  const p = Number(prev) > 0 ? Number(prev) : 0, n = Number(h);
  return Number.isFinite(n) && n > p ? n : p;
}

// A TextView selection event -> {start, end} (UTF-16 offsets into the Markdown source), or null when it carries no usable range.
// `len` is the length of the string the view was given: a range past it belongs to an older text and is dropped.
function selRangeOf(sel, len) {
  const r = sel?.range ?? sel;
  const a = Number(r?.start), b = Number(r?.end);
  return Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b > a && b <= len ? { start: a, end: b } : null;
}

// ---- bubble width: every message bubble (mine on the right, the PO's and the leaders' on the left) stops at a share of the chat column, so a long
// text wraps inside it and never reaches the opposite edge. `colW` is the chat column's width in px (null = not known yet).
const BUBBLE_SHARE = 0.75, BUBBLE_SIDE = 90, BUBBLE_MIN_CAP = 40;
// The chat column: the view's width less the room list beside it (none in a strip).
const chatColW = (winW, strip, narrow, roomW, slimW) => { const w = Number(winW); return Number.isFinite(w) && w > 0 ? Math.max(0, w - (strip ? 0 : narrow ? slimW : roomW)) : null; };

// #68: the room list's width, dragged by the person. Kept inside [ROOM_W_MIN, ROOM_W_MAX] and never wider than half the window, so the chat
// column keeps room; a missing or broken saved value is the default width.
const ROOM_W_MIN = 120, ROOM_W_MAX = 360, ROOM_W_KEY = "inbox.roomw";
const roomWidth = (raw, winW, dflt = 168) => {
  const w = Number(raw), win = Number(winW);
  const cap = Number.isFinite(win) && win > 0 ? Math.max(ROOM_W_MIN, Math.min(ROOM_W_MAX, Math.floor(win / 2))) : ROOM_W_MAX;
  const base = Number.isFinite(w) && raw !== "" && raw !== null ? w : dflt; // a dragged-past-zero value is clamped to the minimum, not replaced
  return Math.max(ROOM_W_MIN, Math.min(cap, Math.round(base)));
};
// #226: the width of the thread side pane, dragged by the person on its left edge. At least THREAD_W_MIN, and never so wide that the timeline
// beside it gets less than THREAD_MAIN_MIN of the chat column (the minimum wins in a narrow column; an unknown column has no cap); a missing or
// broken saved value is the default width.
const THREAD_W_MIN = 260, THREAD_MAIN_MIN = 360, THREAD_W_KEY = "inbox.threadw";
const threadWidth = (raw, colW, dflt = 380) => {
  const w = Number(raw), col = Number(colW);
  const cap = Number.isFinite(col) && col > 0 ? Math.max(THREAD_W_MIN, Math.floor(col - THREAD_MAIN_MIN)) : Infinity;
  const base = Number.isFinite(w) && raw !== "" && raw !== null ? w : dflt; // a dragged-past-zero value is clamped to the minimum, not replaced
  return Math.max(THREAD_W_MIN, Math.min(cap, Math.round(base)));
};
// The px a bubble may take: 75% of the column, and always leaving BUBBLE_SIDE px (the copy chip, the time, the gutters) on its other side, so
// the bubble and its chip fit the column down to narrow docks (150px column -> 60, 200 -> 110, 260 -> 170); only a column under ~130px gets the
// BUBBLE_MIN_CAP floor (a few characters), and the cap is never wider than the column itself. `minInner` is the widest picture (with its padding):
// when it fits beside the chip (minInner <= column - BUBBLE_SIDE) the cap is raised to it, as before; a column narrower than that keeps the cap
// and the caller scales the pictures down to it. null: width unknown, the caller uses a percentage.
function bubbleCap(colW, minInner = 0) {
  const w = Number(colW);
  if (!(Number.isFinite(w) && w > 0)) return null;
  const room = Math.floor(w - BUBBLE_SIDE);
  const cap = Math.min(Math.floor(w), Math.max(BUBBLE_MIN_CAP, Math.min(Math.floor(w * BUBBLE_SHARE), room)));
  const pic = Math.ceil(Number(minInner) || 0);
  return pic > cap && pic <= room ? pic : cap;
}

// ---- "코디네이터 새로 시작": the desk clears the 코디네이터 (/clear) and starts it again (/PO). Everything here is pure.
// #226: a channel's 코디네이터 needs no note (the channel's threads hold what was said): MEDIATOR_RESTART_STEPS 대화 비움 -> 코디네이터 다시 시작.
// Only a legacy /PO hub (a room no channel names as its 코디네이터) still writes a handoff note first: ~/.herdr-inbox/po/<po id>.handoff.md,
// RESTART_STEPS 노트 요청 -> 노트 작성됨 -> 대화 비움 -> 코디네이터 다시 시작. `n` = how many are done.
const RESTART_STEPS = ["노트 요청", "노트 작성됨", "대화 비움", "코디네이터 다시 시작"];
const MEDIATOR_RESTART_STEPS = ["대화 비움", "코디네이터 다시 시작"];
const RESTART_WAIT_MS = 5 * 60 * 1000; // a note that has not appeared by then: 다시 / 취소, nothing is cleared
const RESTART_POLL_MS = 2000; // how often the note file and the PO's state are looked at
const RESTART_CLEAR_MS = 20 * 1000; // how long the PO gets to finish /clear (its turn counter goes up) before /PO is given up on
const RESTART_MARK = "[desk:handoff]"; // first words of the request (the PO's own history shows it; the desk never reads the screen)
// Why the button cannot be pressed ("" when it can): the PO must be idle (not working, not on a prompt), a restart of it must not already run.
function restartBlock({ po = "", status = "", running = false } = {}) {
  const s = String(status ?? "").trim().toLowerCase();
  if (!po) return "코디네이터 터미널을 찾지 못했습니다";
  if (running) return "이 코디네이터를 새로 시작하는 중입니다";
  if (s === "blocked") return "코디네이터가 질문 중입니다 — 먼저 질문에 답하세요";
  if (s === "working") return "코디네이터가 작업 중입니다 — 끝난 뒤에 누르세요";
  return "";
}
// ---- "원격 연결 켜기" (#79): one click sends `/remote-control` to the room's terminal through the same `hc send` path as 새로 시작 (sendLine). The desk cannot
// press it for the person any other way (a skill cannot run the command). Pure part: why it cannot be pressed now ("" when it can).
const REMOTE_CMD = "/remote-control";
// The Remote Control title: without a name Claude Code titles the session from its prompts ("Coordinator session for …"), so a coordinator gets `코디네이터 · <folder>`.
const rcName = (cwd) => { const f = String(cwd ?? "").split(/[\\/]/).filter(Boolean).pop(); return f ? `코디네이터 · ${f}` : "코디네이터"; };
const remoteCmd = (cwd) => `${REMOTE_CMD} ${rcName(cwd)}`;
function remoteBlock({ po = "", status = "", running = false, sending = false } = {}) {
  if (sending) return "원격 연결 명령을 보내는 중입니다";
  return restartBlock({ po, status, running });
}
const CODEX_RC_TIP = "폰 ChatGPT 앱(Codex)에서 이 대화를 이어 쓰게 합니다. 이 Mac의 Codex 원격 연결 서버를 켜고, 실행 중인 Codex를 종료(/quit)한 뒤 같은 대화를 그 서버에 붙여 다시 실행합니다. 처음 연결하는 폰용 페어링 코드를 채널에 보여 줍니다";
const REMOTE_POLLS = 5, REMOTE_POLL_MS = 1000; // after the send: this many screen reads, this far apart (~5 s)
const REMOTE_URL = /https:\/\/claude\.ai\/code\/[^\s)\]>"'`]+/g;
// What the PO's screen says about Remote Control. `menu` = Claude Code's "already connected" menu (Disconnect this session / Show QR code / Continue), `active` = the
// footer says it is on, `url` = the last session link on screen, `off` = a disconnect line is on screen after the last on line (#109: that clears the saved on-record). Text copied from Claude Code's UI and NOT verified against a real terminal (UNVERIFIED).
function remoteScreen(text) {
  const clean = cleanText(text);
  const lines = clean.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  const tail = lines.slice(-14).join("\n");
  // Only the three numbered option lines together count (prose that merely mentions these words is not the menu).
  const opt = (n, re) => new RegExp(`^\\s*(?:[❯>›▶]\\s*)?${n}[.)]\\s*${re}\\s*$`, "im").test(tail);
  const menu = opt(1, "Disconnect this session") && opt(2, "Show QR code") && opt(3, "Continue");
  const active = menu || /Remote Control (is )?(active|connected)/i.test(lines.slice(-8).join("\n"));
  // `seen` = the transcript line Claude Code prints when it turned on ("/remote-control is active · Continue here, on your phone, or at <url>", copied from a real
  // screen) is on screen and no later line says it was turned off. Weaker than `active`: that line scrolls away, and a disconnect line's wording is UNVERIFIED.
  let on = -1, off = -1;
  lines.forEach((l, i) => { if (/\/?remote[- ]control (is )?(active|connected)/i.test(l)) on = i; if (/remote[- ]control (is )?(disconnected|off|stopped|inactive)|disconnected (this )?session/i.test(l)) off = i; });
  const urls = clean.match(REMOTE_URL) ?? [];
  return { menu, active, seen: active || (on >= 0 && on > off), off: !active && off >= 0 && off > on, url: urls.length ? urls[urls.length - 1].replace(/[.,;:]+$/, "") : "" };
}
// The one-line system note for the room's chat. kind: on | already | fail | unknown.
function remoteNote(kind, r = {}) {
  const { url = "", why = "" } = r ?? {};
  const u = url ? ` — ${url}` : "";
  if (kind === "on") return `원격 연결 켜짐${u}`;
  if (kind === "already") return `이미 켜져 있음${u}`;
  if (kind === "unknown") return "원격 연결 명령을 보냈지만 5초 안에 화면에서 결과를 확인하지 못했습니다. 터미널에서 확인하세요";
  if (kind === "restore") return "Claude를 다시 시작했지만 원격 연결이 켜졌는지 화면에서 확인하지 못했습니다. 터미널에서 확인하세요";
  if (kind === "codex") return codexRemoteNote(r ?? {});
  return `켜지 못함: ${why || "알 수 없는 이유"}`;
}
// A Codex room: the phone's ChatGPT app (Codex) lists this Mac by its server name; a phone not paired yet types the short code before it expires.
function codexRemoteNote({ server = "", code = "", expiresAt = 0 } = {}) {
  const mac = server ? `이 Mac(${server})` : "이 Mac";
  const until = code && expiresAt ? ` · ${new Date(expiresAt).toTimeString().slice(0, 5)}까지` : "";
  return `원격 연결 켜짐 — 폰 ChatGPT 앱의 Codex에서 ${mac}을 고르면 이 대화가 보입니다${code ? `. 처음 연결하는 폰이면 페어링 코드 ${code}${until}` : ""}`;
}
// The line pasted into the PO (English: it is read by an agent). `file` is where the note goes (shown with ~).
function handoffAsk(file) {
  return `${RESTART_MARK} The user will restart you with /clear. Before that, write a handoff note to ${file} (overwrite it; create the folder if needed) so that the next session can continue seamlessly: (1) decisions and final checks the user still has to answer, (2) each running leader with its task, issue/PR and state, (3) what you were doing and the next steps, (4) anything that is only in this conversation. Keep it short and in the user's language. Do nothing else; reply "handoff written" when the file is saved.`;
}
// What the confirm line says: what will happen and how many decisions / final checks still wait on the person. `hand` = the legacy run with a handoff note.
function restartConfirm(decisions = 0, verifies = 0, hand = true) {
  const d = Math.max(0, Number(decisions) || 0), v = Math.max(0, Number(verifies) || 0);
  const wait = d + v ? `결정 대기 ${d}건 · 확인 대기 ${v}건이 있습니다(새로 시작해도 워커 쪽 대기는 그대로입니다).` : "결정·확인 대기는 없습니다.";
  const what = hand ? "코디네이터에게 인수인계 노트를 쓰게 한 뒤 대화를 비우고(/clear) 시작 줄로 다시 시작합니다." : "코디네이터의 대화를 비우고(/clear) 시작 줄로 다시 시작합니다(대화 기록은 채널에 남습니다).";
  return `${what} 코디네이터 입력칸은 비어 있어야 합니다(남은 글이 있으면 함께 보내집니다). ${wait}`;
}
// The steps for the room (four with the handoff note, `hand`, else two): `n` done, `fail` = the step at index n failed (so it shows as stopped).
function restartSteps(n = 0, fail = false, hand = true) {
  const steps = hand ? RESTART_STEPS : MEDIATOR_RESTART_STEPS;
  const k = Math.max(0, Math.min(steps.length, Number(n) || 0));
  return steps.map((label, i) => ({ label, state: i < k ? "done" : i === k ? (fail ? "fail" : "active") : "todo" }));
}
// The note may be fetched (text, not an empty file) and was written after the request (mtime in ms, 1 s slack for coarse file clocks).
const restartNoteFresh = (note, since) => Boolean(note && note.exists && Number(note.size) > 0 && Number(note.ms) >= Number(since) - 1000);
// One poll while the note is awaited: "wait" (no fresh note yet), "timeout" (the time is out), "idle-wait" (the note is there, the PO still works:
// let it finish), "go" (the note is there and the PO is idle for two looks in a row: clear it).
function restartPoll({ note, since, now, status, quiet = 0 } = {}) {
  const fresh = restartNoteFresh(note, since);
  const s = String(status ?? "").trim().toLowerCase();
  if (!fresh) return Number(now) - Number(since) >= RESTART_WAIT_MS ? "timeout" : "wait";
  if (s === "working" || s === "blocked") return "idle-wait";
  return Number(quiet) >= 1 ? "go" : "idle-wait";
}

// ---- Sending goes through `hc send` (the path leaders use), never through the screen: the PO pane may be 2 columns wide, where no row of the
// screen can be matched. `hc send <t> <text> --json` pastes the text and presses Enter; it prints {"started":true,"status":"idle|done","turn":N}
// (status and turn as they were BEFORE the send) or {"error":{"kind":"blocked|status_mismatch|...","message":...}}.
// The result of one `hc send`: ok only on exit code 0 and started === true. `why` is the Korean reason shown to the person, `detail` goes to diag.log.
function restartSendResult(r) {
  const code = r && Number.isFinite(Number(r.code)) ? Number(r.code) : -1;
  const out = String(r?.stdout ?? "").trim(), err = String(r?.stderr ?? "").trim();
  let j = null;
  try { j = JSON.parse(out); } catch {}
  const detail = `code ${code}; stdout ${cutHead(out, 160)}; stderr ${cutHead(err, 160)}`.replace(/\s+/g, " ");
  if (code === 0 && j && j.started === true) {
    const turn = Number(j.turn);
    return { ok: true, turn: Number.isFinite(turn) ? turn : null, status: String(j.status ?? ""), why: "", detail };
  }
  const kind = String(j?.error?.kind ?? "");
  // exit 0 and started:false with no error: `hc send` waited and gave up (a person's unfinished draft in the PO's input) — the text may or may not be in the box
  if (code === 0 && j && j.started === false && !j.error) return { ok: false, notStarted: true, turn: null, status: "", why: "코디네이터가 받아 시작하지 않았습니다(입력창에 쓰던 글이 있는지 확인하세요)", detail };
  const why = kind === "blocked" ? "코디네이터가 질문 중이라 받지 않았습니다"
    : kind === "status_mismatch" ? "코디네이터가 일하는 중이라 받지 않았습니다"
    : j?.error?.message ? `코디네이터가 받지 않았습니다(${cutHead(String(j.error.message), 80)})`
    : `hc send가 실패했습니다(종료 코드 ${code})`;
  return { ok: false, turn: null, status: "", why, detail };
}
// `hc get <t> --json` as {live, status, turn}; null when it did not answer. Status and turn do not depend on the pane's size.
function restartTerm(r) {
  if (!r || Number(r.code) !== 0) return null;
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const turn = Number(j.turn);
  return { live: String(j.state ?? "") === "live" && (j.exit_code === null || j.exit_code === undefined), status: String(j?.status?.state ?? "").trim().toLowerCase(), turn: Number.isFinite(turn) ? turn : null };
}
// The agent CLI (claude, codex, agy) a foreground process runs: its name or argv[0], or the script a node runtime runs (node <path>/agy). null = none.
const AGENT_BIN = /(^|[\\/])(claude|codex|agy|antigravity)(\.exe|\.js)?$/i;
const JS_RUNTIME = /(^|[\\/])(node|bun|deno)(\.exe)?$/i;
function procKind(f) {
  const argv = Array.isArray(f?.argv) ? f.argv.map(String) : [];
  const names = [String(f?.name ?? ""), ...argv.slice(0, 1), ...(JS_RUNTIME.test(argv[0] ?? "") || JS_RUNTIME.test(String(f?.name ?? "")) ? argv.slice(1).filter((a) => !a.startsWith("-")).slice(0, 1) : [])];
  for (const n of names) { const m = n.match(AGENT_BIN); if (m) { const b = m[2].toLowerCase(); return b === "agy" ? "antigravity" : b; } } // the kind id, not the binary name
  return null;
}
// The agent process of a terminal from `hc get <t> --json` ({code, stdout}): its foreground process when that is an agent CLI, else null (a shell prompt, a child in front).
function termPid(r) {
  if (!r || Number(r.code) !== 0) return null;
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return null; }
  const f = j?.foreground, pid = Number(f?.pid);
  return Number.isInteger(pid) && pid > 1 && procKind(f) ? pid : null;
}
// Why nothing is sent now ("" when it can be): the terminal must be known and running, not on a prompt, not working (idle or done are both fine).
function restartSendBlock(term) {
  if (!term) return "코디네이터 터미널의 상태를 읽지 못했습니다";
  if (!term.live) return "코디네이터 터미널이 실행 중이 아닙니다";
  if (term.status === "blocked") return "코디네이터가 질문 중입니다";
  if (term.status === "working") return "코디네이터가 일하는 중입니다";
  return "";
}
// #133: Esc in the chat box stops the PO's running turn (the way Esc does in its terminal). One Esc only: a second one in a row opens Claude Code's rewind menu,
// so a press locks the key and the button for STOP_LOCK_MS. Why no Esc goes out now ("" when one can): the terminal must be known, running and working.
const STOP_LOCK_MS = 2500;
// #324: `who` names the terminal in the note ("코디네이터", or a leader in its own thread).
function stopBlock(term, who = "코디네이터") {
  if (!term) return `${who} 터미널의 상태를 읽지 못해 Esc를 보내지 않았습니다`;
  if (!term.live) return `${who} 터미널이 실행 중이 아니라 Esc를 보내지 않았습니다`;
  if (term.status === "blocked") return `${who}가 질문 중이라 Esc를 보내지 않았습니다(질문 카드의 Esc를 쓰세요)`;
  if (term.status !== "working") return `${who}가 일하는 중이 아니라 Esc를 보내지 않았습니다`;
  return "";
}
const stopLocked = (at, now) => Number(at) > 0 && Number(now) - Number(at) >= 0 && Number(now) - Number(at) < STOP_LOCK_MS;
// Is the Esc key of the chat box a stop? Only with no menu open, an empty box (text is never touched), the room's PO working now and no press just before.
const stopKey = (key, o) => String(key ?? "").toLowerCase() === "escape" && !o.menu && !String(o.text ?? "").trim() && Boolean(o.working) && !stopLocked(o.at, o.now);
// The room's PO terminal is working right now (its own hc status), from the live terminals: false for "코디네이터 모름" and for no PO.
function stopWorking(terms, pick) {
  const po = pick && pick !== PO_OTHER ? chatTarget(terms, [], pick).po : null;
  return Boolean(po) && String((terms ?? []).find((t) => t?.address === po)?.status ?? "").trim().toLowerCase() === "working";
}
// After `/clear` was sent (`sent` = the turn counter it reported, i.e. from before the command): "wait" while the PO still works or is on a prompt, or the counter
// has not gone up, "done" once the PO is idle/done and the counter is higher (/clear counts as one turn), "gone" when the terminal is not running any more.
// `done` counts too: herdr turns a "done" PO "idle" only once someone looks at its pane. That the line sent was really "/clear" is proven by restartClearCheck.
function restartClearState(sent, term) {
  if (!term || !term.live) return "gone";
  if (term.status === "working" || term.status === "blocked") return "wait";
  return term.turn !== null && sent !== null && term.turn > sent ? "done" : "wait";
}
// `hc send` does not empty the input box: text left there (a draft the person typed, or a chat line the desk only pasted: held / noenter) is sent together with it.
// The desk cannot read the box (no screen reads), so it blocks on its own records: a held / noenter chat line of this room younger than RESTART_DRAFT_MS.
const RESTART_DRAFT_MS = 10 * 60 * 1000;
function restartDraft(mine, room, now) {
  return (mine ?? []).some((m) => m && m.po === room && (m.status === "held" || m.status === "noenter") && Number(now) - (Number(m.at ?? m.ms) || 0) < RESTART_DRAFT_MS)
    ? "먼저 코디네이터 입력칸에 남은 글을 보내거나 지우세요(남아 있으면 함께 보내집니다). 채팅 말풍선의 Enter 버튼으로 보낼 수 있습니다" : "";
}
// What the PO's hook recorded as submitted (UserPromptSubmit -> kind "me" lines of po/<id>.jsonl) is the proof of what `hc send` really sent.
// The step-1 request must come back as exactly itself: a draft left in the input box is sent in front of it ("<draft><request>"), and the run stops.
// recs = [{ms, text}] ("me" lines); since = ms just before the send. "wait" = no record yet, "ok", "mismatch" (something else was submitted).
const SEND_PROOF_BACK_MS = 2000; // a hook line counts as proof of THIS send only from this long before the send started (clock slack); an older identical line is another send
const RESTART_REC_MS = 12 * 1000; // how long the desk waits for the record of a send (the hook writes it when the prompt is submitted)
const restartNorm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
function restartSubmitCheck(recs, since, expected) {
  const fresh = (recs ?? []).filter((x) => x && typeof x.text === "string" && Number(x.ms) >= Number(since));
  if (!fresh.length) return "wait";
  const e = restartNorm(expected);
  const same = (x) => { const r = restartNorm(x.text); return r.endsWith("…") ? e.startsWith(r.slice(0, -1).trimEnd()) : r === e; }; // a record longer than the hook's limit ends in "…"
  return fresh.every(same) ? "ok" : "mismatch";
}
// After the `/clear` send: the built-in /clear fires no UserPromptSubmit (verified on a scratch Claude Code: only SessionStart, source "clear"), so ANY new
// "me" record means the line reached the model as text. "text" = fail (no /PO), "clean" = no such record.
function restartClearCheck(recs, since) {
  return (recs ?? []).some((x) => x && Number(x.ms) >= Number(since)) ? "text" : "clean";
}
// ---- #188 "Claude 새로 시작": end the Claude program in the PO's terminal and start a FRESH Claude conversation in the SAME terminal (to clear a tangled or oversized context), then send /PO.
// Works only in a keep-mode POSIX shell terminal whose foreground program is claude (ending claude elsewhere would close the terminal). Everything here is pure.
const CLAUDE_SHELLS = /^(zsh|bash|sh|dash|fish)$/;
const CLAUDE_CWD_MAX = 1000;
// An absolute folder with no control character (a newline would end the typed line early); a drive path is accepted for a shell on Windows.
const claudeCwdOk = (cwd) => typeof cwd === "string" && cwd.length > 0 && cwd.length <= CLAUDE_CWD_MAX && !/[\x00-\x1f\x7f]/.test(cwd) && /^(\/|[A-Za-z]:[\\/])/.test(cwd);
// `hc get <t> --json` ({code, stdout}) as {live, status, shell (its own program is a POSIX shell), keep, pid (the agent process in front, or null), kind (its CLI id, or null),
// cwd (the folder it runs in, "" when not usable), turn}; null when unreadable.
function restartClaudeTerm(r) {
  if (!r || Number(r.code) !== 0) return null;
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const turn = Number(j.turn);
  const base = (Array.isArray(j.argv) ? String(j.argv[0] ?? "") : "").split(/[\\/]/).pop().replace(/^-/, "").replace(/\.exe$/i, "").toLowerCase();
  return {
    live: String(j.state ?? "") === "live" && (j.exit_code === null || j.exit_code === undefined),
    status: String(j?.status?.state ?? "").trim().toLowerCase(),
    shell: CLAUDE_SHELLS.test(base),
    keep: j.keep === true,
    pid: termPid(r),
    kind: termPid(r) ? procKind(j.foreground) : null,
    cwd: claudeCwdOk(j?.foreground?.cwd) ? j.foreground.cwd : "",
    turn: Number.isFinite(turn) ? turn : null,
  };
}
// #192: Claude is gone from a PO terminal that stayed: a live shell with no claude in front and not working or blocked. Anything unreadable or unsure is false (the room stays live).
const claudeGone = (term) => Boolean(term && term.live && term.shell && !term.pid && term.status !== "working" && term.status !== "blocked");
// Why the button cannot be pressed / the run cannot start ("" when it can). "working" is allowed (Esc stops the turn first, the confirm line warns). `running` = any restart of
// this room runs now. `term` (restartClaudeTerm) is checked when given: undefined = not read yet (the button), null = could not be read.
// `gone` (#192, claudeGone(term)): Claude is already gone from the shell, so no claude in front is expected.
// `label` names the agent CLI in the texts (agent-cli.cjs launch: label).
function restartClaudeBlock({ po = "", status = "", running = false, term, gone = false, label = "Claude" } = {}) {
  const s = String(status || term?.status || "").trim().toLowerCase();
  if (!po) return "코디네이터 터미널을 찾지 못했습니다";
  if (running) return "이 코디네이터를 재시작하는 중입니다";
  if (s === "blocked") return "코디네이터가 질문 중입니다 — 먼저 질문에 답하세요";
  if (term === undefined) return "";
  if (term === null) return "코디네이터 터미널의 상태를 읽지 못했습니다";
  if (!term.live) return "코디네이터 터미널이 실행 중이 아닙니다";
  if (!term.shell || !term.keep) return `이 터미널은 ${label}가 끝나면 터미널이 닫힙니다(셸에서 실행한 터미널만 새로 시작할 수 있습니다)`;
  if (!term.pid && !gone) return `${label}가 이 터미널에서 실행 중이 아닙니다`;
  if (!term.cwd) return `${label}가 실행 중인 폴더를 알 수 없어 새로 시작할 수 없습니다`;
  return "";
}
// The confirm sentence: what happens, what stays, the warnings (busy PO, a typed draft) and what still waits on the person.
function restartClaudeConfirm({ status = "", decisions = 0, verifies = 0, remote = false, gone = false, label = "Claude", exit = "/exit" } = {}) {
  const d = Math.max(0, Number(decisions) || 0), v = Math.max(0, Number(verifies) || 0);
  const busy = String(status ?? "").trim().toLowerCase() === "working" ? "코디네이터가 지금 일하는 중입니다 — 하던 작업은 먼저 멈춘(Esc) 뒤에 새로 시작합니다. " : "";
  const wait = d + v ? `결정 대기 ${d}건 · 확인 대기 ${v}건이 있습니다(새로 시작해도 워커 쪽 대기는 그대로입니다).` : "결정·확인 대기는 없습니다.";
  const rc = remote ? "원격 연결(Remote Control)이 켜져 있어 다시 켭니다." : "";
  if (gone) return `${label}가 꺼진 이 터미널에서 ${label}를 새로 실행한 뒤 코디네이터 시작 줄을 보냅니다. 이 방의 대화 기록은 그대로 두고 "새 세션 시작" 구분선 아래로 이어집니다. 역할 라벨(role=po)은 그대로 남습니다. ${rc ? `${rc} ` : ""}입력칸에 쓰던 글은 사라집니다. ${wait}`;
  return `${busy}이 터미널의 ${label}를 종료(${exit})하고, 같은 터미널에서 ${label}를 새로 실행한 뒤 코디네이터 시작 줄을 보냅니다. 지금 대화는 이어지지 않고 새 대화로 시작합니다(맥락을 비우는 용도). 역할 라벨(role=po)은 그대로 남습니다. ${rc ? `${rc} ` : ""}입력칸에 쓰던 글은 사라집니다. ${wait}`;
}
// The mediator (this terminal, role=po) runs on this model and effort; it follows agent-playbook MODEL_ASSIGNMENT (PO/mediator row). Keep it equal to MEDIATOR_CLAUDE in newspace.js
// (a test checks that); a model change is one edit in each. Without these flags the app's claude would start on the account default model.
const MEDIATOR_MODEL = "claude-sonnet-5-5", MEDIATOR_EFFORT = "medium";
// The line typed into the shell after claude exited ("" when the folder is not usable): cd to the folder claude ran in and start a fresh claude there (on the mediator model, see above); when remote control was on,
// the flag (with the room's name PO) turns it on again, appended last. #206: `dir` (a folder claudeAcctDir accepted) starts it on that Claude account
// (CLAUDE_CONFIG_DIR for this one command, quoted like the folder); without it the plain `claude` runs on the default account.
// `launch` = agent-cli.cjs launch's answer ({kind, argv, remoteFlag}): the chosen CLI and flags instead; the account and Remote Control apply only where that CLI has them.
// A Codex `dir` (one codexAcctDir accepted) goes into CODEX_HOME (agent-kinds.cjs KINDS.codex.accountEnv).
const ACCOUNT_ENV = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" };
function restartClaudeLine({ cwd = "", remote = false, dir = null, launch = null } = {}) {
  if (!claudeCwdOk(cwd)) return "";
  const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const argv = Array.isArray(launch?.argv) && launch.argv.length && launch.argv.every((a) => typeof a === "string" && !/[\x00-\x1f\x7f]/.test(a)) && /^[\w./-]+$/.test(launch.argv[0]) ? launch.argv : null;
  const kind = !argv ? "claude" : launch.kind;
  const dirOk = typeof dir === "string" && claudeCwdOk(dir) && (kind === "claude" || (kind === "codex" && /[\\/]\.codex-accounts[\\/][a-z0-9][a-z0-9-]{0,18}$/.test(dir)));
  const env = dirOk && ACCOUNT_ENV[kind] ? `${ACCOUNT_ENV[kind]}=${q(dir)} ` : "";
  if (!argv) return `cd ${q(cwd)} && ${env}claude --model ${MEDIATOR_MODEL} --effort ${MEDIATOR_EFFORT}${remote ? ` --remote-control ${q(rcName(cwd))}` : ""}`;
  const rc = remote && typeof launch.remoteFlag === "string" && /^--?[a-z][a-z-]*$/.test(launch.remoteFlag) ? ` ${launch.remoteFlag} ${q(rcName(cwd))}` : "";
  return `cd ${q(cwd)} && ${env}${argv[0]}${argv.slice(1).map((a) => ` ${q(a)}`).join("")}${rc}`;
}
// #206: the account folder a new PO session should use, from the answer of `claude-account.cjs resolve --cwd <folder>` (its stdout): the dir only when it is exactly
// <home>/.claude-accounts/<id> with a valid id (the same check as `herdr-team.sh spawn`), else null = the default account (also for a broken or failed answer).
// `base` = ".codex-accounts" for the answer of `agent-account.cjs codex resolve` (a Codex account folder, for CODEX_HOME).
const CLAUDE_ACCT_ID = /^[a-z0-9][a-z0-9-]{0,18}$/;
function claudeAcctDir(stdout, home, base = ".claude-accounts") {
  let j = null;
  try { j = JSON.parse(String(stdout ?? "")); } catch { return null; }
  const dir = j && j.ok === true && typeof j.dir === "string" ? j.dir : "";
  const h = String(home ?? "").replace(/[\\/]+$/, "");
  if (!dir || !h || !claudeCwdOk(dir)) return null;
  for (const sep of ["/", "\\"]) {
    const root = `${h}${sep}${base}${sep}`;
    if (dir.startsWith(root) && CLAUDE_ACCT_ID.test(dir.slice(root.length))) return dir;
  }
  return null;
}
// The steps of the strip: Claude 종료 -> 새로 실행 -> (remote only) 원격 연결 확인 -> 코디네이터 시작. `n` done, `fail` = step n failed. Same shape as restartSteps.
// `unsure` (remote only): the run went on, but the remote step could not be confirmed (it shows as failed although the later step ran).
function restartClaudeSteps(n = 0, fail = false, remote = false, unsure = false, label = "Claude") {
  const labels = remote ? [`${label} 종료`, "새로 실행", "원격 연결 확인", "코디네이터 시작"] : [`${label} 종료`, "새로 실행", "코디네이터 시작"];
  const k = Math.max(0, Math.min(labels.length, Number(n) || 0));
  return labels.map((label, i) => ({ label, state: remote && unsure && i === 2 ? "fail" : i < k ? "done" : i === k ? (fail ? "fail" : "active") : "todo" }));
}
// The result of one `hc send` to the SHELL (no agent there): exit code 0 and no `error` means the line was typed and run (it prints started:false or null here, so
// restartSendResult, which wants started:true, does not fit). `detail` goes to diag.log.
function shellSendResult(r) {
  const code = r && Number.isFinite(Number(r.code)) ? Number(r.code) : -1;
  const out = String(r?.stdout ?? "").trim(), err = String(r?.stderr ?? "").trim();
  let j = null;
  try { j = JSON.parse(out); } catch {}
  const detail = `code ${code}; stdout ${cutHead(out, 160)}; stderr ${cutHead(err, 160)}`.replace(/\s+/g, " ");
  if (code === 0 && j && typeof j === "object" && !j.error) return { ok: true, why: "", detail };
  const why = j?.error?.message ? `터미널이 받지 않았습니다(${cutHead(String(j.error.message), 80)})` : `hc send가 실패했습니다(종료 코드 ${code})`;
  return { ok: false, why, detail };
}
// chat:end
// Codex opens its skill list on a "$name" line and the Enter of `hc send` only picks the skill: the line stays in the box (exit 0, started not true, no error).
function skillLineHeld(text, r) {
  if (!/^\$[A-Za-z][\w:-]*/.test(String(text ?? "")) || Number(r?.code) !== 0) return false;
  let j = null;
  try { j = JSON.parse(String(r?.stdout ?? "").trim()); } catch { return false; }
  return Boolean(j && typeof j === "object" && j.started !== true && !j.error);
}
const TERM_FULL_W = 0.98, TERM_FULL_H = 0.96; // 터미널 모드: the window covers the chat screen
// #324 (copy of inbox.cjs remoteActPick): which phone ops the desk runs now: those newer than its mark (an op older than staleMs is answered as too old instead). mark null = the desk never took any:
// it starts at the newest op and runs none (an op sent while no desk of this version ran is not run hours later). Pure.
function remoteActPick(ops, mark, now, staleMs = 5 * 60 * 1000) {
  const list = Array.isArray(ops) ? ops : [];
  const top = list.length ? list[list.length - 1].ms : 0;
  if (mark === null || mark === undefined || !Number.isFinite(Number(mark))) return { mark: top, run: [], stale: [] };
  const fresh = list.filter((o) => o.ms > Number(mark));
  return { mark: fresh.length ? fresh[fresh.length - 1].ms : Number(mark), run: fresh.filter((o) => now - o.ms <= staleMs), stale: fresh.filter((o) => now - o.ms > staleMs) };
}
// (copy of inbox.cjs phoneActTouched) whether a watch batch on the remote folder touched act.jsonl. Pure.
function phoneActTouched(paths, dir) {
  const root = String(dir ?? "").replace(/[\\/]+$/, "");
  return Array.isArray(paths) && paths.some((p) => { const s = String(p ?? "").replace(/[\\/]+$/, ""); return (root && s === root) || /(^|[\\/])act\.jsonl$/.test(s); });
}
// #251: who works on a message, by the name the "@" menu shows: the leader's Korean name (leaderName), soloWords("코디네이터") for the PO.
const workWho = (actor, term, memo) => (actor === "po" ? soloWords("코디네이터") : String(actor ?? "").startsWith("l:") ? leaderName(String(actor).slice(2), term, memo) : "");
// #251: the chip: "⚙️ <name> 작업 중", two names at most ("외 n명" for the rest), plain "⚙️ 작업 중" when no name is known. Pure.
function workChipText(whos) {
  const n = [...new Set((whos ?? []).map((x) => String(x ?? "").trim()).filter(Boolean))];
  const names = n.length > 2 ? `${n.slice(0, 2).join(", ")} 외 ${n.length - 2}명` : n.join(", ");
  return names ? `🔄 ${names} 진행 중` : "🔄 진행 중";
}
// #255: what made the inbox redraw. Every redraw request this view makes carries a short reason; render() counts the reason of the request that
// started it ("external" when this view asked for none: another mod's setShared, a host change), and pinTick writes one diag line per WHY_MS.
const WHY_MS = 10000, SHARED_NOTE_MS = 800, INPUT_WHY_MS = 600;
function whyCount(m, why) { const k = String(why || "?"); m[k] = (m[k] || 0) + 1; return m; }
// "redraws 10s: 12 (steps=7 subs=2 lag=1 external=2)", most first; "" when nothing was counted. Pure.
function whySummary(m, secs = WHY_MS / 1000) {
  const e = Object.entries(m ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return e.length ? `redraws ${secs}s: ${e.reduce((s, [, n]) => s + n, 0)} (${e.map(([k, n]) => `${k}=${n}`).join(" ")})` : "";
}
// #255: the shared keys this mod wrote lately ({key, at}, newest last): a setShared re-renders every mod, so the "render cut off" line names them.
const SHARED_LOG = [];
// #313: counts every shared write this mod makes or queues (putShared, lateWant): a view() kept from before a write is not reused (viewFresh).
let SHARED_EPOCH = 0;
const VIEW_REUSE_MS = 2000; // #313: the oldest view() viewFresh hands out again (a held "ghost" pick and age-based archiving move with the clock)
function putShared(key, value) {
  SHARED_EPOCH++;
  SH.m.delete(key); // #267: the draw's copy of this key is old now
  SHARED_LOG.push({ key, at: Date.now() });
  if (SHARED_LOG.length > 40) SHARED_LOG.splice(0, SHARED_LOG.length - 40);
  return setShared(key, value);
}
// #267: one draw read the same shared keys ~35 times (leader.names ~24, inbox.chat 3, inbox.threadseen 2), and in the app every read copies the
// stored value out of the host (inbox.chat ~50 KB, inbox.threadseen ~30 KB): the node tests make it free, but there the cold draw after a load ran
// past Herdr's ~50 ms cut ("This view could not be re-rendered"). So while render runs each key is read once and kept (SH.m); a write
// (putShared) drops its key, and a draw the host cut off (render never reached its end) stops serving its copies after SH_MAX_MS.
// Only reads go through it: a read-modify-write (put after get) still reads the host.
const SH_MAX_MS = 250;
const SH = { on: false, at: 0, m: new Map(), n: 0, ms: 0 };
const shStart = (now = Date.now()) => { SH.on = true; SH.at = now; SH.m = new Map(); SH.n = 0; SH.ms = 0; };
const shEnd = () => { SH.on = false; SH.m = new Map(); };
function sharedNow(key) {
  if (!SH.on || Date.now() - SH.at > SH_MAX_MS) return shared(key);
  if (SH.m.has(key)) return SH.m.get(key);
  const t = Date.now();
  let v;
  try { v = shared(key); } finally { SH.n++; SH.ms += Date.now() - t; }
  SH.m.set(key, v);
  return v;
}
// The keys written from `from` to `from + ms`, each once. Pure.
const sharedSince = (log, from, ms = SHARED_NOTE_MS) => [...new Set((log ?? []).filter((x) => x.at >= from && x.at <= from + ms).map((x) => x.key))];
// #255: the ahead/behind cache key: one entry per folder and branch, so two spaces on one folder never evict each other.
const spGitKey = (folder, branch) => `${folder}\n${branch}`;
// #255: a shared write a draw wants is queued, never done inside view(): a setShared there re-renders every mod while this draw is still laid out.
// #312: the open-card map with `k` flipped, newest `max` kept. A new object; the input is not changed. Pure.
function openToggled(cur, k, max) {
  const out = { ...(cur ?? {}) };
  if (out[k]) delete out[k]; else out[k] = 1;
  const keys = Object.keys(out);
  for (const old of keys.slice(0, Math.max(0, keys.length - max))) delete out[old];
  return out;
}
// q: Map key -> {v, mode, base} | {mode: "obj", seed, patch}. "set" (a scalar): the last value wins, and only while the key still holds `base`, its shared
// value when queued (a write made since, a click picking a room, wins); "seed": an object patch merged per subkey that only fills subkeys the shared
// value lacks; "patch": an object patch whose subkeys win over the shared value's (a thread marked read, "now").
// #320: is the shared value `a` still `b`? By content for objects: in the app every shared read is a new copy, so `===` called an object key (inbox.expanded)
// changed after its first write, and each 펼치기 click after it was dropped. Small values only (the open-card map, scalars). Pure.
function lateSame(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}
function lateSet(q, key, v, mode = "set", base = undefined) {
  if (mode !== "seed" && mode !== "patch") { q.set(key, { v, mode, base }); return q; }
  const cur = q.get(key)?.mode === "obj" ? q.get(key) : { mode: "obj", seed: {}, patch: {} };
  if (mode === "seed") cur.seed = { ...v, ...cur.seed };
  else cur.patch = { ...cur.patch, ...v };
  q.set(key, cur);
  return q;
}
// What `key` reads as with the queue over its shared value `cur`, so later reads (same draw, next draws) see the intended value. Pure.
function lateRead(q, key, cur) {
  const p = q?.get(key);
  if (!p) return cur;
  return p.mode === "obj" ? { ...p.seed, ...(cur ?? {}), ...p.patch } : lateSame(cur, p.base) ? p.v : cur;
}
// Writes each queued value whose shared value differs (a seed: only when it adds a subkey; a patch: only when a subkey changes; a set: only while
// the key still holds its base) and empties the queue. -> the keys written.
function lateFlush(q, read, write) {
  const done = [];
  for (const [key, p] of q) {
    const cur = read(key);
    const skip = p.mode === "obj"
      ? Object.keys(p.seed).every((k) => cur?.[k] !== undefined) && Object.keys(p.patch).every((k) => cur?.[k] === p.patch[k])
      : !lateSame(cur, p.base) || lateSame(cur, p.v);
    if (!skip) { try { write(key, lateRead(q, key, cur)); done.push(key); } catch {} }
  }
  q.clear();
  return done;
}
// #226: the collector prints a short form (inbox.cjs wire): this puts back, in place, what it left out. Only a missing field is filled, so data in
// the full form (collect(), the tests) passes unchanged.
function fillItem(it) {
  if (!it || typeof it !== "object") return it;
  const body = String(it.body ?? "");
  if (!Array.isArray(it.parts)) it.parts = body ? [{ t: "prose", md: body }] : [];
  for (const p of it.parts) if (p?.t === "code" && p.html == null) p.html = escHtml(p.text ?? "");
  it.linkHtml ??= it.link ? `<a href="${escHtml(it.link)}">${escHtml(it.linkLabel ?? "")}</a>` : "";
  it.headHtml ??= escHtml(it.head || it.lead || it.title || "");
  it.leadHtml ??= escHtml(it.lead ?? "");
  return it;
}
function fillWire(d) {
  for (const s of Array.isArray(d?.leaders) ? d.leaders : []) {
    if (!s || typeof s !== "object") continue;
    const items = Array.isArray(s.items) ? s.items : (s.items = []);
    items.forEach(fillItem);
    for (const k of ["open", "ask"]) {
      const at = s[`${k}At`];
      if (s[k] == null && Number.isInteger(at) && items[at]) s[k] = items[at];
      else fillItem(s[k]);
      s[k] ??= null;
    }
    if (s.last === undefined) s.last = items[0] ?? null;
  }
  return d;
}
// #226: a load whose answer is not whole JSON (a cut stdout) keeps the data it had: true when there is data to keep.
const LOAD_SOFT = "새 내용을 읽지 못해 마지막 내용을 보여 줍니다.";
// #226: does the person's newest message in a thread (th.mine) still wait for a visible reply? Only folded raw lines (isRaw) or nothing came after it.
// -> {quiet, raw (how many raw lines), names (whom it went to: its @targets, the hub's forwards, the agents holding it, the raw lines' leaders; not the
// 코디네이터), fwd (the hub forwarded it)}. A "lead" thread (no message of the person) is never quiet.
function paneQuiet(th) {
  const none = { quiet: false, raw: 0, names: [], fwd: false };
  const items = th?.items ?? [];
  const mine = th?.mine === undefined ? (th?.kind === "m" ? th.root : null) : th.mine;
  const mi = mine ? items.indexOf(mine) : -1;
  if (mi < 0) return none;
  const after = items.slice(mi + 1).filter((e) => e && e.who !== "me" && !(e.wait && String(e.key).startsWith("w|")));
  if (after.some((e) => !isRaw(e))) return none;
  const fwd = Array.isArray(mine.fwd) ? mine.fwd.map((x) => x?.to).filter(Boolean) : [];
  const names = [mine.to, ...(Array.isArray(mine.tos) ? mine.tos : []), ...fwd, ...(th.holds ?? []), ...after.map(entryLeader)].filter((x) => x && x !== "po").map(String);
  return { quiet: true, raw: after.length, names: [...new Set(names)], fwd: fwd.length > 0 };
}
const keepOnBadLoad = (data) => Boolean(data && Array.isArray(data.leaders));
// #219-nav:begin
// Channels (#219): a channel is a named place with an optional Herdr space and an optional PO (its room; the leaders of that PO are its agents). The list lives in
// <inbox dir>/channels.json (docs/inbox-contract.md §14). Pure rules only: no file and no terminal is read here. This block is copied verbatim between the markers into
// inbox/main.js (the mods cannot require a .cjs file); a test keeps the two copies identical.
const CHANNEL_NAME_MAX = 40;
// A channel name: trimmed and cut at CHANNEL_NAME_MAX code points (a surrogate pair is never split; createChannel counts the same way).
const channelName = (s) => [...String(s ?? "").trim()].slice(0, CHANNEL_NAME_MAX).join("");
// A channel description (optional, one line): whitespace runs become one space, trimmed and cut at CHANNEL_DESC_MAX code points.
const CHANNEL_DESC_MAX = 200;
const channelDesc = (s) => [...String(s ?? "").replace(/\s+/g, " ").trim()].slice(0, CHANNEL_DESC_MAX).join("");
// The channels of a parsed channels.json ({v:1, channels:[...]} or the bare array): only well-formed records, de-duplicated by id. A broken value is no channels.
// Fields this code does not know stay on the record (a rewrite must not drop what a newer desk wrote).
function cleanChannels(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.channels) ? raw.channels : [];
  const out = [];
  for (const c of list) {
    const id = typeof c?.id === "string" ? c.id.trim() : "";
    const name = typeof c?.name === "string" ? channelName(c.name) : "";
    if (!id || !name || out.some((x) => x.id === id)) continue;
    const { desc, archived, deleted, ...rest } = c;
    const d = typeof desc === "string" ? channelDesc(desc) : "";
    // desc (optional text), archived (a channel with no PO put in the 보관함) and deleted (a tombstone of a PO channel, kept so migration does not bring it back) are written only when set.
    out.push({ ...rest, id, name, space: typeof c.space === "string" && c.space ? c.space : null, po: typeof c.po === "string" && c.po ? c.po : null, created: typeof c.created === "string" ? c.created : "",
      ...(d ? { desc: d } : {}), ...(archived === true ? { archived: true } : {}), ...(deleted === true ? { deleted: true } : {}) });
  }
  return out;
}
// Adds one channel per PO room that has none yet (`rooms` [{id, name, space}]; a channel has the room when its id or its po is the room's id). The array itself comes
// back when nothing was added (callers compare by identity). Idempotent: two desks migrating the same file converge.
function migrateChannels(channels, rooms, now = Date.now()) {
  const list = cleanChannels(channels);
  const next = list.slice();
  for (const r of rooms ?? []) {
    const id = typeof r?.id === "string" ? r.id.trim() : "";
    if (!id || next.some((c) => c.id === id || c.po === id)) continue;
    next.push({ id, name: channelName(r.name) || channelName(id), space: typeof r.space === "string" && r.space ? r.space : null, po: id, created: new Date(Number(now) || Date.now()).toISOString() });
  }
  return next.length === list.length ? channels : next;
}
// A new channel: {channels: <the list with it>, channel} or {error} (a Korean reason). The name is trimmed, 1..CHANNEL_NAME_MAX chars, unique ignoring case; it only
// names a place: no PO and no space is started (`po` is null until something is attached).
function createChannel(channels, { name, space, account } = {}, now = Date.now()) {
  const list = cleanChannels(channels);
  const nm = String(name ?? "").trim();
  if (!nm) return { error: "채널 이름을 입력하세요." };
  if ([...nm].length > CHANNEL_NAME_MAX) return { error: `채널 이름은 ${CHANNEL_NAME_MAX}자 이하여야 합니다.` };
  if (list.some((c) => !c.deleted && c.name.toLowerCase() === nm.toLowerCase())) return { error: "같은 이름의 채널이 이미 있습니다." };
  let id = "";
  do { id = `ch-${Number(now).toString(36).slice(-5)}${Math.random().toString(36).slice(2, 6)}`; } while (list.some((c) => c.id === id));
  const channel = { id, name: nm, space: typeof space === "string" && space ? space : null, po: null, created: new Date(Number(now) || Date.now()).toISOString(),
    ...(typeof account === "string" && /^[a-z0-9][a-z0-9-]{0,18}$/.test(account) ? { account } : {}) }; // account: the Claude account its coordinator starts on ("default" or an id)
  return { channels: [...list, channel], channel };
}
// The channel a leader reports into: the one whose po is the leader's PO (never inferred from the space).
const channelOfLeader = (channels, leaderPo) => (leaderPo ? (channels ?? []).find((c) => c.po === leaderPo) ?? null : null);
// #260: `lines` = the person's lines (the desk's records): a wait whose report they already answered is shown as not waiting (waitAnswered), as in the timeline.
const waitOf = (t, s, lines) => { const w = leaderWait(t), it = s?.ask ?? s?.open; return w && it && waitAnswered(t.name, it.ms, lines) ? "" : w; };
// The live leaders of a channel for the Agents panel: [{id (hc name), label, address, waiting ("decision"|"verify"|""), working, title (its latest report), ms}], waiting first.
// `sums` = the collector's leaders (summaries), `memo` = the remembered names. A channel with no PO has none.
function channelLeaders(channel, terms, sums, memo, lines = null) {
  if (!channel?.po) return [];
  const out = [];
  for (const t of terms ?? []) {
    if (!isAgentName(t?.name)) continue;
    const s = (sums ?? []).find((l) => l.leader === t.name) ?? (sums ?? []).find((l) => t.address && l.terminal === t.address);
    if (leaderOwner(terms, t.name, t.address, s?.po, s?.channel) !== channel.po) continue;
    const rep = (s?.items ?? []).find((it) => it.kind !== "answered" && it.kind !== "say");
    out.push({ id: t.name, label: leaderName(t.name, t, memo), address: t.address, waiting: waitOf(t, s, lines), working: isWorking(t), title: rep?.title ?? "", ms: Number(rep?.ms) || 0 });
  }
  return out.sort((a, b) => (b.waiting ? 1 : 0) - (a.waiting ? 1 : 0) || a.label.localeCompare(b.label));
}
// Every channel's items in one list, newest first: [{...timeline entry, channel: <channel id>, key: "<channel id>|<key>"}]. `leaders` = [{s, owner}] and `poData` = {po: lines}
// as view() builds them, `mine` the desk's own lines. A channel with no PO has none; session dividers and waiting placeholders are left out. At most `max`.
function inboxAll(channels, leaders, poData, mine, now = 0, max = 100) {
  const out = [];
  for (const c of channels ?? []) {
    if (!c?.po) continue;
    for (const e of timeline(c.po, leaders, poData?.[c.po] ?? [], mine, [], now)) {
      if (e.who === "sep" || e.wait) continue;
      out.push({ ...e, channel: c.id, key: `${c.id}|${e.key}` });
    }
  }
  return out.map((e, i) => ({ e, i })).sort((a, b) => b.e.ms - a.e.ms || a.i - b.i).slice(0, max).map((x) => x.e);
}
// A channel whose space is not among the live spaces (`liveIds` = the ids read from the host, null = could not read: then nothing is called missing).
const spaceMissing = (channel, liveIds) => Boolean(channel?.space) && Array.isArray(liveIds) && !liveIds.includes(channel.space);
// The space id a PO terminal runs in (its `herdr.space` label), "" when unknown.
const poSpaceId = (terms, id) => String((terms ?? []).find((t) => id && poId(t) === id)?.labels?.["herdr.space"] ?? "");
// The rows of the channel list: the channels, plus a plain row for every live room (`rooms` = the view's tabs) no channel has yet (a room whose migration is not written
// yet, or "코디네이터 모름"), so no room is ever hidden. A room in the 보관함 has no row, and neither has a channel whose PO it is (it shows under 보관함 only).
// `gone` = room ids of deleted channels (deletedRooms): they get no plain row either. A channel with no PO that sits in the 보관함 has no row.
function channelRows(channels, rooms, gone = []) {
  const hidden = new Set((rooms ?? []).filter((r) => r?.archived).map((r) => r.id));
  const out = (channels ?? []).filter((c) => !(c.po && hidden.has(c.po)) && !(c.archived && !c.po));
  for (const r of rooms ?? []) {
    if (!r?.id || r.archived || gone.includes(r.id) || out.some((c) => c.id === r.id || c.po === r.id)) continue;
    out.push({ id: r.id, name: channelName(r.label || r.id), space: null, po: r.id, created: "", virtual: true });
  }
  return out;
}
// The channel on screen: the one navigated to while it has no PO or its PO is the room on screen (`pick`); else the channel of that room; else the navigated one.
function selectedChannel(rows, navChannel, pick) {
  const nav = (rows ?? []).find((c) => c.id === navChannel) ?? null;
  if (nav && (!nav.po || nav.po === pick)) return nav;
  return (rows ?? []).find((c) => c.po && c.po === pick) ?? nav ?? (rows ?? [])[0] ?? null;
}
// What a channel row shows: the unread count, the waiting leaders, a blocked PO and an off one, read from the room (`tabs`) of its PO.
function channelStat(channel, tabs) {
  const tab = channel?.po ? (tabs ?? []).find((x) => x.id === channel.po) : null;
  return { unread: tab?.unread ?? 0, n: tab?.n ?? 0, blocked: Boolean(tab?.blocked), off: Boolean(tab?.off), live: Boolean(tab) && !tab.off, remote: Boolean(tab?.remote) };
}
// One channel per po (the first record of it); channels without a po are all kept, in order.
function dedupeChannels(channels) {
  const pos = new Set();
  return (channels ?? []).filter((c) => !c.po || (!pos.has(c.po) && pos.add(c.po)));
}
// The channels to show: the ones not deleted (a tombstone stays in the file, see updateChannel).
const liveChannels = (channels) => (channels ?? []).filter((c) => !c?.deleted);
// The room ids a deleted channel keeps hidden: its own PO id, also while that PO runs again (#391); never another room of its folder.
// The archived rooms the 보관함 shows: not one whose channel was deleted (its tombstone hides the room, as deletedRooms does for the live list).
// Channel rows grouped by the Claude account their coordinator uses: [{label, rows}] in the accounts' order (기본 계정 first, unknown labels last), only groups with
// a channel. null with fewer than two accounts, so the list stays flat. acctOf(row) -> label or null; null goes to the account new sessions use (selected, else the first).
function acctGroups(rows, acctOf, accounts) {
  if (!Array.isArray(accounts) || accounts.length < 2) return null;
  const order = accounts.map((a) => a.label);
  const fallback = (accounts.find((a) => a.selected) ?? accounts[0]).label;
  const by = new Map();
  for (const x of rows ?? []) { const l = acctOf(x) || fallback; if (!by.has(l)) by.set(l, []); by.get(l).push(x); }
  const rank = (l) => { const i = order.indexOf(l); return i < 0 ? order.length : i; };
  return [...by.keys()].sort((a, b) => rank(a) - rank(b)).map((label) => ({ label, rows: by.get(label) }));
}
function keptRooms(tabs, channels) {
  const gone = new Set(deletedRooms(channels));
  return (tabs ?? []).filter((x) => x?.archived && !gone.has(x.id));
}
const deletedRooms = (channels) => (channels ?? []).filter((c) => c?.deleted && c.po).map((c) => c.po);
// Edit one channel of the list: `patch` {name?, desc?, deleted?, archived?, po?} -> {channels, channel, removed?} or {error} (a Korean reason). The name follows createChannel's rules
// (trimmed, 1..CHANNEL_NAME_MAX, unique ignoring case among the channels not deleted, not counting itself); desc is cut by nothing, it must fit CHANNEL_DESC_MAX (empty clears it).
// deleted: a channel with no PO is removed (nothing recreates it); one with a PO stays as a tombstone ({deleted: true}) so the migration does not add it again, and so does every
// other record of the same po, so a twin does not show up in its place. Saving an edit on a tombstone brings it back. `seed` {name, po, space} is the room a plain row
// stands for: when `id` is not in the file the record of that room is found by its po (a live one first, a tombstone too), and only when there is none is one made
// (id = po). So one room never gets a second record.
function updateChannel(channels, id, patch = {}, seed = null, now = Date.now()) {
  const list = cleanChannels(channels);
  let i = list.findIndex((c) => c.id === id);
  if (i < 0) {
    const po = typeof seed?.po === "string" ? seed.po.trim() : "";
    if (!po) return { error: "채널을 찾지 못했습니다." };
    const same = (c) => c.po === po;
    i = list.findIndex((c) => same(c) && !c.deleted);
    if (i < 0) i = list.findIndex(same);
    if (i < 0) i = list.findIndex((c) => c.id === po);
    if (i < 0) {
      if (po !== id) return { error: "채널을 찾지 못했습니다." };
      list.push({ id, name: channelName(seed.name) || channelName(id), space: typeof seed.space === "string" && seed.space ? seed.space : null, po, created: new Date(Number(now) || Date.now()).toISOString() });
      i = list.length - 1;
    }
  }
  const next = { ...list[i] };
  if (patch.name !== undefined || patch.desc !== undefined) delete next.deleted;
  if (patch.name !== undefined) {
    const nm = String(patch.name ?? "").trim();
    if (!nm) return { error: "채널 이름을 입력하세요." };
    if ([...nm].length > CHANNEL_NAME_MAX) return { error: `채널 이름은 ${CHANNEL_NAME_MAX}자 이하여야 합니다.` };
    if (list.some((c, j) => j !== i && !c.deleted && c.name.toLowerCase() === nm.toLowerCase())) return { error: "같은 이름의 채널이 이미 있습니다." };
    next.name = nm;
  }
  if (patch.desc !== undefined) {
    const d = String(patch.desc ?? "").replace(/\s+/g, " ").trim();
    if ([...d].length > CHANNEL_DESC_MAX) return { error: `채널 설명은 ${CHANNEL_DESC_MAX}자 이하여야 합니다.` };
    if (d) next.desc = d; else delete next.desc;
  }
  if (patch.archived !== undefined) { if (patch.archived) next.archived = true; else delete next.archived; }
  if (patch.space !== undefined) { const sp = typeof patch.space === "string" ? patch.space.trim() : ""; if (sp && !/^[A-Za-z0-9._:-]{1,80}$/.test(sp)) return { error: "스페이스 id가 올바르지 않습니다." }; next.space = sp || null; } // connects the channel to a space (null: none)
  if (patch.po !== undefined) {
    // #287: binds a started mediator (PO id) to a channel that has none. Once, never over another PO, never to an id another channel uses; the same id again is a no-op.
    const po = cleanPoId(patch.po);
    if (!po) return { error: "코디네이터 이름이 올바르지 않습니다." };
    if (next.deleted || next.archived) return { error: "지웠거나 보관한 채널에는 코디네이터를 연결할 수 없습니다." };
    if (next.po && next.po !== po) return { error: "이 채널에는 이미 다른 코디네이터가 연결돼 있습니다." };
    // #287: the same po again (a mediator started again for its channel) changes nothing and is not checked against the others
    if (next.po !== po && list.some((c, j) => j !== i && (c.id === po || c.po === po))) return { error: "다른 채널이 쓰는 코디네이터 이름입니다." };
    next.po = po;
  }
  if (patch.deleted === true) {
    if (!next.po) return { channels: list.filter((_, j) => j !== i), channel: next, removed: true };
    next.deleted = true;
    return { channels: list.map((c, j) => (j === i ? next : c.po === next.po ? { ...c, deleted: true } : c)), channel: next };
  }
  return { channels: list.map((c, j) => (j === i ? next : c)), channel: next };
}
// The entries of a channel's right-click menu: [{id: "edit"|"archive"|"restore"|"delete", label, disabled?}]. `o.live` = its PO runs (it cannot be deleted: its reports must stay
// visible), `o.canArchive` = its PO room may go to the 보관함 (the room's own rule: only an off room). A channel with no PO can always be put in the 보관함.
function channelMenuItems(channel, o = {}) {
  if (!channel) return [];
  const out = [{ id: "edit", label: "편집" }];
  if (channel.archived) out.push({ id: "restore", label: "꺼내기" });
  else if (!channel.po || o.canArchive) out.push({ id: "archive", label: "보관" });
  out.push(o.live ? { id: "delete", label: "삭제", disabled: "실행 중인 코디네이터가 연결돼 있어 지울 수 없습니다. 코디네이터를 끝낸 뒤 지우세요", hint: "코디네이터를 끈 뒤 삭제할 수 있습니다" } : { id: "delete", label: "삭제" });
  return out;
}
// The name a room (= the PO id `po`) shows wherever it names the channel (room header, room lists, thread head): the name of the channel whose po is that room
// (`channels` with deleted ones left out, as chans() gives them), else `fallback` (the PO label, as before channels).
const channelTitle = (channels, po, fallback = "") => (po && (channels ?? []).find((c) => c?.po === po)?.name) || fallback;
// #287: start a mediator (PO) for a channel that has none. The pure parts: which PO id it gets, the name and `hc run` arguments of its terminal, the answer of `hc run`, and why the
// button is not offered. The id is the channel's own id when that is a valid PO id nobody else uses, else a safe unique one; a live terminal of the same channel (label `channel`)
// is continued instead of started twice (a retry after a failed start), so orphan terminals do not pile up. A channel that already has a po whose mediator is not running
// (never came up, or its terminal was renamed away) keeps that id: the button starts it again under the same po, and the binding is a no-op.
const MED_NAME_MAX = 32; // hc run --name: 1-32 chars of a-z0-9-_
const MED_ID_MAX = 40; // the default PO id pattern (hubId); cleanPoId has the last word
const medCut = (s, n) => String(s).slice(0, n).replace(/-+$/, "");
const medSlug = (s) => medCut(String(s ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+/, ""), MED_ID_MAX) || "mediator";
// {id, reuse}: reuse = the address of a live PO terminal to continue ("" = start a new one). `terms` = the live terminals [{address, name, labels}].
function mediatorPlan({ ch, channels = [], terms = [] } = {}) {
  const others = (channels ?? []).filter((c) => c && c.id !== ch?.id);
  const used = (id) => others.some((c) => c.id === id || c.po === id);
  const live = [];
  for (const t of terms ?? []) { const po = poId(t); if (po) live.push({ po, address: String(t.address ?? ""), channel: String(t?.labels?.channel ?? "").trim() }); }
  if (cleanPoId(ch?.po)) { // a terminal under that po (its Claude gone), else one labelled with this channel whose po no other channel uses (the label watch renames it back)
    const own = live.find((x) => x.po === ch.po) ?? live.find((x) => x.channel === ch.id && !used(x.po));
    return { id: ch.po, reuse: own?.address ?? "" };
  }
  const mine = live.find((x) => x.channel === ch?.id && !used(x.po)) ?? live.find((x) => !x.channel && x.po === ch?.id && !used(x.po));
  if (mine) return { id: mine.po, reuse: mine.address };
  const taken = (id) => used(id) || live.some((x) => x.po === id);
  const base = cleanPoId(ch?.id) ? ch.id : medSlug(ch?.id);
  let id = base;
  for (let n = 2; (taken(id) || !cleanPoId(id)) && n < 1000; n++) id = `${medCut(base, MED_ID_MAX - String(n).length - 1)}-${n}`;
  return { id, reuse: "" };
}
// The terminal name of a mediator: coord-<channel name, else id> cut to 32, with a number when a live terminal has it (names are unique among the live ones).
function mediatorName(id, terms = [], channelName = "") {
  const names = new Set((terms ?? []).map((t) => String(t?.name ?? "")));
  const slug = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  const base = `coord-${slug(channelName) || slug(id)}`;
  let name = medCut(base, MED_NAME_MAX);
  for (let n = 2; names.has(name) && n < 1000; n++) name = `${medCut(base, MED_NAME_MAX - String(n).length - 1)}-${n}`;
  return name;
}
// The `hc run` arguments: no argv, so it is the machine's own shell (Claude is typed into it afterwards); --keep lets the restart of Claude work in it.
const mediatorRunArgs = ({ name, cwd, id, space, channelId }) => ["run", "--bg", "--json", "--no-parent", "--keep", "--name", name, "--cwd", cwd,
  "--label", `${NAMES.labelRole}=${NAMES.hubRole}`, "--label", `${NAMES.hubIdLabel}=${id}`, ...(space ? ["--label", `herdr.space=${space}`] : []), "--label", `channel=${channelId}`];
// The stdout of `hc run --json` -> {address} | {error} (a short Korean reason).
function mediatorRunResult(stdout) {
  let j = null;
  try { j = JSON.parse(String(stdout ?? "").trim()); } catch {}
  if (!j || typeof j !== "object") return { error: "hc의 결과를 읽지 못했습니다" };
  if (typeof j.address !== "string" || !j.address) return { error: "hc의 결과에 터미널 주소가 없습니다" };
  return { address: j.address };
}
// Why the 코디네이터 켜기 button is not offered ("" = it is): `running` = a start of this channel is under way, `cwd` = the folder of the channel's space ("" = unknown),
// `live` = the channel's po has a running mediator (a channel with a po and none running gets the button too).
function mediatorBlock({ ch, running = false, cwd = "", live = true } = {}) {
  if (!ch) return "채널을 고르세요.";
  if (ch.deleted) return "지운 채널입니다.";
  if (ch.archived) return "보관함에 있는 채널입니다. 꺼낸 뒤에 켜세요.";
  if (ch.po && live) return "이미 코디네이터가 연결돼 있습니다.";
  if (running) return "코디네이터를 켜는 중입니다.";
  if (!cwd) return "이 채널의 공간 폴더를 찾지 못했습니다. 채널을 공간에 연결한 뒤에 켜세요.";
  return "";
}
// #287: after /PO the new mediator's labels are watched for a while: the /PO skill may rename the terminal's po (e.g. to the folder name), which cuts it off from its
// channel (and can look like another channel's mediator). Each read puts the planned labels back at once; one plain line then tells the mediator its id.
const MED_WATCH_MS = 90000; // the longest watch after /PO
const MED_WATCH_MIN_MS = 15000; // the shortest one when Claude was not seen working (its status may lag)
const MED_WATCH_QUIET = 6; // reads in a row with the right labels and Claude idle that end the watch early
const MED_NOTE_TRIES = 3; // sends of the line that may fail before it is dropped
// The labels of an `hc get <t> --json` result ({code, stdout}), or null when unreadable.
function mediatorLabels(r) {
  if (!r || Number(r.code) !== 0) return null;
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return null; }
  const l = j?.labels;
  return l && typeof l === "object" && !Array.isArray(l) ? l : null;
}
// The "key=value" labels to set again so the terminal is the mediator `id` of channel `channelId` (role, po, channel); [] when they are right or could not be read.
function mediatorLabelFix({ id, channelId, labels } = {}) {
  if (!labels || typeof labels !== "object" || !cleanPoId(id)) return [];
  const want = [[NAMES.labelRole, NAMES.hubRole], [NAMES.hubIdLabel, id], ["channel", String(channelId ?? "")]];
  return want.filter(([k, v]) => v && String(labels[k] ?? "").trim() !== v).map(([k, v]) => `${k}=${v}`);
}
// The `hc label` arguments that set them.
const mediatorLabelArgs = (address, set) => ["label", String(address ?? ""), ...(set ?? [])];
// The one line the mediator gets after its label was put back (plain text, no reply asked).
const mediatorKeepLine = ({ id, name }) => `Inbox note: your mediator id is po=${id} for the inbox channel "${String(name ?? "").replace(/\s+/g, " ").trim()}". `
  + `Your po label was changed and has been put back to po=${id}. Keep it and do not relabel this terminal. No reply needed.`;
// One read of the watch. `st` = the state so far (null at the start), `term` = restartClaudeTerm of the read (null = unreadable), `labels` = mediatorLabels of it.
// -> {st, fix (labels to set now), note (send the line now), done ("" | "time" | "gone" | "quiet")}. The line waits until the labels are right and Claude is idle.
function mediatorWatchStep(st, { term = null, labels = null, id, channelId, now = Date.now() } = {}) {
  const s = { t0: now, since: now, saw: false, quiet: 0, pending: false, sent: false, fixes: 0, noteFails: 0, ...(st ?? {}) };
  const out = (o) => ({ st: s, fix: [], note: false, done: "", ...o });
  if (now - s.t0 >= MED_WATCH_MS) return out({ done: "time" });
  if (term && !term.live) return out({ done: "gone" });
  if (term?.status === "working") s.saw = true;
  const fix = mediatorLabelFix({ id, channelId, labels });
  if (fix.length) { s.fixes++; s.quiet = 0; if (!s.sent) s.pending = true; return out({ fix }); }
  const busy = !term || !term.pid || term.status === "working" || term.status === "blocked";
  if (!labels || busy) { s.quiet = 0; return out({}); }
  if (s.pending) return out({ note: true });
  s.quiet++;
  if (s.quiet >= MED_WATCH_QUIET && (s.saw || now - s.since >= MED_WATCH_MIN_MS)) return out({ done: "quiet" });
  return out({});
}
// The state after a send of the line: sent -> the quiet count starts again (Claude answers it); failed -> tried again, dropped after MED_NOTE_TRIES.
function mediatorNoteAfter(st, ok, now = Date.now()) {
  const s = { ...(st ?? {}), quiet: 0 };
  if (ok) return { ...s, pending: false, sent: true, since: now, saw: false };
  const noteFails = (s.noteFails ?? 0) + 1;
  return { ...s, noteFails, pending: noteFails < MED_NOTE_TRIES };
}
// #219-nav:end
// #219-threads:begin
// A leader's thread inside a channel (= a room): its reports, the person's lines to it and the PO's lines about it (leaderEntries), oldest first.
// `chatLines` = desk chat records (the CHAT_KEY shape) that may not be in `entries` yet: one that names the leader and has no entry of its id is added as the
// person's line. `seen` = {<leader>: ms the thread was last read}. -> [{lead, items, head, reports, replies, last, unread, waiting, open}], newest activity first:
// `head` = the leader's newest report entry (null: none), `replies` = items after the first one, `last` = the newest real item (the made-up waiting entry is
// no activity), `unread` = the leader's own reports newer than `seen` (the person's lines, the PO's lines about it and the made-up waiting entry never count),
// `open` = the reports a leader still waits on (cards: they stay answerable in the channel).
function threadsOf(entries, chatLines = [], seen = {}) {
  const list = [...(entries ?? [])];
  const ids = new Set(list.filter((e) => e?.who === "me" && e.id).map((e) => e.id));
  for (const x of chatLines ?? []) {
    if (!x || (x.id && ids.has(x.id)) || !(x.to || (x.tos ?? []).length)) continue;
    list.push({ key: `me|${x.ms}|${x.text}`, who: "me", id: x.id || "", at: Number(x.at ?? x.ms) || 0, ms: Number(x.ms) || 0, ts: x.ts, text: x.text, to: x.to || "", ...(x.tos?.length ? { tos: x.tos } : {}), kind: x.kind || "chat", status: x.status || "sent" });
  }
  list.sort((a, b) => (Number(a.ms) || 0) - (Number(b.ms) || 0));
  // One pass puts each entry into the thread of every leader it belongs to (the same test as leaderEntries(list, lead), entries kept in order), instead of a
  // scan of the whole list per leader: a channel with hundreds of reports and leaders made that quadratic.
  const leads = roomLeaders(list).map((x) => x.id);
  const bucket = new Map(leads.map((l) => [l, []]));
  for (const e of list) {
    const to = new Set();
    const own = entryLeader(e);
    if (own) to.add(own);
    if (e?.who === "me") {
      if (bucket.has(e.to)) to.add(e.to);
      const tos = e.tos ?? [], fwd = e.fwd ?? [];
      if (Array.isArray(tos) && Array.isArray(fwd)) {
        for (const x of tos) if (bucket.has(x)) to.add(x);
        for (const x of fwd) if (bucket.has(x?.to)) to.add(x.to);
      } else for (const l of leads) if (tos.includes(l) || fwd.some((x) => x.to === l)) to.add(l); // not lists (old or hand-made records): the test exactly as leaderEntries makes it
    } else if (e?.who === "po") {
      if (bucket.has(e.to)) to.add(e.to);
      if (bucket.has(e.about)) to.add(e.about);
    }
    for (const l of to) bucket.get(l)?.push(e);
  }
  const out = [];
  for (const lead of leads) {
    const items = bucket.get(lead);
    const reports = items.filter((e) => entryLeader(e) === lead);
    const since = Number(seen?.[lead]) || 0;
    let last = 0;
    for (const e of items) if (!e.wait) last = Math.max(last, Number(e.ms) || 0);
    out.push({
      lead, items, reports: reports.length, replies: Math.max(0, items.length - 1), last,
      head: [...reports].reverse().find((e) => e.it && e.it.kind !== "say") ?? null, // #226: a leader's chat line is no report head
      since, // #324: the read mark the unread count is from (the thread's "새 메시지" line)
      unread: reports.filter((e) => !e.wait && (Number(e.ms) || 0) > since).length,
      open: reports.filter((e) => e.waiting),
      waiting: reports.find((e) => e.waiting)?.waiting ?? "",
    });
  }
  return out.sort((a, b) => b.last - a.last || (a.lead < b.lead ? -1 : a.lead > b.lead ? 1 : 0));
}
// The channel timeline with each leader's reports collapsed into ONE summary row ({who: "thread", lead, thread, key, ms}) placed after the leader's newest
// report; a report the leader still waits on stays as its own entry (the card keeps its answer buttons) and the summary row sits right under it.
function threadRows(entries, threads) {
  const by = new Map((threads ?? []).map((t) => [t.lead, t]));
  const list = entries ?? [];
  const lastAt = new Map();
  list.forEach((e, i) => { const l = entryLeader(e); if (l && by.has(l)) lastAt.set(l, i); });
  const out = [];
  list.forEach((e, i) => {
    const l = entryLeader(e);
    if (!l || !by.has(l)) { out.push(e); return; }
    if (e.waiting) out.push(e);
    if (lastAt.get(l) === i) out.push({ key: `th|${l}`, who: "thread", lead: l, thread: by.get(l), ms: Number(e.ms) || 0 });
  });
  return out;
}
// A memoized threadsOf() result drawn at another `now`: the made-up waiting entries (tlRetime) move to the new time and to the end of their thread.
function threadsRetime(threads, now) {
  const t = Number(now) || 0;
  const made = (e) => e.wait && String(e.key).startsWith("w|");
  return (threads ?? []).map((th) => (th.items.some((e) => made(e) && e.ms !== t)
    ? { ...th, items: th.items.filter((e) => !made(e)).concat(th.items.filter(made).map((e) => ({ ...e, ms: t }))) } : th));
}
// #226 (the thread model): the channel shows only the person's own messages; what the agents do about one attaches to it as flat replies (its thread).
// A message's thread key: its desk record id, else a short hash of its timeline key (a line typed into the hub terminal has no id).
function rootKeyOf(e) {
  if (e?.id) return String(e.id);
  const k = String(e?.key ?? "");
  let h = 5381;
  for (let i = 0; i < k.length; i++) h = ((h << 5) + h + k.charCodeAt(i)) | 0;
  return `k${(h >>> 0).toString(36)}`;
}
// An auto-forward (자동 전달): the hub's note that a leader stopped without a report. A status of the thread, never a message of its own.
const isAuto = (e) => e?.it?.kind === "auto";
// #226 (F): raw AI-to-AI traffic: a leader's line the hub received as <hc from=...> (its plain words, kind say) or an auto-forward (자동 전달). It is no
// formal report (herdr-team.sh report: start / decision / verify / done / stop / resume / other): hidden in the channel and the thread, folded into one
// muted "에이전트 간 메시지 N개" line (rawFold); never unread; it still drives the status chips (msgStatus: answered, th.auto, the working line).
const isRaw = (e) => isAuto(e) || (Boolean(e?.hc) && String(e?.who ?? "").startsWith("l:") && !hcReport(e)); // #226: a 시작 / 재개 / 멈춤 report that came only as <hc> is no raw line
// A thread's items with the raw lines folded: they leave the list and one {who: "fold", raw: true, n} entry takes the first one's place; `open` keeps
// them (in place, after that line, which then folds them again). Nothing changes when there is none.
function rawFold(items, key, open) {
  const list = items ?? [];
  const n = list.filter(isRaw).length;
  if (!n) return list;
  const out = [];
  let put = false;
  for (const e of list) {
    if (!isRaw(e)) { out.push(e); continue; }
    if (!put) { out.push({ who: "fold", raw: true, key: `raw|${key}`, n, open: Boolean(open), ms: Number(e.ms) || 0 }); put = true; }
    if (open) out.push(e);
  }
  return out;
}
// #226: the short line of a Claude Code error in an agent's last words (an auto-forward's "핵심" line, a terminal's step line), "" when none. Only the
// phrases Claude Code itself prints; a bare word "error" is not one (a leader may well write about errors).
const AGENT_ERR_RE = /(API Error\b[^\n]*|^\s*Error:[^\n]*|\brate[ _-]?limit(?:ed| reached| exceeded)?\b[^\n]*|\busage limit\b[^\n]*|\blimit reached\b[^\n]*|\boverloaded(?:_error)?\b[^\n]*|authentication_error[^\n]*|Authentication required[^\n]*|Invalid API key[^\n]*|OAuth token (?:has expired|expired|revoked)[^\n]*|Please run \/login[^\n]*|Credit balance is too low[^\n]*|Request timed out[^\n]*|Retrying in \d+[^\n]*|\bECONNRESET\b[^\n]*|\bconnection error\b[^\n]*)/im;
function agentError(text) {
  const m = AGENT_ERR_RE.exec(String(text ?? ""));
  return m ? cutHead(m[0].replace(/^[\s\-*•>]+/, "").trim(), 160) : "";
}
// #226: the room's threads by message. `entries` = the room timeline (timeline()), `chatLines` = the room's desk records (may not be in `entries` yet),
// `seen` = {<thread key>: ms read}. Each of the person's messages is a root ("m"); the agents' lines attach to the message they answer:
// - a line sent from inside a thread (`re` = the thread key) is a reply in that thread, and the agents it names answer there from now on;
// - an answer / verify / choice to a leader goes to the thread that leader last spoke in;
// - a leader's report goes to the newest message addressed to it (to, tos, the hub's forwards) before the report; a leader no message named yet that first
//   speaks after the newest @-less message (one for the 코디네이터) was routed there by the 코디네이터, so it goes to that message too, and stays there;
// - a 코디네이터 line goes to the message it answers (`ans`, #259: the person's entry the hook's reply was paired with, see timeline()), else the message it is about
//   (`about`), else the newest @-less message; the leaders it names or addresses answer there from now on;
// - a leader line with no message before it goes to a thread of its own ("lead:<name>", kind "lead"); a 코디네이터 line with none (#322: it speaks first, or
//   answers another room's 코디네이터) starts a thread of its own (kind "m", the 코디네이터 line as its root), so the person can answer it in a thread.
// Known limit: two messages to one leader before it answers: the answer goes to the second one.
// -> [{key, kind: "m" | "lead", root (the person's entry, #322: or the 코디네이터 line that started it; null for "lead"), lead, items (the root first), replies, repliers, last, unread, open, waiting,
//      head, reports, auto ({it, ms, ask, err} of an auto-forward after the last reply), err (that error line), targets, holds (agents, "po" too, answering here now)}],
// in the order of their roots. Items are the entries themselves (the same objects).
const HUB_ROUTE_MS = 30 * 60 * 1000; // #226 (F): how long after an @-less message a leader's first line still counts as routed there by the 코디네이터
// #382: a worker thread's title, the task name: its newest start line's title (the session label) unless that is the default "[name] 시작", else the start's first body line.
function workerTask(items) {
  const it = [...(items ?? [])].reverse().find((e) => e?.it?.kind === "start")?.it;
  const line = (s) => String(s ?? "").split("\n").map((l) => l.replace(/^\s*(?:[-*•>]|#{1,6})\s*/, "").replace(/\*\*/g, "").trim()).find(Boolean) ?? "";
  const title = String(it?.title ?? "").trim();
  return (title && !/^\[[^\]]*\]\s*시작$/.test(title) ? title : line(it?.body)) || "";
}
function msgThreads(entries, chatLines = [], seen = {}) {
  const list = [...(entries ?? [])];
  const ids = new Set(list.filter((e) => e?.who === "me" && e.id).map((e) => e.id));
  for (const x of chatLines ?? []) {
    if (!x || (x.id && ids.has(x.id))) continue;
    list.push({ key: `me|${x.ms}|${x.text}`, who: "me", id: x.id || "", at: Number(x.at ?? x.ms) || 0, ms: Number(x.ms) || 0, ts: x.ts, text: x.text, to: x.to || "", ...(x.tos?.length ? { tos: x.tos } : {}), kind: x.kind || "chat", ...(x.re ? { re: x.re } : {}), ...(x.rq ? { rq: String(x.rq) } : {}), status: x.status || "sent" });
  }
  const sorted = list.map((e, i) => ({ e, i })).sort((a, b) => (Number(a.e.ms) || 0) - (Number(b.e.ms) || 0) || a.i - b.i).map((x) => x.e);
  const leads = new Set(roomLeaders(sorted).map((x) => x.id));
  const byKey = new Map(), order = [];
  const openBy = new Map(); // agent ("po" = the 코디네이터) -> the thread it answers in now
  const lastRoot = new Map(); // leader -> the thread it last spoke in
  const homeOf = new Map(); // #259: entry key of the person's line -> the thread it was placed in (a 코디네이터 reply with `ans` follows it)
  const poAt = []; // #324: [{e, th}] each 코디네이터 line so far and the thread it went to (a phone reply quoting one goes there)
  const spoke = new Map(); // leader -> ms of its newest line
  const hubTaken = new Map(); // #382: 코디네이터 model: message key -> who took it (workers routed from it, "po" when the 코디네이터 answered it itself)
  const take = (key, who) => { const w = hubTaken.get(key); if (w) w.add(who); else hubTaken.set(key, new Set([who])); };
  const make = (key, kind, root, lead, ms) => { const th = { key, kind, root, lead, ms: Number(ms) || 0, items: [], targets: [] }; byKey.set(key, th); order.push(th); return th; };
  // #270: the thread a leader was handed on purpose (a fwd, an @leader, a reply in its thread) -> a 코디네이터 line that only names the leader elsewhere
  // ("`lead-x`는 작업 중입니다") does not move it; a line that moves it another way (openBy no longer that thread) ends the hold.
  const firm = new Map();
  const bind = (who, key) => { openBy.set(who, key); firm.set(who, key); };
  const point = (who, th) => { if (firm.has(who) && firm.get(who) === openBy.get(who)) return; const cur = byKey.get(openBy.get(who)); if (!cur || cur.ms <= th.ms) openBy.set(who, th.key); };
  const targetsOf = (e) => [...new Set([e.to, ...(Array.isArray(e.tos) ? e.tos : []), ...(Array.isArray(e.fwd) ? e.fwd.map((x) => x?.to) : [])].filter(Boolean).map(String))];
  const toHub = (e) => !e.to && !(Array.isArray(e.tos) && e.tos.length); // no @leader typed: the 코디네이터 took it (its forwards, fwd, are its own routing)
  // #250: the issue / PR numbers a line names (#N, .../issues/N, .../pull/N).
  const refsIn = (s) => [...String(s ?? "").matchAll(/(?:#|\/(?:issues|pull)\/)(\d{1,6})(?!\d)/g)].map((m) => m[1]);
  const textOf = (e) => (e.it ? `${e.it.title ?? ""}\n${e.it.body ?? ""}\n${e.it.link ?? ""}` : String(e.text ?? ""));
  const refsCache = new Map(); // thread key -> [items counted, Set of refs]
  const threadRefs = (th) => {
    let c = refsCache.get(th.key);
    if (!c) { c = [0, new Set()]; refsCache.set(th.key, c); }
    for (; c[0] < th.items.length; c[0]++) for (const r of refsIn(textOf(th.items[c[0]]))) c[1].add(r);
    return c[1];
  };
  // #250: a leader's formal report (not a say, an auto-forward or a raw <hc> line) whose link is an issue / PR that the thread it answers in now never
  // named, while an older thread of this leader (it spoke there, or the message was handed to it) did: the report belongs to that older thread (the
  // person asked about the next task in a new message, and the report on the previous one is no answer to it). Only the link counts: a body often names
  // the previous number too ("#250과 따로 #251"). `th` keeps answering the new message (openBy is not moved).
  const reportHome = (e, lead, th) => {
    if (!th || !e.it || e.hc || isAuto(e) || e.sub || e.it.kind === "say") return null;
    const want = refsIn(e.it.link);
    if (!want.length) return null;
    const here = threadRefs(th);
    if (want.some((r) => here.has(r))) return null;
    for (let i = order.length - 1; i >= 0; i--) {
      const o = order[i];
      if (o === th || !(o.targets.includes(lead) || o.items.some((x) => entryLeader(x) === lead))) continue;
      const refs = threadRefs(o);
      if (want.some((r) => refs.has(r))) return o;
    }
    return null;
  };
  for (const e of sorted) {
    const who = e?.who;
    if (!e || who === "sep" || who === "more" || who === "fold") continue;
    if (who === "me") {
      const tg = targetsOf(e);
      const re = e.re ? byKey.get(String(e.re)) : null;
      if (re) {
        re.items.push(e);
        homeOf.set(e.key, re.key);
        for (const x of tg) bind(x, re.key);
        if (re.kind === "lead") bind(re.lead, re.key);
        else if (toHub(e)) openBy.set("po", re.key);
        continue;
      }
      // #324: a reply typed in a 코디네이터 bubble's thread on the phone has no thread key, only its context line's quote (rq): it goes to the thread of the
      // newest 코디네이터 line at or before it that the quote stands for (its own thread, or the message thread an answer is in), like a desk reply with `re`.
      let qp = null;
      if (e.rq) for (let i = poAt.length - 1; i >= 0 && !qp; i--) if ((Number(poAt[i].e.ms) || 0) <= (Number(e.ms) || 0) && poQuoteFits(e.rq, poAt[i].e.text)) qp = poAt[i];
      if (qp) {
        qp.th.items.push(e);
        homeOf.set(e.key, qp.th.key);
        for (const x of tg) bind(x, qp.th.key);
        if (toHub(e)) openBy.set("po", qp.th.key);
        continue;
      }
      if (["answer", "verify", "choice"].includes(e.kind) && e.to && byKey.get(lastRoot.get(e.to))) { byKey.get(lastRoot.get(e.to)).items.push(e); homeOf.set(e.key, lastRoot.get(e.to)); continue; }
      // #289: a line the person sent from the phone's leader screen (phone, to) names no thread (the phone has no thread keys): it is a reply in the thread
      // that leader answers in now, else the one it last spoke in; only a leader with no thread yet makes it a new message.
      if (e.phone && e.to) { const h = byKey.get(openBy.get(e.to)) ?? byKey.get(lastRoot.get(e.to)); if (h) { h.items.push(e); homeOf.set(e.key, h.key); bind(e.to, h.key); continue; } }
      const th = make(rootKeyOf(e), "m", e, "", e.ms);
      th.items.push(e);
      homeOf.set(e.key, th.key);
      th.targets = tg;
      for (const x of tg) bind(x, th.key);
      if (toHub(e) && e.kind !== "shell") openBy.set("po", th.key);
      continue;
    }
    if (who === "po") {
      // #250: a 코디네이터 line about a leader whose newest report went elsewhere (reportHome) follows that report, not the leader's open thread.
      // #259: the reply the hook paired with a line of the person (ans) goes to the thread that line is in, whatever line came after it (openBy "po" stays where it is).
      // #264: a reply to another agent's <hc> (hcFrom) answers no line of the person: a leader of this room -> the thread that leader answers in, an
      // unnamed sender (hcAnon: another room's 코디네이터) -> a thread of its own (#322: a channel line, but the person can answer it in its thread).
      // #322: a 코디네이터 line with no home starts its own thread; openBy "po" is not moved there (a later line of the 코디네이터 with no home starts its own too).
      const own0 = (x) => { const r = make(rootKeyOf(x), "m", x, "", x.ms); r.items.push(x); homeOf.set(x.key, r.key); poAt.push({ e: x, th: r }); };
      // The coordinator model: the coordinator answers in the channel only (each reply is a channel message); a thread is for the worker that owns it.
      if (NAMES.preset === "coordinator" && e.hcFrom && !e.ans && !e.hcAnon && leads.has(e.hcFrom) && decisionOptions(e.text).options.length < 2) { const h = byKey.get(openBy.get(e.hcFrom)) ?? byKey.get(lastRoot.get(e.hcFrom)); if (h) { h.items.push(e); poAt.push({ e, th: h }); continue; } } // the answer to a worker's report stays in that worker's thread unless it asks the person to choose
      if (NAMES.preset === "coordinator") { const h = e.ans ? byKey.get(homeOf.get(String(e.ans))) : null; if (h) take(h.key, "po"); if (h && h.root?.key !== String(e.ans)) { h.items.push(e); poAt.push({ e, th: h }); } else own0(e); continue; } // #404: the answer to a line typed inside a thread stays in that thread
      if (e.hcFrom && !e.ans) { const h = !e.hcAnon && leads.has(e.hcFrom) ? byKey.get(openBy.get(e.hcFrom)) ?? byKey.get(lastRoot.get(e.hcFrom)) : null; if (h) { h.items.push(e); poAt.push({ e, th: h }); } else own0(e); continue; }
      const own = e.ans ? byKey.get(homeOf.get(String(e.ans))) : null;
      const ob = e.about ? byKey.get(openBy.get(e.about)) : null, lr = e.about ? byKey.get(lastRoot.get(e.about)) : null;
      const th = own ?? (lr && ob && lr !== ob && (spoke.get(e.about) ?? -1) >= ob.ms ? lr : ob) ?? byKey.get(openBy.get("po"));
      if (!th) { own0(e); continue; }
      th.items.push(e);
      poAt.push({ e, th });
      if (e.to && leads.has(e.to)) openBy.set(e.to, th.key);
      const text = String(e.text ?? "");
      for (const l of leads) if (l !== e.to && text.includes(l)) point(l, th);
      continue;
    }
    const lead = entryLeader(e);
    if (!lead) continue;
    if (e.sub) { const h = byKey.get(openBy.get(lead)) ?? byKey.get(lastRoot.get(lead)) ?? byKey.get(`lead:${lead}`) ?? make(`lead:${lead}`, "lead", null, lead, e.ms); h.items.push(e); continue; } // a subagent bubble follows the worker's thread and moves nothing
    let th = byKey.get(openBy.get(lead));
    const hub = byKey.get(openBy.get("po"));
    // #226 (F): a leader's line goes to (1) the thread it answers in now (openBy: a reply there, or the 코디네이터 handing it on), else (2) my newest message
    // to it (a message to a leader always points openBy there, so (1) covers it), else (3) the thread of my newest @-less message (to the 코디네이터) when
    // this is the leader's first line since that message and it came within HUB_ROUTE_MS of it: the thread is bound to the leader so its later
    // reports follow, else (4) its own "lead:<name>" thread.
    if (!th && /-r\d+$/.test(lead)) { const b = lead.replace(/-r\d+$/, ""), h = byKey.get(openBy.get(b)) ?? byKey.get(lastRoot.get(b)); if (h) { th = h; openBy.set(lead, h.key); } } // a replacement worker carries on in its predecessor's thread
    if (!th && hub && !e.anon && hub.ms <= (Number(e.ms) || 0) && ((Number(e.ms) || 0) - hub.ms <= HUB_ROUTE_MS || (NAMES.preset === "coordinator" && e.it?.kind === "start")) && !((spoke.get(lead) ?? -1) >= hub.ms)) { // routed by the 코디네이터
      // #382: the coordinator model gives each worker its own thread; the message it was routed from stays as that thread's start (origin).
      if (NAMES.preset === "coordinator") { th = byKey.get(`lead:${lead}`) ?? make(`lead:${lead}`, "lead", null, lead, e.ms); if (hub.root?.who === "me") th.origin = hub.root; take(hub.key, lead); openBy.set(lead, th.key); }
      else { th = hub; openBy.set(lead, hub.key); }
    }
    if (!th) th = byKey.get(`lead:${lead}`) ?? make(`lead:${lead}`, "lead", null, lead, e.ms);
    th = reportHome(e, lead, th) ?? th;
    // #382: a restart (a start line in a worker thread) moves its origin to the newest message only when that message was not taken by another worker or answered by the 코디네이터, and the worker had not spoken since it
    if (NAMES.preset === "coordinator" && th.kind === "lead" && e.it?.kind === "start" && hub?.root?.who === "me" && !e.anon && hub.ms <= (Number(e.ms) || 0) && hub.ms > (th.origin?.ms ?? -1) && !((spoke.get(lead) ?? -1) >= hub.ms) && [...(hubTaken.get(hub.key) ?? [])].every((w) => w === lead)) { th.origin = hub.root; take(hub.key, lead); }
    th.items.push(e);
    if (!e.wait) spoke.set(lead, Number(e.ms) || 0);
    lastRoot.set(lead, th.key);
  }
  const holds = new Map();
  for (const [who, k] of openBy) { const a = holds.get(k); if (a) a.push(who); else holds.set(k, [who]); }
  const made = (e) => e.wait && String(e.key).startsWith("w|");
  return order.map((th) => {
    const since = Number(seen?.[th.key] ?? seen?.["*"]) || 0;
    const rest = th.items.filter((e) => e !== th.root);
    const real = rest.filter((e) => !made(e) && !isAuto(e) && !e.sub); // a subagent bubble is the worker's own work, not an answer to the person
    const shown = real.filter((e) => !isRaw(e)); // #226 (F): what the thread shows ("답 N개"); a raw AI-to-AI line still answers (status), see rawFold
    const agent = real.filter((e) => e.who !== "me");
    const lastReply = agent.length ? Math.max(...agent.map((e) => Number(e.ms) || 0)) : -1;
    // #226 (E): the person's newest message in the thread (the root or a reply typed there) carries the thread's status: an agent line after it answers it.
    let mi = -1;
    th.items.forEach((e, i) => { if (e.who === "me") mi = i; });
    const mine = mi >= 0 ? th.items[mi] : null;
    const answered = !mine || th.items.slice(mi + 1).some((e) => e.who !== "me" && !made(e) && !isAuto(e) && !e.sub);
    const autos = rest.filter((e) => isAuto(e) && (Number(e.ms) || 0) >= lastReply && th.items.indexOf(e) > mi);
    const au = autos[autos.length - 1];
    const err = autos.map((e) => agentError(`${e.it.title}\n${e.it.body}`)).filter(Boolean).pop() ?? "";
    const repliers = [];
    for (const e of [...agent].reverse()) { const w = e.who === "po" ? "po" : entryLeader(e); if (w && !repliers.includes(w)) repliers.push(w); }
    const reports = th.items.filter((e) => entryLeader(e) && !e.sub);
    let last = 0;
    for (const e of th.items) if (!made(e) && !isRaw(e)) last = Math.max(last, Number(e.ms) || 0);
    return {
      ...th, ...(th.kind === "lead" ? { task: workerTask(th.items) || subtOf(th)?.title || "" } : {}), replies: th.kind === "lead" ? Math.max(0, shown.length - 1) : shown.length, agentReplies: agent.length, repliers, last, mine, answered,
      unread: agent.filter((e) => !e.hc && (Number(e.ms) || 0) > since).length, since, // #324
      open: th.items.filter((e) => e.waiting), waiting: th.items.find((e) => e.waiting)?.waiting ?? "",
      head: [...reports].reverse().find((e) => e.it && e.it.kind !== "say" && e.it.kind !== "auto") ?? null, reports: reports.length,
      auto: au ? { it: au.it, ms: Number(au.ms) || 0, err } : null, err,
      holds: holds.get(th.key) ?? [],
    };
  });
}
// #226: a message's status chip: "err" (⚠️ an agent answering it hit an error: the thread's auto-forward said so, or `live.err` has a line for an agent
// answering here), "ask" (❓ a card waits on the person, or the auto-forward says the leader waits), "work" (⚙️ an auto-forward came, or an agent whose
// open message this is works now: `live.working`, also after it replied), "" (answered: an agent line came after the person's newest message in the
// thread, `th.mine`: the root or a reply typed there), "eyes" (👀 that newest message was delivered, nothing yet), else "". The status belongs to
// `th.mine`: a reply typed in the thread brings the chips back until its answer lands. live = {working: Set, err: Map name -> line}.
// #226 (D): an open card names what it waits on: "decision" (❓ 결정 필요) wins over "verify" (✅ 확인 필요).
// #226 (F): an auto-forward (자동 전달) is raw traffic: it only sets ⚙️ / ⚠️, never ❓ / ✅, even when it guesses "(추정: 최종 확인 요청)". Only a formal report waits.
// #492 a coordinator's own subagent thread (subchat.cjs threadOf): its state, else null. Its name is "sub-<agent id>".
const SUBT_NAME = /^sub-[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;
const isSubThreadName = (n) => SUBT_NAME.test(String(n ?? ""));
const subtOf = (th) => (th?.kind === "lead" && isSubThreadName(th.lead) ? th.items.find((e) => e?.s?.subt)?.s.subt ?? null : null);
function msgStatus(th, live = {}) {
  if (!th) return "";
  const st = subtOf(th); // running -> in progress, done -> 완료, a lost stop -> nothing (resolved)
  if (st) return st.state === "running" ? "work" : st.state === "done" ? "done" : "";
  const holds = th.holds ?? [];
  if (th.err || holds.some((n) => live?.err?.get?.(n))) return "err";
  if (th.open?.length) return th.open.some((e) => e.waiting === "decision") ? "decision" : th.open.some((e) => e.waiting === "verify") ? "verify" : "ask";
  if (th.auto) return "work";
  if (holds.some((n) => live?.working?.has?.(n))) return "work";
  const mine = th.mine === undefined ? (th.kind === "m" ? th.root : null) : th.mine;
  // a worker's 완료 report after the person's newest message, with nobody still on it
  if (th.head?.it?.kind === "done" && (!mine || (Number(th.head.ms) || 0) >= (Number(mine.ms) || 0))) return "done";
  if (th.kind === "lead" && live?.working?.has?.(th.lead)) return "work"; // #475 a worker's own thread is in progress while it works, from its start
  if (th.answered ?? th.agentReplies > 0) return "";
  return mine?.status === "sent" ? "eyes" : "";
}
// The chip of a status: [emoji, label, colour key]; null for none.
// The playbook's status emoji (👀 확인 중, 🔄 진행 중, ✅ 완료, ⚠️ 문제, 🙋 사용자 확인 필요).
const MSG_CHIP = { err: ["⚠️", "오류", "blocked"], decision: ["🙋", "결정 필요", "blocked"], verify: ["🙋", "확인 필요", "blocked"], ask: ["🙋", "답 기다림", "blocked"], work: ["🔄", "진행 중", "working"], done: ["✅", "완료", "dim"], eyes: ["👀", "전달됨", "dim"] };
// What a thread's error line tells the person to do.
const MSG_ERR_HINT = "다시 보내기 또는 터미널 확인";
// The error line of a thread to show (its own, else the live one of an agent answering there), "" for none.
const msgErr = (th, live = {}) => th?.err || (th?.holds ?? []).map((n) => live?.err?.get?.(n)).find(Boolean) || "";
// #226: the channel's rows in the thread model: each of the person's messages, then a "root-meta" row under it (the reply count, the repliers, the status);
// a "lead" thread's lines collapse into one thread row (threadRows' shape) after its newest line; anything in no thread is drawn as before.
// #226 (D): a card that waits on the person (결정 필요 / 최종 확인 요청) is no channel row: it lives in its thread (the root's chip says so and opens its thread); a card in no thread (none can be: every leader line has one) would still be drawn here. `threads` = msgThreads().
function rootRows(entries, threads) {
  const at = new Map();
  for (const th of threads ?? []) for (const e of th.items) at.set(e.key, th);
  const list = entries ?? [];
  const lastAt = new Map();
  list.forEach((e, i) => { const th = at.get(e?.key); if (th?.kind === "lead" && !isRaw(e)) lastAt.set(th.key, i); }); // #226 (F): raw lines make no row
  const out = [];
  list.forEach((e, i) => {
    const th = at.get(e?.key);
    if (!th) { out.push(e); return; }
    if (th.kind === "m") {
      if (th.root && e.key === th.root.key) { out.push(e); out.push({ key: `rm|${th.key}`, who: "root-meta", thread: th, ms: Number(e.ms) || 0 }); }
      return;
    }
    if (lastAt.get(th.key) === i && !subtOf(th)) out.push({ key: `th|${th.lead}`, who: "thread", lead: th.lead, thread: th, ms: Number(e.ms) || 0 }); // #492 a subagent's thread is in the thread list only
  });
  return out;
}
// #226: the agent a reply typed in a message's thread goes to: the newest replier ("" when that is the 코디네이터); with no reply yet, the leader the message
// named (a "lead" thread: its leader), else "" (the 코디네이터).
// A worker in the thread wins over the 코디네이터: the newest worker that replied, then the thread's own worker or the one addressed; "" (the 코디네이터) when
// none. `live` (a Set of open worker names), when given, skips a worker whose terminal is gone, so the reply then goes to the 코디네이터.
function msgReplyTo(th, live = null) {
  const ok = (n) => Boolean(n) && n !== "po" && (!live || live.has(n));
  const pick = (n) => (ok(n) ? n : n && n !== "po" ? successorOf(n, live) : "");
  for (const n of th?.repliers ?? []) { const w = pick(n); if (w) return w; }
  return pick(th?.kind === "lead" ? th.lead : (th?.targets ?? [])[0] ?? "");
}
// The channel's thread list (the side panel, like Claude's 스레드 list): the threads a worker works in (a "lead" thread, or a message thread a worker
// holds or answered), newest activity first, split into open ones and resolved ones (no status left, or ✅ 완료). `q` filters on the title, the summary and
// the message. -> {open: [row], idle: [row], done: [row]}, row = {key, kind, lead, workers, status, title, summary, ms, unread, by (the worker whose ✅ 완료 it is, else "")}.
// #401: a thread no worker works on (all rest) for THREAD_REST_GRACE_MS, or quiet for THREAD_IDLE_MS (when `now` is given), is idle, unless it waits on the person or hit an error.
// #478: a ✅ 완료 thread whose reporting worker (`by`, else its lead) is still alive (`live.alive`) is idle too: a finished worker kept for more work; done once it is gone.
const THREAD_IDLE_MS = 30 * 60 * 1000;
const THREAD_REST_GRACE_MS = 2 * 60 * 1000;
const threadGroup = (row, live = {}, now = 0, idleMs = THREAD_IDLE_MS) => {
  if (row.sub) return row.status === "work" ? "open" : "done"; // #492 no terminal and no idle: running or resolved
  if (row.status === "done") return live?.alive?.has?.(row.by || row.lead) ? "idle" : "done";
  if (!row.status) return "done";
  if (row.status === "err" || row.status === "decision" || row.status === "verify" || row.status === "ask") return "open";
  if (row.workers.some((n) => live?.working?.has?.(n))) return "open";
  const quiet = now > 0 ? now - row.ms : 0;
  return quiet >= idleMs || (row.status === "work" && live?.working instanceof Set && quiet >= THREAD_REST_GRACE_MS) ? "idle" : "open";
};
function threadList(threads, live = {}, q = "", now = 0) {
  const firstLine = (s) => String(s ?? "").replace(/\r/g, "").split("\n").map((l) => l.replace(/^\s*(?:[-*•>]|#{1,6})\s*/, "").replace(/\*\*/g, "").trim()).find(Boolean) ?? "";
  const lineOf = (e) => (e.it ? firstLine(e.it.body) || firstLine(String(e.it.title ?? "").replace(/^\s*\[[^\]]*\]\s*/, "")) : firstLine(e.text));
  const want = String(q ?? "").trim().toLowerCase();
  const groups = { open: [], idle: [], done: [] };
  const own = new Set(), hcOnly = new Set();
  for (const th of threads ?? []) for (const e of th.items) { const n = entryLeader(e); if (n) (e.hc ? hcOnly : own).add(n); }
  const notWorker = (n) => hcOnly.has(n) && !own.has(n) && isHubName(n); // #475 another channel's coordinator (its <hc> lines)
  for (const th of threads ?? []) {
    const workers = [...new Set([th.kind === "lead" ? th.lead : "", ...(th.holds ?? []), ...(th.repliers ?? []), ...th.items.map(entryLeader)].filter((n) => n && n !== "po" && !notWorker(n)))];
    if (!workers.length) continue;
    const shown = th.items.filter((e) => !isAuto(e) && !(e.wait && String(e.key).startsWith("w|")));
    const last = [...shown].reverse().find((e) => entryLeader(e)) ?? shown[shown.length - 1]; // the worker's newest line says what it does
    const by = th.head?.it?.kind === "done" ? entryLeader(th.head) : "";
    // #478: a reused worker sends no new start report, so working past the grace after its 완료 is new work
    const st = msgStatus(th, live), status = st === "done" && now > 0 && live?.working?.has?.(by) && now - (Number(th.head.ms) || 0) >= THREAD_REST_GRACE_MS ? "work" : st;
    const row = { key: th.key, kind: th.kind, lead: th.kind === "lead" ? th.lead : workers[0], workers, status, title: th.root ? firstLine(th.root.text) : th.origin ? firstLine(th.origin.text) : "", task: th.task ?? "", summary: last && last !== th.root ? lineOf(last) : "", ms: Number(th.last) || Number(th.ms) || 0, unread: Number(th.unread) || 0, by: status === "done" ? by : "" };
    const sbt = subtOf(th);
    if (sbt) { // #492 titled by its task, summed up by its answer (its ask is the coordinator's English prompt)
      const ans = [...shown].reverse().find((e) => e.sub && !e.it?.ask && e.it?.from !== "코디네이터");
      Object.assign(row, { sub: { role: sbt.role, state: sbt.state }, task: sbt.title || row.task, summary: ans ? lineOf(ans) : "", by: "" });
    }
    if (want && ![row.title, row.task, row.summary, ...workers].some((x) => String(x).toLowerCase().includes(want))) continue;
    groups[threadGroup(row, live, now)].push(row);
  }
  const by = (a, b) => b.ms - a.ms;
  return { open: groups.open.sort(by), idle: groups.idle.sort(by), done: groups.done.sort(by) };
}
// The resolved rows the thread list draws: the newest THREAD_DONE_MAX until "더 보기" is pressed; a search word shows every match, folded ones included.
// #485 what the channel's 스레드 button tells at a glance (replaces the leader chip strip): how many threads are in progress, who works now (at most `max`
// distinct workers, `more` = the rest) and the unread total of all the channel's threads. `data` = {open, idle, done} rows; `working(name)` tells who works now
// (a thread in progress shows all its working workers; with none of them working it shows its lead).
const threadsSummary = (data, max = 3, working = null) => {
  const open = data?.open ?? [], workers = [...new Set(open.filter((r) => r.status === "work" && !r.sub).flatMap((r) => {
    const now = typeof working === "function" ? (r.workers ?? []).filter(working) : r.workers ?? [];
    return now.length ? now : [r.lead];
  }))];
  const unread = [...open, ...(data?.idle ?? []), ...(data?.done ?? [])].reduce((n, r) => n + (Number(r.unread) || 0), 0);
  return { open: open.length, working: workers.slice(0, max), more: Math.max(0, workers.length - max), unread };
};
const THREAD_DONE_MAX = 20;
const threadDoneShown = (done, more = false, q = "") => (more || String(q ?? "").trim() ? done : done.slice(0, THREAD_DONE_MAX));
// A replacement worker the coordinator started for `name` ("<name>-r2", "-r3" ...: the newest live one), "" when none. `live` = a Set of open worker names.
function successorOf(name, live) {
  const base = String(name ?? "").replace(/-r\d+$/, "");
  let best = "", bn = -1;
  for (const x of live ?? []) { const m = x.startsWith(`${base}-r`) ? /^-r(\d+)$/.exec(x.slice(base.length)) : null; if (m && Number(m[1]) > bn && x !== name) { best = x; bn = Number(m[1]); } }
  return best;
}
// A line that is a command, not a message to the leader: "!cmd" (#163 shell) or "/cmd" (slash command). It keeps its meaning inside a thread.
const threadCommand = (text) => /^[!/]/.test(String(text ?? "").trim());
// #322: what a reply typed in a thread started by a 코디네이터 line (th.root.who "po") delivers to the 코디네이터: the line it answers, cut to 160 characters, on a
// first line in English, then the reply; the bubble and the record keep the reply alone (only the delivered text changes). The text unchanged for any
// other thread, a reply to a leader (to), a "!" / "/" command line, or no text.
const PO_REPLY_CUT = 160;
// #324: the context line poReplyLine puts first (the phone's chat.js PO_CTX_RE), and does its quote stand for a 코디네이터 line: the whole text, or its first
// PO_REPLY_CUT characters and "…" (whitespace folded on both sides).
const PO_CTX_RE = /^\[Reply in the thread of your earlier message: "([^\n]*)"\]\n/;
function poQuoteFits(quote, text) {
  const fold = (x) => String(x ?? "").replace(/\s+/g, " ").trim();
  const q = fold(quote), k = fold(text);
  return Boolean(q) && (k === q || (q.endsWith("…") && q.length > 1 && k.startsWith(q.slice(0, -1))));
}
function poReplyLine(th, text, to = "") {
  const s = String(text ?? "");
  if (th?.root?.who !== "po" || to || !s.trim() || threadCommand(s)) return s;
  const q = String(th.root.text ?? "").replace(/\s+/g, " ").trim();
  if (!q) return s;
  return `[Reply in the thread of your earlier message: "${q.length > PO_REPLY_CUT ? q.slice(0, PO_REPLY_CUT) + "…" : q}"]\n${s}`;
}
// What a reply typed inside a leader's thread sends: "@<lead> <text>" (the PO passes it on), unchanged when it already starts with that mention or is a
// "!" / "/" command line (trimmed); "" for no text.
function threadSendText(lead, text) {
  const s = String(text ?? "").trim(), id = String(lead ?? "");
  if (!id || !s) return "";
  if (threadCommand(s)) return s;
  const at = `@${id}`;
  return s.startsWith(at) && (s.length === at.length || /[\s.,!?:;)]/.test(s[at.length])) ? s : `${at} ${s}`;
}
// The Inbox list (#219): one row per (channel, leader) thread across every channel, newest activity first: [{key, channel, lead, source, ms, preview, unread, waiting,
// replies}]. `channels` = the channels with a PO (a channel with none has no row), `leaders` / `poData` / `mine` as inboxAll takes them. `tseen` = THREAD_SEEN_KEY
// ({"<po>|<leader>": ms}), `roomSeen` = SEEN_KEY ({<po>: ms}): the thread's own marker wins, a thread never opened counts from its room's marker. The PO's lines and the
// person's own lines that belong to no leader have no row (the room still shows them); a PO line that names the leader is the leader's "mention". `waitsBy` =
// {<po>: [{leader, ts, kind}]} (the leaders waiting on the person): the row's `waiting` is that kind; a leader with nothing but a wait has no row.
function inboxThreads(channels, leaders, poData, mine, tseen = {}, roomSeen = {}, now = 0, waitsBy = {}) {
  const out = [];
  for (const c of channels ?? []) {
    if (!c?.po) continue;
    const entries = timeline(c.po, leaders, poData?.[c.po] ?? [], mine, waitsBy?.[c.po] ?? [], now).filter((e) => e.who !== "sep");
    const sn = {};
    for (const l of roomLeaders(entries)) sn[l.id] = Number(tseen?.[`${c.po}|${l.id}`] ?? roomSeen?.[c.po]) || 0;
    out.push(...inboxRowsOf(c, threadsOf(entries, (mine ?? []).filter((m) => m?.po === c.po), sn)));
  }
  return inboxOrder(out);
}
// One channel's Inbox rows from its threads (threadsOf), in the threads' order: the UI feeds it the channel's cached threads, so the Inbox reuses them.
function inboxRowsOf(c, threads) {
  const out = [];
  for (const th of threads ?? []) {
    if (isSubThreadName(th.lead)) continue; // #492 a coordinator subagent's thread is no Inbox row
    const newest = [...th.items].reverse().find((e) => !e.wait);
    if (!newest) continue;
    out.push({ key: `${c.id}|${th.lead}`, channel: c.id, lead: th.lead, source: threadSource(newest, th.lead), ms: th.last, preview: threadPreview(newest), unread: th.unread, since: th.since, waiting: th.waiting, replies: th.replies });
  }
  return out;
}
// #324 the 멘션 view (Slack's Mentions): every line the person sent to a leader of channel `c` (from the desk or the phone: a "me" entry of that leader's
// thread), with the leader's newest report or chat line after it (`reply`: {ms, preview}). state: reply | failed (the line did not reach the PO) | wait.
// unread = the reply is newer than the leader's read mark sn[lead]. The UI merges the channels, newest first (inboxMentions).
const MENTION_MAX = 100;
const MENTION_BAD = new Set(["failed", "nopane", "gone"]);
function inboxMentionsOf(c, threads, sn = {}) {
  const out = [];
  for (const th of threads ?? []) {
    let rep = null;
    for (let i = (th.items ?? []).length - 1; i >= 0; i--) {
      const e = th.items[i];
      if (!e || e.wait) continue;
      if (entryLeader(e) === th.lead) { rep ??= e; continue; }
      if (e.who !== "me") continue;
      const bad = MENTION_BAD.has(e.status), reply = !bad && rep && (Number(rep.ms) || 0) >= (Number(e.ms) || 0) ? rep : null;
      out.push({ key: `${c.id}|${th.lead}|${e.key}`, channel: c.id, lead: th.lead, ekey: e.key, ms: Number(e.ms) || 0, text: threadPreview(e).replace(/^나: /, ""), phone: Boolean(e.phone),
        reply: reply ? { ms: Number(reply.ms) || 0, preview: threadPreview(reply) } : null, state: reply ? "reply" : bad ? "failed" : "wait",
        unread: Boolean(reply && (Number(reply.ms) || 0) > (Number(sn?.[th.lead]) || 0)) });
    }
  }
  return out;
}
const inboxMentions = (parts, max = MENTION_MAX) => (parts ?? []).flat().sort((a, b) => b.ms - a.ms).slice(0, max);
// #324 the Inbox search (Slack's search box): every line of every channel's leader threads (the leaders' reports and lines, the person's lines, the mediator's
// lines inside them) that holds all the words (any case), newest first, at most SEARCH_MAX. The snippet starts a little before the first word: {pre, hit, post}.
const SEARCH_MAX = 50, SEARCH_PRE = 24, SEARCH_SNIP = 160;
const searchWordsOf = (q) => String(q ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
function entrySearchText(e) {
  if (e?.who === "me" || e?.who === "po") return String(e.text ?? "");
  const it = e?.it ?? {};
  return [...new Set([it.title, it.head, it.lead, it.text, it.body].filter((x) => typeof x === "string" && x.trim()))].join("\n");
}
function searchSnipOf(text, ws) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim(), low = flat.toLowerCase();
  let at = -1, len = 0;
  for (const w of ws) { const i = low.indexOf(w); if (i >= 0 && (at < 0 || i < at)) { at = i; len = w.length; } }
  if (at < 0) return { pre: "", hit: "", post: flat.slice(0, SEARCH_SNIP) };
  const from = Math.max(0, at - SEARCH_PRE);
  return { pre: (from > 0 ? "…" : "") + flat.slice(from, at), hit: flat.slice(at, at + len), post: flat.slice(at + len, at + len + SEARCH_SNIP) };
}
function inboxSearchOf(c, threads, q) {
  const ws = searchWordsOf(q), out = [];
  if (!ws.length) return out;
  for (const th of threads ?? []) for (const e of th.items ?? []) {
    if (!e || e.wait) continue;
    const text = entrySearchText(e), low = text.toLowerCase();
    if (!text || !ws.every((w) => low.includes(w))) continue;
    out.push({ key: `${c.id}|${th.lead}|${e.key}`, channel: c.id, lead: th.lead, ekey: e.key, ms: Number(e.ms) || 0, who: e.who === "me" || e.who === "po" ? e.who : th.lead,
      phone: Boolean(e.phone), snip: searchSnipOf(text, ws) });
  }
  return out;
}
// Inbox rows newest activity first; rows of the same time keep their order.
const inboxOrder = (rows) => (rows ?? []).map((r, i) => ({ r, i })).sort((a, b) => b.r.ms - a.r.ms || a.i - b.i).map((x) => x.r);
// What the Inbox shows (#219: a to-do list, not every thread): `rows` = only leaders (isAgentName: a Worker's or Reviewer's name never gets a row) that wait on the
// person (any open wait) or are live (`live` = the row keys "<channel id>|<leader>" of the leaders the Agents panel lists), waiting first, then newest activity; `past` =
// the other leaders' threads (closed after their report), newest first, at most `max` (the "지난 스레드" fold; older ones are reached from their channel).
const INBOX_PAST_MAX = 20;
function inboxSplit(rows, live, max = INBOX_PAST_MAX) {
  const on = live instanceof Set ? live : new Set(live ?? []);
  const now = [], past = [];
  for (const r of rows ?? []) {
    if (!r || !isAgentName(r.lead)) continue;
    (r.waiting || on.has(r.key) ? now : past).push(r);
  }
  const top = now.map((r, i) => ({ r, i })).sort((a, b) => (a.r.waiting ? 0 : 1) - (b.r.waiting ? 0 : 1) || b.r.ms - a.r.ms || a.i - b.i).map((x) => x.r);
  return { rows: top, past: inboxOrder(past).slice(0, Math.max(0, Number(max) || 0)) };
}
// The keys "<channel id>|<leader>" of the live leaders of every channel: exactly the leaders channelLeaders lists for each (the Agents panel's signal), in one pass
// over the terminals (the summaries are looked up by name, then by terminal, like channelLeaders does).
function inboxLive(channels, terms, sums) {
  const byName = new Map(), byTerm = new Map();
  for (const l of sums ?? []) {
    if (!byName.has(l?.leader)) byName.set(l?.leader, l);
    if (!byTerm.has(l?.terminal)) byTerm.set(l?.terminal, l);
  }
  const into = new Map(); // po id -> the live leaders it owns
  for (const t of terms ?? []) {
    if (!isAgentName(t?.name)) continue;
    const s = byName.get(t.name) ?? (t.address ? byTerm.get(t.address) : undefined);
    const po = leaderOwner(terms, t.name, t.address, s?.po, s?.channel);
    const list = into.get(po);
    if (list) list.push(t.name); else into.set(po, [t.name]);
  }
  const out = new Set();
  for (const c of channels ?? []) if (c?.po) for (const name of into.get(c.po) ?? []) out.add(`${c.id}|${name}`);
  return out;
}
// #226: a channel with no PO (direct mode: its leaders were started from a template, no parent PO) still has rows. The desk lists such a channel as a room of its own
// (id = the channel id) once a live leader belongs to it: directChannels gives it `po: <its id>, direct: true` (the channel's PO id is what every thread function keys on).
function directChannels(channels, terms, sums) {
  const owned = new Set();
  for (const t of terms ?? []) {
    if (!isAgentName(t?.name)) continue;
    const s = (sums ?? []).find((l) => l.leader === t.name) ?? (sums ?? []).find((l) => t.address && l.terminal === t.address);
    owned.add(leaderOwner(terms, t.name, t.address, s?.po, s?.channel));
  }
  return (channels ?? []).map((c) => (c && !c.po && !c.deleted && owned.has(c.id) ? { ...c, po: c.id, direct: true } : c));
}
// The room rows (poList's shape, no terminal: address "") of the direct channels directChannels made, so the room list, the pick and the lifecycle know them.
const directRooms = (channels, leaders = []) => (channels ?? []).filter((c) => c?.direct && c.po).map((c) => ({ id: c.po, address: "", label: String(c.name || c.id), title: "", n: (leaders ?? []).filter((l) => l?.owner === c.po).length, direct: true }));
// The Inbox filter (#226): 전체 = every row, 기다림 = leaders that wait on the person, 안 읽음 = rows with an unread line.
const INBOX_FILTERS = ["all", "waiting", "unread", "mention"]; // #324: 멘션 is its own list (inboxMentionsOf), not a row filter
const inboxFilter = (rows, key) => (key === "waiting" ? (rows ?? []).filter((r) => r?.waiting) : key === "unread" ? (rows ?? []).filter((r) => r?.unread > 0) : [...(rows ?? [])]);
const inboxCounts = (rows) => ({ all: (rows ?? []).length, waiting: inboxFilter(rows, "waiting").length, unread: inboxFilter(rows, "unread").length });
// The next thread with something unread after `cur` (a row key, "" = from the top) in the list order, wrapping around; null when nothing is unread.
function nextUnread(rows, cur = "") {
  const list = (rows ?? []).filter((r) => r?.key);
  if (!list.some((r) => r.unread > 0)) return null;
  const at = list.findIndex((r) => r.key === cur);
  for (let i = 1; i <= list.length; i++) { const r = list[(at + i + list.length) % list.length]; if (r.unread > 0 && r.key !== cur) return r; }
  return list[at]?.unread > 0 ? list[at] : null;
}
// "mention" when the newest item of a leader's thread is a PO line that is addressed to the leader or names it, else "thread".
const threadSource = (e, lead) => (e?.who === "po" && lead && (e.to === lead || e.about === lead || String(e.text ?? "").includes(`@${lead}`)) ? "mention" : "thread");
// The Korean source line under a row: "스레드 · #name" or "언급 · #name".
const threadSourceLine = (source, name) => `${source === "mention" ? "언급" : "스레드"} · #${name}`;
// The one-line preview of an item: a report's title (else its text), "나: ..." for the person's line, "코디네이터: ..." for the PO's. First meaningful line, markdown marks dropped.
function threadPreview(e) {
  if (e?.it?.kind === "say") return cutHead(String(e.it.body ?? "").split("\n").map((x) => x.trim()).find(Boolean) ?? "", 160); // #226: a leader's own chat line
  const one = (s) => cutHead(String(s ?? "").split("\n").map((x) => x.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean) ?? "", 160);
  if (e?.who === "me") return `나: ${one(e.text)}`.trim();
  if (e?.who === "po") return `코디네이터: ${one(e.text)}`.trim();
  return one(e?.it?.title) || one(e?.it?.head) || one(e?.it?.lead) || one(e?.it?.text) || one(e?.it?.body);
}
// #324 (Slack): the marks of a thread's list: a day divider ({who:"day"}: 오늘 / 어제 / "12월 9일 (화)") before each day's first timed row, and one
// "새 메시지" line ({who:"new"}) before the first agent row newer than `since` (the read mark from before the thread opened; 0/null = none: no line).
// The person's rows, made-up waiting cards and hc copies never start the line. A row after a mark starts a new group (head). Other rows pass through.
const DAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"];
function dayLabelOf(ms, now = Date.now()) {
  const d = new Date(Number(ms) || 0), n = new Date(now);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(n) - day(d)) / 86400000);
  if (diff === 0) return "오늘";
  if (diff === 1) return "어제";
  return `${d.getFullYear() !== n.getFullYear() ? `${d.getFullYear()}년 ` : ""}${d.getMonth() + 1}월 ${d.getDate()}일 (${DAY_NAMES[d.getDay()]})`;
}
const TL_PASS = new Set(["more", "sep", "root-meta", "thread", "day", "new"]);
function tlMarks(rows, since = null, now = Date.now()) {
  const out = [];
  let day = "", nl = !(Number(since) > 0);
  for (const e of rows ?? []) {
    const ms = Number(e?.ms) || Number(e?.at) || 0;
    if (!e || TL_PASS.has(e.who) || !(ms > 0)) { out.push(e); continue; }
    const d = new Date(ms), dk = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    let mark = false;
    if (dk !== day) { day = dk; out.push({ who: "day", key: `day|${dk}`, ms, text: dayLabelOf(ms, now) }); mark = true; }
    if (!nl && e.who !== "me" && !e.wait && !e.hc && e.who !== "fold" && ms > Number(since)) { nl = true; out.push({ who: "new", key: "new|line" }); mark = true; }
    out.push(mark && !e.head ? { ...e, head: true } : e);
  }
  return out;
}
// #324 (Slack presence, for AI sessions): a leader state worth flagging, from its terminal status ("" = no live terminal), when its current turn
// began (`prompt`, ms) and its newest report (`last` = kind, `lastAt` = ms). -> {key, text} or null.
//   gone: no live terminal while its work is unfinished (the newest report, within ALERT_RECENT_MS, is not 완료 / 멈춤): a red "꺼짐".
//   long: working LONG_TURN_MS or more in one turn: "N분째 작업 중" (a turn that long may be stuck; the person decides).
const LONG_TURN_MS = 30 * 60 * 1000, ALERT_RECENT_MS = 24 * 3600 * 1000;
const ALERT_REPORTS = new Set(["start", "resume", "decision", "verify", "done", "stop"]);
function leaderAlert({ status = "", prompt = 0, last = "", lastAt = 0, now = Date.now() } = {}) {
  const s = String(status ?? "").trim().toLowerCase();
  if (!s) return ALERT_REPORTS.has(last) && last !== "done" && last !== "stop" && now - (Number(lastAt) || 0) < ALERT_RECENT_MS ? { key: "gone", text: "꺼짐 · 완료 보고 없음" } : null;
  const p = Number(prompt) || 0;
  if (s !== "working" || p <= 0 || now - p < LONG_TURN_MS) return null;
  const m = Math.floor((now - p) / 60000);
  return { key: "long", text: m >= 120 ? `${Math.floor(m / 60)}시간째 작업 중` : `${m}분째 작업 중` };
}
// #324 (Slack's Cmd+K "jump to"): the rows of the desk's 바로 가기 box for `query`. `threads` = the Inbox rows ({key, channel, lead, unread, waiting, ms}, live then past),
// `channels` = [{id, name}], `nameOf(lead)` = the leader's short name. Empty query: leaders that wait, then unread, then the newest threads, then the channels.
// A query keeps rows whose leader (short or full name) or channel name contains it (case ignored), a match at the start of a word first. -> at most `limit`
// rows {kind: "thread"|"channel", key, label, sub, row}. One leader appears once (its first row in that order).
function quickRows(threads = [], channels = [], query = "", nameOf = (x) => x, limit = 10) {
  const q = String(query ?? "").trim().toLowerCase().replace(/^[@#]/, "");
  const chName = new Map((channels ?? []).filter((c) => c?.id).map((c) => [c.id, String(c.name || c.id)]));
  const seen = new Set(), out = [];
  const rank = (...texts) => {
    if (!q) return 0;
    let best = -1;
    for (const t of texts) {
      const s = String(t ?? "").toLowerCase(), at = s.indexOf(q);
      if (at < 0) continue;
      const r = at === 0 ? 2 : /[\s\-_·.]/.test(s[at - 1]) ? 1 : 0;
      if (r > best) best = r;
    }
    return best;
  };
  const th = (threads ?? []).filter((r) => r?.lead && r.key).map((r, i) => ({ r, i }));
  if (!q) th.sort((a, b) => (b.r.waiting ? 1 : 0) - (a.r.waiting ? 1 : 0) || (b.r.unread > 0 ? 1 : 0) - (a.r.unread > 0 ? 1 : 0) || (Number(b.r.ms) || 0) - (Number(a.r.ms) || 0) || a.i - b.i);
  const cand = [];
  th.forEach(({ r }, i) => {
    const s = rank(nameOf(r.lead), r.lead, chName.get(r.channel));
    if (s >= 0) cand.push({ s, i, x: { kind: "thread", key: `t|${r.key}`, label: nameOf(r.lead) || r.lead, sub: chName.get(r.channel) ?? r.channel ?? "", row: r } });
  });
  (channels ?? []).filter((c) => c?.id).forEach((c, j) => {
    const s = rank(c.name, c.id);
    if (s >= 0) cand.push({ s, i: th.length + j, x: { kind: "channel", key: `c|${c.id}`, label: String(c.name || c.id), sub: "채널", row: c } });
  });
  cand.sort((a, b) => b.s - a.s || a.i - b.i);
  for (const { x } of cand) {
    const id = x.kind === "thread" ? `l|${x.row.lead}` : x.key;
    if (seen.has(id)) continue;
    seen.add(id); out.push(x);
    if (out.length >= limit) break;
  }
  return out;
}
// #219-threads:end
const REMOTE_RECHECK_MS = 60 * 1000; // #257: a room not known to be on is checked again this often (see remoteRecheck)
const CLAUDE_STOP_MS = 15 * 1000, CLAUDE_EXIT_MS = 20 * 1000, CLAUDE_BACK_MS = 30 * 1000, CLAUDE_READY_MS = 30 * 1000, CLAUDE_POLL_MS = 500, CLAUDE_REMOTE_POLLS = 15; // #188: waits (Esc -> stopped, /exit -> shell, line -> claude back, back -> ready for /PO; the screen is read 1 s apart)
const MED_DRAW_MS = 800;
const MED_SHELL_MS = 15 * 1000, MED_ASK_MS = 5 * 60 * 1000; // #287: how long a new mediator terminal may take to show its shell
const GONE_TTL_MS = 4000, GONE_TIMEOUT_MS = 3000, GONE_READS = 2; // #192: a PO terminal is read again after 4 s; a read of 3 s gives nothing; "Claude gone" must be seen twice in a row
const STEP_TTL_MS = 4000, STEP_TIMEOUT_MS = 3000, SUB_EVERY = 3; // #171: the step line is read again after 4 s; a `hc get` that takes 3 s gives no line; subagents are read every 3rd status poll
// #250: terminals() and spaces() are Live (herdr.d.ts): a read during render makes every change of them (a terminal title's spinner, about every
// 0.8 s; a status) redraw the whole inbox at once, outside the SOFT_GAP_MS gap, and a draw still being built when the next change lands is cut off by
// the host ("This view could not be re-rendered / interrupted"). So render reads the copies its view's hostPoll (a timer) keeps; timers and click
// handlers read the host directly (a terminal just launched is there at once). Without a copy yet (the first draw, tests) render reads the host.
const hostSnap = { on: false, terms: null, spaces: null };
const termsNow = () => (hostSnap.on && hostSnap.terms ? hostSnap.terms : terminals());
const spacesNow = () => (hostSnap.on && hostSnap.spaces ? hostSnap.spaces : spaces());
// What a draw shows of the terminals: the title without its leading spinner glyph (sessionName), no selection. A redraw is asked only when it changes.
// #255: no turn counter (only timers read it) and only whether there is a report (its text changes with every step; a draw reads only Boolean(report)).
const termRow = (t) => { const { selection, turn, report, ...r } = t ?? {}; return { ...r, report: Boolean(report), title: sessionName(r.title) }; };
const termsSig = (list) => JSON.stringify((list ?? []).map(termRow));
// #255: what a draw shows of the spaces: their tabs without the change / settle / work times (no draw reads them; changed_at moves with every status).
const spacesSig = (list) => JSON.stringify((list ?? []).map((s) => ({ ...s, tabs: (s?.tabs ?? []).map(({ changed_at, settled_at, working_since, ...x }) => x) })));
// #255: the first thing a host change touched, for the redraw reason ("host:t12.status", "host:spaces"): the diag names what keeps redrawing.
function hostWhat(prev, next) {
  const a = new Map((prev ?? []).map((t) => [t?.address, t])), seen = new Set();
  for (const t of next ?? []) {
    const o = a.get(t?.address); seen.add(t?.address);
    if (!o) return `${t?.address}+`;
    const r = termRow(t), q = termRow(o);
    const k = [...new Set([...Object.keys(r), ...Object.keys(q)])].find((x) => JSON.stringify(r[x]) !== JSON.stringify(q[x]));
    if (k) return `${t?.address}.${k}`;
  }
  const gone = [...a.keys()].find((x) => !seen.has(x));
  return gone ? `${gone}-` : "spaces";
}
// A room whose coordinator runs Codex or Antigravity shows no Claude usage line and no session cost (agent-kinds.cjs caps.usage / caps.cost are false there).
// The CLI comes from hc's agent value, else the host terminal's program name (a shell name there must not hide the agent); anything unknown counts as Claude.
const roomShowsUsage = (term) => !/(^|[\\/])(codex|agy|antigravity)(-cli)?(\.exe|\.js)?$/i.test(String(term?.agent || term?.program?.name || ""));
const NEW_SPACE_OK = () => window()?.platform === "macos"; // the folder picker is osascript, so the "새 스페이스" button exists only on macOS
// A notice says "터미널(<address>)" for a solo room (there is no PO there); every other notice keeps "PO(<address>)". The same for the few fixed phrases
// the shared blocks use ("PO 터미널", "이 PO를", "PO가").
const soloWords = (text) => {
  let solo = false; try { solo = soloMode(termsNow()); } catch {}
  return solo ? String(text).replace(/코디네이터\(([^)]*)\)/g, "터미널($1)").replace(/코디네이터 터미널/g, "터미널").replace(/이 코디네이터를/g, "이 터미널을").replace(/코디네이터가/g, "터미널이").replace(/코디네이터 입력칸/g, "터미널 입력칸").replace(/이 코디네이터의/g, "이 터미널의").replace(/코디네이터 화면/g, "터미널 화면") : text;
};
// What claude-account.cjs needs of a terminal (`hc get <t> --json`): the single CLAUDE_CONFIG_DIR= token of its argv env part (nothing else of
// the argv) and the pid of its claude. null when unreadable.
function acctInfo(r) {
  if (!r || Number(r.code) !== 0) return null;
  let j = null;
  try { j = JSON.parse(String(r.stdout ?? "")); } catch { return null; }
  if (!j || typeof j !== "object" || j.state !== "live") return null;
  const argv = [];
  for (const t of Array.isArray(j.argv) ? j.argv : []) {
    if (typeof t !== "string") continue;
    if (/(^|[\\/])(claude|codex|agy|antigravity)(\.exe|\.js)?$/i.test(t) || t.startsWith("-")) break; // the env part ends at the program (any agent CLI)
    if (t.startsWith("CLAUDE_CONFIG_DIR=")) { argv.push(t.slice(0, 600)); break; }
  }
  const f = j.foreground, pid = Number(f?.pid);
  return { argv, pid: Number.isInteger(pid) && pid > 1 ? pid : null };
}
const ACCT_TTL_MS = 5 * 60 * 1000, ACCT_RETRY_MS = 60 * 1000;
const acctHubKey = (address) => `hub:${address}`; // #206: a PO terminal's key in the account cache (leaders are keyed by name)
// The answer of `claude-account.cjs label --info`: {label, dir} with label null when unknown and dir a path string or null (the default account).
function acctAnswer(stdout) {
  let j = null;
  try { j = JSON.parse(String(stdout ?? "")); } catch { return { label: null, dir: null }; }
  const label = typeof j?.label === "string" && j.label ? j.label : null;
  return { label, dir: label && typeof j.dir === "string" && j.dir ? j.dir : null };
}
const USAGE_DIRS_MAX = 12; // #206: at most this many other account folders' usage files are read per minute (the store accounts, at most USAGE_ACCTS_MAX, then the live POs' folders)

// #80: the text-size factor (see fontScale). `fz(n)` is a size written for 13 px made right for the setting now. The setting has no change event,
// so it is read again at each draw (at most once a second) and by a 2-second timer that redraws only when the factor moved. #126: the settings
// window's fixed size (shared FONT_KEY) is read in the same place, so a change there reaches the open UI mode with no restart.
const FONT_POLL_MS = 2000;
let FS = 1, fsAt = 0;
const fz = (n) => Math.round(n * FS * 10) / 10;
const syncFont = (force = false) => {
  const now = Date.now();
  if (!force && now - fsAt < 1000) return false;
  fsAt = now;
  const before = FS;
  try { FS = fontScale(settings(), shared(FONT_KEY)); } catch { FS = 1; }
  return FS !== before;
};

// The pending-question card: the screen lines scroll inside it (all options stay reachable), the buttons stay under them.
const PROMPT_LINES_H = 240, PROMPT_MAX_H = 340;
const SP_INLINE_MS = 1000; // #299: how often a Spotify card drawn inline (its own view is not drawn) is checked for a change
const DIAG_FLUSH_MS = 2000; // the diag queue is written out this often (one timer started in init)
const NOTICE_TOP = 44; // just under the 38px header
const NOTICE_MAX_W = 560;
const THREAD_OPEN_MS = [80, 250, 600, 1200]; // #250: when a just-opened thread goes to its end again (its rows and pictures land over several frames)
// #255: the first draw of a thread just opened builds only its newest THREAD_FIRST_N rows (and the root, a waiting card) with no picture; the rest
// follows on the next draw. A long thread (40 replies, pictures) drew every row at once, and a redraw landing on that long draw cut it off.
const THREAD_FIRST_N = 4;
// The rows of that first draw: the newest `n`, a waiting card, and the root `rootKey` when the full draw has it. Pure.
// cardKey: a card the thread would open at, kept too (nothing passes one since #273: jumpToCard opens at the end).
const firstRows = (rows, n = THREAD_FIRST_N, rootKey = null, cardKey = null) => (rows ?? []).filter((e, i, a) => i >= a.length - n || e.waiting || (rootKey != null && e.key === rootKey) || (cardKey != null && e.key === cardKey));
const MSG_MS = 5000; // how long a floating notice stays before it hides itself (a click hides it sooner)
const MSG_TICK_MS = 500; // how often the notice is checked for expiry
// #138: the chat draft file (see chatDraftWrite in inbox.cjs). A change is written after DRAFT_SAVE_MS of quiet (at most DRAFT_WAIT_MS of typing later);
// while the box has the keyboard the file is rewritten every DRAFT_BEAT_MS so its "focus" stays fresh; a copy of the desk that starts within DRAFT_FOCUS_MS
// (inbox.cjs) of the last write gives the keyboard back to the box, once, in the DRAFT_FOCUS_WAIT_MS after its first draw.
const DRAFT_TICK_MS = 250, DRAFT_SAVE_MS = 600, DRAFT_WAIT_MS = 3000, DRAFT_BEAT_MS = 10000, DRAFT_FOCUS_WAIT_MS = 5000, DRAFT_NOW = 1;
const DRAFT_TEXT_MAX = 6000, DRAFT_TOTAL_MAX = 20000, DRAFT_PARTS_MAX = 64; // the helper's caps (inbox.cjs): per room and in all, the first rooms listed win
const DRAFT_ARG_MAX = 3000; // #147: a snapshot longer than this goes to the helper in pieces of this size (Windows: ~32K per command line, each quote can cost 4 characters)
const AG_POLL_MS = 1000; // #250: how often the chat sidebar's agent rows are read (outside render)
const PIN_TICK_MS = 250; // how often the timeline checks that it still sits at the newest
const LOAD_REDRAW_MS = 25000; // an unchanged load still redraws this often (the "5분 전" clocks)

// Opens an http(s) link with the app's own open_url when a context is at hand, else through the system opener.
function openUrl(url, cx) {
  if (!/^https?:\/\//i.test(url)) return;
  if (cx?.open_url) { try { cx.open_url(url); return; } catch {} }
  const p = window()?.platform;
  if (p === "macos") exec("open", [url]);
  else if (p === "windows") exec("powershell.exe", ["-NoProfile", "-Command", `Start-Process '${url.replace(/'/g, "''")}'`]);
  else exec("xdg-open", [url]);
}

// A click on a link of a bubble (#202): http(s) opens in the browser, a path link (file:///..) goes to the helper, which opens the file (never runs it) or
// its folder; any other link does nothing.
function onLink(url, cx) {
  if (/^https?:\/\//i.test(url)) { openUrl(url, cx); return; }
  const target = pathFromUrl(url);
  if (target) Promise.resolve(exec("node", [HELPER(), "open-path", target], { timeout: 12000 })).catch(() => {});
}

// Opens a local file (a picture of a bubble) with the system's viewer.
function openFile(path) {
  const f = String(path ?? "");
  if (!f || /[\0\n]/.test(f)) return;
  const p = window()?.platform;
  if (p === "macos") exec("open", [f]);
  else if (p === "windows") exec("powershell.exe", ["-NoProfile", "-Command", `Start-Process -LiteralPath '${f.replace(/'/g, "''")}'`]);
  else exec("xdg-open", [f]);
}

// Shows a pasted file in the file manager (#179). It is never opened: a pasted file can be anything (a script, an app), so a click must not run it.
function revealFile(path) {
  const f = String(path ?? "");
  if (!f || /[\0\n]/.test(f)) return;
  const p = window()?.platform;
  if (p === "macos") exec("open", ["-R", f]);
  else if (p === "windows") exec("explorer.exe", [`/select,${f.replace(/\//g, "\\")}`]);
  else exec("xdg-open", [f.replace(/[\\/][^\\/]*$/, "") || "/"]);
}

// usageLine:begin
// The Claude usage line under the room title: "Claude 5h ▬ 54% · 7d ▬ 34%". It reads ~/.claude/usage-limits.json, or the usage-limits.json of the
// account folder the picked PO runs on (#206) (written by the Claude Code status line; no network, no exec). The parsing is parseUsage of the usage-status mod plus the reset time; the mods cannot require each
// other, so it is a copy (a test keeps the rows of both equal). A file not updated for USAGE_STALE_MS is Unknown (null).
const USAGE_FILE = ".claude/usage-limits.json", USAGE_REFRESH_MS = 60 * 1000, USAGE_STALE_MS = 10 * 60 * 1000;
const USAGE_WARN = 80, USAGE_LABEL = { five_hour: "5h", seven_day: "7d" };
const USAGE_TRACK_W = 40, USAGE_TRACK_H = 3, USAGE_MIN_FILL = 2;
// The filled width (px) of a bar: 0 for <= 0 and NaN, at least USAGE_MIN_FILL above 0, never past the track.
function usageFill(percent, track = USAGE_TRACK_W) {
  const p = Number.isFinite(percent) ? Math.max(0, percent) : 0;
  return p === 0 ? 0 : Math.min(track, Math.max(USAGE_MIN_FILL, Math.round((p / 100) * track)));
}
// The file's text -> [{label, percent, resetsAt}] (resetsAt in ms, 0 when unknown) or null (Unknown: none, broken, stale, no 5h/7d row).
function parseUsage(raw, now) {
  if (!raw) return null;
  let data;
  try { data = JSON.parse(raw); } catch { return null; }
  const updated = Date.parse(data?.updatedAt ?? "");
  if (!Number.isFinite(updated) || now - updated > USAGE_STALE_MS) return null;
  const rows = (Array.isArray(data.limits) ? data.limits : [])
    .filter((l) => USAGE_LABEL[l?.kind] && Number.isFinite(l.percentUsed))
    .map((l) => ({ label: USAGE_LABEL[l.kind], percent: Math.round(l.percentUsed), resetsAt: Math.max(0, Date.parse(l.resetsAt ?? "") || 0) }));
  return rows.length ? rows : null;
}
// The time left until a reset as "2시간 15분" / "5일 4시간 41분" (zero units dropped); "1분 미만" under a minute, "" when unknown or past.
function usageLeft(ms, now) {
  const mins = Math.floor((ms - now) / 60000);
  if (!ms || !Number.isFinite(mins) || mins < 0) return "";
  if (mins === 0) return "1분 미만";
  const unit = [[Math.floor(mins / 1440), "일"], [Math.floor(mins / 60) % 24, "시간"], [mins % 60, "분"]];
  return unit.filter(([n]) => n > 0).map(([n, u]) => n + u).join(" ");
}
// The tooltip: the time left until the reset of every row that has one ("5h 초기화까지 2시간 15분 · 7d 초기화까지 5일 4시간 41분"), or why there are no numbers.
// It is computed when the line is drawn, so it is as fresh as the last redraw. `file`: the file named when there are no numbers (#206: another account's folder).
function usageTip(rows, now, file = "~/.claude/usage-limits.json") {
  if (!rows) return `사용률을 알 수 없습니다: ${file}이 없거나 10분 넘게 갱신되지 않았습니다`;
  const parts = rows.filter((r) => r.resetsAt).map((r) => { const left = usageLeft(r.resetsAt, now); return left ? `${r.label} 초기화까지 ${left}` : `${r.label} 초기화 시각이 지났습니다`; });
  return parts.length ? parts.join(" · ") : "초기화 시각 정보가 없습니다";
}
// #206: the usage file of an account folder as the tooltip names it (the home part as "~").
function usageFileName(dir) {
  return `${String(dir ?? "").replace(/\/+$/, "")}/usage-limits.json`.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, "~");
}
// #206: every logged-in Claude account on the line ("Claude 기본 5h ▬ 2% · 7d ▬ 25% | 개인 5h 4%·7d 10%"). The accounts come from the store of
// claude-account.cjs (~/.herdr-inbox/claude-accounts.json: ids, labels, dirs only) and the login state from its cache (claude-accounts-cache.json: loggedIn per
// account, what the 계정 panel shows; never a token). With no account in the store the list is [] and the line stays the one-account line above.
const USAGE_STORE = ".herdr-inbox/claude-accounts.json", USAGE_LOGIN_CACHE = ".herdr-inbox/claude-accounts-cache.json", USAGE_ACCTS_MAX = 8;
const USAGE_ACCT_ID = /^[a-z0-9][a-z0-9-]{0,18}$/;
const USAGE_STATE_TEXT = { login: "로그인 필요", none: "사용률 없음" };
// The store's text -> [{id, name, label, dir, selected}]: the default account first (id null, short name "기본", <home>/.claude), then each account whose dir is
// exactly <home>/.claude-accounts/<id> (the same check as claude-account.cjs, so a hand-edited store cannot point the line at another folder). `selected`:
// the account picked for new sessions. [] when no account is valid.
function usageAccounts(storeRaw, home) {
  let s = null;
  try { s = JSON.parse(String(storeRaw ?? "")); } catch {}
  const h = String(home ?? "").replace(/[\\/]+$/, "");
  if (!h || !s || !Array.isArray(s.accounts)) return [];
  const seen = new Set(), out = [];
  for (const a of s.accounts) {
    if (out.length >= USAGE_ACCTS_MAX) break;
    if (!a || typeof a.id !== "string" || !USAGE_ACCT_ID.test(a.id) || seen.has(a.id) || typeof a.dir !== "string") continue;
    if (a.dir !== `${h}/.claude-accounts/${a.id}` && a.dir !== `${h}\\.claude-accounts\\${a.id}`) continue;
    const label = String(a.label ?? "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!label) continue;
    seen.add(a.id);
    out.push({ id: a.id, name: label, label, dir: a.dir });
  }
  if (!out.length) return [];
  const sel = typeof s.selected === "string" && seen.has(s.selected) ? s.selected : null;
  return [{ id: null, name: "기본", label: "기본 계정", dir: `${h}/.claude` }, ...out].map((a) => ({ ...a, selected: a.id === sel }));
}
// The login cache's text -> {"default"|id: loggedIn (true|false)}; {} when there is none.
function usageLogins(cacheRaw) {
  let c = null;
  try { c = JSON.parse(String(cacheRaw ?? "")); } catch {}
  const out = {};
  if (c && typeof c === "object") for (const [k, v] of Object.entries(c)) if (v && typeof v.loggedIn === "boolean") out[k] = v.loggedIn;
  return out;
}
// One account's segment: its rows (parseUsage of its usage file) or, without fresh numbers, a state: "login" when the 계정 panel last saw it logged out, else "none".
function usageSegment(acct, raw, logins, now) {
  const rows = parseUsage(raw, now);
  const out = logins && logins[acct.id ?? "default"] === false;
  return { ...acct, rows, state: rows ? "ok" : out ? "login" : "none" };
}
// The compact text of a segment: "기본 5h 2%·7d 25%", "개인 로그인 필요", "개인 사용률 없음".
function usageSegText(seg) {
  return `${seg.name} ${seg.rows ? seg.rows.map((r) => `${r.label} ${r.percent}%`).join("·") : USAGE_STATE_TEXT[seg.state] ?? USAGE_STATE_TEXT.none}`;
}
// The tooltip of the multi-account line: one line per account with its numbers, the time left until each reset and its file.
function usageAccountsTip(segs, now) {
  return (segs ?? []).map((s) => {
    const body = s.rows ? `${s.rows.map((r) => `${r.label} ${r.percent}%`).join(" · ")} · ${usageTip(s.rows, now)}`
      : s.state === "login" ? "로그인되지 않은 계정입니다(계정 패널 기준)" : "사용률을 알 수 없습니다: 이 계정 세션이 아직 기록하지 않았거나 10분 넘게 갱신되지 않았습니다";
    return `${s.label}${s.selected ? "(새 세션에 사용)" : ""}: ${body} — ${usageFileName(s.dir)}`;
  }).join("\n");
}
// The usage panel (a click on the line): the file's 5h/7d rows plus the opt-in `detail` that usage-status/usage-detail.cjs merges in (plan, account,
// per-model weekly rows, extra usage). null when the file is missing or broken; rows are [] when there is no fresh 5h/7d number.
function usageDetail(raw, now) {
  let data;
  try { data = JSON.parse(String(raw ?? "")); } catch { return null; }
  if (!data || typeof data !== "object") return null;
  const t = (v) => Math.max(0, Date.parse(v ?? "") || 0);
  const row = (name, l) => ({ name, percent: Math.round(l.percentUsed), resetsAt: t(l.resetsAt) });
  const rows = (parseUsage(raw, now) ?? []).map((r) => ({ name: r.label === "5h" ? "세션" : "주간", percent: r.percent, resetsAt: r.resetsAt }));
  const d = data.detail && typeof data.detail === "object" ? data.detail : {};
  const models = (Array.isArray(d.models) ? d.models : []).filter((m) => typeof m?.name === "string" && Number.isFinite(m.percentUsed)).slice(0, 6).map((m) => row(`Weekly · ${m.name}`, m));
  const e = d.extra && typeof d.extra === "object" ? d.extra : null;
  const extra = e ? { enabled: e.enabled === true, used: Number.isFinite(e.usedUsd) ? e.usedUsd : null, limit: Number.isFinite(e.limitUsd) ? e.limitUsd : null, percent: Number.isFinite(e.percentUsed) ? e.percentUsed : null } : null;
  const str = (v) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : "");
  return { rows, models, extra, plan: str(d.plan), account: str(d.account), fetchedAt: t(d.fetchedAt), error: str(d.error), updatedAt: t(data.updatedAt) };
}
// The wall-clock time of a reset in local time: "오후 5:00" today, "월 오후 10:00" on another day; "" when unknown.
function usageClock(ms, now) {
  if (!ms) return "";
  const d = new Date(ms), n = new Date(now);
  const h = d.getHours(), hm = `${h < 12 ? "오전" : "오후"} ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === n.toDateString() ? hm : `${"일월화수목금토"[d.getDay()]} ${hm}`;
}
// "4시간 47분 후 재설정 · 오후 5:00"; "" without a reset time.
function usageResetText(ms, now) {
  const left = usageLeft(ms, now);
  return left ? `${left} 후 재설정 · ${usageClock(ms, now)}` : "";
}
// A folded card's one line: "세션 3% · 주간 54%" (at most 3 rows), else `empty`.
function usageFoldText(rows, empty = "") {
  return Array.isArray(rows) && rows.length ? rows.slice(0, 3).map((r) => `${r.name} ${r.percent}%`).join(" · ") : empty;
}
// "US$49.98 / US$50.00" (the limit part only when known).
function usageMoney(x) {
  const f = (n) => `US$${n.toFixed(2)}`;
  return x && Number.isFinite(x.used) ? (Number.isFinite(x.limit) ? `${f(x.used)} / ${f(x.limit)}` : f(x.used)) : "";
}
// The header rows with the 5h row always first: a file with only 7d means no request in the current 5-hour window yet (Claude Code drops a window once
// it resets), so 5h is shown as 0% (idle: no reset time) instead of disappearing.
function usageWith5h(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.some((r) => r.label === "5h")) return rows;
  return [{ label: "5h", percent: 0, resetsAt: 0, idle: true }, ...rows];
}
// The detail fetch's error code -> what the panel says.
const USAGE_DETAIL_ERR = { login: "이 계정의 Claude Code 로그인을 찾지 못했습니다.", token: "로그인이 만료됐습니다. Claude Code를 한 번 쓰면 다시 받아 옵니다.", network: "사용량 API에 연결하지 못했습니다." };
// The agent a room's coordinator runs, for its usage line: "codex", "antigravity" or "claude" (anything unknown), from hc's agent value, else the program name.
function roomAgentKind(term) {
  const n = String(term?.agent || term?.program?.name || "");
  if (/(^|[\\/])codex(-cli)?(\.exe|\.js)?$/i.test(n)) return "codex";
  return /(^|[\\/])(agy|antigravity)(-cli)?(\.exe|\.js)?$/i.test(n) ? "antigravity" : "claude";
}
const AGENT_USAGE_TITLE = { codex: "Codex", antigravity: "Antigravity" };
// The usage-status/agent-usage.cjs card a Codex or Antigravity room shows: for Codex the card holding the coordinator's account folder (`dir`, null = the
// default <home>/.codex), else the one new sessions use, else the first; for Antigravity its one card. null when there is none.
function agentUsageCard(cards, kind, dir, homeDir) {
  const list = (Array.isArray(cards) ? cards : []).filter((c) => c && c.kind === kind);
  if (kind !== "codex") return list[0] ?? null;
  const norm = (d) => String(d ?? "").replace(/[\\/]+$/, "");
  const want = norm(dir || `${norm(homeDir)}/.codex`);
  return list.find((c) => (Array.isArray(c.dirs) ? c.dirs : []).some((d) => norm(d) === want)) ?? list.find((c) => c.selected) ?? list[0] ?? null;
}
// The card's rows as the header draws them ({label, percent, resetsAt}); Antigravity can list a bucket per model group, so at most 3.
function agentUsageRows(card) {
  return (Array.isArray(card?.rows) ? card.rows : []).filter((r) => r && Number.isFinite(r.percent)).slice(0, 3)
    .map((r) => ({ label: String(r.short || r.name || ""), percent: r.percent, resetsAt: Number(r.resetsAt) || 0 }));
}
// The tooltip: account and plan, the reset times, and when the numbers were read (Codex writes them into its session file at each reply).
function agentUsageTip(card, rows, now) {
  if (!card) return "사용률을 알 수 없습니다: 이 에이전트의 사용률 기록을 아직 읽지 못했습니다";
  const who = [card.label, card.plan].filter(Boolean).join(" · ");
  const head = who ? `${card.title} ${who}` : String(card.title ?? "");
  if (!rows?.length) return `${head}: ${card.note || "사용률 기록이 없습니다"}`;
  const at = card.at ? ` (${usageClock(card.at, now)} ${card.kind === "codex" ? "마지막 응답" : "조회"} 기준)` : "";
  return `${head}: ${usageTip(rows, now)}${at}`;
}
// usageLine:end
// The panel's fixed height: overflow_y_scrollbar() wraps its element, so flex sizing and max_h never reach the layout; the card list is instead an
// absolute overflow_y_scroll() inside a flex_1 holder, which needs a parent of definite height (the pattern of Herdr's own changes and what's-new panels).
const USAGE_PANEL_H = 640;
const USAGE_PANEL_FETCH_MS = 2 * 60 * 1000, USAGE_IDLE_FETCH_MS = 6 * 60 * 1000;

// costLine:begin
// One PO's current-session cost, shown after the usage line: "이 세션 약 4,300원". The numbers come from inbox.cjs (poCosts: the usage fields of the
// session transcript x the price table there x the fixed KRW rate there) as {usd, unknown, sub, partial, rate, rateNote}; this block only words them.
// It is an API-equivalent estimate, not the subscription bill. `unknown` lists the model ids that are not in the price table: the label is then
// "?원" (no guess). Copied between the markers into inbox/main.js and inbox.cjs (a test keeps them identical).
function costLabel(c) {
  if (!c || !Number.isFinite(c.usd)) return "";
  if ((Array.isArray(c.unknown) && c.unknown.length) || !(c.rate > 0)) return "?원";
  return `약 ${Math.round(c.usd * c.rate).toLocaleString("en-US")}원`;
}
function costTip(c) {
  if (!c || !Number.isFinite(c.usd)) return "";
  const unk = Array.isArray(c.unknown) && c.unknown.length;
  return [
    "이 코디네이터의 현재 세션에서 쓴 금액: API 기준 추정 금액, 구독 청구액 아님",
    unk ? "" : `달러로는 $${c.usd >= 1000 ? Math.round(c.usd).toLocaleString("en-US") : c.usd.toFixed(2)}`,
    c.rate > 0 ? `환율 ${Number(c.rate).toLocaleString("en-US")}원/$ (${c.rateNote || "고정값"})` : "",
    c.sub > 0 ? "서브에이전트 포함" : "메인 세션만",
    unk ? `가격표에 없는 모델이라 합계를 내지 않았습니다: ${c.unknown.slice(0, 3).join(", ")}` : "",
    c.partial ? "아직 다 읽지 못해 더 늘 수 있습니다" : "",
    "빠른 모드·미국 데이터 거주 가격·웹 검색 같은 서버 도구 요금은 계산하지 않아 실제보다 적을 수 있습니다",
    "/clear 하면 0부터 다시 셉니다",
  ].filter(Boolean).join(" · ");
}
// costLine:end

function ago(iso) {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  if (!(m >= 0)) return "";
  if (m < 1) return "방금";
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}시간 전` : `${Math.floor(h / 24)}일 전`;
}

// The time a message was written: HH:MM today, else month/day HH:MM (local time).
function clock(ms) {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return Date.now() - d.getTime() < 20 * 3600 * 1000 ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

// #225: the chat's own neutral palette (light and dark), picked from the reference look: white or near-black panels, gray text
// and lines, a near-black (light) or near-white (dark) primary button. Only the surface, text and line colors change; the status
// colors (working, blocked, done, idle) and the ANSI colors stay the host theme's. Light or dark follows the host theme.
const CHAT_PALETTE = {
  light: { background: "#ffffff", surface: "#ffffff", canvas: "#ffffff", chrome: "#ffffff", popover: "#ffffff", raised: "#f7f7f8", hover: "#f2f2f3", selected: "#ebebec",
    border: "#e4e4e6", input: "#dcdcdf", foreground: "#24292e", muted: "#5c6066", dim: "#7a7a7a", accent: "#24292e", accent_foreground: "#ffffff", solid: "#24292e", solid_foreground: "#ffffff", shell: "#f3f2ef" },
  dark: { background: "#1a1a1a", surface: "#1a1a1a", canvas: "#1a1a1a", chrome: "#1a1a1a", popover: "#202122", raised: "#202122", hover: "#2a2b2d", selected: "#2e2f32",
    border: "#2e3033", input: "#383839", foreground: "#e0e4e8", muted: "#b9bdc2", dim: "#9d9d9d", accent: "#e0e4e8", accent_foreground: "#1a1a1a", solid: "#e0e4e8", solid_foreground: "#1a1a1a", shell: "#121212" },
};
// True for a light host theme: the background's luminance (a 6-digit hex; anything else counts as dark).
function lightTheme(t) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(t?.background ?? ""));
  if (!m) return false;
  const [r, g, b] = m.slice(1, 4).map((x) => parseInt(x, 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
}
// The host theme with the chat palette laid over it.
function chatTheme(t) { return { ...t, ...CHAT_PALETTE[lightTheme(t) ? "light" : "dark"] }; }

// A stable color per leader name, from the theme's ANSI colors.
function tint(t, name) {
  const pool = [t.ansi4, t.ansi5, t.ansi6, t.ansi2, t.ansi3, t.ansi1].filter(Boolean);
  if (!pool.length) return t.muted;
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return pool[h % pool.length];
}

// #171: a fixed tint per role (not per name), from the theme's own colors
const roleTint = (t, key) => (key === "dev" ? t.ansi4 : key === "review" ? t.ansi5 : key === "sub" ? t.ansi6 : t.ansi3) || t.muted;

const safeProps = () => { try { return props() ?? {}; } catch { return {}; } };
// A press the mod handles must not start a drag of the floating window.
const stop = (_e, cx) => cx.stop_propagation();
// #233: an Esc during an IME composition commits the syllable, and that commit's edit reaches the box just before the key (a few ms). So an Esc
// whose box was edited within ESC_IME_MS and ends in a Korean/Japanese/Chinese syllable belongs to the composition: let through once, the next one
// acts. KeyEvent has no composing flag. A pause after typing (no composition left) is past ESC_IME_MS, so one Esc acts. Edits the mod makes itself
// (set_value: a draft restore, a chip) do not count (ownSet).
const ESC_IME_MS = 60;
const escIme = (value, changedAt, heldAt, now) => {
  if (Number(heldAt) > 0 && Number(changedAt) <= Number(heldAt) + 100) return false;
  const ago = Number(now) - Number(changedAt);
  return ago >= 0 && ago < ESC_IME_MS && IME_TAIL.test(String(value ?? "").trimEnd());
};
const OWN_EDIT_MS = 30; // #233: a change this soon after the mod's own set_value is that set_value's (ownEdit)
const NAV_FOCUS_MS = 150; // #233: after a press in the shell, how long the text boxes get to report their focus before the shell takes the keyboard

const NAMES_KEY = "leader.names"; // {<hc name>: session name}, shared with agent-groups: a closed leader keeps a readable name
const namesMemo = () => { try { return sharedNow(NAMES_KEY) ?? {}; } catch { return {}; } };
// The shown name of a leader (by hc name): live terminal, else remembered, else the hc name.
function shortName(leader) {
  let list = [];
  try { list = termsNow() ?? []; } catch {}
  return leaderName(leader, list.find((t) => t.name === leader), namesMemo());
}
// Remember the live names (only changes are written).
function rememberLeaders() {
  try {
    const next = rememberNames(namesMemo(), termsNow() ?? []);
    if (next) putShared(NAMES_KEY, next);
  } catch {}
}

// One view, three places: the right Dock panel (no props; "창 열기", "옆에 열기"), a pane beside a terminal (`pane.split {mod: "inbox",
// props: {mode: "pane"}}`, closed by the pane's own header) and the floating window (an overlay, props().mode === "window"). Same
// timeline and chat box everywhere; the rooms are the full list from WIDE_MIN wide (a narrow window: a strip), else the slim column.
// #212: gives the keyboard to the PO terminal shown under the desk (or in its window), so typing, arrows and Esc go to it as in a normal terminal:
// `pane.focus {terminal}` prefers a visible layout terminal block showing it. Run a moment later too: the area/window is drawn after the call that showed it.
function termKeys(terminal) {
  if (!terminal) return;
  keysAway();
  const go = () => { try { keysAway(); run("pane.focus", { terminal }); } catch {} };
  go();
  try { setTimeout(go, TERM_FOCUS_LATE_MS); } catch {}
}
const TERM_FOCUS_LATE_MS = 150;
// #233: when the mod last gave the keyboard to a terminal (termKeys, the paste path). For NAV_TERM_MS after it the inbox shell does not take the keyboard
// back (navFocus): the click that opened a terminal ends in a release that would otherwise race the terminal's pane.focus. Module-wide: every view of the mod.
let keysAwayAt = 0;
const keysAway = () => { keysAwayAt = Date.now(); };
// The shell's hover and its press-outside both go by bounds, and a window drawn over it does not block them, so a press on such a window's text box
// looks like a press in the shell: that window marks the keyboard as its own instead.
const overlayTyping = () => { try { const k = shared(KB_OVERLAY_KEY); return Boolean(k && Date.now() - Number(k.at) < KB_OVERLAY_MAX_MS); } catch { return false; } };
const NAV_TERM_MS = 600;
const KB_OVERLAY_KEY = "kb.overlay"; // { who, at }: a text box in a window drawn over the shell (설정 창) has the keyboard (gh-accounts, settings)
const KB_OVERLAY_MAX_MS = 10 * 60 * 1000; // an older mark is one a closed or crashed window left behind
// #219: the multi-line box very likely binds Up/Down itself (input::MoveUp / MoveDown, in its key context "Input"), so the arrows never reach the
// box wrapper's on_key_down. While a menu is open the wrapper declares the key context MENU_CTX; these host bindings send Up/Down to our own actions
// there. "MENU_CTX > Input" matches at the box's own depth (a later binding wins a tie), plain MENU_CTX is the fallback. Whether the host takes them
// is UNVERIFIED: the install count is logged (diag "menu keys: ..."). No menu = no context = the arrows move the cursor as always.
const MENU_CTX = "InboxMenu";
const MENU_BINDINGS = ["up", "down"].flatMap((k) => [`${MENU_CTX} > Input`, MENU_CTX].map((context) => ({ keystroke: k, action: `inbox_menu_${k}`, context })));

// ---- #224: agent templates (pure) ----
// The templates live in <inbox dir>/agents.json and are read and written by agents.cjs; a channel line "@<template> <task>" starts a leader through agent-launch.cjs.
// These pure pieces build the "@" menu rows, read a sent line (the same rule as agents.cjs resolveMention: "@name" at the start, a live leader of that name wins),
// and make the launch input, the save input and the notes. A test compares them with agents.cjs.
const TPL_EFFORTS = ["low", "medium", "high", "xhigh", "max"]; // = agents.cjs EFFORTS
const TPL_PERMS = ["default", "acceptEdits", "plan", "auto"]; // = agents.cjs PERMS
const TPL_TTL_MS = 30000, TPL_LAUNCH_MS = 150000; // the list is read again after TTL; a launch runs `hc ls` and `hc run` (each up to 120 s in agent-launch.cjs)
const TPL_NO_TASK = "할 일을 함께 적어 주세요"; // = agents.cjs NO_TASK
const TPL_NO_CWD = "채널의 폴더를 알 수 없어 워커를 띄울 수 없습니다";
const tplHandle = (v) => String(v ?? "").trim().toLowerCase();
// The "@" menu with the templates after the live leaders (`items` = leaderMenu's rows): names starting with `query` (case and a leading "@" ignored), a name a row
// already has left out, at most `limit` rows in all. A template row: {id: name, label: name, sub: "템플릿 · <title or role>", kind: "template"}.
function tplMenu(items, templates, query = "", limit = 12) {
  const base = Array.isArray(items) ? items : [];
  const q = tplHandle(query).replace(/^@/, "");
  const have = new Set(base.map((x) => tplHandle(x?.id)));
  const rows = (Array.isArray(templates) ? templates : [])
    .filter((x) => x && typeof x.name === "string" && x.name && !have.has(tplHandle(x.name)) && tplHandle(x.name).startsWith(q))
    .map((x) => ({ id: x.name, label: x.name, sub: ["템플릿", String(x.title || x.role || "").trim()].filter(Boolean).join(" · "), kind: "template" }));
  return [...base, ...rows].slice(0, Math.max(base.length, limit));
}
// What a sent channel line addresses (agents.cjs resolveMention; leading white space is skipped, "@here" is never a template).
// -> {kind: "leader", name, text} | {kind: "template", template, task, error?} | {kind: "none"}
function tplMention(raw, templates, leaders = []) {
  const s = String(raw ?? "").trimStart();
  const m = /^@(\S+)(?:\s|$)/.exec(s);
  if (!m) return { kind: "none" };
  const handle = m[1].toLowerCase(), rest = s.slice(m[0].length).trim();
  const leader = (Array.isArray(leaders) ? leaders : []).find((n) => typeof n === "string" && n && n.toLowerCase() === handle);
  if (leader) return { kind: "leader", name: leader, text: rest };
  const template = handle === "here" ? null : (Array.isArray(templates) ? templates : []).find((x) => x && tplHandle(x.name) === handle);
  if (template) return { kind: "template", template, task: rest, ...(rest ? {} : { error: TPL_NO_TASK }) };
  return { kind: "none" };
}
// #226: the folder a template leader starts in. The channel's own space folder first (the leader belongs to the channel, a channel may have no PO); only an old channel
// with no space folder falls back to the PO's: its terminal, its pane, the room's last session folder. "" when none is known (then tplLaunchInput refuses).
function tplCwd({ spaceFolder, poCwd, paneCwd, roomFolder } = {}) {
  for (const v of [spaceFolder, poCwd, paneCwd, roomFolder]) { const d = String(v ?? "").trim(); if (d) return d; }
  return "";
}
// The input of `agent-launch.cjs launch`, or {error} (Korean, shown as is). `space` = the channel's space, else the PO terminal's; `cwd` = the folder the leader starts in.
function tplLaunchInput({ template, task, channel, cwd, space } = {}) {
  const what = String(task ?? "").trim();
  if (!what) return { error: TPL_NO_TASK };
  if (!template?.id) return { error: "템플릿을 알 수 없습니다" };
  if (!channel?.id) return { error: "채널을 알 수 없습니다" };
  const dir = String(cwd ?? "").trim();
  if (!dir) return { error: TPL_NO_CWD };
  const sp = String(space || channel.space || "").trim();
  return { input: { template: template.id, task: what, channel: { id: String(channel.id), name: String(channel.name ?? ""), space: sp || null }, cwd: dir, ...(sp ? { space: sp } : {}) } };
}
// The input of `agents.cjs template-save` from the editor's fields (strings): an empty title or perm clears it, an empty account is the default account (null).
function tplPayload(f = {}) {
  const s = (v) => String(v ?? "").trim();
  return { ...(s(f.id) ? { id: s(f.id) } : {}), name: tplHandle(f.name), title: s(f.title), role: s(f.role), model: s(f.model), effort: s(f.effort), perm: s(f.perm), account: s(f.account) || null };
}
// The second line of a template row: model · effort (· perm) · account.
const tplFacts = (x) => [x?.model, x?.effort, x?.perm, x?.account || "기본 계정"].filter(Boolean).join(" · ");
// The note of a finished launch (`out` = agent-launch.cjs's answer, null when it could not be read). -> {text, bad}
function tplNote(out, name) {
  const who = `@${name}`;
  if (!out || out.ok !== true) return { text: `${who} 워커를 띄우지 못했습니다: ${String(out?.error || "알 수 없는 오류")}`, bad: true };
  const id = String(out.name || out.address || "");
  const head = `${who} 워커를 띄웠습니다${id ? ` (${id})` : ""}`;
  if (out.firstMessageSent !== false) return { text: head, bad: false };
  return { text: `${head}\n첫 메시지는 아직 전해지지 않았습니다${out.reason ? `: ${out.reason}` : ""}${out.hint ? ` — ${out.hint}` : ""}`, bad: false };
}
// ---- #224 end (pure) ----

export default class Inbox extends View {
  init(_props, cx) {
    const mode = safeProps().mode;
    this.termbar = mode === "termbar"; // #212: the bar over the PO terminal window (see termBar): nothing else is set up
    if (this.termbar) { this.full = () => { syncFont(); return this.termBar(); }; return; } // render() calls full(): this copy draws only the bar
    this.windowed = mode === "window"; // the floating window
    this.mained = mode === "main"; // the UI-mode layout's main area (`<layout>-ui`, props {mode: "main"}): the whole desk where the terminal would be
    this.paned = mode === "pane" || this.mained; // a pane of its own; neither is the Dock (no props), which owns the app-icon badge and the slow refresh
    this.nav = { section: "channel", channel: null, thread: null }; // #219: what the UI mode shows (the sidebar's choice): a channel's room, the Agents panel or the Inbox view; `thread` = the leader whose thread is open in the channel
    this.chDlg = null; // #219: the open new-channel dialog {name, space, error, busy}; the edit dialog {mode: "edit", ch, name, desc, error, busy}; the delete confirm {mode: "del", ch, error, busy}
    this.rxMenu = null; // #237: the key of the message whose reaction picker is open
    this.chMenu = null; // #219: the channel row whose right-click menu is open: {id}
    this.tpl = { at: 0, list: [], busy: false, error: "", edit: null, run: null }; // #224: the cached templates (agents.json), the open editor and the open "띄우기" box
    this.chTick = 0; // #219: counts the channel-file writes of chRun; a load that began before one keeps the newer channel list
    this.roomCol = null; // #219: the room column full() built this draw (the body of a channel)
    this.badged = ""; // what this app's icon badge shows: only changes are sent, and a 0 at start leaves other mods' badges alone
    this.data = null;
    this.ph = null; // #195: the phase times of the last draw (see render)
    this.phTl = 0;
    this.dataGen = 0; // #195: bumped by load() when the data (as signed) changed; part of the picked room's timeline memo key
    this.tlMemo = null; // #195: {key, out}: the picked room's last timeline()
    this.vers = new WeakMap(); // #219: a leader summary / a PO's line list (the objects of this.data) -> the version of its content (see dataSig)
    this.partVer = new Map(); // #219: "l|<leader>#<n>" / "p|<po>" / "names" -> {str, ver}: the last load's content of each part and its version
    this.verSeq = 0;
    this.tlCache = new Map(); // #219: room -> its last timelines [{key, out}] (at most 2): the room view and the Inbox share them
    this.thCache = new Map(); // #219: room -> its last threadsOf() results [{key, out}] (at most 2)
    this.rtCache = new Map(); // #226: room -> its last msgThreads() results [{key, out}] (at most 2)
    this.unCache = new Map(); // #226: room -> its tab's last unread count {key, n} (roomUnreadOf)
    this.inMemo = null; // #219: the Inbox {parts, lk, out}: the per-channel row lists and the live leader keys it was built from
    this.inFrame = null; // #219: {v, out}: the Inbox of this frame's view (the sidebar pill and the Inbox view read it once)
    this.inRows = new Map(); // #219: channel id -> its last Inbox rows (a channel not rebuilt yet in a frame that skips it shows these)
    this.inPast = false; // #219: the Inbox's "지난 스레드" fold is open
    this.chFold = false; // #225: the sidebar's 채널 section is folded (the selected channel stays), not saved
    this.spFold = false; // #241: the sidebar's 스페이스 section is folded (the active space stays), not saved
    this.spGitM = new Map(); // #241: spGitKey(folder, branch) -> {at, busy, ab}: the ahead/behind counts read in the background (spGit)
    this.spPress = null; // #243: the space row id a left press started on (a drag to reorder, or a click on release); null when no press
    this.spOver = null; // #243: the row of the same machine the pointer is over during that press (the drop target), else null
    this.spDownId = null; // #243: the space row the last left press went down on (cleared by any release in the section)
    this.spMenu = null; // #243: the space whose in-sidebar fallback menu is open (only when the Herdr menu overlay cannot open): {id}
    this.agFold = false; // #242: the sidebar's 실행 중인 에이전트 section is folded (the header stays), not saved
    this.agOld = false; // the 오래 쉬는 에이전트 fold is open
    this.thList = false; this.thIdle = false; this.thDone = false; this.thMore = false; this.thQ = ""; // the channel's thread list beside the timeline (open, its 유휴 and 해결됨 folds open, the search words)
    try {
      this.thQS = InputState.new({ value: "", placeholder: "스레드 검색" });
      this.thQS.on("change", (_e, c) => { let q = ""; try { q = this.thQS.value(); } catch {} if (q !== this.thQ) { this.thQ = q; c.notify(); } });
    } catch { this.thQS = null; }
    this.agMenu = null; // #242: the agent row whose right-click menu is open: {address}
    this.agStampM = new Map(); // #242: address -> {key, at}: when a terminal without an agents() `since` last changed status (agStamps)
    this.inPastAuto = ""; // #219: the opened thread ("channel|leader") the fold was opened for by itself (once: closing it again sticks)
    this.error = null;
    this.busy = false;
    this.busyAt = 0;
    this.gen = 0;
    this.compact = false;
    this.roomW = roomWidth((() => { try { return shared(ROOM_W_KEY); } catch { return null; } })(), null); // #68: the dragged room list width (saved when the drag ends)
    this.rdrag = null; // {x, w}: a drag of the room list's edge is going on
    this.threadW = (() => { try { return shared(THREAD_W_KEY) ?? null; } catch { return null; } })(); // #226: the dragged thread pane width (saved when the drag ends; clamped to the column when drawn)
    this.tdrag = null; // {x, w}: a drag of the thread pane's left edge is going on
    this.narrow = !this.windowed; // narrower than WIDE_MIN (until the first size report: the dock and a pane start narrow, the window wide)
    this.writing = null; // leader whose answer box is open
    this.inputs = new Map(); // leader -> TextareaState (the answer box of a card)
    this.cardK = new Map(); // leader -> the Enter bookkeeping of that answer box (see cardState)
    this.inputSeen = new Map(); // leader -> last ms its answer box was wanted (a draft is cleared only after DRAFT_GRACE_MS without it)
    this.moreN = new Map(); // room -> how many more old entries "이전 보기" opened (per window, not saved)
    this.pickLive = { id: "", at: 0, label: "" }; // the picked room, the last time it was live (a PO missing from one poll keeps its room: #57)
    this.msg = null; // {text, bad}
    this.copied = null; // key of the command whose 복사 button just ran
    this.more = new Set(); // bubble ids the person opened with "더 보기" (#47: long messages start folded)
    this.chat = TextareaState.new({ value: "", rows: 1, placeholder: "코디네이터에게 말하기 — Enter로 보내기, Shift+Enter로 줄바꿈, @로 워커 부르기, 그림은 붙여넣기" });
    try { this.chat.set_auto_grow(1, INPUT_MAX_LINES); } catch {}
    this.srchQ = ""; // #324 the Inbox search words (Slack's search box); the state is made once here (never in a draw)
    try {
      this.srch = InputState.new({ value: "", placeholder: "받은함 검색 — 워커 보고와 보낸 말" });
      this.srch.on("change", (_e, c) => { let q = ""; try { q = this.srch.value(); } catch {} if (q !== this.srchQ) { this.srchQ = q; c.notify(); } });
    } catch { this.srch = null; }
    this.menu = null; // the open "@" or "/" menu: {start, end, query, kind: "mention"|"slash", items, sel}
    this.slashCache = new Map(); // #212: room id -> {at, list} the "/" commands of its PO (see slashList)
    this.slashBusy = new Set();
    this.tp = null; // #212: the open terminal preview {room, po, text (null until the first read), failed}; one at a time
    this.tpGen = 0; // bumped on open/close: the read chain of an older preview stops
    this.tpEscAt = 0; // when the preview's Esc went out (ms), for its lock (STOP_LOCK_MS)
    this.tpScroll = null;
    try { this.tpScroll = ScrollHandle.new(); } catch {}
    // #233: the shell's own keyboard spot. Esc reached navKey only while a text box inside the shell had the keyboard; after a press on a bubble, the
    // list, a button or the preview (none of them take the keyboard) it went to the Herdr pane instead. The shell tracks this handle and takes the
    // keyboard after a press inside it that left no text box focused (pointerUp -> navFocusSoon).
    this.navH = null;
    try { this.navH = cx.focus_handle(); } catch {}
    this.kbBox = null; // #233: {st, kind, key, at}: the text box that has the keyboard now (its focus / blur events), at = its last edit (ms)
    this.escHeldAt = 0; // #233: when an Esc was last let through to an IME (escIme)
    this.pressOut = false; // #233: the press of this release was outside the shell (on_mouse_down_out): the shell does not take the keyboard
    this.shellOn = false; // #233: the last draw was the shell (mainShell): only it tracks navH
    this.changedAt = 0; // the last edit of the box (ms)
    this.roomDrafts = new Map(); // #66: room id -> the unsent chat draft {text, content, range, pics} of a room that is not shown now (see swapDraft)
    this.draftRoom = null; // the room the chat box belongs to now
    this.mirror = new Map(); // #74: box key ("chat" or a leader) -> {text, content, range}: the last text each box held (see keep / guard)
    this.keyAt = 0; // the last key press in a box (ms): an emptied box with no key press just before it was wiped, not edited
    this.sentAt = 0; // the last send (ms)
    this.uid = Math.random().toString(36).slice(2, 8); // this copy of the desk (the badge lease, record ids)
    this.seq = 0;
    this.shellBusy = false; // #163: a UI-mode '!' command is running
    this.bangBusy = false; // a '!' command is being checked (screen read) before it is pasted
    this.opening = new Set(); // PO terminals a send is waiting on (their pane is opening): one send per PO at a time
    this.backs = new Map(); // record id -> the pane that had the keyboard before the send (given back after Enter)
    this.prompt = null; // {po, at, text}: the screen tail of the picked room's PO while it waits on a prompt
    this.promptBusy = false;
    this.promptBusyAt = 0;
    this.promptGen = 0;
    this.cxq = null; this.cxqWant = ""; this.cxqBusy = false; this.cxqBusyAt = 0; this.cxqGen = 0; this.cxqChain = 0; this.cxqRun = false;
    this.promptChain = 0; // the newest scheduled re-read of the screen; an older one does nothing
    this.rs = new Map(); // room -> the state of its "코디네이터 새로 시작" (see restartOpen)
    this.med = new Map(); // #287: channel id -> {po, addr} while its "코디네이터 켜기" runs, label watch included (blocks a second press; chMigrate leaves that po id and that terminal alone)
    this.cr = new Map(); // #188: room -> the state of its "Claude 새로 시작" {phase: confirm | run | done | fail, n (steps done, see restartClaudeSteps), gen, remote, why, unsure} (see claudeRow)
    this.goneAt = new Map(); // #192: PO terminal address -> {n (reads in a row that saw Claude gone), at, busy} (see loadGone)
    this.roomFolders = new Map(); // #192: po id -> the folder of its last session (see loadRoomFolders)
    this.folderAt = 0; this.folderBusy = false;
    this.seedAt = 0; this.seedBusy = false; // #200: see loadSeeds
    this.archAt = Date.now() - ARCHIVE_EVERY_MS + ARCHIVE_FIRST_MS; this.archBusy = false; // #308: see loadArchive
    this.roomLabels = new Map(); // #192: room id -> its label while the PO was live (an off room keeps its name)
    this.archOpen = false; // #192: the 보관함 of the room list is open
    this.ss = new Map(); // #90: solo room (terminal address) -> the state of its "새로 시작" {phase: confirm | run | done | fail, gen, why} (see soloRow)
    this.soloAsk = false; // #90: the "혼자 모드 켜기" confirm line is open
    this.rcChecked = new Set(); // PO terminal addresses whose screen was read for the on-state (see remoteRestore)
    this.rcRecheckAt = Date.now(); // #257: when remoteRecheck last ran (the first full check is the load itself)
    this.rc = new Map(); // room -> the state of its "원격 연결 켜기" {phase: send | on | already | unknown | fail, at, url, why, note {text, ms, bad}} (see remoteOn)
    this.rgen = 0; // numbers a restart run: a timer of an older run does nothing
    this.heldAt = 0; // the last Enter held back as a possible IME confirm (ms)
    this.nlAt = 0; // the last Shift+Enter handled (ms)
    this.core = ""; // the box text without trailing line breaks, as of the last change
    this.lastValue = ""; // #83: the box text as of the last change (a line break the widget put at the cursor is found against it)
    this.stopAt = 0; // #133: when the last Esc stop went out (ms), for the lock
    this.enterAt = 0; // #83: the last plain Enter (key or submit event) in the chat box (ms)
    this.brk = null; // #83: {idx, at, core, editAt}: the line break the widget last put in the text, and the edit state before it
    this.editAt = 0; // the last time that text changed (ms); the IME hold reads this, not changedAt
    this.pics = []; // pictures waiting in the box: [{path, w, h}] (saved under the inbox's po/img by the helper)
    this.picBusy = 0; // pictures being read from the clipboard / a file right now FOR THE ROOM SHOWN (picBusyBy: per room)
    this.picBusyBy = new Map();
    this.replyPics = new Map(); // leader -> pictures waiting in that leader's answer box (same shape as this.pics)
    this.replyBusy = new Map(); // leader -> pictures being read for that answer box
    this.imgd = new Map(); // path -> [w, h] of pictures added here (the helper's list covers the others)
    this.ui = { sels: new Map(), sel: false, selAt: 0, press: false, pressAt: 0 }; // a drag-select in the list: redraws wait while it is held
    this.dirty = false; // a redraw was held back
    this.dirtyWhy = ""; this.whyQ = ""; this.whys = {}; this.whyAt = Date.now(); this.inputAt = 0; // #255: why the held-back / asked-for redraw happens, the counts since whyAt, the person's last input
    this.lateQ = new Map(); // #255: shared writes a draw wanted (see lateSet), flushed by pinTick
    this.pin = { pinned: true, ct: 0 }; // the timeline's pin to the newest (see pinStep)
    this.jump = false; // #72: the jump-to-newest button is shown (set by pinTick from the scroll position)
    this.pinCh = 0; // the content height at the last re-pin look/call (see pinCall)
    this.reading = null; // {ch, at}: a 더 보기 / 접기 click is waiting for its new layout to land: the 250ms poll must not restore the pin from the old one
    this.sentAt2 = 0; // when the person last sent a chat (the first draw with a new last entry after it goes to the end once, see sendFollow)
    this.lastIdx = 0; // index of the last child of the list
    this.sigData = ""; // what the last load drew (without its clock)
    this.errSig = "";
    this.chatFocus = false; // #138: the chat box has the keyboard (focus / blur events of the box)
    this.draftDue = 0; // #138: when the draft file is to be written (0: nothing to write; DRAFT_NOW: at the next tick)
    this.draftSince = 0; // the first change not written yet (ms)
    this.draftSig = ""; // what the file holds now (from this copy)
    this.draftWroteAt = 0;
    this.draftBusy = false;
    this.draftOwn = false; // this copy wrote (or restored) a draft: only then does an empty box remove the file (a copy that never had a draft must not wipe another's)
    this.draftLoaded = false; // the file was read ...
    this.draftReady = false; // ... and applied (after the room is known): nothing is written before, or the empty new box would replace the saved draft
    this.draftSaved = null;
    this.focusWant = 0; // #138: until when the box is to take the keyboard once (the saved focus was fresh); 0: not wanted
    try { this.chat.on("focus", () => { this.chatFocus = true; this.draftDirty(); }); } catch {}
    try { this.chat.on("blur", () => { this.chatFocus = false; this.draftDirty(); }); } catch {}
    this.kbWatch(this.chat, "chat");
    this.chat.on("change", () => this.draftDirty()); // #138: its own listener (the one below returns early in several places)
    this.chat.on("paste_other", (_e, c) => this.pastePic(c)); // Cmd+V found no text: take a picture from the clipboard
    this.chat.on("change", (_e, c) => {
      this.changedAt = Date.now();
      let value = "";
      try { value = this.chat.value(); } catch {}
      if (this.guard("chat", this.chat, value)) return; // the box was emptied behind the person's back: the text is back, nothing else to do
      value = this.chipCut(value, c); // #226: a Backspace that touched a chip took the whole chip (before keep() replaces the mirror it compares with)
      this.keep("chat", this.chat, value);
      const prev = this.lastValue;
      const brk = strayAt(prev, value); // #83: the widget put a line break at the cursor
      const rep = brk < 0 ? replacedAt(prev, value) : null; // ... or an Enter over a selection swapped the selected text for one
      this.lastValue = value;
      if (brk >= 0 && enterPending(this.enterAt, this.changedAt)) { this.dropAt(value, brk, this.editAt); return; } // the Enter (sent or held) left it: take it out, wherever it is
      if (brk >= 0 && this.menu?.items?.length && !(Date.now() - this.heldAt < HELD_BREAK_MS)) { // #219: the widget's own line break arrives BEFORE the key / submit and no longer matches "@query", so syncMenu below would close the menu and the Enter would send: with the menu open this IS the pick
        const open = this.menu;
        this.diag(`menu: line break while the ${open.kind} menu is open -> pick`, c);
        this.dropAt(value, brk, this.editAt);
        this.menu = open; // (dropAt's own change event ran syncMenu on the restored text)
        this.enterAt = this.changedAt;
        this.menuEnter(c);
        return;
      }
      if (rep && enterPending(this.enterAt, this.changedAt)) { this.putBack(prev, rep, this.editAt); return; } // the selected text comes back
      this.brk = brk >= 0 ? { idx: brk, at: this.changedAt, core: this.core, editAt: this.editAt } : rep ? { idx: rep.idx, at: this.changedAt, core: this.core, editAt: this.editAt, rep, prev } : null; // (the key may come after this change: see enterBox)
      const core = editCore(value); // an edit is a change of the text itself: the widget's own line break for an Enter is not one
      if (core !== this.core) { this.core = core; this.editAt = this.changedAt; }
      this.heldTick(c);
      if (strayBreak(value, this.sentAt, this.changedAt)) { this.wipe("chat", this.chat); return; } // the Enter that sent left a line break
      if (strayHeld(value, this.heldAt, this.changedAt)) { this.dropBreak(value); return; } // the held Enter left a line break
      this.syncMenu(c);
    });
    // The widget's own submit event: with Shift it is a line break, otherwise Enter. Both also arrive as a key press (inputKey); each
    // handler dedupes, so whichever the widget raises, one send / one line break happens.
    this.chat.on("submit", (e, c) => { if (this.menu) { this.diag(`menu: submit while the ${this.menu.kind} menu is open -> pick`, c); this.menuEnter(c); } else this.enterBox(e?.shift ? "newline" : "send", c); });
    this.pickedAt = 0; // a menu pick just now: the Enter that made it must not also send
    this.tlSeen = ""; // tlKey of the timeline last drawn (follow-the-newest)
    this.drawnAt = 0; // the last time render ran: a view that is not drawn (hidden dock / window) is not reading
    // The scroll position of both lists is held by handles the view owns (not only by the element id), and every press that changes the
    // height of a card or a section asks for that spot to stay in view (see reveal).
    this.scroll = null; // the timeline
    try { this.scroll = ScrollHandle.new(); } catch {}
    this.tscroll = null; // #219: an open thread's list (threadView), so a menu pick can put it back at its end (see holdPick)
    try { this.tscroll = ScrollHandle.new(); } catch {}
    this.tLast = 0; // index of the last child of the thread's list
    this.tSeen = ""; // #226: the thread list's last key (tlKey), as tlSeen is the room's: a new row follows only while the list is at its end
    this.tCard = null; // #226 (D): a card key the next thread draw would scroll to (threadFollow takes it once); nothing sets it since #273 (threads open at the end)
    this.tSentAt = 0; // #226: when the person last sent from an open thread (sendFollow: the draw that shows the new row goes to the end once)
    this.tJump = false; // #226: a send from an open thread goes to its end on the next draw, even before the new row lands
    this.at = new Map(); // spot key -> index of that child in the window's list, rebuilt on every frame
    if (checking()) return;
    this.spotify = null; // #299: the Spotify now-playing card under the agents list: a retained view that polls and redraws itself (macOS only)
    spotifyStyle.log = (m) => this.diag(m);
    this.spSig = ""; // the inline Spotify card's sig at the last redraw asked for it
    this.navScroll = null; // the sidebar list keeps its place across redraws
    try { this.navScroll = ScrollHandle.new(); } catch {}
    this.usageScroll = null; // the usage panel's cards: without a handle every redraw put the list back at its top, so it never scrolled
    try { this.usageScroll = ScrollHandle.new(); } catch {}
    this.spMake(cx);
    this.watch = null; // the pending watchFolder call on the inbox folder (null: not watching)
    this.watchGen = 0;
    this.debounced = false;
    this.phoneWatch = null; // the watch on remote/ while this pane is not drawn (see phoneWatchTick)
    this.phoneWatchGen = 0;
    this.again = false; // a load was asked for while one ran: run it again when that one ends
    this.sig = null; // statusSig of the terminals at the last status poll
    this.steps = new Map(); // #171: terminal address -> {msg, at, busy}: the current step (hc get status.msg) of the busy terminals
    this.subs = {}; this.subSig = "{}"; this.subTick = 0; // #171: `inbox.cjs subagents` ({address: [...]}), read every few polls
    this.foldOpen = new Set(); // #171: the fold lines the person opened (not saved)
    this.subOpen = new Set(); // #482: the subagent asks whose whole prompt is open (not saved)
    this.typingAt = new Map(); // leader hc name -> {at, rep, stop, on}: who worked lately (the grace of the "···" bubble), see typingSync
    this.load(cx);
    this.loadDraft();
    cx.timer.every(DRAFT_TICK_MS, () => this.draftTick());
    // The Dock owns the slow refresh and (with any pane) the badge; the window and a pane are read on screen, so they refresh faster,
    // a pane only while it is being drawn (a pane in a tab nobody looks at does not poll).
    cx.timer.every(this.refreshMs(), (cx) => { if (!this.paned || this.drawing()) this.load(cx); this.phoneWatchTick(cx); });
    // The folder watch makes a new report or PO line appear at once; the timer above stays as the fallback (a watch that cannot start or
    // dies). The status poll makes the "···" bubbles, the blocked dots and the names follow the terminals within seconds.
    cx.timer.every(STATUS_POLL_MS, (cx) => this.pollStatus(cx));
    // #80: Herdr has no event for a changed text size, so the setting is read here and the view is redrawn only when the factor moved.
    syncFont(true);
    cx.timer.every(FONT_POLL_MS, (cx) => { if (syncFont(true)) this.softNotify(cx, "font"); });
    // The timeline keeps its place at the newest: the handle's numbers are those of the last layout, so content that grew after a draw (a
    // row, the dots, a picture that finished loading) is seen here and the view goes back to the bottom. A held-back redraw is let go
    // once the selection / press is over.
    cx.timer.every(PIN_TICK_MS, (cx) => this.pinTick(cx));
    this.hostPoll(null); // #250: render reads these copies, never the Live lists (see hostSnap)
    cx.timer.every(AG_POLL_MS, (cx) => { this.hostPoll(cx); this.agPoll(cx); }); // #250: the agent rows are read here, not in render (see agRows)
    cx.timer.every(MSG_TICK_MS, (cx) => { if (this.msg && Date.now() - this.msg.at >= MSG_MS) { this.msg = null; this.softNotify(cx, "msg"); } });
    cx.timer.every(DIAG_FLUSH_MS, () => this.flushDiag());
    cx.timer.every(SP_INLINE_MS, (cx) => { if (this.spMake(cx)) this.softNotify(cx, "spotify"); const c = spotifyStyle.card; if (this.spotify && c?.inline && c.sig !== this.spSig) { this.spSig = c.sig; this.softNotify(cx, "spotify"); } });
    try { // #219: Up/Down for the open "@" / "/" menu through host key bindings (see MENU_BINDINGS); once per process, never from render
      if (!globalThis.__inboxMenuKeys && typeof cx.bind_keys === "function") {
        globalThis.__inboxMenuKeys = true;
        this.diag(`menu keys: bind_keys installed ${cx.bind_keys(MENU_BINDINGS)} of ${MENU_BINDINGS.length}`, cx);
      }
    } catch (err) { this.diag(`menu keys: bind_keys failed: ${err?.message ?? err}`, cx); }
    this.usage = undefined; // the rows of the usage line: undefined before the first read, null = Unknown, else [{label, percent, resetsAt}]
    this.usageP = null; // the usage panel (openUsagePanel): {cards, on, busy, note} while open
    this.usageSig = "";
    this.loadUsage(cx);
    cx.timer.every(USAGE_REFRESH_MS, (cx) => this.loadUsage(cx));
    this.diag(`init: ${this.windowed ? "window" : this.mained ? "main" : this.paned ? "pane" : "dock"}`);
  }

  // "이 세션 계정" (#121): which Claude account each live leader runs on, read from its terminal (`hc get`: the env part of argv, else the process env) and
  // resolved by claude-account.cjs. Cached by terminal; an unknown answer is asked again sooner. Nothing secret is read: only the one variable.
  // #206: the PO (hub) terminals too, keyed `hub:<address>` (a leader is keyed by its name, which never has a colon), for "PO 계정" and the
  // usage line of an account other than the default one; `dir` is that account's folder path (null = default), never anything read from it.
  loadAccounts(cx) {
    let list = [];
    try { list = termsNow() ?? []; } catch {}
    this.accts ??= new Map();
    const now = Date.now();
    const hubs = new Set();
    for (const t of list) {
      if (!t?.address) continue;
      const key = isAgentName(t.name) ? t.name : isHubTerm(t) ? acctHubKey(t.address) : "";
      if (!key) continue;
      if (key !== t.name) hubs.add(key);
      const e = this.accts.get(key);
      if (e && e.busy && now - e.at < 30000) continue;
      if (e && e.addr === t.address && !e.busy && now - e.at < (e.label === null ? ACCT_RETRY_MS : ACCT_TTL_MS)) continue;
      this.accts.set(key, { addr: t.address, label: e?.addr === t.address ? e.label : null, dir: e?.addr === t.address ? e.dir ?? null : null, at: now, busy: true });
      cx.spawn(async (cx) => {
        let label = null, dir = null;
        try {
          const info = acctInfo(await hc(["get", t.address, "--json"]));
          if (info) {
            const r = await exec("node", [ACCT(), "label", "--info", JSON.stringify(info)], { timeout: 8000 });
            if (r.code === 0) ({ label, dir } = acctAnswer(r.stdout));
          }
        } catch {}
        const prev = this.accts.get(key);
        this.accts.set(key, { addr: t.address, label, dir, at: Date.now(), busy: false });
        if (dir && dir !== (prev?.dir ?? null) && key !== t.name) this.loadUsage(cx); // a PO on another account: read that account's usage file now
        if (label !== (prev?.label ?? null)) this.softNotify(cx, "account");
      });
    }
    for (const k of [...this.accts.keys()]) if (k.startsWith("hub:") && !hubs.has(k)) this.accts.delete(k); // a PO that is gone: its usage file is no longer read
  }

  // Which Claude account a channel's coordinator uses, as the account list names it (usageSegs): the live coordinator's own (loadAccounts), else the one its last session
  // ran on (roomCfg), else the account a new one in the room's last folder would start on (claude-account.cjs resolve, cached per folder by loadChAccts), else null (acctGroups puts it under the account new sessions use).
  chAcct(c, terms) {
    const segs = this.usageSegs ?? [];
    if (segs.length < 2 || !c?.po) return null;
    const byDir = (dir) => segs.find((s) => (s.id ? s.dir === dir : !dir))?.label ?? null;
    // The config folder of the room's session record (where its transcript is written) first: it is what that claude really runs on. The account read from the
    // live process (ps env) said 기본 계정 for a coordinator started with CLAUDE_CONFIG_DIR typed before `claude` in its shell.
    const cfg = String(this.roomCfg?.get(c.po) ?? "").replace(/[\\/]+$/, "");
    if (cfg) { const s = segs.find((x) => String(x.dir).replace(/[\\/]+$/, "") === cfg); if (s) return s.label; }
    const p = poList(terms ?? []).find((x) => x.id === c.po);
    const e = p ? this.accts?.get(acctHubKey(p.address)) : null;
    if (c.account) { const s = segs.find((x) => (x.id ?? "default") === c.account); if (s) return s.label; } // the account picked when the channel was made
    if (e?.label) return byDir(e.dir ?? null) ?? e.label;
    const f = this.roomFolders?.get(c.po);
    const r = f ? this.chDirs?.get(f) : null;
    return r?.known ? byDir(r.dir) : null;
  }
  // Resolves, at most every ACCT_TTL_MS per folder, the account each channel room's folder starts on, then hands the grouping to the phone (pushChAccts).
  loadChAccts(cx) {
    if ((this.usageSegs ?? []).length < 2) { this.pushChAccts(cx); return; }
    this.chDirs ??= new Map();
    const now = Date.now();
    const folders = new Set(cleanChannels(this.data?.channels).map((c) => this.roomFolders?.get(c.po)).filter(Boolean));
    for (const f of folders) {
      const e = this.chDirs.get(f);
      if (e && (e.busy || now - e.at < ACCT_TTL_MS)) continue;
      this.chDirs.set(f, { dir: e?.dir ?? null, at: now, busy: true, known: Boolean(e?.known) });
      cx.spawn(async (cx) => {
        const dir = await this.acctDirFor(f);
        this.chDirs.set(f, { dir, at: Date.now(), busy: false, known: true });
        if (!e?.known || dir !== (e?.dir ?? null)) this.softNotify(cx, "account");
        this.pushChAccts(cx);
      });
    }
    this.pushChAccts(cx);
  }
  // With the detail on, an account no session runs on is never asked by the status line writer, so after a re-login its file kept the old numbers:
  // each account whose detail is older than USAGE_IDLE_FETCH_MS is asked here (usage-detail.cjs --fetch --dir), at most once per that time per account.
  fetchIdle(cx, accts, detailOf) {
    if (!accts.length) return;
    this.idleFetch ??= new Map();
    cx.spawn(async (cx) => {
      let on = false;
      try { on = JSON.parse(await readTextFile(`${home()}/.herdr-inbox/usage-detail.json`))?.enabled === true; } catch {}
      if (!on) return;
      let ran = false;
      for (const a of accts) {
        const now = Date.now();
        if (now - (detailOf(a)?.fetchedAt || 0) < USAGE_IDLE_FETCH_MS || now - (this.idleFetch.get(a.dir) ?? 0) < USAGE_IDLE_FETCH_MS) continue;
        this.idleFetch.set(a.dir, now);
        try { await exec("node", [`${appHome()}/mods/usage-status/usage-detail.cjs`, "--fetch", "--dir", a.dir], { timeout: 15000 }); ran = true; } catch {}
      }
      if (ran) this.loadUsage(cx);
    });
  }
  // The phone draws the same account groups: {order, by: {channel id: label}} written to channel-accounts.json (removed with one account), only when it changed.
  pushChAccts(cx) {
    const segs = this.usageSegs ?? [];
    let terms = [];
    try { terms = termsNow() ?? []; } catch {}
    const groups = acctGroups(this.chans(terms).filter((c) => !c.archived), (c) => this.chAcct(c, terms), segs);
    const data = { order: groups ? segs.map((s) => s.label) : [], by: {} };
    for (const g of groups ?? []) for (const c of g.rows) data.by[c.id] = g.label;
    const sig = JSON.stringify(data);
    if (sig === (this.chAcctSig ?? JSON.stringify({ order: [], by: {} })) || this.chAcctBusy) return;
    this.chAcctBusy = true;
    cx.spawn(async () => {
      try { const r = await exec("node", [HELPER(), "chan-accts", sig], { timeout: 5000 }); if (r?.code === 0) this.chAcctSig = sig; } catch {}
      this.chAcctBusy = false;
    });
  }

  // #206: the account entry ({label, dir}) of the picked room's live PO terminal, or null (unknown, no PO, "코디네이터 모름").
  poAcct(pick) {
    if (!pick || pick === PO_OTHER || !this.accts) return null;
    let list = [];
    try { list = termsNow() ?? []; } catch {}
    const p = poList(list).find((x) => x.id === pick);
    const e = p ? this.accts.get(acctHubKey(p.address)) : null;
    return e?.label ? e : null;
  }

  // Reads the usage file (a file read only) and redraws only when what the line shows (the rows or the tooltip text) changed: a redraw drops a drag-select.
  // #206: also the usage-limits.json of each other account folder a live PO runs on (this.usageBy, by folder); only that one file of the folder.
  // #206: and every account of the claude-account store (its ids/labels/dirs file and its login cache, both without secrets) for the all-accounts line (this.usageSegs, [] = one account).
  loadUsage(cx) {
    this.loadAgentUsage(cx);
    cx.spawn(async (cx) => {
      let raw = null, store = null, cache = null;
      try { raw = await readTextFile(`${home()}/${USAGE_FILE}`); } catch {}
      try { store = await readTextFile(`${home()}/${USAGE_STORE}`); } catch {}
      const now = Date.now();
      const rows = parseUsage(raw, now);
      const accts = usageAccounts(store, home());
      if (accts.length) try { cache = await readTextFile(`${home()}/${USAGE_LOGIN_CACHE}`); } catch {}
      const hubDirs = [...(this.accts ?? new Map())].filter(([k, e]) => k.startsWith("hub:") && e?.dir).map(([, e]) => e.dir);
      const dirs = [...new Set([...accts.filter((a) => a.id).map((a) => a.dir), ...hubDirs])].slice(0, USAGE_DIRS_MAX);
      const by = new Map(), raws = new Map();
      for (const dir of dirs) {
        let r = null;
        try { r = await readTextFile(`${dir}/usage-limits.json`); } catch {}
        raws.set(dir, r);
        by.set(dir, parseUsage(r, now));
      }
      const logins = usageLogins(cache);
      const segs = accts.map((a) => { const r = a.id ? raws.get(a.dir) : raw; return { ...usageSegment(a, r, logins, now), account: usageDetail(r, now)?.account || "" }; });
      const sig = JSON.stringify([rows, usageTip(rows, Date.now()), [...by].map(([d, r]) => [d, r, usageTip(r, Date.now())]), segs, usageAccountsTip(segs, now)]);
      this.usage = rows;
      this.usageBy = by;
      this.usageSegs = segs;
      this.loadChAccts(cx);
      this.fetchIdle(cx, accts, (a) => usageDetail(a.id ? raws.get(a.dir) : raw, now));
      if (sig === this.usageSig) return;
      this.usageSig = sig;
      this.softNotify(cx, "usage");
    });
  }

  // The usage line under the room title ("Claude 5h ▬ 54% · 7d ▬ 34%"); 80% and over is drawn in the warning color, the tooltip has the
  // time left until each reset. Nothing before the first read.
  usageLine(t, pick = "") {
    const room = pick && pick !== PO_OTHER ? termsNow().find((x) => x?.address === poList(termsNow()).find((p) => p.id === pick)?.address) : null;
    if (room && !roomShowsUsage(room)) return this.agentUsageLine(t, room);
    // #206: the picked PO's Claude account ("PO 계정: 개인"); a PO on an account other than the default reads that account folder's usage file.
    const acct = this.poAcct(pick);
    const rows = usageWith5h(acct?.dir ? this.usageBy?.get(acct.dir) : this.usage);
    const file = acct?.dir ? usageFileName(acct.dir) : undefined;
    // The picked PO's session cost ("이 세션 약 4,300원"), from the helper's data; nothing when the PO has no recorded session (or is the "코디네이터 모름" room).
    const c = pick && pick !== PO_OTHER ? this.data?.cost?.[pick] : null;
    const cost = costLabel(c);
    const withAcct = (el) => (acct ? el.child(div().flex_none().child("·")).child(div().id("inbox-po-acct").flex_none().max_w(140).truncate().tooltip("이 코디네이터 세션이 쓰는 Claude 계정").child(`코디네이터 계정: ${acct.label}`)) : el);
    const withCost = (el) => withAcct(cost ? el.child(div().flex_none().child("·")).child(div().id("inbox-cost").flex_none().tooltip(costTip(c)).child(`이 세션 ${cost}`)) : el);
    if (this.usageSegs?.length) return withCost(this.usageAllLine(t, this.usageSegs, acct));
    if (rows === undefined) return cost || acct ? withCost(h_flex().id("inbox-usage").flex_none().h(fz(22)).px(this.compact ? 10 : 14).gap(6).items_center().overflow_hidden().text_size(fz(11)).text_color(t.dim)) : null;
    const track = this.narrow ? 28 : USAGE_TRACK_W;
    const line = h_flex().id("inbox-usage").flex_none().h(fz(22)).px(this.compact ? 10 : 14).gap(6).items_center().overflow_hidden().text_size(fz(11)).text_color(t.dim)
      .when(!this.lite, (x) => x.tooltip(usageTip(rows, Date.now(), file))).cursor_pointer().on_click((_e, c) => this.openUsagePanel(c)).child(div().flex_none().child("Claude")); // #280: no tooltip in a lite draw (nor the bars below: the line keeps its height)
    if (!rows) return withCost(line.child(div().flex_none().text_color(t.muted).child("Unknown")));
    return withCost(rows.reduce((el, u, i) => {
      const warn = u.percent >= USAGE_WARN;
      return el
        .when(i > 0, (x) => x.child(div().flex_none().child("·")))
        .child(div().flex_none().child(u.label))
        .when(!this.lite, (x) => x.child(div().flex_none().w(track).h(USAGE_TRACK_H).rounded(USAGE_TRACK_H).bg(t.border)
          .child(div().h(USAGE_TRACK_H).w(usageFill(u.percent, track)).rounded(USAGE_TRACK_H).bg(warn ? t.blocked : t.foreground))))
        .child(div().flex_none().text_color(warn ? t.blocked : t.muted).child(`${u.percent}%`));
    }, line));
  }

  // #206: the line with every account of the store, one segment each ("기본 5h ▬ 2% · 7d ▬ 25% | 개인 5h 4%·7d 10%"). The picked PO's account is
  // emphasized (its name in the text color, bars unless the dock is narrow); the others are numbers only. Without fresh numbers a segment shows its state
  // ("로그인 필요" in the warning color, "사용률 없음"). The tooltip lists every account with its reset times and file.
  usageAllLine(t, segs, acct) {
    const hot = acct ? segs.find((s) => (acct.dir ? s.dir === acct.dir : s.id === null)) ?? null : null;
    const track = this.narrow ? 0 : 28;
    const line = h_flex().id("inbox-usage").flex_none().h(fz(22)).px(this.compact ? 10 : 14).gap(6).items_center().overflow_hidden().text_size(fz(11)).text_color(t.dim)
      .tooltip(usageAccountsTip(segs, Date.now())).cursor_pointer().on_click((_e, c) => this.openUsagePanel(c)).child(div().flex_none().child("Claude"));
    return segs.reduce((el, s, i) => {
      const on = s === hot;
      let seg = h_flex().flex_none().gap(4).items_center()
        .child(div().flex_none().max_w(90).truncate().text_color(on ? t.foreground : t.dim).when(on, (x) => x.font_semibold()).child(s.name));
      if (!s.rows) seg = seg.child(div().flex_none().text_color(s.state === "login" ? t.blocked : t.muted).child(USAGE_STATE_TEXT[s.state] ?? USAGE_STATE_TEXT.none));
      else seg = usageWith5h(s.rows).reduce((x, u, j) => {
        const warn = u.percent >= USAGE_WARN;
        return x.when(j > 0, (y) => y.child(div().flex_none().child("·")))
          .child(div().flex_none().child(u.label))
          .when(on && track > 0, (y) => y.child(div().flex_none().w(track).h(USAGE_TRACK_H).rounded(USAGE_TRACK_H).bg(t.border)
            .child(div().h(USAGE_TRACK_H).w(usageFill(u.percent, track)).rounded(USAGE_TRACK_H).bg(warn ? t.blocked : t.foreground))))
          .child(div().flex_none().text_color(warn ? t.blocked : on ? t.muted : t.dim).child(`${u.percent}%`));
      }, seg);
      return el.when(i > 0, (x) => x.child(div().flex_none().text_color(t.border).child("|"))).child(seg);
    }, line);
  }

  // A room whose coordinator runs Codex or Antigravity draws that agent's numbers (usage-status/agent-usage.cjs, which reads Codex's session files and
  // the cached `agy usage` answer, never the network here). Run only while such a room is live; each Codex room's account folder is resolved like a new
  // session's in its folder (codexDirFor), cached per folder.
  loadAgentUsage(cx) {
    let list = [];
    try { list = termsNow() ?? []; } catch {}
    const rooms = list.filter((x) => isHubTerm(x) && !roomShowsUsage(x));
    if (!rooms.length || this.agentUsageBusy) return;
    this.agentUsageBusy = true;
    this.codexDirs ??= new Map();
    cx.spawn(async (cx) => {
      try {
        let cards = this.agentCards ?? null;
        try {
          const r = await exec("node", [`${appHome()}/mods/usage-status/agent-usage.cjs`], { timeout: 20000 });
          const a = JSON.parse(String(r?.stdout ?? "") || "{}");
          if (Array.isArray(a.cards)) cards = a.cards;
          else this.diag(`agent usage: no cards (code ${r?.code}): ${cutHead(String(a.error ?? r?.stderr ?? ""), 120)}`);
        } catch (e) { this.diag(`agent usage: ${cutHead(String(e?.message ?? e), 120)}`); }
        const now = Date.now();
        for (const x of rooms) {
          if (roomAgentKind(x) !== "codex" || !x.cwd) continue;
          const e = this.codexDirs.get(x.cwd);
          if (e && now - e.at < ACCT_TTL_MS) continue;
          this.codexDirs.set(x.cwd, { dir: await this.codexDirFor(x.cwd), at: now });
        }
        const sig = JSON.stringify([cards, [...this.codexDirs].map(([k, v]) => [k, v.dir])]);
        this.agentCards = cards;
        if (sig !== this.agentUsageSig) { this.agentUsageSig = sig; this.softNotify(cx, "usage"); }
      } finally { this.agentUsageBusy = false; }
    });
  }

  // The usage line of a Codex or Antigravity room, drawn like the Claude one: "Codex 5h ▬ 5% · 7d ▬ 3%". A click opens the same usage panel.
  agentUsageLine(t, term) {
    const kind = roomAgentKind(term);
    const card = agentUsageCard(this.agentCards, kind, this.codexDirs?.get(term?.cwd)?.dir ?? null, home());
    const rows = agentUsageRows(card);
    const track = this.narrow ? 28 : USAGE_TRACK_W;
    const line = h_flex().id("inbox-usage").flex_none().h(fz(22)).px(this.compact ? 10 : 14).gap(6).items_center().overflow_hidden().text_size(fz(11)).text_color(t.dim)
      .when(!this.lite, (x) => x.tooltip(agentUsageTip(card, rows, Date.now()))).cursor_pointer().on_click((_e, c) => this.openUsagePanel(c)).child(div().flex_none().child(AGENT_USAGE_TITLE[kind] ?? "Agent"));
    if (this.agentCards === undefined) return line;
    if (!rows.length) return line.child(div().flex_none().text_color(card?.loggedIn === false ? t.blocked : t.muted).child(!card ? "Unknown" : card.loggedIn === false ? "로그인 필요" : "사용률 없음"));
    return rows.reduce((el, u, i) => {
      const warn = u.percent >= USAGE_WARN;
      return el
        .when(i > 0, (x) => x.child(div().flex_none().child("·")))
        .child(div().flex_none().child(u.label))
        .when(!this.lite, (x) => x.child(div().flex_none().w(track).h(USAGE_TRACK_H).rounded(USAGE_TRACK_H).bg(t.border)
          .child(div().h(USAGE_TRACK_H).w(usageFill(u.percent, track)).rounded(USAGE_TRACK_H).bg(warn ? t.blocked : t.foreground))))
        .child(div().flex_none().text_color(warn ? t.blocked : t.muted).child(`${u.percent}%`));
    }, line);
  }

  // The usage panel (a click on the usage line): one card per Claude account with session (5h) and weekly (7d) bars and their reset times, and with the
  // opt-in detail (usage-status/usage-detail.cjs: plan, per-model weekly, extra usage, account) when it is on. Reads files only; the 켜기/끄기 button runs that script.
  openUsagePanel(c) {
    this.usageP = { cards: null, agents: [], on: null, busy: false, note: "" };
    this.loadUsagePanel(c);
    c.notify();
  }
  // `fetch`: with the detail on, each account whose detail is older than USAGE_PANEL_FETCH_MS (any age when forced by 다시 읽기) is asked again first
  // (usage-detail.cjs --fetch --dir): an account no session runs on is otherwise never refreshed, so a re-login there kept showing the old numbers.
  loadUsagePanel(c, force = false) {
    c.spawn(async (cx) => {
      const segs = this.usageSegs?.length ? this.usageSegs : [{ id: null, label: "Claude", dir: `${home()}/.claude` }];
      const read = async () => {
        const now = Date.now(), cards = [];
        for (const s of segs) {
          let raw = null;
          try { raw = await readTextFile(`${s.dir}/usage-limits.json`); } catch {}
          cards.push({ key: s.id ?? "default", label: segs.length > 1 ? s.label : "", d: usageDetail(raw, now), dir: s.dir });
        }
        return cards;
      };
      let on = false;
      try { on = JSON.parse(await readTextFile(`${home()}/.herdr-inbox/usage-detail.json`))?.enabled === true; } catch {}
      let cards = await read();
      if (!this.usageP) return;
      this.usageP.cards = cards;
      this.usageP.on = on;
      try { cx.notify(); } catch {}
      // Codex accounts (their session files) and Antigravity (`agy usage --json`, only with the detail on): usage-status/agent-usage.cjs, one JSON line.
      try {
        const r = await exec("node", [`${appHome()}/mods/usage-status/agent-usage.cjs`, ...(on ? ["--agy"] : []), ...(force ? ["--force"] : [])], { timeout: 30000 });
        const a = JSON.parse(r.stdout || "{}");
        if (this.usageP && Array.isArray(a.cards)) { this.usageP.agents = a.cards; try { cx.notify(); } catch {} }
      } catch {}
      const due = on ? cards.filter((cd) => force || !(Date.now() - (cd.d?.fetchedAt || 0) < USAGE_PANEL_FETCH_MS)) : [];
      if (!due.length) return;
      for (const cd of due) { try { await exec("node", [`${appHome()}/mods/usage-status/usage-detail.cjs`, "--fetch", "--dir", cd.dir], { timeout: 15000 }); } catch {} }
      cards = await read();
      if (!this.usageP) return;
      this.usageP.cards = cards;
      try { cx.notify(); } catch {}
      this.loadUsage(cx);
    });
  }
  setUsageDetail(on, c) {
    const p = this.usageP;
    if (!p || p.busy) return;
    p.busy = true;
    p.note = "";
    c.notify();
    c.spawn(async (cx) => {
      try {
        const r = await exec("node", [`${appHome()}/mods/usage-status/usage-detail.cjs`, on ? "--enable" : "--disable"], { timeout: 15000 });
        const out = JSON.parse(r.stdout || "{}");
        p.note = out.error ? USAGE_DETAIL_ERR[out.error] ?? `상세 정보를 받지 못했습니다(${cutHead(String(out.error), 40)}).` : "";
      } catch (e) { p.note = `상세 조회 설정을 바꾸지 못했습니다(usage-status 모드가 설치됐는지 확인하세요): ${cutHead(String(e?.message ?? e), 100)}`; }
      p.busy = false;
      if (this.usageP === p) { this.loadUsagePanel(cx); this.loadUsage(cx); }
      try { cx.notify(); } catch {}
    });
  }
  usageBar(t, id, name, right, percent, sub, color) {
    const w = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
    return v_flex().id(id).gap(4)
      .child(h_flex().items_center().text_size(fz(12)).child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(name)).child(div().flex_none().text_color(t.muted).child(right)))
      .child(div().h(5).w_full().rounded(3).bg(t.border).child(div().h(5).rounded(3).bg(color).w(`${w}%`)))
      .when(Boolean(sub), (el) => el.child(div().text_size(fz(10.5)).text_color(t.dim).child(sub)));
  }
  // Every card starts open and the list scrolls; a click on a card's head folds it to one row with its numbers, or opens it again.
  usageHead(t, key, head, summary) {
    const p = this.usageP, open = !p?.folded?.[key];
    const row = h_flex().id(`usage-head-${key}`).gap(8).items_center().cursor_pointer().on_mouse_down("left", stop)
      .on_click((_e, c) => { if (this.usageP) { this.usageP.folded = { ...this.usageP.folded, [key]: open }; c.notify(); } })
      .child(div().flex_none().w(fz(10)).text_size(fz(10)).text_color(t.dim).child(open ? "▾" : "▸"))
      .child(head.flex_1().min_w(0));
    if (open) return { open, el: row };
    return { open, el: v_flex().id(`usage-card-${key}`).flex_none().px(14).py(10).gap(4).rounded(10).border(1).border_color(t.border).bg(t.background).child(row)
      .when(Boolean(summary), (x) => x.child(div().pl(fz(18)).truncate().text_size(fz(11)).text_color(t.dim).child(summary))) };
  }
  usageCard(t, card, now) {
    const d = card.d, p = this.usageP;
    const head = h_flex().gap(8).items_center()
      .child(div().text_size(fz(13)).font_semibold().text_color(t.foreground).child(card.label ? `Claude · ${card.label}` : "Claude"))
      .when(Boolean(d?.plan), (el) => el.child(div().flex_none().px(7).h(fz(18)).rounded(9).flex().items_center().bg(t.raised).border(1).border_color(t.border).text_size(fz(10.5)).text_color(t.muted).child(d.plan)));
    const h = this.usageHead(t, card.key, head, usageFoldText(d?.rows, !d ? "사용률 파일 없음" : "사용률 없음"));
    if (!h.open) return h.el;
    let body = v_flex().id(`usage-card-${card.key}`).flex_none().p(14).gap(12).rounded(10).border(1).border_color(t.border).bg(t.background).child(h.el);
    if (!d) return body.child(div().text_size(fz(11.5)).text_color(t.dim).child("사용률 파일이 없습니다. 상태 줄 기록기(install --statusline)를 켜고 Claude Code를 한 번 쓰면 생깁니다."));
    const bar = (r, i, k) => {
      const warn = r.percent >= USAGE_WARN;
      return this.usageBar(t, `usage-${k}-${card.key}-${i}`, r.name, `${r.percent}% 사용됨`, r.percent, usageResetText(r.resetsAt, now) || (r.idle ? "이번 5시간 창은 아직 시작되지 않았습니다" : ""), warn ? t.blocked : t.working);
    };
    const rows = d.rows.length ? d.rows : [];
    const has5h = rows.some((r) => r.name === "세션");
    const all = has5h || !rows.length ? rows : [{ name: "세션", percent: 0, resetsAt: 0, idle: true }, ...rows];
    body = all.length ? all.reduce((el, r, i) => el.child(bar(r, i, "w")), body)
      : body.child(div().text_size(fz(11.5)).text_color(t.dim).child("5h·7d 사용률이 10분 넘게 갱신되지 않았습니다. Claude Code 세션이 응답을 받으면 다시 채워집니다."));
    body = d.models.reduce((el, r, i) => el.child(bar(r, i, "m")), body);
    const x = d.extra;
    if (x && (x.enabled || Number.isFinite(x.used))) {
      const pc = Number.isFinite(x.percent) ? x.percent : Number.isFinite(x.used) && x.limit > 0 ? (x.used / x.limit) * 100 : 0;
      body = body.child(this.usageBar(t, `usage-x-${card.key}`, "Extra usage", usageMoney(x), pc, "", pc >= USAGE_WARN ? t.blocked : t.working));
    }
    const foot = (k, v) => h_flex().items_center().text_size(fz(11)).child(div().flex_1().text_color(t.dim).child(k)).child(div().flex_none().text_color(t.muted).child(v));
    if (x) body = body.child(foot("Extra usage", x.enabled ? "Enabled" : "Disabled"));
    if (d.account) body = body.child(div().text_size(fz(11)).text_color(t.dim).child(d.account));
    if (p?.on && d.error) body = body.child(div().text_size(fz(10.5)).text_color(t.blocked).child(USAGE_DETAIL_ERR[d.error] ?? `상세 정보를 받지 못했습니다(${d.error}).`));
    if (p?.on && d.fetchedAt) body = body.child(div().text_size(fz(10)).text_color(t.dim).child(`상세 정보 ${usageLeft(now, d.fetchedAt) || "1분 미만"} 전 갱신`));
    return body;
  }
  // A Codex or Antigravity card (agent-usage.cjs): its rows as bars, or the note when it has none; the age of the numbers (Codex: its last reply).
  agentUsageCard(t, cd, now) {
    const head = h_flex().gap(8).items_center()
      .child(div().text_size(fz(13)).font_semibold().text_color(t.foreground).child(cd.label ? `${cd.title} · ${cd.label}` : cd.title))
      .when(Boolean(cd.plan), (el) => el.child(div().flex_none().px(7).h(fz(18)).rounded(9).flex().items_center().bg(t.raised).border(1).border_color(t.border).text_size(fz(10.5)).text_color(t.muted).child(cd.plan)))
      .when(cd.loggedIn === true && !cd.rows?.length, (el) => el.child(div().flex_none().text_size(fz(10.5)).text_color(t.dim).child("로그인됨")))
      .when(Boolean(cd.selected), (el) => el.child(div().flex_none().text_size(fz(10.5)).text_color(t.dim).child("새 세션에 사용")));
    const h = this.usageHead(t, cd.key, head, usageFoldText(cd.rows, cd.note || (cd.loggedIn === true ? "로그인됨" : "")));
    if (!h.open) return h.el;
    let body = v_flex().id(`usage-card-${cd.key}`).flex_none().p(14).gap(12).rounded(10).border(1).border_color(t.border).bg(t.background).child(h.el);
    body = (Array.isArray(cd.rows) ? cd.rows : []).reduce((el, r, i) => {
      const warn = r.percent >= USAGE_WARN;
      return el.child(this.usageBar(t, `usage-a-${cd.key}-${i}`, r.name, `${r.percent}% 사용됨`, r.percent, r.reset ? "그 뒤로 창이 재설정됐습니다" : usageResetText(r.resetsAt, now), warn ? t.blocked : t.working));
    }, body);
    if (cd.credits) body = body.child(h_flex().items_center().text_size(fz(11)).child(div().flex_1().text_color(t.dim).child("크레딧")).child(div().flex_none().text_color(t.muted).child(cd.credits)));
    if (cd.note) body = body.child(div().text_size(fz(11.5)).text_color(cd.loggedIn === false ? t.blocked : t.dim).child(cd.note));
    if (cd.at && cd.rows?.length) body = body.child(div().text_size(fz(10)).text_color(t.dim).child(`${cd.kind === "codex" ? "마지막 Codex 응답 기준" : "agy usage"} · ${usageLeft(now, cd.at) || "1분 미만"} 전`));
    return body;
  }
  usagePanel(t) {
    const p = this.usageP, now = Date.now();
    const close = (c) => { this.usageP = null; c.notify(); };
    const icon = (id, name, tip, fn) => div().id(id).flex_none().w(fz(24)).h(fz(24)).rounded(5).flex().items_center().justify_center().cursor_pointer().text_color(t.dim)
      .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop).on_click((_e, c) => fn(c)).tooltip(tip).child(name);
    const card = v_flex().id("usage-panel").w(460).max_w_full().h(fz(USAGE_PANEL_H)).max_h_full().min_h(0).p(18).gap(12).rounded(12).bg(t.chrome).border(1).border_color(t.border).shadow_md().on_mouse_down("left", stop)
      .child(h_flex().flex_none().items_center().gap(6).child(div().flex_1().text_size(fz(15)).font_semibold().text_color(t.foreground).child("사용량"))
        .child(icon("usage-reload", "↻", "다시 읽기", (c) => this.loadUsagePanel(c, true)))
        .child(icon("usage-close", "✕", "닫기", close)))
      .child(p.cards === null ? div().text_size(fz(11.5)).text_color(t.dim).child("읽는 중…")
        : div().flex_1().min_h(0).relative()
          .child(v_flex().id("usage-cards").absolute().inset_0().overflow_y_scroll().gap(10).when(Boolean(this.usageScroll), (el) => el.track_scroll(this.usageScroll)).children([...p.cards.map((cd) => this.usageCard(t, cd, now)), ...(p.agents ?? []).map((cd) => this.agentUsageCard(t, cd, now))]))
          .child(Scrollbar.vertical("usage-cards").absolute().inset_0()))
      .child(h_flex().flex_none().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(fz(10.5)).text_color(t.dim).child(p.on
          ? "상세 조회 켜짐: 기록기가 Claude Code 로그인 토큰으로 Anthropic 사용량 API를, 패널이 agy usage를 5분마다 읽습니다. Codex는 세션 기록만 읽습니다."
          : "Claude 모델별·추가 사용량·플랜과 Antigravity 한도는 상세 조회를 켜면 보입니다(Claude Code 로그인 토큰으로 Anthropic 사용량 API, agy usage를 5분마다 읽음)."))
        .when(p.on !== null, (el) => el.child(this.button(t, "usage-detail-toggle", p.busy ? "바꾸는 중…" : p.on ? "끄기" : "켜기", (c) => this.setUsageDetail(!p.on, c), { primary: !p.on }))))
      .when(Boolean(p.note), (el) => el.child(div().flex_none().text_size(fz(11)).text_color(t.blocked).child(p.note)));
    return h_flex().id("usage-panel-layer").absolute().top(0).left(0).right(0).bottom(0).items_center().justify_center().p(14).bg(t.chrome + "99")
      .on_mouse_down("left", (_e, c) => { c.stop_propagation(); close(c); }).child(card);
  }

  // #280: a named checkpoint of the draw in progress (name + ms since it began), kept in this.rSteps / this.rStep. A cut draw never reaches its end, so the last one says
  // where it stopped (onCut logs it); a slow draw's tail is broken down from them (render). Numbers and fixed names only. Nothing when no draw is open (view() also runs from handlers).
  step(name) {
    if (!(this.rOpen > 0)) return;
    const a = (this.rSteps ??= []);
    if (a.length < 40) a.push(this.rStep = [name, Date.now() - this.rOpen]);
  }
  // #280: past DRAW_BUDGET_MS into the draw the optional decorations (tooltips, avatars, usage bars, remote marks, the sidebar's spaces/agents sections) are left out of the rest of it
  // (`lite`); a draw that tripped it asks for one normal redraw later (degrade). Never the message list, the input box or their heights.
  budget() {
    if (!this.lite && overBudget(this.rOpen, Date.now())) { this.lite = true; this.budgetHit = true; this.step("budget"); }
    return Boolean(this.lite);
  }
  // #280: one short timer per draw (armed by full()): if THIS draw's breadcrumb is still open when it fires, that draw was cut off and the view is redrawn at once instead of at the next pinTick.
  armCut(cx) {
    const t0 = this.rOpen;
    try { cx.timer.after(RECOVER_MS, () => { if (drawCut(this.rOpen, t0)) this.onCut(cx, Date.now(), "timer"); }); } catch {}
  }
  // #280: the draw opened at this.rOpen never came back: log it (true age, the last checkpoint), go lite for a while (backed off when cuts repeat, see cutPlan) and redraw. `by` = what noticed it.
  onCut(cx, now, by) {
    const open = this.rOpen, last = this.rStep;
    this.diag(`render cut off: started ${now - open}ms ago, cap=${this.lastCap ?? MAX_ENTRIES}, text views so far=${this.tvN ?? 0}, why=${this.rWhy || "?"}, shared=[${sharedSince(SHARED_LOG, open).join(",")}], reads=${SH.n}x/${SH.ms}ms, md=${this.mdN ?? 0} lag=${this.mdLag ?? 0}, last step=${last ? stepText([last]) : "none"}, by=${by}`); // #255: what asked for the cut draw, and the shared keys written around it
    this.rOpen = 0; shEnd(); // #267: the cut draw's shared copies are not served any more
    const plan = this.degrade(cx, "cut", now);
    if (window()?.visible === false) return; // a hidden window draws nothing; the next draw after it shows again is lite or normal by the clock
    if (plan.redrawMs <= 0) this.ask(cx, "cut");
    else { try { cx.timer.after(plan.redrawMs, () => { if (window()?.visible !== false && !this.rOpen) this.ask(cx, "cut"); }); } catch {} }
  }
  // #280: draws are lite until liteUntil (cutPlan: longer for each repeat), then ONE normal redraw (only the newest timer fires; a restore draw that is cut again backs off further, so it cannot loop).
  degrade(cx, kind, now) {
    const plan = cutPlan(kind === "cut" ? this.cutHist : this.budgetHist, now, kind === "cut" ? LITE_MAX_MS : BUDGET_LITE_MAX_MS);
    if (kind === "cut") this.cutHist = plan.hist; else this.budgetHist = plan.hist;
    this.liteUntil = Math.max(Number(this.liteUntil) || 0, now + plan.liteMs);
    const tok = this.liteTok = (this.liteTok ?? 0) + 1;
    try { cx.timer.after(plan.liteMs + 40, () => { if (tok === this.liteTok && window()?.visible !== false && !this.rOpen) { this.liteUntil = 0; this.ask(cx, "lite-end"); } }); } catch {}
    return plan;
  }

  // ---- redraw gating (a drag-select must not be rebuilt under the pointer) and the pin to the newest
  pinTick(cx) {
    this.guardAll();
    if (this.dirty && !quietNow(this.ui, Date.now()) && gapOk(this) && burstOk(this)) { this.dirty = false; this.burst0 = 0; this.noteReq(this.dirtyWhy || "held"); this.dirtyWhy = ""; try { cx.notify(); } catch {} }
    // #181: a render the host cut off never reaches the end of render(), so its breadcrumb is still set: log it once and draw again (the list keeps its full length: a shorter list left an empty gap under the bubbles, and the cuts went on at 4 entries anyway).
    // #280: the fallback only: armCut's timer normally saw it ~RECOVER_MS after the draw began.
    const nowCut = Date.now();
    if (renderCut(this.rOpen, nowCut)) this.onCut(cx, nowCut, "tick");
    this.lateTick(nowCut);
    if (this.spGitDue?.length && !this.rOpen) this.spGitRun(cx); // #313: fallback when the after-draw timer did not run
    this.threadJumpTick(cx); // #324
    if (!this.scroll || !this.drawnAt) return;
    try {
      const o = this.scroll.offset(), vp = this.scroll.viewport_size(), ct = this.scroll.content_size();
      // Just after a 더 보기 / 접기 click the draw has not happened yet: the numbers are the old layout's, so the pin is not restored from them (#54).
      // It holds until the handle shows a different content height (the new layout has landed) or 1.5s passed; then the pin is read afresh from where
      // the view really is, without a go.
      if (this.reading) {
        if (Math.abs(ct.height - this.reading.ch) <= 1 && Date.now() - this.reading.at < 1500) return;
        this.reading = null;
        this.pin = { pinned: o.y + vp.height >= ct.height - PIN_SLACK, ct: ct.height, vh: vp.height };
        return;
      }
      const r = pinStep(this.pin, { y: o.y, vh: vp.height, ch: ct.height });
      // A scroll that is held back (drag / selection) leaves the pin as it was: pinned and the old content height stay, so the next tick after the
      // release still sees the growth and goes to the bottom (storing r.ct now would turn it into "pinned: false").
      if (r.go && quietNow(this.ui, Date.now())) return;
      this.pin = { pinned: r.pinned, ct: r.ct, vh: r.vh };
      // A tick that goes to the bottom is mid-move: o.y is the old offset against the new height, so the button is judged on the next tick (no flash).
      if (!r.go) this.syncJump(cx, jumpShown(o.y, vp.height, ct.height));
      if (r.go) { this.pinCh = ct.height; this.diag(`pin: tick go y=${Math.round(o.y)} vh=${Math.round(vp.height)} ch=${Math.round(ct.height)}`); this.scroll.scroll_to_item(this.lastIdx); }
    } catch {}
  }

  // #255: from pinTick: the shared writes a draw queued go out once no draw is open and the gap allows (only values that differ), and the redraw
  // reasons counted since whyAt are written as one diag line every WHY_MS.
  lateTick(now) {
    if (this.lateQ?.size && !this.rOpen && gapOk(this)) { const done = lateFlush(this.lateQ, (k) => shared(k), putShared); if (done.length) this.noteReq(`late:${done.join(",")}`); }
    if (now - (this.whyAt ?? 0) < WHY_MS) return;
    const line = whySummary(this.whys);
    this.whys = {};
    this.whyAt = now;
    if (line) this.diag(line);
  }

  // #72: the jump button follows the scroll position: a redraw only when it has to appear or go away.
  syncJump(cx, on) {
    if (on === Boolean(this.jump)) return;
    this.jump = on;
    this.softNotify(cx, "jump");
  }
  // The button: back to the newest bubble, and the view follows again from there (pinned) like at the bottom.
  jumpToEnd(c) {
    try {
      const o = this.scroll.offset(), vp = this.scroll.viewport_size(), ct = this.scroll.content_size();
      this.reading = null;
      this.pinCh = 0;
      this.pin = { pinned: true, ct: ct.height, vh: vp.height };
      this.jump = false;
      this.diag(`pin: jump y=${Math.round(o.y)} vh=${Math.round(vp.height)} ch=${Math.round(ct.height)}`);
      this.scroll.scroll_to_item(this.lastIdx);
    } catch {}
    try { c.timer.after(80, () => { if (!quietNow(this.ui, Date.now())) this.pinGo(this.lastIdx, "jump"); }); } catch {}
    c.notify();
  }

  // One catch-up call after a draw: scroll to the row `last` only while the content grew since the last call and the view is not at its end (see
  // pinCall; the numbers are those of the layout that exists by then). `why` names the caller in diag.log (rate-limited by diag's own queue).
  pinGo(last, why) {
    try {
      const o = this.scroll.offset(), vp = this.scroll.viewport_size(), ct = this.scroll.content_size();
      const m = { y: o.y, vh: vp.height, ch: ct.height };
      const go = pinCall(m, this.pinCh);
      this.pinCh = m.ch; // the height this look saw: a later look with the same height has nothing new to catch up on
      if (!go) { if (m.y + m.vh < m.ch - PIN_SLACK) this.pin = { ...this.pin, pinned: false }; return; } // #183: a view left above the end is no longer pinned: no more catch-up calls from this draw
      this.diag(`pin: ${why} go y=${Math.round(m.y)} vh=${Math.round(m.vh)} ch=${Math.round(m.ch)}`);
      this.scroll.scroll_to_item(last);
    } catch {}
  }

  // The pointer, seen by the window itself (passively, even over a TextView that takes its own presses): a left button held anywhere in the
  // desk is a press, so redraws and the bottom pin wait until it is released. The press gate used to live on the list's own mouse-down,
  // which a TextView that handles the press itself never lets through - the pin and redraws then ran under a drag and dropped the selection.
  pointer(e, cx) {
    if (this.rdrag) { this.roomDrag(e, cx); return; }
    if (this.tdrag) { this.threadDrag(e, cx); return; }
    if (this.spPress != null && e?.pressed_button !== "left") this.spDragEnd(cx); // #243: a space press released somewhere no row saw
    if (e?.pressed_button === "left") { if (!this.ui.press) this.diag("press (left held, window move)", cx); this.ui.press = true; this.ui.pressAt = Date.now(); return; }
    if (this.ui.press) { this.diag("release (move without button)", cx); this.ui.press = false; if (this.dirty) this.softNotify(cx, "held"); }
  }
  // Diagnostics for the leader (the person does not read consoles): lines are buffered and written by inbox.cjs in one call at most every 2s
  // to <app root>/data/inbox/diag.log (capped, 0600). Ids and lengths only, never message text.
  // A view id for the diagnostics: a kind (its leading letters, "tl", "pp"...) and an 8-hex hash. Never the id itself: a timeline id holds the message text.
  diagId(id) {
    const s = String(id ?? "");
    let h = 5381;
    for (const ch of s) h = (Math.imul(h, 33) ^ ch.codePointAt(0)) >>> 0;
    return `${s.match(/^[A-Za-z]{1,8}/)?.[0] ?? "?"}~${h.toString(16).padStart(8, "0")}`;
  }
  // Only queues a line; flushDiag (a timer started in init, on the view's own cx) writes it. A caller never needs a timer of its own: render,
  // selection and pointer callbacks may carry a cx without .timer, which once made every line vanish.
  // #255: an on_hover handler that writes how long the pointer rested and how many draws happened meanwhile (a tooltip needs a half-second rest): no redraw.
  hoverDiag(tag) {
    return (on) => {
      const now = Date.now();
      if (on) { this.hov = { tag, at: now, n: this.drawN ?? 0 }; return; }
      const h = this.hov; this.hov = null;
      if (h && h.tag === tag && now - h.at >= 300) this.diag(`hover ${tag}: ${now - h.at}ms, draws meanwhile=${(this.drawN ?? 0) - h.n}`);
    };
  }
  diag(msg, _cx) {
    try {
      const q = (this.diagQ ??= []);
      if (q.length < 40) q.push(`${new Date().toISOString()} ${msg}`);
    } catch {}
  }
  flushDiag() {
    try {
      if (this.diagBusy && Date.now() - (this.diagBusyAt ?? 0) < 15000) return; // a write that hung does not block the log for good
      const out = (this.diagQ ??= []).splice(0);
      if (!out.length) return;
      this.diagBusy = true;
      this.diagBusyAt = Date.now();
      Promise.resolve(exec("node", [HELPER(), "diag", JSON.stringify(out)], { timeout: 5000 })).catch(() => {}).then(() => { this.diagBusy = false; });
    } catch { this.diagBusy = false; }
  }
  // A press the list itself got (one a TextView did not take): counted against a settled selection and logged.
  listDown(e) {
    if (this.selMark) this.selMark.downs++;
    this.diag(`press (list mouse down), click ${e?.click_count ?? "?"}${this.ui.selAt && this.selMark ? `, ${Date.now() - this.ui.selAt}ms after the last settle` : ""}`);
  }
  // #74: the draft mirror. keep(): copy what a box holds (text, tokens, cursor) after each change. wipe(): the mod's own clear (send, a stale
  // draft): the mirror is emptied first so the clear is not taken for a loss. guard(): a box that is empty while the mirror holds text and no
  // key of the person's came just before was emptied by something else (a rebuild of the view): the text and the cursor are put back.
  keep(key, st, value) {
    try {
      const text = value ?? st.value();
      if (text === "") { this.mirror.delete(key); return; }
      let content = null, range = null;
      try { content = st.content(); } catch {}
      try { range = st.selected_range(); } catch {}
      this.mirror.set(key, { text, content, range });
    } catch {}
  }
  // #66: the chat box holds the draft of the room shown. When the room changes (a click on a room, or the shown room moving by itself) the box's
  // text, mention chips, cursor and pictures go to that room's slot and the new room's slot comes back (or an empty box). Sending clears only the
  // box of the room shown, so another room's draft is untouched. Idempotent: called with the room already shown it does nothing.
  syncRoom(pick) {
    if (pick == null) return;
    const th = this.nav?.thread; // #219: an open leader thread has its own draft slot (room + leader)
    if (th) {
      const old = `${pick}\u0001t:${th}`; // #281: a slot kept under the card's "lead:<name>" before the two opens shared one
      pick = draftThreadKey(pick, th);
      if (old !== pick && this.roomDrafts.has(old) && !this.roomDrafts.has(pick) && this.draftRoom !== old) {
        const m = new Map(this.roomDrafts); m.set(pick, m.get(old)); m.delete(old); this.roomDrafts = m;
      }
    }
    if (pick === this.draftRoom) return;
    const from = this.draftRoom;
    this.draftRoom = pick;
    if (from == null) return; // first look: the box was never anyone else's
    let cur = null;
    try { cur = { text: this.chat.value(), content: this.chat.content(), range: this.chat.selected_range(), pics: this.pics.slice() }; } catch {}
    const r = swapDraft(this.roomDrafts, from, pick, cur);
    this.roomDrafts = r.map;
    this.menu = null;
    this.heldAt = 0;
    this.mirror.delete("chat"); // the swap below is the mod's own write, not a loss
    try {
      if (r.load) {
        try { this.ownSet(this.chat, r.load.content ?? r.load.text); } catch { this.ownSet(this.chat, r.load.text); }
        if (r.load.range) this.chat.set_selected_range(r.load.range);
      } else this.ownSet(this.chat, "");
    } catch {}
    this.pics = r.load?.pics ?? [];
    this.picBusy = this.picBusyBy.get(pick) ?? 0;
    try { this.lastValue = this.chat.value(); this.core = editCore(this.lastValue); } catch {}
    this.brk = null;
    this.keep("chat", this.chat);
    this.settleAt = Date.now();
    this.diag(`draft: room switched, ${r.load ? `restored ${String(r.load.text).length} chars` : "empty box"}`);
  }
  // #226: Backspace right after a mention chip. The box keeps a chip as a token over its text; a Backspace that took only part of that text (or left
  // the token entry behind) is finished here: the chip's whole range and its token go in one step and the cursor sits where the chip began
  // (chipErase, against the mirror of the last change). A box that a Backspace emptied of its one chip is not put back either (chipOnly in draftWiped).
  // Returns the box text after the fix. The key itself never reaches inputKey (the widget's Backspace binding stops it), so this works from the change.
  chipCut(value, c) {
    const m = this.mirror?.get("chat");
    if (!m?.content?.tokens?.length) return value;
    let now = null;
    try { now = this.chat.content(); } catch { return value; }
    const cut = chipErase(m.content, now, m.range);
    if (!cut) return value;
    this.diag(`chip: Backspace took the whole mention chip (${cut.gone} chars)`, c);
    this.mirror.delete("chat"); // the write below is the mod's own, not a loss
    try {
      this.ownSet(this.chat, cut.tokens.length ? { text: cut.text, tokens: cut.tokens } : cut.text);
      this.chat.set_selected_range({ start: cut.at, end: cut.at });
    } catch {}
    try { return this.chat.value(); } catch { return cut.text; }
  }
  wipe(key, st) {
    this.mirror.delete(key);
    if (key === "chat") this.draftDue = 1; // #138 (1 = DRAFT_NOW, a plain number: this method is run on its own in tests): a cleared box (sent, stale) leaves no draft behind, at once: a re-init right after must not bring the sent text back
    try { this.ownSet(st, ""); } catch {}
  }
  guard(key, st, value) {
    const m = this.mirror.get(key);
    let v = value;
    if (v === undefined) { try { v = st.value(); } catch { return false; } }
    if (!draftWiped(m, v, this.keyAt, Date.now())) {
      if (m && v === m.text) { try { m.range = st.selected_range(); } catch {} } // #162: remember a selection (no change event) so a select-all + Backspace is known as the person's
      return false;
    }
    try {
      this.ownSet(st, m.content ?? m.text);
      if (m.range) st.set_selected_range(m.range);
    } catch { try { this.ownSet(st, m.text); } catch {} }
    this.diag(`draft restored in ${key === "chat" ? "chat" : "answer box"} (${m.text.length} chars)`);
    return true;
  }
  // #138: the unsent chat text survives a re-init of the mod. The file is the room drafts written down (the box of the room shown + roomDrafts, text and cursor only),
  // not a second store; it is read once at start (loadDraft), applied at the first look at the room (applyDraft, from syncRoom) and kept up to date by draftTick.
  draftDirty() {
    const now = Date.now();
    if (!this.draftSince) this.draftSince = now;
    this.draftDue = this.draftDue === DRAFT_NOW ? DRAFT_NOW : Math.min(now + DRAFT_SAVE_MS, this.draftSince + DRAFT_WAIT_MS);
  }
  draftTick() {
    const now = Date.now();
    this.applyDraft(); // once, as soon as the file is read and the room is known (the first draw sets it)
    if (this.focusWant) {
      if (now > this.focusWant) this.focusWant = 0; // the first draw did not come in time: the keyboard is not taken later
      else if (this.drawnAt && now - this.drawnAt < 2000) { // the box is on screen: once
        this.focusWant = 0;
        if (!this.chatFocus) { try { this.chat.focus(); this.diag("draft: the chat box had the keyboard before the restart, given back"); } catch {} }
      }
    }
    if (this.chatFocus && !this.draftDue && now - this.draftWroteAt >= DRAFT_BEAT_MS) this.draftDue = DRAFT_NOW; // keeps "focus" fresh in the file
    if (!this.draftDue || now < this.draftDue || this.draftBusy) return;
    this.saveDraft(now);
  }
  saveDraft(now = Date.now()) {
    this.draftDue = 0;
    this.draftSince = 0;
    if (!this.draftReady || this.draftRoom == null) return;
    let text = "", range = null;
    try { text = this.chat.value(); } catch {}
    try { range = this.chat.selected_range(); } catch {}
    const rooms = {};
    let total = 0;
    for (const [room, d] of [[this.draftRoom, { text, range }], ...[...this.roomDrafts].reverse()]) { // the room shown first, then the newest others
      if (typeof d?.text !== "string" || d.text === "" || room in rooms) continue;
      const t = cutHead(d.text, DRAFT_TEXT_MAX); // #147: the helper's own caps, so a pasted wall of text is not sent just to be cut there
      if (total + t.length > DRAFT_TOTAL_MAX) continue;
      total += t.length;
      rooms[room] = { text: t, range: d.range ?? null };
    }
    const snap = { rooms, focus: this.chatFocus };
    const empty = !snap.focus && !Object.keys(rooms).length;
    if (empty && !this.draftOwn) return; // nothing of ours to remove
    const sig = JSON.stringify(snap);
    if (sig === this.draftSig && !(snap.focus && now - this.draftWroteAt >= DRAFT_BEAT_MS)) return;
    this.draftSig = sig;
    this.draftWroteAt = now;
    this.draftOwn = !empty;
    this.draftBusy = true;
    const done = (ok) => { this.draftBusy = false; if (!ok) this.draftSig = ""; }; // a failed write is tried again with the next change
    try { this.writeDraft(sig).then(done, () => done(false)); } catch { done(false); }
  }
  // #147: one `draft-write` for a short snapshot, else `draft-part` calls one after the other (a piece never cuts a surrogate pair). -> true when the helper did not fail.
  // `draft-write` answers "none" when there was nothing to clear (fine); a missing or unreadable answer, "failed" and, for a piece, "none" are failures.
  async writeDraft(sig) {
    const ok = (r, piece) => { if (r?.code !== 0) return false; try { const v = JSON.parse(r.stdout).r; return v !== "failed" && !(piece && v === "none"); } catch { return false; } };
    if (sig.length <= DRAFT_ARG_MAX) return ok(await exec("node", [HELPER(), "draft-write", sig], { timeout: 5000 }));
    const parts = [];
    for (let i = 0; i < sig.length;) { let j = Math.min(sig.length, i + DRAFT_ARG_MAX); if (j < sig.length && /[\uD800-\uDBFF]/.test(sig[j - 1])) j--; parts.push(sig.slice(i, j)); i = j; }
    if (parts.length > DRAFT_PARTS_MAX) return false;
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    for (let i = 0; i < parts.length; i++) if (!ok(await exec("node", [HELPER(), "draft-part", id, `${i}/${parts.length}`, parts[i]], { timeout: 5000 }), true)) return false;
    return true;
  }
  loadDraft() {
    const done = (j) => { this.draftSaved = j; this.draftLoaded = true; this.applyDraft(); };
    try {
      Promise.resolve(exec("node", [HELPER(), "draft-read"], { timeout: 4000 })).then((r) => {
        let j = null;
        try { if (r.code === 0) j = JSON.parse(r.stdout); } catch {}
        done(j);
      }, () => done(null));
    } catch { done(null); }
  }
  // Runs (from draftTick) once the file is read and the room is known. A box the person has already typed in keeps its text.
  applyDraft() {
    if (!this.draftLoaded || this.draftReady || this.draftRoom == null) return;
    this.draftReady = true;
    const s = this.draftSaved;
    this.draftSaved = null;
    const rooms = s && typeof s.rooms === "object" && s.rooms ? s.rooms : {};
    for (const [room, d] of Object.entries(rooms)) { // the other rooms' drafts go where syncRoom looks for them
      if (room === this.draftRoom || this.roomDrafts.has(room) || typeof d?.text !== "string" || d.text === "") continue;
      this.roomDrafts.set(room, { text: d.text, content: null, range: d.range ?? null, pics: [] });
    }
    const d = rooms[this.draftRoom];
    let cur = "";
    try { cur = this.chat.value(); } catch {}
    if (d && typeof d.text === "string" && d.text !== "" && cur === "") {
      this.mirror.delete("chat"); // the restore is the mod's own write, not a loss
      try {
        this.ownSet(this.chat, d.text);
        const n = [...d.text].length;
        if (d.range && d.range.start <= d.text.length && d.range.end <= d.text.length) this.chat.set_selected_range(d.range);
        else if (n) this.chat.set_selected_range({ start: d.text.length, end: d.text.length });
      } catch {}
      try { this.lastValue = this.chat.value(); this.core = editCore(this.lastValue); } catch {}
      this.keep("chat", this.chat);
      this.diag(`draft: restored ${d.text.length} chars after a restart`);
    }
    this.draftOwn = Object.keys(rooms).length > 0 || Boolean(s?.focus);
    if (s?.focus) this.focusWant = Date.now() + DRAFT_FOCUS_WAIT_MS;
    this.draftDirty();
  }
  // Every box is looked at once per draw and once per poll tick, so a loss that raised no change event is mended within a tick.
  guardAll() {
    this.guard("chat", this.chat);
    for (const [k, st] of this.inputs) this.guard(k, st);
  }

  // A held Enter whose second Enter never came (the person kept typing): the "한 번 더 Enter" hint goes away. The redraw respects the selection hold.
  heldTick(c) {
    if (this.heldAt && !holdShown(this.editAt, this.heldAt)) { this.heldAt = 0; this.softNotify(c, "held-enter"); }
  }

  // The mod's own clear of a list selection (a press in the list, a press outside): the selection state and the diag mark go together, so no
  // "redraw while a selection is settled" line is written for a selection that is already gone.
  dropSel() {
    this.ui.sels.clear();
    this.ui.sel = false;
    this.selMark = null;
  }

  // One count per draw; a draw under a settled selection is logged (it would show a redraw that could clear the selection).
  noteRedraw(cx) {
    this.renderN = (this.renderN ?? 0) + 1;
    if (this.selMark) this.diag(`redraw #${this.renderN} while a selection is settled (${Date.now() - this.ui.selAt}ms after the settle)`, cx);
  }

  pointerUp(cx, e) {
    const out = this.pressOut; // #233: read and cleared first, so no release (a drag's, a right button's) leaves it standing for the next press
    this.pressOut = false; this.inputAt = Date.now(); // #255: a click's redraw counts as "user"
    if (this.rdrag) { this.roomDragEnd(cx); return; }
    if (this.tdrag) { this.threadDragEnd(cx); return; }
    // A release seen after a settled selection is the clue to what cleared it: a press-and-release a moment after the settle is a second click
    // (the native view clears a selection on any press), not a redraw. Counts and ms only.
    const m = this.selMark, ago = this.ui.selAt ? Date.now() - this.ui.selAt : -1;
    if (m) { m.ups++; m.click = e?.click_count ?? 0; }
    this.diag(`release (window mouse up)${e?.click_count ? `, click ${e.click_count}` : ""}${m && ago >= 0 ? `, ${ago}ms after the last settle` : ""}`, cx);
    this.ui.press = false;
    if (this.dirty && !this.ui.sel) this.softNotify(cx, "held");
    if (this.shellOn && !out && this.shellHover !== false) this.navFocusSoon(cx); // #233: a press inside the shell that left no text box with the keyboard gives the shell the keyboard (Esc then reaches navKey)
  }
  // #233: after NAV_FOCUS_MS (the text boxes report their focus by then), the shell takes the keyboard unless a drawn text box has it, a selection
  // is held (the TextView that holds it has the keyboard for Cmd+C, and inside the shell an Esc still reaches navKey), a new press is going on, or
  // the mod just gave the keyboard to a terminal (keysAway: 터미널 보기, a send's paste). Only the last release's timer acts. true = it took it.
  // A click on a dialog's chip leaves its text box with the keyboard, so typing goes on there.
  keepTyping(st) { try { st?.focus(); } catch {} }
  navFocusSoon(cx) {
    if (!this.navH) return;
    const gen = this.navGen = (this.navGen ?? 0) + 1;
    try { cx.timer.after(NAV_FOCUS_MS, () => { if (gen === this.navGen) this.navFocus(); }); } catch {}
  }
  navFocus() {
    const h = this.navH;
    if (!h || !this.shellOn || this.ui.sel || this.ui.press) return false;
    if (this.chDlg || this.qs || this.tpl?.edit || this.tpl?.run) return false; // a dialog is open: a click on its chips must not take the keyboard from its box (and break a Hangul composition)
    if (Date.now() - keysAwayAt < NAV_TERM_MS) return false;
    if (overlayTyping()) { this.diag("nav focus skipped: a text box in a window over the shell has the keyboard"); return false; }
    const k = this.kbBox;
    if (k && this.kbDrawn?.has(k.st)) return false;
    if (this.chatFocus && this.kbDrawn?.has(this.chat)) return false;
    try { if (h.is_focused()) return false; } catch {}
    try { h.focus(); this.diag("nav focus: the shell took the keyboard"); return true; } catch { return false; }
  }
  // #233: follows which text box has the keyboard (its focus / blur events) and when it was last edited (for escIme). Once per state.
  kbWatch(st, kind, key = "") {
    if (!st || (typeof st !== "object" && typeof st !== "function")) return;
    const seen = this.kbSeen ?? (this.kbSeen = new WeakSet());
    if (seen.has(st)) return;
    seen.add(st);
    try { st.on("focus", () => { this.kbBox = { st, kind, key, at: 0 }; }); } catch {}
    try { st.on("blur", () => { if (this.kbBox?.st === st) this.kbBox = null; }); } catch {}
    try { st.on("change", () => { if (this.kbBox?.st === st && !this.ownEdit(st)) this.kbBox.at = Date.now(); }); } catch {}
  }
  // #233: the mod's own set_value (a draft put back, a chip, a wipe): its change event is not the person's typing, so escIme does not count it.
  // Its change may arrive inside the call or a moment later (OWN_EDIT_MS).
  ownSet(st, v) {
    const was = this.ownSetting;
    this.ownSetting = st;
    this.ownSetAt = { st, at: Date.now() };
    try { return st.set_value(v); } finally { this.ownSetting = was; }
  }
  ownEdit(st) { return this.ownSetting === st || (this.ownSetAt?.st === st && Date.now() - this.ownSetAt.at < OWN_EDIT_MS); }
  // #233: the dialog and template fields on screen (their states are made elsewhere): watched, and counted as drawn in this draw.
  kbScan() {
    const fields = (o, kind) => {
      if (!o || typeof o !== "object") return;
      for (const [key, st] of Object.entries(o)) {
        if (st && typeof st.on === "function" && typeof st.value === "function") { this.kbWatch(st, kind, key); this.kbDrawn?.add(st); }
      }
    };
    fields(this.chDlg, "dialog");
    fields(this.tpl?.edit, "field");
    fields(this.tpl?.run, "field");
  }

  // A background redraw: held back while a selection or a press is held (pinTick lets it go afterwards).
  // #255: `why` is a short tag counted by render() (see whySummary); a held-back redraw keeps the first tag until pinTick sends it.
  softNotify(cx, why = "?") {
    const now = Date.now();
    if (burstWhy(why)) { if (!this.dirty) this.burst0 = 0; this.burstAt = now; this.burst0 ||= now; } // #255: one draw per burst of host changes (burstOk)
    if (quietNow(this.ui, now) || !gapOk(this) || !burstOk(this, now)) { this.dirty = true; this.dirtyWhy ||= why; return; } // pinTick sends it once the gap has passed
    this.dirty = false; this.burst0 = 0;
    this.noteReq(this.dirtyWhy || why);
    this.dirtyWhy = "";
    try { cx.notify(); } catch {}
  }

  // #255: the reason a draw starting at `now` is counted under: this view's own request since the last draw, else this mod's own shared write since
  // then ("shared"), else the person's input just before ("user"), else "external" (another mod's setShared, a host change).
  drawWhy(now) {
    const since = this.rAt ?? 0, last = SHARED_LOG[SHARED_LOG.length - 1];
    this.rAt = now;
    if (this.whyQ) return this.whyQ;
    if (last && last.at >= since) return `shared:${last.key}`;
    return now - Math.max(this.inputAt ?? 0, this.keyAt ?? 0, this.ui?.pressAt ?? 0) < INPUT_WHY_MS ? "user" : "external";
  }

  // #255: a shared value as this view's draws see it: the shared one with the writes a draw queued (lateQ) over it.
  lateGet(key) { let cur; try { cur = sharedNow(key); } catch {} return lateRead(this.lateQ, key, cur); }
  // #255: a shared write wanted inside a draw: queued for pinTick (lateTick), seen at once through lateGet.
  lateWant(key, v, mode = "set") { SHARED_EPOCH++; let base; try { base = sharedNow(key); } catch {} lateSet(this.lateQ ??= new Map(), key, v, mode, base); }

  // #255: a redraw this view asks for: the first reason since the last draw is the one render() counts.
  noteReq(why) { this.whyQ ||= String(why || "?"); }
  // #255: a direct cx.notify() from a timer or an async callback, with its reason.
  ask(cx, why) { this.noteReq(why); try { cx.notify(); } catch {} }

  // A TextView's selection settled (sel) or cleared (null): only the hold on background redraws (ui.sel / selAt) and the diag.log lines, which
  // show whether a drag-copy sees the selection come and go (the range is logged when the app sends one). Nothing is painted for a selection.
  onSel(id, sel, cx) {
    this.ui.selEvents = (this.ui.selEvents ?? 0) + 1; // how often a TextView reported a selection at all (see the console line)
    const did = this.diagId(id), now = Date.now();
    const held = this.ui.selAt ? now - this.ui.selAt : -1; // ms since the last settle (a clear's age)
    const rg = sel ? selRangeOf(sel, Infinity) : null;
    this.diag(sel
      ? `selection settled in ${did} id=${String(id).slice(0, 40)}: ${String(sel.text ?? "").length} chars, range ${rg ? `${rg.start}-${rg.end}` : "missing"} (#${this.ui.selEvents})`
      : `selection cleared in ${did} id=${String(id).slice(0, 40)}${held >= 0 ? `, ${held}ms after the last settle` : ""}${this.selMark ? `; since the settle: ${(this.renderN ?? 0) - this.selMark.renders} redraws, ${this.selMark.ups} mouse ups, ${this.selMark.downs} list presses${this.selMark.click ? `, last click ${this.selMark.click}` : ""}` : ""} (#${this.ui.selEvents})`, cx);
    try { console.log(`[inbox] selection ${sel ? `settled in ${did}: ${String(sel.text ?? "").length} chars` : `cleared in ${did}`} (#${this.ui.selEvents})`); } catch {}
    if (sel) this.ui.sels.set(id, true); else this.ui.sels.delete(id);
    this.ui.sel = this.ui.sels.size > 0;
    if (sel) { this.ui.selAt = now; this.selMark = { renders: this.renderN ?? 0, ups: 0, downs: 0, click: 0 }; } else this.selMark = null;
    this.ui.press = false;
    if (this.dirty) this.softNotify(cx, "held"); // a redraw held back by the selection or a press goes out once nothing holds it (pinTick too)
  }

  // ---- pictures in the box
  // `key` is null for the PO box, or a leader name for that leader's answer box: every picture path below takes it, so the two boxes share one code.
  picsOf(key = null) { return key == null ? this.pics : (this.replyPics.get(key) ?? []); }
  busyOf(key = null) { return key == null ? this.picBusy : (this.replyBusy.get(key) ?? 0); }
  setPics(key, list) {
    if (key == null) this.pics = list;
    else if (list.length) this.replyPics.set(key, list);
    else this.replyPics.delete(key);
  }
  // The PO box's reads are counted per room (`room` = the room the read started in), and only the room shown sees its own count: a read that
  // started in another room never blocks sending or shows "reading…" here.
  bumpBusy(key, n, room = this.draftRoom) {
    if (key == null) {
      const v = Math.max(0, (this.picBusyBy.get(room) ?? 0) + n);
      if (v) this.picBusyBy.set(room, v); else this.picBusyBy.delete(room);
      this.picBusy = this.picBusyBy.get(this.draftRoom) ?? 0;
      return;
    }
    const v = Math.max(0, (this.replyBusy.get(key) ?? 0) + n);
    if (v) this.replyBusy.set(key, v); else this.replyBusy.delete(key);
  }
  // A picture or file for the PO box goes to the room the read STARTED in: when that room is not shown any more it joins that room's saved draft.
  // `args` is ["clipimg"], ["addimg", f] or ["addfile", f] (#179: a file is any non-picture file; the list holds {path, w, h} pictures and {path, size, file: true} files, each kind capped).
  async addPic(args, c, key = null, room = this.draftRoom) {
    const isFile = args[0] === "addfile";
    this.bumpBusy(key, 1, room);
    try { c.notify(); } catch {}
    try {
      const r = await exec("node", [HELPER(), ...args], { timeout: 20000 });
      if (r.code !== 0) throw new Error((r.stderr || "").trim().split("\n").pop() || `종료 코드 ${r.code}`);
      const o = JSON.parse(r.stdout);
      if (!o?.path) throw new Error(isFile ? "파일이 아니거나 20 MB를 넘습니다(폴더·바로가기는 붙일 수 없습니다)" : "그림이 없습니다");
      if (!isFile && o.w > 0 && o.h > 0) this.imgd.set(o.path, [o.w, o.h]);
      const away = key == null && room !== this.draftRoom;
      const slot = away ? this.roomDrafts.get(room) : null;
      const cur = away ? (slot?.pics ?? []) : this.picsOf(key);
      const pic = isFile ? { path: o.path, size: o.size ?? 0, file: true } : { path: o.path, w: o.w ?? 0, h: o.h ?? 0 };
      if (cur.filter((x) => Boolean(x.file) === isFile).length >= (isFile ? MAX_FILES : MAX_IMGS)) this.say(isFile ? `파일은 한 번에 ${MAX_FILES}개까지 붙일 수 있습니다.` : `그림은 한 번에 ${MAX_IMGS}장까지 붙일 수 있습니다.`, true);
      else if (!cur.some((x) => x.path === o.path)) {
        if (away) this.roomDrafts.set(room, { text: "", ...(slot ?? {}), pics: [...cur, pic] });
        else this.setPics(key, [...cur, pic]);
      }
      this.msg = null;
    } catch (e) { this.say(`${isFile ? "파일을" : "그림을"} 붙이지 못했습니다: ${cutHead(String(e?.message ?? e), 140)}`, true); }
    finally { this.bumpBusy(key, -1, room); this.noteReq?.("pic"); try { c.notify(); } catch {} }
  }
  // Files (any kind) picked, dropped or found on the clipboard: a picture file takes the picture path, every other file the file path (#179).
  async addPaths(paths, c, key = null, room = this.draftRoom) {
    for (const f of (Array.isArray(paths) ? paths : []).filter((x) => typeof x === "string" && x).slice(0, MAX_IMGS + MAX_FILES)) await this.addPic([IMG_EXT.test(f) ? "addimg" : "addfile", f], c, key, room);
  }
  // Cmd+V found no text (paste_other): files copied in the file manager first (`clipfiles`), else a picture on the clipboard. A helper that fails or finds no file falls through to the picture.
  async pastePic(c, key = null) {
    const room = this.draftRoom;
    let paths = [];
    this.bumpBusy(key, 1, room);
    try { c.notify(); } catch {}
    try {
      const r = await exec("node", [HELPER(), "clipfiles"], { timeout: 8000 });
      const o = r.code === 0 ? JSON.parse(r.stdout) : null;
      if (Array.isArray(o?.paths)) paths = o.paths;
    } catch {}
    finally { this.bumpBusy(key, -1, room); }
    return paths.length ? this.addPaths(paths, c, key, room) : this.addPic(["clipimg"], c, key, room);
  }
  async pickPics(c, key = null) {
    const room = this.draftRoom; // the room the file button was pressed in
    let files = null;
    try { files = await pickFiles({ prompt: "그림·파일 붙이기", multiple: true }); } catch (e) { this.say(`파일을 고르지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); try { c.notify(); } catch {} return; }
    await this.addPaths(files, c, key, room);
  }
  // A drop attaches each file once: if the host also bubbled the same drop to a parent handler, the repeat (same files, a moment later) is ignored.
  dropPics(paths, c, key = null) {
    const sig = (Array.isArray(paths) ? paths : []).join("\n"), now = Date.now();
    if (this.dropLast && this.dropLast.sig === sig && now - this.dropLast.at < 400) return Promise.resolve();
    this.dropLast = { sig, at: now };
    return this.addPaths(paths, c, key);
  }
  removePic(i, c, key = null) { this.setPics(key, this.picsOf(key).filter((_x, k) => k !== i)); try { c.notify(); } catch {} }

  // The chips of a box (a picture's thumbnail, a file's badge, name and size; each with ✕) and the "reading…" note, or null when it holds nothing. One drawing for both boxes; `pre` keeps the ids apart.
  picRow(t, key = null) {
    const pics = this.picsOf(key);
    const busy = this.busyOf(key);
    if (!pics.length && !busy) return null;
    const pre = key == null ? "pic" : `rpic-${key}`;
    return h_flex().gap(6).items_center().flex_wrap()
      .children(pics.map((x, i) => h_flex().id(`${pre}-${i}`).flex_none().h(fz(44)).pl(4).pr(6).gap(6).items_center().rounded(8).bg(t.raised).border(1).border_color(t.border)
        .child(x.file ? this.fileBadge(t, fileName(x.path)) : this.thumb(t, x))
        .child(div().max_w(x.file ? 150 : 110).truncate().text_size(fz(10.5)).text_color(t.muted).child(x.file ? fileName(x.path) : String(x.path).split(/[\\/]/).pop()))
        .when(x.file && x.size > 0, (el) => el.child(div().flex_none().text_size(fz(10)).text_color(t.dim).child(sizeText(x.size))))
        .child(div().id(`${pre}-x-${i}`).px(4).rounded(5).text_size(fz(12)).text_color(t.dim).cursor_pointer().on_mouse_down("left", stop)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, c) => this.removePic(i, c, key)).tooltip(x.file ? "이 파일 빼기" : "이 그림 빼기").child("✕"))))
      .when(busy > 0, (x) => x.child(div().text_size(fz(10.5)).text_color(t.dim).child("그림·파일을 읽는 중…")));
  }

  // The watch runs only while this copy is drawn; a copy nobody looks at releases it (a closed copy is released by the runtime).
  stopWatch() {
    this.watchGen++;
    const w = this.watch;
    this.watch = null;
    try { w?.cancel(); } catch {}
  }

  // Starts watching the inbox folder (its path comes from the collector) unless it already is. A change reloads after a short quiet
  // time (a burst of writes is one load). An error or a watch that ended on its own leaves the timer to read and the next poll to retry.
  startWatch(cx) {
    const dir = this.data?.dir;
    if (this.watch || !dir || typeof dir !== "string") return;
    const mine = ++this.watchGen;
    cx.spawn(async (cx) => {
      while (mine === this.watchGen) {
        let w;
        try { w = watchFolder(dir); } catch { break; }
        this.watch = w;
        let paths = [];
        try { paths = await w; } catch { paths = []; }
        if (mine !== this.watchGen) return; // cancelled (not drawn, or a newer watch took over)
        if (!Array.isArray(paths) || !paths.length) break;
        if (!this.debounced) {
          this.debounced = true;
          try { cx.timer.after(WATCH_DEBOUNCE_MS, (c) => { this.debounced = false; if (mine === this.watchGen) this.load(c); }); } catch { this.debounced = false; }
        }
      }
      if (mine === this.watchGen) this.watch = null;
    });
  }

  // Every STATUS_POLL_MS: keep the watch while drawn (release it when not), and redraw only when what the desk shows from the terminals
  // (statuses, wait labels, names) changed since the last poll.
  pollStatus(cx) {
    if (!this.drawing()) { this.stopWatch(); return; }
    this.startWatch(cx);
    let sig = "";
    try {
      const terms = this.liveTerms(), now = Date.now();
      this.syncTyping(terms, now);
      try { this.loadSteps?.(cx, terms); this.loadGone?.(cx, terms); this.loadRoomFolders?.(cx, terms); this.loadSeeds?.(cx, terms); this.loadArchive?.(cx, terms); if (++this.subTick % SUB_EVERY === 1) this.loadSubs?.(cx); } catch {} // #171: the step lines and subagents never break the poll
      sig = `${statusSig(terms, remoteRooms(this.rc))}\n~${graceKey(this.typingAt, now)}`; // the grace running out changes this, so the dots are redrawn away
    } catch { return; }
    if (sig === this.sig) return;
    const first = this.sig === null;
    this.sig = sig;
    if (first) return;
    this.badge();
    this.softNotify(cx, "status");
  }

  refreshMs() { return this.windowed || this.paned ? WINDOW_REFRESH_MS : PANE_REFRESH_MS; }

  // A pane is not drawn while the display is off, so it neither polls nor watches; a phone desk action (remote/act.jsonl) would then never run.
  // Such a pane watches only the remote folder and loads when act.jsonl moves; once drawn again the inbox watch covers it.
  phoneWatchTick(cx) {
    if (!this.paned || this.drawing()) { this.stopPhoneWatch(); return; }
    const dir = this.data?.dir;
    if (this.phoneWatch || !dir || typeof dir !== "string") return;
    const remote = `${dir.replace(/\/+$/, "")}/remote`;
    const mine = ++this.phoneWatchGen;
    cx.spawn(async (cx) => {
      while (mine === this.phoneWatchGen) {
        let w;
        try { w = watchFolder(remote); } catch { break; }
        this.phoneWatch = w;
        let paths = [];
        try { paths = await w; } catch { paths = []; }
        if (mine !== this.phoneWatchGen) return;
        if (!Array.isArray(paths) || !paths.length) break;
        if (phoneActTouched(paths, remote)) this.load(cx);
      }
      if (mine === this.phoneWatchGen) this.phoneWatch = null;
    });
  }
  stopPhoneWatch() {
    this.phoneWatchGen++;
    const w = this.phoneWatch;
    this.phoneWatch = null;
    try { w?.cancel(); } catch {}
  }

  // #171: the grey step line under a working bubble: `hc get <address> --json` status.msg of the busy terminals only, cached per address (STEP_TTL_MS), a short
  // timeout, a failure leaves no line. An address that stops being busy is dropped at once, so an old step never stays under a finished row.
  loadSteps(cx, terms) {
    const want = new Set(stepTargets(terms));
    for (const a of [...this.steps.keys()]) if (!want.has(a)) this.steps.delete(a);
    const now = Date.now();
    for (const a of want) {
      const e = this.steps.get(a);
      if (e && (e.busy ? now - e.at < STEP_TIMEOUT_MS * 2 : now - e.at < STEP_TTL_MS)) continue;
      this.steps.set(a, { msg: e?.msg ?? "", at: now, busy: true });
      cx.spawn(async (cx) => {
        let msg = "";
        try {
          const r = await Promise.race([hc(["get", a, "--json"]), new Promise((res) => { try { cx.timer.after(STEP_TIMEOUT_MS, () => res(null)); } catch { res(null); } })]);
          msg = stepFromGet(r);
        } catch {}
        const prev = this.steps.get(a);
        if (!prev) return;
        this.steps.set(a, { msg, at: Date.now(), busy: false });
        // #255: a step line no draw shows asks for no redraw (the steady ~0.8 s redraws): only one the last draw read (stepOf), or one whose error line changes (liveOf).
        if (msg !== prev.msg && (this.stepSeen?.has(a) || agentError(msg) !== agentError(prev.msg))) this.softNotify(cx, "steps");
      });
    }
  }
  // #255: a terminal's current step as a draw reads it; the address is kept (stepSeen, reset per draw in full) so loadSteps asks for a redraw only when a drawn step changes.
  stepOf(addr) { (this.stepSeen ??= new Set()).add(addr); return String(this.steps?.get?.(addr)?.msg ?? ""); }
  // #192: a PO terminal whose Claude exited (a shell in front) makes its room "off". One `hc get` per PO terminal, cached, short timeout; `n` counts the reads in a row that saw Claude gone
  // (GONE_READS needed, so a restart never flashes "꺼짐"). A working or blocked terminal is never gone; an unreadable one keeps its count.
  loadGone(cx, terms) {
    const want = new Set(poList(terms).map((p) => p.address));
    for (const a of [...this.goneAt.keys()]) if (!want.has(a)) this.goneAt.delete(a);
    const now = Date.now();
    for (const a of want) {
      const e = this.goneAt.get(a);
      const status = String(terms.find((x) => x.address === a)?.status ?? "").trim().toLowerCase();
      if (status === "working" || status === "blocked") { if (e?.n) { this.goneAt.set(a, { n: 0, at: now, busy: false }); this.softNotify(cx, "gone"); } continue; }
      if (e && (e.busy ? now - e.at < GONE_TIMEOUT_MS * 2 : now - e.at < GONE_TTL_MS)) continue;
      this.goneAt.set(a, { n: e?.n ?? 0, at: now, busy: true });
      cx.spawn(async (cx) => {
        let term = null;
        try {
          const r = await Promise.race([hc(["get", a, "--json"]), new Promise((res) => { try { cx.timer.after(GONE_TIMEOUT_MS, () => res(null)); } catch { res(null); } })]);
          term = restartClaudeTerm(r);
        } catch {}
        const prev = this.goneAt.get(a);
        if (!prev) return;
        const n = !term ? prev.n : claudeGone(term) ? Math.min(prev.n + 1, GONE_READS) : 0;
        this.goneAt.set(a, { n, at: Date.now(), busy: false });
        if ((prev.n >= GONE_READS) !== (n >= GONE_READS)) this.softNotify(cx, "gone");
      });
    }
  }
  // #192: the folder of every PO's last session ({po id: folder}, one helper call), read again after 60 s (30 s while a known room has none yet): a new session of a PO writes a new record.
  loadRoomFolders(cx, terms) {
    const known = [...Object.keys(this.data?.po ?? {}), ...poList(terms).map((p) => p.id)];
    const now = Date.now();
    if (this.folderBusy || now - this.folderAt < (known.some((id) => !this.roomFolders.has(id)) ? 30000 : 60000)) return;
    this.folderBusy = true;
    this.folderAt = now;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [HELPER(), "room-folders"], { timeout: 8000 });
        const j = r?.code === 0 ? JSON.parse(String(r.stdout ?? "")) : null;
        if (j && typeof j === "object" && !Array.isArray(j)) {
          const next = new Map(Object.entries(j).filter(([, f]) => isAbsFolder(f)));
          const same = next.size === this.roomFolders.size && [...next].every(([id, f]) => this.roomFolders.get(id) === f);
          if (!same) { this.roomFolders = next; this.softNotify(cx, "folders"); }
        }
        const rc = await exec("node", [HELPER(), "room-cfg"], { timeout: 8000 });
        const cj = rc?.code === 0 ? JSON.parse(String(rc.stdout ?? "")) : null;
        if (cj && typeof cj === "object" && !Array.isArray(cj)) {
          const next = new Map(Object.entries(cj).filter(([, f]) => isAbsFolder(f)));
          const same = next.size === (this.roomCfg?.size ?? 0) && [...next].every(([id, f]) => this.roomCfg.get(id) === f);
          if (!same) { this.roomCfg = next; this.softNotify(cx, "account"); }
        }
      } catch {}
      finally { this.folderBusy = false; }
    });
  }
  // #200: a session opened before the hook ran has no model badge until its first prompt or reply. When a leader or PO terminal is open without one, ask the helper (at most once
  // per 60 s, off the render path) to write the missing session records from the claude process; the data is read again when it wrote any.
  loadSeeds(cx, terms) {
    const now = Date.now();
    if (this.seedBusy || now - this.seedAt < SEED_EVERY_MS) return;
    const models = this.data?.models ?? {};
    if (!this.data || !terms.some((t) => t?.address && (isAgentTerm(t) || isHubTerm(t)) && !models[t.address])) return;
    this.seedBusy = true;
    this.seedAt = now;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [HELPER(), "seed-sessions"], { timeout: 15000 });
        const j = r?.code === 0 ? JSON.parse(String(r.stdout ?? "")) : null;
        if (j && Number(j.seeded) > 0) this.load(cx);
      } catch {}
      finally { this.seedBusy = false; }
    });
  }
  // #308: once a day (off the render path) the helper moves leader logs quiet for 7 days into the archive folder; the open leader terminals are passed
  // so a live leader is never moved. When it moved any, the data is read again: their replies and @ pills go away with them.
  loadArchive(cx, terms) {
    const now = Date.now();
    if (this.archBusy || !this.data || now - this.archAt < ARCHIVE_EVERY_MS) return;
    this.archBusy = true;
    this.archAt = now;
    const live = [...new Set((terms ?? []).map((t) => t?.name).filter((n) => isAgentName(n)))];
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [HELPER(), "leader-archive", JSON.stringify(live)], { timeout: 30000 });
        const j = r?.code === 0 ? JSON.parse(String(r.stdout ?? "")) : null;
        if (Array.isArray(j?.moved) && j.moved.length) this.load(cx);
      } catch {}
      finally { this.archBusy = false; }
    });
  }
  // #226: a room tab's unread count, kept per room while its inputs (roomVer) and its read marker stay the same. roomUnread pairs
  // every hub line with the room's reports (hcCopyOf, restatedSays): redone for every tab on every draw, a real history took the render past its time.
  roomUnreadOf(id, leaders, says, seen, solo) {
    const key = `${this.roomVer(id, leaders, solo)}|${solo ? 1 : 0}|${Number(seen) || 0}`;
    const hit = this.unCache.get(id);
    if (hit && hit.key === key) return hit.n;
    const n = roomUnread(id, leaders, says, seen);
    this.unCache.set(id, { key, n });
    return n;
  }
  claudeIsGone(address) { return (this.goneAt.get(address)?.n ?? 0) >= GONE_READS; }
  // #192: which rooms are off (no live PO: history only, gray) and which are archived (the 보관함). `gone` = the PO terminal is there but its Claude is not (not while a restart of it runs).
  roomLife(pos, leaders, reps, asks, hasOther, now) {
    let archive = {};
    try { archive = sharedNow(ARCHIVE_KEY) ?? {}; } catch {}
    const lastMsById = {};
    const note = (id, ms) => { if (id && ms > (lastMsById[id] ?? 0)) lastMsById[id] = ms; };
    for (const [id, lines] of Object.entries(this.data?.po ?? {})) for (const x of lines ?? []) note(id, Number(x?.ms) || 0);
    for (const { s, owner } of leaders) for (const it of s.items ?? []) note(owner, Number(it?.ms) || 0);
    const histIds = [...new Set([...Object.keys(this.data?.po ?? {}), ...leaders.map((l) => l.owner)])].filter((id) => id !== PO_OTHER);
    const gone = new Set(pos.filter((p) => this.claudeIsGone(p.address) && !this.restartBusy(p.id)).map((p) => p.id));
    const liveIds = pos.filter((p) => !gone.has(p.id)).map((p) => p.id);
    if (this.pickLive.id && !pos.some((p) => p.id === this.pickLive.id) && now - this.pickLive.at < PICK_GRACE_MS) liveIds.push(this.pickLive.id); // the pick-grace ghost still counts as live
    const rooms = offRooms({ histIds, liveIds, archive, now, lastMsById });
    const archived = new Set(rooms.archived);
    if (hasOther && !asks.some((a) => a.owner === PO_OTHER)) { // "코디네이터 모름" keeps only owner-less reports: it can be archived (by hand, or by age) while nothing waits there
      const otherMs = reps.reduce((m, r) => (r.owner === PO_OTHER ? Math.max(m, Number(r.it?.ms) || 0) : m), 0);
      if (offRooms({ histIds: [PO_OTHER], archive, now, lastMsById: { [PO_OTHER]: otherMs } }).archived.length) archived.add(PO_OTHER);
    }
    return { off: new Set([...rooms.off, ...gone]), archived };
  }
  // #171: the subagents each terminal runs (po-hook records them; `node inbox.cjs subagents`). One read at a time; a failed one keeps what was shown.
  loadSubs(cx) {
    if (this.subBusy) return;
    this.subBusy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [HELPER(), "subagents"], { timeout: 4000 });
        const j = r?.code === 0 ? JSON.parse(String(r.stdout ?? "")) : null;
        if (j && typeof j === "object" && !Array.isArray(j)) {
          const sig = JSON.stringify(j);
          if (sig !== this.subSig) { this.subSig = sig; this.subs = j; this.softNotify(cx, "subs"); }
        }
      } catch {}
      finally { this.subBusy = false; }
    });
  }
  // Was this copy drawn lately (within two refreshes)? A view that is not drawn is not being read. Never drawn yet counts as drawing.
  drawing() { return !this.drawnAt || Date.now() - this.drawnAt <= this.refreshMs() * 2 + 2000; }

  // The "···" memory from the live terminals and the reports loaded so far (see typingSync).
  syncTyping(terms, now) { try { typingSync(this.typingAt, terms, leaderSaid(this.data?.leaders), now); } catch {} }
  // Who is writing now in the picked room: working (or blocked) leaders, those with a team member working, and those in their grace.
  typing(v) {
    const now = Date.now();
    this.syncTyping(v.terms, now);
    return typingNow(v.terms, v.pick, namesMemo(), this.typingAt, now, this.subs);
  }

  // The number of leaders that wait on a decision, on the app icon badge. ONE copy writes it at a time: the Dock or a pane, whichever holds
  // the lease in shared state (BADGE_KEY; renewed while it keeps loading, taken over when its holder went quiet); the window never writes.
  // tabs-mine counts the wait labels itself for the tab-row button (even with the panel closed).
  badge() {
    if (this.windowed) return;
    const asks = this.asks();
    this.pruneSent(asks);
    const n = asks.length;
    const text = n > 0 ? String(n) : "";
    try {
      const now = Date.now(), lease = shared(BADGE_KEY);
      if (badgeTurn(lease, this.uid, now) !== "write") return;
      if (lease?.id !== this.uid) this.badged = null; // just took over: write the number again
      if (lease?.id !== this.uid || now - (Number(lease.ts) || 0) > 20000) putShared(BADGE_KEY, { id: this.uid, ts: now });
    } catch {}
    if (text !== this.badged) { this.badged = text; try { setBadge(text || null); } catch {} }
  }

  // The "pasted into the PO" marker lives in shared state (keyed by leader), so the window and the pane see the same one even after
  // the window closed and reopened. It matches only the same ask (kind, report time, link); the pane drops it once the leader stops waiting.
  askKey(a) { return `${a.kind}|${a.item?.ts ?? ""}|${a.link}`; }
  // "sent" (Enter was pressed), "held" (pasted only, the person presses Enter) or "" (nothing delivered for this ask).
  sentOf(a) { try { const v = sharedNow(SENT_KEY)?.[a.s.leader], k = this.askKey(a); return v === k ? "sent" : v === k + "|held" ? "held" : ""; } catch { return ""; } }
  // The pictures (and reads in flight) of an answer box whose leader is no longer waiting are dropped, so the two Maps never grow with old leaders.
  pruneReply(asks) {
    const live = new Set(asks.map((a) => a.s.leader));
    for (const m of [this.replyPics, this.replyBusy]) for (const k of [...m.keys()]) if (!live.has(k)) m.delete(k);
    const now = Date.now();
    for (const k of live) this.inputSeen.set(k, now);
    for (const k of staleDrafts(this.inputs.keys(), live, this.inputSeen, now)) { // an old draft must not reappear on the leader's next card (but one missing poll must not wipe it: #57)
      try { const st = this.inputs.get(k); if (String(st.value() ?? "") !== "" || this.mirror.has(k)) this.wipe(k, st); } catch {}
      this.inputSeen.delete(k);
    }
  }
  pruneSent(asks) {
    try {
      const cur = shared(SENT_KEY) ?? {};
      const keep = Object.fromEntries(Object.entries(cur).filter(([k]) => asks.some((a) => a.s.leader === k)));
      if (Object.keys(keep).length !== Object.keys(cur).length) putShared(SENT_KEY, keep);
    } catch {}
  }

  // Which cards are open ("자세히"): shared state keyed by leader|report time, newest MAX_OPEN kept.
  cardKey(s, it) { return `${s.leader}|${it?.ts ?? ""}`; }
  // #312: read through lateGet and written through lateWant: a click wrote the shared value at once, so the host redrew every view on top of the click's
  // own redraw and cut one off (render cut off … why=shared:inbox.expanded). The card opens in this view at once; pinTick writes the shared value after the draw gap.
  isOpen(s, it) { try { return Boolean(this.lateGet(OPEN_KEY)?.[this.cardKey(s, it)]); } catch { return false; } }
  toggleOpen(s, it) {
    try { this.lateWant(OPEN_KEY, openToggled(this.lateGet(OPEN_KEY), this.cardKey(s, it), MAX_OPEN)); } catch {}
  }

  // Keeps the spot a press changed (a card that opened or closed, a section that folded, an answer box) in view: scroll_to_item moves
  // nothing while the child is already visible, so a list that kept its place stays still, and one that lost it comes back to that spot
  // instead of the top. No pixel offset is readable from the handle, so "in view" is the most this can promise.
  reveal(key) {
    try { const i = this.at.get(key); if (i !== undefined) this.scroll?.scroll_to_item(i); } catch {}
  }
  spot(s, it) { return `c|${this.cardKey(s, it)}`; }

  // A command's copy button: exactly that text goes on the clipboard (no paste, no send); the button says "복사됨" for a moment.
  copy(key, text, cx) {
    try { cx.write_to_clipboard(String(text)); } catch (e) { this.say(`복사하지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); this.softNotify(cx, "copy"); return; }
    this.copied = key;
    this.softNotify(cx, "copy"); // a selection held in another bubble is not rebuilt by this
    try { cx.timer.after(1800, (c) => { if (this.copied === key) { this.copied = null; this.softNotify(c, "copy"); } }); } catch {}
  }

  // "옆에 열기": the PO desk as a pane beside the tab's leader (else the focused terminal); a tab that has one already focuses it.
  // From the window the window closes after (the pane would otherwise be hidden under it).
  openBeside() {
    this.msg = null;
    try {
      const f = focused();
      const here = (panes() ?? []).filter((p) => p.tab === f?.tab); // panes() lists every tab: only the one being shown
      const d = dockTarget(here, f, terminals() ?? []); // a click handler: the host now, not the draw's copy
      if (d.action === "focus") run("pane.focus", { pane: d.pane });
      else run("pane.split", { direction: "right", mod: "inbox", props: { mode: "pane" }, ...(d.pane ? { pane: d.pane } : {}) });
      if (this.windowed) { try { closeOverlay(safeProps().overlay); } catch {} }
    } catch (e) { this.say(`옆에 열지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); }
  }

  // UI mode -> terminal mode: the layout this `<name>-ui` was made from (the terminals stay alive in the core; only the main area changes).
  // 터미널 모드: the picked room's coordinator terminal (Herdr's own terminal block, colors and input as in the terminal layout) drawn over the chat screen, with
  // "터미널 모드 닫기" in its bar. With no coordinator terminal to show (or an old host without overlays) it switches to the terminal layout as before.
  toTerminalMode() {
    this.msg = null;
    try {
      const v = this.view();
      const po = v?.pick && v.pick !== PO_OTHER ? chatTarget(v.terms, [], v.pick).po : "";
      const term = po ? this.liveTerms().find((x) => x.address === po) : null;
      const spec = term && typeof openOverlay === "function" ? termWindowSpec(term, poList(v.terms).find((x) => x.address === po)?.label || v.pick) : null;
      if (spec) {
        spec.width = TERM_FULL_W; spec.height = TERM_FULL_H;
        spec.layout.children[0].content.props.full = true;
        openOverlay(spec);
        termKeys(po);
        return;
      }
    } catch (e) { this.diag(`terminal mode overlay failed: ${cutHead(String(e?.message ?? e), 160)}`); }
    try {
      const cur = String(shared("layout") ?? "");
      const base = cur.endsWith("-ui") ? cur.slice(0, -3) : "";
      if (!base || !(layouts() ?? []).includes(base)) { this.say("돌아갈 터미널 모드 레이아웃을 찾지 못했습니다.", true); return; }
      run("layout.switch", { name: base });
    } catch (e) { this.say(`터미널 모드로 바꾸지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); }
  }

  openWindow() {
    this.msg = null;
    try { openOverlay(WINDOW); } catch (e) { this.say(`창을 열지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); }
  }

  load(cx) {
    if (this.busy && Date.now() - this.busyAt < LOAD_STALL_MS) { this.again = true; return; }
    this.again = false;
    const gen = ++this.gen;
    const tick = this.chTick;
    this.busy = true;
    this.busyAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [HELPER()], { timeout: LOAD_TIMEOUT });
        if (r.code !== 0) throw new Error(`수집기 종료 코드 ${r.code} ${(r.stderr || "").trim()}`);
        let d;
        try { d = JSON.parse(r.stdout); } catch (e) {
          // #226: a cut or broken answer: the last good data stays with a short note; the red banner only when there is nothing to show
          if (gen === this.gen && keepOnBadLoad(this.data)) { this.say(LOAD_SOFT); this.changed = true; return; }
          throw e;
        }
        if (gen !== this.gen) return;
        if (tick !== this.chTick && Array.isArray(this.data?.channels)) d.channels = this.data.channels; // a channel edit was saved while this load ran: its list is newer than the one read here
        adoptNames(d?.names); // the profile of the inbox folder (names, labels, answer line); the defaults when the collector sends none
        // The cost enters the signature as what is drawn (label + tooltip, whole cents), never the raw numbers, so a working PO's tokens do not redraw the desk.
        const shown = {};
        for (const [po, c] of Object.entries(d?.cost ?? {})) shown[po] = [costLabel(c), costTip(c)];
        const sig = this.dataSig(d, shown);
        fillWire(d); // #226: after the signature (it compares what the collector sent), in place so the versions keyed on each leader object hold
        const err = d?.profileError ? `프로필을 읽지 못해 기본 이름으로 보여 줍니다: ${cutHead(String(d.profileError), 160)}` : null; // kept shown, but only a change of it redraws
        if (sig !== this.sigData) this.dataGen++; // #195: the timeline memo is valid for one generation of the data
        this.changed = sig !== this.sigData || err !== this.error || !this.data || Date.now() - this.drawnAt > LOAD_REDRAW_MS;
        this.sigData = sig;
        this.data = d;
        setChannelRooms(dedupeChannels(liveChannels(cleanChannels(d?.channels)))); // #226: leaderOwner reads the channel map: fill it as soon as the data is new
        this.error = err;
        setAutoWaits(d?.leaders); // #226 (F): a wait label an auto-forward's guess set is no wait
        rememberLeaders();
        this.loadAccounts(cx);
        this.tplList(cx); // #224: reads agents.json again once the cached list is stale
        this.markSeen();
        this.phoneReacts();
        this.phoneActs(cx);
        this.chMigrate(cx);
        this.remoteRestore(cx);
        this.remoteRecheck(cx);
        if (this.drawing()) this.startWatch(cx);
      } catch (e) { if (gen === this.gen) { this.error = `불러오기 실패: ${cutHead(String(e?.message ?? e), 180)}`; this.changed = true; } }
      finally {
        if (gen === this.gen) {
          this.busy = false;
          this.badge();
          // An unchanged answer is not redrawn (a redraw rebuilds every row and drops a drag-select); the clock still moves now and then.
          if (this.changed || !this.drawnAt) this.softNotify(cx, "load");
          if (this.again) this.load(cx);
        }
      }
    });
  }

  // The signature of a load (what changed redraws and bumps dataGen): the data without its clock, the cost as drawn. #219: each leader summary and each PO's line list
  // is compared as its own string and keeps a version while its content stays the same (this.vers), so a room's timeline memo keys on the versions of what that
  // room reads, not on a change anywhere. Equal signatures = equal data (a part's version changes exactly when its string does).
  // #309: a part whose string is the same as last load's keeps last load's OBJECT too (d is changed in place: d.leaders[i] / d.po[k] become the kept ones, and an unchanged
  // leader list keeps the old array). Every load used to hand over ~200 new leader objects, so the caches kept on them (restates, hcForms, reaction keys, the pill names
  // kept per list) all missed in the draw right after it, which the host cut off. The kept object was filled by fillWire already (fillWire runs again: it only fills what is missing).
  dataSig(d, shown) {
    const next = new Map(), vers = [];
    const part = (key, obj, str) => {
      const old = this.partVer.get(key);
      const same = old && old.str === str;
      if (same && old.obj && typeof old.obj === "object" && obj && typeof obj === "object") obj = old.obj;
      const ver = same ? old.ver : ++this.verSeq;
      next.set(key, { str, ver, obj });
      if (obj && typeof obj === "object") this.vers.set(obj, ver);
      vers.push(ver);
      return obj;
    };
    const lead = Array.isArray(d?.leaders) ? d.leaders : [], n = new Map();
    for (let j = 0; j < lead.length; j++) { const s = lead[j], nm = String(s?.leader ?? ""), i = n.get(nm) ?? 0; n.set(nm, i + 1); lead[j] = part(`l|${nm}#${i}`, s, JSON.stringify(s)); }
    const prev = this.data?.leaders;
    if (Array.isArray(d?.leaders) && Array.isArray(prev) && prev !== lead && prev.length === lead.length && lead.every((s, j) => s === prev[j])) d.leaders = prev;
    const subt = Array.isArray(d?.subThreads) ? d.subThreads : [];
    for (let j = 0; j < subt.length; j++) subt[j] = part(`s|${subt[j]?.leader ?? j}`, subt[j], JSON.stringify(subt[j])); // #492
    const po = d?.po && typeof d.po === "object" ? d.po : {};
    for (const k of Object.keys(po)) po[k] = part(`p|${k}`, po[k], JSON.stringify(po[k]) ?? "");
    part("names", null, JSON.stringify(d?.names ?? null));
    this.partVer = next;
    const rest = JSON.stringify({ ...d, ...(Array.isArray(d?.leaders) ? { leaders: lead.length } : {}), ...(subt.length ? { subThreads: subt.length } : {}), po: Object.keys(po), cost: shown, at: 0 });
    return `${rest}|${vers.join(",")}`;
  }
  // The content version of a room's inputs (#219): its leaders' summaries in order, the PO line lists folded into it, and the name profile. Unknown objects fall back to the
  // data generation (a change anywhere), as before.
  roomVer(id, leaders, solo) {
    if (solo) return `g${this.dataGen}`;
    const ver = (o) => this.vers.get(o) ?? `g${this.dataGen}`;
    const owned = [];
    for (const l of leaders) if (l.owner === id) owned.push(ver(l.s));
    const po = this.data?.po ?? {};
    return `${this.partVer.get("names")?.ver ?? 0}|${owned.join(",")}|${po[id] ? ver(po[id]) : "-"}`;
  }
  // A room's timeline, kept per room while what it reads stays the same (#219: the room view and the Inbox share it; a poll that changed another room's data reuses it).
  // -> the cache entry {key, out} (draw it through tlRetime).
  roomTl(id, leaders, says, mineIn, wl, now, solo) {
    const key = this.roomTlKey(id, leaders, mineIn, wl, now, solo);
    const list = this.tlCache.get(id) ?? [];
    const hit = list.find((x) => x.key === key);
    if (hit) return hit;
    const tl0 = Date.now();
    const memo = { key, out: timeline(id, leaders, says, mineIn, wl, now) };
    const took = Date.now() - tl0;
    this.phTl = took;
    if (took >= TL_BUILD_LOG_MS && tl0 - (this.tlBuildLogAt?.[id] ?? 0) >= 5000) { // #291: one room's timeline took long to build (counts and the room id only, never the text)
      (this.tlBuildLogAt ??= {})[id] = tl0;
      this.diag(`timeline build: room=${id} says=${says?.length ?? 0} reps=${memo.out.filter((e) => e.it).length} ${took}ms`);
    }
    this.tlCache.set(id, [memo, ...list].slice(0, 2));
    return memo;
  }
  // roomTl's cache key (also used to ask whether a room's timeline is cached without building it).
  roomTlKey(id, leaders, mineIn, wl, now, solo) {
    return tlMemoKey(this.roomVer(id, leaders, solo), id, `${solo ? 1 : 0}`, mineIn, wl, now);
  }
  // A room's threads (threadsOf) for the timeline with memo key `tlKey` and the read markers `sn`, kept per room (#219; `entries` may be a function that makes them). -> the cache entry {key, out} (draw it through threadsRetime).
  roomThreads(id, tlKey, entries, mineIn, sn) {
    const key = `${tlKey}|${JSON.stringify(sn)}`; // the room timeline's memo key plus the read markers: nothing else threadsOf reads changes
    const list = this.thCache.get(id) ?? [];
    const hit = list.find((x) => x.key === key);
    if (hit) return hit;
    const th = { key, out: threadsOf(typeof entries === "function" ? entries() : entries, mineIn.filter((m) => m?.po === id), sn) }; // a function: the entries are made on a miss only
    this.thCache.set(id, [th, ...list].slice(0, 2));
    return th;
  }

  // #226: a room's message threads (msgThreads) for the timeline with memo key `tlKey` and the read markers `sn` ({<thread key>: ms, "*": default}), kept per room like roomThreads.
  roomRoots(id, tlKey, entries, mineIn, sn) {
    const key = `${tlKey}|${JSON.stringify(sn)}`;
    const list = this.rtCache.get(id) ?? [];
    const hit = list.find((x) => x.key === key);
    if (hit) return hit;
    const th = { key, out: msgThreads(typeof entries === "function" ? entries() : entries, mineIn.filter((m) => m?.po === id), sn) };
    this.rtCache.set(id, [th, ...list].slice(0, 2));
    return th;
  }
  // #226: what the agents of the room are doing now, for the message chips (msgStatus): working = the names of the busy terminals ("po" = the room's
  // 코디네이터), err = name -> an error line: a busy terminal's current step (hc get status.msg) that is a Claude Code error, or the 코디네이터's Claude gone.
  liveOf(v) {
    if (v && this.liveMemo?.v === v) return this.liveMemo.out; // one frame draws many rows from the same view
    const working = new Set(), err = new Map(), alive = new Set();
    const po = v?.pick && v.pick !== PO_OTHER ? chatTarget(v.terms ?? [], [], v.pick).po : "";
    for (const t of v?.terms ?? []) {
      const name = t?.address && t.address === po ? "po" : t?.name;
      if (!name) continue;
      if (isWorking(t)) working.add(name);
      if (termAlive(t)) alive.add(name);
      const line = agentError(this.steps?.get?.(t.address)?.msg ?? "");
      if (line) err.set(name, line);
    }
    if (po && this.claudeIsGone(po)) err.set("po", "코디네이터 Claude가 꺼졌습니다");
    let rows = [];
    if (v?.roots?.length) { // the "···" rows the channel no longer draws: their agent works on its open message, so that message reads ⚙️ (a leader also while a team member works, and in its grace)
      try { rows = this.typing(v); } catch {}
      for (const x of rows) { const n = this.typerOf(v, x); if (n) working.add(n); }
    }
    this.liveMemo = { v, out: { working, err, alive }, rows };
    return { working, err, alive };
  }
  // #226: the "···" rows of the agents working on this message now (its holds: their open message is this one), for its thread's end and its meta row
  holdTypers(v, th) {
    const hold = new Set(th?.holds ?? []);
    if (!hold.size) return [];
    this.liveOf(v);
    const rows = this.liveMemo?.v === v ? this.liveMemo.rows ?? [] : [];
    return rows.filter((x) => hold.has(this.typerOf(v, x)));
  }
  // #226: what a "···" row's agent does right now, in one line: its current step (hc status.msg), a subagent's head, or its running subagents; "" when unknown
  activityOf(x) {
    const now = Date.now(), w = String(x?.who ?? "");
    if (w.startsWith("s:")) return subBubble(x, now)?.head ?? "";
    const step = x?.addr ? this.stepOf(x.addr) : "";
    if (step) return step.split("\n")[0];
    return x?.addr && !w.startsWith("m:") ? subSummary(subRunning(this.subs, x.addr, now)) : "";
  }
  // #226: the agent a "···" row stands for, as the message threads name it (th.holds): "po" = the room's 코디네이터, else a leader's hc name
  // (a team member's row is its leader's); "" when none.
  typerOf(v, x) {
    const w = String(x?.who ?? "");
    if (w === "po") return "po";
    if (w.startsWith("l:")) return w.slice(2);
    const term = x?.addr ? (v?.terms ?? []).find((t) => t?.address === x.addr) : null;
    return term ? leaderAbove(v.terms, term)?.name ?? "" : "";
  }

  // The live terminal of a leader: by name first, else by the address its reports carry.
  terminalOf(s) {
    const list = termsNow() ?? [];
    return list.find((t) => t.name === s.leader) ?? list.find((t) => t.address === s.terminal) ?? null;
  }

  // Leaders whose terminal carries a wait label: [{s, term, kind, link, item}]. A leader is a live terminal named lead-* (the same rule
  // tabs-mine uses for the tab-row count). The text is its last decision/verify report; with no report file the label alone makes the
  // card (kind and wait-link only), as the contract says.
  asks() {
    const out = [];
    const list = termsNow() ?? [];
    for (const term of list) {
      const kind = leaderWait(term);
      if (!kind) continue;
      const s = (this.data?.leaders ?? []).find((l) => l.leader === term.name) ?? (this.data?.leaders ?? []).find((l) => l.terminal === term.address)
        ?? { leader: term.name, terminal: term.address, open: null, ask: null, items: [], last: null };
      const item = s.ask ?? s.open;
      const hub = findPo(list, term.name, term.address), direct = !hub && !term.parent; // #275: a leader with no parent has no 코디네이터: its answers go to its own terminal
      out.push({ s, term, kind, item, po: hub ?? (direct ? term.address : null), ...(direct ? { direct } : {}), owner: leaderOwner(list, term.name, term.address, s.po, s.channel), link: labelOf(term, "labelWaitLink") || item?.link || "" });
    }
    return out.sort((a, b) => (b.item?.ms ?? 0) - (a.item?.ms ?? 0));
  }

  // Everything else, newest first: not start/answered lines, and not the report a lane-1 card already shows. Each carries its owner PO.
  // #255: kept while the leaders (a new array on each load), the cards shown and every leader's owner stay the same: the scan of every report took a busy draw past the host's limit.
  reports(asks) {
    const shownKeys = asks.map((a) => `${a.s.leader}|${a.item?.ts}`);
    const list = this.liveTerms();
    const leaders = this.data?.leaders ?? [];
    const owners = leaders.map((s) => leaderOwner(list, s.leader, s.terminal, s.po, s.channel));
    const key = `${shownKeys.join("\u0001")}\u0002${owners.join("\u0001")}`, m = this.repMemo;
    if (m && m.leaders === leaders && m.key === key) return m.out;
    const shown = new Set(shownKeys);
    const out = [];
    for (const [i, s] of leaders.entries()) {
      const owner = owners[i];
      for (const it of s.items) {
        if (it.kind === "answered" || it.kind === "start" || it.kind === "auto" || shown.has(`${s.leader}|${it.ts}`)) continue;
        out.push({ s, it, owner });
      }
    }
    out.sort((a, b) => b.it.ms - a.it.ms);
    this.repMemo = { leaders, key, out };
    return out;
  }

  // #313: the last view() with what it read, for handlers that only need the picked room (the "@" menu per keystroke, the template rows, the terminal preview tick): view()
  // rebuilds everything, ~3-11 ms. Reused only while nothing view() reads for the pick has changed: the same data object (leaders, channels, solo), the same host
  // terminal copy (hTerms stays one object while what a draw shows of it is the same), the same nav, no shared write of this mod since (SHARED_EPOCH: the pick, the
  // archive, the chat), and at most VIEW_REUSE_MS old. Another mod's write redraws every mod, and that draw replaces it. Else a plain view() (its side effects run as before).
  viewFresh() {
    const c = this.vLast, n = this.nav ?? {};
    if (c && c.hT && c.hT === this.hTerms && c.data === this.data && c.ep === SHARED_EPOCH && Date.now() - c.at < VIEW_REUSE_MS
      && c.sec === n.section && c.ch === n.channel && c.th === n.thread && c.tk === n.threadKind && c.tr === n.threadRoom && c.tl === n.threadLead) return c.v;
    const v = this.view();
    this.viewNote(v);
    return v;
  }
  // #313: remembers `v` (just returned by view()) with the inputs viewFresh compares. Taken after view(): it may queue a write or close a thread.
  viewNote(v) {
    const n = this.nav ?? {};
    this.vLast = { v, at: Date.now(), hT: this.hTerms ?? null, data: this.data, ep: SHARED_EPOCH, sec: n.section, ch: n.channel, th: n.thread, tk: n.threadKind, tr: n.threadRoom, tl: n.threadLead };
  }

  // What the window shows: the rooms (the live POs, plus "코디네이터 모름" while a leader or report belongs to none), the picked one with its
  // timeline, and the dock's lists. `tabs` [{id, label, title, blocked, n, unread}]: blocked = the room's PO waits on a prompt, n = the waiting leaders of that room, unread = its messages newer
  // than the last time the window had it open (0 for the room on screen). `entries` = the picked room's grouped timeline (newest last);
  // `raw` = all of it, before the cut to MAX_ENTRIES.
  view() {
    const terms = this.liveTerms();
    const solo = soloMode(terms); // #90: no PO and no leader anywhere: the rooms are the plain Claude terminals (no leader parts at all)
    const soloData = solo ? this.data?.solo ?? {} : {};
    const pos = solo ? soloRooms(terms, soloData) : [...poList(terms), ...directRooms(this.chans(terms))]; // #226: direct-mode channels are rooms with no terminal
    const all = this.asks();
    this.pruneReply(all);
    const asks = solo ? [] : all; // (a solo room has no leader asks or reports)
    const reps = solo ? [] : this.reports(all);
    this.step("v-asks"); // #280
    const hasOther = asks.some((a) => a.owner === PO_OTHER) || reps.some((r) => r.owner === PO_OTHER);
    const leaders = solo ? [] : (this.data?.leaders ?? []).concat(this.data?.subThreads ?? []).map((s) => ({ s, owner: leaderOwner(terms, s.leader, s.terminal, s.po, s.channel) })); // #492 a coordinator subagent's thread: its bubbles only (no report, no terminal)
    let last = "";
    try { last = this.lateGet(PICK_KEY) ?? ""; } catch {} // #255: with a pick a draw queued and pinTick has not written yet
    if (solo) { try { last = this.lateGet(SOLO_PICK_KEY) ?? ""; } catch {} }
    const now = Date.now();
    for (const p of pos) this.roomLabels.set(p.id, p.label);
    const life = solo ? null : this.roomLife(pos, leaders, reps, asks, hasOther, now); // #192: off rooms stay (history); archived ones sit in the 보관함
    const labelOf = (id) => this.roomLabels.get(id) || (this.pickLive.id === id ? this.pickLive.label : "") || id;
    const offIds = life ? [...new Set([...life.off, ...life.archived])].filter((id) => id !== PO_OTHER && !pos.some((p) => p.id === id)) : [];
    const pickPos = life ? [...pos, ...offIds.map((id) => ({ id, address: "", label: labelOf(id), title: "", n: 0 }))].filter((p) => !life.archived.has(p.id) || p.id === last) : pos; // an archived room is never picked by itself
    const settled = settlePick(pickPos, last, hasOther && (!life?.archived.has(PO_OTHER) || last === PO_OTHER), this.pickLive.id === last ? this.pickLive.at : 0, now);
    const pick = settled.pick;
    if (!settled.ghost) {
      if (last && (pos.some((p) => p.id === last) || (last === PO_OTHER && hasOther))) this.pickLive = { id: last, at: now, label: last === PO_OTHER ? OTHER_LABEL : pos.find((p) => p.id === last)?.label ?? last };
      if (pick && pick !== last) this.lateWant(solo ? SOLO_PICK_KEY : PICK_KEY, pick); // the room shown is the room kept: an automatic pick no longer floats with the leader counts (#255: written by pinTick after the draw, never inside it)
    }
    let mine = [], seen = {};
    try { mine = sharedNow(CHAT_KEY) ?? []; } catch {}
    const phone = remoteMine(this.data?.remoteSent, leaders); // the person's sends from the phone (remote/sent.jsonl): read-only "me" records, never written to CHAT_KEY
    if (phone.length) mine = [...(Array.isArray(mine) ? mine : []), ...phone];
    try { seen = sharedNow(SEEN_KEY) ?? {}; } catch {}
    const ph = phoneSeen(this.data?.remoteSeen, this.data?.channels); // #324: what the person read on the phone (remote/seen.json): the newer of the two marks counts
    seen = seenMax(seen, ph.rooms);
    let rstore = [];
    try { rstore = sharedNow(REACT_KEY) ?? []; } catch {}
    const waits = (id) => asks.filter((a) => a.owner === id).map((a) => ({ leader: a.s.leader, ts: a.item?.ts ?? "", kind: a.kind }));
    const poData = solo ? soloData : this.data?.po ?? {};
    const says = (id) => (id === PO_OTHER ? [] : poData[id] ?? []);
    // #195: only the picked room's entries are used (and its timeline is reused while nothing it reads changed); the other tabs only need their unread count
    // #219: kept per room on the versions of what the room reads (roomTl), so a poll that changed only another room's data does not rebuild it
    const room = (id) => {
      const memo = this.tlMemo = this.roomTl(id, leaders, says(id), mine, waits(id), now, solo);
      return tlRetime(memo.out, now);
    };
    const busy = solo ? new Set(pos.filter((p) => isWorking(terms.find((x) => x.address === p.address))).map((p) => p.id)) : roomWorking(terms); // #69: the rooms with work going on (a dot beside the name)
    const remote = remoteRooms(this.rc); // #119: the rooms whose PO has remote on (the subtitle under the name)
    const rooms = pos.map((p) => ({ id: p.id, label: p.label, title: p.title, blocked: this.isBlocked(p.address), working: busy.has(p.id), remote: remote.has(p.id), solo, direct: Boolean(p.direct), off: Boolean(life?.off.has(p.id)), archived: Boolean(life?.archived.has(p.id)) }));
    for (const id of offIds) rooms.push({ id, label: labelOf(id), title: "", blocked: false, working: false, remote: false, solo, off: true, archived: life.archived.has(id) });
    if (hasOther) rooms.push({ id: PO_OTHER, label: OTHER_LABEL, title: "", blocked: false, working: busy.has(PO_OTHER), archived: Boolean(life?.archived.has(PO_OTHER)) });
    if (settled.ghost && !rooms.some((r) => r.id === pick)) rooms.push({ id: pick, label: this.pickLive.label, title: "", blocked: false, ghost: true }); // held for a moment: the room list does not lose it
    if (!solo) { // #219: a room with a channel shows the channel's name (a rename shows at once: the channel list is read each frame), else its PO label as before
      const chs = dedupeChannels(liveChannels(cleanChannels(this.data?.channels)));
      for (const r of rooms) if (r.id !== PO_OTHER) r.label = channelTitle(chs, r.id, r.label);
    }
    if (life) rooms.sort((a, b) => (a.id === PO_OTHER ? 2 : a.off ? 1 : 0) - (b.id === PO_OTHER ? 2 : b.off ? 1 : 0)); // live rooms first, then the off ones, "코디네이터 모름" last (stable)
    this.step("v-rooms"); // #280
    let raw = [];
    const tabs = rooms.map((r) => {
      if (r.id === pick) raw = room(r.id);
      const n = asks.filter((a) => a.owner === r.id).length;
      return { ...r, n, unread: r.id === pick ? 0 : this.roomUnreadOf(r.id, leaders, says(r.id), seen[r.id], solo), canArchive: Boolean(r.off) || (r.id === PO_OTHER && n === 0) };
    });
    this.step("v-tabs"); // #305: the picked room's timeline (cold: built here) + every other room's unread count
    // #226: the kind chips and the leader row above the timeline are gone (the 받은함 list keeps its own filter row): every room shows all of it
    const filter = "all", who = "";
    const choices = aliveLeaders(roomLeaders(raw, (n) => shortName(n)), terms, this.data?.leaders); // #58: the live leaders of the picked room (the header's avatars and count)
    // A worker that has not reported yet is in no entry: its live terminal under this room's hub still counts.
    if (pick) for (const x of terms ?? []) if (isAgentName(x?.name) && !choices.some((c) => c.id === x.name) && leaderOwner(terms, x.name, x.address) === pick) choices.push({ id: x.name, label: String(shortName(x.name) ?? x.name), waiting: false });
    this.roomLeadIds = pick ? roomLeadKey(raw) : null; // #312: the "#N" links of this room point at its leaders' repo (pillRepoNow)
    const scope = leaderEntries(raw, who); // the 1:1 view of one leader (all of the room when none): the chips work on this
    let snaps = {};
    try { snaps = sharedNow(SNAP_KEY) ?? {}; } catch {}
    const base = Math.max(snapBase(snaps, pick, seen, now), ph.rooms[pick] ?? 0); // opening a room moves `seen` to now: filter by the marker from before (the same one in every copy); #324: a later read on the phone moves it
    const shown = filterEntries(scope, filter, base);
    let keep = keepWaiting(scope, shown); // a leader still waiting on the person stays visible under any chip
    // #219: UI mode, whole channel: each leader's reports become ONE thread row (a card still waiting stays as it is); `threads` also feeds the thread view
    let threads = [], roots = [], msgModel = false; // msgModel: the channel draws the person's messages only (rootRows): no "···" rows there either
    if (this.mained && !solo && pick) {
      let tseen = {};
      try { tseen = this.lateGet(THREAD_SEEN_KEY) ?? {}; } catch {}
      const sn = {}, seeds = {}; // each leader's read marker: the thread's own; a leader with none yet starts from the room's marker (from before opening), saved once below
      for (const x of roomLeaders(raw)) {
        const k = `${pick}|${x.id}`;
        if (tseen[k] === undefined) seeds[k] = Number(base) || 0;
        sn[x.id] = Math.max(Number(tseen[k] ?? seeds[k]) || 0, ph.rooms[pick] ?? 0, ph.leads[x.id] ?? 0); // #324: the phone's channel or leader read too
      }
      if (Object.keys(seeds).length) this.lateWant(THREAD_SEEN_KEY, seeds, "seed"); // #255: queued, written by pinTick after the draw (lateTick)
      this.thMemo = this.roomThreads(pick, this.tlMemo?.key, raw, mine, sn); // the room timeline's memo key plus the read markers (shared with the Inbox)
      threads = threadsRetime(this.thMemo.out, now);
      this.step("v-threads"); // #305
      // #226 (the thread model): the channel shows the person's messages; the agents' lines are replies in each message's thread (msgThreads)
      const mk = `${pick}|m:`, snM = { "*": Number(base) || 0 };
      for (const k of Object.keys(tseen)) if (k.startsWith(mk)) snM[k.slice(mk.length)] = Math.max(Number(tseen[k]) || 0, ph.rooms[pick] ?? 0); // #324: a channel read on the phone covers its threads
      this.rtMemo = this.roomRoots(pick, this.tlMemo?.key, raw, mine, snM);
      roots = threadsRetime(this.rtMemo.out, now);
      this.step("v-roots"); // #305
      const rseeds = {}; // a message's thread never opened counts from the room's marker from before opening, saved once
      for (const r of roots) if (r.kind === "m" && !Object.hasOwn(snM, r.key)) rseeds[`${mk}${r.key}`] = Number(base) || 0;
      if (Object.keys(rseeds).length) this.lateWant(THREAD_SEEN_KEY, rseeds, "seed"); // #255: queued like the seeds above
      if (filter === "all" && !who) keep = rootRows(keep, roots);
      msgModel = filter === "all" && !who;
    }
    const nt = this.nav?.thread; // #219: an open thread that no longer belongs here (the room was changed from the Dock or the pane, archived, the leader left it) closes
    const ntGone = this.nav?.threadKind === "m" ? !roots.some((x) => x.key === nt) : !threads.some((x) => x.lead === nt);
    if (nt && (this.nav.threadRoom !== pick || ntGone)) this.nav = { ...this.nav, thread: null, threadRoom: null, threadKind: null, threadLead: null };
    const cap = this.lastCap = MAX_ENTRIES + (this.moreN.get(pick) ?? 0);
    const rows = keep.filter((e, i) => i >= keep.length - cap || e.waiting);
    const entries = groupTimeline(foldRuns(rows, (k) => this.foldOpen.has(k), (e) => this.isOpen(e.s, e.it))); // #171: old announcements of a leader fold into one line
    if (keep.length > rows.length) entries.unshift({ who: "more", key: `more|${pick}`, n: keep.length - rows.length, room: pick }); // the older entries not drawn
    const { rx, work: rxWork } = this.reactView(pick, raw, rstore, terms); // #251: rxWork = the sessions working on a message now (entry key -> [{actor, addr}])
    this.step("v-rx"); // #305
    return { terms, solo, tabs, pick, raw, shown, filter, who, choices, counts: filterCounts(scope, base), entries, threads, roots, msgModel, asks: asks.filter((a) => a.owner === pick), reports: reps.filter((r) => r.owner === pick),
      rx, rxWork, inb: solo ? null : { leaders, all: asks, mineIn: mine, poData, ph } }; // #219: what the Inbox reads too (made once per frame here)
  }

  // Remembers that the person has the picked room's newest message on screen. Both the window and the dock show a room, so both
  // count — but only while the view is being drawn (a hidden dock keeps loading; that is not reading).
  markSeen() {
    if (!this.drawnAt || !this.drawing()) return; // never drawn, or not drawn lately: nobody has seen it
    try {
      const v = this.view();
      const was = shared(SEEN_KEY) ?? {};
      if (v.pick) { const st = snapStep(shared(SNAP_KEY), v.pick, was, Date.now()); if (st.next) putShared(SNAP_KEY, st.next); } // taken before the marker moves
      const next = seenNext(was, v.pick, v.raw);
      if (next) putShared(SEEN_KEY, next);
      this.markThread(v); // #219: the thread on screen is read too
    } catch {}
  }

  // #219: the open thread of the picked room is on screen: its unread pill counts from now on (once per newer message, not at every draw).
  markThread(v = null, force = false) {
    const lead = this.nav?.thread;
    if (!lead) return;
    const view = v ?? this.view();
    if (!view.pick) return;
    const m = this.nav?.threadKind === "m"; // #226: a message's thread: its own marker "<room>|m:<key>" (a leader's own thread also marks that leader's)
    const key = m ? `${view.pick}|m:${lead}` : `${view.pick}|${lead}`;
    const th = m ? (view.roots ?? []).find((x) => x.key === lead) : (view.threads ?? []).find((x) => x.lead === lead);
    try {
      const cur = this.lateGet(THREAD_SEEN_KEY) ?? {};
      if (!force && !((th?.last ?? 0) > (Number(cur[key]) || 0)) && !(th?.unread > 0)) return;
      const now = Date.now();
      this.lateWant(THREAD_SEEN_KEY, { [key]: now, ...(m && th?.kind === "lead" ? { [`${view.pick}|${th.lead}`]: now } : {}) }, "patch"); // #255: queued (lateTick writes it once no draw is open): a setShared at the open re-rendered every mod over the thread's first draw
    } catch {}
  }

  pickPo(id, c) {
    this.heldAt = 0;
    this.syncRoom(id);
    try { if (soloMode(this.liveTerms())) putShared(SOLO_PICK_KEY, id); else putShared(PICK_KEY, id); } catch {}
    this.menu = null;
    this.markSeen();
    c.notify();
  }

  // #192: 보관 / 꺼내기 of a room. The choice lives in the shared ARCHIVE_KEY (a restore is the negative time); a newer message brings an archived room back (see offRooms).
  archiveRoom(id, c) {
    if (!id) return;
    try {
      putShared(ARCHIVE_KEY, { ...(shared(ARCHIVE_KEY) ?? {}), [id]: Date.now() });
      if (shared(PICK_KEY) === id) putShared(PICK_KEY, ""); // the room shown moves on to another one
    } catch {}
    this.menu = null;
    c.notify();
  }
  restoreRoom(id, c) {
    if (!id) return;
    try { putShared(ARCHIVE_KEY, { ...(shared(ARCHIVE_KEY) ?? {}), [id]: -Date.now() }); } catch {}
    c.notify();
  }

  peek(s) {
    const term = this.terminalOf(s);
    if (term?.address) run("terminal.peek", { terminal: term.address });
    else this.say("그 워커 터미널이 지금 없습니다.", true);
  }

  say(text, bad = false) { this.msg = { text, bad, at: Date.now() }; if (bad) this.diag(`notice: ${cutHead(String(text ?? ""), 200)}`); } // drawn as a floating notice over the top of the room (see render), gone after MSG_MS; #250: diag.log keeps what a red one said

  // The ONE way the panel puts text into a PO terminal (answer buttons, the answer box, option chips and the chat box):
  // clipboard -> focus the PO pane -> terminal.paste -> Enter after PASTE_SETTLE_MS (submitPo) -> the keyboard goes back to where it was.
  // Returns what happened to this call:
  //   "sent"    pasted and Enter is on its way (the record turns "sent" once the Enter went through, "noenter" if it did not)
  //   "held"    the PO is blocked on a prompt (Enter would answer it): pasted only, the person answers the prompt first
  //   "opening" the PO has no pane: it is opened and the text is delivered by itself once the pane exists (`ok(r)` runs then)
  //   "nopane"  the pane did not open in time / vanished again: nothing sent ("다시 보내기" on the bubble)
  //   "failed"  the paste command failed: nothing sent ("다시 보내기" on the bubble)
  //   "busy"    a send to this PO is still waiting for its pane: this one was not started
  // `rec` {text, line, to, po (the room), kind}: what the person wrote, recorded once at "sending" and moved on as the real outcome is known.
  // `id`/`opened`: a resend of that record / the second pass after the pane opened (never opens a pane a second time).
  deliver(po, text, c, rec = null, ok = null, id = "", opened = false) {
    text = cleanText(text); // nothing but plain text is pasted into a PO
    const who = whoGets(rec, po);
    if (!opened && this.opening.has(po)) { this.say(`${who}의 칸을 여는 중입니다. 열리면 먼저 보낸 글이 자동으로 갑니다.`, true); return "busy"; }
    if (!id) id = this.record({ ...rec, line: text }, "sending");
    if (this.mained) return this.deliverByAddress(po, text, c, rec, ok, id); // UI mode: no terminal block is on screen, so there is no pane to focus or paste into
    try {
      c.write_to_clipboard(text);
      if (!this.backs.has(id)) { let fp = ""; try { fp = focused()?.pane ?? ""; } catch {} this.backs.set(id, fp); } // where the keyboard is now: given back after Enter
      const back = this.backs.get(id) ?? "";
      if (!(panes() ?? []).some((p) => p.terminal === po)) {
        if (opened) { this.mark(id, "nopane"); this.backs.delete(id); this.say(`${who}의 칸이 열리지 않아 보내지 못했습니다. 말풍선의 '다시 보내기'를 누르세요.`, true); return "nopane"; }
        run("terminal.keep", { terminal: po }); // finishes in the background
        this.awaitPane(po, text, c, rec, ok, id);
        this.say(`${who}에 칸이 없어 여는 중입니다. 열리면 자동으로 보냅니다.`);
        return "opening";
      }
      const blocked = this.isBlocked(po); // a prompt waits there: Enter would answer it
      keysAway(); // #233: the shell must not take the keyboard back in the middle of the paste
      run("pane.focus", { terminal: po }); // terminal.paste has no terminal argument: it pastes into the focused terminal
      try { run("terminal.paste", {}); }
      catch { this.mark(id, "failed"); this.restore(back, c, id); this.say(`${who}에 붙여 넣지 못해 보내지 않았습니다. 말풍선의 '다시 보내기'를 누르세요.`, true); return "failed"; }
      if (blocked) { this.mark(id, "held"); this.restore(back, c, id, PASTE_SETTLE_MS); this.say(`${who}가 질문에 답을 기다리는 중이라 붙여 넣기만 했습니다. 아래 질문에 먼저 답하세요.`); return "held"; }
      this.submitPo(po, c, PASTE_SETTLE_MS + Math.min(600, Math.floor(String(text).length / 2)), back, id); // a longer paste gets longer to land
      this.say(`${who}에 보냈습니다.`);
      return "sent";
    } catch (e) { this.mark(id, "failed"); this.backs.delete(id); throw e; }
  }

  // A send to a PO with no pane: the pane is opening. Polls for it (PANE_POLL_MS, up to PANE_WAIT_MS) and delivers once, or gives up with "nopane".
  awaitPane(po, text, c, rec, ok, id) {
    const who = whoGets(rec, po);
    this.opening.add(po);
    this.mark(id, "opening");
    const t0 = Date.now();
    const giveUp = (cx) => {
      this.opening.delete(po); this.backs.delete(id); this.mark(id, "nopane");
      this.say(`${who}의 칸이 열리지 않아 보내지 못했습니다. 말풍선의 '다시 보내기'를 누르세요.`, true);
      this.noteReq?.("send"); try { cx.notify(); } catch {}
    };
    const poll = (cx) => {
      let has = false;
      try { has = (panes() ?? []).some((p) => p.terminal === po); } catch {}
      if (!has) {
        if (Date.now() - t0 >= PANE_WAIT_MS) { giveUp(cx); return; }
        try { cx.timer.after(PANE_POLL_MS, poll); } catch { giveUp(cx); }
        return;
      }
      const go = (c2) => { // `opening` stays set until the delivery is done: a second send in the settle gap is "busy", not a race
        try { const r = this.deliver(po, text, c2, rec, ok, id, true); if (r === "sent" || r === "held") { try { ok?.(r); } catch {} } }
        catch (e) { this.say(`붙여 넣지 못했습니다: ${cutHead(String(e?.message ?? e), 160)}`, true); }
        this.opening.delete(po);
        this.noteReq?.("send"); try { c2.notify(); } catch {}
      };
      try { cx.timer.after(PASTE_SETTLE_MS, go); } catch { go(cx); } // the new pane's terminal needs a moment before it takes a paste
    };
    try { c.timer.after(PANE_POLL_MS, poll); } catch { giveUp(c); }
  }

  // A terminal on a question: hc says blocked, or it is the Codex hook review that 코디네이터 켜기 found on screen (hc does not report that one).
  isBlocked(po) { return String(this.liveTerms().find((t) => t.address === po)?.status ?? "").toLowerCase() === "blocked" || (this.medAsk?.po === po && Boolean(this.medAsk.hook)); }

  // UI mode (`main`): the PO terminal has no pane, so nothing is focused, kept, pasted from the clipboard or given the keyboard back. The text goes by terminal
  // address with `hc send <po> <text> --json` (paste + Enter in one step; the path the #41 restart already uses). Runs in cx.spawn; returns at once:
  //   "opening"  the send is in flight (the record is "sending"; it turns "sent" and `ok("sent")` runs when `hc send` reports started, else "failed" + the reason)
  //   "failed"   the PO is on a prompt (`hc send` would refuse; --force is never used): nothing sent
  // One send per PO at a time (`opening`, same guard as the pane path). Real-app behavior of a hidden terminal is unverified (see docs/mods/inbox.md).
  deliverByAddress(po, text, c, rec, ok, id) {
    const lead = toLead(rec) ? rec.to : ""; // #226: a send to a leader's own terminal names that leader (and never uses the room's 코디네이터 hook)
    const who = lead ? shortName(lead) : `코디네이터(${po})`, dat = lead ? `${who}에게` : `${who}에`;
    if (this.isBlocked(po)) {
      this.mark(id, "failed");
      this.say(`${who}가 질문에 답을 기다리는 중이라 보내지 않았습니다. 질문에 먼저 답한 뒤 말풍선의 '다시 보내기'를 누르세요.`, true);
      return "failed";
    }
    this.opening.add(po);
    this.mark(id, "sending");
    const fail = (why, cx) => {
      this.opening.delete(po); this.mark(id, "failed");
      if (lead || !this.tpShow?.(rec?.po, po, cx)) this.say(`${dat} 보내지 못했습니다: ${why}. 말풍선의 '다시 보내기'를 누르세요.`, true); // #212: a window of the PO terminal may be holding the keys: show the screen
      this.noteReq?.("send"); try { cx.notify(); } catch {}
    };
    try {
      c.spawn(async (cx) => {
        let r = null;
        const t0 = Date.now();
        try { r = await hc(["send", "--json", "--", po, text]); } catch (e) { r = { code: -1, stdout: "", stderr: String(e?.message ?? e) }; }
        const res = restartSendResult(r);
        if (!res.ok) {
          this.diag(`desk send failed: ${res.detail} (po ${po})`);
          if (res.notStarted) { // no turn started: read the PO's screen — the text in its input only needs Enter (no second paste), else it did not arrive
            let rd = null;
            try { rd = await hc(["read", po, "--lines", String(PROMPT_LINES)]); } catch {}
            if (rd && rd.code === 0 && inputHas(String(rd.stdout ?? ""), text) && !this.isBlocked(po)) {
              this.opening.delete(po); this.mark(id, "noenter");
              if (lead || !this.tpShow?.(rec?.po, po, cx)) this.say(`${who}의 입력창에 글은 들어갔지만 시작되지 않았습니다. 말풍선의 'Enter 누르기'를 누르세요.`, true);
              this.noteReq?.("send"); try { cx.notify(); } catch {}
              return;
            }
          }
          // `hc send` gave up without seeing a turn start, but the text may still have reached the PO (#111: a PO that was busy queues a pasted line and
          // submits it when its turn ends, so it is neither in the input box nor started yet). The PO's hook writes a "me" line when a prompt is
          // submitted: wait a little for it before calling the send failed. A line that arrives later still turns the bubble "sent" in the timeline.
          if (res.notStarted && !lead && rec?.po && await this.poSeen(cx, rec.po, { line: text, text: rec.text ?? text }, t0)) {
            this.diag(`desk send: hc reported no turn, the PO's hook saw the line (po ${po})`);
            this.opening.delete(po); this.mark(id, "sent");
            try { ok?.("sent"); } catch {}
            this.say(`${dat} 보냈습니다.`);
            this.noteReq?.("send"); try { cx.notify(); } catch {}
            return;
          }
          fail(res.why, cx);
          return;
        }
        this.opening.delete(po);
        this.mark(id, "sent");
        try { ok?.("sent"); } catch {}
        this.say(`${dat} 보냈습니다.`);
        this.noteReq?.("send"); try { cx.notify(); } catch {}
      });
    } catch (e) { fail(cutHead(String(e?.message ?? e), 80), c); return "failed"; }
    return "opening";
  }

  // Gives the keyboard back after a send (Dock, window and pane alike): the pane that had it before, then this desk's box.
  restore(back, c, id = "", after = 0) {
    const go = (cx) => {
      if (id) this.backs.delete(id);
      if (back) { try { keysAway(); run("pane.focus", { pane: back }); } catch {} }
      try { this.chat.focus(); } catch {}
      this.noteReq?.("restore"); try { cx.notify(); } catch {}
    };
    if (after > 0) { try { c.timer.after(after, go); return; } catch {} }
    go(c);
  }

  // Waits (bounded by RESTART_REC_MS) for the PO's hook to record `m` ({line, text}) as submitted after `since`; true when it did.
  async poSeen(cx, room, m, since) {
    const t0 = Date.now();
    for (;;) {
      try { if (hookProved(await this.poMe(room), m, since, SEND_PROOF_BACK_MS)) return true; } catch {}
      if (Date.now() - t0 >= RESTART_REC_MS) return false;
      try { await this.sleepOn(cx, 1000); } catch { return false; }
    }
  }
  // One line of the person's own history per desk send (the timeline draws it as the right-hand bubble). Returns its id ("" when nothing was recorded).
  record(rec, status) {
    try {
      const x = chatRecord(rec, status, Date.now(), `${this.uid}${++this.seq}`);
      if (!x) return "";
      putShared(CHAT_KEY, [...(shared(CHAT_KEY) ?? []), x].slice(-MAX_CHAT));
      return x.id;
    } catch { return ""; }
  }
  // Moves record `id` to `status` (a no-op when it already has it).
  mark(id, status) {
    if (!id) return;
    try { const next = setChatStatus(shared(CHAT_KEY) ?? [], id, status, Date.now()); if (next) putShared(CHAT_KEY, next); } catch {}
  }
  // The bubble's "삭제": a bubble that failed to send is removed from the chat for good (it does not come back when the chat is opened again).
  discard(id, c) {
    const r = this.recordOf(id);
    if (!r || !this.recordActs(r, this.recordPo(r)).includes("delete")) return;
    try { const next = dropChat(shared(CHAT_KEY) ?? [], id); if (next) putShared(CHAT_KEY, next); } catch {}
    this.backs.delete(id);
    c.notify();
  }
  recordOf(id) { try { return (sharedNow(CHAT_KEY) ?? []).find((x) => x?.id === id) ?? null; } catch { return null; } }

  // The ask card a send answered (record field `ak`) is marked sent / held, so a resend or Enter that went through closes it like the first send.
  markAsk(r, how) {
    if (!r?.ak || !r?.to) return;
    try { putShared(SENT_KEY, { ...(shared(SENT_KEY) ?? {}), [r.to]: r.ak + (how === "held" ? "|held" : "") }); } catch {}
  }

  // The PO terminal a record goes to, and the buttons its bubble offers right now (its status, whether the PO is blocked, the age of the status).
  // #226: a chat line that names a leader was sent into that leader's own terminal (no PO relay), so a resend / Enter goes there; other records (an answer ...) still go to the PO.
  recordPo(r) {
    const list = this.liveTerms();
    if (toLead(r)) return chatTarget(list, [r.to], r.po).po;
    return (r.to ? findPo(list, r.to) : null) || chatTarget(list, [], r.po).po;
  }
  recordActs(r, po, now = Date.now()) {
    const at = Number(r.at ?? r.ms) || 0;
    return mineActs(liveStatus(r.status, at, now), po ? this.isBlocked(po) : false, now - at);
  }

  // The bubble's "다시 보내기": the same text to the same PO, on the same record (no second bubble). Only when nothing reached the PO, or the pasted
  // line is gone. The record is "sending" before anything is pasted, so a second click (still "sending") does nothing: no double paste + Enter.
  resend(id, c) {
    const r = this.recordOf(id);
    if (!r) return;
    const po = this.recordPo(r);
    if (!this.recordActs(r, po).includes("resend")) return;
    if (!po) { this.say(toLead(r) ? `${shortName(r.to)} 워커가 열려 있지 않아 보내지 못했습니다.` : NO_PO(), true); c.notify(); return; }
    const before = r.status;
    if (bangCommand(r.line || r.text) !== null) { this.resendBang(id, c, po, r, before); return; }
    this.mark(id, "sending");
    try {
      const out = this.deliver(po, r.line || r.text, c, r, (r2) => this.markAsk(r, r2), id);
      if (out === "busy") this.mark(id, before);
      else if (out === "sent" || out === "held") this.markAsk(r, out);
    } catch (e) { this.say(`붙여 넣지 못했습니다: ${cutHead(String(e?.message ?? e), 160)}`, true); }
    c.notify();
  }

  // A '!' bubble's resend goes through the same guard as the first send (PO idle, pane open, input box empty), so a resend never types into a PO that
  // has since started working or has text in its box. A refusal puts the record back as it was and says why.
  resendBang(id, c, po, r, before) {
    const stop = (why, cx = c) => { this.bangBusy = false; this.mark(id, before); this.say(`${why} '!' 명령은 보내지 않았습니다. 상태를 확인한 뒤 '다시 보내기'를 누르세요.`, true); try { cx.notify(); } catch {} };
    if (this.bangBusy) { this.say("앞의 '!' 명령을 확인하는 중입니다. 잠시 뒤에 다시 보내세요.", true); try { c.notify(); } catch {} return; }
    if (this.mained) { this.say("대화 화면에서는 코디네이터 터미널에 글을 그대로 붙여 넣을 수 없어 '!' 명령을 보내지 않았습니다.", true); try { c.notify(); } catch {} return; }
    const gate = this.bangGate(po);
    if (gate) { this.say(`${gate} '!' 명령은 보내지 않았습니다.`, true); try { c.notify(); } catch {} return; }
    this.mark(id, "sending");
    this.bangBusy = true;
    this.bangCheck(c, po, stop, (cx, clip) => {
      this.bangBusy = false;
      try {
        const out = this.deliver(po, r.line || r.text, cx, r, (r2) => this.markAsk(r, r2), id);
        this.bangClipBack(cx, clip, out);
        if (out === "busy") this.mark(id, before);
        else if (out === "sent" || out === "held") this.markAsk(r, out);
      } catch (e) { this.say(`붙여 넣지 못했습니다: ${cutHead(String(e?.message ?? e), 160)}`, true); }
      this.noteReq?.("send"); try { cx.notify(); } catch {}
    });
  }

  // The bubble's "Enter 누르기": the text is in the PO's normal prompt and only Enter is missing. Before the key goes, the PO's screen is read and the
  // pasted line must still be in its input (else "gone": send it again); refused when the PO now waits on a question (at the click and again right before the key).
  enterNow(id, c) {
    const r = this.recordOf(id);
    if (!r) return;
    const po = this.recordPo(r);
    if (!this.recordActs(r, po).includes("enter")) return;
    const who = whoGets(r, po); // #226: a line sent straight to a leader
    if (!po) { this.say(toLead(r) ? `${shortName(r.to)} 워커가 열려 있지 않아 Enter를 누르지 못했습니다.` : NO_PO(), true); c.notify(); return; }
    if (this.isBlocked(po)) { this.say(`${who}가 지금 질문 중이라 Enter를 누르지 않았습니다. 질문에 먼저 답하세요.`, true); c.notify(); return; }
    const before = r.status;
    const back = (st, msg) => { this.mark(id, st); if (msg) this.say(msg, true); try { c.notify(); } catch {} };
    this.mark(id, "sending");
    let rd;
    try { rd = hc(["read", po, "--lines", String(PROMPT_LINES)]); } catch { back(before, `${who}의 화면을 읽지 못해 Enter를 누르지 않았습니다.`); return; }
    Promise.resolve(rd).then((o) => {
      if (!(o && o.code === 0)) { back(before, `${who}의 화면을 읽지 못해 Enter를 누르지 않았습니다.`); return null; }
      if (!inputHas(String(o.stdout ?? ""), r.line || r.text)) { back("gone", `${who}의 입력창에 보낸 글이 없어 Enter를 누르지 않았습니다. '다시 보내기'를 누르세요.`); return null; }
      if (this.isBlocked(po)) { back(before, `${who}가 질문 중이 되어 Enter를 누르지 않았습니다. 질문에 먼저 답하세요.`); return null; }
      return hc(["keys", po, "enter"]);
    }).then((k) => {
      if (k === null) return;
      const okk = Boolean(k && k.code === 0);
      this.mark(id, okk ? "sent" : "noenter");
      if (okk) this.markAsk(r, "sent");
    }).catch(() => back("noenter", "")).then(() => { this.noteReq?.("send"); try { c.notify(); } catch {} });
  }

  // ---- A blocked PO's screen in the desk (so the person answers it without opening the terminal). Only shown while the room's PO is "blocked".
  // The desk reads the last lines (`hc read`) and offers the numbered choices it finds, Enter and Esc. Every key is pressed by the person's click, never by
  // the desk itself, and refused unless the PO is still blocked (a stale panel must not answer a different prompt).
  readPrompt(po, cx) {
    const now = Date.now();
    const cur = this.prompt?.po === po ? this.prompt : null;
    if ((this.promptBusy && now - this.promptBusyAt < PROMPT_TIMEOUT_MS) || (cur && now - cur.at < (cur.failed ? PROMPT_RETRY_MS : PROMPT_REFRESH_MS))) return;
    const gen = ++this.promptGen;
    this.promptBusy = true; this.promptBusyAt = now;
    let done = false;
    // Every ending fills this.prompt (the screen, or {failed: true}), so the panel never stays on "reading": a read that fails, comes back empty or
    // takes too long is shown as "could not read" and tried again. After an await only the spawn's / timer's own cx is used (a render's cx is not
    // good any more by then, #92).
    const fin = (text, c2) => {
      if (done || gen !== this.promptGen) return;
      done = true; this.promptBusy = false;
      const failed = !String(text ?? "").trim();
      const same = !failed && cur && !cur.failed && promptSame(cur.text, text);
      this.prompt = same ? { ...cur, at: Date.now() } : { po, at: Date.now(), text: failed ? "" : text, failed };
      const chain = ++this.promptChain;
      if (!same) this.softNotify(c2, "prompt");
      try { c2.timer.after((failed ? PROMPT_RETRY_MS : PROMPT_REFRESH_MS) + 100, (c3) => { if (chain === this.promptChain && this.isBlocked(po)) this.readPrompt(po, c3); }); } catch {}
    };
    try { cx.timer.after(PROMPT_TIMEOUT_MS, (c2) => fin("", c2)); } catch {}
    const read = async () => { try { const o = await hc(["read", po, "--lines", String(PROMPT_LINES)]); return o && o.code === 0 ? String(o.stdout ?? "") : ""; } catch { return ""; } };
    try { cx.spawn(async (c2) => { fin(await read(), c2); }); } catch { read().then((text) => fin(text, cx)); }
  }
  // A key press from the question panel. Never on a stale panel: the PO must still be blocked, and its screen is read again right before the key
  // and must show the same question the buttons were built from (else the panel is refreshed and no key goes).
  pressPrompt(po, key, c, seen) { // seen = promptSig of the screen the clicked button was drawn from (the panel passes it)
    const say = (text, bad = true) => { this.say(text, bad); try { c.notify(); } catch {} };
    if (!this.isBlocked(po)) { this.prompt = null; say(`코디네이터(${po})가 이제 질문 중이 아니라 ${key}를 누르지 않았습니다.`); return; }
    const shown = this.prompt?.po === po ? this.prompt : null;
    if (!shown) { say(`코디네이터(${po})의 화면을 아직 읽지 못해 ${key}를 누르지 않았습니다. 잠시 뒤 다시 누르세요.`); return; }
    const want = seen ?? promptSig(shown.text);
    if (!want || (seen === undefined && shown.failed)) { say(`코디네이터(${po})의 화면을 읽지 못해 처음 본 질문이 없어 ${key}를 누르지 않았습니다. 다시 읽기를 누르세요.`); return; } // never a key for a screen the person has not seen
    const fail = () => say(`코디네이터(${po})의 화면을 다시 읽지 못해 ${key}를 누르지 않았습니다.`);
    let rd;
    try { rd = hc(["read", po, "--lines", String(PROMPT_LINES)]); } catch { fail(); return; }
    Promise.resolve(rd).then((o) => {
      if (!(o && o.code === 0)) { fail(); return null; }
      const text = String(o.stdout ?? "");
      if (promptSig(text) !== want) { this.prompt = { po, at: Date.now(), text }; say("질문이 바뀌었습니다, 다시 확인하세요"); return null; }
      if (!this.isBlocked(po)) { this.prompt = null; say(`코디네이터(${po})가 이제 질문 중이 아니라 ${key}를 누르지 않았습니다.`); return null; }
      return hc(["keys", po, key]);
    }).then((k) => {
      if (k === null) return;
      const okk = Boolean(k && k.code === 0);
      say(okk ? `코디네이터(${po})에 ${key}를 눌렀습니다.` : `코디네이터(${po})에 ${key}를 누르지 못했습니다.`, !okk);
      if (this.prompt) this.prompt.at = 0;
    }).catch(() => say(`코디네이터(${po})에 ${key}를 누르지 못했습니다.`));
  }
  promptPanel(t, v, cx) {
    const po = v.pick && v.pick !== PO_OTHER ? chatTarget(v.terms, [], v.pick).po : "";
    return this.promptPanelOf(t, v, cx, this.promptFor || po);
  }
  promptPanelOf(t, v, cx, po) { // #90: a solo room works too (the room is its terminal); the same re-read check before every key
    if (!po || !this.isBlocked(po)) { this.prompt = null; return null; }
    try { this.readPrompt(po, cx); } catch { this.promptBusy = false; this.prompt = { po, at: Date.now(), text: "", failed: true }; }
    const shown = this.prompt?.po === po ? this.prompt : null;
    const lines = shown ? promptTail(shown.text, 40) : [];
    const parsed = shown ? promptParse(shown.text) : { options: [], head: [], tabs: "" };
    const opts = parsed.options;
    const hook = shown ? codexHookReview(shown.text) : null;
    const sig = shown && !shown.failed ? promptSig(shown.text) : undefined; // the question these buttons are drawn from: a click is checked against it, not against a later read
    const key = (k, label, tip, primary) => this.button(t, `pp-${k}`, label, (c) => this.pressPrompt(po, k, c, sig), { primary, tip });
    // Never a dead end: whatever the read or the parse gave, the person can open that terminal and answer there (and read the screen as it is).
    const note = !shown ? "화면을 읽는 중…"
      : !lines.length ? "화면을 읽지 못했습니다. '다시 읽기'를 누르거나 '터미널 열기'로 직접 답하세요."
      : hook ? "Codex가 훅 실행 승인을 기다립니다. 훅 내용을 확인한 뒤 직접 고르세요(자동으로 신뢰하지 않습니다)."
      : !opts.length ? "선택지를 찾지 못했습니다. 아래 화면 그대로를 보고 '터미널 열기'로 직접 답하세요." : "";
    return v_flex().id("po-prompt").flex_none().min_w(0).max_h(PROMPT_MAX_H).mx(10).mb(6).p(10).gap(8).rounded(8).bg(t.blocked + "14").border(1).border_color(t.blocked + "55").on_mouse_down("left", stop)
      .child(div().min_w(0).truncate().text_size(fz(11)).font_semibold().text_color(t.blocked).child(soloWords("코디네이터가 질문 중입니다 — 화면 끝")))
      .when(Boolean(note), (el) => el.child(div().min_w(0).text_size(fz(11)).text_color(t.dim).child(note)))
      .child(v_flex().id("po-prompt-lines").min_w(0).min_h(0).max_h(PROMPT_LINES_H).overflow_y_scrollbar().gap(2)
        .children(lines.map((l, i) => div().min_w(0).text_size(fz(11)).text_color(t.muted).child(this.text(`pp-l${i}`, chatHtml(l))))))
      .child(h_flex().min_w(0).gap(6).items_center().flex_wrap()
        .children(opts.map((o) => this.button(t, `pp-${o.key}`, `${o.key}. ${o.label.length > 32 ? `${cutHead(o.label, 31)}…` : o.label}`, (c) => this.pressPrompt(po, o.key, c, sig), { primary: o.on, tip: o.label })))
        .when(Boolean(parsed.tabs), (el) => el.child(key("left", "← 이전 질문", `질문 탭을 앞으로(${parsed.tabs})`)).child(key("right", "다음 질문 →", `질문 탭을 뒤로(${parsed.tabs})`)))
        .when(Boolean(hook), (el) => el.child(key("t", hook.all ? "t 모두 신뢰" : "t 신뢰", "훅을 신뢰하고 실행을 허용합니다(Codex 화면의 t)")))
        .child(key("enter", "Enter", soloWords("화면에서 강조된 선택지를 확정합니다(코디네이터가 질문 중일 때만)")))
        .child(key("esc", "Esc", soloWords("질문을 취소합니다(코디네이터가 질문 중일 때만)")))
        .child(this.button(t, "pp-term", "터미널 열기", (c) => { try { run("terminal.peek", { terminal: po }); } catch (e) { this.say(`터미널을 열지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); } c.notify(); }, { tip: soloWords("이 코디네이터의 화면을 엽니다(키는 누르지 않습니다)") }))
        .child(this.button(t, "pp-reread", "다시 읽기", (c) => { this.prompt = null; this.promptBusy = false; c.notify(); }, { tip: soloWords("코디네이터 화면을 다시 읽습니다") })));
  }

  // The question panel for the coordinator that 코디네이터 켜기 is starting (medAsk): the same panel, aimed at that terminal for this one call.
  medPrompt(t, v, cx) {
    this.promptFor = this.medAsk?.po ?? "";
    try { return this.promptPanel(t, v, cx); } finally { this.promptFor = ""; }
  }
  // #297: the first line of a new 코디네이터. Falls back to "/PO" (today's behavior) when the helper cannot answer. `kind` = its agent CLI ("$coordinator" in Codex).
  async medLine(kind = "") {
    try {
      const r = await exec("node", [PROMPTS(), "mediator", ...(/^[a-z]+$/.test(kind) ? ["--kind", kind] : [])], { timeout: 5000 });
      const j = JSON.parse(String(r?.stdout ?? "").trim().split("\n").pop());
      if (typeof j?.line === "string" && j.line.trim()) return j.line.trim();
    } catch {}
    return "/PO";
  }
  // How a new coordinator starts (agent-cli.cjs launch coordinator): {kind, label, argv, remoteFlag, exitLine, caps, ...}, or null = Claude as before (restartClaudeLine's own line).
  // `chId` = the channel it starts for: that channel's own CLI choice, else the default ("" = the default, a new space has no channel yet).
  async coordLaunch(chId = "") {
    try {
      const r = await exec("node", [AGENT_CLI(), "launch", "coordinator", ...(chId ? [JSON.stringify({ channel: chId })] : [])], { timeout: 8000 });
      const j = JSON.parse(String(r?.stdout ?? "").trim().split("\n").pop());
      if (j?.ok === true && typeof j.kind === "string" && Array.isArray(j.argv)) { this.coordCli = j; return j; }
    } catch {}
    return null;
  }
  // The channel id of a room (the channel whose id or po is the room), else the room id itself (agent-cli.cjs maps a room id to its channel too).
  roomCh(room) {
    const c = cleanChannels(this.data?.channels).find((x) => !x.deleted && (x.id === room || x.po === room));
    return c?.id ?? (typeof room === "string" ? room : "");
  }

  // ---- "코디네이터 새로 시작" (per room): /clear, then /PO (#226: a channel's 코디네이터). A legacy /PO hub (`hand`) first gets a handoff note request and the run
  // waits for the note. State per room in this.rs[room] =
  // {phase: confirm | run | timeout | fail | done, hand, n (steps done, see restartSteps), gen, po, id, since (ms the request went in), path, note {text, ms}, quiet, why}.
  // Every step is the person's one click on 새로 시작 (nothing starts by itself); each timer step checks the run is still the same (gen) and the PO is not on a prompt.
  restartAlive(room, g) { const r = this.rs.get(room); return Boolean(r) && r.gen === g; }
  restartSet(room, g, patch, c) {
    const r = this.rs.get(room);
    if (!r || r.gen !== g) return false;
    this.rs.set(room, { ...r, ...patch });
    try { c.notify(); } catch {}
    return true;
  }
  restartFail(room, g, why, c) { this.restartSet(room, g, { phase: "fail", why }, c); this.say(`코디네이터 새로 시작을 멈췄습니다: ${why}`, true); }
  restartOpen(room, c, hand = false) { if (!this.rs.get(room)) this.rs.set(room, { phase: "confirm", hand: Boolean(hand), n: 0, gen: ++this.rgen }); try { c.notify(); } catch {} }
  restartClose(room, c) { this.rs.delete(room); this.rgen++; try { c.notify(); } catch {} } // a run in progress stops asking: the timers see a new gen
  // The helper reads the note file (the desk cannot read files itself).
  async handoffRead(id) {
    try {
      const r = await exec("node", [HELPER(), "handoff", id], { timeout: 5000 });
      if (r.code === 0) return JSON.parse(r.stdout);
    } catch {}
    return { path: "", exists: false, ms: 0, size: 0, text: "" };
  }
  // The whole run is ONE async function inside cx.spawn: a click's or a timer's cx is only good during its own call, so after an await
  // only the spawn's cx is used (never the click's c). Waiting is sleepOn (a timer that resolves a promise), never a callback chain.
  // A Codex PO is never "blocked" by its async questions, so promptPanel stays empty: this panel reads its screen while the room is open.
  readCodexAsk(po, cx) {
    const now = Date.now();
    const cur = this.cxq?.po === po ? this.cxq : null;
    if ((this.cxqBusy && now - this.cxqBusyAt < PROMPT_TIMEOUT_MS) || (cur && now - cur.at < PROMPT_REFRESH_MS)) return;
    const gen = ++this.cxqGen;
    this.cxqBusy = true; this.cxqBusyAt = now;
    const fin = (text, c2) => {
      if (gen !== this.cxqGen) return;
      this.cxqBusy = false;
      const ask = text ? codexAsk(text) : null;
      const sig = JSON.stringify(ask);
      const changed = !cur || cur.sig !== sig;
      this.cxq = { po, at: Date.now(), text, ask, sig };
      if (changed) this.softNotify(c2, "codex-ask");
      const chain = ++this.cxqChain;
      try { c2.timer.after(PROMPT_REFRESH_MS + 100, (c3) => { if (chain === this.cxqChain && this.cxqWant === po) this.readCodexAsk(po, c3); }); } catch {}
    };
    const read = async () => { try { const o = await hc(["read", po, "--lines", String(CODEX_ASK_LINES)]); return o && o.code === 0 ? String(o.stdout ?? "") : ""; } catch { return ""; } };
    try { cx.spawn(async (c2) => { fin(await read(), c2); }); } catch { read().then((text) => fin(text, cx)); }
  }
  codexAskPanel(t, v, cx) {
    const po = v.pick && v.pick !== PO_OTHER ? chatTarget(v.terms, [], v.pick).po : "";
    if (!po || agKind(this.liveTerms().find((x) => x.address === po)) !== "codex" || this.isBlocked(po)) { this.cxqWant = ""; return null; }
    this.cxqWant = po;
    try { this.readCodexAsk(po, cx); } catch { this.cxqBusy = false; }
    const ask = this.cxq?.po === po ? this.cxq.ask : null;
    if (!ask) return null;
    const room = v.pick;
    return v_flex().id("cx-ask").flex_none().min_w(0).max_h(PROMPT_MAX_H).mx(10).mb(6).p(10).gap(8).rounded(8).bg(t.blocked + "14").border(1).border_color(t.blocked + "55").on_mouse_down("left", stop)
      .child(div().min_w(0).truncate().text_size(fz(11)).font_semibold().text_color(t.blocked).child(soloWords(`코디네이터가 질문했습니다 (${ask.qs.length}개)`)))
      .child(v_flex().id("cx-ask-qs").min_w(0).min_h(0).max_h(PROMPT_LINES_H).overflow_y_scrollbar().gap(8)
        .children(ask.qs.map((q, qi) => v_flex().min_w(0).gap(4)
          .child(div().min_w(0).text_size(fz(12)).text_color(t.foreground).child(this.text(`cx-q${qi}`, chatHtml(q.title))))
          .child(q.options.length
            ? h_flex().min_w(0).gap(6).items_center().flex_wrap().children(q.options.map((o, oi) => this.button(t, `cx-${qi}-${oi}`, `${oi + 1}. ${o.length > 32 ? `${cutHead(o, 31)}…` : o}`, (c) => this.answerCodex(po, room, q, oi, c), { tip: o })))
            : div().min_w(0).text_size(fz(11)).text_color(t.dim).child("선택지가 없는 질문입니다. 아래 입력창에 답을 쓰세요.")))))
      .child(h_flex().min_w(0).gap(6).items_center().flex_wrap()
        .child(div().flex_1().min_w(0).text_size(fz(11)).text_color(t.dim).child(ask.live ? "버튼을 누르면 Codex 답 창에서 그 선택지를 고릅니다." : "Codex가 턴을 마쳐 답 창이 닫혔습니다. 버튼을 누르면 답을 채팅으로 보냅니다."))
        .child(this.button(t, "cx-term", "터미널 열기", (c) => { try { run("terminal.peek", { terminal: po }); } catch (e) { this.say(`터미널을 열지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); } c.notify(); }, { tip: soloWords("이 코디네이터의 화면을 엽니다(키는 누르지 않습니다)") })));
  }
  // Live: ⇧← opens the panel and steps to the question, a digit answers, ⇧→ returns to the prompt if questions remain. Else a prompt line.
  answerCodex(po, room, q, oi, c) {
    const say = (text, bad = true) => { this.say(text, bad); try { c.notify(); } catch {} };
    const option = q.options[oi];
    if (!option || oi > 8) return;
    if (this.cxqRun) { say("앞의 답을 넣는 중입니다. 잠시 뒤 다시 누르세요."); return; }
    this.cxqRun = true;
    const read = async () => { const o = await hc(["read", po, "--lines", String(CODEX_ASK_LINES)]); return o && o.code === 0 ? String(o.stdout ?? "") : null; };
    const key = async (k) => { const o = await hc(["keys", po, k]); return Boolean(o && o.code === 0); };
    const tell = (text, bad = true) => { this.say(text, bad); };
    const flow = async (cx) => {
      let scr = await read();
      if (scr === null) return tell("코디네이터 화면을 다시 읽지 못해 답하지 않았습니다.");
      const ask = codexAsk(scr);
      const now = ask?.qs.find((x) => cxSame(x.title, q.title));
      if (!now || !cxSame(now.options[oi] ?? "", option)) { if (this.cxq) this.cxq.at = 0; return tell("질문이 바뀌었거나 이미 답했습니다. 다시 확인하세요."); }
      if (!ask.live) {
        const line = codexAnswerLine(q.title, option);
        try { this.deliver(po, line, cx, { text: line, to: "", tos: [], po: room, kind: "choice" }); } catch (err) { tell(`보내지 못했습니다: ${cutHead(String(err?.message ?? err), 120)}`); }
        return;
      }
      let panel = codexPanel(scr);
      for (let n = 0; n <= ask.qs.length + 1 && !(panel && cxSame(panel.title, q.title)); n++) {
        if (!(await key("shift+left"))) break;
        await this.sleepOn(cx, CODEX_KEY_SETTLE_MS);
        scr = await read();
        panel = scr === null ? null : codexPanel(scr);
        if (!panel) break;
      }
      if (!panel || !cxSame(panel.title, q.title)) return tell("Codex 답 창에서 이 질문을 찾지 못해 답하지 않았습니다. '터미널 열기'로 직접 답하세요.");
      if (!cxSame(panel.options[oi] ?? "", option)) return tell("Codex 답 창의 선택지가 카드와 달라 답하지 않았습니다. '터미널 열기'로 직접 답하세요.");
      if (!(await key(String(oi + 1)))) return tell("Codex에 답 키를 누르지 못했습니다.");
      await this.sleepOn(cx, CODEX_KEY_SETTLE_MS);
      const after = await read();
      if (after !== null && codexPanel(after)) await key("shift+right");
      tell(`Codex에 "${cutHead(option, 40)}"로 답했습니다.`, false);
    };
    try {
      c.spawn(async (cx) => {
        try { await flow(cx); } catch (e) { tell(`Codex에 답하지 못했습니다: ${cutHead(String(e?.message ?? e), 100)}`); }
        finally { this.cxqRun = false; if (this.cxq) this.cxq.at = 0; try { cx.notify(); } catch {} }
      });
    } catch { this.cxqRun = false; }
  }

  sleepOn(cx, ms) { return new Promise((res, rej) => { try { cx.timer.after(ms, () => res()); } catch (e) { rej(e); } }); } // a cx the host closed throws: the run ends (restartRun's catch)
  // The PO's "me" records (what its hook saw submitted), read by the helper; [] when none / unreadable.
  async poMe(id) {
    try {
      const r = await exec("node", [HELPER(), "po-me", id], { timeout: 5000 });
      if (r.code === 0) { const j = JSON.parse(r.stdout); if (Array.isArray(j)) return j; }
    } catch {}
    return [];
  }
  // Waits (bounded) for the record of a send: resolves the check ("ok" | "mismatch" | "wait" = none arrived).
  async poProof(cx, id, since, expected, still) {
    const t0 = Date.now();
    for (;;) {
      const st = restartSubmitCheck(await this.poMe(id), since, expected);
      if (st !== "wait" || !still() || Date.now() - t0 >= RESTART_REC_MS) return st;
      await this.sleepOn(cx, 500);
    }
  }
  // The PO's {live, status, turn} from `hc get` (no screen involved); null when it could not be read.
  async poTerm(po) {
    try { return restartTerm(await hc(["get", po, "--json"])); } catch { return null; }
  }
  // One line to the PO through `hc send` (paste + Enter in one command, the way leaders send). Before it: the PO must be running, not on a prompt, not working
  // (no `--if`: that accepts only "idle", and a PO that just finished is "done"). Resolves {ok, why, turn}: turn = the PO's counter from before the send.
  // On a failure nothing was sent; on success a draft left in the PO's input box would have been sent along (hc send does not empty it), and the trimmed output goes to diag.log.
  async sendLine(po, text, still = () => true, room = "", cx = null) {
    const no = (why) => ({ ok: false, why, turn: null });
    if (!still()) return no("취소되었습니다");
    let mineNow = []; try { mineNow = shared(CHAT_KEY) ?? []; } catch {}
    const held = room ? restartDraft(mineNow, room, Date.now()) : "";
    if (held) { this.diag(`restart send blocked: held chat line (po ${po})`); return no(`${held} — 아무것도 보내지 않았습니다`); }
    const term = await this.poTerm(po);
    if (!still()) return no("취소되었습니다");
    const block = restartSendBlock(term);
    if (block) { this.diag(`restart send blocked: ${block} (po ${po})`); return no(`${block} — 아무것도 보내지 않았습니다`); }
    let r = null;
    const at = Date.now();
    // hc() has no timeout option and exec() has no kill/abort (herdr.d.ts): a started send cannot be recalled or cut short from here; `hc send` itself waits at most
    // 60 s for a person's unfinished draft (draft_wait), then sends. Closing the restart strip only stops the steps after it (gen check).
    const sendText = async (text) => { try { return await hc(["send", "--json", "--", po, text]); } catch (e) { return { code: -1, stdout: "", stderr: String(e?.message ?? e) }; } };
    r = await sendText(text);
    let res = restartSendResult(r);
    if (!res.ok && text.startsWith("$") && skillLineHeld(text, r)) { // an empty send is one more Enter
      // A fresh Codex refuses sends (kind "unavailable", exit 5, "still starting") until its output settles; the line stays in the box, so only the Enter is retried.
      for (let i = 0; i < 8; i++) {
        const raw = await sendText("");
        const again = restartSendResult(raw);
        const waiting = !again.ok && /"kind"\s*:\s*"unavailable"/.test(String(raw?.stderr ?? ""));
        this.diag(`restart send: skill line held in the input, Enter again ${again.ok ? "started it" : `failed: ${again.detail}`} (po ${po})`);
        if (again.ok) { res = again; break; }
        if (!waiting || !cx || !still()) { res = again; break; }
        try { await this.sleepOn(cx, 1500); } catch { break; }
      }
    }
    if (!res.ok) { this.diag(`restart send failed: ${res.detail} (po ${po})`); return no(res.why); }
    return { ok: true, why: "", turn: res.turn ?? term.turn, at };
  }
  // 새로 시작 / 다시: the click only checks and records the run; everything after runs in cx.spawn.
  restartRun(room, po, id, c, hand = false) {
    const st = String(this.liveTerms().find((t) => t.address === po)?.status ?? "");
    const why = restartBlock({ po, status: st, running: this.cr?.get(room)?.phase === "run" });
    if (why) { this.remoteSet(room, { phase: "fail", kind: "fail", why }, c); return; }
    const g = ++this.rgen;
    this.rs.set(room, { phase: "run", hand: Boolean(hand), n: 0, gen: g, po, id, since: 0, path: "", note: null, quiet: 0, why: "" });
    try { c.notify(); } catch {}
    c.spawn(async (cx) => {
      try { await this.restartFlow(room, g, po, id, cx); }
      catch (e) { this.restartFail(room, g, cutHead(String(e?.message ?? e), 100), cx); }
    });
  }
  // Steps 1-4. The first two (the note) only in the legacy run (`hand`); a 코디네이터's run is /clear and /PO. Every step checks the run is still the same (gen).
  async restartFlow(room, g, po, id, cx) {
    const alive = () => this.restartAlive(room, g);
    const base = this.rs.get(room)?.hand ? 2 : 0; // steps done before /clear
    if (base) await this.restartNote(room, g, po, id, cx);
    if (!alive() || this.rs.get(room)?.phase !== "run") return;
    await this.restartClear(room, g, po, id, cx, base);
  }
  // The legacy note steps: ask for the note, wait for it (fresh) and for the PO to be idle. Ends with phase still "run" when /clear may go.
  async restartNote(room, g, po, id, cx) {
    const alive = () => this.restartAlive(room, g);
    // Step 1: ask for the note.
    const note0 = await this.handoffRead(id);
    if (!alive()) return;
    const path = note0.path || `~/.herdr-inbox/${NAMES.hubDir}/${id}.handoff.md`;
    this.restartSet(room, g, { path, since: Date.now() }, cx);
    const askText = handoffAsk(path);
    const ask = await this.sendLine(po, askText, alive, room);
    if (!alive()) return;
    if (!ask.ok) { this.restartFail(room, g, `노트를 요청하지 못했습니다(${ask.why})`, cx); return; }
    // Proof of what was submitted: the PO's hook record of this send must be exactly the request (a draft in the input box is sent in front of it).
    const proof = await this.poProof(cx, id, ask.at, askText, alive);
    if (!alive()) return;
    if (proof === "mismatch") { this.restartFail(room, g, "코디네이터 입력칸에 남아 있던 글이 요청과 함께 보내졌습니다. 입력칸을 비운 뒤 다시 눌러 주세요", cx); return; }
    if (proof !== "ok") { this.diag(`restart: no hook record of the request (po ${po})`); this.restartFail(room, g, "요청이 그대로 보내졌는지 코디네이터 기록으로 확인하지 못해 /clear를 보내지 않았습니다", cx); return; }
    if (!this.restartSet(room, g, { n: 1 }, cx)) return;
    // Steps 2-3: look for the note every RESTART_POLL_MS; the note is fresh (written after the request) -> show it; the PO idle after it -> /clear.
    for (;;) {
      await this.sleepOn(cx, RESTART_POLL_MS);
      const r = this.rs.get(room);
      if (!r || r.gen !== g || r.phase !== "run") return;
      const note = await this.handoffRead(r.id);
      const cur = this.rs.get(room);
      if (!cur || cur.gen !== g || cur.phase !== "run") return;
      const status = String(this.liveTerms().find((t) => t.address === cur.po)?.status ?? "");
      const act = restartPoll({ note, since: cur.since, now: Date.now(), status, quiet: cur.quiet });
      if (act === "timeout") { this.restartSet(room, g, { phase: "timeout" }, cx); return; }
      if (act === "wait") continue;
      if (!cur.note || cur.note.ms !== note.ms) this.restartSet(room, g, { n: 2, note: { text: note.text, ms: note.ms } }, cx);
      if (act === "go") break;
      const idle = !/^(working|blocked)$/i.test(status.trim());
      this.rs.set(room, { ...this.rs.get(room), quiet: idle ? (cur.quiet ?? 0) + 1 : 0 }); // the PO must look idle twice in a row
    }
  }
  // /clear, then /PO. `base` = the steps already done (2 after a note).
  async restartClear(room, g, po, id, cx, base = 0) {
    const alive = () => this.restartAlive(room, g);
    // /clear through hc send. Proof that the right history is cleared: the note is fresh (written after our request) and our request's
    // send returned started:true. Proof that /clear ran (no screen): its send returned started:true, and the PO's turn counter went up with the PO idle/done again.
    this.rs.set(room, { ...this.rs.get(room), phase: "clear" });
    const clr = await this.sendLine(po, "/clear", alive, room);
    if (!alive()) return;
    if (!clr.ok) { this.restartFail(room, g, `/clear를 보내지 못했습니다(${clr.why})`, cx); return; }
    const t0 = Date.now();
    for (;;) {
      await this.sleepOn(cx, 800);
      if (!alive()) return;
      const term = await this.poTerm(po);
      if (!alive()) return;
      const st = restartClearState(clr.turn, term);
      if (st === "done") break;
      if (st === "gone") { this.restartFail(room, g, "/clear를 보낸 뒤 코디네이터 터미널이 실행 중이 아니라 시작 줄을 보내지 않았습니다", cx); return; }
      if (Date.now() - t0 >= RESTART_CLEAR_MS) { this.diag(`restart /clear not confirmed: sent turn ${clr.turn}, now ${JSON.stringify(term)}`); this.restartFail(room, g, "/clear가 끝났는지 확인하지 못해 시작 줄을 보내지 않았습니다", cx); return; }
    }
    // /clear fires no UserPromptSubmit: any new "me" record since the send means it went to the model as text (a draft glued to it, or no command at all).
    if (restartClearCheck(await this.poMe(id), clr.at) === "text") { this.diag(`restart: /clear reached the model as text (po ${po})`); this.restartFail(room, g, "/clear가 명령이 아니라 글로 코디네이터에게 들어간 것 같아 시작 줄을 보내지 않았습니다. 코디네이터 입력칸을 비운 뒤 다시 눌러 주세요", cx); return; }
    if (!alive()) return;
    this.restartSet(room, g, { n: base + 1 }, cx);
    const mline = await this.medLine();
    const fin = await this.sendLine(po, mline, alive, room, cx);
    if (!alive()) return;
    if (!fin.ok) { this.restartFail(room, g, `시작 줄을 보내지 못했습니다(${fin.why})`, cx); return; }
    // Report only (no step depends on it): did the hook see the /PO line?
    try { await this.sleepOn(cx, 1500); this.diag(`restart /PO record: ${restartSubmitCheck(await this.poMe(id), fin.at, mline)}`); } catch {}
    this.restartSet(room, g, { n: base + 2, phase: "done" }, cx);
    this.say("코디네이터를 새로 시작했습니다.");
  }
  // The strip above the chat box: the button (idle), the confirm line, or the four steps of the run.
  // #192: an off room whose PO terminal is closed: "새 세션 시작" opens a new space (the room's last folder, else the folder picker) and starts /PO there.
  // #287: in the UI mode a real channel whose po is this room also gets 코디네이터 켜기 (the channel's space folder, the same po; it binds back to the channel).
  reopenRow(t, room, v) {
    const folder = this.roomFolders.get(room) ?? "";
    const name = folder.split(/[\\/]/).filter(Boolean).pop() ?? "";
    const noPicker = !name && !NEW_SPACE_OK();
    let ch = null;
    try { ch = this.mained && v && !v.solo ? this.chans(v.terms).find((c) => c.po === room && !c.virtual && !c.archived && !c.deleted) ?? null : null; } catch {}
    const running = Boolean(ch && this.med.has(ch.id));
    const medWhy = ch ? mediatorBlock({ ch, running, cwd: this.medCwd(ch), live: false }) : "";
    const med = ch ? this.button(t, "po-reopen-med", running ? "코디네이터를 켜는 중…" : "코디네이터 켜기", (c) => { if (!running) this.medRun(ch, c); }, { disabled: medWhy || "", tip: `이 채널의 스페이스 폴더에서 코디네이터(Claude)를 같은 이름(${ch.po})으로 다시 켜고 이 채널에 연결합니다` }) : null;
    return h_flex().id("po-reopen").flex_none().min_w(0).mx(10).mb(4).gap(8).items_center().justify_end()
      .child(div().id("po-reopen-folder").min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(name ? `폴더: ${name}에서 새로 엽니다` : "폴더를 골라서 새로 엽니다"))
      .when(Boolean(med), (el) => el.child(med))
      .child(this.button(t, "po-reopen", "새 세션 시작", () => { this.reopenSpace(room); }, { primary: true, disabled: noPicker ? "이 컴퓨터에서는 폴더 선택창을 쓸 수 없어 폴더를 알 수 없습니다" : "", tip: "새 스페이스에서 코디네이터를 시작합니다(이 방의 마지막 폴더. 모르면 폴더를 고릅니다). 새 코디네이터는 다른 방으로 이어질 수 있고, 이 방의 기록은 그대로 남습니다. 이 방에서 이어 가려면 '코디네이터 켜기'를 쓰세요" }));
  }
  // #226: the room's own buttons (보관 / 꺼내기), each a fresh element per call, in the channel chat box's head row (only when one applies; never in a thread).
  // #233: "터미널 보기" is back as an icon in the input's toolbar, beside "Claude 새로 시작" (restartIcons) and in a thread's toolbar (threadTermIcon);
  // the preview also opens by itself after a built-in "/" command and after a failed send (tpOpen).
  roomActs(t, v) {
    const cur = v.tabs.find((x) => x.id === v.pick);
    const out = [];
    if (cur?.canArchive && !cur.archived) out.push(this.button(t, "chat-archive", "보관", (c) => this.archiveRoom(v.pick, c), { tip: "이 방을 보관함으로 옮깁니다(대화 기록은 지우지 않고, 보관함에서 꺼낼 수 있습니다)" }));
    if (cur?.archived) out.push(this.button(t, "chat-restore", "꺼내기", (c) => this.restoreRoom(v.pick, c), { tip: "보관함에서 꺼내 방 목록으로 되돌립니다" }));
    return out;
  }
  // #226: 멈추기 is a small icon in the input's toolbar (no row of its own), shown while the room's 코디네이터 works (stopWorking), as the button was.
  // #324: in a leader's thread it stops that leader instead (threadTermTarget), shown while that leader works.
  stopIcon(t, v) {
    const k = this.nav?.thread ? this.threadTermTarget(v) : null;
    if (k?.name) {
      const working = Boolean(k.po) && String((v.terms ?? []).find((x) => x?.address === k.po)?.status ?? "").trim().toLowerCase() === "working";
      if (!working) return null;
      const who = `${k.who} 워커`;
      return this.iconBtn(t, "chat-stop", OWN("stop"), `멈추기: ${who}의 지금 작업을 멈춥니다(터미널에서 Esc를 누르는 것과 같습니다)`, (c) => this.stopPo(c, { po: k.po, who }), { tier: "bar", color: t.blocked });
    }
    if (!stopWorking(v.terms, v.pick)) return null;
    return this.iconBtn(t, "chat-stop", OWN("stop"), "멈추기: 코디네이터의 지금 작업을 멈춥니다(터미널에서 Esc를 누르는 것과 같습니다). 입력칸이 비어 있을 때 Esc 키로도 됩니다", (c) => this.stopPo(c), { tier: "bar", color: t.blocked });
  }
  // The room's restart state, shared by restartRow (its confirm / steps boxes) and restartIcons (the idle buttons). null: no room to restart.
  restartCtx(v) {
    if (!v.pick || v.pick === PO_OTHER) return null;
    const room = v.pick;
    const po = chatTarget(v.terms, [], room).po ?? "";
    const offRoom = Boolean(v.tabs.find((x) => x.id === room)?.off);
    const gone = Boolean(po) && offRoom; // the terminal stayed but its Claude is gone: only "Claude 새로 시작" makes sense
    const r = this.rs.get(room);
    const st = String(v.terms.find((x) => x.address === po)?.status ?? "");
    const cr = this.cr.get(room);
    const busy = this.restartBusy(room);
    let mineNow = []; try { mineNow = sharedNow(CHAT_KEY) ?? []; } catch {}
    const draft = restartDraft(mineNow, room, Date.now());
    const why = (gone ? "Claude가 꺼져 있습니다 — 'Claude 새로 시작'으로 먼저 실행하세요" : "") || restartBlock({ po, status: st, running: busy }) || (r || cr ? "" : draft);
    const cwhy = restartClaudeBlock({ po, status: st, running: busy }) || (cr && cr.phase !== "confirm" ? "" : draft); // #188: working is allowed here (Esc stops it first)
    const hand = !this.chans(v.terms).some((x) => x?.po === room && !x.direct); // #226: a legacy /PO hub (no channel names it as its 코디네이터) still writes a handoff note
    return { room, po, offRoom, gone, r, st, cr, why, cwhy, hand };
  }
  // #226: "Claude 새로 시작" and "코디네이터 새로 시작" (a solo room: its one "새로 시작") are small icons in the input's toolbar beside the attach icon, not a
  // row above the input; fresh elements per call. Only while the room's restart is idle: its confirm / steps / result boxes still draw above the input
  // (restartRow / soloRow). A blocked one is dim, says why in its tooltip and does nothing. None in a thread's input (that goes to the leader) or in a
  // room whose terminal is closed (its "새 세션 시작" row).
  // #226 batch 2: two clearly different shapes by what they do — "power" (quit the Claude process and run it again) and "eraser" (/clear: wipe the
  // conversation, the process stays); the tooltip starts with exactly what is reset, in parentheses. 멈추기 (a stop square) sits apart, by the send button.
  restartIcons(t, v) {
    if (!v.pick || v.pick === PO_OTHER || this.nav?.thread) return [];
    const icon = (id, path, label, what, tip, why, go, primary = false) => this.iconBtn(t, id, OWN(path), `${label} (${what})${why ? ` — ${why}` : `: ${tip}`}`, (c) => { if (!why) go(c); }, { tier: "bar", color: why ? t.dim : primary ? t.working : t.muted });
    if (v.solo) {
      const k = this.soloCtx(v);
      if (!k || k.r) return [];
      return [icon("ss-open", "eraser", "새로 시작", "이 터미널의 대화만 지움: /clear", "Claude는 그대로 두고 대화를 비웁니다(방의 기록은 남습니다)", k.why, (c) => this.soloOpen(k.room, c))];
    }
    const k = this.restartCtx(v);
    if (!k || (!k.po && k.offRoom) || k.r || k.cr) return [];
    const out = [icon("cr-open", "power", "Claude 새로 시작", "코디네이터 터미널의 Claude를 끄고 다시 실행한 뒤 코디네이터 시작 줄 보내기", "같은 터미널에서 새 대화로 다시 켭니다(맥락이 꼬였거나 커졌을 때, Claude가 꺼졌을 때. 역할 라벨·원격 연결 유지)", k.cwhy, (c) => this.claudeOpen(k.room, c), k.gone)];
    // #233: 터미널 보기 beside it, shown whenever it is; with no 코디네이터 terminal it is dim and does nothing
    out.push(icon("cr-term", "terminal", "터미널 보기", "코디네이터 터미널", "이 코디네이터 터미널의 화면 끝을 여기서 봅니다(보기만 합니다). /cost 같은 명령의 결과나 창이 떠 있는지 확인할 때 씁니다", k.po ? "" : "이 방의 코디네이터 터미널이 지금 없습니다", (c) => this.tpOpen(k.room, k.po, c)));
    const rsTip = k.hand ? "먼저 코디네이터에게 인수인계 노트를 쓰게 합니다. Claude는 끄지 않습니다" : "Claude는 끄지 않고 대화만 비웁니다(대화 기록은 채널에 남습니다)";
    if (!k.gone) out.push(icon("rs-open", "eraser", "코디네이터 새로 시작", "코디네이터의 대화를 지움: /clear 뒤 시작 줄", rsTip, k.why, (c) => this.restartOpen(k.room, c, k.hand))); // #192: none in a gone room (no Claude to restart)
    return out;
  }
  restartRow(t, v, cx) {
    if (v.solo) return v.pick ? this.soloRow(t, v) : null; // #90: a solo room has its own, shorter "새로 시작" (just /clear)
    const k = this.restartCtx(v);
    if (!k) return null;
    const { room, po, gone, r, st, cr, why, cwhy } = k;
    if (!po && k.offRoom) return this.reopenRow(t, room, v); // #192: the PO terminal is closed: a new session in a new space (nothing to restart here)
    const running = Boolean(r && (r.phase === "run" || r.phase === "clear"));
    const waiting = (x) => v.asks.filter((a) => a.kind === x).length;
    const box = () => v_flex().id("po-restart").flex_none().min_w(0).mx(10).mb(6).px(10).py(8).gap(6).rounded(8).bg(t.raised).border(1).border_color(t.border).on_mouse_down("left", stop);
    if (!r && cr) return this.claudeRow(t, room, po, cr, { st, cwhy, gone, decisions: waiting("decision"), verifies: waiting("verify") });
    if (!r) return null; // #226: idle: the buttons are icons in the input's toolbar (restartIcons), no row above the input
    if (r.phase === "confirm") {
      return box()
        .child(div().min_w(0).text_size(fz(11.5)).text_color(t.foreground).child(restartConfirm(waiting("decision"), waiting("verify"), r.hand)))
        .child(h_flex().min_w(0).gap(6).items_center().flex_wrap()
          .child(this.button(t, "rs-go", "새로 시작", (c) => this.restartRun(room, po, room, c, r.hand), { primary: true, disabled: why, tip: r.hand ? "노트를 요청하고, 노트가 생기면 /clear 와 시작 줄을 차례로 보냅니다" : "/clear 와 시작 줄을 차례로 보냅니다" }))
          .child(this.button(t, "rs-cancel", "취소", (c) => this.restartClose(room, c)))
          .when(Boolean(why), (el) => el.child(div().min_w(0).text_size(fz(10.5)).text_color(t.blocked).child(why))));
    }
    const failed = r.phase === "timeout" || r.phase === "fail";
    const color = (s) => (s === "done" ? t.working : s === "fail" ? t.blocked : s === "active" ? t.foreground : t.dim);
    const mark = (s) => (s === "done" ? "✓" : s === "fail" ? "✕" : s === "active" ? "…" : "·");
    return box()
      .child(h_flex().min_w(0).gap(10).items_center().flex_wrap()
        .children(restartSteps(r.n, failed, r.hand).map((s, i) => div().id(`rs-step-${i}`).flex_none().text_size(fz(11)).text_color(color(s.state)).child(`${mark(s.state)} ${s.label}`))))
      .when(r.phase === "timeout", (el) => el.child(div().min_w(0).text_size(fz(11)).text_color(t.blocked).child("노트가 제때 만들어지지 않았습니다. 아무것도 비우지 않았습니다.")))
      .when(r.phase === "fail", (el) => el.child(div().min_w(0).text_size(fz(11)).text_color(t.blocked).child(r.why)))
      .when(r.phase === "done", (el) => el.child(div().min_w(0).text_size(fz(11)).text_color(t.working).child(r.hand ? "코디네이터를 새로 시작했습니다. 노트는 위에 남겨 두었습니다." : "코디네이터를 새로 시작했습니다.")))
      .when(r.phase === "run" || r.phase === "clear", (el) => el.child(div().min_w(0).text_size(fz(10.5)).text_color(t.dim).child(!r.hand ? "대화를 비운 뒤 시작 줄을 보냅니다…" : r.n < 2 ? "노트가 생길 때까지 기다리는 중입니다(최대 5분)…" : "코디네이터가 끝나기를 기다린 뒤 대화를 비웁니다…")))
      .child(h_flex().min_w(0).gap(6).items_center().flex_wrap()
        .when(r.phase === "timeout", (el) => el.child(this.button(t, "rs-retry", "다시", (c) => this.restartRun(room, po, room, c, r.hand), { primary: true, disabled: why && !running ? why : "", tip: "노트를 다시 요청합니다" })))
        .child(this.button(t, "rs-close", r.phase === "run" || r.phase === "clear" || r.phase === "timeout" ? "취소" : "닫기", (c) => this.restartClose(room, c), { tip: r.phase === "run" || r.phase === "clear" ? "기다리기를 멈춥니다(이미 보낸 요청은 그대로입니다)" : "" })));
  }
  // ---- #188 "Claude 새로 시작" (per room, non-solo): end the Claude program in the PO's terminal and start a FRESH Claude conversation in the SAME terminal (to clear a tangled or
  // oversized context), keeping the labels (the terminal stays) and, when the room had it on, Remote Control; then /PO. State per room in this.cr[room] = {phase: confirm | run | done | fail,
  // n (steps done), gen, remote, why, unsure}. The click only checks and records the run; claudeFlow is ONE async function in cx.spawn (gen checks, sleepOn, never the click's c).
  restartBusy(room) { const r = this.rs.get(room); return Boolean(r && (r.phase === "run" || r.phase === "clear")) || this.cr.get(room)?.phase === "run"; } // any restart of this room runs now
  claudeAlive(room, g) { const r = this.cr.get(room); return Boolean(r) && r.gen === g && r.phase === "run"; }
  claudeSet(room, g, patch, c) {
    const r = this.cr.get(room);
    if (!r || r.gen !== g) return false;
    this.cr.set(room, { ...r, ...patch });
    try { c.notify(); } catch {}
    return true;
  }
  claudeFail(room, g, why, c) {
    if (!this.claudeSet(room, g, { phase: "fail", why }, c)) return;
    this.diag(`claude fresh start failed: ${cutHead(why, 160)}`);
    this.say(`Claude 새로 시작을 멈췄습니다: ${why}`, true);
  }
  claudeOpen(room, c) {
    if (!this.cr.get(room)) this.cr.set(room, { phase: "confirm", n: 0, gen: ++this.rgen, remote: false, why: "" });
    try { c.notify(); } catch {}
    try { c.spawn(async (cx) => { if (await this.coordLaunch(this.roomCh(room))) { try { cx.notify(); } catch {} } }); } catch {} // the confirm line names the chosen CLI
  }
  claudeClose(room, c) { this.cr.delete(room); this.rgen++; try { c.notify(); } catch {} }
  // #206: the Claude account folder a new PO session in `cwd` starts on: `claude-account.cjs resolve --cwd` (folder/repo rules, else the account
  // selected for new sessions), kept only when claudeAcctDir accepts it. null = the default account, also when node or the tool fails (the old behavior).
  // The account folder a channel's coordinator starts on: the account picked for the channel (null = default), else the folder rule (acctDirFor).
  async chAcctDir(ch, cwd) {
    const want = typeof ch?.account === "string" ? ch.account : "";
    if (want === "default") return null;
    const s = want ? (this.usageSegs ?? []).find((x) => x.id === want) : null;
    if (s?.dir && claudeAcctDir(JSON.stringify({ ok: true, dir: s.dir }), home())) return s.dir;
    return this.acctDirFor(cwd);
  }
  async acctDirFor(cwd) {
    if (typeof cwd !== "string" || !cwd) return null;
    try {
      const r = await exec("node", [ACCT(), "resolve", "--cwd", cwd], { timeout: 8000 });
      return r && r.code === 0 ? claudeAcctDir(r.stdout, home()) : null;
    } catch { return null; }
  }
  // The Codex account folder (CODEX_HOME) a new Codex session in `cwd` starts on: `agent-account.cjs codex resolve --cwd` (the same folder/repo rules, its own store),
  // kept only when it is <home>/.codex-accounts/<id>. null = the default (CODEX_HOME unset), also when the tool fails.
  async codexDirFor(cwd) {
    if (typeof cwd !== "string" || !cwd) return null;
    try {
      const r = await exec("node", [AACCT(), "codex", "resolve", "--cwd", cwd], { timeout: 8000 });
      return r && r.code === 0 ? claudeAcctDir(r.stdout, home(), ".codex-accounts") : null;
    } catch { return null; }
  }
  // The account folder for a new session of `kind` in `cwd` (Claude: acctDirFor, Codex: codexDirFor, others: none).
  async kindDirFor(kind, cwd) { return kind === "claude" ? this.acctDirFor(cwd) : kind === "codex" ? this.codexDirFor(cwd) : null; }
  // "" when a Codex terminal's screen is readable and is not the hook review, else why the start line must not go in yet (an unreadable screen is unknown, not clear).
  async codexStartBlock(po) {
    const text = await this.remoteRead(po);
    if (!text) return "화면을 읽지 못했습니다";
    return codexHookReview(text) ? "훅 승인 화면에서 기다립니다" : "";
  }
  async claudeTerm(po) { try { return restartClaudeTerm(await hc(["get", po, "--json"])); } catch { return null; } } // {live, status, shell, keep, pid, cwd, turn} or null
  claudeRun(room, po, c) {
    const st = String(this.liveTerms().find((t) => t.address === po)?.status ?? "");
    let mineNow = []; try { mineNow = shared(CHAT_KEY) ?? []; } catch {}
    const why = restartClaudeBlock({ po, status: st, running: this.restartBusy(room) }) || restartDraft(mineNow, room, Date.now());
    if (why) { this.cr.set(room, { phase: "fail", n: 0, gen: ++this.rgen, remote: false, why }); try { c.notify(); } catch {} return; }
    const g = ++this.rgen, remote = remoteRooms(this.rc).has(room); // the state the room had when the person pressed (on / already = remote was on)
    this.cr.set(room, { phase: "run", n: 0, gen: g, remote, why: "" });
    try { c.notify(); } catch {}
    c.spawn(async (cx) => {
      try { await this.claudeFlow(room, g, po, remote, cx); }
      catch (e) { this.claudeFail(room, g, cutHead(String(e?.message ?? e), 100), cx); }
    });
  }
  async claudeFlow(room, g, po, remote, cx) {
    const alive = () => this.claudeAlive(room, g);
    const fail = (why) => this.claudeFail(room, g, why, cx);
    const wait = async (ms, done) => { // resolves the first terminal read that `done` accepts, or null when time is out / the run ended
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        await this.sleepOn(cx, CLAUDE_POLL_MS);
        if (!alive()) return null;
        const term = await this.claudeTerm(po);
        if (!alive()) return null;
        if (term && done(term)) return term;
      }
      return null;
    };
    // 1. The terminal must be a keep shell with claude in front and a known folder (the new claude starts there). Nothing is sent before this passes.
    let term = await this.claudeTerm(po);
    if (!alive()) return;
    const gone = claudeGone(term); // #192: Claude already exited (the room is off): nothing to stop or /exit, the new claude starts in the shell in front
    const no = restartClaudeBlock({ po, term, gone });
    if (no) { fail(no); return; }
    const oldPid = term.pid;
    const launch = await this.coordLaunch(this.roomCh(room)); // the coordinator's chosen agent CLI (agent-cli.json, the room's channel first); null = Claude as before
    const kind = launch?.kind ?? "claude", label = launch?.label ?? "Claude";
    const oldLabel = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" }[term.kind] ?? label;
    const exitLine = term.kind === "codex" ? "/quit" : "/exit"; // agent-kinds.cjs exitLine of the running CLI
    const dir = kind === "claude" ? await this.acctDirFor(term.cwd) : await this.kindDirFor(kind, term.cwd); // #206: the folder/repo account rule (else the selected account) for the folder the new claude starts in
    if (!alive()) return;
    const useRemote = remote && (!launch || Boolean(launch.remoteFlag)); // a CLI without Remote Control skips the remote step
    const line = restartClaudeLine({ cwd: term.cwd, remote: useRemote, dir, launch });
    this.claudeSet(room, g, { label, remote: useRemote }, cx);
    if (!line) { fail(`${oldLabel}가 실행 중인 폴더를 알 수 없어 아무것도 종료하지 않았습니다`); return; }
    this.diag(`claude fresh start: terminal read (pid ${oldPid}, ${term.kind ?? "none"} -> ${kind}, remote ${useRemote ? "on" : "off"}, account ${dir ? "folder" : "default"})`);
    // 2. A working PO: ONE Esc (a second one opens the rewind menu), then wait for the turn to stop.
    if (term.status === "working") {
      let k = null; try { k = await hc(["keys", po, "esc"]); } catch {}
      if (!(k && k.code === 0)) { fail("하던 작업을 멈추는 Esc를 보내지 못해 아무것도 종료하지 않았습니다"); return; }
      this.diag("claude fresh start: Esc sent to stop the running turn");
      term = await wait(CLAUDE_STOP_MS, (x) => x.status !== "working");
      if (!alive()) return;
      const still = term ? restartClaudeBlock({ po, term }) : "하던 작업이 멈추지 않았습니다";
      if (still) { fail(`${still} — 아무것도 종료하지 않았습니다`); return; }
    }
    // 3. /exit (sendLine refuses a held chat line: it would be glued to /exit), then wait for the shell in front.
    if (!gone) {
      const ex = await this.sendLine(po, exitLine, alive, room);
      if (!alive()) return;
      if (!ex.ok) { fail(`${exitLine}를 보내지 못했습니다(${ex.why})`); return; }
      const out = await wait(CLAUDE_EXIT_MS, (x) => !x.live || !x.pid);
      if (!alive()) return;
      if (!out) { fail(`${oldLabel}가 종료되지 않았습니다. 터미널에서 직접 확인하세요`); return; }
      if (!out.live) { fail(`${oldLabel}를 종료하자 터미널이 닫혔습니다`); return; }
    }
    this.diag(`claude fresh start: ${gone ? "claude was already gone" : "claude exited"}, shell in front`);
    if (!this.claudeSet(room, g, { n: 1 }, cx)) return;
    if (remote) await this.remoteHelper("remote-clear", room); // the saved on-record belongs to the old process
    remote = useRemote;
    if (!useRemote && this.rc.has(room)) { this.rc.delete(room); try { cx.notify(); } catch {} } // a Codex room starts again off the daemon: off until pressed again
    // 4. The line goes to the shell (it prints started:false there: shellSendResult), then claude must be back as a NEW process, and ready (not working, not on a question).
    await this.sleepOn(cx, 300); // the shell draws its prompt
    if (!alive()) return;
    let r = null;
    const text = line; // the same send call as sendLine (one place that sends text); the shell answers started:false, so shellSendResult judges it
    try { r = await hc(["send", "--json", "--", po, text]); } catch (e) { r = { code: -1, stdout: "", stderr: String(e?.message ?? e) }; }
    const sent = shellSendResult(r);
    if (!alive()) return;
    const hint = `터미널에서 직접 실행하세요: ${line}`;
    if (!sent.ok) { this.diag(`claude fresh start: line not sent: ${sent.detail}`); fail(`${label}를 새로 실행하지 못했습니다(${sent.why}). ${hint}`); return; }
    const back = await wait(CLAUDE_BACK_MS, (x) => x.live && x.pid && x.pid !== oldPid);
    if (!alive()) return;
    if (!back) { this.diag("claude fresh start: claude did not come back"); fail(`${label}가 새로 실행되지 않았습니다. ${hint}`); return; }
    this.diag(`claude fresh start: claude is back (pid ${back.pid})`);
    this.goneAt.delete(po); // the room is live again at once (the next read starts counting from zero)
    const ready = await wait(CLAUDE_READY_MS, (x) => x.live && x.pid && x.pid !== oldPid && x.status !== "working" && x.status !== "blocked");
    if (!alive()) return;
    if (!ready) {
      const last = await this.claudeTerm(po);
      if (!alive()) return;
      if (last && last.status === "blocked") { this.diag("claude fresh start: new claude waits on a question"); fail(`새로 실행한 ${label}가 터미널에서 질문을 하고 있습니다(폴더 신뢰 확인 등). 터미널에서 답한 뒤 코디네이터 시작 줄을 직접 입력하세요`); return; }
      this.diag("claude fresh start: new claude not ready");
      fail(`새로 실행한 ${label}가 준비되지 않아 시작 줄을 보내지 않았습니다. 터미널을 확인한 뒤 코디네이터 시작 줄을 직접 입력하세요`);
      return;
    }
    if (!this.claudeSet(room, g, { n: 2 }, cx)) return;
    // 5. Remote Control was on: the flag turns it on again; the screen confirms it (the same reads as 원격 연결 켜기). It is read BEFORE /PO (the screen is not covered by the /PO answer).
    let unsure = false;
    if (remote) {
      let seen = null;
      for (let i = 0; i < CLAUDE_REMOTE_POLLS && !seen; i++) {
        await this.sleepOn(cx, 1000);
        if (!alive()) return;
        const txt = await this.remoteRead(po);
        const sc = txt === null ? null : remoteScreen(txt);
        if (sc && sc.seen) seen = sc;
      }
      if (!alive()) return;
      if (seen) {
        this.remoteSet(room, { phase: "on", kind: "on", why: "", url: seen.url }, cx);
        await this.remoteMark(room, po, seen.url);
        this.diag("claude fresh start: remote control confirmed");
      } else {
        unsure = true;
        this.remoteSet(room, { phase: "unknown", kind: "restore", why: "" }, cx);
        this.diag("claude fresh start: remote control not confirmed");
      }
      if (!alive()) return;
      if (!this.claudeSet(room, g, { n: 3 }, cx)) return;
    } else await this.sleepOn(cx, 800); // the new claude draws its input box
    if (!alive()) return;
    const hold = kind === "codex" ? await this.codexStartBlock(po) : "";
    if (!alive()) return;
    if (hold) { fail(`새로 실행한 ${label}가 ${hold}. 터미널에서 답한 뒤 코디네이터 시작 줄을 직접 입력하세요`); return; }
    // 6. /PO is a user-only skill: it goes in as typed text (sendLine), like the PO 새로 시작.
    const mline = await this.medLine(kind);
    const fin = await this.sendLine(po, mline, alive, room, cx);
    if (!alive()) return;
    if (!fin.ok) { fail(`시작 줄을 보내지 못했습니다(${fin.why}). ${label}는 이미 새로 실행되어 있으니 터미널에서 코디네이터 시작 줄을 직접 입력하세요`); return; }
    // Report only (no step depends on it): did the hook see the /PO line?
    try { await this.sleepOn(cx, 1500); this.diag(`claude fresh start /PO record: ${restartSubmitCheck(await this.poMe(room), fin.at, mline)}`); } catch {}
    this.claudeSet(room, g, { n: remote ? 4 : 3, phase: "done", unsure }, cx);
    this.say(unsure ? `${label}를 새 대화로 시작했습니다(시작 줄 전달됨). 원격 연결이 켜졌는지는 확인하지 못했습니다.` : `${label}를 새 대화로 시작했습니다(시작 줄 전달됨${remote ? ", 원격 연결 켜짐" : ""}).`);
  }
  // The strip above the chat box during a Claude fresh start: the confirm line, the steps of the run and its result.
  claudeRow(t, room, po, cr, { st, cwhy, gone, decisions, verifies }) {
    const box = () => v_flex().id("po-restart").flex_none().min_w(0).mx(10).mb(6).px(10).py(8).gap(6).rounded(8).bg(t.raised).border(1).border_color(t.border).on_mouse_down("left", stop);
    if (cr.phase === "confirm") {
      return box()
        .child(div().min_w(0).text_size(fz(11.5)).text_color(t.foreground).child(restartClaudeConfirm({ status: st, decisions, verifies, remote: remoteRooms(this.rc).has(room) && (!this.coordCli || Boolean(this.coordCli.remoteFlag)), gone, label: this.coordCli?.label ?? "Claude" })))
        .child(h_flex().min_w(0).gap(6).items_center().flex_wrap()
          .child(this.button(t, "cr-go", "새로 시작", (c) => this.claudeRun(room, po, c), { primary: true, disabled: cwhy, tip: "Claude를 종료(/exit)하고 같은 터미널에서 새 대화로 다시 실행한 뒤 시작 줄을 보냅니다" }))
          .child(this.button(t, "cr-cancel", "취소", (c) => this.claudeClose(room, c)))
          .when(Boolean(cwhy), (el) => el.child(div().min_w(0).text_size(fz(10.5)).text_color(t.blocked).child(cwhy))));
    }
    const color = (s) => (s === "done" ? t.working : s === "fail" ? t.blocked : s === "active" ? t.foreground : t.dim);
    const mark = (s) => (s === "done" ? "✓" : s === "fail" ? "✕" : s === "active" ? "…" : "·");
    return box()
      .child(h_flex().min_w(0).gap(10).items_center().flex_wrap()
        .children(restartClaudeSteps(cr.n, cr.phase === "fail", cr.remote, cr.unsure === true, cr.label ?? "Claude").map((s, i) => div().id(`cr-step-${i}`).flex_none().text_size(fz(11)).text_color(color(s.state)).child(`${mark(s.state)} ${s.label}`))))
      .when(cr.phase === "run", (el) => el.child(div().min_w(0).text_size(fz(10.5)).text_color(t.dim).child(`${cr.label ?? "Claude"}를 종료하고 새 대화로 다시 실행하는 중입니다…`)))
      .when(cr.phase === "fail", (el) => el.child(div().min_w(0).text_size(fz(11)).text_color(t.blocked).child(cr.why)))
      .when(cr.phase === "done", (el) => el.child(div().min_w(0).text_size(fz(11)).text_color(cr.unsure ? t.blocked : t.working).child(cr.unsure ? `${cr.label ?? "Claude"}를 새 대화로 시작했습니다(시작 줄 전달됨). 원격 연결이 켜졌는지는 확인하지 못했습니다 — 터미널에서 확인하세요.` : `${cr.label ?? "Claude"}를 새 대화로 시작했습니다(시작 줄 전달됨)`)))
      .when(cr.phase !== "run", (el) => el.child(h_flex().min_w(0).gap(6).items_center().child(this.button(t, "cr-close", "닫기", (c) => this.claudeClose(room, c)))));
  }
  // "혼자 모드 켜기": the same flag file as `install.cjs hook --solo` (written by the helper: the desk cannot write files). It does not install the hook itself.
  soloEnable(c) {
    this.soloAsk = false;
    try { c.notify(); } catch {}
    c.spawn(async (cx) => {
      let r = { on: false, error: "" };
      try { const o = await exec("node", [HELPER(), "solo-on"], { timeout: 5000 }); if (o.code === 0) r = JSON.parse(o.stdout); else r.error = "도우미를 실행하지 못했습니다"; } catch (e) { r.error = cutHead(String(e?.message ?? e), 100); }
      if (r.on) { this.say("혼자 모드 기록을 켰습니다. 터미널에서 프롬프트를 보내면 방으로 나타납니다(코디네이터 훅이 들어 있어야 합니다)."); try { this.load(cx); } catch {} }
      else this.say(`혼자 모드를 켜지 못했습니다${r.error ? `: ${r.error}` : ""}`, true);
      this.noteReq?.("solo"); try { cx.notify(); } catch {}
    });
  }
  // ---- #90 solo "새로 시작": a solo room's terminal has no handoff note and no /PO, so a new start is the confirm and then ONE line, `/clear`. State in this.ss[room]
  // (room = the terminal's address). Same safeguards as the PO's /clear: the terminal must be idle (not working, not on a prompt), no held chat line may sit in its input
  // box, the turn counter must go up, and a fresh "me" record of the terminal's hook (/clear fires none) means it was sent as text, not as the command.
  soloAlive(room, g) { const r = this.ss.get(room); return Boolean(r) && r.gen === g && r.phase === "run"; }
  soloEnd(room, g, patch, c) {
    const r = this.ss.get(room);
    if (!r || r.gen !== g) return;
    this.ss.set(room, { ...r, ...patch });
    try { c.notify(); } catch {}
    if (patch.phase === "fail") this.say(`새로 시작을 멈췄습니다: ${patch.why}`, true);
    else if (patch.phase === "done") this.say("대화를 비웠습니다. 방의 기록은 그대로입니다.");
  }
  async soloMe(id) {
    try {
      const r = await exec("node", [HELPER(), "solo-me", id], { timeout: 5000 });
      if (r.code === 0) { const j = JSON.parse(r.stdout); if (Array.isArray(j)) return j; }
    } catch {}
    return [];
  }
  soloClear(room, po, c) {
    const st = String(this.liveTerms().find((t) => t.address === po)?.status ?? "");
    const why = soloWords(restartBlock({ po, status: st, running: this.ss.get(room)?.phase === "run" || this.cr?.get(room)?.phase === "run" }));
    if (why) { this.ss.set(room, { phase: "fail", gen: ++this.rgen, why }); try { c.notify(); } catch {} return; }
    const g = ++this.rgen;
    this.ss.set(room, { phase: "run", gen: g, why: "" });
    try { c.notify(); } catch {}
    c.spawn(async (cx) => {
      try { await this.soloFlow(room, g, po, cx); }
      catch (e) { this.soloEnd(room, g, { phase: "fail", why: cutHead(String(e?.message ?? e), 100) }, cx); }
    });
  }
  async soloFlow(room, g, po, cx) {
    const alive = () => this.soloAlive(room, g);
    const clr = await this.sendLine(po, "/clear", alive, room);
    if (!alive()) return;
    if (!clr.ok) { this.soloEnd(room, g, { phase: "fail", why: soloWords(`/clear를 보내지 못했습니다(${clr.why})`) }, cx); return; }
    const t0 = Date.now();
    for (;;) {
      await this.sleepOn(cx, 800);
      if (!alive()) return;
      const term = await this.poTerm(po);
      if (!alive()) return;
      const stt = restartClearState(clr.turn, term);
      if (stt === "done") break;
      if (stt === "gone") { this.soloEnd(room, g, { phase: "fail", why: "/clear를 보낸 뒤 터미널이 실행 중이 아닙니다" }, cx); return; }
      if (Date.now() - t0 >= RESTART_CLEAR_MS) { this.diag(`solo /clear not confirmed: sent turn ${clr.turn}, now ${JSON.stringify(term)}`); this.soloEnd(room, g, { phase: "fail", why: "/clear가 끝났는지 확인하지 못했습니다" }, cx); return; }
    }
    if (restartClearCheck(await this.soloMe(room), clr.at) === "text") { this.diag(`solo: /clear reached the model as text (terminal ${po})`); this.soloEnd(room, g, { phase: "fail", why: "/clear가 명령이 아니라 글로 들어간 것 같습니다. 터미널 입력칸을 비운 뒤 다시 눌러 주세요" }, cx); return; }
    this.soloEnd(room, g, { phase: "done" }, cx);
  }
  soloOpen(room, c) { if (!this.ss.get(room)) this.ss.set(room, { phase: "confirm", gen: ++this.rgen, why: "" }); try { c.notify(); } catch {} }
  soloClose(room, c) { this.ss.delete(room); this.rgen++; try { c.notify(); } catch {} } // a run in progress stops asking: its checks see the room's state gone
  // The strip above a solo room's chat box: the button, its confirm line, or the running / result line.
  // A solo room's restart state (soloRow, restartIcons). null: no terminal.
  soloCtx(v) {
    const room = v.pick;
    const po = chatTarget(v.terms, [], room).po ?? "";
    if (!room || !po) return null;
    const r = this.ss.get(room);
    const st = String(v.terms.find((x) => x.address === po)?.status ?? "");
    let mineNow = []; try { mineNow = sharedNow(CHAT_KEY) ?? []; } catch {}
    const why = soloWords(restartBlock({ po, status: st, running: r?.phase === "run" }) || (this.cr?.get(room)?.phase === "run" ? "Claude를 새로 시작하는 중입니다" : "") || (r?.phase === "confirm" || !r ? restartDraft(mineNow, room, Date.now()) : ""));
    return { room, po, r, why };
  }
  soloRow(t, v) {
    const k = this.soloCtx(v);
    if (!k) return null;
    const { room, po, r, why } = k;
    const box = () => v_flex().id("po-restart").flex_none().min_w(0).mx(10).mb(6).px(10).py(8).gap(6).rounded(8).bg(t.raised).border(1).border_color(t.border).on_mouse_down("left", stop);
    if (!r) return null; // #226: idle: "새로 시작" is an icon in the input's toolbar (restartIcons)
    if (r.phase === "confirm") {
      return box()
        .child(div().min_w(0).text_size(fz(11.5)).text_color(t.foreground).child("이 터미널에 /clear를 보내 Claude가 지금까지의 대화를 잊게 합니다. 이 방의 기록은 그대로 남습니다."))
        .child(h_flex().min_w(0).gap(6).items_center().flex_wrap()
          .child(this.button(t, "ss-go", "비우기", (c) => this.soloClear(room, po, c), { primary: true, disabled: why, tip: "/clear 한 줄만 보냅니다" }))
          .child(this.button(t, "ss-cancel", "취소", (c) => this.soloClose(room, c)))
          .when(Boolean(why), (el) => el.child(div().min_w(0).text_size(fz(10.5)).text_color(t.blocked).child(why))));
    }
    return box()
      .child(div().min_w(0).text_size(fz(11)).text_color(r.phase === "fail" ? t.blocked : r.phase === "done" ? t.working : t.dim)
        .child(r.phase === "run" ? "/clear를 보내고 끝나기를 기다리는 중입니다…" : r.phase === "done" ? "대화를 비웠습니다. 방의 기록은 그대로입니다." : r.why))
      .child(h_flex().min_w(0).gap(6).items_center().child(this.button(t, "ss-close", r.phase === "run" ? "취소" : "닫기", (c) => this.soloClose(room, c), { tip: r.phase === "run" ? "기다리기를 멈춥니다(이미 보낸 /clear는 그대로입니다)" : "" })));
  }

  // A Codex room: the phone reaches Codex only through its app-server daemon, so the daemon is turned on with remote control (codex-remote.cjs on) and a TUI not
  // joined to it is quit and its session resumed there (`codex resume <sid> --remote unix://`, the conversation continues). The note carries the pairing code.
  codexRoom(po) { return roomAgentKind(this.liveTerms().find((t) => t.address === po)) === "codex"; }
  async codexArgv(po) {
    try {
      const r = await hc(["get", po, "--json"]);
      const a = r && r.code === 0 ? JSON.parse(String(r.stdout ?? ""))?.foreground?.argv : null;
      return Array.isArray(a) && a.every((x) => typeof x === "string") ? a : null;
    } catch { return null; }
  }
  async codexRc(args) {
    try {
      const r = await exec("node", [CODEX_RC(), ...args], { timeout: 90000 });
      const j = JSON.parse(String(r?.stdout ?? "").trim().split("\n").pop());
      return j && typeof j === "object" ? j : null;
    } catch { return null; }
  }
  async codexRemoteOn(room, po, cx) {
    const fail = (why) => this.remoteSet(room, { phase: "fail", kind: "fail", why }, cx);
    try {
      const term = await this.claudeTerm(po);
      const argv = await this.codexArgv(po);
      if (!term || term.kind !== "codex" || !term.pid || !argv) { fail("이 터미널에서 실행 중인 Codex를 찾지 못했습니다"); return; }
      const dir = await this.codexDirFor(term.cwd);
      const on = await this.codexRc(["on", ...(dir ? ["--home", dir] : [])]);
      if (!on?.ok) { fail(on?.error || "원격 연결 서버를 켜지 못했습니다"); return; }
      const info = { server: on.server, code: on.code, expiresAt: on.expiresAt, url: "" };
      if (on.pairError) this.diag(`codex remote: no pairing code: ${on.pairError}`);
      if (argv.some((a) => a === "--remote" || a.startsWith("--remote="))) { this.remoteSet(room, { phase: "already", kind: "codex", why: "", ...info }, cx); return; }
      const prep = await this.codexRc(["prep", "--terminal", po, "--cwd", term.cwd, "--argv", JSON.stringify(argv), ...(dir ? ["--home", dir] : [])]);
      if (!prep?.ok || typeof prep.line !== "string") { fail(prep?.error || "다시 붙일 Codex 명령을 만들지 못했습니다"); return; }
      const wait = async (ms, ok) => {
        const t0 = Date.now();
        while (Date.now() - t0 < ms) {
          await this.sleepOn(cx, CLAUDE_POLL_MS);
          const x = await this.claudeTerm(po);
          if (x && ok(x)) return x;
        }
        return null;
      };
      const ex = await this.sendLine(po, "/quit", () => true, room);
      if (!ex.ok) { fail(`/quit를 보내지 못했습니다(${ex.why})`); return; }
      const out = await wait(CLAUDE_EXIT_MS, (x) => !x.live || !x.pid);
      if (!out || !out.live) { fail("Codex가 종료되지 않았습니다. 터미널에서 직접 확인하세요"); return; }
      await this.sleepOn(cx, 300);
      let r = null;
      const text = prep.line; // the same send call as claudeFlow (one place that sends text)
      try { r = await hc(["send", "--json", "--", po, text]); } catch (e) { r = { code: -1, stdout: "", stderr: String(e?.message ?? e) }; }
      const sent = shellSendResult(r);
      const hint = `터미널에서 직접 실행하세요: ${prep.line}`;
      if (!sent.ok) { this.diag(`codex remote: resume line not sent: ${sent.detail}`); fail(`Codex를 다시 실행하지 못했습니다(${sent.why}). ${hint}`); return; }
      const back = await wait(CLAUDE_BACK_MS, (x) => x.live && x.pid && x.pid !== term.pid);
      if (!back) { fail(`Codex가 다시 실행되지 않았습니다. ${hint}`); return; }
      this.goneAt?.delete(po);
      this.diag(`codex remote: resumed ${prep.sid} on the daemon (pid ${back.pid})`);
      this.remoteSet(room, { phase: "on", kind: "codex", why: "", ...info }, cx);
    } catch (e) { fail(cutHead(String(e?.message ?? e), 100)); }
  }
  // ---- "원격 연결 켜기" (#79), per terminal: `room` = the key of the state, `po` = the terminal address, `status` = its hc status. A room of any kind can use it (PO room
  // now, a solo room later): it needs only the terminal's address. The flow: read the screen (already on? the "already connected" menu open? then no send), send the one line
  // /remote-control, read the screen again a few times (~5 s) to see what it did, and close the "already connected" menu with Esc only (never Disconnect, never Enter) after
  // checking it is still on screen. The result is a system note in the room's chat (rc.note) and a small mark by the button. What the screen looks like is UNVERIFIED.
  async remoteRead(po) {
    try {
      const o = await hc(["read", po, "--lines", String(PROMPT_LINES)]);
      return o && o.code === 0 ? String(o.stdout ?? "") : null;
    } catch { return null; }
  }
  // Esc closes the menu, pressed ONCE (a second Esc in a row can rewind the PO's conversation). Right before it the screen must still show the whole menu and the
  // terminal's status is read again (poTerm): not running or working = no press (Esc would stop its turn). After it the screen is read again; true = the menu is gone,
  // false = it is still there (or anything could not be checked) and nothing more is pressed.
  async remoteClose(po, cx) {
    const t = await this.remoteRead(po);
    if (t === null) return false;
    if (!remoteScreen(t).menu) return true;
    const term = await this.poTerm(po);
    if (!term || !term.live || term.status === "working") return false;
    let k = null; try { k = await hc(["keys", po, "esc"]); } catch {}
    if (!(k && k.code === 0)) return false;
    await this.sleepOn(cx, 600);
    const after = await this.remoteRead(po);
    return after !== null && !remoteScreen(after).menu;
  }
  remoteSet(room, patch, c) {
    const r = { ...(this.rc.get(room) ?? {}), at: Date.now(), ...patch };
    if (patch.kind) { const ms = Date.now(); r.note = { text: remoteNote(patch.kind, r), ms, bad: patch.kind === "fail" || patch.kind === "unknown" || patch.kind === "restore" }; delete r.kind; }
    this.rc.set(room, r);
    if (patch.kind && r.note) this.say(`원격 연결 · ${r.note.text}`, r.note.bad); // the same result also floats over the top of the room for a few seconds (no layout space)
    try { c.notify(); } catch {}
  }
  remoteOn(room, po, c) {
    const st = String(this.liveTerms().find((t) => t.address === po)?.status ?? "");
    const r0 = this.rc.get(room);
    const rs = this.rs.get(room);
    const why = soloWords(remoteBlock({ po, status: st, running: Boolean(rs && (rs.phase === "run" || rs.phase === "clear")) || this.ss?.get(room)?.phase === "run" || this.cr?.get(room)?.phase === "run", sending: r0?.phase === "send" }));
    if (why) { this.remoteSet(room, { phase: "fail", kind: "fail", why }, c); return; }
    this.remoteSet(room, { phase: "send", why: "" }, c);
    if (this.codexRoom?.(po)) { c.spawn(async (cx) => this.codexRemoteOn(room, po, cx)); return; }
    c.spawn(async (cx) => {
      const done = (phase, kind, extra = {}) => { this.remoteSet(room, { phase, kind, why: "", url: "", ...extra }, cx); if (phase === "on" || phase === "already") this.remoteMark(room, po, extra.url ?? ""); };
      try {
        const pre0 = await this.remoteRead(po);
        const pre = pre0 === null ? null : remoteScreen(pre0);
        if (pre && pre.off) await this.remoteHelper("remote-clear", room); // the screen says it was turned off: the saved on-record is stale
        if (pre && pre.active) { // already on (or its menu is open and the person is stuck in it): no send
          if (pre.menu && !(await this.remoteClose(po, cx))) { done("fail", "fail", { why: "이미 켜져 있고 터미널에 연결 메뉴가 열려 있습니다. 닫지 못했습니다 — 터미널에서 Continue를 고르세요(Disconnect는 고르지 마세요)" }); return; }
          done("already", "already", { url: pre.url });
          return;
        }
        const res = await this.sendLine(po, remoteCmd(this.liveTerms().find((t) => t.address === po)?.cwd), () => true, room);
        if (!res.ok) { done("fail", "fail", { why: soloWords(res.why) }); return; }
        if (pre === null) { done("unknown", "unknown"); return; }
        for (let i = 0; i < REMOTE_POLLS; i++) {
          await this.sleepOn(cx, REMOTE_POLL_MS);
          const txt = await this.remoteRead(po);
          if (txt === null) continue;
          const now = remoteScreen(txt);
          if (now.menu) { // it was already connected: the command opened Claude Code's menu
            if (await this.remoteClose(po, cx)) done("already", "already", { url: now.url });
            else done("fail", "fail", { why: "이미 켜져 있어 연결 메뉴가 열렸고 닫지 못했습니다 — 터미널에서 Continue를 고르세요(Disconnect는 고르지 마세요)" });
            return;
          }
          if (now.active || (now.url && now.url !== pre.url)) { done("on", "on", { url: now.url }); return; }
        }
        done("unknown", "unknown");
      } catch (e) { done("fail", "fail", { why: cutHead(String(e?.message ?? e), 100) }); }
    });
  }
  // The button and, beside it, the last known state: once the last screen check saw it on, the button itself reads "● 원격 연결 켜짐" (a click re-checks the screen and only sends if it no longer shows on). Not watched, so a disconnect made in the terminal shows only after the next check.
  remoteButton(t, room, po, status) {
    const r = this.rc.get(room);
    const rs = this.rs.get(room);
    const why = soloWords(remoteBlock({ po, status, running: Boolean(rs && (rs.phase === "run" || rs.phase === "clear")) || this.ss?.get(room)?.phase === "run" || this.cr?.get(room)?.phase === "run", sending: r?.phase === "send" }));
    const on = r && (r.phase === "on" || r.phase === "already");
    const at = on ? new Date(r.at).toTimeString().slice(0, 5) : "";
    const codex = Boolean(this.codexRoom?.(po));
    return h_flex().id(`rc-${room}`).flex_none().min_w(0).gap(6).items_center()
      .when(r?.phase === "send", (el) => el.child(div().flex_none().text_size(fz(10.5)).text_color(t.dim).child("확인 중…")))
      .child(this.button(t, on ? "rc-on-done" : "rc-on", on ? h_flex().items_center().gap(6).child(div().flex_none().w(8).h(8).rounded(4).bg(t.working)).child("원격 연결 켜짐") : "원격 연결 켜기", (c) => this.remoteOn(room, po, c), { disabled: why, tip: why || (codex ? CODEX_RC_TIP : on ? `${at}에 화면으로 확인한 상태입니다. 그 뒤 터미널에서 끊었는지는 보지 않습니다. 누르면 화면을 다시 확인하고, 꺼져 있을 때만 /remote-control을 보냅니다` : "이 코디네이터 터미널에 /remote-control을 보내 원격 연결(Remote Control)을 켭니다. Herdr를 다시 켜도 이 데스크가 켜짐을 본 적이 있으면 켜짐으로 이어서 보여 줍니다. 본 적이 없거나 확인할 수 없는 경우(예: Windows)에는 이미 켜져 있어도 이 글자로 보일 수 있습니다. 눌러도 안전합니다: 화면을 먼저 확인하고, 이미 켜져 있으면 연결 메뉴를 Esc로 닫기만 합니다") }));
  }
  // The system note of the last 원격 연결 try, as a quiet line at the end of the room's chat.
  remoteNoteRow(t, room) {
    const n = this.rc.get(room)?.note;
    if (!n) return null;
    return h_flex().id(`rc-note-${room}`).flex_none().min_w(0).px(14).py(4).gap(6).justify_center().items_center()
      .child(div().min_w(0).text_size(fz(11)).text_color(n.bad ? t.blocked : t.dim).child(this.text(`rc-note-t-${room}`, chatHtml(`원격 연결 · ${new Date(n.ms).toTimeString().slice(0, 5)} · ${n.text}`))));
  }

  // #289: the reactions the person set on the phone (this.data.remoteReact: remote/react.jsonl) applied to REACT_KEY after a load (never inside view():
  // a setShared there re-renders every mod mid-draw). The watermark REACT_PHONE_KEY keeps an op from applying twice; written only when something moved.
  phoneReacts() {
    try {
      const ops = this.data?.remoteReact;
      if (!Array.isArray(ops) || !ops.length) return;
      const cur = shared(REACT_KEY) ?? [], mark = Number(shared(REACT_PHONE_KEY)) || 0;
      const r = reactApplyPhone(cur, ops, mark);
      if (r.list !== cur) putShared(REACT_KEY, r.list);
      if (r.mark !== mark) putShared(REACT_PHONE_KEY, r.mark);
    } catch {}
  }

  // #324: desk actions the person started on the phone (inbox.cjs readRemoteAct). Each runs through the desk's own flow, with no dialog (the phone asked first);
  // what came of it goes to ACT_DONE_KEY for the bridge to tell the phone. The mark moves before any op runs, so a load never runs one twice.
  phoneActs(cx) {
    try {
      const sp = this.liveSpaces();
      if (sp && JSON.stringify(shared(SPACES_KEY) ?? null) !== JSON.stringify(sp)) putShared(SPACES_KEY, sp);
    } catch {}
    try {
      const raw = shared(ACT_PHONE_KEY);
      const p = remoteActPick(this.data?.remoteAct, raw === undefined ? null : raw, Date.now(), ACT_STALE_MS);
      if (p.mark !== raw) putShared(ACT_PHONE_KEY, p.mark);
      for (const o of p.stale) this.actDone(o, "오래된 요청이라 실행하지 않았습니다", true);
      for (const o of p.run) { try { this.phoneAct(o, cx); } catch (e) { this.actDone(o, `실행하지 못했습니다: ${cutHead(String(e?.message ?? e), 100)}`, true); } }
    } catch {}
  }
  actDone(o, text, bad = false) {
    try {
      const cur = (shared(ACT_DONE_KEY) ?? []).filter((x) => x && x.id !== o.id);
      putShared(ACT_DONE_KEY, [...cur, { id: o.id, text: String(text ?? ""), bad: Boolean(bad), at: Date.now() }].slice(-ACT_DONE_MAX));
    } catch {}
    if (bad) this.diag(`phone act ${o.kind} failed: ${cutHead(String(text ?? ""), 160)}`);
  }
  // Polls check() until it answers [text, bad] (null = still running), then records it; ACT_WATCH_MS at most.
  actWatch(o, cx, check) {
    cx.spawn(async (c) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ACT_WATCH_MS) {
        let r = null; try { r = check(); } catch {}
        if (r) { this.actDone(o, r[0], r[1]); return; }
        try { await this.sleepOn(c, 1500); } catch { return; }
      }
      this.actDone(o, "결과를 확인하지 못했습니다. 데스크에서 확인하세요", true);
    });
  }
  phoneAct(o, cx) {
    const terms = this.liveTerms(), file = cleanChannels(this.data?.channels);
    const fin = (text, bad = false) => { this.actDone(o, text, bad); try { cx.notify(); } catch {} };
    let tabs = []; try { tabs = this.view().tabs ?? []; } catch {}
    const ch = o.ch ? (this.chans(terms).find((x) => x.id === o.ch) ?? file.find((x) => x.id === o.ch) ?? null) : null;
    if (o.kind === "sp-add") { // #362 새 스페이스 from the phone: in the folder it gave ("~" = this computer's home), with its name when given
      const folder = spaceFolder(o.folder, home());
      if (!folder) return fin("폴더 경로가 올바르지 않습니다. /로 시작하는 전체 경로를 쓰세요", true);
      try { run("space.new", { folder, ...(o.name ? { name: o.name } : {}), focus: false }); } catch (e) { return fin(`새 스페이스를 만들지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); }
      return fin(`${o.name ? `'${o.name}' ` : ""}스페이스를 ${folder} 폴더로 만들었습니다`);
    }
    if (o.kind === "sp-folder") return this.spaceFolderRun(o.space, o.folder, o.on, cx, fin, false); // #362 폴더 바꾸기 from the phone (o.on: close the old space when no agent works there)
    if (o.kind === "lead-leave" || o.kind === "lead-back") return this.leaveLead(o.name, o.kind === "lead-leave", cx, fin); // #421
    if (o.kind !== "ch-add" && !ch) return fin("그 채널을 찾지 못했습니다", true);
    if (o.kind === "ch-add") {
      const name = o.name.trim(), space = o.space || "";
      const pre = createChannel(file, { name, space });
      if (pre.error) return fin(pre.error, true);
      this.chRun(["channel-add", name, ...(space ? [space] : [])], cx, (out, c2) => { if (out.channel) { fin(`#${out.channel.name} 채널을 만들었습니다`); this.load(c2); } else fin(String(out.error || "채널을 만들지 못했습니다."), true); });
      return;
    }
    if (o.kind === "tpl") { // #324 "@<template> <task>" sent in a channel on the phone: the desk's own launch (tplSend's)
      const run = (retry) => {
        const x = (this.tpl.list ?? []).find((t) => tplHandle(t?.name) === tplHandle(o.tpl));
        if (!x) { if (retry) return this.tplCall(["list"], cx, () => run(false)); return fin(`@${o.tpl} 템플릿이 없습니다`, true); }
        const row = { id: ch.id, name: ch.name ?? ch.id, space: ch.space ?? null, po: ch.po ?? "" };
        this.tplLaunch(x, o.task, row, terms, cx, (n) => fin(n.text.split("\n")[0], n.bad));
      };
      return run(true);
    }
    if (o.kind === "ch-edit") {
      const patch = { name: o.name.trim(), desc: o.desc }, seed = this.chSeed(ch);
      const pre = updateChannel(file, ch.id, patch, seed);
      if (pre.error) return fin(pre.error, true);
      this.chRun(["channel-edit", ch.id, JSON.stringify(patch), ...(seed ? [JSON.stringify(seed)] : [])], cx, (out, c2) => { if (out.channel) { fin("채널을 고쳤습니다"); this.load(c2); } else fin(String(out.error || "채널을 고치지 못했습니다."), true); });
      return;
    }
    if (o.kind === "ch-arch") {
      if (ch.po) {
        if (o.on && !tabs.find((x) => x.id === ch.po)?.canArchive) return fin("코디네이터가 켜져 있는 채널은 보관할 수 없습니다", true);
        if (o.on) this.archiveRoom(ch.po, cx); else this.restoreRoom(ch.po, cx);
        return fin(o.on ? "채널을 보관했습니다" : "채널을 꺼냈습니다");
      }
      this.chRun(["channel-arch", ch.id, o.on ? "1" : "0"], cx, (out, c2) => {
        if (!out.channel) return fin(String(out.error || "채널을 옮기지 못했습니다."), true);
        if (o.on && this.nav.channel === ch.id) this.nav = { section: "inbox", channel: null, thread: null };
        fin(o.on ? "채널을 보관했습니다" : "채널을 꺼냈습니다");
        this.load(c2);
      });
      return;
    }
    if (o.kind === "ch-stop") {
      if (!ch.po || !channelStat(ch, tabs).live) return fin("실행 중인 코디네이터가 없습니다", true);
      const [text, bad] = this.stopCoordinator(ch, terms);
      return fin(text.replace(/^# /, ""), bad);
    }
    if (o.kind === "ch-del") {
      if (channelStat(ch, tabs).live) return fin("실행 중인 코디네이터가 연결돼 있어 지울 수 없습니다. 코디네이터를 끝낸 뒤 지우세요", true);
      const sd = this.chSeed(ch);
      this.chRun(["channel-del", ch.id, ...(sd ? [JSON.stringify(sd)] : [])], cx, (out, c2) => { if (out.channel || out.removed) { this.chGone(ch); fin("채널을 지웠습니다"); this.load(c2); } else fin(String(out.error || "채널을 지우지 못했습니다."), true); });
      return;
    }
    if (o.kind === "med-on") {
      if (this.med.has(ch.id)) return fin("이미 코디네이터를 켜는 중입니다", true);
      const t0 = Date.now();
      const bad = () => (this.msg?.bad && this.msg.at >= t0 ? this.msg.text : "");
      this.medRun(ch, cx);
      if (!this.med.has(ch.id)) return fin(bad() || "코디네이터를 켜지 못했습니다", true);
      this.actWatch(o, cx, () => (this.med.has(ch.id) ? null : bad() ? [bad(), true] : ["코디네이터를 켰습니다", false]));
      return;
    }
    if (!ch.po || ch.direct) return fin("코디네이터가 없는 채널입니다. 먼저 코디네이터를 켜세요", true);
    const k = this.restartCtx({ pick: ch.po, terms, tabs });
    if (!k) return fin("그 채널의 코디네이터를 찾지 못했습니다", true);
    if (o.kind === "med-restart") {
      if (k.r?.phase === "run" || k.cr?.phase === "run") return fin("이미 새로 시작하는 중입니다", true);
      if (k.why) return fin(k.why, true);
      const g0 = this.rgen;
      this.restartRun(k.room, k.po, k.room, cx, k.hand);
      const s = this.rs.get(k.room);
      if (!s || s.gen <= g0) return fin(this.rc.get(k.room)?.why || "코디네이터를 새로 시작하지 못했습니다", true);
      this.actWatch(o, cx, () => {
        const x = this.rs.get(k.room);
        if (!x || x.gen !== s.gen) return ["다른 실행으로 바뀌었습니다", true];
        if (x.phase === "done") return ["코디네이터를 새로 시작했습니다", false];
        if (x.phase === "timeout") return ["코디네이터 새로 시작이 시간 안에 끝나지 않았습니다. 데스크에서 확인하세요", true];
        if (x.phase === "fail") return [x.why || "코디네이터 새로 시작을 멈췄습니다", true];
        return null;
      });
      return;
    }
    if (o.kind === "claude-restart") {
      if (k.cr?.phase === "run") return fin("이미 Claude를 새로 시작하는 중입니다", true);
      if (k.cwhy) return fin(k.cwhy, true);
      const g0 = this.rgen;
      this.claudeRun(k.room, k.po, cx);
      const s = this.cr.get(k.room);
      if (!s || s.gen <= g0) return fin("Claude를 새로 시작하지 못했습니다", true);
      if (s.phase === "fail") return fin(s.why || "Claude를 새로 시작하지 못했습니다", true);
      this.actWatch(o, cx, () => {
        const x = this.cr.get(k.room);
        if (!x || x.gen !== s.gen) return ["다른 실행으로 바뀌었습니다", true];
        if (x.phase === "done") return ["Claude를 새로 시작했습니다", false];
        if (x.phase === "fail") return [x.why || "Claude 새로 시작을 멈췄습니다", true];
        return null;
      });
      return;
    }
    if (o.kind === "remote-on") {
      this.remoteOn(k.room, k.po, cx);
      const ans = () => {
        const x = this.rc.get(k.room);
        if (!x || x.phase === "send") return null;
        if (x.phase === "on") return ["원격 연결을 켰습니다", false];
        if (x.phase === "already") return ["원격 연결이 이미 켜져 있습니다", false];
        if (x.phase === "fail") return [x.why || "원격 연결을 켜지 못했습니다", true];
        return ["원격 연결이 켜졌는지 확인하지 못했습니다. 데스크에서 확인하세요", true];
      };
      const now = ans();
      if (now) return fin(now[0], now[1]);
      this.actWatch(o, cx, ans);
      return;
    }
    fin("모르는 요청입니다", true);
  }

  // After a start or a reload of the desk the in-memory state is gone, so every PO terminal is checked ONCE (read only, nothing is sent or pressed). Two sources, the screen first:
  // (1) the screen still shows Claude Code's "/remote-control is active" line: on (and that is saved, see remoteMark); a disconnect line after it: off (the saved record is deleted).
  // (2) the line has scrolled away (the usual case after the Herdr app restarts: the PO's claude process keeps running there, so remote really is still on): the saved record
  // of when the desk last saw it on counts only while that same process (pid + start time from `hc get` and ps) still runs, in the same session, and the transcript's newest
  // transcript record is not the empty one a disconnect leaves (#109; inbox.cjs checkRemote). Without a record, a pid or a start time (Windows) it stays "켜기" (a click re-checks).
  // A state is only ever set here, never cleared. `force` (the refresh button) checks again.
  remoteRestore(cx, force = false) {
    if (force) this.rcChecked.clear();
    const terms = this.liveTerms();
    const pos = (soloMode(terms) ? soloRooms(terms, this.data?.solo) : poList(terms)).filter((p) => !this.rcChecked.has(p.address)); // #90: a solo room is its terminal
    for (const p of pos) {
      this.rcChecked.add(p.address);
      cx.spawn(async (c) => {
        if (this.codexRoom?.(p.address)) { // a Codex room is on while its TUI runs joined to the daemon
          const a = await this.codexArgv(p.address);
          if (a === null) { this.rcChecked.delete(p.address); return; }
          const r = this.rc.get(p.id);
          if (!a.includes("--remote") || (r && r.phase !== "on" && r.phase !== "already")) return;
          this.rc.set(p.id, { ...(r ?? {}), phase: "on", at: Date.now(), url: "", why: "" });
          this.noteReq?.("remote"); try { c.notify(); } catch {}
          return;
        }
        const txt = await this.remoteRead(p.address);
        if (txt === null) { this.rcChecked.delete(p.address); return; } // could not read: try again at the next load
        const sc = remoteScreen(txt);
        let url = sc.url;
        if (sc.off) { await this.remoteHelper("remote-clear", p.id); return; }
        if (sc.seen) this.remoteMark(p.id, p.address, sc.url);
        else {
          const pid = await this.remotePid(p.address);
          const j = pid ? await this.remoteHelper("remote-check", p.id, String(pid)) : null;
          if (!j || j.on !== true) return;
          url = String(j.url ?? "");
        }
        const r = this.rc.get(p.id);
        if (r && r.phase !== "on" && r.phase !== "already") return; // a try of this session (sending, failed, unknown) is newer than the screen
        this.rc.set(p.id, { ...(r ?? {}), phase: "on", at: Date.now(), url: url || r?.url || "", why: "" });
        this.noteReq?.("remote"); try { c.notify(); } catch {}
      });
    }
  }
  // #257: the launch flag (--remote-control) and a /clear leave no "on" line on the screen, so the helper's check runs again for the rooms not known to be on, at most once a
  // minute (the load timer calls this). Only a room that turned on redraws; a room's "off" is still only ever set by the screen (remoteRestore).
  remoteRecheck(cx) {
    const now = Date.now();
    if (now - this.rcRecheckAt < REMOTE_RECHECK_MS) return;
    this.rcRecheckAt = now;
    const terms = this.liveTerms(), on = remoteRooms(this.rc);
    const pos = (soloMode(terms) ? soloRooms(terms, this.data?.solo) : poList(terms)).filter((p) => this.rcChecked.has(p.address) && !on.has(p.id));
    for (const p of pos) {
      cx.spawn(async (c) => {
        const codex = Boolean(this.codexRoom?.(p.address));
        const pid = codex ? null : await this.remotePid(p.address);
        const j = codex ? ((await this.codexArgv(p.address))?.includes("--remote") ? { on: true, url: "" } : null) : pid ? await this.remoteHelper("remote-check", p.id, String(pid)) : null;
        const r = this.rc.get(p.id);
        if (!j || j.on !== true || r?.phase === "send") return; // a try in progress is newer
        this.rc.set(p.id, { ...(r ?? {}), phase: "on", at: Date.now(), url: String(j.url ?? "") || r?.url || "", why: "" });
        try { c.notify(); } catch {}
      });
    }
  }
  // The claude process of a PO terminal (`hc get`), null when it is not the foreground process or could not be read.
  async remotePid(po) {
    try { return termPid(await hc(["get", po, "--json"])); } catch { return null; }
  }
  // The helper's remote-check / remote-mark / remote-clear (it reads and writes the record file and runs ps; the desk cannot). null when it did not answer.
  async remoteHelper(cmd, ...args) {
    try {
      const r = await exec("node", [HELPER(), cmd, ...args], { timeout: 8000 });
      if (r.code === 0) return JSON.parse(r.stdout);
    } catch {}
    return null;
  }
  // The desk saw remote on in terminal `po` (room = the PO id): save the process behind it for the next restore. Quiet and best effort: a failure only means no restore.
  async remoteMark(room, po, url = "") {
    const pid = await this.remotePid(po);
    if (pid) await this.remoteHelper("remote-mark", room, String(pid), String(url ?? ""));
  }
  // A panel answer: the answer line goes through deliver(). The box is cleared and the ask marked once it reached the PO (or, when the PO had
  // no pane, once the pane opened and it was delivered).
  // The coordinator model: a coordinator line with "N안: ..." options (2 or more, one question; "추천: N안 (이유)" marks one) is drawn as a decision card:
  // the lines before the question, the question as its header, one row per option (the recommended one highlighted with its reason), the lines after.
  // While no line of the person came after it, a press on a row sends "N안 선택" to the room's coordinator. The coordinator writes only the short lines;
  // the app draws the card (no extra output tokens). null = not such a line (the plain bubble is drawn).
  poDecision(t, id, e, v) {
    if (NAMES.preset !== "coordinator" || !v?.pick) return null;
    const dv = decisionView(String(e.text ?? ""));
    const g = dv?.groups?.length === 1 ? dv.groups[0] : null;
    if (!g || (g.options ?? []).length < 2) return null;
    const ms = Number(e.ms) || 0;
    const live = !choicePressed(v.raw, ms);
    const accent = t.working;
    const rec = (o) => Boolean(o.recommended) || g.recommended === o.n;
    const row = (o) => {
      const on = rec(o);
      let el = h_flex().id(`po-opt-${id}-${o.n}`).min_w(0).gap(8).items_start().px(10).py(7).rounded(6)
        .bg(on ? accent + "1a" : t.background).border(1).border_color(on ? accent + "88" : t.border)
        .child(div().flex_none().px(7).h(fz(18)).rounded(5).flex().items_center().text_size(fz(11)).font_semibold().bg(on ? accent + "33" : t.hover).text_color(on ? accent : t.muted).child(`${o.n}안`))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().min_w(0).text_size(fz(12.5)).text_color(t.foreground).child(mdPlain(o.text)))
          .children(String(o.detail || "").split("\n").filter(Boolean).map((d, di) => div().id(`po-opt-${id}-${o.n}-d${di}`).min_w(0).text_size(fz(11.5)).text_color(t.muted).child(mdPlain(d))))
          .when(on && Boolean(g.reason), (x) => x.child(div().min_w(0).text_size(fz(11.5)).text_color(accent).child(`추천 이유: ${mdPlain(g.reason)}`))))
        .when(on, (x) => x.child(this.tag(t, "추천", "working")));
      if (!live) return el.opacity(0.7);
      return el.cursor_pointer().on_mouse_down("left", stop).hover((x) => x.bg(accent + "26")).tooltip(`누르면 "${o.n}안 선택"을 코디네이터에 보냅니다`)
        .on_click((_e, c) => this.poChoice(v, `${o.n}안 선택`, c));
    };
    const card = e.card?.parts?.length ? e.card : null; // the collector's card has the text without the option lines
    const intro = card ? "" : String(dv.intro ?? "").trim(), q = poAskLine(g.question, card, Boolean(this.poOpen?.has(id))), rest = card ? "" : String(g.rest ?? "").trim();
    return v_flex().id(`po-dec-${id}`).min_w(0).gap(6)
      .when(Boolean(card), (el) => el.child(this.poCard(t, id, card)))
      .when(Boolean(intro), (el) => el.child(div().min_w(0).text_size(fz(12.5)).text_color(t.foreground).child(this.mdFolded(`${id}-intro`, intro, t))))
      .child(v_flex().min_w(0).gap(6).p(10).rounded(8).bg(t.raised).border(1).border_color(t.border)
        .when(Boolean(q), (el) => el.child(div().min_w(0).text_size(fz(12.5)).font_semibold().text_color(t.foreground).child(mdPlain(q))))
        .children(g.options.map(row))
        .when(!live, (el) => el.child(div().text_size(fz(11)).text_color(t.dim).child("답한 질문입니다"))))
      .when(Boolean(rest), (el) => el.child(div().min_w(0).text_size(fz(12)).text_color(t.muted).child(this.mdFolded(`${id}-rest`, rest, t))));
  }
  // A coordinator reply with a title or section headings (the collector's poCardText -> parseBody parts), in the leader report cards' look:
  // title, headings, lists as HTML (not the Markdown view), PR buttons, and 전체 보기 / 접기 past four parts.
  poCard(t, id, card) {
    const open = Boolean(this.poOpen?.has(id)), long = card.parts.length > 4;
    const parts = long && !open ? card.parts.slice(0, 4) : card.parts;
    const links = (card.links ?? []).filter((l) => typeof l?.url === "string");
    const box = v_flex().min_w(0).px(12).py(8).gap(6).flex_1();
    // headings are plain divs: TextView ignores bold tags and font_weight, so an HTML heading never looks bold
    if (card.title) box.child(div().min_w(0).pb(4).border_b(1).border_color(t.border).text_size(fz(17.5)).font_bold().text_color(t.foreground).child(card.title));
    box.child(v_flex().min_w(0).gap(5).children(parts.map((p, i) => {
      const key = `${id}-c${i}`;
      if (p.t === "h") return h_flex().min_w(0).pt(i ? 8 : 2).gap(6).items_center() // a section head: the old title's size, bold, with an accent mark so it stands out from the bullets
        .child(div().flex_none().w(3).h(fz(14)).rounded(2).bg(t.working))
        .child(div().min_w(0).text_size(fz(15)).font_bold().text_color(t.foreground).child(String(p.text ?? "")));
      if (p.t === "code") return div().min_w(0).child(this.codeBlock(t, p.text, p.html ?? escHtml(p.text), `copy-${key}`));
      return div().min_w(0).text_size(fz(12.5)).text_color(t.foreground).child(typeof p.md === "string" && p.md ? this.md(key, p.md) : this.text(key, p.html));
    })));
    if (long || links.length) box.child(h_flex().gap(6).items_center().flex_wrap()
      .children(links.map((l, i) => this.button(t, `${id}-l${i}`, `${l.label || "링크"} 보기`, (c) => onLink(l.url, c))))
      .when(long && !open, (el) => el.child(div().flex_none().text_size(fz(11)).text_color(t.dim).child(`⋮ 접힌 내용 ${card.parts.length - parts.length}개`)))
      .child(div().flex_1())
      .when(long, (el) => el.child(this.button(t, `${id}-fold`, open ? "접기" : "전체 보기", (c) => { const s = (this.poOpen ??= new Set()); if (open) s.delete(id); else s.add(id); c.notify(); }, { ghost: true }))));
    return h_flex().min_w(0).rounded(8).bg(t.raised).border(1).border_color(t.working + "55").overflow_hidden()
      .child(div().flex_none().w(3).bg(t.working))
      .child(box);
  }
  poChoice(v, text, c) {
    const tgt = chatTarget(this.liveTerms(), [], v.pick);
    if (!tgt.po) { this.say("이 방의 코디네이터가 꺼져 있어 보낼 수 없습니다.", true); try { c.notify(); } catch {} return; }
    try { this.deliver(tgt.po, text, c, { text, to: "", tos: [], po: v.pick, kind: "choice" }); } catch (err) { this.say(`보내지 못했습니다: ${cutHead(String(err?.message ?? err), 120)}`, true); }
    try { c.notify(); } catch {}
  }
  send(a, text, cx, kind = "answer") {
    this.settleAt = Date.now();
    // Only a written answer takes the pictures and files of its box along; the option / 확인 완료 buttons send their fixed word and leave them there.
    const att = attachParts(kind === "answer" ? this.picsOf(a.s.leader) : []);
    const pics = [...att.imgs, ...att.files];
    const body = String(text ?? "").trim();
    // A picture still being read must not miss this answer and ride on the next one, so even a text-only answer waits (as the PO box does).
    if (kind === "answer" && this.busyOf(a.s.leader)) { this.say("그림·파일을 읽는 중입니다. 잠시 뒤에 다시 보내세요.", true); cx.notify(); return; }
    if (!body && !pics.length) { this.say("답을 먼저 적어 주세요.", true); cx.notify(); return; }
    const po = a.po;
    if (!po) { this.say(NO_PO(), true); cx.notify(); return; }
    try {
      // The PO reads a picture or file from its file: each path goes in the answer as a line it can open with the Read tool (as the PO box does).
      const said = body || (att.files.length && !att.imgs.length ? "(file only)" : "(picture only)");
      const line = [a.direct ? `@${a.s.leader} ${said}` : answerLine(a.kind, a.s.leader, said, a.link), ...att.lines].join("\n"); // #275: a direct leader gets the line the chat box would send ("@<leader> text")
      const sent = { text: body, imgs: pics.map((x) => x.path) }; // the paths of both kinds: clearBox drops exactly these
      const r = this.deliver(po, line, cx, { text: body, imgs: att.imgs.map((x) => x.path), ...(att.files.length ? { files: att.files.map((x) => x.path) } : {}), to: a.s.leader, po: a.owner, kind, ak: this.askKey(a), ...(a.direct ? { direct: true } : {}) }, (r2) => { this.clearBox(a, r2, sent); });
      if (r === "sent" || r === "held") this.clearBox(a, r, sent);
    } catch (e) { this.say(`붙여 넣지 못했습니다: ${cutHead(String(e?.message ?? e), 160)}`, true); }
    cx.notify();
  }

  // `sent` = what went out ({text, imgs: the paths of its pictures and files}). The late call (the pane opened after the answer was held) clears only that: words typed or
  // pictures added meanwhile stay in the box. Without `sent` the whole box is cleared.
  clearBox(a, how = "sent", sent = null) {
    const leader = a.s.leader;
    try { putShared(SENT_KEY, { ...(shared(SENT_KEY) ?? {}), [leader]: this.askKey(a) + (how === "held" ? "|held" : "") }); } catch {}
    const st = this.inputs.get(leader);
    if (st && (!sent || String(st.value() ?? "").trim() === sent.text)) this.wipe(leader, st);
    this.setPics(leader, sent ? this.picsOf(leader).filter((x) => !sent.imgs.includes(x.path)) : []);
    if (this.writing === a.s.leader) this.writing = null;
  }

  box(leader, cx) {
    let s = this.inputs.get(leader);
    if (!s) {
      s = TextareaState.new({ value: "", rows: 1, placeholder: "답을 적고 Enter — Shift+Enter로 줄바꿈" }); // #110: the same multi-line box as the PO chat (the single-line Input took neither a second line nor Cmd+A)
      try { s.set_auto_grow(1, INPUT_MAX_LINES); } catch {}
      s.on("submit", (e, c) => this.cardEnter(leader, e?.shift ? "newline" : "send", c)); // the widget's own submit event: with Shift a line break, else Enter (the key press below says the same; each handler dedupes)
      s.on("paste_other", (_e, c) => this.pastePic(c, leader)); // Cmd+V found no text: take a picture from the clipboard, as the PO box does
      s.on("change", () => this.cardChange(leader, s)); // #74: the draft mirror, #83: the Enter bookkeeping
      this.kbWatch(s, "card", leader); // #233
      this.inputs.set(leader, s);
    }
    return s;
  }

  // #110: the answer box of a decision card takes Enter the way the PO chat box does (#83): Enter sends from any cursor position without leaving the
  // widget's own line break in the text, the first Enter after a Korean/Japanese/Chinese IME edit is held once, Shift+Enter is a line break. The chat box
  // keeps its own copy of this (it also has the "@" menu and chips); both use the same pure rules (strayAt, imeHold, ...).
  cardState(leader) {
    let k = this.cardK.get(leader);
    if (!k) { k = { lastValue: "", core: "", changedAt: 0, editAt: 0, enterAt: 0, heldAt: 0, nlAt: 0, sentAt: 0, brk: null }; this.cardK.set(leader, k); }
    return k;
  }

  cardChange(leader, st) {
    const k = this.cardState(leader);
    k.changedAt = Date.now();
    let value = "";
    try { value = st.value(); } catch { return; }
    if (this.guard(leader, st, value)) return; // the box was emptied behind the person's back: the text is back
    this.keep(leader, st, value);
    const prev = k.lastValue;
    const brk = strayAt(prev, value);
    const rep = brk < 0 ? replacedAt(prev, value) : null;
    k.lastValue = value;
    if (brk >= 0 && enterPending(k.enterAt, k.changedAt)) { this.cardEdit(st, k, withoutAt(value, brk), { start: brk, end: brk + 1 }, "", { start: brk, end: brk }, k.editAt); return; }
    if (rep && enterPending(k.enterAt, k.changedAt)) { this.cardEdit(st, k, prev, { start: rep.idx, end: rep.idx + 1 }, prev.slice(rep.idx, rep.end), { start: rep.idx, end: rep.end }, k.editAt); return; }
    k.brk = brk >= 0 ? { idx: brk, at: k.changedAt, core: k.core, editAt: k.editAt } : rep ? { idx: rep.idx, at: k.changedAt, core: k.core, editAt: k.editAt, rep, prev } : null;
    const core = editCore(value);
    if (core !== k.core) { k.core = core; k.editAt = k.changedAt; }
    if (strayBreak(value, k.sentAt, k.changedAt)) { this.wipe(leader, st); return; } // the Enter that sent left a line break
    if (strayHeld(value, k.heldAt, k.changedAt)) this.cardEdit(st, k, editCore(value), null, null, { start: editCore(value).length, end: editCore(value).length }, k.editAt); // the held Enter left a line break
  }

  // Puts the box back to `next` (the text the person meant): replaces `span` with `text` through the widget (so it stays an edit), plain set_value when
  // the widget does not give `next`, then the cursor/selection to `range`. `span` null: set_value only.
  cardEdit(st, k, next, span, text, range, editAt) {
    k.lastValue = next; k.core = editCore(next); k.editAt = editAt; k.brk = null;
    try {
      if (span) { st.set_selected_range(span); st.replace(text); }
      if (st.value() !== next) this.ownSet(st, next);
      st.set_selected_range(range);
    } catch {}
  }

  cardEnter(leader, intent, c) {
    const k = this.cardState(leader), st = this.inputs.get(leader), now = Date.now();
    if (!st) return;
    if (intent === "send") {
      k.enterAt = now;
      if (now - k.sentAt <= 250 || now - k.heldAt < 150) return; // (the key and the submit event of one press are one Enter)
      let value = "", cur = null;
      try { value = st.value(); } catch {}
      try { cur = st.selected_range().end; } catch {}
      const b = k.brk;
      if (b && now - b.at <= 25 && value[b.idx] === "\n") { // the widget's line break came before this key: it is not the person's text
        if (b.rep) { value = b.prev; cur = b.rep.end; this.cardEdit(st, k, b.prev, { start: b.rep.idx, end: b.rep.idx + 1 }, b.prev.slice(b.rep.idx, b.rep.end), { start: b.rep.idx, end: b.rep.end }, b.editAt); }
        else { value = withoutAt(value, b.idx); cur = b.idx; this.cardEdit(st, k, value, { start: b.idx, end: b.idx + 1 }, "", { start: b.idx, end: b.idx }, b.editAt); }
        k.core = b.core;
      }
      if (value.trim() && imeHold(value, k.editAt, k.heldAt, now, atTextEnd(value, cur))) { // maybe the IME's confirming Enter: only this once
        k.heldAt = now;
        if (strayHeld(value, now, now) && now - k.changedAt <= 25) { const n = editCore(value); this.cardEdit(st, k, n, null, null, { start: n.length, end: n.length }, k.editAt); }
        c.notify();
        return;
      }
      const a = this.asks().find((x) => x.s.leader === leader);
      if (!a) return;
      k.sentAt = now;
      this.send(a, value, c);
    } else if (intent === "newline" && now - k.nlAt > 80) {
      k.nlAt = now;
      try { c.timer.after(40, () => { if (needsNewline(k.changedAt, now)) { try { st.replace("\n"); } catch {} } }); } catch {}
    }
  }

  answerKey(leader, e, c) {
    this.keyAt = Date.now();
    const intent = enterIntent(e?.key, Boolean(e?.modifiers?.shift));
    if (!intent) return;
    if (intent === "send") { try { c.stop_propagation(); } catch {} }
    this.cardEnter(leader, intent, c);
  }

  // ---- PO chat: the text goes to the PO's prompt through deliver(), the same path as a panel answer.
  liveTerms() { try { return termsNow() ?? []; } catch { return []; } }

  // Opens, updates or closes the box menu from the text before the cursor: the "/" command list (#212) when the first word is being typed, else the "@" leader list.
  syncMenu(c) {
    let next = null;
    try {
      const content = this.chat.content();
      const cursor = this.chat.selected_range().end;
      const slash = slashQuery(content.text, cursor);
      if (slash) {
        const items = slashMenu(this.slashList(c), slash.query);
        if (items.length) next = { ...slash, kind: "slash", items, sel: Math.min(this.menu?.sel ?? 0, items.length - 1) };
      } else {
        const q = mentionQuery(content.text, cursor, content.tokens);
        const live = q && !soloMode(this.liveTerms()) ? leaderMenu(this.liveTerms(), namesMemo(), q.query, 8, this.viewFresh().pick) : null; // #90: no "@" menu in solo mode (no leaders)
        const items = live ? this.tplItems?.(live, q, content.text, c) ?? live : []; // #224: the templates after the leaders
        if (q && items.length) next = { ...q, kind: "mention", items, sel: Math.min(this.menu?.sel ?? 0, items.length - 1) };
      }
    } catch {}
    const had = Boolean(this.menu);
    this.menu = next;
    if (had || next) c.notify(); // a keystroke that neither shows nor changes the menu redraws nothing: the box is its own native state (a full redraw per key made the host cut renders off)
  }

  // #212: the "/" commands of the picked room's PO ([] while they load or when the room cannot chat: PO 모름, PO off, PO terminal not found). Cached per room for SLASH_TTL_MS;
  // a missing or stale list starts a load (helper `slashcmds`, never blocks typing) that re-syncs the menu when it arrives.
  slashList(c) {
    const v = this.view(), room = v.pick;
    if (!room || room === PO_OTHER || !v.tabs.some((x) => x.id === room && !x.ghost && !x.off)) return [];
    const hit = this.slashCache.get(room);
    if (!hit || Date.now() - hit.at > SLASH_TTL_MS) this.loadSlash(room, c);
    return hit?.list ?? [];
  }
  async loadSlash(room, c) {
    if (this.slashBusy.has(room)) return;
    this.slashBusy.add(room);
    try {
      const cwd = this.roomFolders.get(room) ?? "";
      const dir = (await this.acctDirFor(cwd)) ?? "";
      const r = await exec("node", [HELPER(), "slashcmds", dir, cwd], { timeout: 8000 });
      const list = r && r.code === 0 ? JSON.parse(r.stdout) : null;
      this.slashCache.set(room, { at: Date.now(), list: Array.isArray(list) ? list : this.slashCache.get(room)?.list ?? [] });
      this.syncMenu(c);
    } catch { this.slashCache.set(room, { at: Date.now(), list: this.slashCache.get(room)?.list ?? [] }); }
    this.slashBusy.delete(room);
  }

  // Puts the picked mention into the box as a chip ("@lead-x "); a plain "@lead-x " when the chip cannot be made. A "/" pick (#212) is plain text "/name ".
  pickMenu(i, c) {
    const m = this.menu, item = m?.items[i];
    if (!item) return;
    const range = { start: m.start, end: m.end };
    const slash = m.kind === "slash";
    const token = slash ? { text: `/${item.id} ` } : { id: item.id, text: `@${item.id} `, label: `@${item.label}` };
    this.holdPick(c); // #219: read where the list is before the box and the menu change
    this.menu = null;
    this.pickedAt = Date.now();
    try {
      if (slash) throw 0;
      this.chat.replace_range_with_token(range, token);
    } catch {
      try {
        const text = composeChat(this.chat.content());
        this.ownSet(this.chat, text.slice(0, range.start) + token.text + text.slice(range.end));
        this.chat.set_selected_range({ start: range.start + token.text.length, end: range.start + token.text.length });
      } catch {}
    }
    try { this.chat.focus(); } catch {}
    c.notify();
  }

  // #225: the toolbar's @ and / buttons: type the character into the box (at the cursor) and open the matching list, like typing it.
  openMenu(ch, c) {
    try { this.chat.focus(); this.chat.replace(ch); } catch {}
    this.syncMenu(c);
  }

  // #219: a menu pick (Enter, Tab or a click) edits the box and closes the menu in one go (the list above gets taller), and the list was seen at its
  // top right after it. A list at its end goes back to its last row once the new layout has landed (even without growth, which pinGo needs); one
  // read higher up is held where it is (holdPlace). An open thread's list uses its own handle (tscroll / tLast).
  // A timer does nothing once the room, the section, the channel or the thread changed, or a newer pick took over; nor once the person scrolled
  // away: the list is above its end although an earlier timer already moved it there and it neither grew nor got a smaller box since (the first
  // timer has nothing to compare with: that is where the pick's own jump to the top lands). A stop ends the later timers too.
  holdPick(c) {
    const thread = Boolean(this.mained && this.nav?.thread);
    const h = thread ? this.tscroll : this.scroll;
    if (!h) return;
    let end = !thread && Boolean(this.pin?.pinned);
    try { const o = h.offset(), vp = h.viewport_size(), ct = h.content_size(); end = o.y + vp.height >= ct.height - PIN_SLACK; } catch {}
    if (!end) { if (!thread) this.holdPlace(); return; }
    const gen = this.holdGen = (this.holdGen ?? 0) + 1, nav = this.nav ?? {};
    const at = { room: this.draftRoom, section: nav.section, channel: nav.channel, thread: nav.thread };
    let stop = false, last = null; // last = the content height and box height when an earlier timer scrolled
    const go = () => {
      if (stop) return;
      const n = this.nav ?? {};
      if (this.holdGen !== gen || this.draftRoom !== at.room || n.section !== at.section || n.channel !== at.channel || n.thread !== at.thread) { stop = true; return; }
      if (quietNow(this.ui, Date.now())) return;
      try {
        const o = h.offset(), vp = h.viewport_size(), ct = h.content_size();
        if (last && o.y + vp.height < ct.height - PIN_SLACK && ct.height <= last.ct + 1 && vp.height >= last.vh - 1) { stop = true; return; } // the person scrolled up
        last = { ct: ct.height, vh: vp.height };
      } catch {}
      try {
        if (!thread) { this.reading = null; this.pin = { ...this.pin, pinned: true }; }
        h.scroll_to_item(thread ? this.tLast ?? 0 : this.lastIdx);
      } catch {}
    };
    try { for (const ms of [60, 220, 500]) c.timer.after(ms, go); } catch {}
  }

  // Enter in the box: "send" (once per press, never right after a menu pick) or "newline" (added only if the widget did not add it).
  enterBox(intent, c) {
    const now = Date.now();
    if (intent === "send") {
      this.enterAt = now;
      if (now - this.pickedAt <= 250 || now - this.sentAt <= 250 || now - this.heldAt < 150) return; // (the key and the submit event of one press are one Enter)
      let value = "";
      try { value = this.chat.value(); } catch {}
      let cur = null; // #83: where the cursor was when Enter was pressed (Enter sends from any position; the IME tail rule is for the end)
      try { cur = this.chat.selected_range().end; } catch {}
      const b = this.brk;
      if (b && now - b.at <= 25 && value[b.idx] === "\n") { // the widget's line break at the cursor came before this key: it is not the person's text
        if (b.rep) { // it replaced a selection: the selected text is the person's text and comes back
          value = b.prev;
          cur = b.rep.end;
          this.putBack(b.prev, b.rep, b.editAt);
        } else {
          value = withoutAt(value, b.idx);
          cur = b.idx;
          this.dropAt(this.chat.value(), b.idx, b.editAt);
        }
        this.core = b.core;
      }
      if (value.trim() && imeHold(value, this.editAt, this.heldAt, now, atTextEnd(value, cur))) { // maybe the IME's confirming Enter: only this once
        this.heldAt = now;
        if (strayHeld(value, now, now) && now - this.changedAt <= 25) this.dropBreak(value); // the widget already added its line break
        c.notify();
        return;
      }
      this.sendChat(c);
    } else if (intent === "newline" && now - this.nlAt > 80) {
      this.nlAt = now;
      try { c.timer.after(40, () => { if (needsNewline(this.changedAt, now)) { try { this.chat.replace("\n"); } catch {} } }); } catch {}
    }
  }

  // #83: takes the one line break at `idx` out (the text and the chips around it stay, the cursor goes where the break was); `editAt` is the edit time to keep.
  dropAt(value, idx, editAt) {
    const next = withoutAt(value, idx);
    this.lastValue = next;
    this.core = editCore(next);
    this.editAt = editAt;
    this.brk = null;
    try {
      this.chat.set_selected_range({ start: idx, end: idx + 1 });
      this.chat.replace("");
      if (this.chat.value() !== next) this.ownSet(this.chat, next); // the widget would not replace with nothing: plain text instead
      this.chat.set_selected_range({ start: idx, end: idx });
    } catch {}
  }

  // #83: an Enter over a selection made the widget swap the selected text for a line break: the text of `prev` comes back (chips of the selected span
  // become plain text) with its selection, and the Enter then sends it whole.
  putBack(prev, rep, editAt) {
    this.lastValue = prev;
    this.core = editCore(prev);
    this.editAt = editAt;
    this.brk = null;
    try {
      this.chat.set_selected_range({ start: rep.idx, end: rep.idx + 1 });
      this.chat.replace(prev.slice(rep.idx, rep.end));
      if (this.chat.value() !== prev) this.ownSet(this.chat, prev);
      this.chat.set_selected_range({ start: rep.idx, end: rep.end });
    } catch {}
  }

  // Takes the one trailing line break the widget added out of the box (the cursor goes to the end, where it was).
  dropBreak(value) {
    try {
      const next = String(value).replace(/\n$/, "");
      this.ownSet(this.chat, next);
      this.chat.set_selected_range({ start: next.length, end: next.length });
    } catch {}
  }

  // Keys of the box: the open menu's keys first, then Enter / Shift+Enter.
  inputKey(e, c) {
    this.keyAt = Date.now();
    if (this.menu) { this.menuKey(e, c); return; }
    if (String(e?.key ?? "").toLowerCase() === "escape") { // #133: Esc with an empty box stops the PO's running turn
      if (this.nav?.thread) return; // #226: with a thread open, Esc goes on to navKey and closes the thread (not a stop)
      const v = this.view();
      let text = ""; try { text = this.chat.value(); } catch {}
      if (stopKey(e?.key, { menu: false, text, working: stopWorking(v.terms, v.pick), at: this.stopAt, now: Date.now() })) { try { c.stop_propagation(); } catch {} this.stopPo(c); }
      return;
    }
    const intent = enterIntent(e?.key, Boolean(e?.modifiers?.shift));
    if (!intent) return;
    if (intent === "send") { try { c.stop_propagation(); } catch {} }
    this.enterBox(intent, c);
  }

  // ---- #212: the terminal preview of the desk ("터미널 보기"): the room's real PO terminal as an area under the desk or a floating window (termViewPlan: an interactive `{terminal}` block under a small bar, the bar closes it, since Esc goes to the
  // terminal). Without openOverlay or a live terminal record it falls back to the read-only preview: the last TERM_PREVIEW_LINES lines of the PO terminal (`hc read`), read again every
  // TERM_PREVIEW_MS while it is open and the desk is drawn, with ONE Esc button (same safety as stopPo). A built-in command such as /cost shows its result (often a panel that holds
  // every key) only in the terminal, and a send that never reaches the PO's input has the same cause. Real herdr rendering of both is UNVERIFIED.
  // Returns "area" | "window" | "preview" | "" (nothing opened). The area under the desk is the layout's hidden `inbox-term` (install.cjs), shown with the room's PO terminal through `agent.focus {terminal}` (the agent block
  // follows it; a `{terminal}` block would need `layout.set`, which rewrites the user's layout file) and hidden by the bar's 닫기; a -ui layout made before it falls back to the window.
  // #233: `where` = the place the preview belongs to: the room (its 코디네이터) or a thread of it (tpThreadWhere: that thread's leader); `who` names the terminal.
  tpOpen(room, po, c, where = room, who = "코디네이터") {
    if (!room || !po || room === PO_OTHER) return "";
    const shown = this.tpWindow(room, po, where === room ? room : who);
    if (shown) { try { c.notify(); } catch {} return shown; }
    if (typeof openOverlay === "function") { this.say(`${who} 터미널을 열지 못했습니다. 터미널이 꺼졌는지 확인하세요`, true); try { c.notify(); } catch {} return ""; } // no colorless text copy where the real terminal can be shown
    if (!(this.tp?.where === where && this.tp?.po === po)) this.tp = { room, po, where, who, text: null, failed: false };
    this.tpTick(++this.tpGen, c);
    try { c.notify(); } catch {}
    return "preview";
  }
  // The area / window path: "area" | "window" = opened, "" = not (a preview that was open is closed). An error of openOverlay (an old herdr) falls back to the preview.
  tpWindow(room, po, label = room) {
    let plan = null;
    try { plan = termViewPlan(this.liveTerms(), po, label, { area: termAreaPresent(layout()), overlay: typeof openOverlay === "function" }); } catch {}
    if (plan?.mode === "area") {
      try { run("agent.focus", { terminal: plan.terminal }); run("layout.show", { id: plan.id }); this.tp = null; this.tpGen++; termKeys(plan.terminal); return "area"; } catch (e) { this.diag(`terminal area failed: ${cutHead(String(e?.message ?? e), 160)}`); plan = termViewPlan(this.liveTerms(), po, label, { overlay: typeof openOverlay === "function" }); }
    }
    if (plan?.mode !== "window") return "";
    try { openOverlay(plan.spec); } catch (e) { this.diag(`terminal window failed: ${cutHead(String(e?.message ?? e), 160)}`); return ""; }
    this.tp = null; this.tpGen++;
    termKeys(plan.spec?.layout?.children?.[1]?.content?.terminal ?? ""); // a window does not take the keyboard when it opens
    return "window";
  }
  // The recovery path of a send that did not get in: opens the terminal (the window, else the preview) with a hint line. true = it opened (the caller then keeps its own failure line back).
  tpShow(room, po, c) {
    const how = this.tpOpen(room, po, c);
    if (!how) return false;
    this.say(how === "preview" ? TERM_STUCK_HINT : TERM_WINDOW_HINT, true);
    return true;
  }
  tpClose(c) { this.tp = null; this.tpGen++; try { c.notify(); } catch {} }
  // #233: the place key of the open thread's preview ("" with no thread): the room, the thread's kind and key.
  tpThreadWhere(v) {
    const th = this.nav?.thread;
    return th && v?.pick ? `${v.pick}\u0001${this.nav.threadKind === "m" ? "m" : "t"}:${th}` : "";
  }
  // #233: the preview is drawn on screen now (in the open thread, or in the room with no thread open).
  tpVisible(v) {
    const tp = this.tp;
    if (!tp || !v?.pick || v.pick === PO_OTHER || tp.room !== v.pick) return false;
    return (tp.where ?? tp.room) === (this.nav?.thread ? this.tpThreadWhere(v) : v.pick);
  }
  // #233: the terminal the open thread's 터미널 보기 shows: a leader's thread = that leader; a message's thread = the chip's agent (threadLead),
  // or the room's 코디네이터 when the chip says 코디네이터. {po: address or "", who, name}.
  threadTermTarget(v) {
    const nav = this.nav ?? {};
    if (!nav.thread || !v?.pick || v.pick === PO_OTHER) return { po: "", who: "", name: "" };
    const name = nav.threadKind === "m" ? nav.threadLead || "" : nav.thread;
    if (!name) return { po: chatTarget(v.terms ?? [], [], v.pick).po ?? "", who: "코디네이터", name: "" };
    const term = (v.terms ?? []).find((x) => x.name === name);
    return { po: term?.address ?? "", who: shortName(name), name };
  }
  // #233: 터미널 보기 in a thread's composer toolbar (a fresh element per call). No terminal: dim, says why, does nothing.
  threadTermIcon(t, v) {
    const k = this.threadTermTarget(v);
    const why = k.po ? "" : k.name ? `${shortName(k.name)}의 터미널이 지금 없습니다` : "이 방의 코디네이터 터미널이 지금 없습니다";
    const tip = `터미널 보기 (${k.who || "워커"} 터미널)${why ? ` — ${why}` : ": 이 스레드 상대의 터미널 화면 끝을 여기서 봅니다(보기만 합니다). /cost 같은 명령의 결과나 창이 떠 있는지 확인할 때 씁니다"}`;
    return this.iconBtn(t, "thread-term", OWN("terminal"), tip, (c) => { if (!why) this.tpOpen(v.pick, k.po, c, this.tpThreadWhere(v), k.who); }, { tier: "bar", color: why ? t.dim : t.muted });
  }
  // One read now, then the next after TERM_PREVIEW_MS. The chain ends when the preview closes or is opened again (a new gen). A desk that is not drawn, or another room
  // on top, skips the read but keeps the chain (it picks up when the room is shown again).
  tpTick(gen, c) {
    const tp = this.tp;
    if (!tp || gen !== this.tpGen) return;
    const again = (cx) => { try { cx.timer.after(TERM_PREVIEW_MS, (c2) => this.tpTick(gen, c2)); } catch {} };
    let shown = false; try { const v = this.viewFresh(); shown = this.drawing() && v.pick === tp.room && (tp.where === v.pick || tp.where === this.tpThreadWhere(v)); } catch {}
    if (!shown) { again(c); return; }
    try {
      c.spawn(async (cx) => {
        const raw = await this.remoteRead(tp.po);
        if (gen !== this.tpGen || this.tp !== tp) return;
        this.tpApply(tp, raw, cx);
        again(cx);
      });
    } catch { again(c); }
  }
  // Takes one read: a failed read keeps the screen already shown (only the first read can show "could not read"); a changed screen redraws and scrolls to its last line.
  tpApply(tp, raw, cx) {
    if (this.tp !== tp) return;
    if (raw === null) { if (tp.text === null && !tp.failed) { tp.failed = true; this.softNotify(cx, "term"); } return; }
    const lines = termTail(raw, TERM_PREVIEW_LINES);
    const text = lines.join("\n");
    if (text === tp.text && !tp.failed) return;
    tp.text = text; tp.failed = false;
    this.softNotify(cx, "term");
    try { cx.timer.after(120, (c2) => { if (this.tp === tp) { this.tpPin(lines.length); this.noteReq?.("term-pin"); try { c2.notify(); } catch {} } }); } catch {}
  }
  // Shows the last line of the preview (after the new text has been laid out, hence the timer above).
  tpPin(n) { try { this.tpScroll?.scroll_to_item(Math.max(0, n - 1)); } catch {} }
  // ONE Esc to the previewed PO terminal. The lock is taken before the first await (a double click sends once) and given back on a refusal; the status is read again first:
  // not running, unknown or working = no Esc (it would stop the turn). After it the screen is read again.
  tpEsc(c) {
    const tp = this.tp;
    const now = Date.now();
    if (!tp || stopLocked(this.tpEscAt, now)) return;
    this.tpEscAt = now;
    try { c.timer.after(STOP_LOCK_MS + 50, (c2) => this.softNotify(c2, "stop-lock")); } catch {} // the button turns live again
    try { c.notify(); } catch {}
    try {
      c.spawn(async (cx) => {
        const say = (text, bad = false) => { this.say(text, bad); this.noteReq?.("term"); try { cx.notify(); } catch {} };
        const term = await this.poTerm(tp.po);
        const why = termEscBlock(term);
        if (why) { this.tpEscAt = 0; say(why, true); return; }
        let k = null; try { k = await hc(["keys", tp.po, "esc"]); } catch {}
        const ok = Boolean(k && k.code === 0);
        if (!ok) this.tpEscAt = 0;
        say(ok ? `${tp.who ?? "코디네이터"}(${tp.po})에 Esc를 한 번 보냈습니다.` : `${tp.who ?? "코디네이터"}(${tp.po})에 Esc를 보내지 못했습니다.`, !ok);
        try { await this.sleepOn(cx, 600); } catch { return; }
        this.tpApply(tp, await this.remoteRead(tp.po), cx);
      });
    } catch { this.tpEscAt = 0; }
  }
  // The panel above the chat box (null when closed or another room is shown). Monospace, the end of the screen in view.
  termPreview(t, v, where = v.pick) {
    const tp = this.tp;
    if (!tp || tp.room !== v.pick || v.pick === PO_OTHER || (tp.where ?? tp.room) !== where) return null;
    const lines = tp.text ? tp.text.split("\n") : [];
    const note = tp.text === null ? (tp.failed ? "화면을 읽지 못했습니다. 잠시 뒤 다시 읽습니다." : "화면을 읽는 중…") : !lines.length ? "화면이 비어 있습니다." : "";
    const locked = stopLocked(this.tpEscAt, Date.now());
    return v_flex().id("term-preview").flex_none().min_w(0).max_h(PROMPT_MAX_H).p(10).gap(8).rounded(8).bg(t.raised).border(1).border_color(t.border).on_mouse_down("left", stop)
      .child(h_flex().min_w(0).gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(fz(11)).font_semibold().text_color(t.muted).child(`${tp.who ?? "코디네이터"} 터미널 화면 — 끝 ${TERM_PREVIEW_LINES}줄(보기만 합니다, ${TERM_PREVIEW_MS / 1000}초마다 새로 읽음)`))
        .child(this.button(t, "tp-esc", "Esc 보내기", (c) => this.tpEsc(c), { disabled: locked ? "Esc를 방금 보냈습니다. 잠시 뒤 다시 누를 수 있습니다" : "", tip: "이 터미널에 Esc를 한 번 보내 떠 있는 창을 닫습니다(일하는 중이거나 상태를 읽지 못하면 보내지 않습니다)" }))
        .child(this.button(t, "tp-close", "닫기", (c) => this.tpClose(c), { tip: "터미널 화면 보기를 닫습니다" })))
      .when(Boolean(note), (el) => el.child(div().min_w(0).text_size(fz(11)).text_color(t.dim).child(note)))
      .child(v_flex().id("term-preview-lines").min_w(0).min_h(0).max_h(PROMPT_LINES_H).overflow_y_scrollbar().when(Boolean(this.tpScroll), (el) => el.track_scroll(this.tpScroll))
        .children(lines.map((l, i) => div().id(`tp-l${i}`).flex_none().min_w(0).font_family(this.mono()).text_size(fz(11)).text_color(t.muted).child(l === "" ? " " : l))));
  }

  // #133: one Esc to the room's PO terminal, only after its status is read again and is "working" (never when it cannot be read, is not working or is on a prompt: a short
  // note says why). The lock is taken before the first await, so a double press or a click on top of a key press sends one Esc; a refusal gives it back.
  // #324: `to` = {po, who}: a leader in its own thread (stopIcon); without it the room's 코디네이터.
  async stopPo(c, to = null) {
    const now = Date.now();
    if (stopLocked(this.stopAt, now)) return;
    const v = this.view();
    const po = to ? to.po : v.pick === PO_OTHER ? null : chatTarget(v.terms, [], v.pick).po;
    const who = to?.who || "코디네이터";
    const say = (text, bad = false) => { this.say(text, bad); try { c.notify(); } catch {} };
    if (!po) { say(`멈출 ${who}를 찾지 못했습니다.`, true); return; }
    this.stopAt = now;
    const term = await this.poTerm(po);
    const why = stopBlock(term, who);
    if (why) { this.stopAt = 0; say(why, true); return; }
    let k = null; try { k = await hc(["keys", po, "esc"]); } catch {}
    const ok = Boolean(k && k.code === 0);
    if (!ok) this.stopAt = 0;
    say(ok ? `${who}(${po})에 Esc를 보냈습니다. 멈추는 데 잠시 걸릴 수 있습니다.` : `${who}(${po})에 Esc를 보내지 못했습니다.`, !ok);
  }

  // Keys the open menu handles stop here, so they do not also move the cursor, the focus or close the window.
  menuKey(e, c) {
    const m = this.menu;
    if (!m) return;
    const key = String(e?.key ?? "").toLowerCase().replace(/^arrow/, "");
    this.diag(`menu key: ${key} (sel ${m.sel}/${m.items.length})`, c); // #219: shows in the log which keys the multi-line box really lets through to this handler
    if (key === "down" || key === "up") { this.menuMove(key === "down", c, "key"); return; }
    else if (key === "escape") this.menu = null;
    else if (key === "enter") this.menuEnter(c);
    else if (key === "tab") this.pickMenu(m.sel, c);
    else return;
    try { c.stop_propagation(); } catch {}
    c.notify();
  }

  // #219: Up / Down in the open menu (the key event of menuKey or the host action of MENU_BINDINGS, whichever arrives; one press moves once).
  // No time window: the route that moves first leaves `menuMoved` = { key, via }, and the other route skips the same key until the next draw
  // (chatBox clears it, and every move redraws), so a busy frame cannot make one press move twice. A second press on the same route still moves.
  menuMove(down, c, via = "key") {
    const m = this.menu;
    if (!m?.items?.length) return;
    const key = down ? "down" : "up";
    const done = this.menuMoved;
    try { c.stop_propagation(); } catch {} // (the cursor must not move either way)
    if (done && done.key === key && done.via !== via) return;
    this.menuMoved = { key, via };
    m.sel = (m.sel + (down ? 1 : m.items.length - 1)) % m.items.length;
    this.diag(`menu move: ${key} -> ${m.sel}/${m.items.length} (${via})`, c);
    c.notify();
  }

  // #219: Enter (key, submit event or the widget's own line break, whichever comes first) with the menu open picks the selected item and never sends.
  // A Korean/Japanese/Chinese query still composing is held once like a send (the IME's confirming Enter is not a pick); `enterAt` lets the
  // widget's line break that follows a pick be taken out, and `pickedAt` (pickMenu) keeps the second signal of the press from sending.
  menuEnter(c) {
    const m = this.menu, now = Date.now();
    if (!m?.items?.length) return;
    if (now - this.heldAt < HELD_BREAK_MS) return; // (the key and the submit event of one held press)
    this.enterAt = now;
    if (IME_TAIL.test(String(m.query ?? "")) && imeHold(String(m.query), this.editAt, this.heldAt, now, true)) {
      this.heldAt = now;
      c.notify();
      return;
    }
    this.pickMenu(m.sel, c);
  }

  // Presses Enter in the PO terminal once the paste has landed (`hc keys`, no <hc ...> tag; it needs no focus). The record turns "sent" only
  // when that press went through ("noenter" + a message otherwise), then the keyboard goes back (`back`, any pane, in every mode). The desk
  // itself is never closed by a send: the dock, the window and the pane all stay open.
  submitPo(po, c, settle = PASTE_SETTLE_MS, back = "", id = "") {
    const fail = (cx, why) => { this.mark(id, "noenter"); this.say(`코디네이터(${po})에 글은 넣었지만 Enter를 누르지 못했습니다${why ? `(${why})` : ""}. 말풍선의 'Enter 누르기'를 누르세요.`, true); try { cx.notify(); } catch {} };
    const press = (cx) => {
      if (this.isBlocked(po)) { // a question opened since the paste: Enter would answer it, so the line stays pasted and waits
        this.mark(id, "held");
        this.markAsk(this.recordOf(id), "held");
        this.say(`코디네이터(${po})가 그 사이 질문 중이 되어 Enter를 누르지 않았습니다. 질문에 먼저 답하세요.`, true);
        this.noteReq?.("send"); try { cx.notify(); } catch {}
        this.restore(back, cx, id);
        return;
      }
      let r;
      try { r = hc(["keys", po, "enter"]); } catch { fail(cx, ""); this.restore(back, cx, id); return; }
      Promise.resolve(r).then((o) => { if (o && o.code !== 0) fail(cx, cutHead(String(o.stderr ?? "").trim(), 80)); else this.mark(id, "sent"); }).catch(() => fail(cx, "")).then(() => this.restore(back, cx, id));
    };
    try { c.timer.after(settle, press); } catch { press(c); }
  }

  // A desk line that starts with "!" goes into the PO's own prompt as the person's raw input (Claude Code's bash mode). `hc send` wraps text in <hc …> and
  // `hc keys` has no "!", so this is the unwrapped paste path (clipboard + terminal.paste + Enter, keyboard given back). Only when nothing else is in play:
  // not UI mode (no pane), no @mention or picture, one line, the PO's pane open, the PO idle (not working, not on a question) and its input box empty.
  // Otherwise nothing is sent, the text stays in the box and the reason is shown. Whether a pasted leading "!" enters bash mode is unverified in the real app.
  sendBang(c, po, p, pics) {
    const cmd = bangCommand(p.text);
    const refuse = (why, cx = c) => { this.bangBusy = false; this.say(`${why} '!' 명령은 보내지 않았고 글은 입력칸에 그대로 있습니다.`, true); try { cx.notify(); } catch {} };
    if (this.bangBusy) { this.say("앞의 '!' 명령을 확인하는 중입니다. 잠시 뒤에 다시 보내세요.", true); try { c.notify(); } catch {} return; }
    if (this.mained) { refuse("대화 화면에서는 코디네이터 터미널에 글을 그대로 붙여 넣을 수 없어(보내기는 글을 <hc …>로 감쌉니다)"); return; }
    if (p.to.length) { refuse("'!' 명령은 코디네이터에게만 보낼 수 있어(@멘션을 빼 주세요)"); return; }
    if (pics.length) { refuse("'!' 명령은 그림·파일과 함께 보낼 수 없어"); return; }
    if (!cmd) { refuse("'!' 뒤에 실행할 명령이 없어"); return; }
    if (/\n/.test(cmd)) { refuse("'!' 명령은 한 줄만 보낼 수 있어"); return; }
    const gate = this.bangGate(po);
    if (gate) { refuse(gate); return; }
    const text = composeChat(this.chat.content());
    const room = this.view().pick; // the room it is sent from: the screen read below can end after another room was picked
    this.bangBusy = true;
    this.bangCheck(c, po, refuse, (cx, clip) => {
      this.bangBusy = false;
      try {
        const res = this.deliver(po, `!${cmd}`, cx, { text: `!${cmd}`, imgs: [], to: "", tos: [], po: room, kind: "chat" });
        this.bangClipBack(cx, clip, res);
        if (res === "sent") {
          this.sentAt2 = Date.now();
          if (composeChat(this.chat.content()) === text) { this.wipe("chat", this.chat); this.menu = null; }
        }
      } catch (e) { this.say(`붙여 넣지 못했습니다: ${cutHead(String(e?.message ?? e), 160)}`, true); }
      this.noteReq?.("send"); try { cx.notify(); } catch {}
    });
  }

  // #163: UI mode, a desk line "!cmd" is run as a shell command in the PO terminal's working folder (terminal cwd, else its pane's; home when unknown, said in the
  // bubble) and the result is added to the chat as a bubble (kind "shell", kept in the same in-app chat list as the person's other lines, not in ~/.herdr-inbox).
  // Nothing goes to the PO. The run is a child process of inbox.cjs (`shell`): stdin closed, 30 s limit, output tail-cut, so the UI never waits on it.
  sendShell(c, po, p, pics, sh, room) {
    const say = (m) => { this.say(m, true); try { c.notify(); } catch {} };
    if (!room || room === PO_OTHER) { say("방을 먼저 고르세요. '!' 명령은 방(코디네이터)의 작업 폴더에서 실행합니다."); return; }
    if (sh.mode === "hint") { say("'!' 뒤에 실행할 명령을 적으세요. 예: !git status"); return; }
    if (p.to.length) { say("'!' 명령은 @멘션과 함께 쓸 수 없습니다. 멘션을 빼 주세요."); return; }
    if (pics.length) { say("'!' 명령은 그림·파일과 함께 보낼 수 없습니다."); return; }
    if (this.shellBusy) { say("앞의 '!' 명령이 아직 실행 중입니다. 끝난 뒤에 다시 보내세요."); return; }
    let cwd = "";
    try {
      cwd = this.liveTerms().find((x) => x.address === po)?.cwd || (panes() ?? []).find((x) => x.terminal === po)?.cwd || "";
    } catch {}
    this.shellBusy = true;
    this.wipe("chat", this.chat);
    this.menu = null;
    this.say(`'!' 명령을 실행하는 중입니다: ${cutHead(sh.cmd, 60)}`);
    // A "running" bubble stays in the chat until the result replaces it, so the person can see the command was accepted.
    const runId = this.record({ text: shellRunningText(sh.cmd, cwd), po: room, kind: "shell", to: "", tos: [] }, "sent");
    // #221: the caller returns right after this, so redraw here and follow to the end, or the running bubble only shows at some later redraw.
    this.sentAt2 = Date.now();
    try { c.notify(); } catch {}
    const finish = (cx, body) => {
      this.shellBusy = false;
      this.dropRun(runId);
      if (body) {
        this.record({ text: body, po: room, kind: "shell", to: "", tos: [] }, "sent");
        this.sentAt2 = Date.now();
        this.msg = null;
      } else this.say("'!' 명령을 실행하지 못했습니다.", true);
      this.noteReq?.("shell"); try { cx.notify(); } catch {}
    };
    try {
      c.spawn((cx) => (async () => {
        let body = "";
        try {
          const r = await exec("node", [HELPER(), "shell", cwd, sh.cmd], { timeout: 45000 });
          body = String(JSON.parse(r.stdout)?.text ?? "");
        } catch {}
        finish(cx, body);
      })().catch(() => finish(cx, "")));
    } catch { this.shellBusy = false; say("'!' 명령을 실행하지 못했습니다."); }
  }

  dropRun(id) {
    if (!id) return;
    try { const next = dropChat(shared(CHAT_KEY) ?? [], id); if (next) putShared(CHAT_KEY, next); } catch {}
  }

  // The checks that need no screen read: the PO's pane is open and the PO is neither working nor on a question. "" when it may go on, else the reason.
  bangGate(po) {
    let hasPane = false;
    try { hasPane = (panes() ?? []).some((x) => x.terminal === po); } catch {}
    if (!hasPane) return `코디네이터(${po})의 터미널 칸이 화면에 열려 있지 않아`;
    const term = this.liveTerms().find((x) => x.address === po);
    if (!term || isBusy(term)) return `코디네이터(${po})가 일하는 중이거나 질문 중이라`;
    return "";
  }

  // Reads the PO's screen (and the clipboard text, to give it back after the paste) and calls `go(cx, clip)` only when the PO is idle at an EMPTY input
  // box; every other outcome calls `fail(why, cx)`. The read is capped at BANG_READ_MS: a stalled `hc read` fails instead of holding the busy flag forever.
  // Used by the first send and by a bubble's resend, so both go through the same guard.
  bangCheck(c, po, fail, go) {
    const spawn = (cx) => (async () => {
      const work = Promise.all([
        Promise.resolve().then(() => hc(["read", po, "--lines", String(PROMPT_LINES)])).catch(() => null),
        this.clipText(),
      ]);
      const limit = new Promise((res) => { try { cx.timer.after(BANG_READ_MS, () => res(null)); } catch {} });
      const got = await Promise.race([work, limit]);
      if (!got) { fail(`코디네이터(${po})의 화면 읽기가 ${Math.round(BANG_READ_MS / 1000)}초 안에 끝나지 않아`, cx); return; }
      const [r, clip] = got;
      if (!(r && r.code === 0)) { fail(`코디네이터(${po})의 화면을 읽지 못해`, cx); return; }
      const inp = promptInput(String(r.stdout ?? ""));
      if (inp === null) { fail(`코디네이터(${po})의 입력창을 화면에서 찾지 못해`, cx); return; }
      if (inp !== "") { fail(`코디네이터(${po})의 입력창이 비어 있지 않아`, cx); return; }
      const t2 = this.liveTerms().find((x) => x.address === po);
      if (!t2 || isBusy(t2)) { fail(`코디네이터(${po})가 그 사이 일하거나 질문 중이 되어`, cx); return; }
      go(cx, clip);
    })().catch((e) => { try { fail(cutHead(String(e?.message ?? e), 80), cx); } catch {} });
    try { c.spawn(spawn); } catch (e) { fail(cutHead(String(e?.message ?? e), 80), c); }
  }

  // The clipboard's TEXT (null when it holds none or cannot be read: a picture is not restored). Never throws.
  async clipText() {
    try {
      const r = await exec("node", [HELPER(), "cliptext"], { timeout: 4000 });
      if (r.code !== 0) return null;
      const o = JSON.parse(r.stdout);
      return typeof o?.text === "string" && o.text !== "" ? o.text : null;
    } catch { return null; }
  }

  // After the '!' line was pasted (the paste itself runs inside deliver), the clipboard gets back what it held before. Not when the delivery is still
  // waiting for a pane ("opening": that paste needs the clipboard later) or failed.
  bangClipBack(cx, clip, res) {
    if (typeof clip !== "string" || clip === "" || (res !== "sent" && res !== "held")) return;
    try { cx.write_to_clipboard(clip); } catch {}
  }

  sendChat(c) {
    this.sentAt = Date.now();
    this.heldAt = 0;
    this.settleAt = this.sentAt;
    const th0 = this.nav?.thread || ""; // #219: view() closes a thread that is not of the room on screen (below: such a send is refused)
    const v = this.view();
    const terms = v.terms;
    if (v.tabs.find((x) => x.id === v.pick)?.off) { this.say(ROOM_OFF_HINT, true); c.notify(); return; } // #192: an off room takes no chat (its PO is gone)
    const known = terms.filter((t) => isAgentName(t?.name) && t.address).map((t) => t.name); // #226: any live leader can be named; one outside this room still goes straight to its own terminal (#278: also in "코디네이터 모름", where a named leader is the only target)
    const mt = Boolean(th0) && this.nav?.threadKind === "m"; // #226: a message's thread: the reply goes to the chip's agent ("" = the 코디네이터) and joins that thread (re)
    if (mt) this.threadAuto(v);
    const th = mt ? this.nav?.threadLead || "" : this.nav?.thread || ""; // #219: a send from an open leader thread is an "@<leader> text" line (the PO passes it on); #278: "코디네이터 모름" threads too
    if (th0 && ((!th && !mt) || !this.threadInRoom(v.pick))) { this.say("이 스레드는 지금 방의 것이 아니어서 닫혔습니다. 채널에서 다시 보내세요.", true); c.notify(); return; } // never "@<leader> ..." to another room's PO
    if (!th && !mt && this.tplSend?.(v, known, c)) return; // #224: "@<template> <task>" (no live leader of that name) starts a leader; nothing goes to the PO
    let p, cmdLine = false;
    let named = false;
    try {
      const raw = composeChat(this.chat.content()); cmdLine = Boolean(th) && threadCommand(raw);
      const own = mt ? parseMention(raw, known) : null; // #226: in a message's thread an @leader typed in the text wins over the chip
      named = Boolean(own?.to?.length);
      p = named ? own : parseMention(th ? threadSendText(th, raw) || raw : raw, known);
    } catch { p = { empty: true }; }
    const att = attachParts(this.pics);
    const pics = [...att.imgs, ...att.files]; // what goes out (a '!' line refuses any of them)
    if (p.empty && !pics.length) { this.say("보낼 글을 먼저 적어 주세요.", true); c.notify(); return; }
    if (this.picBusy) { this.say("그림·파일을 읽는 중입니다. 잠시 뒤에 다시 보내세요.", true); c.notify(); return; }
    if (p.empty) p = { text: th ? `@${th}` : "", to: th && known.includes(th) ? [th] : [], empty: false };
    p.to = p.to ?? [];
    if (th && !cmdLine && !named && !p.to.includes(th)) p = { ...p, to: [th, ...p.to] }; // #226: a reply in a thread goes to that leader's own terminal; if it is gone it is refused (never the PO)
    const tgt = chatTarget(terms, p.to, v.pick);
    if (!tgt.po) {
      this.say(tgt.why === "many" ? "한 번에 한 워커에게만 보낼 수 있습니다. 워커를 하나만 부르세요." : tgt.why === "orphan" ? `${shortName(p.to[0])} 워커가 지금 열려 있지 않습니다. 코디네이터에게는 보내지 않았습니다.`
        : v.pick && v.pick !== PO_OTHER && v.tabs.some((x) => x.id === v.pick && !x.off) ? NO_MEDIATOR // #226: a channel with no 코디네이터: nothing is sent without an @leader
        : `받을 코디네이터를 먼저 고르세요(${hubTag()}, ${NAMES.hubIdLabel}=<id> 라벨이 붙은 코디네이터 터미널만 고를 수 있습니다).`, true);
      c.notify();
      return;
    }
    const po = tgt.po;
    const sh = shellIntent(p.text);
    if (sh?.mode === "escape") p = { ...p, text: sh.text }; // "\!text": the backslash is dropped, the rest goes to the PO as a normal message (never a command)
    else if (this.mained && sh) { this.sendShell(c, po, p, pics, sh, v.pick); return; } // #163: UI mode runs "!cmd" itself
    else if (bangCommand(p.text) !== null) { this.sendBang(c, po, p, pics); return; }
    try {
      // The PO reads a picture or file from its file: each path goes in the message as a line it can open with the Read tool.
      // #322: a reply in a thread a 코디네이터 line started tells the 코디네이터 which of its lines it answers (poReplyLine); the bubble keeps the reply alone (text).
      const line = [poReplyLine(mt ? (v.roots ?? []).find((x) => x.key === th0) : null, p.text, p.to[0] ?? ""), ...att.lines].filter(Boolean).join("\n");
      const r = this.deliver(po, line, c, { text: p.text, imgs: att.imgs.map((x) => x.path), ...(att.files.length ? { files: att.files.map((x) => x.path) } : {}), to: p.to[0] ?? "", tos: p.to, po: v.pick, kind: "chat", ...(mt ? { re: th0 } : {}) });
      if (r === "sent" || r === "held" || r === "opening") { // opening: the bubble holds the text and sends it by itself once the pane opens
        this.sentAt2 = Date.now(); // the draw that shows the new bubble goes to the end once (sendFollow)
        if (th || mt) { this.tSentAt = this.sentAt2; this.tJump = true; } // #226: the open thread's list follows the send too (threadFollow)
        if (mt) this.nav = { ...this.nav, threadLead: p.to[0] ?? "", threadPin: named || this.nav?.threadPin === true }; // the next reply goes to the one just addressed
        this.wipe("chat", this.chat);
        this.pics = [];
        this.menu = null;
        // #212: a built-in command (/cost, /model ...) shows its result only in the PO terminal and may hold its keys: show that screen here. A room's own command of the same name is not one.
        if (this.mained && slashNative(p.text, (this.slashCache.get(v.pick)?.list ?? []).filter((x) => x?.src !== "builtin").map((x) => x.name))) this.tpOpen(v.pick, po, c);
      }
    } catch (e) { this.say(`붙여 넣지 못했습니다: ${cutHead(String(e?.message ?? e), 160)}`, true); }
    c.notify();
  }

  // The chat footer: the "@" menu, the input with mention chips, the send button. The room has no box while it is "코디네이터 모름" (no PO to send to).
  // to: a thread's addressee chip (#226): it takes the place of the target pill in the toolbar, and the thread's box has no head row above it.
  chatBox(t, v, to = null) {
    this.menuMoved = null; // (#219: a new draw ends the press that menuMove was keeping from moving twice)
    // #74: the box is drawn in every room (the "코디네이터 모름" room too, with a note instead of a target), at the same place in the tree with ids on
    // its parts, so a room switch, a refresh or a hint line coming and going never rebuilds the input the person is typing in.
    const none = v.pick === PO_OTHER;
    const menu = this.menu && v_flex().id("chat-menu").flex_none().p(4).gap(2).rounded(8).bg(t.popover ?? t.raised).border(1).border_color(t.border).shadow_md() // #225: a popover list above the box
      .children(this.menu.items.map((it, i) => h_flex().id(`mn-${it.id}`).h(fz(28)).px(8).gap(8).items_center().rounded(6).cursor_pointer()
        .bg(i === this.menu.sel ? t.selected : t.popover ?? t.raised).hover((x) => x.bg(t.hover))
        .on_mouse_down("left", stop).on_click((_e, c) => this.pickMenu(i, c))
        .child(svg(OWN(it.kind === "slash" ? "slash" : "at")).size(fz(13)).text_color(t.dim).flex_none())
        .child(div().text_size(fz(12.5)).font_semibold().text_color(it.id === "here" ? t.muted : it.kind === "slash" ? t.foreground : tint(t, it.id)).child(`${it.kind === "slash" ? "/" : "@"}${it.label}`))
        .child(div().flex_1().min_w(0).truncate().text_size(fz(11)).text_color(t.dim).child(it.id === "here" ? "코디네이터에게 그냥 보내기" : it.sub))));
    const ghost = v.tabs.some((x) => x.id === v.pick && x.ghost);
    const target = v.tabs.find((x) => x.id === v.pick && x.id !== PO_OTHER && !x.ghost);
    const cur = v.tabs.find((x) => x.id === v.pick);
    const off = Boolean(cur?.off); // #192: no live PO: the input is a static note (the draft stays in this.chat), the hint says how to continue
    const chip = (ctx) => div().h(ctx.line_height).px(5).rounded(5).flex().items_center().bg(t.working + "26").text_color(t.working).text_size(fz(12.5)).font_semibold()
      .child(ctx.token.label ?? ctx.token.text.trim());
    const tgt = to ?? div().id("chat-target").min_w(0).truncate().px(8).py(2).rounded(10).bg(t.hover).text_size(fz(10.5)).text_color(t.muted).child(none ? "코디네이터를 알 수 없는 방이라 여기서는 보낼 곳이 없습니다 — 왼쪽에서 방을 고르세요(쓰던 글은 그대로 있습니다)" : cur?.direct ? NO_MEDIATOR : off ? (chatTarget(v.terms, [], v.pick).po ? ROOM_OFF_HINT : ROOM_CLOSED_HINT) : target ? `${v.solo ? "받는 터미널" : "받는 코디네이터"}: ${target.label}` : ghost ? "코디네이터 터미널을 다시 찾는 중입니다 — 쓰던 글은 그대로 있습니다" : v.solo ? "받는 터미널이 없습니다 — 왼쪽에서 방을 고르세요" : "받는 코디네이터가 없습니다 — 방을 고르세요");
    const tpanel = this.termPreview(t, v, to ? this.tpThreadWhere(v) : v.pick); // #212: the PO terminal's screen end above the input (null while closed); #233: a thread's own
    if (!off) this.kbDrawn?.add(this.chat); // #233
    const tip = "고른 코디네이터 터미널에 글을 붙여 넣고 Enter까지 눌러 보냅니다(글은 클립보드를 거칩니다). Shift+Enter는 줄바꿈";
    const acts = to ? [] : this.roomActs(t, v);
    const optional = acts.length > 0;
    const stopEl = this.stopIcon(t, v);
    const dbar = none ? null : this.draftBar(t, v);
    return v_flex().id("chat-box").flex_none().px(14).pb(12).pt(6).gap(6)
      .on_key_down((e, c) => this.inputKey(e, c))
      .when(Boolean(this.menu?.items?.length), (el) => el.key_context(MENU_CTX).on_action("inbox_menu_up", (_e, c) => this.menuMove(false, c, "action")).on_action("inbox_menu_down", (_e, c) => this.menuMove(true, c, "action")))
      .when(Boolean(tpanel), (el) => el.child(tpanel))
      .when(Boolean(menu), (el) => el.child(menu))
      .when(Boolean(dbar), (el) => el.child(dbar)) // #285
      .when(holdShown(this.changedAt, this.heldAt), (el) => el.child(div().text_size(fz(11)).text_color(t.working).child("한 번 더 Enter로 보냅니다")))
      .when(optional, (el) => el.child(h_flex().id("chat-head").min_w(0).gap(8).items_center().justify_end().children(acts)))
      .when(this.pics.length > 0 || this.picBusy > 0, (el) => el.child(this.picRow(t, null)))
      .child(v_flex().id("chat-row").min_w(0).rounded(8).border(1).border_color(t.input).bg(t.background) // #225: one bordered box: the text, then a toolbar row
        .child(div().id("chat-input").min_w(0).on_mouse_down("left", stop)
          .child(off ? this.offInput(t) : Textarea.new(this.chat).token((ctx) => chip(ctx)).min_h(fz(30)).px(10).py(6).text_size(fz(12.5)).text_color(t.foreground)))
        .child(h_flex().min_w(0).px(6).pb(6).gap(2).items_center()
          .child(this.iconBtn(t, "chat-at", OWN("at"), off ? ROOM_OFF_WHY : "워커를 골라 @로 부릅니다", (c) => { if (!off) this.openMenu("@", c); }, { tier: "bar", color: off ? t.dim : t.muted }))
          .child(this.iconBtn(t, "chat-slash", OWN("slash"), off ? ROOM_OFF_WHY : "코디네이터의 / 명령을 고릅니다", (c) => { if (!off) this.openMenu("/", c); }, { tier: "bar", color: off ? t.dim : t.muted }))
          .child(this.iconBtn(t, "chat-attach", OWN("paperclip"), off ? ROOM_OFF_WHY : "그림이나 다른 파일(PDF·문서·로그 등, 20 MB까지)을 골라 붙입니다. Cmd+V로 붙여넣거나 채팅 화면 어디에든 끌어다 놓아도 됩니다. 보내면 코디네이터가 파일을 열어 봅니다", (c) => { if (!off) this.pickPics(c); }, { tier: "bar", color: off ? t.dim : t.muted }))
          .children(this.restartIcons(t, v)) // #226: Claude 새로 시작 / 코디네이터 새로 시작 beside the attach icon (in an off room too: Claude 새로 시작 brings it back)
          .when(Boolean(to), (el) => el.child(this.threadTermIcon(t, v))) // #233: 터미널 보기 of the thread's leader
          .child(h_flex().flex_1().min_w(0).pl(6).child(tgt))
          .when(Boolean(stopEl), (el) => el.child(stopEl)) // #226: 멈추기 (while the 코디네이터 works), by the send button: apart from the restart icons
          .child(div().id("chat-send").flex_none().size(fz(ICON_TIER.bar.box)).rounded(fz(ICON_TIER.bar.box) / 2).flex().items_center().justify_center().bg(off ? t.hover : t.solid).cursor_pointer().on_mouse_down("left", stop)
            .on_click((_e, c) => { if (!off) this.sendChat(c); }).tooltip(off ? ROOM_OFF_WHY : `${v.solo ? "보내기" : "코디네이터에 보내기"} — ${tip}`)
            .child(svg(OWN("send")).size(fz(ICON_TIER.bar.size - 2)).text_color(off ? t.dim : t.solid_foreground).flex_none()))));
  }

  // #192: the input of an off room: a dim box in the place of the textarea (not typeable; the draft is kept in this.chat).
  offInput(t) {
    return div().id("chat-off").min_h(fz(30)).px(10).py(6).rounded(8).bg(t.raised).flex().items_center().text_size(fz(12)).text_color(t.dim).child("꺼져 있어 보낼 수 없습니다");
  }

  poHint(t, v = null) {
    if (v?.solo) {
      const on = Boolean(this.data?.soloOn);
      const box = v_flex().id("po-hint").flex_none().min_w(0).px(this.compact ? 10 : 14).pb(6).gap(6);
      if (on) return box.child(div().min_w(0).text_size(fz(11)).text_color(t.muted).child("아직 기록된 Claude 터미널 대화가 없습니다. 터미널에서 프롬프트를 보내면 여기에 방으로 나타납니다(이미 열려 있던 터미널은 다시 시작해야 기록됩니다)."));
      return box
        .child(div().min_w(0).text_size(fz(11)).text_color(t.muted).child("혼자 모드가 꺼져 있어 Claude 터미널 대화를 기록하지 않습니다."))
        .when(!this.soloAsk, (el) => el.child(h_flex().child(this.button(t, "solo-ask", "혼자 모드 켜기", (c) => { this.soloAsk = true; try { c.notify(); } catch {} }, { tip: "터미널의 Claude 대화를 이 컴퓨터에 기록해 방으로 보여 줍니다" }))))
        .when(this.soloAsk, (el) => el
          .child(div().min_w(0).text_size(fz(11.5)).text_color(t.foreground).child("모든 Claude 터미널의 프롬프트가 이 컴퓨터에 저장됩니다. 켤까요?"))
          .child(h_flex().gap(6).items_center()
            .child(this.button(t, "solo-go", "켜기", (c) => this.soloEnable(c), { primary: true, tip: "혼자 모드 기록 표시를 켭니다(install.cjs hook --solo 와 같은 표시)" }))
            .child(this.button(t, "solo-no", "취소", (c) => { this.soloAsk = false; try { c.notify(); } catch {} }))));
    }
    return div().id("po-hint").flex_none().px(this.compact ? 10 : 14).pb(6).text_size(fz(11)).text_color(t.muted)
      .child(NAMES.preset === "coordinator" ? "켜진 코디네이터가 없습니다. 왼쪽 + 새 스페이스로 저장소 폴더를 열거나, 저장소 폴더의 터미널에서 /coordinator를 실행하면 그 저장소의 방이 생깁니다." : `코디네이터 터미널에 ${hubTag()}, ${NAMES.hubIdLabel}=<id> 라벨을 달면 채널별로 나뉩니다. 지금은 코디네이터가 없어 채팅을 보낼 수 없습니다.`);
  }

  // #69: the "working" dot of a room: a small accent dot, always in the layout (clear when idle) so the name does not move when it comes and goes.
  roomDot(t, x) {
    const d = div().flex_none().size(6).rounded(3);
    return x.working ? d.bg(t.working).tooltip("작업 중") : d;
  }

  // #119: the remote mark of a room, in the accent colour with the "원격 연결 켜짐" tip: null unless the room's PO has remote on (an unknown or never-checked state is off).
  // Text, not a dot, so it is not mistaken for #69's "working" dot. Every room view takes it from here (the wide list shows it as "코디네이터 · 원격", the narrow ones as "원격").
  roomRemote(t, x, text) {
    return x.remote ? div().flex_none().text_size(fz(10)).text_color(t.working).tooltip("원격 연결 켜짐").child(text) : null;
  }

  // The small line under a room's name in the wide room list: "코디네이터", and "코디네이터 · 원격" while its PO has remote on.
  roomSub(t, x) {
    if (x.id === PO_OTHER) return div().min_w(0).truncate().text_size(fz(10)).text_color(t.dim).child("채팅 없음");
    if (x.solo) return this.roomRemote(t, x, "터미널 · 원격") ?? div().min_w(0).truncate().text_size(fz(10)).text_color(t.dim).child("터미널");
    return this.roomRemote(t, x, "코디네이터 · 원격") ?? div().min_w(0).truncate().text_size(fz(10)).text_color(t.dim).child("코디네이터");
  }

  // The count badges of a room: unread (green) and waiting leaders (red).
  roomBadges(t, x) {
    return [
      x.off ? div().flex_none().px(5).h(fz(15)).rounded(8).bg(t.dim + "26").flex().items_center().text_size(fz(10)).text_color(t.dim).tooltip("코디네이터가 꺼져 있습니다(대화 기록만 남아 있습니다)").child("꺼짐") : null,
      x.blocked ? div().flex_none().px(5).h(fz(15)).rounded(8).bg(t.blocked + "26").flex().items_center().text_size(fz(10)).font_semibold().text_color(t.blocked).child("질문") : null,
      x.unread > 0 ? div().flex_none().px(5).h(fz(15)).rounded(8).bg(t.working).flex().items_center().text_size(fz(10)).font_semibold().text_color(t.chrome).child(String(x.unread)) : null,
      x.n > 0 ? div().flex_none().px(5).h(fz(15)).rounded(8).bg(t.blocked + "26").flex().items_center().text_size(fz(10)).text_color(t.blocked).child(String(x.n)) : null,
    ].filter(Boolean);
  }

  // #192: the rooms to draw: the live ones, then (when any is archived) the "보관함" bar and, while it is open (or the picked room is inside), the archived ones.
  roomRows(v) {
    const live = v.tabs.filter((x) => !x.archived), kept = v.tabs.filter((x) => x.archived);
    if (!kept.length) return live;
    const open = this.archOpen || kept.some((x) => x.id === v.pick);
    return [...live, { bar: true, n: kept.length, open }, ...(open ? kept : [])];
  }
  // #192: the "보관함 n" bar of the room list; a click opens or closes the archived rooms below it. mode: chip (the strip), slim (the dock), row (the wide list).
  archiveBar(t, x, mode) {
    const mark = x.open ? "▾" : "▸";
    const el = h_flex().id("po-archive").flex_none().items_center().justify_center().gap(4).cursor_pointer().on_mouse_down("left", stop).hover((s) => s.bg(t.hover))
      .on_click((_e, c) => { this.archOpen = !this.archOpen; c.notify(); }).tooltip("보관한 방과 나간 세션 — 눌러서 열고 닫습니다. 방을 열면 '꺼내기'로, 나간 세션은 눌러서 되돌릴 수 있습니다");
    const text = mode === "slim" ? div().text_size(fz(9.5)).text_color(t.dim).child(`${mark}${x.n}`)
      : mode === "row" ? h_flex().gap(8).items_center().child(svg(OWN("archive")).size(fz(15)).text_color(t.dim).flex_none()).child(div().text_size(fz(12)).text_color(t.muted).child(`보관함 ${x.n}`)).child(svg(ICON(x.open ? "chevron-down" : "chevron-right")).size(fz(12)).text_color(t.dim).flex_none())
      : div().text_size(fz(10.5)).text_color(t.dim).child(`${mark} 보관함 ${x.n}`);
    return mode === "chip" ? el.h(fz(24)).px(9).rounded(12).border(1).border_color(t.border).child(text) : mode === "slim" ? el.py(5).rounded(8).child(text) : el.h(fz(28)).px(8).rounded(8).justify_start().child(text);
  }

  // The room strip (the dock, and the window when narrow): one chip per room — the live POs by project, and "코디네이터 모름" while something belongs to none.
  picker(t, v) {
    if (!v.tabs.some((x) => x.id !== PO_OTHER)) return this.poHint(t, v);
    return h_flex().id("po-picker").flex_none().px(this.compact ? 10 : 14).pb(6).gap(5).flex_wrap().items_center()
      .child(div().flex_none().text_size(fz(10.5)).font_semibold().text_color(t.dim).child(v.solo ? "터미널" : "코디네이터"))
      .children(this.roomRows(v).map((x) => {
        if (x.bar) return this.archiveBar(t, x, "chip");
        const on = x.id === v.pick;
        return h_flex().id(`po-${x.id}`).h(fz(24)).px(9).gap(5).items_center().rounded(12).cursor_pointer().on_mouse_down("left", stop)
          .bg(on ? t.selected : t.raised).border(1).border_color(on ? t.foreground + "40" : t.border)
          .hover((s) => s.bg(on ? t.selected : t.hover)).on_click((_e, c) => this.pickPo(x.id, c)).when(Boolean(x.off), (s) => s.opacity(0.6))
          .tooltip(x.id === PO_OTHER ? OTHER_TIP : `po=${x.id}${x.title ? ` · 세션: ${x.title}` : ""}`)
          .child(div().max_w(150).truncate().text_size(fz(11.5)).font_semibold().text_color(on ? t.foreground : t.muted).child(x.label))
          .child(this.roomDot(t, x))
          .children([this.roomRemote(t, x, "원격"), ...this.roomBadges(t, x)].filter(Boolean));
      }));
  }

  // The dock's room column: one slim cell per room — the initial circle with its badges under it. The project is the tooltip.
  slimRooms(t, v) {
    return v_flex().id("po-rooms").flex_none().w(SLIM_W).h_full().min_h(0).py(6).px(4).gap(3).border_r(1).border_color(t.border).overflow_y_scrollbar()
      .when(NEW_SPACE_OK(), (el) => el.child(this.newSpaceButton(t, true)))
      .children(this.roomRows(v).map((x) => {
        if (x.bar) return this.archiveBar(t, x, "slim");
        const on = x.id === v.pick;
        const color = x.id === PO_OTHER || x.off ? t.dim : tint(t, x.id);
        const badges = [this.roomRemote(t, x, "원격"), ...this.roomBadges(t, x)].filter(Boolean);
        return v_flex().id(`po-${x.id}`).flex_none().items_center().py(5).gap(3).rounded(8).cursor_pointer().on_mouse_down("left", stop)
          .bg(on ? t.selected : t.chrome).hover((s) => s.bg(on ? t.selected : t.hover)).on_click((_e, c) => this.pickPo(x.id, c)).when(Boolean(x.off), (s) => s.opacity(0.6))
          .tooltip(x.id === PO_OTHER ? OTHER_TIP : `${x.label} · po=${x.id}${x.title ? ` · 세션: ${x.title}` : ""}`)
          .child(this.circle(t, color, x.id === PO_OTHER ? "?" : initial(x.label)))
          .child(h_flex().w(SLIM_W - 10).gap(3).items_center().justify_center()
            .child(div().min_w(0).truncate().text_center().text_size(fz(9.5)).text_color(on ? t.foreground : t.dim).child(x.label))
            .child(this.roomDot(t, x)))
          .when(badges.length > 0, (el) => el.child(h_flex().gap(3).items_center().children(badges)));
      }));
  }

  // "새 스페이스": 폴더 선택창(macOS) -> 그 이름의 새 스페이스에서 PO를 띄운다. 취소하면 아무 일도 하지 않는다. 선택창이 떠 있는 동안 다시 눌러도 하나만 뜬다.
  async newSpace() {
    if (this.pickingSpace) return;
    this.pickingSpace = true;
    try {
      const launch = await this.coordLaunch();
      const args = newSpaceArgs(await exec("osascript", PICK_FOLDER, { timeout: 600000 }), await this.medLine(launch?.kind), hubWord(), launch);
      if (args) run("space.new", launch && launch.kind !== "claude" ? withAccount(args, await this.kindDirFor(launch.kind, args.folder), ACCOUNT_ENV[launch.kind]) : withAccount(args, await this.acctDirFor(args.folder)));
    } catch (e) { this.diag(`new space failed: ${cutHead(String(e?.message ?? e), 160)}`); }
    finally { this.pickingSpace = false; }
  }

  // #192: "새 세션 시작" of a closed off room: the same space.new as newSpace, in the room's last folder when known (else the picker). One at a time, like newSpace.
  async reopenSpace(room) {
    if (this.pickingSpace) return;
    this.pickingSpace = true;
    try {
      const launch = await this.coordLaunch(this.roomCh(room));
      const args = reopenSpaceArgs(this.roomFolders.get(room), await this.medLine(launch?.kind), hubWord(), launch) ?? newSpaceArgs(await exec("osascript", PICK_FOLDER, { timeout: 600000 }), await this.medLine(launch?.kind), hubWord(), launch);
      if (args) run("space.new", launch && launch.kind !== "claude" ? withAccount(args, await this.kindDirFor(launch.kind, args.folder), ACCOUNT_ENV[launch.kind]) : withAccount(args, await this.acctDirFor(args.folder)));
    } catch (e) { this.diag(`reopen space failed: ${cutHead(String(e?.message ?? e), 160)}`); }
    finally { this.pickingSpace = false; }
  }

  // The button at the top of the room list (macOS only: the folder picker is osascript). `slim` = the dock's round cell.
  newSpaceButton(t, slim) {
    const el = h_flex().id("po-new-space").flex_none().items_center().justify_center().rounded(8).cursor_pointer().on_mouse_down("left", stop)
      .border(1).border_color(t.border).hover((s) => s.bg(t.hover)).on_click(() => { this.newSpace(); })
      .tooltip("저장소 폴더를 골라 새 스페이스를 열고 코디네이터를 시작합니다");
    return slim
      ? el.h(fz(28)).child(div().text_size(fz(14)).text_color(t.dim).child("+"))
      : el.h(fz(34)).px(8).gap(6).child(div().text_size(fz(12.5)).font_semibold().text_color(t.muted).child("+ 새 스페이스"));
  }

  // The room list (the wide window): one row per room — a colored initial circle, the project, its badges.
  roomList(t, v) {
    return v_flex().id("po-rooms").flex_none().w(this.roomWidthNow()).h_full().min_h(0).p(6).gap(3).border_r(1).border_color(t.border).overflow_y_scrollbar()
      .when(NEW_SPACE_OK(), (el) => el.child(this.newSpaceButton(t, false)))
      .children(this.roomRows(v).map((x) => {
        if (x.bar) return this.archiveBar(t, x, "row");
        const on = x.id === v.pick;
        const color = x.id === PO_OTHER || x.off ? t.dim : tint(t, x.id);
        return h_flex().id(`po-${x.id}`).flex_none().h(fz(44)).px(8).gap(8).items_center().rounded(8).cursor_pointer().on_mouse_down("left", stop)
          .bg(on ? t.selected : t.chrome).hover((s) => s.bg(on ? t.selected : t.hover)).on_click((_e, c) => this.pickPo(x.id, c)).when(Boolean(x.off), (s) => s.opacity(0.6))
          .tooltip(x.id === PO_OTHER ? OTHER_TIP : `${x.label} · po=${x.id}${x.title ? ` · 세션: ${x.title}` : ""}`)
          .child(this.circle(t, color, x.id === PO_OTHER ? "?" : initial(x.label)))
          .child(v_flex().flex_1().min_w(0)
            .child(div().min_w(0).truncate().text_size(fz(12.5)).font_semibold().text_color(on ? t.foreground : t.muted).child(x.label))
            .child(this.roomSub(t, x)))
          .child(this.roomDot(t, x))
          .children(this.roomBadges(t, x));
      }));
  }

  // ---- #219: the UI mode's navigation. A sidebar (Inbox, Agents, Channels) beside one body: a channel's room, the Agents panel or the Inbox view (this.nav).
  // The live (non-remote) spaces [{id, name}]; null when the host list cannot be read (then no channel is called disconnected).
  liveSpaces() {
    try { return (spacesNow() ?? []).filter((s) => !s.machine).map((s) => ({ id: String(s.id), name: String(s.name ?? s.id), folder: String(s.folder ?? ""), busy: spaceBusy(s) })); } catch { return null; } // #362: folder and busy for the phone's 폴더 바꾸기
  }
  // The ids of every space the host lists (remote machines' too), for the "스페이스 연결 안 됨" mark; null when the list cannot be read, or when the channel's PO runs
  // on another machine (its space cannot be checked here, so it is never called missing).
  spaceIds(ch, terms) {
    const remote = ch?.po && drawMemo(DRAW.remote, terms, () => new Set((terms ?? []).filter((t) => String(t.address ?? "").includes("/")).map((t) => poId(t)).filter(Boolean))).has(ch.po); // #255: once per draw, not per channel row
    if (remote) return null;
    try { const all = spacesNow(); return all ? all.map((s) => String(s.id)) : null; } catch { return null; }
  }
  // #219: is the open thread's room the room on screen (the same compare view() makes)?
  threadInRoom(pick) {
    return (this.nav?.threadRoom ?? "") === pick;
  }
  // The channels of the file (deleted ones left out, one per po).
  chans(terms) {
    const m = this.chansMemo;
    if (m && m.ch === this.data?.channels && m.lead === this.data?.leaders && m.terms === terms) { setChannelRooms(m.base); return m.out; } // same inputs as the last call: one frame calls this many times
    // A channel whose space is gone follows the live space its running hub terminal is in (herdr.space label), so a re-made space reconnects by itself.
    const liveSp = (() => { try { const a = spacesNow(); return a ? new Set(a.map((x) => String(x.id))) : null; } catch { return null; } })();
    const base = dedupeChannels(liveChannels(cleanChannels(this.data?.channels))).map((c) => {
      if (!liveSp || !c.po || (c.space && liveSp.has(c.space))) return c;
      const sp = poSpaceId(terms, c.po);
      return sp && liveSp.has(sp) ? { ...c, space: sp } : c;
    });
    setChannelRooms(base); // #226: a leader's `channel` label / report names its channel's room (set before any owner is computed)
    const out = directChannels(base, terms, this.data?.leaders); // #226: a channel with no PO but live leaders is a room of its own (direct mode)
    this.chansMemo = { ch: this.data?.channels, lead: this.data?.leaders, terms, base, out };
    return out;
  }
  // The channels on screen (the file's, plus a plain row for each live room not in the file yet) and the selected one.
  chCur(v) {
    const m = this.chcMemo; // #280: called ~5 times per draw with the same view `v` and nav: the rows/selection are plain data (never elements), so one draw computes them once
    if (m && m.v === v && m.ch === this.data?.channels && m.channel === this.nav.channel && m.section === this.nav.section) return m.out;
    const out = this.chCur1(v);
    this.chcMemo = { v, ch: this.data?.channels, channel: this.nav.channel, section: this.nav.section, out };
    return out;
  }
  chCur1(v) {
    const gone = deletedRooms(cleanChannels(this.data?.channels)); // a deleted channel's room stays hidden, even when its PO runs again
    const rows = channelRows(this.chans(v.terms), v.tabs, gone);
    let sel = selectedChannel(rows, this.nav.channel, v.pick);
    const shelf = this.chans(v.terms).find((c) => c.archived && !c.po && c.id === this.nav.channel); // a channel with no PO opened from the 보관함 has no row of its own
    if (shelf && this.nav.section === "channel") sel = shelf;
    // #287: a channel whose po has no room at all (its mediator never came up, or its terminal was renamed away) stays on screen with its own empty state (코디네이터 켜기)
    const nav = rows.find((c) => c.id === this.nav.channel);
    if (this.nav.section === "channel" && this.roomless(v, nav)) sel = nav;
    const kept = v.tabs.find((x) => x.archived && x.id === v.pick); // an archived room opened from the 보관함 bar has no channel row of its own
    if (kept && sel?.po !== v.pick) sel = { id: kept.id, name: kept.label, space: null, po: kept.id, created: "", virtual: true };
    return { rows, sel };
  }
  // Does the body show the room column that full() builds (the room timeline and the chat box)? Not in the Agents / Inbox views, with an open thread (when it can be
  // drawn), or in a channel that has no PO.
  mainNeedsRoom(v) {
    if (!this.mained) return true;
    if (this.nav.section !== "channel") return false;
    const sel = this.chCur(v).sel;
    if (this.nav.thread && typeof this.threadView === "function") return this.threadBeside() && Boolean(sel?.po) && !this.roomless(v, sel); // #225: beside the thread pane the room column is still built
    return !sel || (Boolean(sel.po) && !this.roomless(v, sel));
  }
  // #287: a real channel with a po that has no room (no live PO, no history, not held as a ghost): it shows its empty state, not another channel's room.
  roomless(v, ch) { return Boolean(ch?.po) && !ch.virtual && !(v?.tabs ?? []).some((x) => x.id === ch.po); }
  // #287: the channel's po has a running mediator (its room is live, not off and not a ghost).
  medLive(v, ch) { return Boolean(ch?.po) && (v?.tabs ?? []).some((x) => x.id === ch.po && !x.off && !x.ghost); }
  // #225: an open channel thread is a pane at the right of the timeline (wide window), else it replaces the timeline as before. Not in the Inbox / Agents views.
  threadBeside() { return Boolean(this.nav?.thread) && this.nav.section === "channel" && Boolean(this.mained) && this.inboxWide(); }
  // The body of a channel: an open thread (the thread view of the thread work), else the room's timeline and chat box (built by full()), else the empty state of a channel with no PO.
  channelBody(t, v, cx) {
    this.drawCx = cx; // channelEmpty's question panel reads the screen with this draw's cx
    if (this.nav.thread && typeof this.threadView === "function") {
      const sel0 = this.chCur(v).sel;
      this.step("b-sel"); // #313: finer checkpoints in the shell span (names only)
      if (this.threadBeside() && sel0?.po && !this.roomless(v, sel0) && this.roomCol) {
        const rp = this.shellPanel(t, "room-panel", this.roomCol);
        this.step("b-rpanel");
        const grip = this.threadGrip(t); // #226: drag the pane's left edge to resize it (the grip is also the gap between the two panels)
        const tv = this.threadView(t, v, cx);
        this.step("b-thread");
        return h_flex().id("nav-body").flex_1().min_w(0).min_h(0).h_full()
          .child(rp)
          .child(grip)
          .child(this.shellPanel(t, "thread-pane", tv, this.threadWidthNow()));
      }
      const tv = this.threadView(t, v, cx);
      this.step("b-thread");
      return this.shellPanel(t, "channel-panel", tv);
    }
    const sel = this.chCur(v).sel;
    this.step("b-sel");
    if (sel && (!sel.po || this.roomless(v, sel))) return this.shellPanel(t, "channel-panel", this.channelEmpty(t, sel, v));
    if (this.thList && this.mained && this.inboxWide() && this.roomCol) {
      const rp = this.shellPanel(t, "room-panel", this.roomCol);
      return h_flex().id("nav-body").flex_1().min_w(0).min_h(0).h_full()
        .child(rp)
        .child(this.threadGrip(t))
        .child(this.shellPanel(t, "thread-list-pane", this.threadListPanel(t, v), this.threadWidthNow()));
    }
    const out = this.shellPanel(t, "channel-panel", this.roomCol ?? this.channelEmpty(t, sel, v));
    this.step("b-panel");
    return out;
  }
  // #226: a rounded panel of the UI mode (sidebar, channel, thread pane) over the tinted window (t.shell). `inner` is handed over last, so the
  // panel is complete before it takes its child (gpui elements are single-use). `w`: a fixed width (the thread pane), else it fills the row.
  shellPanel(t, id, inner, w = null) {
    const p = v_flex().id(id).min_w(0).min_h(0).h_full().rounded(PANEL_R).bg(t.chrome).overflow_hidden();
    return (w == null ? p.flex_1() : p.flex_none().w(w)).child(inner);
  }
  // #225: the head of a channel's timeline: a "#" tile, "# name 채널의 시작입니다" and the description.
  channelStart(t, ch) {
    return v_flex().id("ch-start").flex_none().px(14).pt(20).pb(8).gap(6)
      .child(div().flex_none().size(fz(40)).rounded(8).bg(t.hover).flex().items_center().justify_center().text_size(fz(20)).font_semibold().text_color(t.muted).child("#"))
      .child(div().min_w(0).text_size(fz(16)).font_semibold().text_color(t.foreground).child(`# ${ch.name} 채널의 시작입니다`))
      .when(Boolean(ch.desc), (el) => el.child(div().min_w(0).text_size(fz(12)).text_color(t.muted).child(ch.desc)));
  }
  // A channel with no PO (or #287: with a po whose mediator is not running and has no room): its timeline is empty and there is no input (nothing could receive a line).
  channelEmpty(t, ch, v) {
    const cx = this.drawCx ?? null;
    const space = ch?.space ? (this.liveSpaces() ?? []).find((s) => s.id === ch.space) : null;
    const gone = spaceMissing(ch, this.spaceIds(ch, this.liveTerms()));
    // #287: the 코디네이터 켜기 button (a channel with no PO, or one whose PO is not running, that is not archived or deleted); built whole here, before .child() hands it to
    // its parent (gpui elements are single-use).
    const running = Boolean(ch && this.med.has(ch.id));
    const off = Boolean(ch?.po) && !this.medLive(v, ch);
    const medWhy = ch ? mediatorBlock({ ch, running, cwd: this.medCwd(ch), live: !off }) : "";
    const medBtn = ch && (!ch.po || off) && !ch.virtual && !ch.archived && !ch.deleted
      ? (running ? this.button(t, "ch-med-on", "코디네이터를 켜는 중…", () => {}, { disabled: medWhy })
        : this.button(t, "ch-med-on", "코디네이터 켜기", (c) => this.medRun(ch, c), { primary: !medWhy, disabled: medWhy || "", tip: off ? `이 채널의 스페이스 폴더에서 코디네이터를 같은 이름(${ch.po})으로 다시 켜고 이 채널에 연결합니다` : "이 채널의 스페이스 폴더에서 새 코디네이터를 켜고 이 채널에 연결합니다(CLI는 채널 편집의 에이전트 CLI, 없으면 기본값)" }))
      : null;
    return v_flex().id("nav-body").flex_1().min_w(0).min_h(0).h_full()
      .child(h_flex().flex_none().h(fz(44)).px(16).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().min_w(0).truncate().text_size(fz(13)).font_semibold().text_color(t.foreground).child(ch ? `# ${ch.name}` : "채널"))
        .child(div().flex_none().text_size(fz(10.5)).text_color(t.dim).child(space ? `스페이스 ${space.name}` : ch?.space ? "" : "스페이스 없음"))
        .when(gone || (Boolean(ch) && !ch.space && !ch.virtual), (el) => el.child(div().id("ch-space-fix").cursor_pointer().tooltip("눌러서 이 채널에 스페이스를 연결합니다").on_click((_e, c) => this.openChEdit(ch, c)).child(this.tag(t, gone ? "스페이스 연결 안 됨 · 연결하기" : "스페이스 연결하기", "dim"))))
        .when(Boolean(ch?.archived), (el) => el.child(this.tag(t, "보관함", "dim")))
        .when(Boolean(ch), (el) => el.child(div().flex_1().min_w(0)).child(this.button(t, "ch-edit", "편집", (c) => this.openChEdit(ch, c), { tip: "채널 이름·설명·스페이스와 이 채널의 에이전트 CLI를 고칩니다" })))
        .when(Boolean(ch?.archived), (el) => el.child(this.button(t, "ch-restore", "꺼내기", (c) => this.chArchive(ch, false, c), { tip: "보관함에서 꺼내 채널 목록으로 되돌립니다" }))))
      .when(Boolean(ch?.desc), (el) => el.child(div().flex_none().px(14).py(6).text_size(fz(11.5)).text_color(t.muted).border_b(1).border_color(t.border).child(ch.desc)))
      .child(v_flex().flex_1().min_h(0).p(14).gap(6).items_start()
        .children([ch && cx && this.medAsk?.ch === ch.id ? this.medPrompt(t, v, cx) : null].filter(Boolean)) // a question the new coordinator asks while it starts (folder trust, first run): its keys here
        .child(div().text_size(fz(12)).text_color(t.muted).child(!ch ? "채널이 없습니다." : off ? "이 채널의 코디네이터가 꺼져 있습니다." : "이 채널에는 아직 연결된 코디네이터가 없습니다."))
        .child(div().text_size(fz(11)).text_color(t.dim).child(off ? "코디네이터가 켜지면 대화와 에이전트의 보고가 여기에 나타납니다. 지금은 대화를 보낼 수 없어 입력칸도 없습니다." : "코디네이터가 연결되면 대화와 에이전트의 보고가 여기에 나타납니다. 지금은 대화를 보낼 수 없어 입력칸도 없습니다."))
        .when(Boolean(medBtn), (el) => el.child(medBtn))
        .when(Boolean(medBtn) && Boolean(medWhy) && !running, (el) => el.child(div().text_size(fz(11)).text_color(t.blocked).child(medWhy))));
  }
  navSection(section, c) {
    this.nav = { ...this.nav, section, thread: null };
    this.menu = null;
    c.notify();
  }
  // A click on a channel row: select it and (when it has a PO) make that PO the room on screen.
  openChannel(ch, c) {
    this.nav = { section: "channel", channel: ch.id, thread: null };
    if (ch.po) this.pickPo(ch.po, c); else { this.menu = null; c.notify(); }
  }
  // A click on an Inbox row (one leader thread of one channel): the Inbox stays the section and the thread opens in its right pane; the channel's PO becomes the room
  // on screen, so the thread's data, input and send path are the channel thread's own.
  openInboxItem(r, c) {
    const ch = this.chCur(this.view()).rows.find((x) => x.id === r.channel);
    this.nav = { section: "inbox", channel: r.channel, thread: r.lead, threadRoom: ch?.po ?? null };
    this.tSince = { id: `t:${r.lead}`, ms: r.unread > 0 ? Number(r.since) || 0 : 0 }; // #324: the "새 메시지" line, as openThread keeps it
    this.tJumpOn = false;
    if (ch?.po) this.pickPo(ch.po, c); else c.notify();
  }
  // The pills of the sidebar rows: the unread count (green) and the waiting leaders (red), the same pills as a room's.
  navPill(t, text, color) {
    return div().flex_none().px(6).h(fz(16)).rounded(8).bg(color + "26").flex().items_center().text_size(fz(10)).font_semibold().text_color(color).child(text);
  }
  navRow(t, o) {
    return h_flex().id(o.id).flex_none().h(fz(o.sub ? 42 : 32)).px(8).gap(8).items_center().rounded(6).cursor_pointer().on_mouse_down("left", stop)
      .bg(o.on ? t.selected : t.chrome).hover((s) => s.bg(o.on ? t.selected : t.hover)).on_click((_e, c) => o.click(c)).when(Boolean(o.faded), (s) => s.opacity(0.6))
      .when(Boolean(o.menu), (s) => s.on_mouse_down("right", (_e, c) => { c.stop_propagation(); o.menu(c); }))
      .when(Boolean(o.tip) && !this.lite, (s) => s.tooltip(o.tip)) // #280: no tooltips in a lite draw
      .when(Boolean(o.icon), (s) => s.child(svg(o.icon).size(fz(15)).text_color(o.on ? t.foreground : t.dim).flex_none()))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().min_w(0).truncate().text_size(fz(12.5)).when(Boolean(o.on), (d) => d.font_semibold()).text_color(o.on ? t.foreground : t.muted).child(o.title))
        .when(Boolean(o.sub), (s) => s.child(o.sub)))
      .children(o.badges ?? []);
  }
  navCell(t, o) {
    return v_flex().id(o.id).flex_none().items_center().py(5).gap(3).rounded(8).cursor_pointer().on_mouse_down("left", stop)
      .bg(o.on ? t.selected : t.chrome).hover((s) => s.bg(o.on ? t.selected : t.hover)).on_click((_e, c) => o.click(c)).when(Boolean(o.faded), (s) => s.opacity(0.6))
      .when(Boolean(o.menu), (s) => s.on_mouse_down("right", (_e, c) => { c.stop_propagation(); o.menu(c); }))
      .when(!this.lite, (s) => s.tooltip(o.tip)) // #280
      .child(o.icon ? svg(o.icon).size(fz(18)).text_color(o.on ? t.foreground : t.dim).flex_none() : this.circle(t, o.color, o.letter))
      .child(div().w(SLIM_W - 10).min_w(0).truncate().text_center().text_size(fz(9.5)).text_color(o.on ? t.foreground : t.dim).child(o.title))
      .when((o.badges ?? []).length > 0, (s) => s.child(h_flex().gap(3).items_center().children(o.badges)));
  }
  // What each row of the sidebar shows, from the room of its PO.
  navFacts(v) {
    const { rows, sel } = this.chCur(v);
    const chans = rows.map((c) => ({ c, st: channelStat(c, v.tabs), gone: spaceMissing(c, this.spaceIds(c, v.terms)) }));
    const total = chans.reduce((a, x) => ({ unread: a.unread + x.st.unread, n: a.n + x.st.n }), { unread: 0, n: 0 });
    const agents = sel ? channelLeaders(sel, v.terms, this.data?.leaders, namesMemo(), v.inb?.mineIn) : [];
    const kept = keptRooms(v.tabs, cleanChannels(this.data?.channels));
    const keptCh = this.chans(v.terms).filter((c) => c.archived && !c.po); // #219: channels with no PO put in the 보관함 (their row is the same as a kept room's)
    const left = (Array.isArray(this.data?.left) ? this.data.left : []).slice(0, LEFT_SHOWN); // #421 the sessions left (or archived after a quiet week), newest first
    const nKept = kept.length + keptCh.length + left.length;
    const inbox = this.inboxThreads(v); // #219: the 받은함 pill counts only what its rows show (a finished thread's unread stays on its channel)
    return { rows, sel, chans, total, inbox, agents, kept, keptCh, left, nKept, archOpen: nKept > 0 && (this.archOpen || kept.some((x) => x.id === v.pick) || keptCh.some((c) => c.id === sel?.id)) };
  }
  // The channel rows, under a small header per Claude account when there are two or more accounts (acctGroups), else as they are.
  chGrouped(t, v, list, row) {
    const groups = acctGroups(list, (x) => this.chAcct(x.c, v.terms), this.usageSegs);
    if (!groups) return list.map(row);
    return groups.flatMap((g, i) => [
      h_flex().id(`ch-acct-${i}`).flex_none().h(fz(22)).px(10).mt(4).gap(5).items_center().tooltip(`이 채널들의 코디네이터가 쓰는 Claude 계정: ${g.label}`)
        .child(svg(OWN("user")).size(fz(11)).text_color(t.dim).flex_none())
        .child(div().flex_none().text_size(fz(10.5)).font_semibold().text_color(t.dim).child(g.label))
        .children([(this.usageSegs ?? []).find((x) => x.label === g.label)?.account].filter(Boolean).map((m) => div().min_w(0).truncate().text_size(fz(10)).text_color(t.dim).child(`· ${m}`))),
      ...g.rows.map(row),
    ]);
  }
  navBadges(t, st) { return this.roomBadges(t, st); }
  // #257: the channel row's remote mark: the same accent text as a room's "원격" (roomRemote), after the badges, at the row's right end (#268); none unless its PO has remote on.
  navRemote(t, st) { return st.remote ? [div().flex_none().text_size(fz(10)).text_color(t.working).tooltip("원격 연결 켜짐").child("원격")] : []; }
  // The sidebar's title row (the main screen has no top bar: its title, the waiting count, refresh and "터미널 모드" live here). `slim` = icons only.
  navTitle(t, v, slim) {
    const waiting = v.tabs.reduce((n, x) => n + x.n, 0);
    const refresh = this.iconBtn(t, "inbox-refresh", this.busy ? ICON("spinner") : OWN("refresh"), "새로고침", (c) => { this.gen++; this.busy = false; this.remoteRestore(c, true); this.load(c); });
    const term = this.iconBtn(t, "inbox-terminal-mode", OWN("terminal"), "터미널 모드: 터미널 화면으로 돌아갑니다. 터미널은 꺼지지 않고 그대로 있습니다", (c) => { this.toTerminalMode(); c.notify(); });
    return slim
      ? v_flex().flex_none().items_center().gap(2).pb(4).child(refresh).child(term)
      : h_flex().flex_none().h(fz(36)).px(6).gap(2).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(fz(14)).font_semibold().text_color(t.foreground).child("대화"))
        .when(waiting > 0, (el) => el.child(this.tag(t, `대기 ${waiting}`, "blocked")))
        .child(refresh).child(term);
  }
  // The wide sidebar: 받은함, 에이전트, then the channels under their "+" header.
  navRail(t, v) {
    const f = this.navFacts(v), sec = this.nav.section;
    const waitN = f.agents.filter((a) => a.waiting).length;
    const chanRow = (c, st, gone, extra = {}) => {
      const on = sec === "channel" && f.sel?.id === c.id, mu = this.muted("channel", c.id);
      return this.navRow(t, {
        id: `ch-${c.id}`, on, faded: st.off || mu, icon: OWN("hash"), title: c.name, click: (cx) => this.openChannel(c, cx), badges: [...(mu ? [this.muteMark(t)] : []), ...this.navDraft(t, c), ...this.navBadges(t, st), ...this.navRemote(t, st)], ...extra,
        sub: gone ? div().id(`ch-space-fix-${c.id}`).cursor_pointer().tooltip("눌러서 이 채널에 스페이스를 연결합니다").on_click((_e, cx) => { cx.stop_propagation(); this.openChEdit(c, cx); }).child(this.tag(t, "스페이스 연결 안 됨", "dim")) : null, menu: (cx) => this.openChMenu(c, cx),
        tip: `# ${c.name}${c.desc ? `\n${c.desc}` : ""}${c.po ? ` · po=${c.po}` : " · 코디네이터 없음"}${st.remote ? " · 원격 연결 켜짐" : ""}${mu ? " · 알림 꺼짐" : ""}${gone ? " · 스페이스가 열려 있지 않습니다(기록은 그대로 있습니다)" : ""}`,
      });
    };
    const withMenu = (c, st, gone, extra) => { // the row and, right under it, its right-click menu when open
      const row = chanRow(c, st, gone, extra);
      return this.chMenu?.id === c.id ? v_flex().id(`chw-${c.id}`).flex_none().gap(2).child(row).child(this.chMenuView(t, v, c, st)) : row;
    };
    const list = v_flex().id("nav-scroll").flex_1().min_h(0).p(6).gap(3).overflow_y_scrollbar() // #299: the list scrolls by itself; the Spotify card below it stays put
      .when(Boolean(this.navScroll), (el) => el.track_scroll(this.navScroll))
      .child(this.navTitle(t, v, false))
      // the coordinator preset has no 받은함 / 에이전트 rows (channels and their threads are enough); the sections stay reachable from search, 다음 안 읽음 and fallbacks
      .when(NAMES.preset !== "coordinator", (el) => el
        .child(this.navRow(t, { id: "nav-inbox", on: sec === "inbox", icon: OWN("inbox"), title: "받은함", tip: "나를 기다리거나 지금 일하는 워커의 스레드를 봅니다", click: (c) => this.navSection("inbox", c),
        badges: [f.inbox.unread > 0 ? this.navPill(t, String(f.inbox.unread), t.working) : null, f.total.n > 0 ? this.navPill(t, String(f.total.n), t.blocked) : null].filter(Boolean) }))
        .child(this.navRow(t, { id: "nav-agents", on: sec === "agents", icon: OWN("bot"), title: "에이전트", tip: "고른 채널에서 일하는 워커들", click: (c) => this.navSection("agents", c),
        badges: [waitN > 0 ? this.navPill(t, String(waitN), t.blocked) : null, f.agents.length > 0 ? this.navPill(t, String(f.agents.length), t.dim) : null].filter(Boolean) })))
      .child(this.navRule(t))
      .child(h_flex().id("ch-head").flex_none().h(fz(30)).px(8).mt(2).items_center().justify_between()
        .child(h_flex().id("ch-fold").flex_1().min_w(0).h_full().gap(4).items_center().rounded(6).cursor_pointer().on_mouse_down("left", stop).hover((s) => s.bg(t.hover))
          .on_click((_e, c) => { this.chFold = !this.chFold; c.notify(); }).tooltip("채널 목록 접기/펼치기") // #225: the fold toggle is the left part only, so "+" never toggles it
          .child(svg(ICON(this.chFold ? "chevron-right" : "chevron-down")).size(fz(12)).text_color(t.dim).flex_none())
          .child(div().text_size(fz(12.5)).font_bold().text_color(t.foreground).child("채널")))
        .child(this.iconBtn(t, "ch-add", ICON("plus"), "새 채널 만들기 (이름과 스페이스만 정합니다)", (c) => this.openChDlg(c), { tier: "row" })))
      .children(this.chGrouped(t, v, f.chans.filter((x) => !this.chFold || x.c.id === f.sel?.id), (x) => withMenu(x.c, x.st, x.gone)))
      .when(f.nKept > 0, (el) => el.child(this.archiveBar(t, { n: f.nKept, open: f.archOpen }, "row")))
      .when(f.archOpen, (el) => el.children(f.keptCh.map((c) => withMenu(c, channelStat(c, v.tabs), false, { id: `archch-${c.id}`, faded: true }))))
      .when(f.archOpen, (el) => el.children(f.kept.map((x) => {
        // an archived room keeps a right-click menu (꺼내기, 삭제) like a live channel; it is its channel when one names it, else the room itself
        const ch = { ...(this.chans(v.terms).find((c) => c.po === x.id) ?? { id: x.id, po: x.id, name: x.label, space: null }), archived: true };
        const row = this.navRow(t, { id: `arch-${x.id}`, on: sec === "channel" && f.sel?.id === x.id, faded: true, icon: OWN("hash"), title: x.label,
          click: (cx) => this.openChannel({ id: x.id, po: x.id }, cx), menu: (cx) => this.openChMenu(ch, cx), badges: this.navBadges(t, channelStat({ po: x.id }, v.tabs)), tip: `보관한 방 · po=${x.id} · 우클릭: 꺼내기, 삭제` });
        return this.chMenu?.id === ch.id ? v_flex().id(`archw-${x.id}`).flex_none().gap(2).child(row).child(this.chMenuView(t, v, ch, channelStat(ch, v.tabs))) : row;
      })))
      .when(f.archOpen, (el) => el.children(f.left.map((name) => this.navRow(t, { id: `left-${name}`, faded: true, icon: OWN("user"), title: shortName(name),
        click: (cx) => this.leaveLead(name, false, cx), tip: "나간 세션 · 눌러서 되돌리기" })))) // #421
      .children(this.spSection(t, f)) // #241: the 스페이스 section (the Herdr sidebar's spaces list)
      .children(this.agSection(t)) // #242: the 실행 중인 에이전트 section (the Herdr sidebar's agents list)
      .child(div().flex_1().min_h(0))
      .children([this.navPo(t, v)].filter(Boolean)); // #225: built once; nothing when no channel is selected
    spotifyStyle.t = t; spotifyStyle.fz = fz;
    return v_flex().id("nav-rail").flex_none().w(this.roomWidthNow()).h_full().min_h(0).rounded(PANEL_R).bg(t.chrome).overflow_hidden()
      .child(list)
      .when(Boolean(this.spotify), (el) => el.child(this.spotify)) // #299: floating footer; zero height unless Spotify plays
      .children([this.spInline(t)].filter(Boolean));
  }
  // #299: makes the Spotify card once the window says macOS. Right after Herdr starts, window() can still be null in init, and a card not made
  // then never came (the sidebar had no card until the Inbox was made again), so the timer asks again. True when it made the card now.
  spMake(cx) {
    if (this.spotify || this.spNo) return false;
    const w = window();
    if (!w) { if (!this.spWait) { this.spWait = true; this.diag("spotify: no window yet, card later"); } return false; }
    if (w.platform !== "macos") { this.spNo = true; return false; }
    try { this.spotify = cx.new(SpotifyCard); return true; } catch (e) { this.spNo = true; this.diag(`spotify card: ${cutHead(String(e?.message ?? e), 120)}`); return false; }
  }
  // #299: the Spotify card drawn by the sidebar itself, once the card's own view turned out not to be drawn (SpotifyCard.inline)
  spInline(t) {
    const c = spotifyStyle.card;
    if (!this.spotify || !c?.inline) return null;
    try { c.drawnAt = Date.now(); this.spSig = c.sig; return c.body(t, fz); } catch (e) { this.diag(`spotify: inline draw failed: ${cutHead(String(e?.message ?? e), 120)}`); return null; }
  }
  // #225/#226: the bottom row of the wide sidebar: the selected channel's 코디네이터 (avatar, name, status). A click opens that channel's 코디네이터 room; a channel with no
  // 코디네이터 gets the NO_MEDIATOR notice instead. Nothing when no channel is selected. (Internally the room is still the channel's `po`.)
  navPo(t, v) {
    const sel = this.chCur(v).sel;
    if (!sel) return null;
    const cur = sel.po ? v.tabs.find((x) => x.id === sel.po) : null;
    const status = !sel.po ? "없음" : !cur || cur.off ? "꺼짐" : cur.blocked || cur.n > 0 ? "답 기다림" : cur.working ? "일하는 중" : "쉬는 중";
    const color = !sel.po || !cur || cur.off ? t.dim : cur.blocked || cur.n > 0 ? t.blocked : cur.working ? t.working : t.muted;
    // which coordinator: the channel's space (its name, color and branch), else the room's last folder, else the channel name
    let sp = null;
    try { sp = sel.space ? spaceRows(this.spList(), null).find((r) => r.id === String(sel.space)) ?? null : null; } catch {}
    const folder = this.roomFolders?.get(sel.po) ?? sp?.folder ?? "";
    const name = sp?.name || String(folder).split(/[\\/]/).filter(Boolean).pop() || sel.name;
    const tone = sp ? this.spColor(t, sp.id) : tint(t, name);
    const branch = sp ? this.spTail(sp) : "";
    const workers = sel.po ? (v.terms ?? []).filter((x) => isAgentName(x?.name) && leaderOwner(v.terms, x.name, x.address) === sel.po).length : 0;
    const meta = [branch, sel.po && cur && !cur.off ? `워커 ${workers}명` : ""].filter(Boolean).join(" · ");
    return h_flex().id("nav-po").flex_none().px(8).py(7).gap(9).items_center().rounded(8).border(1).border_color(t.border).bg(t.raised).cursor_pointer().on_mouse_down("left", stop).hover((s) => s.bg(t.hover))
      .on_click((_e, c) => this.openMediator(sel, c)).tooltip(sel.po ? [`# ${sel.name}의 코디네이터 방 열기`, folder, branch].filter(Boolean).join("\n") : NO_MEDIATOR)
      .child(div().flex_none().size(fz(30)).rounded(7).bg(tone + "33").flex().items_center().justify_center().text_size(fz(13)).font_bold().text_color(tone).child(initial(name)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().min_w(0).gap(6).items_center()
          .child(div().min_w(0).truncate().text_size(fz(12.5)).font_bold().text_color(t.foreground).child(name))
          .child(div().flex_none().px(5).rounded(4).bg(t.hover).text_size(fz(9.5)).text_color(t.muted).child("코디네이터")))
        .child(h_flex().min_w(0).gap(5).items_center()
          .child(div().flex_none().size(fz(7)).rounded(fz(4)).bg(color))
          .child(div().flex_none().text_size(fz(10.5)).text_color(color === t.muted ? t.muted : color).child(status))
          .when(Boolean(meta), (el) => el.child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(`· ${meta}`)))));
  }
  // The 코디네이터 row's click: the channel's 코디네이터 room (the channel view, its PO room) on screen; a channel with no 코디네이터 says so.
  openMediator(ch, c) {
    if (!ch?.po) { this.say(NO_MEDIATOR, true); c.notify(); return; }
    this.openChannel(ch, c);
  }
  // The narrow sidebar (SLIM_W): one cell per row, the initial in a circle and the pills under it.
  navSlim(t, v) {
    const f = this.navFacts(v), sec = this.nav.section;
    const waitN = f.agents.filter((a) => a.waiting).length;
    return v_flex().id("nav-slim").flex_none().w(SLIM_W).h_full().min_h(0).py(6).px(4).gap(3).rounded(PANEL_R).bg(t.chrome).overflow_y_scrollbar()
      .child(this.navTitle(t, v, true))
      // the coordinator preset has no 받은함 / 에이전트 rows (channels and their threads are enough); the sections stay reachable from search, 다음 안 읽음 and fallbacks
      .when(NAMES.preset !== "coordinator", (el) => el
        .child(this.navCell(t, { id: "nav-inbox", on: sec === "inbox", icon: OWN("inbox"), title: "받은함", letter: "받", color: t.dim, tip: "받은함: 나를 기다리거나 지금 일하는 워커의 스레드", click: (c) => this.navSection("inbox", c),
        badges: [f.inbox.unread > 0 ? this.navPill(t, String(f.inbox.unread), t.working) : null, f.total.n > 0 ? this.navPill(t, String(f.total.n), t.blocked) : null].filter(Boolean) }))
        .child(this.navCell(t, { id: "nav-agents", on: sec === "agents", icon: OWN("bot"), title: "에이전트", letter: "에", color: t.dim, tip: "에이전트: 고른 채널에서 일하는 워커들", click: (c) => this.navSection("agents", c),
        badges: [waitN > 0 ? this.navPill(t, String(waitN), t.blocked) : null].filter(Boolean) })))
      .child(h_flex().flex_none().justify_center().child(this.iconBtn(t, "ch-add", ICON("plus"), "새 채널 만들기 (이름과 스페이스만 정합니다)", (c) => this.openChDlg(c), { tier: "bar" })))
      .children(f.chans.map(({ c, st, gone }) => this.navCell(t, {
        id: `ch-${c.id}`, on: sec === "channel" && f.sel?.id === c.id, faded: st.off || this.muted("channel", c.id), title: c.name, letter: initial(c.name), color: st.off ? t.dim : tint(t, c.id),
        tip: `# ${c.name}${c.desc ? `\n${c.desc}` : ""}${c.po ? ` · po=${c.po}` : " · 코디네이터 없음"}${st.remote ? " · 원격 연결 켜짐" : ""}${gone ? " · 스페이스 연결 안 됨" : ""}\n우클릭: 편집`, click: (cx) => this.openChannel(c, cx), menu: (cx) => this.openChEdit(c, cx),
        badges: [...(gone ? [div().flex_none().text_size(fz(10)).text_color(t.dim).child("!")] : []), ...this.navDraft(t, c), ...this.navBadges(t, st), ...this.navRemote(t, st)] })))
      .when(f.nKept > 0, (el) => el.child(this.archiveBar(t, { n: f.nKept, open: f.archOpen }, "slim")))
      .when(f.archOpen, (el) => el.children(f.keptCh.map((c) => this.navCell(t, { id: `archch-${c.id}`, on: sec === "channel" && f.sel?.id === c.id, faded: true, title: c.name, letter: initial(c.name), color: t.dim,
        tip: `보관한 채널 · ${c.name}${c.desc ? `\n${c.desc}` : ""}\n우클릭: 편집`, click: (cx) => this.openChannel(c, cx), menu: (cx) => this.openChEdit(c, cx) }))))
      .when(f.archOpen, (el) => el.children(f.kept.map((x) => this.navCell(t, { id: `arch-${x.id}`, on: sec === "channel" && f.sel?.id === x.id, faded: true, title: x.label, letter: initial(x.label), color: t.dim,
        tip: `보관한 방 · po=${x.id}`, click: (cx) => this.openChannel({ id: x.id, po: x.id }, cx), badges: this.navBadges(t, channelStat({ po: x.id }, v.tabs)) }))))
      .when(f.archOpen, (el) => el.children(f.left.map((name) => this.navCell(t, { id: `left-${name}`, faded: true, title: shortName(name), letter: initial(shortName(name)), color: t.dim,
        tip: "나간 세션 · 눌러서 되돌리기", click: (cx) => this.leaveLead(name, false, cx) })))) // #421
      .children(this.spSlim(t, f)); // #241: a divider, the new-space "+" and one cell per space (#280: not in a lite draw)
  }
  // ---- #241: the 스페이스 section of the chat sidebar (the Herdr sidebar's spaces list, ported). Rows come from spaces() through spacelist.js.
  // The host's space list, or null when it cannot be read.
  spList() { try { return spacesNow() ?? null; } catch { return null; } }
  // The rows on screen, every machine's (#243), each with the channel (from the sidebar's own channel rows) a click opens. Flat: the narrow list.
  spRows(f) { return spaceRows(this.spList(), f?.rows ?? null, anySpace); }
  // #243: the host's machines (name null = this computer), or [] when they cannot be read.
  spMachines() { try { return typeof machines === "function" ? machines() ?? [] : []; } catch { return []; } }
  // #243: the wide section's rows per machine (spaceGroups): one group with no sub-header while no remote machine is there.
  spGroups(f) { return spaceGroups(this.spList(), this.spMachines(), f?.rows ?? null); }
  // #243: the host's own id of a row (the rows carry it as a string), for the run commands that take a space id.
  spHostId(r) { return this.spList()?.find((s) => s && String(s.id) === r.id)?.id ?? r.id; }
  // A space's color: the one the spaces mod stores for it, else the stable tint of its id.
  spColor(t, id) {
    let m = null;
    try { m = sharedNow("space.colors"); } catch {}
    return spaceColor(m?.[id], t) ?? tint(t, id);
  }
  // The row's branch with its cached ahead/behind counts ("main ↑2 ↓5"); the counts only while the cache is for the same branch.
  spTail(r) {
    const e = r.folder && !r.machine && r.branch ? this.spGitM?.get(spGitKey(r.folder, r.branch)) : null;
    return gitTail({ branch: r.branch, ...(e?.ab ?? {}) });
  }
  spTip(r, tail, wide) {
    return [r.name, r.machine ? `${r.machine}의 스페이스` : null, r.folder, tail || r.branch].filter(Boolean).join("\n") + (r.active ? "\n지금 스페이스" : "")
      + (wide ? "\n끌어서 순서 바꾸기 · 우클릭: 메뉴" : "\n우클릭: 메뉴");
  }
  // Read each local space's ahead/behind counts in the background: at most once per SP_GIT_MS per folder and branch, at most 4 reads at a time.
  // A git failure (no upstream, not a repo) leaves no counts. #255: the cache is keyed by folder AND branch (spGitKey): keyed by folder alone, two
  // spaces on one folder with different branches replaced each other's entry on every draw, re-read git and redrew about once a second (why=git),
  // cutting long draws off. A read redraws (softNotify) only when the row text it gives (gitTail) differs from what the rows last showed.
  // #313: the draw (spGit) only prunes the cache and notes which keys are due (this.spGitDue); the process start is spGitRun, after the draw (render's end, pinTick).
  spGit() {
    const rows = spaceRows(this.spList(), null).filter((r) => r.folder && r.branch && !r.machine);
    const m = (this.spGitM ??= new Map()), now = Date.now();
    const want = new Set(rows.map((r) => spGitKey(r.folder, r.branch)));
    for (const k of [...m.keys()]) if (!want.has(k)) m.delete(k);
    const stuck = (e) => e.busy && now - e.at > 20000; // a read that never came back does not block the folder forever
    let busy = [...m.values()].filter((e) => e.busy && !stuck(e)).length;
    const due = [];
    for (const key of want) {
      if (busy >= 4) break;
      const e = m.get(key);
      if (e && !stuck(e) && (e.busy || now - e.at < SP_GIT_MS)) continue;
      due.push(key); busy++;
    }
    this.spGitDue = due;
  }
  // #313: after the draw: starts the reads spGit found due (re-checked now: the limits are the same as in the draw). Never called while a draw is open.
  spGitRun(cx) {
    const due = this.spGitDue;
    this.spGitDue = null;
    if (!due?.length) return;
    const m = (this.spGitM ??= new Map()), now = Date.now();
    const stuck = (e) => e.busy && now - e.at > 20000;
    let busy = [...m.values()].filter((e) => e.busy && !stuck(e)).length;
    for (const key of due) {
      if (busy >= 4) break;
      const e = m.get(key);
      if (e && !stuck(e) && (e.busy || now - e.at < SP_GIT_MS)) continue;
      const [folder, branch] = key.split("\n");
      const ent = { at: now, busy: true, ab: e?.ab ?? null };
      m.set(key, ent); busy++;
      const read = async () => {
        try { const o = await exec("git", AHEAD_BEHIND, { cwd: folder, timeout: 8000 }); return o && o.code === 0 ? parseAheadBehind(o.stdout) : null; } catch { return null; }
      };
      const fin = (ab, c) => {
        if (m.get(key) !== ent) return; // pruned or replaced meanwhile
        const was = gitTail({ branch, ...(ent.ab ?? {}) });
        ent.busy = false; ent.at = Date.now(); ent.ab = ab;
        if (gitTail({ branch, ...(ab ?? {}) }) !== was) this.softNotify(c, "git");
      };
      try { cx.spawn(async (c2) => { fin(await read(), c2); }); } catch { read().then((ab) => fin(ab, cx)); }
    }
  }
  // #313: asks for spGitRun once the draw that found reads due is over (one short timer, like mdWarm); a draw that is open when it fires leaves the keys for the next one.
  spGitSoon(cx) {
    if (!this.spGitDue?.length || this.spGitOn) return;
    this.spGitOn = true;
    try { cx.timer.after(0, (c) => { this.spGitOn = false; if (!this.rOpen) this.spGitRun(c ?? cx); }); } catch { this.spGitOn = false; }
  }
  // A click on a space: make it Herdr's active space, then open its channel when that channel has a PO (the channel rows' own click).
  // #243: a remote machine's space is only selected.
  spaceOpen(r, c) {
    try { run("space.select", { id: r.id }); } catch (e) { this.say(`스페이스를 고르지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); }
    if (r.machine) { c.notify(); return; }
    const ch = r.channel ? this.chCur(this.view()).rows.find((x) => x.id === r.channel.id) : null;
    if (ch?.po) this.openChannel(ch, c); else c.notify();
  }
  // A new space on a machine ("" = this computer; #243: a machine sub-header's "+" gives its name). #362: on this computer (macOS) the folder
  // picker comes first and the space starts in the chosen folder; cancelling makes nothing. Another machine's folders cannot be picked here.
  async spaceNew(machine = "") {
    const make = (args) => { try { run("space.new", args); } catch (e) { this.say(`새 스페이스를 만들지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); } };
    if (machine || !NEW_SPACE_OK()) return make({ machine: machine ?? "" });
    if (this.pickingSpace) return;
    this.pickingSpace = true;
    try { const folder = await this.pickDir("새 스페이스로 열 폴더를 고르세요"); if (folder) make({ folder }); }
    catch (e) { this.diag(`space new: picker failed: ${cutHead(String(e?.message ?? e), 160)}`); }
    finally { this.pickingSpace = false; }
  }
  // #362: the macOS folder picker (osascript): the chosen folder, or "" when cancelled.
  async pickDir(prompt) {
    const r = await exec("osascript", ["-e", `POSIX path of (choose folder with prompt ${JSON.stringify(String(prompt))})`], { timeout: 600000 });
    return r?.code === 0 ? spaceFolder(String(r.stdout ?? ""), home()) : "";
  }
  // #362 "폴더 바꾸기" of a space row (desktop): pick the folder, then (only when no agent works there) ask whether to close the old space, then spaceFolderRun.
  async spaceFolderAsk(r, c) {
    if (this.pickingSpace || !NEW_SPACE_OK()) return;
    const s = this.spList()?.find((x) => x && String(x.id) === r.id);
    if (!s || s.machine) { this.say("다른 컴퓨터의 스페이스는 폴더를 바꿀 수 없습니다", true); try { c.notify(); } catch {} return; }
    this.pickingSpace = true;
    let folder = "", close = false;
    try {
      folder = await this.pickDir(`'${String(s.name ?? s.id)}' 스페이스를 옮길 폴더를 고르세요`);
      const busy = spaceBusy((spacesNow() ?? []).find((x) => x && String(x.id) === r.id) ?? s);
      if (folder && !busy) {
        const q = `'${String(s.name ?? s.id)}' 스페이스를 새 폴더에 다시 만들고 채널을 옮깁니다. 예전 스페이스(지금 열린 터미널 포함)를 닫을까요?`;
        const a = await exec("osascript", ["-e", `button returned of (display dialog ${JSON.stringify(q)} buttons {"남겨두기", "닫기"} default button "닫기")`], { timeout: 600000 });
        if (a?.code !== 0) folder = ""; // the dialog was dismissed: nothing changes
        else close = String(a.stdout ?? "").trim() === "닫기";
      }
    } catch (e) { this.diag(`space folder: picker failed: ${cutHead(String(e?.message ?? e), 160)}`); folder = ""; }
    finally { this.pickingSpace = false; }
    if (!folder) return;
    this.spaceFolderRun(r.id, folder, close, c, (text, bad) => { this.say(text, bad); try { c.notify(); } catch {} });
  }
  // #362 "폴더 바꾸기" (the PO's 1안; Herdr cannot change a space's folder): a space.new in `folder` (the old name when someone named it), moved to the
  // old one's place; the old one's channels move to it (inbox.cjs channel-space); with `close`, the old one closes, only when its channels moved and
  // no agent works there at that moment. fin(text, bad) gets the outcome; focus false keeps the desk on its space (the phone's). Used by the desk (spaceFolderAsk) and the phone (phoneAct sp-folder).
  spaceFolderRun(id, folder, close, c, fin, focus = true) {
    let sp = []; try { sp = spaces() ?? []; } catch {}
    const plan = spaceFolderPlan(sp, id, folder, home());
    if (plan.error) return fin(plan.error, true);
    if (this.spMoving) return fin("다른 스페이스의 폴더를 바꾸는 중입니다. 끝난 뒤 다시 하세요", true);
    const before = sp.map((s) => String(s?.id)), from = plan.from, name = String(from.name ?? from.id);
    try { run("space.new", { ...plan.args, ...(focus ? {} : { focus: false }) }); } catch (e) { return fin(`새 스페이스를 만들지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true); }
    this.spMoving = true;
    c.spawn(async (cx) => {
      try {
        let made = null;
        for (let i = 0; i < 40 && !made; i++) {
          try { await this.sleepOn(cx, 250); } catch { return; }
          try { made = spaceMade(spaces(), before, plan.folder, home()); } catch {}
        }
        if (!made) return fin(`새 스페이스가 목록에 나타나지 않았습니다. '${name}' 스페이스와 채널은 그대로입니다`, true);
        try { if (Number.isInteger(from.index)) run("space.move", { id: made.id, index: from.index }); } catch {}
        let out = {};
        try { const r = await exec("node", [HELPER(), "channel-space", String(from.id), String(made.id)], { timeout: 8000 }); out = JSON.parse(r.stdout || "{}"); }
        catch (e) { out = { error: `채널을 옮기지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}` }; }
        if (this.data && Array.isArray(out.channels)) { this.data = { ...this.data, channels: out.channels }; this.chTick++; }
        this.noteReq?.("channel");
        const n = Array.isArray(out.moved) ? out.moved.length : 0;
        const head = `'${name}' 스페이스를 ${plan.folder} 폴더로 새로 만들었습니다${n ? ` · 채널 ${n}개를 옮겼습니다` : ""}`;
        if (out.error) return fin(`${head} · ${out.error} 예전 스페이스는 남겨 두었습니다`, true);
        if (!close) return fin(`${head} · 예전 스페이스는 남겨 두었습니다`);
        let now = null; try { now = (spaces() ?? []).find((s) => s && String(s.id) === String(from.id)) ?? null; } catch {}
        if (!now) return fin(head);
        if (spaceBusy(now)) return fin(`${head} · 에이전트가 일하고 있어 예전 스페이스는 닫지 않았습니다`);
        try { run("space.close", { id: now.id }); } catch (e) { return fin(`${head} · 예전 스페이스를 닫지 못했습니다: ${cutHead(String(e?.message ?? e), 100)}`, true); }
        fin(`${head} · 예전 스페이스를 닫았습니다`);
      } finally { this.spMoving = false; try { cx.notify(); } catch {} }
    });
  }
  // #243: the rule above a rail section: a thin line with room on both sides.
  navRule(t) { return div().flex_none().h(1).mx(8).mt(8).mb(2).bg(t.border); }
  // The round badge of a space: its emoji or first letter on a tint of its color.
  spBadge(t, r, size) {
    const color = this.spColor(t, r.id);
    return div().flex_none().size(size).rounded(size / 2).bg(color + "33").flex().items_center().justify_center()
      .text_size(fz(size >= 26 ? 12 : size >= 18 ? 10.5 : 9)).font_semibold().text_color(color).child(spaceBadge(r.name));
  }
  // The status dot of a space (working / blocked / done); nothing when idle.
  spDot(t, r) {
    const st = spaceStatus(r.status);
    return st ? div().flex_none().size(6).rounded(3).bg(t[st.key] ?? t.dim).tooltip(st.label) : null;
  }
  // The wide section: the header (fold, "스페이스", "+") and one row per space. Folded, only the active space stays.
  // #243: with a remote machine, the rows go under one sub-header per machine (this computer first), each with its own "+".
  spSection(t, f) {
    const groups = this.spGroups(f);
    const head = h_flex().id("sp-head").flex_none().h(fz(30)).px(8).mt(2).items_center().justify_between()
      .child(h_flex().id("sp-fold").flex_1().min_w(0).h_full().gap(4).items_center().rounded(6).cursor_pointer().on_mouse_down("left", stop).hover((s) => s.bg(t.hover))
        .on_click((_e, c) => { this.spFold = !this.spFold; c.notify(); }).tooltip("스페이스 목록 접기/펼치기")
        .child(svg(ICON(this.spFold ? "chevron-right" : "chevron-down")).size(fz(12)).text_color(t.dim).flex_none())
        .child(div().text_size(fz(12.5)).font_bold().text_color(t.foreground).child("스페이스")))
      .child(this.iconBtn(t, "sp-add", ICON("plus"), "새 스페이스 만들기", (c) => { this.spaceNew(); c.notify(); }, { tier: "row" }));
    const row = (r) => this.spWithMenu(t, r, this.spRow(t, r), false);
    const rule = this.navRule(t);
    const items = this.spFold ? [rule, head, ...groups.flatMap((g) => g.rows.filter((r) => r.active)).map(row)] // folded: the active space alone, no machine sub-headers
      : [rule, head, ...groups.flatMap((g) => [...(g.head ? [this.spMachineHead(t, g)] : []), ...g.rows.map(row)])];
    // #243: one box around the section (the rail's own gap), whose on_mouse_up ends a press released between the rows (a row's own
    // on_mouse_up runs first and ends it there). A release anywhere else ends it on the next pointer move (pointer).
    return [v_flex().id("spaces-section").flex_none().gap(3).on_mouse_up("left", (_e, c) => { this.spDownId = null; if (this.spPress != null) this.spDragEnd(c); }).children(items)];
  }
  // #243: a machine's sub-header: its icon and name ("이 컴퓨터" for this one), the connection dot, and "+" (a new space there) while connected.
  spMachineHead(t, g) {
    const key = g.machine == null ? "local" : `r-${g.machine}`; // "r-": a machine named "local" keeps its own ids
    return h_flex().id(`sp-m-${key}`).flex_none().h(fz(24)).pl(10).pr(8).mt(2).gap(6).items_center()
      .tooltip(g.machine ? `${g.machine} · ${g.connected ? "연결됨" : "연결 안 됨"}` : g.label)
      .child(svg(ICON(g.machine ? "server" : "monitor")).size(fz(12)).text_color(t.dim).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(g.label))
      .child(div().flex_none().size(6).rounded(3).bg(g.connected ? t.working : t.dim))
      .when(g.connected, (el) => el.child(this.iconBtn(t, `sp-add-${key}`, ICON("plus"), `${g.label}에 새 스페이스 만들기`, (c) => { this.spaceNew(g.machine ?? ""); c.notify(); }, { tier: "row" })));
  }
  // #243: drag to reorder, the spaces mod's mechanics. A left press marks the row; moving over a row of the same machine makes it the drop
  // target; the release on another row moves the pressed space there (space.move with the target's place in the host's full list), on the
  // pressed row itself it is the click (spaceOpen; the row has no on_click, so nothing fires twice). A release anywhere else ends the press:
  // the section's on_mouse_up, or the next pointer move with no button held (pointer, spMove).
  spDown(r, c) {
    c.stop_propagation();
    this.spPress = r.id;
    this.spOver = r.id;
    this.spDownId = r.id; // the click's own mark: a release on this row still opens it even if a stray pointer move ended the drag state
  }
  spMove(r, e, c) {
    if (this.spPress == null) return;
    if (e?.pressed_button !== "left") { this.spDragEnd(c); return; }
    const over = r.id === this.spPress || spaceMove(this.spList(), this.spPress, r.id) ? r.id : null;
    if (this.spOver !== over) { this.spOver = over; c.notify(); }
  }
  spUp(r, c) {
    const from = this.spPress, over = this.spOver, down = this.spDownId;
    this.spPress = null;
    this.spOver = null;
    this.spDownId = null;
    if (from == null) { if (down === r.id) this.spaceOpen(r, c); return; }
    if (from === r.id) { this.spaceOpen(r, c); return; }
    const mv = over === r.id ? spaceMove(this.spList(), from, r.id) : null;
    if (mv) this.spRun("space.move", mv, "스페이스 순서를 바꾸지 못했습니다", c);
    else c.notify();
  }
  spDragEnd(c) {
    this.spPress = null;
    this.spOver = null;
    try { c.notify(); } catch {}
  }
  // One run command from a space row or its menu; a failure is said in the status line and logged.
  spRun(cmd, args, fail, c) {
    try { run(cmd, args); }
    catch (e) { const msg = cutHead(String(e?.message ?? e), 120); this.diag(`spaces: ${cmd} failed: ${msg}`); this.say(`${fail}: ${msg}`, true); }
    c.notify();
  }
  // #243: a right-click on a space: Herdr's own space menu (the menu mod's popup, opened as the spaces mod opens it: rename, close and the
  // rest, the same as the terminal sidebar). When that overlay cannot open, a small menu under the row instead (spMenuView).
  spOpenMenu(r, c) {
    this.spPress = null;
    this.spOver = null;
    try {
      if (typeof openOverlay !== "function") throw new Error("openOverlay is not available");
      openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: this.spHostId(r) } } });
      this.spMenu = null;
    } catch (e) {
      this.diag(`spaces: menu overlay failed: ${cutHead(String(e?.message ?? e), 120)}`);
      this.spMenu = { id: r.id };
    }
    c.notify();
  }
  closeSpMenu(c, id) {
    if (!this.spMenu || (id && this.spMenu.id !== id)) return;
    this.spMenu = null;
    c.notify();
  }
  // The fallback menu under a row: 이름 바꾸기 (space.rename with no name: Herdr asks for it) and 닫기. A press outside it closes it; so does Esc.
  spMenuView(t, r, slim) {
    const id = this.spHostId(r);
    const items = [
      { id: "rename", label: "이름 바꾸기", act: (c) => this.spRun("space.rename", { id }, "이름을 바꾸지 못했습니다", c) },
      ...(!r.machine && NEW_SPACE_OK() ? [{ id: "folder", label: "폴더 바꾸기…", act: (c) => { this.spaceFolderAsk(r, c); } }] : []), // #362
      { id: "close", label: "닫기", act: (c) => this.spRun("space.close", { id }, "스페이스를 닫지 못했습니다", c) },
    ];
    return v_flex().id(`sp-menu-${r.id}`).flex_none().mx(slim ? 0 : 6).p(4).gap(1).rounded(8).bg(t.popover ?? t.raised).border(1).border_color(t.border).shadow_md()
      .on_mouse_down("left", stop).on_mouse_down_out((_e, c) => this.closeSpMenu(c, r.id))
      .children(items.map((it) => div().id(`sp-menu-${it.id}`).h(fz(28)).px(slim ? 4 : 8).rounded(6).flex().items_center().cursor_pointer().min_w(0).truncate()
        .text_size(fz(slim ? 10.5 : 12)).text_color(it.id === "close" ? t.blocked : t.foreground)
        .on_mouse_down("left", stop).hover((s) => s.bg(t.hover)).on_click((_e, c) => { this.spMenu = null; it.act(c); }).child(it.label)));
  }
  spWithMenu(t, r, row, slim) {
    return this.spMenu?.id === r.id ? v_flex().id(`spw-${r.id}`).flex_none().gap(2).child(row).child(this.spMenuView(t, r, slim)) : row;
  }
  // One wide row: badge, name, the git tail under it, the status dot. The active space is bold with an accent bar at its left edge
  // (not the selected background, which stays the channel's).
  spRow(t, r) {
    const tail = this.spTail(r), dot = this.spDot(t, r);
    const dragged = this.spPress === r.id && this.spOver !== r.id; // #243: the dragged row fades while it is over another row
    const side = this.spPress != null && this.spOver === r.id ? spaceDropSide(this.spList(), this.spPress, r.id) : null; // the drop line's edge
    return h_flex().id(`sp-${r.id}`).flex_none().relative().h(fz(tail ? 42 : 32)).px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .bg(this.spMenu?.id === r.id ? t.hover : t.chrome).hover((s) => s.bg(t.hover)).tooltip(this.spTip(r, tail, true))
      .on_mouse_down("left", (_e, c) => this.spDown(r, c)).on_mouse_move((e, c) => this.spMove(r, e, c)).on_mouse_up("left", (_e, c) => this.spUp(r, c))
      .on_mouse_down("right", (_e, c) => { c.stop_propagation(); this.spOpenMenu(r, c); })
      .on_hover((on, c) => { const v = on ? r.id : this.spHov === r.id ? null : this.spHov; if (v !== this.spHov) { this.spHov = v; try { c.notify(); } catch {} } }) // #362: the 폴더 바꾸기 button shows on hover
      .when(dragged, (s) => s.opacity(0.5))
      .when(Boolean(side), (s) => s.child(div().absolute().left(0).right(0).h(2).bg(t.accent).when(side === "top", (l) => l.top(0)).when(side === "bottom", (l) => l.bottom(0))))
      .when(r.active, (s) => s.child(div().absolute().left(0).top(fz(tail ? 13 : 8)).w(3).h(fz(16)).rounded(2).bg(t.accent)))
      .child(this.spBadge(t, r, fz(20)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().min_w(0).truncate().text_size(fz(12.5)).when(r.active, (d) => d.font_semibold()).text_color(r.active ? t.foreground : t.muted).child(r.name))
        .when(Boolean(tail), (s) => s.child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(tail))))
      .children(dot ? [dot] : [])
      .when(this.spHov === r.id && !r.machine && this.spPress == null && NEW_SPACE_OK(), (s) => s.child(this.iconBtn(t, `sp-folder-${r.id}`, ICON("folder"),
        `폴더 바꾸기 (지금: ${r.folder || "홈"}) · 새 폴더에 같은 이름의 스페이스를 만들고 채널을 옮깁니다`, (c) => { this.spaceFolderAsk(r, c); }, { tier: "chip" })));
  }
  // The narrow section: a thin divider, the new-space "+", then one cell per space (badge and name; the tail in the tooltip).
  spSlim(t, f) {
    const rows = this.spRows(f);
    return [
      div().flex_none().h(1).mx(6).my(4).bg(t.border),
      h_flex().flex_none().justify_center().child(this.iconBtn(t, "sp-add", ICON("plus"), "새 스페이스 만들기", (c) => { this.spaceNew(); c.notify(); }, { tier: "bar" })),
      ...rows.map((r) => this.spWithMenu(t, r, this.spCell(t, r), true)),
    ];
  }
  spCell(t, r) {
    const tail = this.spTail(r), dot = this.spDot(t, r);
    return v_flex().id(`sp-${r.id}`).flex_none().relative().items_center().py(5).gap(3).rounded(8).cursor_pointer().on_mouse_down("left", stop)
      .bg(this.spMenu?.id === r.id ? t.hover : t.chrome).hover((s) => s.bg(t.hover)).on_click((_e, c) => this.spaceOpen(r, c)).tooltip(this.spTip(r, tail, false))
      .on_mouse_down("right", (_e, c) => { c.stop_propagation(); this.spOpenMenu(r, c); }) // #243: the same space menu as the wide row
      .when(r.active, (s) => s.child(div().absolute().left(0).top(fz(11)).w(3).h(fz(16)).rounded(2).bg(t.accent)))
      .child(this.spBadge(t, r, 28))
      .child(div().w(SLIM_W - 10).min_w(0).truncate().text_center().text_size(fz(9.5)).when(r.active, (d) => d.font_semibold()).text_color(r.active ? t.foreground : t.dim).child(r.name))
      .children(dot ? [dot] : []);
  }
  // ---- #242: the 실행 중인 에이전트 section of the chat sidebar (the Herdr sidebar's agents list, ported from agent-groups). Rows come from
  // terminals() through agenttree.js, grouped by space; the narrow sidebar draws none of it.
  // The rows on screen, built once per render: every live agent-like terminal (PO, leaders, reporting programs) and its live children.
  // #250: built by agPoll (a timer), never in render: reading terminals()/agents()/panes() in render made every terminal change (a title spinner,
  // a status) redraw the whole inbox outside the SOFT_GAP_MS gap, and the host dropped the superseded draw ("This view could not be re-rendered").
  agRows() { return this.agCache ?? []; }
  // #250: the copies of terminals() / spaces() render reads (hostSnap); a redraw is asked only when what a draw shows of them changed.
  hostPoll(cx) {
    if (cx && window()?.visible === false) return; // a hidden window draws nothing; the next poll after it shows again catches up
    let terms = null, sp = null;
    try { terms = terminals() ?? []; } catch {}
    try { sp = spaces() ?? []; } catch {}
    const tSig = terms ? termsSig(terms) : "", sSig = sp ? spacesSig(sp) : "", sig = `${tSig}\n${sSig}`;
    const prev = this.hTerms;
    // #255: the copy stays the same object while what a draw shows of it is the same, so the memos kept per list object (chans, pills, reports) hold across draws
    if (terms && (!this.hTerms || tSig !== this.hTSig)) { this.hTerms = terms; this.hTSig = tSig; }
    if (sp && (!this.hSpaces || sSig !== this.hSSig)) { this.hSpaces = sp; this.hSSig = sSig; }
    if (sig === this.hSig) return;
    const first = this.hSig === undefined;
    this.hSig = sig;
    if (cx && !first) this.softNotify(cx, `host:${hostWhat(prev, terms ?? prev)}`); // #255: the reason names what changed (diag "redraws 10s")
  }
  // The rows as drawn (the age as its label): a redraw is asked only when this changes.
  agSigOf(rows) { return rows.map((r) => [r.address, r.label, r.depth, r.lead, r.hub, r.status, r.kind, r.model, r.acct, agAge(r.age), r.space, r.spaceName, r.paneless].join("\u0001")).join("\n"); }
  agPoll(cx) {
    if (this.narrow || window()?.visible === false) return; // the narrow sidebar draws no agent rows; a hidden window needs none
    let rows = [];
    try { rows = this.agBuild(); } catch (e) { this.diag(`agent tree: build failed: ${cutHead(String(e?.message ?? e), 120)}`); return; }
    const sig = this.agSigOf(rows);
    this.agCache = rows;
    if (sig === this.agSig) return;
    this.agSig = sig;
    this.softNotify(cx, "agents");
  }
  agBuild() {
    let terms = [], sp = [], ag = null, pn = null;
    try { terms = terminals() ?? []; } catch {}
    try { sp = spaces() ?? []; } catch {}
    try { ag = typeof agents === "function" ? agents() ?? null : null; } catch {}
    try { pn = panes() ?? null; } catch {}
    const now = Date.now();
    this.agStampM = agStamps(this.agStampM, terms, now);
    const memo = namesMemo(), channels = cleanChannels(this.data?.channels);
    return agentRows(terms, sp, {
      agents: ag, panes: pn, stamps: this.agStampM, now,
      isAgent: (t) => agRunning(t, isHubTerm(t) || isAgentTerm(t) || isAgentName(t?.name)),
      isHub: (t) => isHubTerm(t),
      hubName: (t) => hubChannelName(channels, poId(t), t?.labels?.channel),
      label: (t) => (isHubTerm(t) ? hubWord() : isAgentName(t?.name) || isAgentTerm(t) ? leaderName(t?.name, t, memo) : liveName(t) || String(t?.name ?? "") || String(t?.program?.name ?? "")),
      kind: (t) => agKind(t),
      model: (t) => String(this.data?.models?.[t?.address] ?? ""),
      acct: (t) => this.accts?.get(isAgentName(t?.name) ? t.name : isHubTerm(t) ? acctHubKey(t.address) : "")?.label ?? "",
      subs: (addr) => { const raw = this.subs?.[addr] ?? []; return subRunning(this.subs, addr, now).map((x) => { const ty = stepLine(raw.find((r) => r?.id === x.id)?.type, 24); return { id: x.id, label: ty && ty !== x.name ? `${ty} · ${x.name}` : x.name, started: x.started }; }); },
    });
  }
  // The channel's thread list (Claude's 스레드 panel): search, the open threads (status, worker, newest line, time, unread dot), then 해결됨 folded. A click
  // opens the thread in this pane; closing it comes back here.
  threadListPanel(t, v) {
    if (this.thMoreCh !== this.nav?.channel) { this.thMoreCh = this.nav?.channel; this.thMore = false; }
    const { open, idle, done } = threadList(v.roots ?? [], this.liveOf(v), this.thQ, Date.now());
    const icon = (st) => (st ? MSG_CHIP[st]?.[0] ?? "·" : "✓");
    const who = (r) => (r.sub ? r.sub.role || "서브에이전트" : r.workers.map(shortName).join(", ")); // #492 a subagent's thread names its role
    const row = (r, resting = false) => h_flex().id(`thl-${tlId(r.key)}`).flex_none().min_w(0).px(10).py(8).gap(8).items_start().rounded(8).cursor_pointer().on_mouse_down("left", stop)
      .hover((x) => x.bg(t.hover)).tooltip(r.title ? `${r.title}\n눌러서 스레드 열기` : "눌러서 스레드 열기")
      .on_click((_e, c) => (r.kind === "m" ? this.openThread(r.key, c, "m") : this.openThread(r.lead, c)))
      .child(div().flex_none().w(fz(18)).text_size(fz(12)).text_color(t.dim).child(resting && r.status !== "done" ? "💤" : icon(r.status)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().min_w(0).truncate().text_size(fz(12.5)).font_semibold().text_color(r.status ? t.foreground : t.muted).child(r.task || who(r)))
        .child(div().min_w(0).text_size(fz(11)).text_color(t.dim).truncate().child((r.task ? `${who(r)} · ` : "") + (r.summary || r.title || (r.sub ? (r.status === "work" ? "작업 중" : "끝남") : "(내용 없음)")))))
      .child(v_flex().flex_none().items_end().gap(4)
        .child(div().text_size(fz(10)).text_color(t.dim).child(r.ms ? clock(r.ms) : ""))
        .when(r.unread > 0, (el) => el.child(div().size(7).rounded(4).bg(t.working))));
    const head = (id, text, fold, toggle) => h_flex().id(id).flex_none().h(fz(26)).px(10).mt(6).gap(4).items_center().text_size(fz(11)).text_color(t.dim)
      .when(fold != null, (el) => el.rounded(6).cursor_pointer().on_mouse_down("left", stop).hover((x) => x.bg(t.hover)).on_click((_e, c) => { toggle(); c.notify(); }).child(svg(ICON(fold ? "chevron-down" : "chevron-right")).size(fz(11)).flex_none()))
      .child(div().child(text));
    return v_flex().id("thread-list").flex_1().min_h(0).min_w(0)
      .child(h_flex().id("thl-head").flex_none().h(fz(44)).px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(fz(12.5)).font_semibold().text_color(t.foreground).child("스레드"))
        .child(this.iconBtn(t, "thl-close", OWN("close"), "스레드 목록 닫기", (c) => { this.thList = false; this.thMore = false; c.notify(); }, { tier: "bar" })))
      .when(Boolean(this.thQS), (el) => el.child(h_flex().flex_none().mx(10).mt(8).h(fz(28)).px(8).rounded(8).bg(t.background).border(1).border_color(t.input).items_center()
        .child(div().flex_1().min_w(0).child(Input.new(this.thQS).text_size(fz(12)).text_color(t.foreground)))))
      .child(v_flex().id("thl-items").flex_1().min_h(0).overflow_y_scrollbar().px(4).pb(10)
        .child(head("thl-open", `진행 중 · ${open.length}`, null))
        .children(open.length ? open.map(row) : [div().px(10).py(6).text_size(fz(11)).text_color(t.dim).child(this.thQ ? "찾는 스레드가 없습니다" : "진행 중인 스레드가 없습니다")])
        .when(idle.length > 0, (el) => el.child(head("thl-idle", `유휴 · ${idle.length}`, this.thIdle, () => { this.thIdle = !this.thIdle; })))
        .when(this.thIdle, (el) => el.children(idle.map((r) => row(r, true))))
        .when(done.length > 0, (el) => el.child(head("thl-done", `해결됨 · ${done.length}`, this.thDone, () => { this.thDone = !this.thDone; })))
        .when(this.thDone, (el) => el.children(threadDoneShown(done, this.thMore, this.thQ).map(row)))
        .when(this.thDone && threadDoneShown(done, this.thMore, this.thQ).length < done.length, (el) => el.child(h_flex().id("thl-more").flex_none().h(fz(28)).px(10).items_center().rounded(6).cursor_pointer().on_mouse_down("left", stop)
          .hover((x) => x.bg(t.hover)).on_click((_e, c) => { this.thMore = true; c.notify(); }).text_size(fz(11)).text_color(t.dim).child(`더 보기 · ${done.length - THREAD_DONE_MAX}개`))));
  }
  agSection(t) {
    const { rows, old } = agentSplit(this.agRows());
    const head = h_flex().id("ag-head").flex_none().h(fz(30)).px(8).mt(2).items_center()
      .child(h_flex().id("ag-fold").flex_1().min_w(0).h_full().gap(4).items_center().rounded(6).cursor_pointer().on_mouse_down("left", stop).hover((s) => s.bg(t.hover))
        .on_click((_e, c) => { this.agFold = !this.agFold; c.notify(); }).tooltip("실행 중인 에이전트 목록 접기/펼치기")
        .child(svg(ICON(this.agFold ? "chevron-right" : "chevron-down")).size(fz(12)).text_color(t.dim).flex_none())
        .child(div().text_size(fz(12.5)).font_bold().text_color(t.foreground).child("실행 중인 에이전트"))
        .when(rows.length > 0, (el) => el.child(div().flex_none().text_size(fz(10.5)).text_color(t.dim).child(String(rows.length)))));
    const rule = this.navRule(t);
    if (this.agFold) return [rule, head];
    return [rule, head, ...agentGroups(rows).flatMap((g) => [
      // #243: the space's own badge (the same color and letter as in the 스페이스 list) ties the group to its space
      h_flex().id(`ag-sp-${g.space}`).flex_none().h(fz(24)).px(8).mt(4).gap(6).items_center().min_w(0)
        .child(this.spBadge(t, { id: g.space, name: g.name }, fz(16)))
        .child(div().flex_1().min_w(0).truncate().text_size(fz(11)).font_semibold().text_color(t.foreground).child(g.name)),
      ...g.rows.map((r) => this.agWithMenu(t, r)),
    ]), ...(old.length ? [
      h_flex().id("ag-old").flex_none().h(fz(24)).px(8).mt(4).gap(4).items_center().rounded(6).cursor_pointer().on_mouse_down("left", stop).hover((s) => s.bg(t.hover))
        .on_click((_e, c) => { this.agOld = !this.agOld; c.notify(); }).tooltip("하루 넘게 쉬고 있는 에이전트(코디네이터 제외). 눌러서 펼치기/접기")
        .child(svg(ICON(this.agOld ? "chevron-down" : "chevron-right")).size(fz(11)).text_color(t.dim).flex_none())
        .child(div().text_size(fz(11)).text_color(t.dim).child(`오래 쉬는 에이전트 · ${old.length}`)),
      ...(this.agOld ? old.map((r) => this.agWithMenu(t, r)) : []),
    ] : [])];
  }
  // One row: the tree lines, the status dot, the label, the account tag, the age at the right. A click opens the terminal; a right-click, its menu.
  agRow(t, r) {
    const st = { key: r.status, label: AG_STATUS_LABEL[r.status] ?? r.status };
    const age = agAge(r.age);
    return h_flex().id(`ag-${r.address}`).flex_none().h(fz(22)).pl(16).pr(8).gap(6).items_center().rounded(6).cursor_pointer().on_mouse_down("left", stop)
      .bg(this.agMenu?.address === r.address ? t.hover : t.chrome).hover((s) => s.bg(t.hover))
      .on_click((_e, c) => this.agOpen(r.sub ? { ...r, address: r.parent } : r, c)).on_mouse_down("right", (_e, c) => { c.stop_propagation(); if (!r.sub) this.openAgMenu(r, c); })
      .tooltip(r.sub ? `서브에이전트 · ${r.label}${r.kind ? ` · ${AG_KIND_FULL[r.kind] ?? r.kind}` : ""}\n눌러서 그 워커 터미널 보기` : `${r.label} · ${st.label}${r.kind ? ` · ${AG_KIND_FULL[r.kind] ?? r.kind}${r.model ? ` ${r.model}` : ""}` : ""}${r.acct ? ` · ${r.acct}` : ""}\n눌러서 터미널 보기 · 우클릭: 메뉴`)
      .when(Boolean(r.lead), (el) => el.child(div().flex_none().text_size(fz(11)).text_color(t.dim).child(r.lead)))
      .child(div().flex_none().size(6).rounded(3).bg(t[st.key] ?? t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(fz(11.5)).text_color(r.depth === 0 ? t.foreground : t.muted).child(r.label))
      .when(Boolean(agBadge(r.kind, r.model)), (el) => el.child(div().flex_none().max_w(96).truncate().px(4).rounded(4).bg(t.hover).text_size(fz(9.5)).text_color(t.muted).child(agBadge(r.kind, r.model))))
      .when(Boolean(r.acct), (el) => el.child(div().flex_none().max_w(72).truncate().text_size(fz(10)).text_color(t.dim).child(r.acct)))
      .when(Boolean(age), (el) => el.child(div().flex_none().text_size(fz(10)).text_color(t.dim).child(age)));
  }
  agWithMenu(t, r) {
    const row = this.agRow(t, r);
    return this.agMenu?.address === r.address ? v_flex().id(`agw-${r.address}`).flex_none().gap(2).child(row).child(this.agMenuView(t, r)) : row;
  }
  // A click: the terminal in the chat terminal area when the layout has one (agent.focus + layout.show), else in a window, else the peek.
  agOpen(r, c) {
    const terminal = r?.address;
    if (!terminal) return;
    const terms = this.liveTerms();
    let plan = null;
    try { plan = termViewPlan(terms, terminal, r.label, { area: termAreaPresent(layout()), overlay: typeof openOverlay === "function" }); } catch {}
    if (plan?.mode === "area") {
      try { run("agent.focus", { terminal: plan.terminal }); run("layout.show", { id: plan.id }); termKeys(plan.terminal); c.notify(); return; }
      catch (e) { this.diag(`agent tree: terminal area failed: ${cutHead(String(e?.message ?? e), 120)}`); plan = termViewPlan(terms, terminal, r.label, { overlay: typeof openOverlay === "function" }); }
    }
    if (plan?.mode === "window") {
      try { openOverlay(plan.spec); termKeys(terminal); c.notify(); return; }
      catch (e) { this.diag(`agent tree: terminal window failed: ${cutHead(String(e?.message ?? e), 120)}`); }
    }
    this.agRun("terminal.peek", { terminal }, "터미널을 열지 못했습니다", c);
  }
  // One run command from the row or its menu; a failure is said in the status line and logged.
  agRun(cmd, args, fail, c) {
    let ok = true;
    try { run(cmd, args); }
    catch (e) { ok = false; const msg = cutHead(String(e?.message ?? e), 120); this.diag(`agent tree: ${cmd} failed: ${msg}`); this.say(`${fail}: ${msg}`, true); }
    c.notify();
    return ok;
  }
  openAgMenu(r, c) {
    this.agMenu = { address: r.address };
    c.notify();
  }
  closeAgMenu(c, address) {
    if (!this.agMenu || (address && this.agMenu.address !== address)) return;
    this.agMenu = null;
    c.notify();
  }
  // The small menu under the row (inside the sidebar, like the channel menu): 미리보기 / Herdr에서 열기 / 고정 (only for a terminal with no pane,
  // or always when that is unknown). A click outside it closes it.
  agMenuView(t, r) {
    const items = [
      { id: "peek", label: "미리보기", act: (c) => this.agRun("terminal.peek", { terminal: r.address }, "미리보기를 열지 못했습니다", c) },
      { id: "focus", label: "Herdr에서 열기", act: (c) => this.agRun("agent.focus", { terminal: r.address }, "Herdr에서 열지 못했습니다", c) },
      ...(r.paneless === false ? [] : [{ id: "keep", label: "고정", act: (c) => this.agRun("terminal.keep", { terminal: r.address }, "고정하지 못했습니다", c) }]),
      { id: "close", label: "닫기", danger: true, keep: true, act: (c) => { this.agMenu = { address: r.address, confirm: true }; c.notify(); } },
    ];
    if (this.agMenu?.confirm) return this.agCloseView(t, r);
    return v_flex().id(`ag-menu-${r.address}`).flex_none().mx(6).p(4).gap(1).rounded(8).bg(t.popover ?? t.raised).border(1).border_color(t.border).shadow_md()
      .on_mouse_down("left", stop).on_mouse_down_out((_e, c) => this.closeAgMenu(c, r.address))
      .children(items.map((it) => div().id(`ag-menu-${it.id}`).h(fz(28)).px(8).gap(8).rounded(6).flex().items_center().cursor_pointer().text_size(fz(12)).text_color(it.danger ? t.blocked : t.foreground)
        .on_mouse_down("left", stop).hover((s) => s.bg(t.hover)).on_click((_e, c) => { if (!it.keep) this.agMenu = null; it.act(c); }).child(it.label)));
  }
  agCloseView(t, r) {
    const rows = this.agRows(), at = rows.findIndex((x) => x.address === r.address);
    const leads = at >= 0 && rows[at + 1]?.depth > r.depth;
    const warn = r.hub ? "중재자입니다. 닫으면 이 채널의 에이전트 대화가 끊깁니다."
      : leads ? "아래 서브에이전트를 거느린 리더입니다. 닫으면 팀 작업이 끊깁니다."
      : r.status === "working" ? "지금 작업 중입니다. 닫으면 하던 일이 끊깁니다."
      : r.status === "blocked" ? "답을 기다리는 중입니다. 닫으면 대기 중인 일이 끊깁니다." : "";
    return v_flex().id(`ag-menu-${r.address}`).flex_none().mx(6).p(8).gap(6).rounded(8).bg(t.popover ?? t.raised).border(1).border_color(t.border).shadow_md()
      .on_mouse_down("left", stop).on_mouse_down_out((_e, c) => this.closeAgMenu(c, r.address))
      .child(div().id("ag-close-ask").min_w(0).text_size(fz(11.5)).text_color(t.foreground).child(`"${r.label}" 에이전트를 닫을까요?`))
      .when(Boolean(warn), (el) => el.child(div().id("ag-close-warn").min_w(0).text_size(fz(11)).text_color(t.blocked).child(warn)))
      .child(h_flex().gap(6).justify_end()
        .child(this.button(t, "ag-close-no", "취소", (c) => this.closeAgMenu(c, r.address)))
        .child(this.button(t, "ag-close-yes", "닫기", (c) => this.agClose(r, c), { primary: true, danger: true })));
  }
  agClose(r, c) {
    this.agMenu = null;
    if (this.agRun("terminal.kill", { terminal: r.address }, "에이전트를 닫지 못했습니다", c)) this.agCache = this.agRows().filter((x) => x.address !== r.address);
  }
  // The head line of the Agents panel and the Inbox view.
  navHead(t, title, sub) {
    return h_flex().flex_none().h(fz(44)).px(16).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().min_w(0).truncate().text_size(fz(14)).font_semibold().text_color(t.foreground).child(title))
      .when(Boolean(sub), (el) => el.child(div().flex_none().text_size(fz(10.5)).text_color(t.dim).child(sub)));
  }
  // The Agents panel (read only): the head, one row per live leader (agentRow), then agentsExtra (the append point for more sections).
  agentsPanel(t, v) {
    const { sel } = this.chCur(v);
    const list = sel ? channelLeaders(sel, v.terms, this.data?.leaders, namesMemo(), v.inb?.mineIn) : [];
    const body = v_flex().id("agents-list").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(6);
    const rows = list.map((a) => this.agentRow(t, a));
    return v_flex().id("nav-body").flex_1().min_w(0).min_h(0).h_full()
      .child(this.agentsHead(t, sel, list.length))
      .child((rows.length ? body.children(rows) : body.child(div().p(6).text_size(fz(12)).text_color(t.dim).child(sel?.po ? "이 채널에는 지금 열려 있는 에이전트가 없습니다." : "이 채널에는 코디네이터가 없어 에이전트도 없습니다."))).child(this.tplSection(t, v, sel))) // #224: the templates under the live ones (inside the scrolling list)
      .when(Boolean(this.agentsExtra(t, v)), (el) => el.child(this.agentsExtra(t, v)));
  }
  agentsHead(t, sel, n) { return this.navHead(t, sel ? `# ${sel.name}` : "에이전트", `에이전트 ${n}명`); }
  agentsExtra(t, v) { return null; }
  // #324 (Slack presence for AI sessions): leaderAlert for one leader: its terminal (null = none), the start of its current turn, and its newest report in `items`.
  leadAlert(lead, term, items = []) {
    const addr = term?.address || (this.data?.leaders ?? []).find((l) => l.leader === lead)?.terminal || "";
    let last = "", lastAt = 0;
    for (let i = items.length - 1; i >= 0; i--) { const k = items[i]?.it?.kind; if (k && REPORT_WORD[k] && k !== "auto") { last = k; lastAt = Number(items[i].ms) || 0; break; } }
    return leaderAlert({ status: term ? term.status : "", prompt: this.data?.turns?.[addr]?.prompt, last, lastAt });
  }
  agentRow(t, a) {
    const al = a.working ? this.leadAlert(a.id, { address: a.address, status: "working" }) : null;
    const state = a.waiting ? this.tag(t, (KIND[a.waiting] ?? KIND.other)[0] + " 대기", "blocked") : a.working ? this.tag(t, al?.text ?? "작업 중", "working") : this.tag(t, "쉬는 중", "dim");
    return h_flex().id(`agent-${a.id}`).flex_none().min_h(fz(52)).px(10).py(8).gap(10).items_center().rounded(10).cursor_pointer().on_mouse_down("left", stop)
      .bg(t.raised).border(1).border_color(t.border).hover((s) => s.bg(t.hover)).on_click((_e, c) => { this.peek({ leader: a.id, terminal: a.address }); c.notify(); }).tooltip("눌러서 이 워커의 터미널 보기")
      .child(this.circle(t, tint(t, a.id), initial(a.label)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(6).items_center().child(div().min_w(0).truncate().text_size(fz(12.5)).font_semibold().text_color(t.foreground).child(a.label)).child(state))
        .child(div().min_w(0).truncate().text_size(fz(11)).text_color(t.dim).child(a.title || "아직 보고가 없습니다")))
      .when(a.ms > 0, (el) => el.child(div().flex_none().text_size(fz(10.5)).text_color(t.dim).child(clock(a.ms))));
  }
  // ---- #224: agent templates (view): the 템플릿 part of the Agents panel, its inline editor, the "띄우기" box and the "@<template>" launch ----
  // The cached templates; a stale list starts a read (agents.cjs list) that never blocks drawing or typing. `c` = a context that can spawn.
  tplList(c) {
    const s = this.tpl;
    if (!s.busy && Date.now() - s.at > TPL_TTL_MS) this.tplCall(["list"], c, null);
    return s.list;
  }
  // Runs one agents.cjs command; an answer with the store replaces the cached list, then `done(out)` runs. Redraws only when something changed.
  tplCall(args, c, done) {
    const s = this.tpl, read = args[0] === "list";
    if (read) { if (s.busy) return; s.busy = true; }
    try {
      c.spawn(async (cx) => {
        let out = {};
        try { const r = await exec("node", [AGENTS(), ...args], { timeout: 8000 }); out = JSON.parse(String(r.stdout || "").trim() || "{}"); } catch (e) { out = { ok: false, error: `에이전트 파일을 처리하지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}` }; }
        const before = JSON.stringify([s.list, s.error]);
        if (out.ok && Array.isArray(out.store?.templates)) { s.list = out.store.templates; s.error = ""; } else if (read) s.error = String(out.error || "템플릿을 읽지 못했습니다.");
        s.at = Date.now();
        if (read) s.busy = false;
        try { done?.(out); } catch {}
        if (done || JSON.stringify([s.list, s.error]) !== before) { this.noteReq?.("templates"); try { cx.notify(); } catch {} }
      });
    } catch { if (read) s.busy = false; }
  }
  // Opens the editor for template `x` (null: a new one). The fields are the agents.cjs template fields.
  tplOpen(x, c) {
    if (this.tpl.edit?.busy) return;
    const mk = (value, placeholder) => { const st = InputState.new({ value: String(value ?? ""), placeholder }); st.on("submit", (_e, cx) => this.tplSave(cx)); return st; };
    this.tpl.edit = {
      id: x?.id ?? "", name: mk(x?.name, "예: reviewer (영문 소문자·숫자·-)"), title: mk(x?.title, "예: 코드 리뷰어 (선택)"), role: mk(x?.role, "이 워커가 맡는 일"),
      model: mk(x?.model ?? "sonnet", "예: sonnet, opus, opus[1m]"), account: mk(x?.account, "비우면 기본 계정"), effort: x?.effort ?? "medium", perm: x?.perm ?? "", del: false, error: "", busy: false,
    };
    this.tpl.run = null;
    try { c.timer.after(50, () => { try { this.tpl.edit?.name.focus(); } catch {} }); } catch {}
    c.notify();
  }
  tplClose(c) {
    if (this.tpl.edit?.busy || this.tpl.run?.busy) return;
    this.tpl.edit = null;
    this.tpl.run = null;
    c.notify();
  }
  tplSave(c) {
    const e = this.tpl.edit;
    if (!e || e.busy) return;
    const body = tplPayload({ id: e.id, name: e.name.value(), title: e.title.value(), role: e.role.value(), model: e.model.value(), effort: e.effort, perm: e.perm, account: e.account.value() });
    e.busy = true;
    e.error = "";
    c.notify();
    this.tplCall(["template-save", JSON.stringify(body)], c, (out) => { if (out.ok) { if (this.tpl.edit === e) this.tpl.edit = null; } else { e.error = String(out.error || "템플릿을 저장하지 못했습니다."); e.busy = false; } });
  }
  // Delete asks once more on the same button.
  tplDelete(c) {
    const e = this.tpl.edit;
    if (!e?.id || e.busy) return;
    if (!e.del) { e.del = true; c.notify(); return; }
    e.busy = true;
    e.error = "";
    c.notify();
    this.tplCall(["template-delete", e.id], c, (out) => { if (out.ok) { if (this.tpl.edit === e) this.tpl.edit = null; } else { e.error = String(out.error || "템플릿을 지우지 못했습니다."); e.busy = false; e.del = false; } });
  }
  // The "띄우기" box under a row: the task for a leader of template `x` in the channel on screen.
  tplRunOpen(x, c) {
    if (this.tpl.run?.busy) return;
    const task = InputState.new({ value: "", placeholder: "이 워커에게 맡길 일" });
    task.on("submit", (_e, cx) => this.tplRunGo(cx));
    this.tpl.run = { id: x.id, task, error: "", busy: false };
    this.tpl.edit = null;
    try { c.timer.after(50, () => { try { this.tpl.run?.task.focus(); } catch {} }); } catch {}
    c.notify();
  }
  tplRunGo(c) {
    const r = this.tpl.run, v = this.view();
    const x = this.tpl.list.find((y) => y.id === r?.id);
    if (!r || r.busy || !x) return;
    const { sel } = this.chCur(v);
    if (!sel) { r.error = "채널을 먼저 고르세요."; c.notify(); return; }
    const pre = tplLaunchInput({ template: x, task: r.task.value(), channel: sel, cwd: "-", space: "" });
    if (pre.error) { r.error = pre.error; c.notify(); return; } // the task (and the template) first; the folder is checked in tplLaunch
    if (this.tplLaunch(x, r.task.value(), sel, v.terms, c)) this.tpl.run = null;
    else { r.error = this.msg?.text ?? ""; c.notify(); }
  }
  // The "@" menu rows with the templates added (none in "코디네이터 모름", in an open leader thread, or when the "@" is not at the start of the line: only a line that
  // starts with "@<template>" launches).
  tplItems(items, q, text, c) {
    if (this.viewFresh().pick === PO_OTHER || this.nav?.thread || String(text ?? "").slice(0, q.start).trim()) return items;
    return tplMenu(items, this.tplList(c), q.query);
  }
  // The send hook: a box line "@<template> <task>" whose name no live leader of the room has (`known`) starts a leader of that template in this room's channel.
  // True when the line was taken (started, or refused with a note); false lets the normal send go on.
  tplSend(v, known, c) {
    if (!v || v.pick === PO_OTHER || v.solo) return false;
    let raw = "";
    try { raw = composeChat(this.chat.content()); } catch { return false; }
    const m = tplMention(raw, this.tpl.list, known);
    if (m.kind !== "template") return false;
    if (m.error) { this.say(m.error, true); c.notify(); return true; }
    if (this.pics.length) { this.say("템플릿으로 워커를 띄울 때는 그림·파일을 함께 보낼 수 없습니다.", true); c.notify(); return true; }
    const { rows, sel } = this.chCur(v);
    const ch = (sel?.po === v.pick ? sel : rows.find((x) => x.po === v.pick)) ?? { id: v.pick, name: v.tabs.find((x) => x.id === v.pick)?.label ?? v.pick, space: null, po: v.pick };
    if (this.tplLaunch(m.template, m.task, ch, v.terms, c)) { this.wipe("chat", this.chat); this.menu = null; c.notify(); }
    return true;
  }
  // Starts a leader of template `x` with `task` in channel `ch` (agent-launch.cjs, off the UI thread). The folder is the channel's space folder (an old channel with none: the PO terminal's, else its pane's, else the room's
  // last session folder); the space is the channel's, else the PO terminal's. While it runs and when it ends, a note bubble stands in the channel's room (the '!' command's
  // kind: in-app only, never sent). False (with a toast) when it cannot start.
  // done(note): #324 the phone's answer to a launch it asked for.
  tplLaunch(x, task, ch, terms, c, done = null) {
    const room = ch?.po || "";
    const po = room ? chatTarget(terms, [], room).po : null;
    let cwd = "";
    try {
      const sp = ch?.space ? (spacesNow() ?? []).find((s) => !s.machine && String(s.id) === String(ch.space)) : null; // #226: the channel's space folder first
      cwd = tplCwd({ spaceFolder: sp?.folder ? spaceCwd(sp, panes(), home()) : "", poCwd: po ? (terms ?? []).find((t) => t.address === po)?.cwd : "", paneCwd: po ? (panes() ?? []).find((p) => p.terminal === po)?.cwd : "", roomFolder: room ? this.roomFolders.get(room) : "" });
    } catch {}
    const p = tplLaunchInput({ template: x, task, channel: ch, cwd, space: ch?.space || (room ? poSpaceId(terms, room) : "") });
    if (p.error) { this.say(p.error, true); done?.({ text: p.error, bad: true }); try { c.notify(); } catch {} return false; }
    const head = `@${x.name} ${cutHead(p.input.task, 200)}`;
    const runId = room ? this.record({ text: `${head}\n⏳ 워커를 띄우는 중…`, po: room, kind: "shell", to: "", tos: [] }, "sent") : "";
    this.say(`@${x.name} 워커를 띄우는 중입니다…`);
    this.sentAt2 = Date.now();
    const finish = (cx, out) => {
      const n = tplNote(out, x.name);
      this.dropRun(runId);
      if (room) { this.record({ text: `${head}\n${n.text}`, po: room, kind: "shell", to: "", tos: [] }, "sent"); this.sentAt2 = Date.now(); }
      this.say(n.text.split("\n")[0], n.bad);
      try { done?.(n); } catch {}
      if (!n.bad) { try { this.load(cx); } catch {} }
      this.noteReq?.("template"); try { cx.notify(); } catch {}
    };
    try {
      c.spawn((cx) => (async () => {
        let out = null;
        try { const r = await exec("node", [LAUNCH(), "launch", JSON.stringify(p.input)], { timeout: TPL_LAUNCH_MS }); out = JSON.parse(String(r.stdout || "").trim().split("\n").pop() || "null"); } catch (e) { out = { ok: false, error: cutHead(String(e?.message ?? e), 160) }; }
        finish(cx, out);
      })().catch(() => finish(cx, null)));
    } catch { this.dropRun(runId); this.say("워커를 띄우지 못했습니다.", true); return false; }
    try { c.notify(); } catch {}
    return true;
  }
  // The 템플릿 part under the live leaders: a header with "+ 템플릿", one row per template (@name, title, model · effort · account, 띄우기 / 편집), the inline editor.
  // Only the panel's own styles (the agent row, the dialog card, field, chip and button) are used.
  tplSection(t, v, sel) {
    const s = this.tpl, e = s.edit;
    const field = (state) => Input.new(state).h(fz(30)).px(8).items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_size(fz(12)).text_color(t.foreground);
    const label = (text) => div().text_size(fz(11)).text_color(t.dim).child(text);
    const chip = (id, text, on, fn) => div().id(id).flex_none().max_w(200).truncate().h(fz(24)).px(10).rounded(12).flex().items_center().cursor_pointer().text_size(fz(11.5)).on_mouse_down("left", stop)
      .bg(on ? t.selected : t.raised).border(1).border_color(on ? t.foreground + "40" : t.border).text_color(on ? t.foreground : t.muted)
      .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, c) => { fn(); c.notify(); }).child(text);
    const card = (id) => v_flex().id(id).flex_none().p(16).gap(10).rounded(10).bg(t.chrome).border(1).border_color(t.border).on_mouse_down("left", stop);
    const editor = () => card("tpl-edit")
      .child(div().text_size(fz(14)).font_semibold().text_color(t.foreground).child(e.id ? "템플릿 편집" : "새 템플릿"))
      .child(label("이름 (채널에서 @이름으로 부릅니다)")).child(field(e.name))
      .child(label("제목 (선택)")).child(field(e.title))
      .child(label("역할")).child(field(e.role))
      .child(label("모델")).child(field(e.model))
      .child(label("노력")).child(h_flex().gap(5).flex_wrap().children(TPL_EFFORTS.map((x) => chip(`tpl-ef-${x}`, x, e.effort === x, () => { e.effort = x; }))))
      .child(label("권한")).child(h_flex().gap(5).flex_wrap().child(chip("tpl-pm-none", "지정 안 함", !e.perm, () => { e.perm = ""; })).children(TPL_PERMS.map((x) => chip(`tpl-pm-${x}`, x, e.perm === x, () => { e.perm = x; }))))
      .child(label("계정 (선택)")).child(field(e.account))
      .when(Boolean(e.error), (el) => el.child(div().text_size(fz(11)).text_color(t.blocked).child(e.error)))
      .child(h_flex().gap(8).items_center()
        .when(Boolean(e.id), (el) => el.child(this.button(t, "tpl-del", e.del ? "한 번 더 눌러 삭제" : "삭제", (c) => this.tplDelete(c), { tip: "이 템플릿을 지웁니다(이미 띄운 워커는 그대로입니다)" })))
        .child(div().flex_1())
        .child(this.button(t, "tpl-cancel", "취소", (c) => this.tplClose(c)))
        .child(this.button(t, "tpl-ok", e.busy ? "저장 중…" : "저장", (c) => this.tplSave(c), { primary: true })));
    const runBox = (x) => card(`tpl-run-${x.id}`)
      .child(label(sel ? `할 일 — # ${sel.name} 채널에 @${x.name} 워커를 띄웁니다` : "채널을 먼저 고르세요")).child(field(s.run.task))
      .when(Boolean(s.run.error), (el) => el.child(div().text_size(fz(11)).text_color(t.blocked).child(s.run.error)))
      .child(h_flex().gap(8).justify_end()
        .child(this.button(t, "tpl-run-cancel", "취소", (c) => this.tplClose(c)))
        .child(this.button(t, "tpl-run-ok", "띄우기", (c) => this.tplRunGo(c), { primary: true, disabled: sel ? "" : "채널을 먼저 고르세요" })));
    const row = (x) => h_flex().id(`tpl-${x.id}`).flex_none().min_h(fz(48)).px(8).py(6).gap(10).items_center().rounded(8).bg(t.raised).hover((el) => el.bg(t.hover))
      .child(this.circle(t, tint(t, x.name), initial(x.name)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(6).items_center().child(div().flex_none().text_size(fz(12.5)).font_semibold().text_color(t.foreground).child(`@${x.name}`))
          .when(Boolean(x.title), (el) => el.child(div().min_w(0).truncate().text_size(fz(11)).text_color(t.muted).child(x.title))))
        .child(div().min_w(0).truncate().text_size(fz(11)).text_color(t.dim).child(tplFacts(x))))
      .child(this.button(t, `tpl-go-${x.id}`, "띄우기", (c) => this.tplRunOpen(x, c), { tip: `할 일을 적고 지금 채널에 @${x.name} 워커를 띄웁니다. 채널 입력창에 "@${x.name} 할 일"로 보내도 됩니다` }))
      .child(this.button(t, `tpl-ed-${x.id}`, "편집", (c) => this.tplOpen(x, c)));
    const list = s.list.flatMap((x) => [e?.id === x.id ? editor() : row(x), ...(s.run?.id === x.id ? [runBox(x)] : [])]);
    return v_flex().id("tpl-section").flex_none().pt(10).gap(4)
      .child(h_flex().gap(6).items_center().px(2)
        .child(label(`템플릿 ${s.list.length}개`)).child(div().flex_1())
        .child(this.button(t, "tpl-new", "+ 템플릿", (c) => this.tplOpen(null, c), { tip: "워커 템플릿을 만듭니다. 채널에서 \"@이름 할 일\"로 보내면 그 템플릿으로 워커를 띄웁니다" })))
      .when(Boolean(s.error), (el) => el.child(div().p(6).text_size(fz(11)).text_color(t.blocked).child(s.error)))
      .when(Boolean(e && !e.id), (el) => el.child(editor()))
      .children(list)
      .when(!s.list.length && !e, (el) => el.child(div().p(6).text_size(fz(12)).text_color(t.dim).child("템플릿이 없습니다. '+ 템플릿'으로 만든 뒤 채널에서 \"@이름 할 일\"로 워커를 띄웁니다.")));
  }
  // ---- #224 end (view) ----
  // The Inbox (#219: a to-do list): {rows, past, unread}. `rows` = the leaders waiting on the person or live (inboxSplit; liveness = the Agents panel's leaders),
  // `past` = the newest finished threads (the "지난 스레드" fold), `unread` = what `rows` hold unread (the 받은함 pill). Each channel's timeline and threads come from
  // the per-room caches the channel view also uses (roomTl / roomThreads), so a poll that changed one room's data rebuilds that room only and a frame or a poll
  // with no change rebuilds nothing; the rows of a cached threads entry are kept on it.
  inboxThreads(v) {
    if (v.solo) return { rows: [], past: [], unread: 0, mentions: [] };
    if (this.inFrame?.v === v) return this.inFrame.out; // the sidebar pill and the Inbox view of one frame read the same view: built once
    const chans = this.chCur(v).rows.filter((c) => c.po);
    let tseen = {}, rseen = {};
    try { tseen = this.lateGet(THREAD_SEEN_KEY) ?? {}; } catch {} // #255: with the seeds view() queued
    try { rseen = sharedNow(SEEN_KEY) ?? {}; } catch {}
    const { leaders, all, mineIn, poData, ph } = v.inb; // made by view() for this frame (no second asks() / leaderOwner pass)
    const waitsBy = {};
    for (const a of all) (waitsBy[a.owner] ??= []).push({ leader: a.s.leader, ts: a.item?.ts ?? "", kind: a.kind });
    const sums = this.data?.leaders ?? [];
    const now = Date.now();
    // Not shown (only the pill reads it): a frame builds at most INBOX_LAZY_ROOMS channels' timelines; a channel left for later keeps its last rows and the
    // next frame (pinTick's redraw) goes on, so the first frame does not build every channel's history.
    // #291: and, in either case, no new channel timeline once the draw is past DRAW_BUDGET_MS (after the first one: it always goes on) - the body and the sidebar share one
    // draw, and every channel's history rebuilt at once (new data for all of them) is what the host cut off.
    let budget = this.mained && this.nav?.section === "inbox" ? Infinity : INBOX_LAZY_ROOMS, lag = false, built = 0;
    const parts = [], mparts = [];
    for (const c of chans) {
      const id = c.po, wl = waitsBy[id] ?? [];
      if ((!(budget > 0) || !roomBuildOk(built, this.rOpen, Date.now())) && !(this.tlCache.get(id) ?? []).some((x) => x.key === this.roomTlKey(id, leaders, mineIn, wl, now, false))) {
        lag = true;
        parts.push(this.inRows.get(c.id) ?? []);
        mparts.push((this.inMent ??= new Map()).get(c.id) ?? []);
        continue;
      }
      const n0 = this.tlCache.get(id)?.[0];
      const memo = this.roomTl(id, leaders, poData[id] ?? [], mineIn, wl, now, false);
      if (memo !== n0 && this.tlCache.get(id)?.[0] === memo) { budget--; built++; } // built just now (a hit is an entry that was already there)
      const sn = {};
      for (const l of (memo.leads ??= roomLeaders(memo.out))) sn[l.id] = Math.max(Number(tseen?.[`${id}|${l.id}`] ?? rseen?.[id]) || 0, ph?.rooms[id] ?? 0, ph?.leads[l.id] ?? 0); // #324: and the phone's reads
      const th = this.roomThreads(id, memo.key, () => tlRetime(memo.out, now), mineIn, sn); // retimed only when the threads are rebuilt
      const rowsOf = (th.rowsOf ??= new Map()); // per channel: two channels on one PO room (should dedupeChannels ever let one through) never swap them every frame
      if (!rowsOf.has(c.id)) rowsOf.set(c.id, inboxRowsOf(c, th.out));
      const rows = rowsOf.get(c.id);
      this.inRows.set(c.id, rows);
      parts.push(rows);
      const mentOf = (th.mentOf ??= new Map()); // #324 the 멘션 chip's rows, kept with the threads like rowsOf
      if (!mentOf.has(c.id)) mentOf.set(c.id, inboxMentionsOf(c, th.out, sn));
      (this.inMent ??= new Map()).set(c.id, mentOf.get(c.id));
      mparts.push(mentOf.get(c.id));
      (this.inTh ??= new Map()).set(c.id, th.out); // #324 the search reads these (a channel left for later keeps its last threads)
    }
    if (lag) { this.dirty = true; this.dirtyWhy ||= "lag"; } // pinTick draws again shortly: the channels left out are built then
    const live = inboxLive(chans, v.terms, sums);
    const lk = [...live].join(",");
    const m = this.inMemo;
    let out;
    if (m && m.lk === lk && m.parts.length === parts.length && m.parts.every((x, i) => x === parts[i]) && m.mparts?.length === mparts.length && m.mparts.every((x, i) => x === mparts[i])) out = m.out;
    else {
      const split = inboxSplit(inboxOrder(parts.flat()), live);
      out = { ...split, unread: split.rows.reduce((n, r) => n + (Number(r.unread) || 0), 0), mentions: inboxMentions(mparts) };
      this.inMemo = { parts, mparts, lk, out };
    }
    this.inFrame = { v, out };
    return out;
  }
  // Is the window wide enough for the Inbox list and an open thread side by side? (An unknown width counts as wide.)
  inboxWide() {
    const w = Number(this.winW);
    return !(w > 0) || w - (this.narrow ? SLIM_W : this.roomWidthNow()) >= INBOX_SPLIT_W;
  }
  // #324 the Inbox search's hits for the words typed, over the threads inboxThreads kept per channel; rebuilt only when the words or a channel's threads changed.
  inboxSearch(v, q) {
    const chans = this.chCur(v).rows.filter((c) => c.po), ths = chans.map((c) => this.inTh?.get(c.id) ?? null), ids = chans.map((c) => c.id).join(",");
    const m = this.srMemo;
    if (m && m.q === q && m.ids === ids && m.ths.every((x, i) => x === ths[i])) return m.out;
    const out = inboxMentions(chans.map((c, i) => inboxSearchOf(c, ths[i], q)), SEARCH_MAX);
    this.srMemo = { q, ids, ths, out };
    return out;
  }
  // The Inbox view (master-detail): #219 makes it a to-do list. The leaders waiting on the person, then the live ones (avatar, leader, "스레드 · #채널", the newest line, time,
  // unread, waiting), then one "지난 스레드" fold (closed by default) with the newest finished threads; the opened thread is in the right pane (threadView). Only those
  // rows are drawn. A narrow window shows one of the two: the thread replaces the list and has a back button.
  inboxView(t, v, cx) {
    const all = this.inboxThreads(v), fk = this.inFilter ?? "all";
    const rows = inboxFilter(all.rows, fk), past = inboxFilter(all.past, fk); // #226: 전체 / 기다림 / 안 읽음
    const counts = inboxCounts(all.rows), ments = all.mentions ?? [], q = String(this.srchQ ?? "").trim(), srOn = Boolean(q) && Boolean(this.srch);
    const hits = srOn ? this.inboxSearch(v, q) : [], mentOn = !srOn && fk === "mention";
    counts.mention = ments.filter((x) => x.unread).length; // #324: the chip counts the unread answers, like Slack's mention badge
    const names = new Map(this.chCur(v).rows.map((c) => [c.id, c.name]));
    const pos = new Map(this.chCur(v).rows.map((c) => [c.id, c.po]));
    const open = Boolean(this.nav.thread), wide = this.inboxWide();
    const on = open ? `${this.nav.channel}|${this.nav.thread}` : "";
    const item = (r, faded = false) => {
      const sel = r.key === on, kind = r.waiting ? (KIND[r.waiting] ?? KIND.other)[0] : "";
      return h_flex().id(`inbt-${tlId(r.key)}`).flex_none().px(12).py(9).gap(10).items_center().rounded(10).cursor_pointer().on_mouse_down("left", stop)
        .bg(sel ? t.selected : t.chrome).hover((s) => s.bg(sel ? t.selected : t.hover)).on_click((_e, c) => this.openInboxItem(r, c)).tooltip("눌러서 이 스레드를 오른쪽에 열기")
        .when(faded && !sel, (s) => s.opacity(0.75))
        .child(this.avatar(t, r.lead))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().min_w(0).gap(6).items_center()
            .child(div().min_w(0).truncate().text_size(fz(12.5)).font_semibold().text_color(tint(t, r.lead)).child(shortName(r.lead)))
            .child(div().flex_1())
            .child(div().flex_none().text_size(fz(10)).text_color(t.dim).child(clock(r.ms))))
          .child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(threadSourceLine(r.source, names.get(r.channel) ?? r.channel)))
          .child(h_flex().min_w(0).gap(6).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(fz(11.5)).text_color(t.muted).child(r.preview || "(내용 없음)"))
            .when(Boolean(kind), (el) => el.child(this.tag(t, `${kind} 기다림`, "blocked")))
            .when(threadDraftKept(this.roomDrafts, this.draftRoom, pos.get(r.channel), r.lead, `lead:${r.lead}`), (el) => el.child(this.draftTag(t))) // #277: openInboxItem keys it by the name
            .when(!faded && r.unread > 0, (el) => el.child(this.navPill(t, String(r.unread), t.working))))); // a finished thread's unread is not a to-do
    };
    // #324 a 멘션 row (Slack's Mentions): the leader, when, where and from which device, the line the person sent, and the leader's newest answer after it (or its state).
    // A click opens that leader's thread scrolled to the line (tCard).
    const MSTATE = { wait: ["답 기다림", "working"], failed: ["보내지 못함", "blocked"] };
    const mrow = (x) => {
      const sel = `${x.channel}|${x.lead}` === on, st = MSTATE[x.state];
      return v_flex().id(`inbm-${tlId(x.key)}`).flex_none().px(12).py(9).gap(3).rounded(10).cursor_pointer().on_mouse_down("left", stop)
        .bg(sel ? t.selected : x.unread ? t.raised : t.chrome).hover((s) => s.bg(sel ? t.selected : t.hover)).tooltip("눌러서 이 워커 스레드의 그 말로 가기")
        .on_click((_e, c) => { this.tCard = x.ekey; this.openInboxItem(x, c); })
        .child(h_flex().min_w(0).gap(8).items_center()
          .child(this.avatar(t, x.lead))
          .child(div().min_w(0).truncate().text_size(fz(12.5)).font_semibold().text_color(tint(t, x.lead)).child(shortName(x.lead)))
          .child(div().flex_1().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(`#${names.get(x.channel) ?? x.channel} · ${x.phone ? "폰에서" : "데스크에서"}`))
          .child(div().flex_none().text_size(fz(10)).text_color(t.dim).child(clock(x.ms))))
        .child(div().min_w(0).truncate().text_size(fz(11.5)).text_color(t.foreground).child(`나: @${shortName(x.lead)} ${x.text || "(첨부)"}`))
        .child(h_flex().min_w(0).gap(6).items_center()
          .when(Boolean(x.reply), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(fz(11.5)).text_color(t.muted).when(x.unread, (d) => d.font_semibold().text_color(t.foreground)).child(`↳ ${x.reply?.preview || "(내용 없음)"}`)))
          .when(!x.reply && Boolean(st), (el) => el.child(this.tag(t, st[0], st[1])))
          .when(x.unread, (el) => el.child(this.navPill(t, "새 답", t.working))));
    };
    // #324 a search hit (Slack's search results): who wrote it, in which channel and leader thread, when, and the words found in bold; a click opens that line
    const srow = (x) => {
      const sel = `${x.channel}|${x.lead}` === on, who = x.who === "me" ? "나" : x.who === "po" ? "코디네이터" : shortName(x.lead);
      return v_flex().id(`inbs-${tlId(x.key)}`).flex_none().px(12).py(9).gap(3).rounded(10).cursor_pointer().on_mouse_down("left", stop)
        .bg(sel ? t.selected : t.chrome).hover((s) => s.bg(sel ? t.selected : t.hover)).tooltip("눌러서 이 워커 스레드의 그 말로 가기")
        .on_click((_e, c) => { this.tCard = x.ekey; this.openInboxItem(x, c); })
        .child(h_flex().min_w(0).gap(8).items_center()
          .child(this.avatar(t, x.lead))
          .child(div().flex_none().text_size(fz(12.5)).font_semibold().text_color(x.who === x.lead ? tint(t, x.lead) : t.foreground).child(who))
          .child(div().flex_1().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(`#${names.get(x.channel) ?? x.channel} · ${shortName(x.lead)} 스레드${x.phone ? " · 폰에서" : ""}`))
          .child(div().flex_none().text_size(fz(10)).text_color(t.dim).child(clock(x.ms))))
        .child(h_flex().min_w(0).items_center().text_size(fz(11.5)).text_color(t.muted)
          .when(Boolean(x.snip.pre), (el) => el.child(div().flex_none().child(x.snip.pre)))
          .when(Boolean(x.snip.hit), (el) => el.child(div().flex_none().px(1).rounded(3).font_semibold().text_color(t.foreground).bg(t.working + "33").child(x.snip.hit)))
          .child(div().flex_1().min_w(0).truncate().child(x.snip.post)));
    };
    const sbox = !this.srch ? null : h_flex().id("inbox-search").min_w(0).mx(12).mt(8).h(fz(28)).px(8).gap(6).items_center().rounded(6).border(1).border_color(t.input).bg(t.background)
      .child(svg(ICON("search")).size(fz(13)).text_color(t.dim).flex_none())
      .child(div().flex_1().min_w(0).child(Input.new(this.srch).text_size(fz(12)).text_color(t.foreground)))
      .when(srOn, (el) => el.child(div().id("inbox-search-clear").flex_none().px(4).cursor_pointer().on_mouse_down("left", stop).text_size(fz(13)).text_color(t.dim).hover((s) => s.text_color(t.foreground))
        .tooltip("검색 지우기").on_click((_e, c) => { try { this.srch.set_value(""); } catch {} this.srchQ = ""; c.notify(); }).child("×")));
    if (on && this.inPastAuto !== on && past.some((r) => r.key === on)) { this.inPast = true; this.inPastAuto = on; } // the opened thread shows in its fold once; the toggle still closes it
    const pastOpen = this.inPast;
    const fold = h_flex().id("inbox-past").flex_none().h(fz(30)).mt(6).px(10).gap(6).items_center().rounded(6).cursor_pointer().on_mouse_down("left", stop)
      .hover((s) => s.bg(t.hover)).on_click((_e, c) => { this.inPast = !this.inPast; c.notify(); }).tooltip(`끝난 워커의 최근 스레드 ${INBOX_PAST_MAX}개까지 (더 오래된 것은 채널에서 봅니다)`)
      .child(svg(ICON(pastOpen ? "chevron-down" : "chevron-right")).size(fz(12)).text_color(t.dim).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(fz(11)).font_semibold().text_color(t.dim).child(`지난 스레드 ${past.length}개`));
    // #225 look (segmented chips) over #226 behavior (전체 / 기다림 / 안 읽음 with counts, applied to the live rows and the past fold, next unread)
    const fchip = (k, label) => div().id(`inbf-${k}`).min_w(0).h(fz(22)).px(7).flex().items_center().rounded(11).cursor_pointer().overflow_hidden().on_mouse_down("left", stop)
      .bg(fk === k ? t.selected : t.raised).hover((s) => s.bg(fk === k ? t.selected : t.hover))
      .on_click((_e, c) => { this.inFilter = k; c.notify(); })
      .child(div().min_w(0).truncate().text_size(fz(11)).font_semibold().text_color(fk === k ? t.foreground : t.muted).child(k === "mention" && !counts[k] ? label : `${label} ${counts[k]}`));
    // The next-unread button is a compact icon pinned at the right end (flex_none); the chips take the rest and clip, so the row never sticks out of the list column.
    const next = nextUnread(all.rows, on), jump = div().id("inbox-next").flex_none().w(fz(24)).h(fz(22)).flex().items_center().justify_center().rounded(11).cursor_pointer().on_mouse_down("left", stop)
      .bg(t.raised).hover((s) => s.bg(t.hover)).when(!next, (s) => s.opacity(0.5)).tooltip("다음 안 읽음으로")
      .on_click((_e, c) => { if (next) this.openInboxItem(next, c); })
      .child(div().text_size(fz(13)).font_semibold().text_color(t.muted).child("›"));
    const chips = h_flex().id("inbox-filter-chips").flex_1().min_w(0).overflow_hidden().gap(4).items_center().child(fchip("all", "전체")).child(fchip("waiting", "기다림")).child(fchip("unread", "안 읽음")).child(fchip("mention", "멘션"));
    const allRead = div().id("inbox-read-all").flex_none().w(fz(24)).h(fz(22)).flex().items_center().justify_center().rounded(11).cursor_pointer().on_mouse_down("left", stop)
      .bg(t.raised).hover((s) => s.bg(t.hover)).when(!counts.unread, (s) => s.opacity(0.5)).tooltip("모두 읽음으로 표시") // #420
      .on_click((_e, c) => this.markAllRead(v, c))
      .child(svg(OWN("check")).size(fz(13)).text_color(t.muted));
    const bar = h_flex().id("inbox-filter").min_w(0).px(12).pt(8).pb(2).gap(4).items_center().child(chips).child(allRead).child(jump);
    const body = srOn ? v_flex().id("inbox-hits").flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(2).children(hits.map(srow))
        .when(!hits.length, (el) => el.child(div().p(6).text_size(fz(12)).text_color(t.dim).child(`‘${q.slice(0, 40)}’에 맞는 메시지가 없습니다.`)))
      : mentOn ? v_flex().id("inbox-ment").flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(2).children(ments.map(mrow))
        .when(!ments.length, (el) => el.child(div().p(6).text_size(fz(12)).text_color(t.dim).child(this.data ? "워커에게 @로 보낸 말이 아직 없습니다." : "불러오는 중…")))
      : v_flex().id("inbox-all").flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(2)
      .children(rows.map((r) => item(r)))
      .when(!rows.length, (el) => el.child(div().p(6).text_size(fz(12)).text_color(t.dim).child(this.data ? (fk === "all" ? "지금 나를 기다리거나 일하는 워커가 없습니다." : "이 조건의 스레드가 없습니다.") : "불러오는 중…")))
      .when(past.length > 0, (el) => el.child(fold))
      .when(past.length > 0 && pastOpen, (el) => el.children(past.map((r) => item(r, true))));
    const list = v_flex().id("inbox-list").min_h(0).h_full().when(wide, (el) => el.flex_none().w(INBOX_LIST_W).border_r(1).border_color(t.border)).when(!wide, (el) => el.flex_1().min_w(0))
      .child(this.navHead(t, "받은함", srOn ? `결과 ${hits.length}${hits.length >= SEARCH_MAX ? "+" : ""}개` : mentOn ? (ments.length ? `멘션 ${ments.length}개` : "") : rows.length ? `스레드 ${rows.length}개` : ""))
      .when(Boolean(sbox), (el) => el.child(sbox))
      .when(!srOn, (el) => el.child(bar))
      .child(body);
    const detail = open ? this.threadView(t, v, cx)
      : v_flex().id("inbox-pick").flex_1().min_h(0).min_w(0).items_center().justify_center().child(div().text_size(fz(12)).text_color(t.dim).child("왼쪽에서 스레드를 고르면 여기에 열립니다."));
    const right = v_flex().id("nav-body").flex_1().min_w(0).min_h(0).h_full().child(detail);
    return h_flex().id("inbox-split").flex_1().min_w(0).min_h(0).h_full().items_stretch()
      .when(wide || !open, (el) => el.child(list))
      .when(wide || open, (el) => el.child(right));
  }
  // The UI mode's whole screen: the top line, the sidebar (wide or narrow, with the width grip) and the body chosen by this.nav.section.
  mainShell(t, v, cx) {
    const sec = this.nav.section;
    this.shellOn = true; // #233
    this.kbScan();
    this.spGit(); // #241: the 스페이스 rows' ahead/behind counts: #313 only noted here, read after the draw (spGitRun)
    this.step("shell"); this.budget();
    // #226: each body is a rounded panel (channelBody makes its own panels) on the tinted window background
    const body = sec === "inbox" ? this.shellPanel(t, "inbox-panel", this.inboxView(t, v, cx)) : sec === "agents" ? this.shellPanel(t, "agents-panel", this.agentsPanel(t, v)) : this.channelBody(t, v, cx);
    this.step("body");
    const nav = this.narrow ? this.navSlim(t, v) : this.navRail(t, v); // #280: built here (after the body, as before) so its time is its own checkpoint
    this.step("nav");
    return v_flex().size_full().min_h(0).relative().bg(t.shell).p(SHELL_PAD).text_size(fz(13))
      .on_window_mouse_move((e, c) => this.pointer(e, c))
      .on_window_mouse_up("left", (e, c) => this.pointerUp(c, e))
      .on_size_change((size, c) => this.onSize(size.width - 2 * SHELL_PAD, c)) // the column math sees the width inside the outer padding
      .on_key_down((e, c) => this.navKey(e, c))
      .when(Boolean(this.navH), (el) => el.track_focus(this.navH)) // #233: the shell itself can hold the keyboard, so Esc reaches navKey after any press inside it
      .on_mouse_down_out(() => { this.pressOut = true; }) // #233: a press outside the mod (a terminal, the tabs): its release must not take the keyboard
      .on_hover((h) => { this.shellHover = h; }) // on_mouse_down_out goes by bounds, so a press on a window drawn over the shell (설정 창) counts as inside it
      .when(Boolean(this.error), (el) => el.child(div().px(14).pb(6).text_size(fz(11)).text_color(t.blocked).max_h(48).overflow_hidden().child(this.error)))
      .child(h_flex().flex_1().min_h(0).items_stretch().child(nav).child(this.narrow ? div().flex_none().w(5) : this.roomGrip(t)).child(body))
      .when(Boolean(this.qs), (el) => el.child(this.qsView(t)))
      .when(Boolean(this.chDlg), (el) => el.child(this.chDlg.mode === "edit" ? this.chEditDialog(t) : this.chDlg.mode === "del" ? this.chDelDialog(t) : this.chDialog(t)))
      .when(Boolean(this.usageP), (el) => el.child(this.usagePanel(t)))
      .when(Boolean(this.msg), (el) => el.child(h_flex().id("inbox-msg-layer").absolute().top(NOTICE_TOP).left(0).right(0).px(14).justify_center()
        .child(div().id("inbox-msg").max_w(NOTICE_MAX_W).px(12).py(5).rounded(6).bg(t.chrome).shadow_md().text_size(fz(11.5)).cursor_pointer().text_color(this.msg.bad ? t.blocked : t.working)
          .on_mouse_down("left", stop).on_click((_e, c) => { this.msg = null; c.notify(); }).tooltip("눌러서 닫기").child(soloWords(this.msg.text)))));
  }
  // ---- the new-channel dialog ("+"): a name and a space (or none). It only writes channels.json; no PO and no space is started.
  openChDlg(c) {
    if (this.chDlg) return;
    const name = InputState.new({ value: "", placeholder: "예: 결제 개선" });
    name.on("submit", (_e, cx) => this.chCreate(cx));
    const segs = this.usageSegs ?? [];
    const sel = segs.find((x) => x.selected);
    this.chDlg = { name, space: "", acct: segs.length >= 2 ? (sel?.id ?? "default") : "", error: "", busy: false };
    try { c.timer.after(50, () => { try { this.chDlg?.name.focus(); } catch {} }); } catch {}
    c.notify();
  }
  // ---- #324: the quick switcher (Cmd+K / Ctrl+K), as Slack's "Jump to": type part of a leader's or a channel's name, Up/Down to pick, Enter or a click opens it.
  // Empty: the waiting and unread threads first, then the recent ones (quickRows). A thread opens in the Inbox's right pane, a channel as the channel.
  openQs(c) {
    if (this.qs) { try { this.qs.st.focus(); } catch {} return; }
    const st = InputState.new({ value: "", placeholder: "워커나 채널 이름으로 이동" });
    st.on("change", (_e, cx) => { if (!this.qs) return; let q = ""; try { q = String(st.value() ?? ""); } catch {} if (q !== this.qs.q) { this.qs.q = q; this.qs.sel = 0; } cx.notify(); });
    st.on("submit", (_e, cx) => this.qsGo(null, cx));
    this.qs = { st, q: "", sel: 0, moved: null };
    this.chMenu = null; this.agMenu = null; this.spMenu = null; this.rxMenu = null;
    try { c.timer.after(50, () => { try { this.qs?.st.focus(); } catch {} }); } catch {}
    c.notify();
  }
  qsItems() {
    if (!this.qs) return [];
    let v; try { v = this.view(); } catch { return []; }
    const all = this.inboxThreads(v);
    return quickRows([...(all.rows ?? []), ...(all.past ?? [])], this.chCur(v).rows, this.qs.q, (l) => shortName(l));
  }
  // Up / Down: the key event (qsKey) or the host action (MENU_BINDINGS), whichever arrives first; the other route skips the same press (see menuMove).
  qsMove(down, c, via = "key") {
    const q = this.qs;
    if (!q) return;
    try { c.stop_propagation(); } catch {}
    const key = down ? "down" : "up";
    if (q.moved && q.moved.key === key && q.moved.via !== via) return;
    q.moved = { key, via };
    const n = this.qsItems().length;
    if (n) q.sel = (q.sel + (down ? 1 : n - 1)) % n;
    c.notify();
  }
  qsGo(it, c) {
    const items = it ? null : this.qsItems();
    const x = it ?? items[Math.min(this.qs?.sel ?? 0, items.length - 1)];
    if (!x) return;
    this.qs = null;
    if (x.kind === "channel") this.openChannel(x.row, c); else this.openInboxItem(x.row, c);
  }
  qsKey(e, c) {
    if (!this.qs) return;
    const k = String(e?.key ?? "").toLowerCase();
    if (k === "down" || k === "up") this.qsMove(k === "down", c, "key");
    else if (k === "escape") { this.qs = null; try { c.stop_propagation(); } catch {} c.notify(); }
  }
  qsView(t) {
    const q = this.qs;
    q.moved = null; // a new draw ends the press qsMove was keeping from moving twice
    const items = this.qsItems();
    if (q.sel >= items.length) q.sel = Math.max(0, items.length - 1);
    const row = (x, i) => {
      const on = i === q.sel, r = x.row;
      const mark = x.kind === "channel" ? svg(OWN("hash")).size(fz(14)).text_color(t.muted).flex_none() : svg(OWN("bot")).size(fz(14)).text_color(t.muted).flex_none();
      return h_flex().id(`qs-${x.key}`).h(fz(32)).px(10).gap(8).items_center().rounded(6).cursor_pointer().on_mouse_down("left", stop)
        .bg(on ? t.selected : t.chrome).hover((s) => s.bg(on ? t.selected : t.hover))
        .on_click((_e, c) => this.qsGo(x, c))
        .child(mark)
        .child(div().flex_none().max_w(260).truncate().text_size(fz(12.5)).font_semibold().text_color(t.foreground).child(x.label))
        .child(div().flex_1().min_w(0).truncate().text_size(fz(11)).text_color(t.dim).child(x.sub))
        .when(x.kind === "thread" && Boolean(r.waiting), (el) => el.child(div().flex_none().text_size(fz(10.5)).font_semibold().text_color(t.blocked).child("기다림")))
        .when(x.kind === "thread" && r.unread > 0, (el) => el.child(this.navPill(t, String(r.unread), t.working)));
    };
    const card = v_flex().id("qs-card").w(520).max_w_full().p(10).gap(6).rounded(12).bg(t.chrome).border(1).border_color(t.border).shadow_md().on_mouse_down("left", stop)
      .key_context(MENU_CTX).on_action("inbox_menu_up", (_e, c) => this.qsMove(false, c, "action")).on_action("inbox_menu_down", (_e, c) => this.qsMove(true, c, "action"))
      .on_key_down((e, c) => this.qsKey(e, c))
      .child(h_flex().h(fz(34)).px(10).gap(8).items_center().rounded(8).border(1).border_color(t.input).bg(t.background)
        .child(svg(ICON("search")).size(fz(14)).text_color(t.dim).flex_none())
        .child(div().flex_1().min_w(0).child(Input.new(q.st).text_size(fz(13)).text_color(t.foreground))))
      .child(items.length
        ? v_flex().id("qs-list").gap(1).max_h(360).overflow_y_scrollbar().children(items.map(row))
        : div().px(10).py(8).text_size(fz(11.5)).text_color(t.dim).child("맞는 워커나 채널이 없습니다."))
      .child(div().px(4).text_size(fz(10.5)).text_color(t.dim).child("↑↓ 고르기 · Enter 열기 · Esc 닫기 · ⌥⇧↓ 다음 안 읽음"));
    return v_flex().id("qs-layer").absolute().top(0).left(0).right(0).bottom(0).items_center().pt(70).px(14).bg(t.chrome + "99")
      .on_mouse_down("left", (_e, c) => { c.stop_propagation(); this.qs = null; c.notify(); }).child(card);
  }
  // #324 mute (Slack's 알림 끄기): mute.json (inbox.cjs readMute / writeMute), shared with the phone through the bridge. A muted channel or leader
  // sends no phone push and is dimmed here with a crossed bell; its unread count still shows.
  muted(kind, id) { const m = this.data?.mute; return Boolean(id && (kind === "channel" ? m?.channels : m?.leads)?.includes(id)); }
  setMute(kind, id, on, c) {
    this.chRun(["mute", kind, id, on ? "1" : "0"], c, (out) => {
      if (!out.mute) { this.say(String(out.error || "알림 설정을 저장하지 못했습니다."), true); return; }
      this.data = { ...this.data, mute: out.mute };
      this.say(on ? "알림을 껐습니다. 폰 알림도 오지 않습니다." : "알림을 다시 켰습니다.");
    });
  }
  muteMark(t) { return svg(OWN("bell-off")).size(fz(12)).text_color(t.dim).flex_none(); }
  closeChDlg(c) {
    if (this.chDlg?.busy) return;
    this.chDlg = null;
    c.notify();
  }
  chCreate(c) {
    const d = this.chDlg;
    if (!d || d.busy || d.mode) return;
    const name = String(d.name.value() ?? "").trim();
    const pre = createChannel(cleanChannels(this.data?.channels), { name, space: d.space, account: d.acct });
    if (pre.error) { d.error = pre.error; c.notify(); return; }
    d.busy = true;
    d.error = "";
    c.notify();
    c.spawn(async (cx) => {
      try {
        const args = [HELPER(), "channel-add", name, d.space || ""];
        if (d.acct) args.push(d.acct);
        const r = await exec("node", args, { timeout: 8000 });
        const out = JSON.parse(r.stdout || "{}");
        if (out.channel) {
          if (this.data && Array.isArray(out.channels)) this.data = { ...this.data, channels: out.channels };
          this.nav = { section: "channel", channel: out.channel.id, thread: null };
          this.chDlg = null;
          this.load(cx);
        } else { d.error = String(out.error || "채널을 만들지 못했습니다."); d.busy = false; }
      } catch (e) { d.error = `채널을 만들지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`; d.busy = false; }
      this.noteReq?.("channel"); try { cx.notify(); } catch {}
    });
  }
  chDialog(t) {
    const d = this.chDlg;
    const list = this.liveSpaces();
    const chip = (id, label, on) => div().id(`chsp-${id || "none"}`).flex_none().max_w(200).truncate().h(fz(24)).px(10).rounded(12).flex().items_center().cursor_pointer().text_size(fz(11.5)).on_mouse_down("left", stop)
      .bg(on ? t.selected : t.raised).border(1).border_color(on ? t.foreground + "40" : t.border).text_color(on ? t.foreground : t.muted)
      .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, c) => { d.space = id; this.keepTyping(d.name); c.notify(); }).child(label);
    const segs = this.usageSegs ?? [];
    const achip = (s) => { const id = s.id ?? "default", on = d.acct === id; return div().id(`chac-${id}`).flex_none().max_w(260).truncate().h(fz(24)).px(10).rounded(12).flex().items_center().cursor_pointer().text_size(fz(11.5)).on_mouse_down("left", stop)
      .bg(on ? t.selected : t.raised).border(1).border_color(on ? t.foreground + "40" : t.border).text_color(on ? t.foreground : t.muted).tooltip(s.account ? `${s.label} · ${s.account}` : s.label)
      .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click((_e, c) => { d.acct = id; this.keepTyping(d.name); c.notify(); }).child(s.account ? `${s.label} · ${s.account}` : s.label); };
    const card = v_flex().id("ch-dlg").w(420).max_w_full().p(20).gap(12).rounded(12).bg(t.chrome).border(1).border_color(t.border).shadow_md().on_mouse_down("left", stop)
      .child(div().text_size(fz(15)).font_semibold().text_color(t.foreground).child("새 채널"))
      .child(div().text_size(fz(11)).text_color(t.dim).child("이름"))
      .child(Input.new(d.name).h(fz(30)).px(8).items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_size(fz(12)).text_color(t.foreground))
      .child(div().text_size(fz(11)).text_color(t.dim).child("스페이스"))
      .child(h_flex().gap(5).flex_wrap().child(chip("", "스페이스 없음", !d.space)).children((list ?? []).map((s) => chip(s.id, s.name, d.space === s.id))))
      .when(list === null, (el) => el.child(div().text_size(fz(10.5)).text_color(t.dim).child("스페이스 목록을 읽지 못했습니다.")))
      .when(segs.length >= 2 && Boolean(d.acct), (el) => el.child(div().text_size(fz(11)).text_color(t.dim).child("Claude 계정"))
        .child(h_flex().gap(5).flex_wrap().children(segs.map(achip))))
      .when(Boolean(d.error), (el) => el.child(div().text_size(fz(11)).text_color(t.blocked).child(d.error)))
      .child(div().text_size(fz(10.5)).text_color(t.dim).child("채널은 이름, 스페이스, 계정만 기록합니다. 코디네이터는 켤 때 이 계정으로 시작합니다."))
      .child(h_flex().gap(8).justify_end()
        .child(this.button(t, "ch-dlg-cancel", "취소", (c) => this.closeChDlg(c)))
        .child(this.button(t, "ch-dlg-ok", d.busy ? "만드는 중…" : "만들기", (c) => this.chCreate(c), { primary: true })));
    return h_flex().id("ch-dlg-layer").absolute().top(0).left(0).right(0).bottom(0).items_center().justify_center().p(14).bg(t.chrome + "CC")
      .on_mouse_down("left", (_e, c) => { c.stop_propagation(); }).child(card);
  }
  // ---- #219: edit, archive and delete a channel (right-click menu on a sidebar row, the 편집 button in the header, the edit dialog)
  // Runs one channels.json command of the helper; the file's list it answers with replaces this.data.channels at once, then `done(out, cx)` runs.
  chRun(args, c, done) {
    c.spawn(async (cx) => {
      let out = {};
      try { const r = await exec("node", [HELPER(), ...args], { timeout: 8000 }); out = JSON.parse(r.stdout || "{}"); } catch (e) { out = { error: `채널 파일을 고치지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}` }; }
      if (this.data && Array.isArray(out.channels)) { this.data = { ...this.data, channels: out.channels }; this.chTick++; } // a load that began before this write holds the older list (see load)
      try { done(out, cx); } catch {}
      this.noteReq?.("channel"); try { cx.notify(); } catch {}
    });
  }
  openChMenu(ch, c) {
    this.chMenu = { id: ch.id };
    this.chMenuArm = null;
    c.notify();
  }
  closeChMenu(c, id) {
    if (!this.chMenu || (id && this.chMenu.id !== id)) return;
    this.chMenu = null;
    c.notify();
  }
  // 코디네이터 끄기: closes the pane of the channel's coordinator terminal. The first click arms it (the menu stays open with "한 번 더 눌러 끄기"), the second closes.
  chStop(ch, v, c) {
    if (this.chMenuArm !== ch.id) { this.chMenuArm = ch.id; this.chMenu = { id: ch.id, stopAsk: ch.id }; c.notify(); return; }
    this.chMenuArm = null;
    const [text, bad] = this.stopCoordinator(ch, v.terms ?? []);
    this.say(text, bad);
    c.notify();
  }
  // Shared by the desk menu and the phone's ch-stop: closes the coordinator's pane; returns [text, bad].
  stopCoordinator(ch, terms) {
    const addr = poList(terms).find((x) => x.id === ch.po)?.address;
    let pane = "";
    try { pane = (panes() ?? []).find((p) => p.terminal === addr)?.pane ?? ""; } catch {}
    if (!addr || !pane) return ["코디네이터 터미널을 찾지 못했습니다. 터미널 모드에서 그 창을 직접 닫아 주세요", true];
    try { run("pane.close", { pane }); return [`# ${ch.name}의 코디네이터를 껐습니다. 이제 삭제할 수 있습니다`, false]; } catch (e) { return [`코디네이터를 끄지 못했습니다: ${cutHead(String(e?.message ?? e), 120)}`, true]; }
  }
  // The small menu drawn under the row (inside the sidebar, not an overlay): 편집 / 보관 (꺼내기) / 삭제. A click outside it closes it.
  chMenuView(t, v, ch, st) {
    const mu = this.muted("channel", ch.id);
    const items = channelMenuItems(ch, { live: st.live, canArchive: Boolean(v.tabs.find((x) => x.id === ch.po)?.canArchive) });
    items.splice(1, 0, { id: "mute", label: mu ? "알림 다시 켜기" : "알림 끄기" }); // #324
    if (st.live) { // the coordinator's terminal is closed (its pane), after which 삭제 works; with workers busy a second click is asked first
      const busy = ch.po ? (v.terms ?? []).filter((x) => isAgentName(x?.name) && leaderOwner(v.terms, x.name, x.address) === ch.po && String(x.status ?? "").toLowerCase() === "working").length : 0;
      const ask = this.chMenu?.stopAsk === ch.id;
      items.splice(items.length - 1, 0, { id: "stop", label: ask ? `한 번 더 눌러 끄기${busy ? ` (워커 ${busy}명 일하는 중)` : ""}` : "코디네이터 끄기", busy });
    }
    const act = { stop: (c) => this.chStop(ch, v, c), mute: (c) => this.setMute("channel", ch.id, !mu, c), edit: (c) => this.openChEdit(ch, c), archive: (c) => this.chArchive(ch, true, c), restore: (c) => this.chArchive(ch, false, c), delete: (c) => this.openChDel(ch, c) };
    const ico = { stop: "power", mute: mu ? "bell" : "bell-off", edit: "edit", archive: "archive", restore: "restore", delete: "trash" };
    const mark = (it, c) => svg(OWN(ico[it.id] ?? "more")).size(fz(ICON_TIER.row.size)).text_color(c).flex_none();
    return v_flex().id(`ch-menu-${ch.id}`).flex_none().mx(6).p(4).gap(1).rounded(8).bg(t.popover ?? t.raised).border(1).border_color(t.border).shadow_md()
      .on_mouse_down("left", stop).on_mouse_down_out((_e, c) => this.closeChMenu(c, ch.id))
      .children(items.map((it) => it.disabled
        ? v_flex().id(`ch-menu-${it.id}`).px(8).py(4).gap(1).rounded(6).tooltip(it.disabled).on_mouse_down("left", stop) // the reason stays readable: only the label is faded
          .child(h_flex().h(fz(20)).gap(8).items_center().text_size(fz(12)).text_color(t.dim).opacity(0.5).child(mark(it, t.dim)).child(it.label))
          .when(Boolean(it.hint), (el) => el.child(div().pl(fz(ICON_TIER.row.size) + 8).text_size(fz(10.5)).text_color(t.muted).child(it.hint)))
        : div().id(`ch-menu-${it.id}`).h(fz(28)).px(8).gap(8).rounded(6).flex().items_center().cursor_pointer().text_size(fz(12)).text_color(it.id === "delete" ? t.blocked : t.foreground)
          .on_mouse_down("left", stop).hover((s) => s.bg(t.hover)).on_click((_e, c) => { this.chMenu = null; if (it.id !== "stop") this.chMenuArm = null; act[it.id](c); }).child(mark(it, it.id === "delete" ? t.blocked : t.muted)).child(it.label)));
  }
  // Escape closes the open row menu or dialog (it reaches here while something inside the shell has the focus).
  // #226: with none open, it closes the open thread; the box's @ / "/" menu closes first (menuKey stops the key), and the thread's draft stays in its own slot (syncRoom).
  // #233: the shell tracks navH (pointerUp gives it the keyboard), so this runs from any focus inside the inbox. Order: an Esc right after an IME edit
  // is the composition's (once), then a dialog, the row menu, the @ / "/" menu, the terminal preview on screen, and last the thread. Drafts stay.
  navKey(e, c) {
    this.inputAt = Date.now(); // #255
    const key = String(e?.key ?? "").toLowerCase(), mods = e?.modifiers ?? {};
    if (key === "k" && (mods.platform || mods.control) && !mods.alt && !mods.shift) { try { c.stop_propagation(); } catch {} if (!this.chDlg) this.openQs(c); return; } // #324: the quick switcher
    if (key === "down" && mods.alt && mods.shift && !this.qs && !this.chDlg) { // #324: the next unread thread, as Slack's Option+Shift+Down
      try { c.stop_propagation(); } catch {}
      let next = null; try { next = nextUnread(this.inboxThreads(this.view()).rows, this.nav?.section === "inbox" && this.nav.thread ? `${this.nav.channel}|${this.nav.thread}` : ""); } catch {}
      if (next) this.openInboxItem(next, c); else this.say("안 읽은 스레드가 없습니다.");
      c.notify();
      return;
    }
    if (key !== "escape") return;
    if (this.escComposing()) return;
    if (this.qs) this.qs = null;
    else if (this.usageP) this.usageP = null;
    else if (this.chDlg) { if (this.chDlg.busy) return; this.chDlg = null; }
    else if (this.chMenu) this.chMenu = null;
    else if (this.agMenu) this.agMenu = null;
    else if (this.spMenu) this.spMenu = null;
    else if (this.rxMenu) this.rxMenu = null;
    else if (this.menu) this.menu = null;
    else if (this.tp && this.tpVisible((() => { try { return this.view(); } catch { return null; } })())) { this.tp = null; this.tpGen++; }
    else if (this.nav?.thread) this.closeThread();
    else return;
    try { c.stop_propagation(); } catch {}
    c.notify();
  }
  // #233: true when this Esc belongs to an IME composition in the text box that has the keyboard (escIme), let through once (escHeldAt).
  escComposing() {
    const k = this.kbBox;
    if (!k?.st || !this.kbDrawn?.has(k.st)) return false;
    let value = ""; try { value = k.st.value(); } catch { return false; }
    const now = Date.now();
    if (!escIme(value, Number(k.at) || 0, this.escHeldAt, now)) return false; // k.at: the person's last edit of this box (kbWatch; the mod's own set_value excluded)
    this.escHeldAt = now;
    return true;
  }
  // What the file needs to find or make the record of a channel row: its room (name, po, space), so a twin of the same room is edited or deleted with it.
  chSeed(ch) {
    if (!ch?.po) return null;
    return { name: ch.name, po: ch.po, space: ch.space ?? null };
  }
  // After a channel is deleted: nothing on screen may still point at it. The navigated channel, and the room on screen when it is this channel's room (nav and the remembered pick).
  chGone(ch) {
    let pick = "";
    try { pick = sharedNow(PICK_KEY) ?? ""; } catch {}
    const room = ch.po && pick === ch.po;
    if (this.nav.channel === ch.id || room) this.nav = { section: "inbox", channel: null, thread: null }; // the channel on screen is gone: back to the Inbox
    if (room) { try { putShared(PICK_KEY, ""); } catch {} } // the room shown moves on to another one
  }
  openChEdit(ch, c) {
    this.chMenu = null;
    if (this.chDlg) { c.notify(); return; }
    const name = InputState.new({ value: ch.name, placeholder: "채널 이름" });
    const desc = InputState.new({ value: ch.desc ?? "", placeholder: "무엇을 하는 채널인지 한 줄로 (선택)" });
    name.on("submit", (_e, cx) => this.chSave(cx));
    desc.on("submit", (_e, cx) => this.chSave(cx));
    this.chDlg = { mode: "edit", ch, name, desc, space: String(ch.space ?? ""), error: "", busy: false, cli: null, cli0: "", cliEff: null, cliErr: "" };
    try { c.timer.after(50, () => { try { this.chDlg?.name.focus(); } catch {} }); } catch {}
    if (!ch.virtual) this.chCliLoad(this.chDlg, c);
    c.notify();
  }
  // The channel's own agent CLI choice (agent-cli.json channels.<id>) and the CLI list, read off the UI thread when the edit dialog opens.
  // d.cli = {coordinator, worker, reviewer}: a role object, or null = the default; d.cli0 = what was read (저장 writes only when it changed).
  chCliLoad(d, c) {
    c.spawn(async (cx) => {
      const run = async (args, ms) => { try { const r = await exec("node", [AGENT_CLI(), ...args], { timeout: ms }); return JSON.parse(String(r?.stdout ?? "").trim().split("\n").pop()); } catch { return null; } };
      // The list is read again on every open (Codex rewrites ~/.codex/models_cache.json): the last list stays on screen until the new one arrives.
      const seq = this.cliKindsSeq = (this.cliKindsSeq ?? 0) + 1; // an older read that ends late must not replace the list a newer one brought
      const fresh = run(["kinds"], 20000).then((k) => { if (Array.isArray(k?.kinds) && seq > (this.cliKindsApplied ?? 0)) { this.cliKinds = k; this.cliKindsApplied = seq; } try { cx.notify(); } catch {} });
      const g = await run(["get", "--channel", d.ch.id], 8000);
      if (!this.cliKinds) await fresh;
      if (g?.ok === true && g.channel) {
        const own = g.channel.key === d.ch.id ? g.channel.own : {};
        d.cli = { coordinator: own.coordinator ?? null, worker: own.worker ?? null, reviewer: own.reviewer ?? null };
        d.cli0 = JSON.stringify(d.cli);
        d.cliEff = g.effective;
      } else d.cliErr = String(g?.error || "에이전트 CLI 설정을 읽지 못했습니다");
      try { cx.notify(); } catch {}
    });
  }
  // One role of the channel's agent CLI: program chips (기본값 = the settings window's default), then model / effort / permission chips of that CLI.
  chCliRole(t, d, role, label) {
    const kinds = this.cliKinds?.kinds ?? [];
    const own = d.cli?.[role] ?? null;
    const def = d.cliEff?.[role] ?? { program: role === "reviewer" ? "" : "claude" };
    const kind = own ? kinds.find((k) => k.id === own.program) : null;
    const chip = (id, text, on, fn, tip = "") => div().id(`ch-cli-${role}-${id}`).flex_none().max_w(200).truncate().h(fz(22)).px(8).rounded(6).flex().items_center().text_size(fz(11))
      .border(1).border_color(on ? t.accent : t.border).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : t.muted).cursor_pointer().on_mouse_down("left", stop)
      .when(Boolean(tip), (el) => el.tooltip(tip)).on_click((_e, c) => { if (!d.busy) { fn(); c.notify(); } }).child(text);
    const set = (patch) => { d.cli = { ...d.cli, [role]: { ...own, ...patch } }; };
    const pick = (field, list, cur, name) => h_flex().gap(4).flex_wrap().items_center()
      .child(div().flex_none().w(fz(34)).text_size(fz(10.5)).text_color(t.dim).child(name))
      .child(chip(`${field}-def`, "기본", !cur, () => set({ [field]: "" })))
      .children(list.map((v) => chip(`${field}-${v}`, field === "model" ? kind?.modelNames?.[v] ?? v : v, cur === v, () => set({ [field]: v }))));
    const defName = role === "reviewer" && !def.program ? "구현자와 다른 도구" : AG_KIND_FULL[def.program] ?? def.program;
    return v_flex().gap(4)
      .child(h_flex().gap(4).flex_wrap().items_center()
        .child(div().flex_none().w(fz(78)).text_size(fz(11)).text_color(t.foreground).child(label))
        .child(chip("def", `기본값 (${defName})`, !own, () => { d.cli = { ...d.cli, [role]: null }; }, "설정 창 에이전트 CLI 칸의 기본값을 따릅니다"))
        .children(kinds.map((k) => chip(k.id, k.label, own?.program === k.id, () => { if (own?.program !== k.id) d.cli = { ...d.cli, [role]: { program: k.id, model: "", effort: "", perm: "" } }; }))))
      .when(Boolean(kind), (el) => el.child(v_flex().pl(fz(82)).gap(3)
        .when(!(role === "worker" && kind.id === "claude"), (e) => e.child(pick("model", kind.models ?? [], own.model, "모델")))
        .when(!(role === "worker" && kind.id === "claude") && (kind.efforts?.length ?? 0) > 0, (e) => e.child(pick("effort", kind.efforts, own.effort, "노력")))
        .when(!(role === "worker" && kind.id === "claude"), (e) => e.child(pick("perm", kind.permModes ?? [], own.perm, "권한")))
        .when(role === "worker" && kind.id === "claude", (e) => e.child(div().text_size(fz(10.5)).text_color(t.dim).child("Claude 워커는 에이전트 템플릿의 모델·노력·권한을 씁니다")))));
  }
  chCliBox(t, d) {
    if (d.ch.virtual) return null;
    const body = d.cliErr ? div().text_size(fz(10.5)).text_color(t.blocked).child(d.cliErr)
      : !d.cli || !this.cliKinds ? div().text_size(fz(10.5)).text_color(t.dim).child("에이전트 CLI 설정을 읽는 중…")
      : v_flex().gap(8).child(this.chCliRole(t, d, "coordinator", "코디네이터")).child(this.chCliRole(t, d, "worker", "스레드(워커)")).child(this.chCliRole(t, d, "reviewer", "리뷰어"));
    return v_flex().gap(6)
      .child(div().text_size(fz(11)).text_color(t.dim).child("에이전트 CLI (이 채널만, 다음에 켜거나 띄울 때부터)"))
      .child(body);
  }
  chSave(c) {
    const d = this.chDlg;
    if (!d || d.busy || d.mode !== "edit") return;
    const patch = { name: String(d.name.value() ?? "").trim(), desc: String(d.desc.value() ?? ""), ...(d.space !== String(d.ch.space ?? "") ? { space: d.space || null } : {}) };
    const seed = this.chSeed(d.ch); // a room's plain row may not be in the file yet: the file makes its record from this (or finds the room's record by its po)
    const pre = updateChannel(cleanChannels(this.data?.channels), d.ch.id, patch, seed);
    if (pre.error) { d.error = pre.error; c.notify(); return; }
    d.busy = true;
    d.error = "";
    c.notify();
    this.chRun(["channel-edit", d.ch.id, JSON.stringify(patch), ...(seed ? [JSON.stringify(seed)] : [])], c, (out, cx) => {
      if (!out.channel) { d.error = String(out.error || "채널을 고치지 못했습니다."); d.busy = false; return; }
      if (!d.cli || JSON.stringify(d.cli) === d.cli0) { this.chDlg = null; this.load(cx); return; }
      cx.spawn(async (c2) => { // the channel's agent CLI (agent-cli.json) after the channel itself: a refused value keeps the dialog open with the reason
        let r = null;
        try { const x = await exec("node", [AGENT_CLI(), "set", JSON.stringify({ channel: d.ch.id, ...d.cli })], { timeout: 8000 }); r = JSON.parse(String(x?.stdout ?? "").trim().split("\n").pop()); } catch {}
        if (r?.saved) { this.chDlg = null; this.say("채널을 고쳤습니다. 에이전트 CLI는 다음에 켜거나 띄우는 코디네이터·워커, 다음에 맡기는 리뷰부터 씁니다."); this.load(c2); }
        else { d.error = `에이전트 CLI를 저장하지 못했습니다: ${String(r?.error || "도우미가 답하지 않았습니다").slice(0, 160)}`; d.busy = false; }
        try { c2.notify(); } catch {}
      });
    });
  }
  chEditDialog(t) {
    const d = this.chDlg;
    const field = (state) => Input.new(state).h(fz(30)).px(8).items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_size(fz(12)).text_color(t.foreground);
    const card = v_flex().id("ch-dlg").w(480).max_w_full().p(20).gap(12).rounded(12).bg(t.chrome).border(1).border_color(t.border).shadow_md().on_mouse_down("left", stop)
      .child(div().text_size(fz(14)).font_semibold().text_color(t.foreground).child("채널 편집"))
      .child(div().text_size(fz(11)).text_color(t.dim).child("이름"))
      .child(field(d.name))
      .child(div().text_size(fz(11)).text_color(t.dim).child(`설명 (선택, ${CHANNEL_DESC_MAX}자까지)`))
      .child(field(d.desc))
      .child(div().text_size(fz(11)).text_color(t.dim).child("스페이스 (코디네이터를 켤 저장소 폴더)"))
      .child(h_flex().id("ch-dlg-spaces").gap(6).flex_wrap().children([{ id: "", name: "없음" }, ...(this.liveSpaces() ?? [])].map((sp) => {
        const on = d.space === sp.id;
        return div().id(`ch-dlg-sp-${sp.id || "none"}`).h(fz(24)).px(8).rounded(6).flex().items_center().text_size(fz(11.5)).border(1).border_color(on ? t.accent : t.border).bg(on ? t.selected : t.raised).text_color(on ? t.foreground : t.muted)
          .cursor_pointer().tooltip(sp.folder || sp.name).on_click((_e, c) => { d.space = sp.id; c.notify(); }).child(sp.name);
      })))
      .children([this.chCliBox(t, d)].filter(Boolean))
      .when(Boolean(d.error), (el) => el.child(div().text_size(fz(11)).text_color(t.blocked).child(d.error)))
      .child(h_flex().gap(8).items_center()
        .child(this.button(t, "ch-dlg-del", "삭제", (c) => { if (!d.busy) { this.chDlg = null; this.openChDel(d.ch, c); } }, { tip: "이 채널을 지웁니다(확인을 한 번 더 묻습니다)" }))
        .child(div().flex_1())
        .child(this.button(t, "ch-dlg-cancel", "취소", (c) => this.closeChDlg(c)))
        .child(this.button(t, "ch-dlg-ok", d.busy ? "저장 중…" : "저장", (c) => this.chSave(c), { primary: true })));
    return h_flex().id("ch-dlg-layer").absolute().top(0).left(0).right(0).bottom(0).items_center().justify_center().p(14).bg(t.chrome + "CC")
      .on_mouse_down("left", (_e, c) => { c.stop_propagation(); }).child(card);
  }
  // Delete: ask first. The rule (updateChannel): a channel with no PO is removed from the file; one with a PO is kept as a hidden mark so the migration does not bring it back,
  // and only while its PO is not running (a running PO's reports and decisions must stay visible).
  openChDel(ch, c) {
    this.chMenu = null;
    if (this.chDlg) { c.notify(); return; }
    if (channelStat(ch, this.view().tabs).live) { this.msg = { text: "실행 중인 코디네이터가 연결돼 있어 지울 수 없습니다. 코디네이터를 끝낸 뒤 지우세요.", bad: true }; c.notify(); return; }
    this.chDlg = { mode: "del", ch, error: "", busy: false };
    c.notify();
  }
  chDelete(c) {
    const d = this.chDlg;
    if (!d || d.busy || d.mode !== "del") return;
    d.busy = true;
    d.error = "";
    c.notify();
    const sd = this.chSeed(d.ch);
    this.chRun(["channel-del", d.ch.id, ...(sd ? [JSON.stringify(sd)] : [])], c, (out, cx) => {
      if (out.channel || out.removed) {
        this.chDlg = null;
        this.chGone(d.ch);
        this.load(cx);
      } else { d.error = String(out.error || "채널을 지우지 못했습니다."); d.busy = false; }
    });
  }
  chDelDialog(t) {
    const d = this.chDlg;
    const card = v_flex().id("ch-dlg").w(420).max_w_full().p(20).gap(12).rounded(12).bg(t.chrome).border(1).border_color(t.border).shadow_md().on_mouse_down("left", stop)
      .child(div().text_size(fz(14)).font_semibold().text_color(t.foreground).child(`‘#${d.ch.name}’ 채널을 지울까요?`))
      .child(div().text_size(fz(11)).text_color(t.dim).child(d.ch.po
        ? "목록에서 숨깁니다. 연결된 코디네이터의 대화 기록은 지우지 않습니다. 코디네이터가 켜져 있는 동안에는 그 방이 이름과 설명 없이 목록에 보입니다."
        : "채널의 이름과 설명이 지워집니다. 연결된 코디네이터가 없어 대화 기록은 영향받지 않습니다."))
      .when(Boolean(d.error), (el) => el.child(div().text_size(fz(11)).text_color(t.blocked).child(d.error)))
      .child(h_flex().gap(8).justify_end()
        .child(this.button(t, "ch-dlg-cancel", "취소", (c) => this.closeChDlg(c)))
        .child(this.button(t, "ch-dlg-ok", d.busy ? "지우는 중…" : "지우기", (c) => this.chDelete(c), { primary: true })));
    return h_flex().id("ch-dlg-layer").absolute().top(0).left(0).right(0).bottom(0).items_center().justify_center().p(14).bg(t.chrome + "CC")
      .on_mouse_down("left", (_e, c) => { c.stop_propagation(); }).child(card);
  }
  // 보관 / 꺼내기. A channel with a PO is its room: the room's own archive (only an off room can go). One with no PO is marked `archived` in the file.
  chArchive(ch, on, c) {
    if (ch.po) { if (on) this.archiveRoom(ch.po, c); else this.restoreRoom(ch.po, c); return; }
    this.chRun(["channel-arch", ch.id, on ? "1" : "0"], c, (out, cx) => {
      if (!out.channel) { this.msg = { text: String(out.error || "채널을 옮기지 못했습니다."), bad: true }; return; }
      if (on && this.nav.channel === ch.id) this.nav = { section: "inbox", channel: null, thread: null };
      this.load(cx);
    });
  }
  // ---- #287: 코디네이터 켜기 (a channel with no PO)
  // The folder a new mediator starts in: the channel's space folder ("" = unknown; the button then says why it cannot start).
  medCwd(ch) {
    try { const sp = ch?.space ? (spacesNow() ?? []).find((s) => !s.machine && String(s.id) === String(ch.space)) : null; return typeof sp?.folder === "string" && sp.folder ? spaceCwd(sp, panes(), home()) : ""; } catch { return ""; }
  }
  // The click only checks and records the run; the terminal, claude, /PO and the binding all run in cx.spawn. A failure is a toast with its reason.
  medRun(ch, c) {
    let v = null;
    try { v = this.view(); } catch {}
    const why = mediatorBlock({ ch, running: this.med.has(ch.id), cwd: this.medCwd(ch), live: !ch?.po || !v || this.medLive(v, ch) });
    if (why) { this.say(why, true); try { c.notify(); } catch {} return; }
    const terms = this.liveTerms(), cwd = this.medCwd(ch);
    const own = cleanChannels(this.data?.channels).find((x) => x.id === ch.id) ?? ch; // the stored po: the one channel-edit takes again as a no-op
    const plan = mediatorPlan({ ch: own, channels: cleanChannels(this.data?.channels), terms });
    const name = mediatorName(plan.id, terms, own.name);
    this.med.set(ch.id, { po: plan.id, addr: plan.reuse });
    this.say("코디네이터를 켜는 중입니다…");
    try { c.notify(); } catch {}
    c.spawn(async (cx) => {
      let bad = "";
      try { bad = await this.medFlow(ch, plan, name, cwd, cx); } catch (e) { bad = cutHead(String(e?.message ?? e), 100); }
      this.med.delete(ch.id);
      if (bad) this.say(`코디네이터를 켜지 못했습니다: ${bad}`, true);
      try { cx.notify(); } catch {}
    });
  }
  // Resolves "" when the mediator runs and is bound, else a short Korean reason. Order: the terminal (a live one of this channel is continued) -> claude in it -> /PO -> the binding
  // (only then, so the channel never gets an input box over a bare shell; a failed start leaves a labelled terminal that the next press continues).
  async medFlow(ch, plan, name, cwd, cx) {
    const id = plan.id;
    let po = plan.reuse;
    const wait = async (ms, done) => { // the first terminal read `done` accepts, or null when time is out
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const term = await this.claudeTerm(po);
        if (term && done(term)) return term;
        await this.sleepOn(cx, CLAUDE_POLL_MS);
      }
      return null;
    };
    if (!po) {
      let r = null;
      const runOnce = async () => { try { return await hc(mediatorRunArgs({ name, cwd, id, space: ch.space || "", channelId: ch.id })); } catch (e) { return { code: -1, stdout: "", stderr: String(e?.message ?? e) }; } };
      r = await runOnce();
      if (!r || Number(r.code) !== 0) { name = mediatorName(id, [...this.liveTerms(), { name }], ch.name); r = await runOnce(); } // the name may be held by an ended terminal: try the next number once
      if (!r || Number(r.code) !== 0) { this.diag(`mediator start: hc run failed (code ${r?.code}): ${cutHead(String(r?.stderr ?? r?.stdout ?? ""), 160)}`); return `터미널을 만들지 못했습니다(${cutHead(String(r?.stderr || r?.stdout || `종료 코드 ${r?.code}`).replace(/\s+/g, " ").trim(), 80)})`; }
      const run = mediatorRunResult(r.stdout);
      if (run.error) return run.error;
      po = run.address;
      this.diag(`mediator start: terminal ${po} (po ${id}, channel ${ch.id})`);
    } else {
      this.diag(`mediator start: continuing terminal ${po} (po ${id}, channel ${ch.id})`);
      // a continued terminal may carry another po (renamed away by an earlier /PO): its labels are the planned ones before anything else
      let g = null;
      try { g = await hc(["get", po, "--json"]); } catch {}
      const fix = mediatorLabelFix({ id, channelId: ch.id, labels: mediatorLabels(g) });
      if (fix.length) { let f = null; try { f = await hc(mediatorLabelArgs(po, fix)); } catch {} this.diag(`mediator start: ${po} labels ${Number(f?.code) === 0 ? "set" : "not set"} (${fix.join(" ")})`); }
    }
    { const m = this.med.get(ch.id); if (m) m.addr = po; } // chMigrate leaves this terminal alone whatever its po reads during the run
    // 1. A live shell (keep) is there; its claude may already run (a retry).
    const shell = await wait(MED_SHELL_MS, (x) => x.live && x.shell && x.keep);
    if (!shell) return "새 터미널이 준비되지 않았습니다. 터미널을 확인한 뒤 다시 누르세요";
    // 2. The agent in the shell: the same line as the Claude 새로 시작 (the chosen CLI; for Claude the account rule of the folder, Remote Control on under the coordinator name).
    const launch = await this.coordLaunch(ch.id);
    const label = launch?.label ?? "Claude";
    let kind = shell.kind ?? launch?.kind ?? "claude";
    if (!shell.pid) {
      kind = launch?.kind ?? "claude";
      const dir = kind === "claude" ? await this.chAcctDir(ch, cwd) : await this.kindDirFor(kind, cwd);
      const line = restartClaudeLine({ cwd, remote: false, dir, launch }); // Remote Control stays off until the channel's "원격 연결 켜기" is pressed
      if (!line) return `스페이스 폴더 경로를 쓸 수 없어 ${label}를 실행하지 못했습니다`;
      await this.sleepOn(cx, 300); // the shell draws its prompt
      let r = null;
      const text = line; // the same send call as sendLine and claudeFlow (one place that sends text); the shell answers started:false, so shellSendResult judges it
      try { r = await hc(["send", "--json", "--", po, text]); } catch (e) { r = { code: -1, stdout: "", stderr: String(e?.message ?? e) }; }
      const sent = shellSendResult(r);
      if (!sent.ok) { this.diag(`mediator start: line not sent: ${sent.detail}`); return `${label}를 실행하지 못했습니다(${sent.why}). 터미널에서 직접 실행하세요: ${line}`; }
      const back = await wait(CLAUDE_BACK_MS, (x) => x.live && x.pid);
      if (!back) return `${label}가 실행되지 않았습니다. 터미널을 확인한 뒤 다시 누르세요`;
    }
    // 3. claude is ready (not working, not on a question), then /PO (a user-only skill: typed text through sendLine).
    // A question on the way (folder trust, a first run's setup, an MCP approval) is shown on the channel as the question panel (medAsk); the wait goes on while it is open.
    // Codex's hook review ("N hooks need review") is not reported as blocked: its screen is read, and it is shown as the same question panel (never trusted by the flow).
    let ready = null, until = Date.now() + CLAUDE_READY_MS, askAt = 0, idleAt = 0, hookAsk = false;
    try {
      while (!ready && Date.now() < until) {
        const x = await this.claudeTerm(po);
        const up = Boolean(x?.live && x.pid);
        const screen = up && kind === "codex" && x.status !== "blocked" ? await this.remoteRead(po) : "";
        const hook = screen ? codexHookReview(screen) : null;
        hookAsk = Boolean(hook);
        const unknown = up && kind === "codex" && x.status !== "blocked" && !screen; // an unreadable Codex screen may be the review: never counted as ready
        idleAt = up && x.status !== "working" && x.status !== "blocked" && !hook && !unknown ? idleAt || Date.now() : 0;
        if (up && (x.status === "blocked" || hook)) {
          if (this.medAsk?.po !== po) { this.medAsk = { ch: ch.id, po, hook: false }; this.prompt = null; this.diag(`mediator start: ${po} asks a question, shown on the channel`); this.softNotify(cx, "prompt"); }
          this.medAsk.hook = Boolean(hook);
          askAt ||= Date.now();
          until = Math.max(until, askAt + MED_ASK_MS);
        } else if (idleAt && (kind !== "codex" || Date.now() - idleAt >= MED_DRAW_MS)) ready = x; // a Codex screen is read twice before it counts as ready: the review may draw after the process is up
        if (!ready) await this.sleepOn(cx, CLAUDE_POLL_MS);
      }
    } finally { if (this.medAsk?.po === po) { this.medAsk = null; this.softNotify(cx, "prompt"); } }
    if (!ready) {
      const last = await this.claudeTerm(po);
      return last?.status === "blocked" || hookAsk ? `${label}의 질문에 답이 없어 멈췄습니다. 채널의 선택지나 터미널에서 답한 뒤 다시 누르세요` : `${label}가 준비되지 않았습니다. 터미널을 확인한 뒤 다시 누르세요`;
    }
    await this.sleepOn(cx, MED_DRAW_MS); // the new claude draws its input box
    await this.medTabName(po, cwd);
    const mline = await this.medLine(kind);
    const hold = kind === "codex" ? await this.codexStartBlock(po) : ""; // the screen right before the line goes in
    if (hold) return `${label}가 ${hold}. 터미널을 확인해 답한 뒤 다시 누르세요`;
    const fin = await this.sendLine(po, mline, () => true, "", cx);
    if (!fin.ok) return `시작 줄을 보내지 못했습니다(${fin.why}). 터미널에서 시작 줄을 입력한 뒤 다시 누르세요`;
    // 4. Bind: channels.json gets the po (the helper refuses an id another channel took); the channel then shows the room.
    let out = {};
    try { const r = await exec("node", [HELPER(), "channel-edit", ch.id, JSON.stringify({ po: id })], { timeout: 8000 }); out = JSON.parse(r.stdout || "{}"); } catch (e) { out = { error: cutHead(String(e?.message ?? e), 100) }; }
    if (this.data && Array.isArray(out.channels)) { this.data = { ...this.data, channels: out.channels }; this.chTick++; }
    this.noteReq?.("channel");
    if (!out.channel) return `코디네이터는 켜졌지만 채널에 연결하지 못했습니다(${out.error || "알 수 없는 오류"}). 다시 누르면 이어서 연결합니다`;
    this.diag(`mediator start: bound ${id} to channel ${ch.id}`);
    this.say("코디네이터를 켰습니다. 시작 줄을 보냈고 이 채널에 연결했습니다.");
    try { if (this.nav.channel === ch.id) this.pickPo(id, cx); this.load(cx); } catch {}
    // 5. The label watch (the run, and so this.med, lasts until it ends). A closed window ends it quietly: the mediator is bound already.
    try { await this.medWatch(ch, id, po, cx); } catch (e) { this.diag(`mediator watch: stopped (${cutHead(String(e?.message ?? e), 80)})`); }
    return "";
  }
  // The new coordinator's tab gets the same name as a new space's ("코디네이터 · <folder>"): Codex and Antigravity take no session name, so their own title would show.
  // A tab someone named keeps its name.
  async medTabName(po, cwd) {
    try {
      const id = String((panes() ?? []).find((p) => p?.terminal === po)?.tab ?? "");
      if (!id) return;
      const tab = (spacesNow() ?? []).flatMap((s) => (Array.isArray(s?.tabs) ? s.tabs : [])).find((t) => String(t?.id) === id);
      if (tab && !tab.named) run("tab.rename", { id, name: rcName(cwd) });
    } catch {}
  }
  // #287: for up to MED_WATCH_MS after /PO, each read puts the terminal's role / po / channel labels back when they changed (the /PO skill may rename po), then one plain
  // line (sendLine, when Claude is idle) tells the mediator its id. Ends early once the labels stayed right and Claude was idle for a few reads (mediatorWatchStep).
  async medWatch(ch, id, po, cx) {
    let st = null;
    for (;;) {
      let r = null;
      try { r = await hc(["get", po, "--json"]); } catch {}
      const labels = mediatorLabels(r);
      const step = mediatorWatchStep(st, { term: restartClaudeTerm(r), labels, id, channelId: ch.id, now: Date.now() });
      st = step.st;
      if (step.done) { this.diag(`mediator watch: ended (${step.done}) for ${po} (po ${id}, ${st.fixes} label fix(es), note ${st.sent ? "sent" : "not sent"})`); return; }
      if (step.fix.length) {
        let f = null;
        try { f = await hc(mediatorLabelArgs(po, step.fix)); } catch (e) { f = { code: -1, stderr: String(e?.message ?? e) }; }
        if (st.fixes <= 5) this.diag(`mediator watch: ${po} labels ${Number(f?.code) === 0 ? "restored" : `not restored (code ${f?.code})`}: ${step.fix.join(" ")} (po was ${String(labels?.[NAMES.hubIdLabel] ?? "") || "none"})`);
      }
      if (step.note) {
        const sent = await this.sendLine(po, mediatorKeepLine({ id, name: ch.name }), () => true, "");
        st = mediatorNoteAfter(st, sent.ok, Date.now());
        this.diag(`mediator watch: note to ${po} ${sent.ok ? "sent" : `not sent (${sent.why})`}`);
      }
      await this.sleepOn(cx, CLAUDE_POLL_MS);
    }
  }
  // On load (the UI mode only): every live PO room that has no channel yet gets one in channels.json (once per set of rooms; the file's own migration is idempotent).
  chMigrate(cx) {
    if (!this.mained || this.chMigBusy) return;
    let v;
    try { v = this.view(); } catch { return; }
    if (v.solo) return;
    if (Date.now() - (this.chMigFailAt ?? 0) < 30000) return; // a failed write is tried again after 30 s, not at every refresh
    const have = this.chans(v.terms);
    // #287: a mediator being started for a channel (or left unbound by a failed start, still labelled with that channel) is not a room of its own yet.
    const starting = new Set([...this.med.values()].map((m) => m.po));
    const watched = new Set([...this.med.values()].map((m) => m.addr).filter(Boolean)); // a terminal being started or watched, whatever po it reads now
    for (const tm of v.terms ?? []) { const po = poId(tm), cid = String(tm?.labels?.channel ?? "").trim(); if (po && ((cid && have.some((c) => c.id === cid && !c.po)) || watched.has(String(tm.address ?? "")))) starting.add(po); }
    const gone = new Set(deletedRooms(cleanChannels(this.data?.channels)));
    const rooms = v.tabs.filter((x) => !x.archived && !x.ghost && !x.off && x.id !== PO_OTHER && !starting.has(x.id) && !gone.has(x.id) && !have.some((c) => c.id === x.id || c.po === x.id))
      .map((x) => ({ id: x.id, name: x.label, space: poSpaceId(v.terms, x.id) }));
    if (!rooms.length) return;
    const key = rooms.map((r) => r.id).join(",");
    if (key === this.chMigKey) return;
    this.chMigBusy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [HELPER(), "channels-migrate", JSON.stringify(rooms)], { timeout: 8000 });
        const out = JSON.parse(r.stdout || "{}");
        if (out.ok) this.chMigKey = key; // only a written (or already complete) file counts as done
        else { this.chMigFailAt = Date.now(); this.diag(`channels migrate not written: ${cutHead(String(out.error ?? "unknown"), 160)}`); }
      } catch (e) { this.chMigFailAt = Date.now(); this.diag(`channels migrate failed: ${cutHead(String(e?.message ?? e), 160)}`); }
      finally { this.chMigBusy = false; }
      this.load(cx);
    });
  }

  // ---- parts
  // The one button of the mod. Three looks: ghost (o.ghost: text only, a hover fill), secondary (the default: raised with a border) and primary (o.primary: the accent
  // fill; with o.danger the blocked color). o.tip is a tooltip, o.disabled (a reason) draws it dimmed and dead.
  // #485 the 스레드 button's label: the in-progress count, up to 3 overlapping avatars of the workers working now (+ the rest) and the red unread total.
  threadsLabel(t, sum) {
    return h_flex().items_center().gap(6)
      .child(div().child(`스레드${sum.open ? ` ${sum.open}` : ""}`))
      .when(sum.working.length > 0, (el) => el.child(h_flex().items_center()
        .children(sum.working.map((n) => div().flex_none().size(fz(16)).rounded(4).mx(-2).border(1).border_color(t.chrome).bg(tint(t, n) + "33").flex().items_center().justify_center()
          .text_size(fz(9)).font_semibold().text_color(tint(t, n)).child(initial(shortName(n)))))
        .when(sum.more > 0, (r) => r.child(div().mx(4).text_size(fz(10)).child(`+${sum.more}`)))))
      .when(sum.unread > 0, (el) => el.child(div().flex_none().min_w(fz(16)).h(fz(16)).px(4).rounded(99).bg(t.blocked).flex().items_center().justify_center().text_size(fz(10)).font_semibold().text_color(t.chrome).child(String(sum.unread))));
  }
  button(t, id, label, onClick, o = {}) {
    const base = () => div().id(id).flex_none().h(fz(28)).px(12).rounded(6).flex().items_center().justify_center().text_size(fz(12)).on_mouse_down("left", stop);
    if (o.disabled) {
      return base().bg(t.raised).border(1).border_color(t.border).text_color(t.dim).opacity(0.5).tooltip(o.disabled).child(label);
    }
    const fill = o.danger ? t.blocked : t.accent;
    const look = o.primary
      ? base().bg(fill).border(1).border_color(fill).text_color(o.danger ? t.chrome : t.accent_foreground).font_semibold().hover((s) => s.bg(fill + "E6"))
      : o.ghost
        ? base().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        : base().bg(t.raised).border(1).border_color(t.border).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground));
    return look.cursor_pointer().on_click((_e, cx) => onClick(cx)).when(Boolean(o.tip), (el) => el.tooltip(o.tip)).child(label);
  }

  // A square icon button (ghost): `path` is an svg (OWN(...) or ICON(...)), `tip` its tooltip. o.tier is its size (ICON_TIER: "bar" by default,
  // "row" inside a message or list row, "chip" inside a chip), o.color its color, o.on keeps the hover fill. #263: every icon button takes one of
  // these sizes, so they are the same size app-wide; there is no per-button box or icon size.
  iconBtn(t, id, path, tip, onClick, o = {}) {
    const k = ICON_TIER[o.tier] ?? ICON_TIER.bar;
    return div().id(id).flex_none().size(fz(k.box)).rounded(6).flex().items_center().justify_center().cursor_pointer().on_mouse_down("left", stop)
      .when(Boolean(o.on), (el) => el.bg(t.hover)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)).tooltip(tip)
      .child(svg(path).size(fz(k.size)).text_color(o.color ?? t.muted).flex_none());
  }

  tag(t, text, color) {
    return div().flex_none().px(6).h(fz(17)).rounded(4).bg((t[color] ?? t.dim) + "26").text_size(fz(10.5)).text_color(t[color] ?? t.dim).flex().items_center().child(text);
  }

  // #277: "✏️ 작성 중": an unsent draft waits in a thread or a channel's box that is not on screen (the click that opens the place brings the draft back).
  draftTag(t) { return this.tag(t, "✏️ 작성 중", "working"); }
  // #285: the line above the composer naming every place of this channel where an unsent draft waits off screen (the sidebar's ✏️): one click
  // opens it (its thread, or the channel's main box). A thread that is no longer listed cannot be opened: its draft can be thrown away there.
  draftBar(t, v) {
    const spots = draftSpots(this.roomDrafts, this.draftRoom, v?.pick);
    if (!spots.length) return null;
    const items = spots.map((th) => {
      if (th === "") return { id: "main", label: "채널 입력창", tip: "눌러서 채널 입력창의 쓰던 글로 가기", open: (c) => this.closeThread(c) };
      const root = (v.roots ?? []).find((x) => x.key === th);
      if (root) return { id: th, label: String(root.root?.text ?? "").split("\n").find((x) => x.trim())?.trim() || "메시지 스레드", tip: "눌러서 쓰던 답이 있는 스레드 열기", open: (c) => this.jumpToCard(root, c) };
      if ((v.threads ?? []).some((x) => x.lead === th)) return { id: th, label: `${shortName(th)} 스레드`, tip: "눌러서 쓰던 글이 있는 스레드 열기", open: (c) => this.openThread(th, c) };
      return { id: th, label: "닫힌 스레드", tip: "이 스레드는 더 이상 목록에 없습니다. 버리기로 표시를 지웁니다", gone: true };
    });
    return h_flex().id("draft-bar").min_w(0).gap(6).items_center().flex_wrap().text_size(fz(11))
      .child(div().flex_none().text_color(t.working).font_semibold().child("✏️ 작성 중"))
      .children(items.map((it) => h_flex().id(`draft-${tlId(it.id)}`).max_w(fz(260)).min_w(0).h(fz(20)).px(7).gap(5).items_center().rounded(10).border(1).border_color(t.working + "55")
        .on_mouse_down("left", stop).tooltip(it.tip)
        .when(!it.gone, (el) => el.cursor_pointer().hover((x) => x.bg(t.hover)).on_click((_e, c) => it.open(c)))
        .child(div().min_w(0).truncate().text_color(it.gone ? t.dim : t.foreground).child(it.label))
        .when(Boolean(it.gone), (el) => el.child(div().id(`draft-drop-${tlId(it.id)}`).flex_none().cursor_pointer().text_color(t.dim).hover((x) => x.text_color(t.foreground))
          .on_mouse_down("left", stop).on_click((_e, c) => this.dropDraft(draftThreadKey(v.pick, it.id), c)).child("버리기")))));
  }
  dropDraft(key, cx) {
    if (!this.roomDrafts.has(key) || key === this.draftRoom) return;
    const m = new Map(this.roomDrafts); m.delete(key); this.roomDrafts = m;
    try { this.draftDirty(); } catch {}
    cx?.notify?.();
  }
  // #277: the sidebar row's mark for a channel whose main box or any thread holds such a draft (its PO room is the draft key's room).
  navDraft(t, c) {
    return c?.po && roomDraftKept(this.roomDrafts, this.draftRoom, c.po) ? [div().flex_none().text_size(fz(10)).text_color(t.working).tooltip("✏️ 작성 중: 보내지 않은 글이 남아 있습니다").child("✏️")] : [];
  }

  // The kind tag of a report. Red (the kind's own color) only while the leader is still waiting on it; a decision/verify line that is not
  // waiting any more is neutral, and "· 답함" when an answered line closed it.
  kindTag(t, it, kind, waiting) {
    const kk = kind ?? it?.kind;
    const k = KIND[kk] ?? KIND.other;
    if (waiting || (kk !== "decision" && kk !== "verify")) return this.tag(t, k[0], k[1]);
    return this.tag(t, it?.answered ? `${k[0]} · 답함` : k[0], "dim");
  }

  // A round initial badge (a leader, the PO or a room): a tint of its color behind the letter.
  circle(t, color, letter) {
    return div().flex_none().size(28).rounded(14).bg(color + "33").flex().items_center().justify_center().text_size(fz(12)).font_semibold().text_color(color).child(letter);
  }

  avatar(t, leader) { return this.circle(t, tint(t, leader), initial(shortName(leader))); }

  // ---- report text. Collapsed (default): the headline, the first meaningful line and the short link. Open: the structured body
  // (blocks come parsed from inbox.cjs): headings, indented list rows, command blocks with a copy button, short link labels.
  mono() { return window()?.platform === "windows" ? "Consolas" : window()?.platform === "macos" ? "Menlo" : "monospace"; }

  // Card text you can drag-select and copy with Cmd+C. Links inside open through openUrl. A press here must not drag the window or toggle anything.
  // The small picture of a pending image in the box (above the input). image() loads only paths under the app folder: the picture was saved by the
  // helper in data/inbox/img, so it is given as that relative path; one that cannot be drawn stays an empty frame.
  // The small badge of a file (its extension) where a picture shows its thumbnail (#179): the chip in the box and the one in a bubble.
  fileBadge(t, name) {
    return div().flex_none().w(fz(34)).h(fz(24)).rounded(4).bg(t.hover).flex().items_center().justify_center().text_size(fz(9.5)).text_color(t.muted).child(fileExt(name));
  }
  thumb(t, x) {
    const f = fitImg(x.w, x.h, 52, 36);
    const rel = imgRel(this.data?.root ?? "", x.path);
    return rel
      ? div().flex_none().w(f.w).h(f.h).rounded(4).overflow_hidden().child(image(rel).w(f.w).h(f.h))
      : div().flex_none().w(f.w).h(f.h).rounded(4).bg(t.hover);
  }

  // A message as Markdown (headings, lists, `code`, links; no raw HTML: tags show as text). The wrapper tags are removed first (mdText).
  // Selectable like text(); a link opens only when it is http(s) (openUrl ignores everything else).
  // The person's own bubble and the PO's bubbles both draw through here, so a list, `code` and a bold header read the same in both (#66).
  // The TextView draws **bold** at the normal weight (it ignores bold and the weight around it), so a line that is only **bold** text is its own
  // TextView with font_weight(700) (mdBlocks, #66); a bold run inside a sentence stays at the normal weight. Nothing is painted behind bold (R18).
  // The inline pills of chatPills (#226) are plain inline code spans: the view draws them on its own gray box, so there are no per-kind colors.
  md(id, src) {
    // #226: the 코디네이터 row and a leader's say line set pillV right before their one md() call: that text gets its @leader pills (once, then cleared).
    const pv = this.pillV;
    const plain = src; // the text before the pills (a cheap draw below shows no code-span marks)
    if (this.pillV) { src = this.pills(src, this.pillV); this.pillV = null; } // consumed either way: the next md() call is not a pill row
    // #305: right after a restart the Markdown memo is empty, so the first draws would convert every visible bubble at once, on top of the cold room build (the host cut that off).
    // A conversion not memoized yet runs only while the draw is within MD_COLD_MS (mdBuildOk, #309: the first one too); a bubble left out is drawn as plain text this
    // frame, queued for mdWarm after the draw, and a redraw is asked for. Outside a draw (rOpen 0) every conversion runs.
    // #312: the stand-in has its own id (`<id>~cold`): with the same id the host kept the first view's HTML mode and showed the later Markdown source as raw text
    // (** marks, list lines run together) until the thread was opened again.
    if (!tlMemoHas("m", src)) {
      if (mdBuildOk(this.rOpen, Date.now())) this.mdN = (this.mdN ?? 0) + 1;
      else {
        this.mdLag = (this.mdLag ?? 0) + 1;
        const q = (this.mdWarmQ ??= new Set());
        if (q.size < MD_WARM_MAX) q.add(src); // #309: converted after this draw (mdWarm), so the next draw finds it memoized
        this.dirty = true; this.dirtyWhy ||= "md-lag"; // pinTick draws again shortly: the bubbles left out are converted then (fallback when the warm-up did not run)
        return this.text(`${id}~cold`, mdColdHtml(plain)); // text() keeps the wellFormed guard (#113); #312: its own id, see above
      }
    }
    const pillOpt = this.pillOptNow(pv); // #305: the names, their labels (#304) and the converted-pill cache, made once per change of the name list, not per message
    const view = (vid0, s0, bold) => {
      this.tvN = (this.tvN ?? 0) + 1;
      const p = this.pillsOf(wellFormed(s0), pillOpt); // #226: leader names, shas, branches, paths, terminal ids and versions become code spans
      const vid = wellFormed(vid0), s = wellFormed(p.s); // a lone half of an emoji makes TextView.markdown throw and the whole view with it (#113)
      try {
        const tv = TextView.markdown(vid, s).raw_html(false).selectable(true).on_link_click((url, c) => onLink(url, c)).on_selection_change((sel, c) => this.onSel(vid, sel, c));
        return bold ? tv.font_weight(700) : tv;
      } catch (e) {
        // One entry the Markdown view refuses is drawn as plain text; the rest of the list stays.
        this.diag(`markdown view failed for ${cutHead(vid, 60)}: ${cutHead(String(e?.message ?? e), 160)}`);
        const tv = this.text(vid, `<p>${escHtml(s).replace(/\n/g, "<br>")}</p>`);
        return bold ? tv.font_weight(700) : tv;
      }
    };
    const blocks = mdBlocks(mdText(src));
    if (!blocks.length) return view(id, "", false);
    if (blocks.length === 1 && !blocks[0].bold) return view(id, blocks[0].s, false);
    return v_flex().min_w(0).gap(3).children(blocks.map((b, i) => (b.bold ? div().min_w(0).pt(i ? 3 : 0).child(view(`${id}-${i}`, b.s, true)) : view(`${id}-${i}`, b.s, false))));
  }

  // A PO message is drawn in full (#178): the 더 보기 / 접기 fold made every click rebuild the whole room, which the host cut off ("interrupted").
  mdFolded(id, src, t) {
    return this.md(id, src);
  }
  // #226: "@lead-x" in a chat message (나, 코디네이터, a leader's say line) drawn as a pill (mentionPills) when lead-x is a known leader: one with a
  // report log or a live terminal. The list is kept while the data and the terminal list stay the same objects (one frame asks once per row).
  pillNames(v) {
    const lead = this.data?.leaders, terms = v?.terms;
    const slot = terms ? "pillMemo" : "pillMemo0"; // #305: md() asks with and without the view (pill rows) in turn: one memo each, so neither is rebuilt every call
    const m = this[slot];
    if (m && m.lead === lead && m.terms === terms) return m.names;
    const names = [...new Set([...(lead ?? []).map((s) => s?.leader), ...(terms ?? []).map((x) => x?.name)].filter((n) => isAgentName(n)))];
    this[slot] = { lead, terms, names };
    return names;
  }
  pills(src, v) { return mentionPills(src, this.pillNames(v), shortName); } // #304: the pill shows the leader's Korean name, like the @ menu
  // #226: the repo the leaders' links point at (pillRepo), kept while the data stays the same object; chatPills results are kept per text.
  // #312: a bare "#N" links to the repo of the picked room's leaders (roomLeadIds, set by view()), not the most common one of all leaders: a room of herdr-mods
  // leaders linked #309 to OverTheHand/Mascoz. A room whose leaders have no GitHub link gets no link. Outside a room view (no ids) all leaders count, as before.
  pillRepoNow() {
    const lead = this.data?.leaders, ids = this.roomLeadIds ?? null;
    if (!this.repoMemo || this.repoMemo.lead !== lead || this.repoMemo.ids !== ids) {
      const linksOf = (ls) => (ls ?? []).flatMap((l) => (l?.items ?? []).map((x) => x?.link));
      const all = linksOf(lead), mine = ids === null ? all : linksOf(roomRepoLeaders(lead, ids));
      this.repoMemo = { lead, ids, repo: pillRepo(mine), repos: pillRepos([...mine, ...all]) }; // "name#N" may still name any known repo
    }
    return this.repoMemo.repo;
  }
  // #305: the pill options of md() (names, #304 labels, repo links) and their converted-pill cache, rebuilt only when the name list or the repos change. #304 resolved
  // every name's label (shortName: a terminal lookup + regexes) and joined them into the cache key in EVERY md() call, which with ~250 names x 30-40 views made
  // each draw slow enough that the host cut it off. Same labels -> the cache is kept.
  pillOptNow(pv) {
    const names = this.pillNames(pv), repo = this.pillRepoNow(), repos = this.repoMemo?.repos ?? [];
    const by = (this.pillOptBy ??= new WeakMap()); // name list (pillNames keeps it while nothing changed) -> its options
    const nm = namesMemo(), hit = by.get(names); // the saved Korean names feed the labels too (#304)
    if (hit && hit.repo === repo && hit.repos === repos && hit.nm === nm) return hit;
    const labels = new Map(names.map((n) => [n, pillLabel(shortName, n)]));
    const sig = `${repo}\u0001${repos.join(",")}\u0001${names.join(",")}\u0001${[...labels.values()].join(",")}`; // a renamed leader must not reuse an old pill (#304)
    const sigs = (this.pillOptSig ??= new Map());
    let o = sigs.get(sig); // the same names, labels and repos again (a new data object, nothing renamed): the converted pills are kept
    if (!o) { if (sigs.size >= 4) sigs.clear(); o = { names, repo, repos, label: (n) => labels.get(n) ?? shortName(n), sig, cache: new Map() }; sigs.set(sig, o); }
    else o.repos = repos;
    o.nm = nm;
    by.set(names, o);
    return o;
  }
  pillsOf(s, o) {
    const c = (o.cache ??= new Map());
    let r = c.get(s);
    if (!r) { if (c.size > 600) c.clear(); r = chatPills(s, o); c.set(s, r); }
    return r;
  }

  text(id, html) {
    this.tvN = (this.tvN ?? 0) + 1;
    id = wellFormed(id); html = wellFormed(html); // see md(): a lone half of an emoji must not reach the TextView (#113)
    return TextView.html(id, html).selectable(true).on_link_click((url, c) => onLink(url, c)).on_selection_change((sel, c) => this.onSel(id, sel, c));
  }

  // #226 (fix 10): the dim "· 시각" right after a header's name ("name · time"); nothing without a time.
  headTime(t, ms) {
    return ms ? div().flex_none().text_size(fz(10.5)).text_color(t.dim).child(`· ${clock(ms)}`) : null;
  }

  // #237: the reactions of the picked room's messages (reactModel) -> Map(entry key -> chips). The automatic 👀 / ✅ read each session's turn times (session.cjs, the hooks
  // of ANY terminal) and the live terminal status. The status alone cannot tell "answered" from "finished without a word", and the hook times alone show 👀 for ever after a
  // turn the person interrupted (no Stop hook fires), so the live status wins for "running" and the hook times say the rest. A terminal that is gone leaves the hook times.
  // #251: also `work` (reactWork): entry key -> [{actor, addr}] of the sessions working on it now, addr = the live terminal (its hc step line is this.steps.get(addr)).
  reactView(pick, raw, stored, terms) {
    if (!pick || !raw?.length) return { rx: new Map(), work: new Map() };
    const d = this.data ?? {}, turns = d.turns ?? {}, leaders = d.leaders ?? [];
    const idOf = (actor) => (actor === "po" ? pick : leaders.find((x) => `l:${x.leader}` === actor)?.terminal ?? "");
    const termOf = (actor, id) => terms.find((x) => x.address === id) ?? (actor === "po" ? null : terms.find((x) => `l:${x.name}` === actor));
    const turnOf = (actor) => {
      const id = idOf(actor);
      const tr = id ? turns[id] : null;
      if (!tr) return null;
      const term = termOf(actor, id);
      return { prompt: tr.prompt, stop: tr.stop, live: term ? (isBusy(term) ? "working" : "idle") : "" };
    };
    const pr = [];
    for (const list of Object.values(d.poReacts ?? {})) for (const x of Array.isArray(list) ? list : []) pr.push(x);
    const ctx = { lr: d.reacts ?? [], pr, mine: reactMine(stored), turnOf };
    const work = new Map();
    const memo = namesMemo();
    for (const [k, actors] of reactWork(raw, ctx)) work.set(k, actors.map((actor) => { const id = idOf(actor), term = termOf(actor, id); return { actor, addr: term?.address ?? id, who: workWho(actor, term, memo) }; }));
    return { rx: reactModel(raw, ctx), work };
  }

  // #237: the person adds / removes their own reaction on a message (kept in REACT_KEY; never sent to any session).
  rxToggle(e, emoji, c) {
    try { putShared(REACT_KEY, reactToggle(shared(REACT_KEY) ?? [], rxKey(e), emoji, Date.now())); } catch {}
    this.rxMenu = null;
    c.notify();
  }
  // The chips under a message: small gray pills (the emoji, plus a count above 1); the person's own has a thin accent border and a click on it takes it back,
  // a click on another's adds the person's own. null when the message has none.
  rxChips(t, e, v) {
    const chips = v?.rx?.get(e.key) ?? [], work = this.rxWorkPiece(t, e, v);
    if (!chips.length && !work) return null;
    const id = tlId(e.key);
    return h_flex().min_w(0).gap(4).flex_wrap().items_center().children(chips.map((x, i) => {
      const can = REACT_SET.includes(x.emoji);
      return div().id(`rx-${id}-${i}`).flex_none().px(6).h(fz(18)).rounded(9).flex().items_center().gap(3).bg(t.raised).border(1).border_color(x.mine ? t.working + "99" : t.border)
        .text_size(fz(11)).text_color(t.muted).when(can || x.mine, (el) => el.cursor_pointer().hover((z) => z.bg(t.hover))).on_mouse_down("left", stop)
        .on_click((_e, c) => { if (can) this.rxToggle(e, x.emoji, c); })
        .tooltip(x.mine ? "내 반응 빼기" : x.auto ? "자동으로 보인 상태(세션 활동에서 읽음)" : can ? "같은 반응 달기" : "워커가 단 반응")
        .child(x.emoji).when(x.count > 1, (el) => el.child(`${x.count}`));
    })).when(Boolean(work), (el) => el.child(work));
  }
  // #251: the step a session working on this message is at: [Korean text (workStep, else its running subagents), the full step line]; the first session with text wins.
  rxWorkText(v, key) {
    const ws = v?.rxWork?.get(key) ?? [], now = Date.now();
    const rows = ws.map(({ addr }) => { const msg = addr ? this.stepOf(addr) : ""; return [workStep(msg) || (addr ? subSummary(subRunning(this.subs, addr, now)) : ""), stepLine(msg, 1e4)]; });
    return rows.find((r) => r[0]) ?? rows.find((r) => r[1]) ?? ["", ""];
  }
  // #251: "⚙️ 작업 중" and that step (one short line, the full line on hover) after the chips while a session works on the message; it wraps under them when the row is full.
  rxWorkPiece(t, e, v) {
    if (!v?.rxWork?.get(e.key)?.length) return null;
    const [text, full] = this.rxWorkText(v, e.key);
    const label = workChipText(v.rxWork.get(e.key).map((w) => w.who));
    return h_flex().id(`rxw-${tlId(e.key)}`).flex_none().min_w(0).gap(5).items_center().tooltip(full || label.slice(3)).on_hover(this.hoverDiag("work")).child(this.tag(t, label, "working"))
      .when(Boolean(full), (el) => el.cursor_pointer().on_mouse_down("left", stop).on_click((_e, c) => this.workToggle(e, c))) // #255: a click shows / hides the whole step line (rxWorkFull)
      .when(Boolean(text), (el) => el.child(div().min_w(0).max_w(fz(320)).truncate().text_size(fz(11)).text_color(t.dim).child(text)));
  }
  // #255: a click on the work chip opens / closes the whole step line under the chips; one message at a time (workOpen = its entry key).
  workToggle(e, c) { try { c.stop_propagation?.(); } catch {} this.workOpen = this.workOpen === e.key ? null : e.key; this.ask(c, "work"); }
  // #255: the whole step line (stepLine(msg, 1e4)) under the chips of the message whose work chip was clicked: small, dim, wrapped; null when there is none.
  rxWorkFull(t, e, v) {
    if (this.workOpen !== e.key || !v?.rxWork?.get(e.key)?.length) return null;
    const full = this.rxWorkText(v, e.key)[1];
    return full ? div().id(`rxwf-${tlId(e.key)}`).min_w(0).text_size(fz(11)).text_color(t.dim).child(full) : null;
  }
  // The picker under the message whose menu is open (right-click or the ☺ tool): the fixed set, one click each; Esc closes it.
  rxPicker(t, e) {
    const id = tlId(e.key);
    const mineNow = reactMine(sharedNow(REACT_KEY) ?? [])[rxKey(e)] ?? [];
    return h_flex().min_w(0).gap(2).p(3).rounded(8).bg(t.raised).border(1).border_color(t.border).on_mouse_down("left", stop)
      .children(REACT_SET.map((m, i) => div().id(`rxp-${id}-${i}`).flex_none().size(fz(26)).rounded(6).flex().items_center().justify_center().cursor_pointer().text_size(fz(14))
        .when(mineNow.includes(m), (el) => el.bg(t.hover)).hover((z) => z.bg(t.hover)).on_mouse_down("left", stop).on_click((_e, c) => this.rxToggle(e, m, c))
        .tooltip(mineNow.includes(m) ? "내 반응 빼기" : "반응 달기").child(m)));
  }
  // The row's part for reactions: the chips and, when this message's menu is open, the picker. Appended to the column of a message.
  rxBlock(t, e, v) {
    const ag = this.agentRx(t, e), chips = this.rxChips(t, e, v), wf = chips ? this.rxWorkFull(t, e, v) : null, pick = this.rxMenu === e.key ? this.rxPicker(t, e) : null;
    if (!ag && !chips && !pick) return null;
    return v_flex().min_w(0).gap(4).when(Boolean(ag), (el) => el.child(ag)).when(Boolean(chips), (el) => el.child(chips)).when(Boolean(wf), (el) => el.child(wf)).when(Boolean(pick), (el) => el.child(pick));
  }
  // #482: the agents' reactions on a worker's report (subchat.cjs reportRx: the reviewer's 👍 / 🔧, the coordinator's 🎉), "<emoji> <who>" chips like a subagent bubble's.
  agentRx(t, e) {
    if (!e?.leader || e.sub || !e.it?.ms) return null;
    const list = e.s?.rrx?.[String(e.it.ms)] ?? [];
    return list.length ? this.agentChips(t, list, `rr-${tlId(e.key)}`, e.leader) : null;
  }
  agentChips(t, list, id, leader) {
    return h_flex().min_w(0).gap(4).flex_wrap().children(list.map((r, i) => {
      const who = r.by === leader || isAgentName(r.by) ? shortName(r.by) : r.by;
      return div().id(`${id}-${i}`).flex_none().px(6).h(fz(18)).rounded(9).flex().items_center().gap(3).bg(t.raised).border(1).border_color(t.border)
        .text_size(fz(11)).text_color(t.muted).tooltip(`${who}${AGENT_RX_TIP[r.emoji] ? ` · ${AGENT_RX_TIP[r.emoji]}` : ""}`).child(`${r.emoji} ${who}`);
    }));
  }
  // The ☺ hover tool and the right-click of a message open / close its picker.
  rxOpen(e, c) { this.rxMenu = this.rxMenu === e.key ? null : e.key; c.notify(); }

  // #225: the hover tools of a flat message row, at its right: the time (follow-up rows only; a header row shows it after the name, #226), "스레드 열기" (a leader's row, `lead`) and 복사 (a row with `text`). The row's own hover fill is the
  // hover cue; no per-row hover state (a redraw per hover would rebuild every row).
  sideTools(t, id, text, ms, lead = "", rxe = null) {
    const key = `bc-${id}`;
    const done = this.copied === key;
    return h_flex().flex_none().gap(2).items_center().h(fz(ICON_TIER.row.box))
      .child(div().flex_none().text_size(fz(10.5)).text_color(t.dim).child(ms ? clock(ms) : ""))
      .when(Boolean(rxe) && !this.compact, (el) => el.child(this.iconBtn(t, `rxo-${id}`, OWN("smile"), "반응 달기(이 데스크에만 보입니다. 세션에는 보내지 않습니다)", (c) => this.rxOpen(rxe, c), { tier: "row", color: t.dim }))) // #263: a line icon like the others, not a small "☺" glyph
      .when(Boolean(lead) && !this.compact, (el) => el.child(this.iconBtn(t, `bt-${id}`, OWN("message"), "이 워커의 스레드 열기", (c) => this.openThread(lead, c), { tier: "row", color: t.dim })))
      .when(Boolean(text) && !this.compact, (el) => el.child(this.iconBtn(t, key, done ? OWN("check") : OWN("copy"), done ? "복사됨" : "이 메시지의 글 전체를 클립보드에 복사합니다", (cx) => this.copy(key, unwrapTags(text), cx), { tier: "row", color: done ? t.working : t.dim })));
  }

  // #225: the round avatar of a message row (a leader's tint, the PO, "나") and the gutter width every row keeps (follow-up rows leave it empty).
  gutW() { return fz(this.compact ? 24 : 32); }
  msgAvatar(t, color, letter) {
    return div().flex_none().size(this.gutW()).rounded(6).bg(color + "33").flex().items_center().justify_center().text_size(fz(this.compact ? 11 : 13)).font_semibold().text_color(color).child(letter);
  }
  // #225: one flat message row: gutter (the avatar, empty for a follow-up), the column `col`, the hover `tools` at the right. The row's hover fill is `t.hover`.
  flatRow(t, rid, top, head, avatar, col, tools, rxe = null) {
    return h_flex().id(rid).flex_none().px(this.compact ? 8 : 14).pt(top).pb(2).gap(this.compact ? 8 : 10).items_start().hover((x) => x.bg(t.hover))
      .when(Boolean(rxe), (el) => el.on_mouse_down("right", (_e, c) => { c.stop_propagation(); this.rxOpen(rxe, c); })) // #237: right-click = the reaction picker
      .child(head ? avatar : div().flex_none().w(this.gutW()))
      .child(col)
      .child(tools ?? div());
  }

  codeBlock(t, text, html, id) {
    const done = this.copied === id;
    return h_flex().min_w(0).gap(6).items_start().px(8).py(5).rounded(6).bg(t.background).border(1).border_color(t.border)
      .child(div().flex_1().min_w(0).font_family(this.mono()).text_size(fz(11.5)).text_color(t.foreground).child(this.text(`${id}-t`, `<p><code>${html}</code></p>`)))
      .child(div().id(id).flex_none().px(7).h(fz(20)).rounded(10).flex().items_center().text_size(fz(10.5)).cursor_pointer().bg(t.raised).border(1).border_color(t.border)
        .text_color(done ? t.working : t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.copy(id, text, cx)).tooltip("이 명령만 클립보드에 복사합니다(붙여 넣거나 보내지 않습니다)").child(done ? "복사됨" : "복사"));
  }

  // Card title and section headings: the TextView ignores bold tags and the weight of the box around it, so the style goes on the
  // TextView element itself (still selectable).
  heading_text(t, id, html, size = 14) {
    return this.text(id, `<p>${html}</p>`).font_weight(700).text_size(fz(size)).text_color(t.foreground);
  }

  // The body as parts: prose (one selectable text, so a drag can run across headings, lists and lines) and command blocks (own box + 복사).
  body(t, it, id) {
    return v_flex().min_w(0).gap(5).children(it.parts.map((p, i) => {
      const key = `${id}-${i}`;
      if (p.t === "code") return div().min_w(0).pl(p.depth ? p.depth * 14 + 18 : 0).child(this.codeBlock(t, p.text, p.html, `copy-${key}`));
      if (p.t === "h") return div().min_w(0).pt(4).child(this.heading_text(t, key, p.html, 14.5));
      return div().min_w(0).text_size(fz(12.5)).text_color(t.foreground).child(typeof p.md === "string" && p.md ? this.md(key, p.md) : this.text(key, p.html));
    }));
  }

  // A speech bubble. Reports with more than a line start collapsed; "자세히" / "접기" flips it (kept per card in shared state).
  bubble(t, s, it, accent, a, poRec = 0) {
    const view = it.kind === "decision" ? decisionView(it.body) : null; // options found (#152): drawn as rows
    // #204: a decision with options folds too (the option cards stay drawn, only the background/intro and the tail text fold); one with nothing to hide has no toggle
    const dplan = view ? decisionFoldPlan(view, mdPlain(it.head || "").trim()) : null;
    const open = it.long && !view && this.isOpen(s, it);
    const dopen = Boolean(dplan?.foldable) && this.isOpen(s, it); // the same shared state as `open`, for a decision card
    const id = `b-${s.leader}-${it.ts}`;
    const mkToggle = (on) => div().id(`tg-${s.leader}-${it.ts}`).flex_none().px(8).h(fz(20)).rounded(10).flex().items_center().text_size(fz(10.5)).cursor_pointer().bg(t.raised)
      .border(1).border_color(t.border).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
      .on_click((_e, c) => { this.holdReading(); this.toggleOpen(s, it); this.reveal(this.spot(s, it)); c.notify(); }).child(on ? "접기" : "자세히");
    const toggle = it.long && !view ? mkToggle(open) : dplan?.foldable ? mkToggle(dopen) : null;
    // #225: a flat bordered card; a card that waits on the person gets a 3px red bar at its left (the row inside keeps the card's width).
    // An element is single-use: once a parent takes it, it cannot change. So the box is filled first and the card takes it last.
    const box = v_flex().min_w(0).px(12).py(8).gap(6).text_size(fz(12.5)).text_color(t.foreground).flex_1();
    const headline = it.head || it.lead || it.title;
    box.child(div().min_w(0).child(this.heading_text(t, `${id}-h`, it.headHtml, 16)));
    if (view) box.child(this.decisionBody(t, s, it, view, id, a, poRec));
    else if (!open) {
      if (it.lead && it.lead !== headline) box.child(div().min_w(0).max_h(34).overflow_hidden().text_size(fz(12)).text_color(t.muted).child(this.text(`${id}-lead`, `<p>${it.leadHtml}</p>`)));
    } else box.child(this.body(t, it, id));
    if (it.linkLabel || toggle) {
      box.child(h_flex().gap(6).items_center().flex_wrap()
        .when(Boolean(it.link), (el) => el.child(div().flex_none().px(6).rounded(5).bg(t.hover).text_size(fz(11)).text_color(t.ansi4 ?? t.foreground).child(this.text(`${id}-link`, it.linkHtml))))
        .child(div().flex_1())
        .when(Boolean(toggle), (el) => el.child(toggle)));
    }
    return h_flex().min_w(0).rounded(8).bg(t.raised).border(1).border_color(accent ? accent + "55" : t.border).overflow_hidden()
      .when(Boolean(accent), (el) => el.child(div().flex_none().w(3).bg(accent)))
      .child(box);
  }

  // #157: the option the PO recommended in its chat after this open decision report (one question only; several questions pick per group).
  poReco(v, e, it) {
    try {
      const view = decisionView(it.body);
      if (!view || view.groups.length !== 1 || view.groups[0].label !== "") return 0;
      return poRecommend(v.raw, e.leader, Number(it.ms) || 0, view.groups[0].options.map((o) => o.n), v.asks.filter((x) => x.kind === "decision").length === 1);
    } catch { return 0; }
  }

  // A decision report with options (#152): the question on top, then one card per option (the "N안" badge, the text, its detail, a 추천 tag and
  // accent on the recommended one). While the ask is open (`a`) a press on a card sends "N안 선택" (several questions: picks it, see pickGroup).
  // #204: `open` = the card's 자세히 state (read here from the shared state, same as bubble()). Collapsed (not open, and something to hide): the heading, each question's last line, the option
  // cards and their 추천 tags/reasons stay; the intro, the question's background lines and `rest` are left out. Open: all of it, as before.
  decisionBody(t, s, it, view, id, a, poRec = 0) {
    const head = mdPlain(it.head || "").trim();
    const plan = decisionFoldPlan(view, head);
    const open = plan.foldable && this.isOpen(s, it);
    const folded = plan.foldable && !open;
    const multi = plan.multi;
    const groups = multi ? decisionGroups(it.body) : [];
    const key = a ? this.askKey(a) : "";
    const picks = a && multi && this.gpick?.get(s.leader)?.key === key ? this.gpick.get(s.leader).picks : {};
    const done = a ? this.sentOf(a) : "";
    const live = Boolean(a) && done === ""; // a card only answers while the ask is open and not yet sent
    const accent = t.working;
    const row = (g, gi, o) => {
      const rid = `dopt-${s.leader}-${it.ts}-${gi}-${o.n}`;
      const picked = multi && picks[g.label] === o.n;
      const mark = o.recommended || picked;
      const body = v_flex().flex_1().min_w(0).gap(2)
        .child(div().min_w(0).text_size(fz(12.5)).text_color(t.foreground).child(mdPlain(o.text)))
        .children(String(o.detail || "").split("\n").filter(Boolean).map((d, di) => div().id(`${rid}-d${di}`).min_w(0).text_size(fz(11.5)).text_color(t.muted).child(mdPlain(d))))
        .when(o.recommended && Boolean(g.reason), (el) => el.child(div().min_w(0).text_size(fz(11.5)).text_color(accent).child(`추천 이유: ${mdPlain(g.reason)}`)));
      let el = h_flex().id(rid).min_w(0).gap(8).items_start().px(10).py(7).rounded(6)
        .bg(mark ? accent + "1a" : t.background).border(1).border_color(mark ? accent + "88" : t.border)
        .child(div().flex_none().px(7).h(fz(18)).rounded(5).flex().items_center().text_size(fz(11)).font_semibold().bg(mark ? accent + "33" : t.hover).text_color(mark ? accent : t.muted).child(`${o.n}안`))
        .child(body)
        .when(o.recommended, (x) => x.child(this.tag(t, "추천", "working")))
        .when(!multi && poRec === o.n, (x) => x.child(this.tag(t, "코디네이터 추천", "blocked")));
      if (!a) return el;
      if (!a.po) return el.opacity(0.5).tooltip(NO_PO()).on_mouse_down("left", stop);
      if (!live) return el;
      return el.cursor_pointer().on_mouse_down("left", stop).hover((x) => x.bg(accent + "26"))
        .tooltip(multi ? `${g.label}번 질문에 ${o.n}안을 고릅니다. 모든 질문을 고르면 한 번에 보냅니다` : `누르면 "${o.n}안 선택"을 ${a?.direct ? "워커" : "코디네이터"}에 보냅니다`)
        .on_click((_e, c) => (multi ? this.pickGroup(a, groups, g.label, o.n, c) : this.send(a, `${o.n}안 선택`, c, "choice")));
    };
    const out = v_flex().min_w(0).gap(8);
    const intro = plan.intro;
    const full = Boolean(a) && !folded; // collapsed: a short clipped plain line (no TextView that could grow) // #171: only a card still asking is laid out as selectable markdown; an answered one is plain text (each TextView is costly for the host, and a room holds many cards)
    const prose = (k, src) => (full ? this.md(k, src) : div().max_h(fz(54)).overflow_hidden().child(mdPlain(src)));
    if (intro && !folded) out.child(div().min_w(0).text_size(fz(12.5)).text_color(t.foreground).child(prose(`${id}-intro`, intro)));
    view.groups.forEach((g, gi) => {
      const q = folded ? plan.groups[gi].tail : plan.groups[gi].q;
      out.child(v_flex().min_w(0).gap(5)
        .when(multi, (el) => el.child(h_flex().min_w(0).gap(6).items_center()
          .child(div().flex_none().text_size(fz(12.5)).font_semibold().text_color(t.foreground).child(g.label))
          .child(div().min_w(0).text_size(fz(12.5)).font_semibold().text_color(t.foreground).child(mdPlain(g.title)))))
        .when(Boolean(q), (el) => el.child(div().min_w(0).text_size(fz(12.5)).text_color(t.foreground).child(prose(`${id}-q${gi}`, q))))
        .children(g.options.map((o) => row(g, gi, o)))
        .when(full && Boolean(g.rest), (el) => el.child(div().min_w(0).text_size(fz(12)).text_color(t.muted).child(this.md(`${id}-r${gi}`, g.rest)))));
    });
    return out;
  }

  // The AI of the room's coordinator (terminal `rpo`) and the count per AI of its workers, "Claude 2 · Codex 1" (a worker whose AI is unknown is left out).
  roomKinds(v, rpo) {
    const terms = this.liveTerms();
    const po = agKind(terms.find((x) => x.address === rpo));
    const n = new Map();
    for (const c of v.choices ?? []) { const k = agKind(terms.find((x) => x.name === c.id)); if (k) n.set(k, (n.get(k) ?? 0) + 1); }
    return { po, workers: [...n].map(([k, c]) => `${AG_KIND_FULL[k]} ${c}`).join(" · ") };
  }

  // #194: the model badge ("Opus 5.5 · medium") of a leader's session, or "" (no record = no badge, never a guess). The data strings come from inbox.cjs collect()
  // (models: by terminal address); the leader's LIVE terminal is found by name, else by the recorded address, like the PO of a leader. The terminal list is read at most every 2 s.
  leaderModel(s) {
    const now = Date.now();
    if (!this.modelTerms || now - this.modelTerms.at > 2000) this.modelTerms = { at: now, list: this.liveTerms() };
    const term = this.modelTerms.list.find((x) => x.name === s.leader) ?? this.modelTerms.list.find((x) => x.address && x.address === s.terminal);
    return String((term && this.data?.models?.[term.address]) || "");
  }

  // A message header: the leader's name (left out when `bare`, a follow-up line), the kind tag and the time.
  nameRow(t, s, it, extra, waiting, bare) {
    const model = bare ? "" : this.leaderModel(s);
    return h_flex().gap(6).items_center().min_w(0)
      .when(!bare, (el) => el.child(div().id(`peek-${s.leader}-${it?.ts ?? ""}`).min_w(0).truncate().text_size(fz(12)).font_semibold().text_color(tint(t, s.leader)).cursor_pointer()
        .hover((x) => x.text_color(t.foreground)).on_mouse_down("left", stop).on_click(() => this.peek(s)).tooltip("그 워커 터미널 들여다보기").child(shortName(s.leader))))
      .when(!bare && Boolean(it?.ms), (el) => el.child(this.headTime(t, it.ms))) // #226 (fix 10): "name · time"
      .when(Boolean(model), (el) => el.child(div().flex_none().max_w(130).truncate().text_size(fz(10)).text_color(t.dim).tooltip("실행 중인 모델(세션 기록의 마지막 응답 기준)").child(model)))
      .when(!bare && Boolean(this.accts?.get(s.leader)?.label), (el) => el.child(div().flex_none().max_w(150).truncate().text_size(fz(10.5)).text_color(t.dim).tooltip("이 워커 세션이 쓰는 Claude 계정").child(`이 세션 계정: ${this.accts.get(s.leader).label}`)))
      .when(!bare && Boolean(it?.linkRef), (el) => el.child(div().min_w(0).max_w(150).truncate().text_size(fz(10.5)).text_color(t.dim).child(it.linkRef)))
      .when(Boolean(it), (el) => el.child(this.kindTag(t, it, it.kind, waiting)))
      .when(!bare, (el) => el.child(div().flex_1()))
      .when(Boolean(extra), (el) => el.child(extra));
  }

  // One button of a multi-question decision card (#76): remember the pick; with every question picked, send "①1안, ②2안" at once and forget them.
  pickGroup(a, groups, label, n, cx) {
    const key = this.askKey(a);
    this.gpick ??= new Map();
    const cur = this.gpick.get(a.s.leader);
    const picks = cur?.key === key ? { ...cur.picks, [label]: n } : { [label]: n };
    const text = groupAnswer(groups, picks);
    if (!text) { this.gpick.set(a.s.leader, { key, picks }); cx.notify(); return; }
    this.gpick.delete(a.s.leader);
    this.send(a, text, cx, "choice");
  }

  // What a waiting leader's message offers: 링크 열기, 확인 완료 (verify), 답 쓰기 with its answer box, and what an answer does.
  askActions(t, a, cx) {
    const { s, kind, item, link } = a;
    const writing = this.writing === s.leader;
    const done = this.sentOf(a);
    const gets = a.direct ? "워커" : "코디네이터"; // #275
    const view = kind === "decision" ? decisionView(item?.body) : null; // #152: the bubble's option cards take the buttons' place
    const groups = kind === "decision" ? decisionGroups(item?.body) : []; // several questions (#76): one button row per question
    const opts = kind === "decision" && !groups.length ? decisionOptions(item?.body) : { options: [], recommended: 0 }; // once: the chips and the recommended one read the same list
    const key = this.askKey(a);
    const picks = this.gpick?.get(s.leader)?.key === key ? this.gpick.get(s.leader).picks : {};
    // Without "N안:" lines the card still shows what the report offers (#62): its 추천 / 답 lines and the quoted answers as buttons.
    const hint = kind === "decision" && !groups.length && opts.options.length < 2 ? decisionHints(item?.body) : { lines: [], answers: [], recommended: "" };
    const box = v_flex().min_w(0).gap(6)
      .children((view ? [] : groups).map((g, gi) => h_flex().id(`grp-${s.leader}-${gi}`).gap(6).items_center().flex_wrap()
        .child(div().flex_none().text_size(fz(12)).font_semibold().text_color(t.foreground).child(g.label))
        .children(g.options.map((n) => this.button(t, `opt-${s.leader}-${gi}-${n}`, `${n}안${n === g.recommended ? " (추천)" : ""}`, (c) => this.pickGroup(a, groups, g.label, n, c),
          { primary: picks[g.label] === n, disabled: a.po ? "" : NO_PO(), tip: `${g.label}번 질문에 ${n}안을 고릅니다. 모든 질문을 고르면 한 번에 보냅니다` })))))
      .when(groups.length > 0 && done === "", (el) => el.child(div().text_size(fz(11)).text_color(t.dim).child(`질문마다 하나씩 고르면 한 번에 보냅니다(${groups.filter((g) => !picks[g.label]).map((g) => g.label).join("·")} 남음)`)))
      .children(hint.lines.map((x, i) => div().id(`hint-${s.leader}-${i}`).min_w(0).text_size(fz(12)).text_color(t.foreground).child(x)))
      .child(h_flex().gap(6).items_center().flex_wrap()
        .when(Boolean(link) && link !== item?.link, (el) => el.child(this.button(t, `link-${s.leader}`, "링크 열기", (c) => openUrl(link, c))))
        .children(kind === "decision" && !view ? opts.options.map((n) => this.button(t, `opt-${s.leader}-${n}`, `${n}안 선택${n === opts.recommended ? " (추천)" : ""}`, (c) => this.send(a, `${n}안 선택`, c, "choice"), { primary: n === opts.recommended, disabled: a.po ? "" : NO_PO(), tip: a.direct ? CLIP_LEAD : CLIP })) : [])
        .children(hint.answers.map((w, i) => this.button(t, `ans-${s.leader}-${i}`, w, (c) => this.send(a, w, c, "choice"), { primary: w === hint.recommended, disabled: a.po ? "" : NO_PO(), tip: a.direct ? CLIP_LEAD : CLIP })))
        .when(kind === "verify", (el) => el.child(this.button(t, `ok-${s.leader}`, "확인 완료", (c) => this.send(a, "확인 완료", c, "verify"), { primary: true, disabled: a.po ? "" : NO_PO(), tip: a.direct ? CLIP_LEAD : CLIP })))
        .child(this.button(t, `write-${s.leader}`, writing ? "닫기" : "답 쓰기", (c) => { this.writing = writing ? null : s.leader; if (!writing) this.box(s.leader, c); this.reveal(this.spot(s, item)); c.notify(); }, { disabled: a.po ? "" : NO_PO() }))
        .child(div().text_size(fz(11)).text_color(done === "sent" ? t.working : done === "held" ? t.blocked : t.dim).child(done === "sent" ? `${gets}에 보냄 — 워커가 받으면 사라집니다` : done === "held" ? (this.isBlocked(a.po) ? `${gets}에 넣음 — ${gets}가 질문 중입니다. ${a.direct ? "워커 터미널의" : "방의"} 질문에 먼저 답하세요` : `${gets}에 넣음 — 말풍선의 'Enter 누르기'로 보내세요`) : `누르면 ${gets}에 바로 보내고, 워커가 받으면 사라집니다`)));
    if (!a.po) box.child(div().text_size(fz(11)).text_color(t.dim).child(NO_PO()));
    if (writing) {
      const input = this.box(s.leader, cx);
      this.kbDrawn?.add(input); // #233
      const row = this.picRow(t, s.leader);
      if (row) box.child(row);
      box.child(h_flex().id(`reply-${s.leader}`).gap(6).items_center()
        .on_key_down((e, c) => this.answerKey(s.leader, e, c))
        .on_drop((ev, c) => { try { c.stop_propagation(); } catch {} return this.dropPics(ev?.paths, c, s.leader); }) // this answer box only, not also the room box behind it
        .child(this.button(t, `attach-${s.leader}`, "그림·파일 붙이기", (c) => { this.pickPics(c, s.leader); }, { tip: `그림이나 다른 파일(PDF·문서·로그 등, 20 MB까지)을 골라 붙입니다. Cmd+V로 붙여넣거나 채팅 화면 어디에든 끌어다 놓아도 됩니다. 보내면 ${gets}가 파일을 열어 봅니다` }))
        .child(div().flex_1().min_w(0).on_mouse_down("left", stop).child(Textarea.new(input).min_h(fz(30)).px(10).py(5).rounded(8).border(1).border_color(t.input).bg(t.background).text_size(fz(12.5)).text_color(t.foreground)))
        .child(this.button(t, `send-${s.leader}`, "보내기", (c) => this.send(a, input.value(), c), { primary: true, disabled: a.po ? "" : NO_PO(), tip: a.direct ? CLIP_LEAD : CLIP })));
    }
    return box;
  }

  // The window's width changed: remember it, and redraw (softNotify: held while selecting) when the layout class changed or the width moved to
  // another 16px step, which is what the bubble cap follows (a redraw per step, not per pixel).
  onSize(width, cx) {
    const x = width < 360, n = width < WIDE_MIN;
    const wb = Math.round(width / 16);
    const grew = wb !== this.winB;
    this.winW = width; this.winB = wb;
    if (x !== this.compact || n !== this.narrow || grew) { this.compact = x; this.narrow = n; this.softNotify(cx, "size"); }
  }

  // #68: the room list's width now (the dragged one, kept within the window), and the grip on its right edge. A press on the grip starts a
  // drag; the window's mouse move resizes the list while the left button is held, and the release saves the width (setShared).
  roomWidthNow() { return roomWidth(this.roomW, this.winW); }
  roomGrip(t) {
    return div().id("po-rooms-grip").flex_none().w(5).h_full().cursor_col_resize().hover((s) => s.bg(t.border))
      .tooltip("끌어서 방 목록 너비 조절")
      .on_mouse_down("left", (e, c) => { this.rdrag = { x: Number(e?.position?.x) || 0, w: this.roomWidthNow() }; this.ui.press = true; this.ui.pressAt = Date.now(); c.stop_propagation(); });
  }
  roomDrag(e, cx) {
    const d = this.rdrag;
    if (!d) return;
    if (e?.pressed_button !== "left") { this.roomDragEnd(cx); return; }
    const x = Number(e?.position?.x);
    if (!Number.isFinite(x)) return;
    const w = roomWidth(d.w + (x - d.x), this.winW);
    if (w === this.roomW) return;
    this.roomW = w;
    try { cx.notify(); } catch {}
  }
  roomDragEnd(cx) {
    this.rdrag = null;
    this.ui.press = false;
    try { putShared(ROOM_W_KEY, this.roomW); } catch {}
    if (this.dirty && !this.ui.sel) this.softNotify(cx, "held");
    try { cx.notify(); } catch {}
  }

  // #226: the thread side pane's width now (the dragged one, kept within the chat column), and the grip on its left edge; dragging left widens it.
  // The same press / window mouse move / release as the room list's grip (#68); the release saves the width (setShared).
  threadColW() { return chatColW(this.winW, this.windowed && this.narrow, this.narrow, this.roomWidthNow(), SLIM_W); }
  threadWidthNow() { return threadWidth(this.threadW, this.threadColW(), THREAD_W); }
  threadGrip(t) {
    return div().id("thread-grip").flex_none().w(5).h_full().cursor_col_resize().hover((s) => s.bg(t.border))
      .tooltip("끌어서 스레드 칸 너비 조절")
      .on_mouse_down("left", (e, c) => { this.tdrag = { x: Number(e?.position?.x) || 0, w: this.threadWidthNow() }; this.ui.press = true; this.ui.pressAt = Date.now(); c.stop_propagation(); });
  }
  threadDrag(e, cx) {
    const d = this.tdrag;
    if (!d) return;
    if (e?.pressed_button !== "left") { this.threadDragEnd(cx); return; }
    const x = Number(e?.position?.x);
    if (!Number.isFinite(x)) return;
    const w = threadWidth(d.w - (x - d.x), this.threadColW(), THREAD_W); // the grip is on the left edge: moving left widens
    if (w === this.threadW) return;
    this.threadW = w;
    try { cx.notify(); } catch {}
  }
  threadDragEnd(cx) {
    this.tdrag = null;
    this.ui.press = false;
    if (this.threadW != null) { try { putShared(THREAD_W_KEY, this.threadW); } catch {} }
    if (this.dirty && !this.ui.sel) this.softNotify(cx, "held");
    try { cx.notify(); } catch {}
  }

  // The most px a message bubble may take (see bubbleCap). null before the first size report: the bubbles then use a percentage.
  capOf(minInner = 0) {
    const strip = this.windowed && this.narrow;
    if (this.inPane && this.threadBeside()) return bubbleCap(this.threadWidthNow(), minInner); // #225: rows drawn inside the thread side pane (#226: its dragged width)
    const col = chatColW(this.winW, strip, this.narrow, this.roomWidthNow(), SLIM_W);
    return bubbleCap(col != null && this.threadBeside() ? Math.max(0, col - this.threadWidthNow()) : col, minInner); // the timeline beside the pane is that much narrower
  }

  // The line above the drawn entries: the older ones are not drawn (each redraw rebuilds every bubble); a click draws MORE_STEP more of them.
  // #219: a leader's thread in the channel: the reports collapse into this one row (avatar, name, the newest title, how many answers, the time, an
  // unread count, a waiting badge). A click opens the thread. A card still waiting stays above it as its own entry.
  threadRow(t, e, v, cx) {
    const th = e.thread, lead = e.lead;
    const id = tlId(e.key);
    const title = th.head?.it ? String(th.head.it.head || th.head.it.lead || th.head.it.title || "").trim() : "";
    const kind = th.waiting ? (KIND[th.waiting] ?? KIND.other)[0] : "";
    const when = e.ms ? ago(new Date(e.ms).toISOString()) : "";
    const col = v_flex().flex_1().min_w(0).gap(2)
      .child(h_flex().min_w(0).gap(6).items_center()
        .child(div().min_w(0).truncate().text_size(fz(12)).font_semibold().text_color(tint(t, lead)).child(shortName(lead)))
        .when(Boolean(kind), (el) => el.child(this.tag(t, `${kind} 기다림`, "blocked")))
        .when(threadDraftKept(this.roomDrafts, this.draftRoom, v?.pick, th.key, lead), (el) => el.child(this.draftTag(t))) // #277: jumpToCard keys it "lead:<name>", openThread by the name
        .child(div().flex_1())
        .when(th.unread > 0, (el) => el.child(div().flex_none().px(5).h(fz(15)).rounded(8).bg(t.working).flex().items_center().text_size(fz(10)).font_semibold().text_color(t.chrome).child(String(th.unread)))))
      .child(div().min_w(0).truncate().text_size(fz(12)).text_color(t.muted).child(title || "보고 기록 없음"))
      .child(h_flex().min_w(0).gap(8).items_center().text_size(fz(11))
        .child(div().flex_none().font_semibold().text_color(t.working).child(th.replies > 0 ? `답글 ${th.replies}개` : "스레드 열기"))
        .when(Boolean(when), (el) => el.child(div().min_w(0).truncate().text_color(t.dim).child(`마지막 답글 ${when}`)))
        .child(div().flex_1())
        .child(svg(ICON("chevron-right")).size(fz(12)).text_color(t.dim)));
    return v_flex().flex_none().px(8).pt(8).child(h_flex().id(`th-${id}`).min_w(0).px(6).py(6).gap(10).items_start().rounded(8).cursor_pointer().on_mouse_down("left", stop)
      .when(Boolean(th.waiting), (el) => el.border(1).border_color(t.blocked + "55"))
      .hover((x) => x.bg(t.hover)).on_click((_e, c) => (th.kind === "lead" && th.key ? this.jumpToCard(th, c) : this.openThread(lead, c))).tooltip("눌러서 이 워커의 스레드 열기")
      .child(this.msgAvatar(t, tint(t, lead), initial(shortName(lead))))
      .child(col));
  }

  // #225: the lead whose thread a row's hover tool opens ("" inside a thread, in the dock/pane layout, or where there are no threads).
  threadLead(lead) { return this.nav?.thread || this.compact || !this.mained || !lead ? "" : lead; }

  // #219: open / close a leader's thread inside the channel (the sidebar part owns `this.nav`; without it a thread is opened in a plain channel nav).
  // #226: kind "m" = a message's thread (`lead` = its key in view().roots); its reply goes to the newest replier (threadLead, "" = the 코디네이터).
  // A message's thread follows its worker until the person picks the addressee (x, or an @name): a worker that joins later, or one whose terminal is gone,
  // moves the reply target (msgReplyTo with the live workers).
  threadAuto(v, th = null) {
    if (this.nav?.threadKind !== "m" || this.nav.threadPin) return;
    const t = th ?? (v.roots ?? []).find((x) => x.key === this.nav.thread);
    if (!t) return;
    const to = msgReplyTo(t, new Set((v.terms ?? []).filter((x) => isAgentName(x?.name)).map((x) => x.name)));
    if (to !== (this.nav.threadLead || "")) this.nav = { ...this.nav, threadLead: to };
  }
  openThread(lead, cx, kind = "lead") {
    if (!lead) return;
    const was = this.nav ?? { section: "channel", channel: null };
    let room = null, to = null, since = 0;
    try {
      const v = this.view(); room = v.pick || null;
      const th = kind === "m" ? (v.roots ?? []).find((x) => x.key === lead) : (v.threads ?? []).find((x) => x.lead === lead);
      if (kind === "m") to = msgReplyTo(th, new Set((v.terms ?? []).filter((x) => isAgentName(x?.name)).map((x) => x.name)));
      since = th?.unread > 0 ? Number(th.since) || 0 : 0; // #324 (Slack): the "새 메시지" line stays where the unread began while the thread is open
    } catch {}
    this.tSince = { id: `${kind === "m" ? "m" : "t"}:${lead}`, ms: since };
    this.tJumpOn = false;
    this.nav = { ...was, section: "channel", thread: lead, threadRoom: room, threadKind: kind === "m" ? "m" : null, threadLead: kind === "m" ? to ?? "" : null, threadPin: false }; // #219: the room the thread belongs to (view() closes it when the room on screen is another one)
    this.tFresh = `${kind === "m" ? "m" : "t"}:${lead}`; // #255: its first draw is a short one (threadFirst)
    try { this.markThread(null, true); } catch {} // #255: queued, no setShared during the open
    cx?.notify?.();
  }
  // #226 (D): open a message's thread (msgThreads). (#273): always at its end: the user wants the newest always visible, so no card is jumped to
  // (tCard stays null; nothing sets it since #273).
  jumpToCard(th, cx) {
    if (!th?.key) return;
    this.tCard = null;
    this.openThread(th.key, cx, "m");
  }
  closeThread(cx) {
    if (!this.nav?.thread) return;
    this.nav = { ...this.nav, thread: null, threadRoom: null, threadKind: null, threadLead: null };
    if (this.tp && (this.tp.where ?? this.tp.room) !== this.tp.room) { this.tp = null; this.tpGen++; } // #233: a thread's preview closes with it (the draft stays)
    cx?.notify?.();
  }
  // #420 모두 읽음: every room and every thread listed in the 받은함 is read now (the phone gets it through seen.json's merge).
  markAllRead(v, cx) {
    try {
      const all = this.inboxThreads(v), now = Date.now(), poOf = new Map(this.chCur(v).rows.map((r) => [r.id, r.po]));
      const threads = [...(all.rows ?? []), ...(all.past ?? [])].map((r) => (poOf.get(r.channel) ? `${poOf.get(r.channel)}|${r.lead}` : ""));
      const m = allReadMarks(sharedNow(SEEN_KEY) ?? {}, this.lateGet(THREAD_SEEN_KEY) ?? {}, (v.tabs ?? []).map((x) => x.id), threads, now);
      putShared(SEEN_KEY, m.seen);
      this.lateWant(THREAD_SEEN_KEY, m.tseen);
      this.say("모두 읽음으로 표시했습니다");
    } catch (e) { this.say(`읽음으로 표시하지 못했습니다: ${cutHead(String(e?.message ?? e), 100)}`, true); }
    cx?.notify?.();
  }
  // #421 세션 나가기 (on) / 되돌리기: the leader's log moves into the archive or back (inbox.cjs leaveLeader / restoreLeader). A working session or one that
  // waits on an answer stays. done(text, bad) tells the person (the phone, for a phone request).
  leaveLead(name, on, cx, done = (text, bad) => this.say(text, bad)) {
    const term = this.liveTerms().find((x) => x?.name === name);
    if (on && term && isBusy(term)) { done("작업 중인 세션은 나갈 수 없습니다. 작업이 끝난 뒤 나가세요", true); cx?.notify?.(); return; }
    cx.spawn(async (c) => {
      let out = {};
      try { const r = await exec("node", [HELPER(), on ? "leader-leave" : "leader-restore", name], { timeout: 8000 }); out = JSON.parse(r.stdout || "{}"); } catch {}
      if (out.ok) {
        if (on && this.nav?.thread === name) this.closeThread(c);
        done(on ? `${shortName(name)} 세션에서 나갔습니다. 보관함에서 되돌릴 수 있습니다` : `${shortName(name)} 세션을 되돌렸습니다`);
        this.load(c);
      } else done(out.error === "open" ? "답을 기다리는 결정·확인 요청이 있어 나갈 수 없습니다" : on ? "세션에서 나가지 못했습니다" : "세션을 되돌리지 못했습니다", true);
      try { c.notify(); } catch {}
    });
  }

  // #255: true on the first draw of the thread `id` just opened (openThread): that draw builds firstRows with no picture and asks for one more
  // draw (dirty: after the redraw gap), which builds the rest and goes to the end again (tJump: the rows above the newest moved it), or to the
  // card tCard names (tCard again; nothing sets it since #273).
  threadFirst(id) {
    if (this.tPart === id) { if (this.tPartCard) this.tCard = this.tPartCard; else this.tJump = true; }
    if (this.tPart) { this.tPart = null; this.tPartCard = null; }
    if (this.tFresh !== id) return false;
    this.tFresh = null;
    this.tPart = id;
    this.tPartCard = this.tCard ?? null;
    this.dirty = true;
    this.dirtyWhy ||= "thread-rest";
    return true;
  }

  // #219: one leader's thread as the body of a channel: a header (← 채널, the name, its status, 들여다보기), the thread's items oldest first (cards keep their
  // answer buttons), and the thread's own input at the bottom (its draft is its own; a send goes to the leader through the PO).
  threadView(t, v, cx) {
    if (this.nav?.threadKind === "m") return this.msgThreadView(t, v, cx);
    const lead = this.nav?.thread;
    const th = (v.threads ?? []).find((x) => x.lead === lead);
    const s = (this.data?.leaders ?? []).find((l) => l.leader === lead) ?? { leader: lead };
    const term = (v.terms ?? []).find((x) => x.name === lead) ?? null;
    const alert = this.leadAlert(lead, term, th?.items ?? []); // #324: 꺼짐 (no 완료 report) in red, a long turn says how long
    const state = alert ? alert.text : !term ? "연결 끊김" : isWorking(term) ? "작업 중" : th?.waiting ? `${(KIND[th.waiting] ?? KIND.other)[0]} 기다림` : "대기";
    const mth = (v.roots ?? []).find((x) => x.key === `lead:${lead}`); // #382: the worker's own thread of the message model: its task name and the message it started from
    const base = th?.items ?? [];
    const all = rawFold(mth?.origin && !base.some((e) => e.key === mth.origin.key) ? [...base, mth.origin].sort((a, b) => (Number(a.ms) || 0) - (Number(b.ms) || 0)) : base, `t:${lead}`, this.foldOpen.has(`raw|t:${lead}`)); // #226 (F)
    const room = `${v.pick}\u0001t:${lead}`; // the "이전 보기" counter of this thread (like a room's)
    const cap = this.lastCap = MAX_ENTRIES + (this.moreN.get(room) ?? 0);
    const rows = all.filter((e, i) => i >= all.length - cap || e.waiting); // only the newest are drawn (each redraw rebuilds every bubble); a waiting card always is
    const first = this.threadFirst(`t:${lead}`); // #255
    const items = tlMarks(groupTimeline(first ? firstRows(rows) : rows), this.sinceOf(`t:${lead}`)); // #324: day dividers and the "새 메시지" line
    if (all.length > rows.length) items.unshift({ who: "more", key: `more|${room}`, n: all.length - rows.length, room });
    this.tAllN = all.length;
    const inb = this.nav?.section === "inbox"; // opened from the Inbox: the list is beside it (wide) or it replaced the list (a back button)
    const chName = this.chCur(v).sel?.name ?? "";
    this.tLast = items.length; // #226: the end sentinel below (not the last row: a row taller than the list would show its top)
    const side = !inb && this.threadBeside(); // #225: the right side pane: a fixed-height header with a close icon instead of the "← 채널" button
    this.inPane = true;
    this.noPics = first; // #255: no picture on the first draw (its box keeps the size)
    let trows;
    const cardAt = this.tCard ? items.findIndex((e) => e.key === this.tCard) : -1; // #324: a 멘션 row opened this thread at the person's line
    try { trows = items.map((e) => this.entryRow(t, e, v, cx)); } finally { this.inPane = false; this.noPics = false; }
    this.threadFollow(tlKey(`${v.pick}~t:${lead}`, all), cx, cardAt >= 0 ? cardAt : null);
    const lmu = this.muted("lead", lead); // #324
    const sbt = isSubThreadName(lead) ? (this.data?.subThreads ?? []).find((x) => x.leader === lead)?.subt ?? null : null;
    if (sbt) return this.subThreadView(t, sbt, { inb, side, trows, items });
    return v_flex().id("thread-view").flex_1().min_h(0).min_w(0)
      .on_drop((ev, c) => { try { c.stop_propagation(); } catch {} return this.dropPics(ev?.paths, c); }) // #253: a drop anywhere in an open thread joins its composer (the one chat box), like the room's chat area
      .child(h_flex().id("thread-head").flex_none().min_w(0).px(10).py(6).gap(8).items_center().border_b(1).border_color(t.border).when(side, (el) => el.h(fz(44)).py(0))
        .when(!inb && !side, (el) => el.child(this.button(t, "thread-back", "← 채널", (c) => this.closeThread(c), { tip: "채널로 돌아가기" })))
        .when(inb && !this.inboxWide(), (el) => el.child(this.button(t, "thread-back", "← 받은함", (c) => this.closeThread(c), { tip: "받은함 목록으로 돌아가기" })))
        .child(this.avatar(t, lead))
        .child(v_flex().flex_1().min_w(0)
          .child(div().min_w(0).truncate().text_size(fz(12.5)).font_semibold().text_color(t.foreground).child(mth?.task || `스레드${chName ? ` · #${chName}` : ""}`))
          .child(h_flex().min_w(0).gap(6).items_center().text_size(fz(10.5))
            .child(div().flex_none().font_semibold().text_color(tint(t, lead)).child(shortName(lead)))
            .when(lmu, (el) => el.child(this.muteMark(t)))
            .child(div().min_w(0).truncate().text_color(alert?.key === "gone" ? t.blocked : t.dim).when(Boolean(alert), (el) => el.font_semibold()).child(state))))
        .child(this.iconBtn(t, "thread-mute", OWN(lmu ? "bell-off" : "bell"), lmu ? "이 워커 알림 꺼짐 · 눌러서 다시 켜기" : "이 워커 알림 끄기 (폰 알림이 오지 않습니다)", (c) => this.setMute("lead", lead, !lmu, c), { tier: "bar" }))
        .child(this.button(t, "thread-peek", "들여다보기", () => this.peek(s), { tip: "그 워커 터미널 들여다보기", disabled: term ? "" : "그 워커 터미널이 지금 없습니다." }))
        .child(this.iconBtn(t, "thread-leave", OWN("archive"), "세션 나가기: 목록과 안 읽음에서 뺍니다(기록은 보관함에 남고 되돌릴 수 있습니다)", (c) => this.leaveLead(lead, true, c), { tier: "bar" })) // #421
        .when(side, (el) => el.child(this.iconBtn(t, "thread-back", OWN("close"), "스레드 닫기", (c) => this.closeThread(c), { tier: "bar" }))))
      .child(this.threadBox(t, v_flex().id("thread-items").flex_1().min_h(0).overflow_y_scrollbar().pb(10).when(Boolean(this.tscroll), (el) => el.track_scroll(this.tscroll))
        .children(items.length ? [...trows, div().id("thread-end").flex_none().h(1)] : [div().id("thread-empty").px(14).pt(14).text_size(fz(12)).text_color(t.dim).child("이 워커의 글이 아직 없습니다.")])))
      // the addressed leader as a fixed chip (not removable) in the composer's toolbar: a send goes straight into its terminal (#226; no row of its own)
      .child(this.chatBox(t, v, div().id("thread-to-chip").flex_none().h(fz(20)).px(8).rounded(10).bg(tint(t, lead) + "26").flex().items_center().text_size(fz(11)).font_semibold().text_color(tint(t, lead))
        .tooltip(`여기서 보낸 글은 ${shortName(lead)}의 터미널로 바로 들어갑니다(워커에게 바로 보냅니다).`).child(`@${shortName(lead)}`)));
  }

  // #492 a coordinator subagent's own thread: its task as the title, its role and state, the coordinator's ask and its answer. No terminal, so no peek, mute,
  // leave or composer (the person answers the coordinator in the channel).
  subThreadView(t, sbt, { inb, side, trows, items }) {
    const state = sbt.state === "running" ? "작업 중" : sbt.state === "done" ? "끝남" : "응답 없음";
    return v_flex().id("thread-view").flex_1().min_h(0).min_w(0)
      .child(h_flex().id("thread-head").flex_none().min_w(0).px(10).py(6).gap(8).items_center().border_b(1).border_color(t.border).when(side, (el) => el.h(fz(44)).py(0))
        .when(!inb && !side, (el) => el.child(this.button(t, "thread-back", "← 채널", (c) => this.closeThread(c), { tip: "채널로 돌아가기" })))
        .when(inb && !this.inboxWide(), (el) => el.child(this.button(t, "thread-back", "← 받은함", (c) => this.closeThread(c), { tip: "받은함 목록으로 돌아가기" })))
        .child(this.circle(t, tint(t, sbt.role || "서브에이전트"), initial(sbt.role || "서브에이전트")))
        .child(v_flex().flex_1().min_w(0)
          .child(div().min_w(0).truncate().text_size(fz(12.5)).font_semibold().text_color(t.foreground).child(sbt.title || "서브에이전트"))
          .child(h_flex().min_w(0).gap(6).items_center().text_size(fz(10.5))
            .child(div().flex_none().font_semibold().text_color(tint(t, sbt.role || "서브에이전트")).child(sbt.role || "서브에이전트"))
            .child(div().min_w(0).truncate().text_color(t.dim).child(`코디네이터의 서브에이전트 · ${state}`))))
        .when(side, (el) => el.child(this.iconBtn(t, "thread-back", OWN("close"), "스레드 닫기", (c) => this.closeThread(c), { tier: "bar" }))))
      .child(this.threadBox(t, v_flex().id("thread-items").flex_1().min_h(0).overflow_y_scrollbar().pb(10).when(Boolean(this.tscroll), (el) => el.track_scroll(this.tscroll))
        .children(items.length ? [...trows, div().id("thread-end").flex_none().h(1)] : [div().id("thread-empty").px(14).pt(14).text_size(fz(12)).text_color(t.dim).child("이 서브에이전트의 글이 아직 없습니다.")])))
      .child(div().id("thread-sub-note").flex_none().px(12).py(8).border_t(1).border_color(t.border).text_size(fz(11)).text_color(t.dim)
        .child("코디네이터가 띄운 서브에이전트의 스레드입니다. 답은 채널에서 코디네이터에게 보내세요."));
  }

  // #226 (the thread model): a message's thread: the message first, then every reply in order (cards keep their answer buttons; an auto-forward is one muted
  // line). The input below sends to the chip's agent (the newest replier; x = the 코디네이터); an @mention typed in the text wins.
  msgThreadView(t, v, cx) {
    const key = this.nav?.thread;
    const th = (v.roots ?? []).find((x) => x.key === key) ?? null;
    this.threadAuto(v, th);
    const to = this.nav?.threadLead || "";
    const s = to ? (this.data?.leaders ?? []).find((l) => l.leader === to) ?? { leader: to } : null;
    const term = to ? (v.terms ?? []).find((x) => x.name === to) ?? null : null;
    const all = rawFold(th?.items ?? [], `m:${key}`, this.foldOpen.has(`raw|m:${key}`)); // #226 (F): raw AI-to-AI lines folded into one line
    const room = `${v.pick}\u0001m:${key}`; // the "이전 보기" counter of this thread
    const cap = this.lastCap = MAX_ENTRIES + (this.moreN.get(room) ?? 0);
    const rows = all.filter((e, i) => i >= all.length - cap || e.waiting);
    const first = this.threadFirst(`m:${key}`); // #255
    const items = tlMarks(groupTimeline(first ? firstRows(rows, THREAD_FIRST_N, th?.root?.key ?? null, this.tCard ?? null) : rows), this.sinceOf(`m:${key}`)); // #324
    if (all.length > rows.length) items.unshift({ who: "more", key: `more|${room}`, n: all.length - rows.length, room });
    this.tAllN = all.length;
    const inb = this.nav?.section === "inbox";
    const chName = this.chCur(v).sel?.name ?? "";
    const side = !inb && this.threadBeside();
    const title = th?.root ? String(th.root.text ?? "").split("\n").find((x) => x.trim()) ?? "" : th?.lead ? shortName(th.lead) : "";
    // #226 (G): the status sits under the person's newest message here (th.mine), like the channel's meta row; no header status text and no "···"
    // bubbles at the end (the "작업 중…" line under that message is the one place that says an agent works on it)
    const mk = th ? (th.mine === undefined ? th.root : th.mine)?.key ?? null : null;
    this.inPane = true;
    this.noPics = first; // #255: no picture on the first draw (its box keeps the size)
    const trows = [];
    let cardAt = null; // #226 (D): the row of the card tCard names (unused since #273)
    try {
      let put = false;
      for (const e of items) {
        if (this.tCard && e.key === this.tCard) cardAt = trows.length;
        trows.push(this.entryRow(t, e, v, cx));
        if (!put && mk && e.key === mk) { const s = this.paneStatus(t, th, v); if (s) trows.push(s); put = true; }
      }
      if (!put && th) { const s = this.paneStatus(t, th, v); if (s) trows.push(s); } // no message of the person shown (a "lead" thread): at the end
    } finally { this.inPane = false; this.noPics = false; }
    this.tLast = trows.length; // the index of the end sentinel
    this.threadFollow(tlKey(`${v.pick}~m:${key}`, all), cx, cardAt);
    const chip = to
      ? h_flex().id("thread-to-chip").flex_none().h(fz(20)).pl(8).pr(2).gap(2).rounded(10).bg(tint(t, to) + "26").items_center().text_size(fz(11)).font_semibold().text_color(tint(t, to))
        .tooltip(`여기서 보낸 글은 ${shortName(to)}의 터미널로 바로 들어갑니다. x를 누르면 코디네이터에게 보냅니다.`)
        .child(div().flex_none().child(`@${shortName(to)}`))
        .child(this.iconBtn(t, "thread-to-x", OWN("close"), "코디네이터에게 보내기로 바꾸기", (c) => { this.nav = { ...this.nav, threadLead: "", threadPin: true }; c.notify(); }, { tier: "chip", color: tint(t, to) }))
      : div().id("thread-to-chip").flex_none().h(fz(20)).px(8).rounded(10).bg(t.working + "26").flex().items_center().text_size(fz(11)).font_semibold().text_color(t.working)
        .tooltip("여기서 보낸 글은 이 방의 코디네이터에게 갑니다. @워커를 적으면 그 워커에게 바로 갑니다.").child("코디네이터");
    return v_flex().id("thread-view").flex_1().min_h(0).min_w(0)
      .on_drop((ev, c) => { try { c.stop_propagation(); } catch {} return this.dropPics(ev?.paths, c); }) // #253: a drop anywhere in an open thread joins its composer (the one chat box), like the room's chat area
      .child(h_flex().id("thread-head").flex_none().min_w(0).px(10).py(6).gap(8).items_center().border_b(1).border_color(t.border).when(side, (el) => el.h(fz(44)).py(0))
        .when(!inb && !side, (el) => el.child(this.button(t, "thread-back", "← 채널", (c) => this.closeThread(c), { tip: "채널로 돌아가기" })))
        .when(inb && !this.inboxWide(), (el) => el.child(this.button(t, "thread-back", "← 받은함", (c) => this.closeThread(c), { tip: "받은함 목록으로 돌아가기" })))
        .child(v_flex().flex_1().min_w(0)
          .child(div().min_w(0).truncate().text_size(fz(12.5)).font_semibold().text_color(t.foreground).child(`스레드${chName ? ` · #${chName}` : ""}`))
          .child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.muted).child(title)))
        .when(Boolean(s), (el) => el.child(this.button(t, "thread-peek", "들여다보기", () => this.peek(s), { tip: "그 워커 터미널 들여다보기", disabled: term ? "" : "그 워커 터미널이 지금 없습니다." })))
        .when(side, (el) => el.child(this.iconBtn(t, "thread-back", OWN("close"), "스레드 닫기", (c) => this.closeThread(c), { tier: "bar" }))))
      .child(this.threadBox(t, v_flex().id("thread-items").flex_1().min_h(0).overflow_y_scrollbar().pb(10).when(Boolean(this.tscroll), (el) => el.track_scroll(this.tscroll))
        .children(trows.length ? [...trows, div().id("thread-end").flex_none().h(1)] : [div().id("thread-empty").px(14).pt(14).text_size(fz(12)).text_color(t.dim).child("이 스레드의 글이 아직 없습니다.")])))
      .child(this.chatBox(t, v, chip)); // #226: the composer only: the addressee chip sits in its toolbar (no 받는 대상 row, no 멈추기 row)
  }

  // #226: the line under one of the person's messages in the channel: before any reply its status chip (👀 전달됨 / ⚙️ 작업 중 / ❓ 답 기다림 / ⚠️ 오류);
  // with replies the repliers' small avatars, "답 N개 · 마지막 답 <time>" and an unread count. ⚠️ adds the error line and what to do. A click opens the thread.
  rootMeta(t, e, v) {
    const th = e.thread;
    const id = tlId(e.key);
    const live = this.liveOf(v);
    const st = msgStatus(th, live), err = st === "err" ? msgErr(th, live) : "";
    let chip = st ? MSG_CHIP[st] : null;
    const n = th?.replies ?? 0;
    const mini = (w) => { const po = w === "po"; const col = po ? t.working : tint(t, w); return div().flex_none().size(fz(16)).rounded(4).bg(col + "33").flex().items_center().justify_center().text_size(fz(9.5)).font_semibold().text_color(col).child(po ? "코" : initial(shortName(w))); };
    const when = th?.last && n ? clock(th.last) : "";
    // the live work of the agents holding this message, while its thread is closed (an open thread shows their "···" rows at its end instead)
    const open = this.nav?.threadKind === "m" && this.nav?.thread === th?.key;
    const shown = Boolean(th?.root && v?.rxWork?.get(th.root.key)?.length); // #251: the message's own reaction row shows ⚙️ 작업 중 and the step: not twice
    const typers = open || shown ? [] : this.holdTypers(v, th);
    const act = typers.length ? `작업 중… ${typers.map((x) => this.activityOf(x)).find(Boolean) ?? ""}`.trim() : "";
    if (shown && st === "work") chip = null;
    const actEl = () => div().id(`rm-act-${id}`).min_w(0).truncate().text_size(fz(11)).text_color(t.dim).tooltip(act).on_hover(this.hoverDiag("act")).child(act); // #255: the whole line on hover (it is cut to the width)
    const drafted = threadDraftKept(this.roomDrafts, this.draftRoom, v?.pick, th?.key); // #277: an unsent reply waits in this thread
    const poRoot = th?.root?.who === "po" && NAMES.preset !== "coordinator"; // #322: a thread a 코디네이터 line started: "스레드로 답하기" until it has a reply (the coordinator model answers in the main input)
    if (!chip && !n && !act && !drafted && !poRoot) return div().id(`rm-${id}`).flex_none();
    const line = h_flex().id(`rm-${id}`).min_w(0).px(6).py(3).gap(6).items_center().rounded(6).cursor_pointer().on_mouse_down("left", stop)
      .hover((x) => x.bg(t.hover)).on_click((_e, c) => this.jumpToCard(th, c)).tooltip(poRoot ? "눌러서 이 코디네이터 말에 스레드로 답하기" : "눌러서 이 메시지의 스레드 열기")
      .when(poRoot && !n, (el) => el.child(div().flex_none().text_size(fz(11)).text_color(t.dim).child("스레드로 답하기")))
      .children((n ? th.repliers ?? [] : []).slice(0, 3).map(mini))
      .when(n > 0, (el) => el.child(div().flex_none().text_size(fz(11)).font_semibold().text_color(t.working).child(`답 ${n}개`)))
      .when(Boolean(act) && n > 0, (el) => el.child(actEl())) // next to "답 N개"
      .when(Boolean(when), (el) => el.child(div().flex_none().text_size(fz(11)).text_color(t.dim).child(`마지막 답 ${when}`)))
      .when(Boolean(chip), (el) => el.child(this.tag(t, `${chip[0]} ${chip[1]}`, chip[2])))
      .when(Boolean(act) && !n, (el) => el.child(actEl())) // no reply yet: next to the chip
      .when(drafted, (el) => el.child(this.draftTag(t)))
      .when((th?.unread ?? 0) > 0, (el) => el.child(div().flex_none().px(5).h(fz(15)).rounded(8).bg(t.working).flex().items_center().text_size(fz(10)).font_semibold().text_color(t.chrome).child(String(th.unread))));
    return v_flex().flex_none().pl((this.compact ? 8 : 14) + this.gutW() + (this.compact ? 8 : 10) - 6).pr(14).pt(2).gap(2)
      .child(line)
      .when(Boolean(err), (el) => el.child(div().min_w(0).px(6).text_size(fz(11)).text_color(t.blocked).child(`⚠️ ${err} — ${MSG_ERR_HINT}`)));
  }

  // #226 (G): inside an open thread, the status of the person's newest message there (th.mine: msgStatus belongs to it), drawn right under that message
  // the way the channel's meta row draws it: the chip, "작업 중… <activity>" while an agent holding the message works, and ⚠️'s line. null: no status.
  // #226: a thread never looks empty after a 전달: while no visible reply follows that message (only folded AI-to-AI lines, or nothing), the line also
  // says whom it went to ("lead-x 에 전달됨") and reads ⚙️ 작업 중 once a hidden line shows the agent took it (msgStatus counts that line as an answer).
  paneStatus(t, th, v) {
    const live = this.liveOf(v);
    const q = paneQuiet(th);
    let st = msgStatus(th, live);
    if (!st && q.quiet && q.raw) st = "work";
    let chip = st ? MSG_CHIP[st] : null;
    const err = st === "err" ? msgErr(th, live) : "";
    const typers = this.holdTypers(v, th);
    let act = typers.length ? `작업 중… ${typers.map((x) => this.activityOf(x)).find(Boolean) ?? ""}`.trim() : "";
    let sent = q.quiet && q.names.length && (st || act || q.fwd) ? `${q.names.map(shortName).join(", ")} 에 전달됨` : "";
    if (sent && st === "eyes") { sent = `👀 ${sent}`; chip = null; } // the names say 전달됨 already
    const mine = th?.mine === undefined ? (th?.kind === "m" ? th.root : null) : th?.mine;
    if (mine && v?.rxWork?.get(mine.key)?.length) { act = ""; if (st === "work") chip = null; } // #251: that message's reaction row shows ⚙️ 작업 중 and the step
    if (!chip && !act && !sent) return null;
    return v_flex().id("thread-status").flex_none().pl((this.compact ? 8 : 14) + this.gutW() + (this.compact ? 8 : 10) - 6).pr(14).pt(2).gap(2)
      .child(h_flex().min_w(0).px(6).py(3).gap(6).items_center()
        .when(Boolean(sent), (el) => el.child(div().id("thread-sent").flex_none().text_size(fz(11)).text_color(t.dim).child(chip || act ? `${sent} ·` : sent)))
        .when(Boolean(chip), (el) => el.child(this.tag(t, `${chip[0]} ${chip[1]}`, chip[2])))
        .when(Boolean(act), (el) => el.child(div().id("thread-act").min_w(0).truncate().text_size(fz(11)).text_color(t.dim).child(act))))
      .when(Boolean(err), (el) => el.child(div().min_w(0).px(6).text_size(fz(11)).text_color(t.blocked).child(`⚠️ ${err} — ${MSG_ERR_HINT}`)));
  }

  // #226 (fix 8): an auto-forward (자동 전달) is never a message: one muted line in its thread; with a Claude Code error in it, a short ⚠️ line from that agent.
  autoRow(t, e, top, id) {
    const it = e.it ?? {};
    const err = agentError(`${it.title ?? ""}\n${it.body ?? ""}`);
    const who = shortName(e.leader ?? "");
    if (err) {
      const col = v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().min_w(0).gap(6).items_center()
          .child(div().min_w(0).truncate().text_size(fz(12)).font_semibold().text_color(tint(t, e.leader)).child(who))
          .when(Boolean(e.ms), (el) => el.child(this.headTime(t, e.ms))))
        .child(div().min_w(0).text_size(fz(12.5)).text_color(t.blocked).child(`⚠️ ${err}`))
        .child(div().min_w(0).text_size(fz(11)).text_color(t.dim).child(MSG_ERR_HINT));
      return this.flatRow(t, `au-${id}`, top, true, this.msgAvatar(t, tint(t, e.leader), initial(who)), col, null);
    }
    const gist = String(it.body ?? "").split("\n").map((x) => x.trim()).find((x) => /^[-*•]?\s*핵심\s*:/.test(x))?.replace(/^[-*•]?\s*핵심\s*:\s*/, "") ?? "";
    return h_flex().id(`au-${id}`).flex_none().min_w(0).pl((this.compact ? 8 : 14) + this.gutW() + (this.compact ? 8 : 10)).pr(14).pt(4).gap(6).items_center().text_size(fz(11)).text_color(t.dim)
      .child(div().flex_none().child("⚙️"))
      .child(div().min_w(0).truncate().child(`${who} 작업 멈춤${gist ? ` · ${gist}` : ""}`))
      .when(Boolean(e.ms), (el) => el.child(div().flex_none().child(clock(e.ms))));
  }

  // #226: an open thread's list follows its newest like the room's list (tlFollow / sendFollow, #221): a thread just opened and a new row while the
  // list is at its end go to the end; a send from the thread goes there at once (tJump) and once more when its row lands (tSentAt); one who
  // scrolled up keeps the place. The handle's numbers are those of the last layout; the retry lands after the new layout.
  // #226 (D): `cardAt` = the row of the card tCard names (nothing sets it since #273): the list goes there once (not to its end), then follows as before.
  threadFollow(key, cx, cardAt = null) {
    const h = this.tscroll;
    const card = cardAt != null;
    this.tCard = null;
    if (!h) { this.tSeen = key; return; }
    let atEnd = true;
    try { const o = h.offset(), vp = h.viewport_size(), ct = h.content_size(); atEnd = atBottom(o.y, vp.height, ct.height); } catch {}
    const mine = sendFollow(this.tSentAt, Date.now(), key, this.tSeen);
    if (mine) this.tSentAt = 0;
    const pre = String(key).split("|")[0], fresh = String(this.tSeen ?? "").split("|")[0] !== pre; // a thread just opened (or switched to)
    const go = card || this.tJump || mine || tlFollow(this.tSeen, key, atEnd);
    this.tJump = false;
    this.tSeen = key;
    if (!go) return;
    // #273: the end's index is read when each scroll happens, not once here: the first draw of a just-opened thread has only its newest rows
    // (tLast small), the rest lands ~120ms later (tLast grows), and the timers below must follow it instead of pulling the view to a middle row.
    const end = () => { try { h.scroll_to_item(card && !mine ? cardAt : this.tLast ?? 0); } catch {} };
    end();
    if (!fresh || card) { try { cx.timer.after(80, () => { if (!quietNow(this.ui, Date.now())) end(); }); } catch {} return; }
    // #250: a thread just opened lays out over several frames (pictures, long bubbles), so one try at 80ms could land above its end.
    // Go to the end again while the list still grows, until the person scrolls up or another thread opens.
    let last = null, stop = false;
    const again = () => {
      if (stop || String(this.tSeen ?? "").split("|")[0] !== pre) { stop = true; return; }
      if (quietNow(this.ui, Date.now())) return;
      try {
        const o = h.offset(), vp = h.viewport_size(), ct = h.content_size();
        if (last && o.y + vp.height < ct.height - PIN_SLACK && ct.height <= last.ct + 1 && vp.height >= last.vh - 1) { stop = true; return; } // the person scrolled up
        last = { ct: ct.height, vh: vp.height };
      } catch {}
      end();
    };
    try { for (const ms of THREAD_OPEN_MS) cx.timer.after(ms, again); } catch {}
  }

  moreRow(t, e) {
    const more = (_e, c) => { this.moreN.set(e.room, (this.moreN.get(e.room) ?? 0) + MORE_STEP); c.notify(); };
    return h_flex().id(`more-${tlId(e.key)}`).flex_none().w_full().px(14).pt(8).items_center().justify_center()
      .child(h_flex().id(`more-btn-${tlId(e.key)}`).gap(6).items_center().px(12).py(3).rounded(12).border(1).border_color(t.border).cursor_pointer().text_size(fz(11)).text_color(t.dim).hover((x) => x.text_color(t.foreground))
        .on_mouse_down("left", stop).on_click(more).tooltip("눌러서 이전 메시지 더 보기")
        .child(div().flex_none().text_size(fz(9)).child("▴"))
        .child(div().min_w(0).truncate().child(`이전 보기 (${e.n}개 더 있음)`)));
  }

  // #192: the thin divider where a new Claude session began in this room.
  sepRow(t, e) {
    return h_flex().id(`sep-${tlId(e.key)}`).flex_none().px(14).pt(14).pb(2).gap(8).items_center()
      .child(div().flex_1().h(1).bg(t.border))
      .child(div().flex_none().px(10).py(2).rounded(10).border(1).border_color(t.border).text_size(fz(10.5)).text_color(t.muted).child(`${e.text}${e.ms ? ` · ${clock(e.ms)}` : ""}`))
      .child(div().flex_1().h(1).bg(t.border));
  }

  // #324: the read mark from before the open thread `id` opened (openThread), or 0
  sinceOf(id) { return this.tSince?.id === id ? this.tSince.ms : 0; }

  // #324 (Slack): the thread's list in a box with the round "↓" button at its bottom right while it is scrolled up (pinTick sets tJumpOn);
  // a row that lands meanwhile makes it the "↓ 새 메시지 N" pill. A click goes to the end.
  threadBox(t, list) {
    const n = this.tJumpOn ? Math.max(0, (this.tAllN ?? 0) - (this.tJumpBase ?? 0)) : 0;
    const btn = !this.tJumpOn ? null : n > 0
      ? h_flex().id("thread-jump").absolute().bottom(12).right(18).h(fz(26)).px(12).gap(4).rounded(13).items_center().cursor_pointer().bg(t.working).text_color(t.chrome)
        .text_size(fz(11.5)).font_semibold().on_mouse_down("left", stop).on_click((_e, c) => this.threadToEnd(c)).tooltip("새 메시지로(가장 아래로)").child(`↓ 새 메시지 ${n}`)
      : h_flex().id("thread-jump").absolute().bottom(12).right(18).w(32).h(32).rounded(16).items_center().justify_center().cursor_pointer()
        .bg(t.raised).border(1).border_color(t.border).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop).on_click((_e, c) => this.threadToEnd(c)).tooltip("가장 아래(최신)로").child(svg(OWN("arrow-down")).size(fz(16)).flex_none()); // an icon, not the "↓" glyph (its font metrics sat it off centre)
    return v_flex().id("thread-listbox").relative().flex_1().min_h(0).child(list).when(Boolean(btn), (el) => el.child(btn));
  }
  // #324: from pinTick: the thread's jump button follows its scroll position (a redraw only when it appears or goes away)
  threadJumpTick(cx) {
    let on = false;
    if (this.tscroll && this.nav?.thread) { try { const o = this.tscroll.offset(), vp = this.tscroll.viewport_size(), ct = this.tscroll.content_size(); on = jumpShown(o.y, vp.height, ct.height); } catch {} }
    if (on === Boolean(this.tJumpOn)) return;
    this.tJumpOn = on;
    if (on) this.tJumpBase = this.tAllN ?? 0;
    this.softNotify(cx, "tjump");
  }
  threadToEnd(c) {
    this.tJumpOn = false;
    try { this.tscroll?.scroll_to_item(this.tLast ?? 0); } catch {}
    try { c.timer.after(80, () => { if (!quietNow(this.ui, Date.now())) { try { this.tscroll?.scroll_to_item(this.tLast ?? 0); } catch {} } }); } catch {}
    c.notify();
  }

  // #324 (Slack): the day divider of a thread: the day in a pill between two lines
  dayRow(t, e) {
    return h_flex().id(`day-${tlId(e.key)}`).flex_none().px(14).pt(14).pb(2).gap(8).items_center()
      .child(div().flex_1().h(1).bg(t.border))
      .child(div().flex_none().px(10).py(2).rounded(10).border(1).border_color(t.border).text_size(fz(10.5)).font_semibold().text_color(t.foreground).child(String(e.text ?? "")))
      .child(div().flex_1().h(1).bg(t.border));
  }
  // #324 (Slack): the red "새 메시지" line where the unread began (the mark from before the thread opened)
  newRow(t) {
    return h_flex().id("tl-new").flex_none().px(14).pt(10).gap(8).items_center()
      .child(div().flex_1().h(1).bg(t.blocked))
      .child(div().flex_none().text_size(fz(10.5)).font_semibold().text_color(t.blocked).child("새 메시지"));
  }

  // One timeline entry (a grouped entry: `head` says whether the sender's name line is drawn). Leaders and the PO are on the left with a
  // circle, the person ("나") on the right. A leader's message that it waits on is red and carries its answer buttons.
  entryRow(t, e, v, cx) {
    const top = e.head ? 18 : 8; // a new sender gets more air than a follow-up of the same sender
    if (e.who === "more") return this.moreRow(t, e);
    if (e.who === "sep") return this.sepRow(t, e);
    if (e.who === "day") return this.dayRow(t, e); // #324
    if (e.who === "new") return this.newRow(t); // #324
    if (e.who === "thread") return this.threadRow(t, e, v, cx); // #219
    if (e.who === "root-meta") return this.rootMeta(t, e, v); // #226
    const id = tlId(e.key);
    if (isAuto(e)) return this.autoRow(t, e, top, id); // #226 (fix 8): a status line, never a bubble
    // #225: flat rows (no bubbles): the avatar at the left, the name line, the text at the full column width; the time and the hover tools sit at the row's right (sideTools).
    if (e.who === "me") {
      const blockedNow = Boolean(v.tabs.find((x) => x.id === v.pick)?.blocked);
      const age = Date.now() - (Number(e.at) || Number(e.ms) || 0);
      const note = mineNote(e.status, blockedNow, age);
      const bad = e.status === "nopane" || e.status === "failed" || e.status === "noenter" || e.status === "gone" || (e.status === "held" && !blockedNow);
      const acts = mineActs(e.status, blockedNow, age);
      const dst = toLead(e) ? `${shortName(e.to)} 워커` : "코디네이터"; // #226: a direct chat bubble went to the leader
      const ACT = { resend: ["다시 보내기", `같은 글을 같은 ${dst}에게 다시 보냅니다(말풍선은 늘지 않습니다)`, (c) => this.resend(e.id, c)], delete: ["삭제", "보내지 못한 이 말풍선을 채팅에서 지웁니다(되돌릴 수 없습니다)", (c) => this.discard(e.id, c)], enter: ["Enter 누르기", `${dst}의 입력창에 보낸 글이 아직 있는지 확인한 뒤 Enter만 누릅니다(질문 중이면 누르지 않습니다)`, (c) => this.enterNow(e.id, c)] };
      const root = this.data?.root ?? "";
      const bp = bubbleParts(e.text, e.imgs, root, e.files);
      const dims = bp.imgs.map((p) => this.data?.imgd?.[p] ?? this.imgd.get(p));
      let sizes = dims.map((d) => fitImg(d?.[0], d?.[1], 240, 180));
      // The bubble asks for its text's width (up to 80% of the row, like the left bubbles) and never less than its widest picture: a
      // percentage max inside a content-sized box collapsed to ~3 characters, so the row is full width and the bubble has a width of its own.
      // It is also capped (capOf: 75% of the chat column, in px): a long message wraps inside the cap and never reaches the left side, so the
      // bubble, with the 복사 chip and the time on its left, always reads as right-aligned. A picture keeps its own width as the floor.
      let pics = Math.max(0, ...sizes.map((f) => f.w + 26));
      const cap = this.capOf(pics);
      // Only a column too narrow for the picture and the chip (the cap stayed below the picture) scales the pictures down to the cap.
      if (cap != null && pics > cap) { sizes = dims.map((d) => fitImg(d?.[0], d?.[1], Math.max(24, cap - 26), 180)); pics = Math.max(0, ...sizes.map((f) => f.w + 26)); }
      const words = this.pills(bp.text, v); // drawn in full (#178): no 더 보기 / 접기; a known @leader is a pill (#226)
      const width = Math.min(Math.max(bubbleWidth(words), pics, bp.files.length ? 200 : 0, 64), cap ?? Infinity); // a file chip needs room for its badge and name
      const rxb = this.rxBlock(t, e, v); // #237: filled once, then handed to the column (a gpui element is single-use)
      const col = v_flex().flex_1().min_w(0).gap(2)
        .when(e.head, (el) => el.child(h_flex().gap(6).items_center().child(div().text_size(fz(12)).font_semibold().text_color(t.foreground).child("나")).when(Boolean(e.ms), (x) => x.child(this.headTime(t, e.ms)))))
        .when(Boolean(e.to) || Boolean(e.phone), (el) => el.child(div().min_w(0).truncate().text_size(fz(10)).text_color(t.dim).child([e.to ? `→ ${shortName(e.to)}` : "", e.phone ? "📱 휴대폰" : ""].filter(Boolean).join(" · ")))) // a phone send (remoteMine) says so
        .children(fwdMarks(e, v.who, (n) => shortName(n)).map((x, i) => div().id(`${id}-fwd${i}`).min_w(0).truncate().text_size(fz(10)).text_color(t.dim).child(x))) // #82: the PO passed these words on (only the picked leader's mark in its 1:1 view)
        .child(h_flex().min_w(0)
          .child(v_flex().flex_none().w(width).max_w(cap ?? "75%").min_w(0).gap(6).when(bad, (x) => x.pl(8).border_l(2).border_color(t.blocked)).text_size(fz(12.5)).text_color(t.foreground)
            .children(bp.imgs.map((p, i) => div().id(`${id}-img${i}`).flex_none().w(sizes[i].w).h(sizes[i].h).rounded(6).overflow_hidden().cursor_pointer().on_mouse_down("left", stop)
              .on_click(() => openFile(p)).tooltip("눌러서 그림 열기")
              .child(this.noPics ? div().size_full().bg(t.raised) : image(imgRel(root, p)).w(sizes[i].w).h(sizes[i].h)))) // image() loads only paths under the app folder: data/inbox/img/<file>; #255: a thread's first draw decodes none
            .children(bp.files.map((x, i) => h_flex().id(`${id}-file${i}`).flex_none().min_w(0).h(fz(30)).pl(4).pr(8).gap(6).items_center().rounded(8).bg(t.raised).border(1).border_color(t.border).cursor_pointer().on_mouse_down("left", stop)
              .hover((z) => z.bg(t.hover)).on_click(() => revealFile(x.path)).tooltip("눌러서 폴더에서 보기")
              .child(this.fileBadge(t, x.name))
              .child(div().min_w(0).max_w(220).truncate().text_size(fz(11)).text_color(t.muted).child(x.name))))
            .when(bp.chips.length > 0, (el) => el.child(h_flex().gap(4).flex_wrap().children(bp.chips.map((n) => div().flex_none().px(6).h(fz(17)).rounded(5).flex().items_center().bg(t.raised).text_size(fz(10.5)).text_color(t.muted).child(`사진 #${n}`)))))
            .when(Boolean(bp.text), (el) => el.child(this.steadyText(`${id}-t`, cap == null ? "" : `${id}|${width}|${cap}|${fz(12.5)}`, this.md(`${id}-t`, words)))))) // #208: never a one-frame collapse
        .when(Boolean(note), (el) => el.child(h_flex().max_w("100%").min_w(0).gap(6).items_center().flex_wrap()
          .child(div().min_w(0).text_size(fz(10.5)).text_color(bad ? t.blocked : t.dim).child(note))
          .children(Boolean(e.id) ? acts.map((k, i) => this.button(t, `ma-${k}-${e.id}`, ACT[k][0], ACT[k][2], { primary: i === 0, tip: ACT[k][1] })) : [])))
        .when(Boolean(rxb), (el) => el.child(rxb));
      return this.flatRow(t, id, top, e.head, this.msgAvatar(t, t.working, "나"), col, this.sideTools(t, id, e.text, e.head ? 0 : e.ms, "", e), e);
    }
    if (e.who === "po") {
      this.pillV = v; // #226: the mdFolded below draws @leader pills (md)
      const rxb = this.rxBlock(t, e, v); // #237
      const col = v_flex().flex_1().min_w(0).gap(2)
        .when(e.head, (el) => el.child(h_flex().gap(6).items_center()
          .child(div().text_size(fz(12)).font_semibold().text_color(t.working).child("코디네이터"))
          .when(Boolean(e.ms), (x) => x.child(this.headTime(t, e.ms)))
          .when(Boolean(e.to), (x) => x.child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(`→ ${shortName(e.to)}`)))))
        .child(this.poDecision(t, id, e, v) ?? (e.card?.parts?.length ? this.poCard(t, id, e.card) : div().min_w(0).text_size(fz(12.5)).text_color(t.foreground).child(this.mdFolded(id, e.text, t))))
        .when(Boolean(rxb), (el) => el.child(rxb));
      return this.flatRow(t, `po-${id}`, top, e.head, this.msgAvatar(t, t.working, "코"), col, this.sideTools(t, id, e.text, e.head ? 0 : e.ms, "", e), e);
    }
    if (e.it?.kind === "sub") return this.subRow(t, e, top, id);
    if (e.it?.kind === "say" && String(e.who ?? "").startsWith("l:")) { // #226: a leader's own chat line is a plain bubble from the leader (not a report card)
      this.pillV = v; // #226: the mdFolded below draws @leader pills (md)
      const rxb = this.rxBlock(t, e, v); // #237
      const sc = threadSayCard(e.it.title, e.it.body);
      return h_flex().id(`say-${id}`).on_mouse_down("right", (_e, c) => { c.stop_propagation(); this.rxOpen(e, c); }).flex_none().px(10).pt(top).gap(8).items_start()
        .child(e.head ? this.avatar(t, e.leader) : div().flex_none().w(28))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .when(e.head, (el) => el.child(h_flex().min_w(0).gap(6).items_center().child(div().min_w(0).truncate().text_size(fz(12)).font_semibold().text_color(tint(t, e.leader)).child(shortName(e.leader))).when(Boolean(e.it.ms), (x) => x.child(this.headTime(t, e.it.ms)))))
          .child(h_flex().min_w(0).gap(6).items_end()
            .child(sc ? div().flex_1().min_w(0).max_w(this.capOf() ?? "75%").child(this.poCard(t, `sc-${id}`, sc)) // #434
              : div().flex_1().min_w(0).max_w(this.capOf() ?? "75%").px(12).py(9).rounded(12).bg(t.raised).border(1).border_color(t.border).text_size(fz(12.5)).text_color(t.foreground)
                .child(this.mdFolded(id, e.it.body, t)))
            .child(this.sideTools(t, id, e.it.body, e.head ? 0 : e.it.ms, "", e)))
          .when(Boolean(rxb), (el) => el.child(rxb)));
    }
    if (e.who === "fold") return this.foldRow(t, e, top);
    if (this.inPane && (isReply(e) || isDoneCard(e))) return this.reportReply(t, e, top, id, v); // #226 (F); #434: 완료 too, as the 코디네이터's card
    if (isDoneCard(e)) return this.doneCard(t, e, top, id);
    if (isNotice(e)) {
      // #87: an announcement (완료·재개·중단·시작) is one centered red line, not a bubble. A click opens the whole report under it. The slide-in
      // (the kit's transition() only animates a later change of a target) is not drawn: a line that is already on screen would not move.
      const open = this.isOpen(e.s, e.it);
      const red = t.blocked;
      const word = (KIND[e.it.kind] ?? KIND.other)[0];
      const flip = (_e, c) => { this.holdPlace(); this.toggleOpen(e.s, e.it); c.notify(); }; // #219: opens / closes in place (no reveal)
      return v_flex().id(this.spot(e.s, e.it)).flex_none().w_full().px(14).pt(top).gap(4)
        .child(h_flex().w_full().min_w(0).gap(8).items_center() // #225: a thin divider line with the announcement as small text in the middle
          .child(div().flex_1().h(1).bg(red + "33"))
          .child(div().id(`nt-${id}`).flex_none().max_w("80%").min_w(0).truncate().px(8).py(2).rounded(6).text_size(fz(11)).text_color(red).cursor_pointer()
            .hover((x) => x.bg(red + "1f")).on_mouse_down("left", stop).on_click(flip).tooltip(open ? "눌러서 접기" : "눌러서 전체 내용 보기")
            .child(noticeText(shortName(e.leader), word, e.it)))
          .child(div().flex_1().h(1).bg(red + "33")))
        .when(open, (el) => el.child(v_flex().w_full().min_w(0).px(12).py(8).rounded(8).bg(t.raised).border(1).border_color(red + "44").text_size(fz(12.5)).text_color(t.foreground)
          .child(this.body(t, e.it, id))));
    }
    const a = e.waiting ? v.asks.find((x) => x.s.leader === e.leader) : null;
    const wait = e.it ? { ...e.it, kind: e.waiting || e.it.kind } : null;
    const poRec = a && wait?.kind === "decision" ? this.poReco(v, e, wait) : 0; // #157: the PO's own pick, shown beside the leader's 추천
    const hdr = e.it
      ? this.nameRow(t, e.s, e.it, null, Boolean(e.waiting), !e.head)
      : this.nameRow(t, e.s, e.waiting ? { kind: e.waiting, ms: 0 } : null, null, true, !e.head);
    const rxb = this.rxBlock(t, e, v); // #237
    const col = v_flex().flex_1().min_w(0).gap(3)
      .child(hdr)
      .child(e.it ? div().min_w(0).child(this.bubble(t, e.s, wait, e.waiting ? t.blocked : null, a, poRec))
        : div().text_size(fz(12)).text_color(t.dim).child("보고 기록 없이 대기 표시만 있습니다. 링크를 열거나 터미널을 들여다보세요."))
      .when(Boolean(a), (el) => el.child(this.askActions(t, a, cx)))
      .when(Boolean(rxb), (el) => el.child(rxb));
    return this.flatRow(t, this.spot(e.s, e.it), top, e.head, this.msgAvatar(t, tint(t, e.leader), initial(shortName(e.leader))), col, e.it ? this.sideTools(t, id, "", e.head ? 0 : e.it.ms, this.threadLead(e.leader), e) : null, e.it ? e : null);
  }

  // A worker's subagent conversation (subchat.cjs): the worker's ask and the subagent's answer as named bubbles; the ask carries the subagent's reactions.
  // #482: also the worker's progress notes (type "note": no addressee) and the coordinator's messages to the worker (type "hc": the coordinator's avatar and colour).
  subRow(t, e, top, id) {
    const it = e.it;
    const coord = it.type === "hc" || it.from === "코디네이터";
    const who = it.ask ? shortName(e.leader) : it.from;
    const color = it.ask ? tint(t, e.leader) : coord ? t.working : tint(t, `${e.leader}/${it.from}`);
    const to = it.type === "note" ? "" : it.ask ? it.to : it.to === "코디네이터" ? it.to : shortName(it.to || e.leader);
    const chips = (it.rx ?? []).length ? this.agentChips(t, it.rx, `subrx-${id}`, e.leader) : null;
    return h_flex().id(`sub-${id}`).flex_none().px(10).pt(top).gap(8).items_start()
      .child(this.msgAvatar(t, color, coord ? "코" : initial(who)))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(h_flex().min_w(0).gap(6).items_center()
          .child(div().flex_none().text_size(fz(12)).font_semibold().text_color(color).child(who))
          .when(Boolean(to), (x) => x.child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(`→ ${to}`)))
          .when(Boolean(it.ms), (x) => x.child(this.headTime(t, it.ms))))
        .child(h_flex().min_w(0).gap(6).items_end()
          .child(div().flex_1().min_w(0).max_w(this.capOf() ?? "75%").px(12).py(9).rounded(12).bg(t.raised).border(1).border_color(t.border).text_size(fz(12.5)).text_color(t.foreground)
            .child(it.task ? this.subAsk(t, e, id) : this.mdFolded(id, it.body || "(내용 없음)", t)))
          .child(this.sideTools(t, id, it.body, 0, "", null)))
        .when(Boolean(chips), (el) => el.child(chips)));
  }

  // #482: a subagent ask shows its Korean task name; the whole prompt (often English) opens under "지시문 보기".
  subAsk(t, e, id) {
    const open = this.subOpen.has(e.key), body = String(e.it.body ?? "").trim();
    const flip = (_e, c) => { this.holdPlace(); if (open) this.subOpen.delete(e.key); else this.subOpen.add(e.key); c.notify(); };
    const box = v_flex().min_w(0).gap(4).child(div().min_w(0).child(e.it.task));
    if (body) box.child(h_flex().child(div().id(`sa-${id}`).flex_none().px(8).h(fz(20)).rounded(10).flex().items_center().text_size(fz(10.5)).cursor_pointer().bg(t.background)
      .border(1).border_color(t.border).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop).on_click(flip).child(open ? "지시문 접기" : "지시문 보기")));
    if (body && open) box.child(div().min_w(0).pt(2).text_color(t.muted).child(this.mdFolded(`${id}-p`, body, t)));
    return box;
  }

  // #226 (F): a leader's report drawn in a thread as the leader's plain reply: avatar, name, time, a small kind tag, then the report's words (its body,
  // else its headline). 완료 keeps its card (doneCard); 결정 필요 / 최종 확인 요청 stay cards with buttons.
  reportReply(t, e, top, id, v) {
    const it = e.it;
    const word = reportWord(it);
    const head = noticeLine(it.head || it.lead || it.title);
    const text = String(it.body ?? "").trim() || (head && head !== word ? head : "");
    const card = it.kind === "start" ? null : threadCard(it.head || it.title, it.body, it.link);
    const rxb = this.rxBlock(t, e, v); // #237
    const col = v_flex().flex_1().min_w(0).gap(3)
      .child(h_flex().min_w(0).gap(6).items_center()
        .when(e.head, (el) => el.child(div().min_w(0).truncate().text_size(fz(12)).font_semibold().text_color(tint(t, e.leader)).child(shortName(e.leader))))
        .when(e.head && Boolean(it.ms), (el) => el.child(this.headTime(t, it.ms)))
        .child(this.tag(t, card?.title && card.title === noticeLine(word) ? (KIND[it.kind] ?? KIND.other)[0] : word, (KIND[it.kind] ?? KIND.other)[1])))
      .when(Boolean(card), (el) => el.child(div().min_w(0).max_w(this.capOf() ?? "90%").child(this.poCard(t, `rr-${id}`, card))))
      .when(!card && Boolean(text) && it.kind !== "start", (el) => el.child(div().min_w(0).max_w(this.capOf() ?? "90%").px(12).py(9).rounded(10).bg(t.raised).border(1).border_color(t.border).text_size(fz(12.5)).text_color(t.foreground).child(this.mdFolded(`rr-${id}`, reportMd(text), t))))
      .when(Boolean(text) && it.kind === "start", (el) => el.child(this.startBody(t, e, id, text)))
      .when(Boolean(rxb), (el) => el.child(rxb));
    return this.flatRow(t, this.spot(e.s, it), top, e.head, this.msgAvatar(t, tint(t, e.leader), initial(shortName(e.leader))), col, this.sideTools(t, id, text, e.head ? 0 : it.ms, "", e), e);
  }

  // #378: the 시작 bubble. The "요약:" block is the card (title + scope); the prompt itself is folded under "원문 보기" and opens in full, same shared state as 자세히.
  startBody(t, e, id, text) {
    const card = startCard(text);
    const open = this.isOpen(e.s, e.it);
    const flip = (_e, c) => { this.holdPlace(); this.toggleOpen(e.s, e.it); c.notify(); };
    const box = v_flex().min_w(0).gap(4).text_size(fz(12.5)).text_color(t.foreground);
    if (card.title) box.child(div().min_w(0).font_semibold().text_size(fz(13.5)).child(card.title));
    if (card.title && card.rest) box.child(div().min_w(0).child(this.mdFolded(`rr-${id}`, reportMd(card.rest), t)));
    if (!card.title && !open) {
      if (card.head) box.child(h_flex().min_w(0).gap(6).items_center().child(div().min_w(0).child(card.head)).when(card.english, (el) => el.child(div().flex_none().text_size(fz(10.5)).text_color(t.dim).child("영어 원문"))));
      for (const line of card.rest.split("\n").filter(Boolean)) box.child(div().min_w(0).text_color(t.muted).child(line));
    }
    if (card.more && open) box.child(div().min_w(0).pt(4).child(this.mdFolded(`rr-${id}-raw`, reportMd(text), t)));
    if (card.more) box.child(h_flex().child(div().id(`sr-${id}`).flex_none().px(8).h(fz(20)).rounded(10).flex().items_center().text_size(fz(10.5)).cursor_pointer().bg(t.raised)
      .border(1).border_color(t.border).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop).on_click(flip).child(open ? "접기" : "원문 보기")));
    return card.title ? v_flex().min_w(0).rounded(8).bg(t.raised).border(1).border_color(t.border).px(12).py(8).child(box) : box;
  }

  // #171: the grey caret line that folds a run of old announcements ("작업 N개 · 중간 메시지 M개"); a click opens / closes it (per window, not saved).
  foldRow(t, e, top) {
    const flip = (_e, c) => { if (this.foldOpen.has(e.key)) this.foldOpen.delete(e.key); else this.foldOpen.add(e.key); c.notify(); };
    return h_flex().id(`fold-${tlId(e.key)}`).flex_none().px(14).pt(top).items_center()
      .child(h_flex().id(`fold-btn-${tlId(e.key)}`).gap(6).items_center().px(6).py(2).rounded(6).cursor_pointer().text_size(fz(11)).text_color(t.dim).hover((x) => x.text_color(t.foreground))
        .on_mouse_down("left", stop).on_click(flip).tooltip(e.open ? "눌러서 접기" : e.raw ? "눌러서 워커와 코디네이터가 주고받은 원문 보기" : "눌러서 이전 알림 펼치기")
        .child(div().flex_none().text_size(fz(9)).child(e.open ? "▾" : "▸"))
        .child(div().min_w(0).truncate().child(e.raw ? `에이전트 간 메시지 ${e.n}개` : foldLabel(e.n, e.m))));
  }

  // #171: a finished-work report as a bubble under the leader's avatar and name: blue "완료" tag, short task id, the one-line result. A click opens the whole report.
  doneCard(t, e, top, id) {
    const open = this.isOpen(e.s, e.it);
    const flip = (_e, c) => { this.holdPlace(); this.toggleOpen(e.s, e.it); c.notify(); }; // #219: opens / closes in place (no reveal)
    const result = doneResult(e.it);
    const ag = this.agentRx(t, e); // #482
    const col = v_flex().flex_1().min_w(0).gap(3)
      .when(e.head, (el) => el.child(h_flex().min_w(0).gap(6).items_center().child(div().min_w(0).truncate().text_size(fz(12)).font_semibold().text_color(tint(t, e.leader)).child(shortName(e.leader))).when(Boolean(e.it.ms), (x) => x.child(this.headTime(t, e.it.ms)))))
      .child(h_flex().id(`nt-${id}`).min_w(0).rounded(8).bg(t.raised).border(1).border_color(t.border).overflow_hidden().cursor_pointer() // #225: a flat card with a working-colour bar
        .hover((x) => x.bg(t.hover)).on_mouse_down("left", stop).on_click(flip).tooltip(open ? "눌러서 접기" : "눌러서 전체 내용 보기")
        .child(div().flex_none().w(3).bg(t.working))
        .child(v_flex().flex_1().min_w(0).px(12).py(8).gap(4)
          .child(h_flex().min_w(0).gap(6).items_center()
            .child(this.tag(t, "완료", "working"))
            .child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(taskId(e))))
          .child(div().min_w(0).text_size(fz(12.5)).text_color(t.foreground).child(result || "작업을 마쳤습니다"))))
      .when(open, (el) => el.child(v_flex().w_full().min_w(0).px(12).py(8).rounded(8).bg(t.raised).border(1).border_color(t.border).text_size(fz(12.5)).text_color(t.foreground)
        .child(this.body(t, { ...e.it, parts: doneParts(e.it.parts, result) }, id))))
      .when(Boolean(ag), (el) => el.child(ag));
    return this.flatRow(t, this.spot(e.s, e.it), top, e.head, this.msgAvatar(t, tint(t, e.leader), initial(shortName(e.leader))), col, this.sideTools(t, id, "", e.head ? 0 : e.it.ms, this.threadLead(e.leader)));
  }

  // One "···" bubble: a PO or leader that is writing now. A plain div (no text view): nothing in it can be selected or steal a drag.
  typingRow(t, x) {
    const po = x.who === "po";
    const crew = x.who.startsWith("m:") || x.who.startsWith("s:"); // #171: a team member or a subagent: its own role avatar and name
    const color = po ? t.working : crew ? roleTint(t, x.role) : tint(t, x.who.slice(2));
    const isSub = x.who.startsWith("s:");
    let step = x.addr && !isSub ? this.stepOf(x.addr) : ""; // #171: the current step (hc status.msg), "" when none was read
    let subLine = ""; // #171: a leader's terminal also says which subagents it runs right now
    if (x.addr && !isSub && !crew) {
      const run = subRunning(this.subs, x.addr, Date.now());
      subLine = subSummary(run); // #181: up to two names, then "외 N개"
    }
    const sb = isSub ? subBubble(x, Date.now()) : null; // #181: a subagent's bubble says what it works on and for how long
    const who = po ? "" : isSub ? "서브에이전트" : crew ? "팀원" : "워커"; // who is working: the leader itself, a team member or a subagent
    return this.track(h_flex().id(`typing-${tlId(x.who)}`).flex_none().px(10).pt(18).gap(8).items_start()
      .child(po ? this.circle(t, t.working, x.solo ? String(x.name).slice(0, 1).toUpperCase() : "P") : crew ? this.circle(t, color, x.glyph) : this.avatar(t, x.who.slice(2)))
      .child(v_flex().min_w(0).gap(3)
        .child(div().min_w(0).truncate().text_size(fz(12)).font_semibold().text_color(color).child(po && !x.solo ? "코디네이터" : x.name))
        .child(h_flex().min_w(0).gap(6).items_center()
          .child(v_flex().min_w(0).max_w(this.capOf() ?? "75%").px(14).py(5).gap(2).rounded(12).bg(t.raised).border(1).border_color(t.border)
            .child(po ? div().text_size(fz(16)).text_color(t.dim).child("···") : div().min_w(0).truncate().text_size(fz(13)).text_color(t.dim).child(sb ? sb.head : `${who} 작업 중 ··`))
            .when(Boolean(sb?.time), (el) => el.child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(sb.time)))
            .when(Boolean(step), (el) => el.child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(step)))
            .when(Boolean(subLine), (el) => el.child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.dim).child(subLine))))
          .child(x.label ? div().flex_none().text_size(fz(11)).text_color(x.label === LABEL_BLOCKED ? t.blocked : t.dim).child(x.label) : div()))), `y:${x.who}`); // #204
  }

  // #212: the bar of the PO terminal window: the PO's name and a close button (a press on the button must not drag the window).
  termBar() {
    const t = chatTheme(theme()), p = safeProps();
    const typeIn = () => termKeys(p.po || focused()?.agent || "");
    return h_flex().w_full().h_full().px(10).gap(8).items_center().bg(t.raised)
      .child(div().flex_1().min_w(0).truncate().text_size(fz(12)).font_semibold().text_color(t.muted).child(p.title || p.po ? `코디네이터 터미널 — ${String(p.title ?? p.po)}` : "코디네이터 터미널"))
      .child(this.button(t, "termbar-type", "입력하기", typeIn, { tip: "키보드를 이 코디네이터 터미널로 옮깁니다(터미널을 눌러도 됩니다). 데스크로 돌아가려면 채팅칸을 누르세요" }))
      .child(this.button(t, "termbar-close", p.full ? "터미널 모드 닫기" : "닫기", () => { try { if (p.overlay) closeOverlay(p.overlay); else run("layout.hide", { id: TERM_AREA_ID }); } catch {} }, { tip: "이 터미널 화면을 닫습니다(터미널은 꺼지지 않습니다)" }));
  }

  render(cx) {
    const t0 = Date.now();
    this.rOpen = t0; this.rWhy = this.drawWhy(t0); this.whyQ = ""; whyCount(this.whys ??= {}, this.rWhy); // #181: breadcrumb: still set when the host cut this draw off (see pinTick); #255: why this draw happens (counted, named on a cut)
    let out;
    hostSnap.on = true; hostSnap.terms = this.hTerms ?? null; hostSnap.spaces = this.hSpaces ?? null; drawStart(); shStart(t0); // #250: this draw reads its view's copies; #255: and keeps its answers (DRAW)
    try { out = this.full(cx); }
    catch (e) { this.rOpen = 0; this.diag(`render threw: ${cutHead(String(e?.stack ?? e?.message ?? e).replace(/\s+/g, " "), 400)} (text views so far=${this.tvN ?? 0})`); throw e; } finally { hostSnap.on = false; hostSnap.terms = null; hostSnap.spaces = null; drawEnd(); shEnd(); } // #183: say WHAT broke the draw (it is not a "cut off")
    this.rOpen = 0;
    const ms = Date.now() - t0;
    if (this.budgetHit) { this.budgetHit = false; this.degrade(cx, "budget", t0 + ms); } // #280: this draw went lite part way: one normal redraw after the lite period (backed off when it repeats)
    if (ms >= SLOW_DRAW_MS) this.diag(`slow draw: ${ms}ms building the view (script side; ${this.tvN ?? 0} text views so far)`); // evidence for the "interrupted" warning: how long the script takes per redraw
    const ph = this.ph; // #195: numbers only (never message text): view() with the timeline inside it, the entry rows, the rest of the draw
    if (ms >= SLOW_DRAW_MS && ph) this.diag(`draw phases: view=${ph.view}ms (timeline=${ph.tl}ms) entries=${ph.entries}ms tail=${Math.max(0, ms - ph.view - ph.entries)}ms shared=${SH.n}x/${SH.ms}ms`); // #267: host reads of shared keys
    if (ms >= SLOW_DRAW_MS && this.rSteps?.length) this.diag(`draw steps: ${stepSpans(this.rSteps, ms)}${this.mdLag > 0 ? ` md-lag=${this.mdLag}` : ""}${this.lite ? " (lite)" : ""}`); // #280: where the tail went, one line, numbers and fixed names only
    if (this.mdWarmQ?.size) this.mdWarm(cx);
    this.spGitSoon(cx); // #313: the git reads the draw found due start now that it is over
    return out;
  }

  // #309: convert the bubbles md() left as plain text, outside any draw, MD_WARM_SLICE_MS at a time (one timer tick each), then ask for one redraw that finds them memoized.
  mdWarm(cx) {
    if (this.mdWarmOn) return;
    this.mdWarmOn = true;
    const tick = (c) => {
      const q = this.mdWarmQ, t0 = Date.now();
      if (this.rOpen) { this.mdWarmOn = false; return; } // a draw is running: the next render() starts the warm-up again
      for (const src of q ?? []) { q.delete(src); try { mdText(src); } catch {} if (Date.now() - t0 >= MD_WARM_SLICE_MS) break; }
      if (q?.size) { try { (c ?? cx).timer.after(0, tick); return; } catch {} }
      this.mdWarmOn = false;
      if (window()?.visible !== false) this.ask(c ?? cx, "md-warm");
    };
    try { cx.timer.after(0, tick); } catch { this.mdWarmOn = false; }
  }

  // The messenger view: rooms (one per PO) beside one room's timeline, and the chat box under it. Narrow: the rooms are a strip on top.
  full(cx) {
    syncFont();
    this.tvN = 0;
    this.noteRedraw(cx);
    this.guardAll();
    this.roomLeadIds = null; // #312: set again by view() for the picked room
    this.mdN = 0; this.mdLag = 0; // #305: Markdown conversions this draw ran / bubbles drawn as plain text instead (md)
    this.rSteps = []; this.rStep = null; this.budgetHit = false; this.lite = liteNow(this.liteUntil, Date.now()); // #280: this draw's checkpoints; lite while a cut / slow draw is still backing off
    this.armCut(cx);
    this.shellOn = false; // #233: set again by mainShell
    this.kbDrawn = new Set(); // #233: the text states drawn in this draw (a box no longer drawn does not hold the keyboard back)
    this.stepSeen = new Set(); // #255: the step lines this draw reads (stepOf)
    Promise.resolve().then(() => { // once per draw (only when the count changed or 10s passed, so a busy desk does not flood the file)
      const now = Date.now();
      if (this.tvLast !== this.tvN || now - (this.tvLogAt ?? 0) > 10000) { this.tvLast = this.tvN; this.tvLogAt = now; this.diag(`draw: ${this.tvN} selectable TextView(s)`, cx); }
    });
    const t = chatTheme(theme()); // #225: the chat's own palette
    const tv0 = Date.now();
    this.phTl = 0;
    const v = this.view();
    this.viewNote(v); // #313
    this.syncRoom(v.pick); // the room can move by itself (a closed PO, the first pick): the box follows it
    this.drawN = (this.drawN ?? 0) + 1; // #255: counted for hoverDiag
    this.step("view"); this.drawnAt = Date.now(); // a draw happened (also the shell below): drawing() stays true, so markSeen / markThread keep running
    if (this.mained && !v.solo && !this.mainNeedsRoom(v)) return this.mainShell(t, v, cx); // #219: the Agents panel, the Inbox view, a thread or a channel with no PO: no room column to build
    const tv1 = Date.now();
    const strip = this.windowed && this.narrow; // a narrow window: the rooms are a strip on top; the dock and a pane use the slim column when narrow
    const blocks = [];
    const at = new Map(); // spot key -> index in blocks (the direct children of the scroll list)
    this.at = at;
    const chStart = this.mained && v.pick && v.entries.length && !v.entries.some((e) => e.who === "more") ? this.chCur(v).sel : null;
    if (chStart) blocks.push(this.channelStart(t, chStart)); // #225: the first row of a channel whose whole history is drawn
    v.entries.forEach((e) => {
      if (e.who !== "po" && e.who !== "me" && e.it) {
        const k = this.spot(e.s, e.it);
        at.set(k, blocks.length);
      }
      blocks.push(this.track(this.entryRow(t, e, v, cx), `e:${e.key}`)); // #204: every list row reports its height
    });
    this.ph = { view: tv1 - tv0, tl: this.phTl, entries: Date.now() - tv1 }; // #195: where a slow draw spent its time (render() logs it)
    this.step("entries"); this.budget();
    if (!blocks.length) {
      blocks.push(div().flex_none().p(14).text_size(fz(12)).text_color(t.dim)
        .child(!this.data ? "불러오는 중…" : v.pick ? "이 방에는 아직 대화가 없습니다." : v.solo ? "기록된 Claude 터미널 대화가 없습니다." : "코디네이터가 없습니다."));
    }
    // The "···" bubbles of whoever is writing now (the room's PO and leaders whose hc status is working): in EVERY filter (a chip hides
    // messages, not what is happening), after the last message, and nothing else reads them (not the unread counts, not `seenNext`, not the
    // follow key, not the spot map).
    const hn = v.pick ? this.rs.get(v.pick)?.note : null; // the handoff note of a restart, as the PO's own bubble
    if (hn?.text) blocks.push(this.track(this.entryRow(t, { key: `rs-note-${hn.ms}`, who: "po", head: true, ms: hn.ms, ts: "", text: `**인수인계 노트**\n\n${hn.text}`, to: "" }, v, cx), `n:rs-${hn.ms}`));
    const rn = v.pick ? this.remoteNoteRow(t, v.pick) : null; // the last "원격 연결 켜기" result, a system note
    if (rn) blocks.push(this.track(rn, `n:rc-${v.pick}`));
    // #226: the channel of the thread model (v.msgModel) draws none: its working agents show as ⚙️ on their message (liveOf) and the
    // bubble sits at the bottom of that message's thread (msgThreadView). The rows are still read so the grace memory keeps moving.
    const typers = this.typing(v);
    if (!v.msgModel) for (const x of typers) blocks.push(this.typingRow(t, x));
    // The END SENTINEL: an 8px row (the list's bottom padding) as the LAST direct child. Every "go to the newest" is scroll_to_item(this sentinel):
    // the smallest scroll that reveals a thin row at the very end is the exact bottom, whatever the height of the last bubble. scroll_to_item on
    // the last bubble itself landed on its top when it was taller than the viewport (#54).
    blocks.push(div().id("inbox-end").flex_none().h(8));
    // Follow the newest: a new message scrolls to the bottom when the room just opened or the person already was at the bottom;
    // a person who scrolled up keeps their place. The handle's numbers are those of the last layout.
    const key = tlKey(`${v.pick}~${v.filter}~${v.who}`, v.shown); // a new filter scrolls to the newest like a new room
    if (this.rowRoom !== key.split("|")[0]) { this.rowRoom = key.split("|")[0]; this.rowH?.clear(); this.rowLog?.clear(); } // #204: the per-row heights belong to one room/filter
    this.lastIdx = Math.max(0, blocks.length - 1);
    if (this.scroll) {
      let atEnd = true;
      try {
        const o = this.scroll.offset(), vp = this.scroll.viewport_size(), ct = this.scroll.content_size();
        atEnd = atBottom(o.y, vp.height, ct.height);
      } catch {}
      // A message the person just sent follows too (once), from wherever they were reading; a new bubble of someone else does not (only at the end).
      const mine = sendFollow(this.sentAt2, Date.now(), key, this.tlSeen);
      if (mine) { this.sentAt2 = 0; this.reading = null; this.pin = { pinned: true, ct: Number(this.pin?.ct) || 0, vh: Number(this.pin?.vh) || 0 }; }
      if (mine || tlFollow(this.tlSeen, key, atEnd)) {
        const last = blocks.length - 1; // the end sentinel
        this.pinCh = 0; // a new room: the retry below is a fresh catch-up
        try { this.scroll?.scroll_to_item(last); } catch {}
        try { cx.timer.after(80, () => { if (!quietNow(this.ui, Date.now())) this.pinGo(last, "follow"); }); } catch {}
      }
    }
    this.tlSeen = key;
    // Re-pin after this draw: the person was at the bottom (within PIN_SLACK) and the content may have changed height (a row, the dots, a
    // picture); the handle still holds the last layout, so go to the end now and again once the new layout exists.
    if (this.scroll && this.pin.pinned && !quietNow(this.ui, Date.now())) {
      const last = blocks.length - 1;
      const go = () => { if (!quietNow(this.ui, Date.now())) this.pinGo(last, "draw"); };
      try { cx.timer.after(60, () => go()); cx.timer.after(220, () => go()); } catch {}
    }
    const waiting = v.tabs.reduce((n, x) => n + x.n, 0); // leaders waiting on a decision, over every room
    const curRoom = v.tabs.find((x) => x.id === v.pick);
    const head = v.pick === PO_OTHER ? OTHER_LABEL : curRoom?.label ?? "";
    const lines = v_flex().id("inbox-list").flex_1().min_h(0).overflow_y_scrollbar().mode("always")
      .on_mouse_down("left", (e, c) => { this.listDown(e); this.ui.press = true; this.ui.pressAt = Date.now(); this.dropSel(); c.stop_propagation(); })
      .on_mouse_up("left", () => { this.ui.press = false; })
      .on_mouse_down_out((_e, c) => { this.ui.press = false; if (this.ui.sel) this.dropSel(); if (this.dirty) this.softNotify(c, "held"); })
      .when(Boolean(this.scroll), (el) => el.track_scroll(this.scroll)).children(blocks);
    // #72: the round jump-to-newest button in the list's bottom-right corner (inside the list's own box: it never reaches the input below), shown only
    // while the view is scrolled up from the end. The list itself is unchanged inside this box.
    const jump = this.jump && blocks.length > 1
      ? h_flex().id("inbox-jump").absolute().bottom(12).right(18).w(32).h(32).rounded(16).items_center().justify_center().cursor_pointer()
        .bg(t.raised).border(1).border_color(t.border).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop).on_click((_e, c) => this.jumpToEnd(c)).tooltip("가장 아래(최신)로")
        .child(svg(OWN("arrow-down")).size(fz(16)).flex_none())
      : null;
    const listBox = v_flex().id("inbox-listbox").relative().flex_1().min_h(0).child(lines).when(Boolean(jump), (el) => el.child(jump));
    this.step("list");
    const rrow = this.restartRow(t, v, cx); // "코디네이터 새로 시작": the button, its confirm line or its steps (null in the other-PO room)
    const rpo = v.pick && v.pick !== PO_OTHER ? chatTarget(v.terms, [], v.pick).po ?? "" : ""; // (a solo room's terminal too)
    const rcb = rpo && !curRoom?.off ? this.remoteButton(t, v.pick, rpo, String(v.terms.find((x) => x.address === rpo)?.status ?? "")) : null; // "원격 연결 켜기" (#79): in the room header
    const poModel = curRoom?.off || !v.pick || v.pick === PO_OTHER ? "" : String(this.data?.poModels?.[v.pick] || (rpo && this.data?.models?.[rpo]) || ""); // #194: the PO's model badge (none in an off room); #200: a PO opened before the hook ran has only its terminal's session record
    const kinds = curRoom?.off || !v.pick || v.pick === PO_OTHER ? { po: "", workers: "" } : this.roomKinds(v, rpo); // the coordinator's AI and the workers' AIs, for the room header
    this.step("restart");
    const rw = roomWorkers(v.choices, v.terms); // #493 the header's workers now and the ones working, like the phone's roster count
    const chSel = this.mained ? this.chCur(v).sel : null; // #219: the channel on screen (its 편집 button and description in the header)
    const thSum = chSel && v.msgModel ? threadsSummary(threadList(v.roots ?? [], this.liveOf(v), "", Date.now()), 3, (n) => Boolean(this.liveOf(v).working?.has?.(n))) : { open: 0, working: [], more: 0, unread: 0 };
    const usage = this.usageLine(t, v.pick); // null before the first read (and when there is no cost to show either)
    this.step("usage");
    const panel = this.promptPanel(t, v, cx) ?? this.codexAskPanel(t, v, cx); // a blocked PO's screen + its keys (null while the room's PO is not waiting on a prompt)
    this.step("prompt");
    const room = v_flex().id("chat-area").flex_1().min_w(0).min_h(0)
      .on_drop((ev, c) => this.dropPics(ev?.paths, c)) // the whole open room takes a drop (message list + input box, not the room list); it joins the open room's box
      .when(!strip, (el) => el.h_full()) // beside the rooms the column must fill the row (h_flex centers children)
      .when(!strip && Boolean(head), (el) => el.child(h_flex().flex_none().h(fz(44)).px(16).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().min_w(0).truncate().text_size(fz(13)).font_semibold().text_color(t.foreground).child(head))
        .when(Boolean(poModel), (el) => el.child(div().flex_none().max_w(130).truncate().text_size(fz(10)).text_color(t.dim).when(!this.lite, (d) => d.tooltip(`${kinds.po ? `코디네이터 AI: ${AG_KIND_FULL[kinds.po]}\n` : ""}실행 중인 모델(세션 기록의 마지막 응답 기준)`)).child(kinds.po ? agBadge(kinds.po, poModel) : poModel)))
        .when(Boolean(kinds.po) && !poModel, (el) => el.child(div().flex_none().text_size(fz(10)).text_color(t.dim).child(agBadge(kinds.po, ""))))
        .when(Boolean(chSel) && !curRoom?.off && v.pick !== PO_OTHER && !v.solo && (v.choices?.length ?? 0) > 0 && !this.lite, (el) => el.child(h_flex().flex_none().items_center() // #225: up to 3 overlapping leader avatars before the count
          .children((v.choices ?? []).slice(0, 3).map((x) => div().flex_none().size(fz(16)).rounded(4).mx(-2).border(1).border_color(t.chrome).bg(tint(t, x.id) + "33").flex().items_center().justify_center()
            .text_size(fz(9)).font_semibold().text_color(tint(t, x.id)).child(initial(x.label))))))
        .child(div().flex_none().text_size(fz(10.5)).text_color(t.dim).when(Boolean(kinds.workers) && !this.lite, (d) => d.tooltip(`지금 켜져 있는 워커 · 쓰는 AI: ${kinds.workers}`)).child(curRoom?.off ? "코디네이터 꺼짐" : v.pick === PO_OTHER ? "채팅 없음" : v.solo ? "터미널" : roomSubtitle(rw.workers, rw.working)))
        .when(Boolean(rcb), (el) => el.child(rcb))
        .when(Boolean(chSel) && this.inboxWide(), (el) => el.child(this.button(t, "ch-threads", this.threadsLabel(t, thSum), (c) => { this.thList = !this.thList; c.notify(); }, { primary: this.thList, tip: "이 채널의 스레드 목록을 오른쪽에 열거나 닫습니다" })))
        .when(Boolean(chSel), (el) => el.child(this.button(t, "ch-edit", "편집", (c) => this.openChEdit(chSel, c), { tip: "채널 이름·설명·스페이스와 이 채널의 에이전트 CLI를 고칩니다" })))))
      .when(!strip && Boolean(head) && Boolean(chSel?.desc), (el) => el.child(div().flex_none().px(14).py(4).text_size(fz(11.5)).text_color(t.muted).border_b(1).border_color(t.border).child(chSel.desc)))
      .when(strip && Boolean(rcb), (el) => el.child(h_flex().flex_none().min_w(0).px(14).pb(4).justify_end().child(rcb))) // the picker layout has no room header
      .when(Boolean(usage), (el) => el.child(usage))
      .child(listBox)
      .when(Boolean(panel), (el) => el.child(panel))
      .when(Boolean(rrow), (el) => el.child(rrow))
      .when(!(this.mained && this.threadBeside()), (el) => el.child(this.chatBox(t, v))); // #225: the thread pane carries the one composer while it is open beside the timeline
    this.step("room");
    if (this.mained && !v.solo) { this.roomCol = room; return this.mainShell(t, v, cx); } // #219: the sidebar (channels) beside the room column
    return v_flex().size_full().min_h(0).relative().bg(t.chrome).text_size(fz(13))
      .on_window_mouse_move((e, c) => this.pointer(e, c))
      .on_window_mouse_up("left", (e, c) => this.pointerUp(c, e))
      .on_size_change((size, c) => this.onSize(size.width, c))
      .child(this.topBar(t, waiting))
      .when(strip, (el) => el.child(this.picker(t, v)))
      .when(!strip && !v.tabs.some((x) => x.id !== PO_OTHER), (el) => el.child(this.poHint(t, v)))
      .when(Boolean(this.error), (el) => el.child(div().px(14).pb(6).text_size(fz(11)).text_color(t.blocked).max_h(48).overflow_hidden().child(this.error)))
      .child(strip ? room : h_flex().flex_1().min_h(0).items_stretch().child(this.narrow ? this.slimRooms(t, v) : this.roomList(t, v)).when(!this.narrow, (el) => el.child(this.roomGrip(t))).child(room))
      // The notice floats over the top of the room: absolute, so it takes no layout space and the chat never moves when it comes or goes.
      .when(Boolean(this.msg), (el) => el.child(h_flex().id("inbox-msg-layer").absolute().top(NOTICE_TOP).left(0).right(0).px(14).justify_center()
        .child(div().id("inbox-msg").max_w(NOTICE_MAX_W).px(12).py(5).rounded(6).bg(t.chrome).shadow_md().text_size(fz(11.5)).cursor_pointer().text_color(this.msg.bad ? t.blocked : t.working)
          .on_mouse_down("left", stop).on_click((_e, c) => { this.msg = null; c.notify(); }).tooltip("눌러서 닫기").child(soloWords(this.msg.text)))))
      .when(Boolean(this.usageP), (el) => el.child(this.usagePanel(t)));
  }

  // The top line of the UI mode (and the window / pane): the title, the refresh button, the age of the data, and the mode buttons.
  topBar(t, waiting) {
    return h_flex().h(fz(38)).px(this.compact ? 10 : 14).flex_none().items_center().justify_between()
      .child(h_flex().gap(6).items_center()
        .when(!this.paned || this.mained, (el) => el.child(div().text_size(fz(15)).font_semibold().text_color(t.foreground).child("대화"))) // a pane's own header already says it
        .when(!this.windowed && waiting > 0, (el) => el.child(this.tag(t, `대기 ${waiting}`, "blocked")))
        .child(div().id("inbox-refresh").p(3).rounded(5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop).on_click((_e, c) => { this.gen++; this.busy = false; this.remoteRestore(c, true); this.load(c); }).tooltip("새로고침")
          .child(this.busy ? svg(ICON("spinner")).size(fz(ICON_TIER.row.size)).spin(900) : div().text_size(fz(ICON_TIER.row.size)).child("↻"))))
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(fz(11)).text_color(t.dim).child(this.data ? ago(this.data.at) : ""))
        .when(!this.paned, (el) => el.child(this.button(t, "inbox-beside", "옆에 열기", (c) => { this.openBeside(); c.notify(); }, { tip: "워커 옆 창(페인)으로 엽니다. 워커가 없으면 지금 터미널 옆, 이 탭에 이미 있으면 그쪽으로 갑니다" })))
        .when(this.mained, (el) => el.child(this.button(t, "inbox-terminal-mode", "터미널 모드", (c) => { this.toTerminalMode(); c.notify(); }, { tip: "터미널 화면으로 돌아갑니다. 터미널은 꺼지지 않고 그대로 있습니다" })))
        .when(!this.windowed && !this.mained, (el) => el.child(this.button(t, "inbox-open", "창 열기", (c) => { this.openWindow(); c.notify(); }, { tip: "대화 화면 창을 엽니다" })))
        .when(this.windowed, (el) => el.child(div().id("inbox-close").p(4).rounded(5).text_color(t.dim).cursor_pointer().hover((x) => x.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop).on_click((_e, c) => { try { closeOverlay(safeProps().overlay); } catch {} c.notify(); }).tooltip("닫기")
          .child(svg("mods/pane/close.svg").size(fz(ICON_TIER.row.size))))));
  }

  // #204: a 자세히/접기 click: the row is about to change height on purpose, so neither the size re-anchor nor the 250ms poll may pull the view to the end
  // from the old layout (the pin is read afresh once the new content height lands, see pinTick).
  holdReading() { try { this.reading = { ch: this.scroll.content_size().height, at: Date.now() }; } catch {} }
  // #219: a 완료 card / announcement click opens or closes the report where it is: the pin read is held and the end pin dropped, so neither the draw's
  // catch-ups, the row re-anchor nor the 250ms poll scroll the list (pinTick reads the pin afresh once the new height lands). The offset stays.
  holdPlace() { this.holdReading(); this.pin = { ...this.pin, pinned: false }; }
  // #208: a text box that never lays out shorter than the tallest height seen for the same `key` (the bubble's words, width and text size): a TextView that
  // comes back (near) empty for a frame no longer shrinks the row, so the pinned list does not jump. A new width or size is a new key, measured afresh.
  // No key (before the first size report the bubble's width is a percentage of a column not known yet): the text is drawn as it is.
  steadyText(id, key, el) {
    if (!key) return el;
    const floors = (this.textH ??= new Map());
    if (floors.size > TEXT_FLOOR_MAX && !floors.has(key)) floors.clear(); // bounded: a room never holds that many own bubbles
    const min = floors.get(key) ?? 0;
    return div().id(`${id}-floor`).min_w(0).when(min > 0, (x) => x.min_h(min)).child(el)
      .on_size_change((size) => { try { const n = textFloor(floors.get(key), size?.height); if (n > 0) floors.set(key, n); } catch {} });
  }
  // #204: the row's element (it carries its own stable id) reports its height after every layout that changed it: its size-change event -> rowSize.
  track(el, key) { return this.inPane ? el : el.on_size_change((size, c) => this.rowSize(key, size?.height, c)); } // a thread's rows (#226 "···") never move the channel list
  // #204: a row's height changed. While the view is pinned (and not held by a 더 보기/자세히 click or a drag/selection) go back to the end sentinel NOW: a tall row that
  // laid out shorter for a frame made gpui clamp the offset, and without this the view hung above the end until the 60/220/250ms catch-ups scrolled it down again
  // (the up-and-down jumping). An unpinned view (the person scrolled up) never moves. A big fall is written to diag.log (row hash, old -> new height, pinned).
  rowSize(key, h, cx) {
    try {
      const rows = (this.rowH ??= new Map());
      const prev = rows.get(key);
      if (rows.size > 800 && !rows.has(key)) rows.clear(); // bounded: a room never holds that many rows
      rows.set(key, h);
      const f = sizeFollow({ pinned: Boolean(this.pin?.pinned), reading: Boolean(this.reading), quiet: quietNow(this.ui, Date.now()), prev, h });
      if (f.drop) {
        const log = (this.rowLog ??= new Map()), now = Date.now();
        if (now - (log.get(key) ?? 0) >= ROW_LOG_MS) { log.set(key, now); this.diag(`row height fell: ${this.diagId(key)} ${Math.round(prev)} -> ${Math.round(h)} (pinned ${Boolean(this.pin?.pinned)}${f.go ? ", re-anchor" : ""})`); }
      }
      if (f.go && this.scroll) { this.scroll.scroll_to_item(this.lastIdx); this.noteReq?.("row-size"); try { cx.notify(); } catch {} }
    } catch {}
  }
}
