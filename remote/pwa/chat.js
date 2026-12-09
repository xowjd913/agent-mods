// Pure chat logic of the phone app (no DOM), shared with the tests in remote/test.

// Which of the person's lines each 중재자 reply answers, like the desk (inbox.cjs timeline, #259 / #264). The PO hook writes {me, pid} when a prompt
// arrives and {say, pid} when the turn ends; a prompt typed while a turn runs gets the running turn's pid, and its answer comes later under a new pid
// with no `me` line. So a say with pid P answers the oldest unanswered `me` of P, else the oldest unanswered `me` of a pid that already had its say.
// A leader's <hc> line waits in the same queue but is never the person's: the say answering it gets hcFrom = that leader.
// -> { ans: Map(say rec -> me rec), hcFrom: Map(say rec -> leader name) }
export function pairSays(hub) {
  const ans = new Map(), hcFrom = new Map(), waiting = [], said = new Set();
  for (const r of hub) {
    if (r.kind === "me") { waiting.push(r); continue; }
    if (r.kind !== "say" || !r.pid) continue;
    let i = waiting.findIndex((m) => m.pid === r.pid);
    const direct = i >= 0;
    if (!direct) i = waiting.findIndex((m) => m.pid && said.has(m.pid) && m.at <= r.at);
    said.add(r.pid);
    if (i < 0) continue;
    const [m] = waiting.splice(i, 1);
    if (direct) for (let j = waiting.length - 1; j >= 0; j--) if (waiting[j].pid !== r.pid && waiting[j].at < m.at) waiting.splice(j, 1);
    if (m.hc) hcFrom.set(r, m.hc); else ans.set(r, m);
  }
  return { ans, hcFrom };
}

// ---- who is working, and the emoji under the person's messages (desk chat mode: #226 status, #237 reactions) -------------------------------
// live = the bridge's {t:"live"} map: {"po:<hub>" | <leader>: {s, crew?, p?, e?, m?}} (bridge.cjs liveState).
// A leader starts its report and reply text with its English tag "[lead-...]"; the row already shows its name, so the tag goes (a Markdown link "[text](url)" stays).
export const untag = (body) => String(body ?? "").replace(/^\s*\[[^\]\n]+\](?!\()[ \t]*\n?/, "");
export const isBusy = (s) => s === "working" || s === "blocked";
// The words of a working row, like the desk's typingLabel: 승인 대기 (blocked anywhere) > 작업 중 (itself) > 팀원 작업 중 (a terminal under it). "" = not working.
export function workLabel(t) {
  if (!t) return "";
  if (t.s === "blocked" || t.crew === "blocked") return "승인 대기";
  if (t.s === "working") return "작업 중";
  if (t.crew === "working") return "팀원 작업 중";
  return "";
}
// What a working terminal says it does, like the desk's workStep: its first line, cut to 40, only when it is Korean (English status lines are tool noise).
export function stepLine(m) {
  const l = String(m ?? "").split("\n")[0].trim();
  return /[가-힣]/.test(l) ? (l.length > 40 ? `${l.slice(0, 40)}…` : l) : "";
}
// The grey line about a working terminal's running subagents, like the desk's subSummary: "서브 3개: 가 · 나 외 1개"; "" when none runs.
// #289: an "@<leader>" in a channel line sends it straight to that leader's terminal, like the desk's parseMention + chatTarget (one leader
// per line). `known`: the hc names the phone knows. -> null (no known leader named), {agent}, or {many: [names]}.
export const MENTION_RE = /(^|\s)@([A-Za-z0-9_-]+)(?=$|[^A-Za-z0-9_-])/g;
export function mentionOf(text, known) {
  const set = new Set(known ?? []), names = [];
  for (const m of String(text ?? "").matchAll(MENTION_RE)) if (set.has(m[2]) && !names.includes(m[2])) names.push(m[2]);
  return !names.length ? null : names.length > 1 ? { many: names } : { agent: names[0] };
}
// The "@word" being typed just before the caret, for the leader menu: {q, at} (at = index of "@") or null.
export function mentionAt(text, caret) {
  const m = /(^|\s)@([A-Za-z0-9_-]*)$/.exec(String(text ?? "").slice(0, caret));
  return m ? { q: m[2], at: m.index + m[1].length } : null;
}
export function subLine(t) {
  const names = Array.isArray(t?.u) ? t.u.map(String).filter(Boolean) : [], n = Math.max(Number(t?.uc) || 0, names.length);
  return n ? `서브 ${n}개: ${names.join(" · ")}${n > names.length ? ` 외 ${n - names.length}개` : ""}` : "";
}
// msgs: the person's delivered messages, one entry per (message, who it went to): {id, at, actor, pid?} (id: any object; one id may go to several actors).
// reacts: [{actor, at, emoji, op: "add"|"clear", pid?}]. A reaction with a pid (the mediator's) lands on the message with that pid; a leader's on its newest
// message sent at most 1 s after it. "clear" takes that actor's emoji off the message. lastReply: {actor: ms of its newest line}.
// Automatic emoji, like the desk's rxBase: on the newest message to each actor that it has not answered or reacted to, once a turn began after it:
// 👀 while that turn runs (the live status wins: an interrupted turn writes no stop), ✅ once it ended.
// -> { chips: Map(id -> [{emoji, count, auto?}]), work: Map(id -> [actor]) }  (work: actors whose 👀 is on that message)
export function reactModel(msgs, reacts, lastReply = {}, live = {}) {
  const byActor = new Map();
  for (const m of msgs) (byActor.get(m.actor) ?? byActor.set(m.actor, []).get(m.actor)).push(m);
  for (const l of byActor.values()) l.sort((a, b) => a.at - b.at);
  const marks = new Map(), touched = new Map(); // id -> Map(actor -> Set(emoji)); id -> Set(actor) that reacted or cleared
  const target = (r) => {
    const l = byActor.get(r.actor) ?? [];
    if (r.pid) return l.find((m) => m.pid === r.pid) ?? null;
    let t = null; for (const m of l) if (m.at <= r.at + 1000) t = m;
    return t;
  };
  for (const r of [...reacts].sort((a, b) => a.at - b.at)) {
    const m = target(r); if (!m) continue;
    (touched.get(m.id) ?? touched.set(m.id, new Set()).get(m.id)).add(r.actor);
    const per = marks.get(m.id) ?? marks.set(m.id, new Map()).get(m.id);
    if (r.op === "clear") per.delete(r.actor);
    else if (r.emoji) (per.get(r.actor) ?? per.set(r.actor, new Set()).get(r.actor)).add(r.emoji);
  }
  const auto = new Map(), work = new Map();
  for (const [actor, l] of byActor) {
    const m = l.at(-1), t = live[actor];
    if (!t || !(Number(t.p) >= m.at - 1000) || (lastReply[actor] ?? 0) > m.at || touched.get(m.id)?.has(actor)) continue;
    const open = t.s ? isBusy(t.s) : Number(t.p) > Number(t.e || 0);
    (auto.get(m.id) ?? auto.set(m.id, []).get(m.id)).push(open ? "👀" : "✅");
    if (open) (work.get(m.id) ?? work.set(m.id, []).get(m.id)).push(actor);
  }
  const chips = new Map();
  for (const id of new Set([...auto.keys(), ...marks.keys()])) {
    const out = [], add = (emoji, isAuto) => { const c = out.find((x) => x.emoji === emoji && Boolean(x.auto) === isAuto); if (c) c.count++; else out.push({ emoji, count: 1, ...(isAuto ? { auto: true } : {}) }); };
    for (const e of auto.get(id) ?? []) add(e, true);
    for (const set of marks.get(id)?.values() ?? []) for (const e of set) add(e, false);
    if (out.length) chips.set(id, out);
  }
  return { chips, work };
}
