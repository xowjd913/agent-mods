// #242: the pure part of the chat sidebar's 실행 중인 에이전트 section (the Herdr sidebar's Agents list, ported from the agent-groups mod).
// It imports no Herdr module, so the tests import it directly.

// The status words a row shows, as theme color keys. Anything else is idle.
export const AG_STATUS = ["working", "blocked", "done", "idle"];
export const AG_STATUS_LABEL = { working: "작업 중", blocked: "기다림", done: "완료", idle: "쉬는 중" };

const str = (v) => (v === null || v === undefined ? "" : String(v)).trim();
const isLive = (t) => !t?.state || str(t.state).toLowerCase() === "live";
const isRemote = (address) => str(address).includes("/");

// A terminal status word -> a row status key. A paneless terminal's done is idle (nobody can look at it, so it never clears).
export function agStatus(status, paneless = false) {
  const s = str(status).toLowerCase();
  if (s === "error") return "blocked";
  if (s === "done") return paneless ? "idle" : "done";
  return AG_STATUS.includes(s) ? s : "idle";
}

// The AI behind a terminal: "claude" | "codex" | "antigravity", or "" when it is none of them (hc's agent value, the program name, the foreground program).
// Same names as agent-kinds.cjs (hcAgents / binRe); a .js mod cannot require that .cjs.
export const AG_KIND_FULL = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
// #493 a room's workers that exist now and the ones that work, counted like the phone's workerCounts (remote/pwa/chat.js): a worker counts while a terminal
// of its name with a status is open (the bridge's roster has exactly those), and works while that status is "working".
export function roomWorkers(choices, terms) {
  const st = new Map();
  for (const t of terms ?? []) {
    const s = String(t?.status ?? "").trim().toLowerCase();
    if (t?.name && s && (t.state === undefined || t.state === "live")) st.set(t.name, s);
  }
  const live = (choices ?? []).filter((x) => st.has(x.id));
  return { workers: live.length, working: live.filter((x) => st.get(x.id) === "working").length };
}
// #493 the channel header's grey line, the same words as the phone's chanSubtitle (remote/pwa/chat.js): "작업 중 2 · 워커 11", or "워커 11" while nobody works.
export function roomSubtitle(workers, working) {
  const w = Math.max(0, Number(workers) || 0), n = Math.min(w, Math.max(0, Number(working) || 0));
  return `${n ? `작업 중 ${n} · ` : ""}${w ? `워커 ${w}` : "워커 없음"}`;
}
export const AG_KIND_LABEL = { claude: "Claude", codex: "Codex", antigravity: "Agy" };
const KIND_RES = [["claude", /^(claude(-code)?)(\.exe|\.js)?$/i], ["codex", /^codex(-cli)?(\.exe|\.js)?$/i], ["antigravity", /^(agy|antigravity)(-cli)?(\.exe|\.js)?$/i]];
const kindOfName = (n) => { const b = str(n).split(/[\\/]/).pop(); for (const [id, re] of KIND_RES) if (re.test(b)) return id; return ""; };
export function agKind(t) {
  const f = t?.foreground ?? {};
  const argv = Array.isArray(f.argv) ? f.argv.map(String) : [];
  for (const n of [t?.agent, t?.program?.name, f.name, argv[0], /^(node|bun|deno)(\.exe)?$/i.test(str(argv[0]).split(/[\\/]/).pop()) ? argv.slice(1).find((a) => !a.startsWith("-")) : ""]) {
    const k = kindOfName(n);
    if (k) return k;
  }
  return "";
}
// Whether a terminal belongs in the running list: a program the table marks as an agent, a reporting program, or a seat (coordinator / leader)
// with an AI in the foreground. A seat left at a bare shell (the AI quit, or the server reopened a kept terminal as a shell) is not running.
export function agRunning(t, seat = false) {
  return t?.program?.agent === true || Boolean(t?.report) || (Boolean(seat) && agKind(t) !== "");
}
// The badge text of a row: "Claude Opus 5.5" / "Codex gpt-5.5" / "Agy"; the model badge's effort ("Opus 5.5 · medium") is dropped. "" without a kind.
export function agBadge(kind, model) {
  const label = AG_KIND_LABEL[kind];
  if (!label) return "";
  const m = str(model).split(" · ")[0].trim();
  return m ? `${label} ${m}` : label;
}

// A short age: "<1m", "5m", "3h", "2d"; "" for an unknown age.
export function agAge(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The default "is this an agent" test: the program table says so, it reports, or it has a role label.
const agentLike = (t) => t?.program?.agent === true || Boolean(t?.report) || Boolean(str(t?.labels?.role));
// The default row label: the session label, the hc name, the title, the program name, the address.
const defaultLabel = (t) => str(t?.labels?.session) || str(t?.name) || str(t?.title) || str(t?.program?.name) || str(t?.address);

// The status-change time of each address (port of agent-groups' track()): keeps the old stamp while the status key stays the same
// (done counts as idle, so looking at a done agent keeps its age). prev: Map address -> {key, at}. Returns a new Map with only the given terminals.
export function agStamps(prev, terms, now) {
  const out = new Map();
  if (!Array.isArray(terms)) return out;
  const old = prev instanceof Map ? prev : new Map();
  for (const t of terms) {
    const a = str(t?.address);
    if (!a) continue;
    const key = agStatus(t.status) === "done" ? "idle" : agStatus(t.status);
    const e = old.get(a);
    out.set(a, e && e.key === key ? e : { key, at: now });
  }
  return out;
}

// The channel name a hub shows: the channel its po (or `channel` label) names, unless that name is only the channel's own key (id / po), which is no name.
export function hubChannelName(channels, po, channelId) {
  const p = str(po), id = str(channelId);
  const c = (Array.isArray(channels) ? channels : []).find((x) => x && !x.deleted && ((p && str(x.po) === p) || (id && str(x.id) === id)));
  const name = str(c?.name);
  return name && name !== str(c.id) && name !== str(c.po) ? name : "";
}

// The rows of the section, grouped by space (host index order, local spaces only), each space's roots first and their live
// children depth-first under them (├ / └ with │ for the levels above).
//   terms:  terminals() records; spaces: spaces() records.
//   o.agents: agents() records (pane-backed agents: their space and `since`); o.panes: panes() (which terminals have a pane);
//   o.stamps: agStamps() map (the age of a terminal without `since`); o.now: epoch ms;
//   o.kind(t) / o.model(t): the AI kind (agKind) and model badge of a terminal; o.isAgent(t) / o.isHub(t) / o.label(t) / o.acct(t): the caller's agent test, hub (PO) test, row label and account tag.
//   o.hubName(t): the channel name a hub row gets after its label ("코디네이터 · 이름"); without one the space name; hubs with the same label are numbered.
// Row: { address, label, depth, lead, status, acct, age, space, spaceName, paneless }. paneless is null when panes() is unknown.
export function agentRows(terms, spaces, o = {}) {
  if (!Array.isArray(terms)) return [];
  const now = typeof o.now === "number" ? o.now : Date.now();
  const isAgent = typeof o.isAgent === "function" ? o.isAgent : agentLike;
  const labelFn = typeof o.label === "function" ? o.label : defaultLabel;
  const kindFn = typeof o.kind === "function" ? o.kind : () => "";
  const modelFn = typeof o.model === "function" ? o.model : () => "";
  const acctFn = typeof o.acct === "function" ? o.acct : () => "";
  const isHub = typeof o.isHub === "function" ? o.isHub : (t) => str(t?.labels?.role).toLowerCase() === "po";
  const sp = (Array.isArray(spaces) ? spaces : []).filter((s) => s && str(s.id) && !s.machine);
  const order = new Map(sp.map((s, i) => [str(s.id), typeof s.index === "number" ? s.index : 1e9 + i]));
  const byName = new Map(sp.map((s) => [str(s.name), str(s.id)]));
  const byTab = new Map();
  for (const s of sp) for (const tb of Array.isArray(s.tabs) ? s.tabs : []) if (str(tb?.id)) byTab.set(str(tb.id), str(s.id));
  const agentsBy = new Map((Array.isArray(o.agents) ? o.agents : []).filter((a) => str(a?.address)).map((a) => [str(a.address), a]));
  const paneList = Array.isArray(o.panes) ? o.panes : null;
  const paneBy = new Map((paneList ?? []).filter((p) => str(p?.terminal)).map((p) => [str(p.terminal), p]));

  const live = terms.filter((t) => t && str(t.address) && !isRemote(t.address) && isLive(t));
  const byAddr = new Map(live.map((t) => [str(t.address), t]));
  const kids = new Map();
  for (const t of live) {
    const p = str(t.parent);
    if (!p || p === str(t.address) || !byAddr.has(p)) continue;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(t);
  }
  // Included: every agent-like terminal and every live descendant of one.
  const keep = new Set();
  const addDown = (t, seen) => {
    const a = str(t.address);
    if (seen.has(a)) return;
    seen.add(a);
    keep.add(a);
    for (const k of kids.get(a) ?? []) addDown(k, seen);
  };
  for (const t of live) { let ok = false; try { ok = Boolean(isAgent(t)); } catch {} if (ok) addDown(t, new Set()); }
  // A root: its parent is missing or not included (an orphan becomes a root).
  const roots = live.filter((t) => keep.has(str(t.address)) && !keep.has(str(t.parent)));

  // A terminal's own space: its herdr.space label, its agent record, its pane's tab, the space named in `where`.
  const ownSpace = (t) => {
    const a = str(t.address);
    const label = str(t.labels?.["herdr.space"]);
    if (label && order.has(label)) return label;
    const ag = agentsBy.get(a);
    if (ag && order.has(str(ag.space))) return str(ag.space);
    const tab = byTab.get(str(paneBy.get(a)?.tab));
    if (tab) return tab;
    const name = str(t.where).split(" / ")[0];
    return name && byName.has(name) ? byName.get(name) : "";
  };
  const spaceName = new Map(sp.map((s) => [str(s.id), str(s.name) || str(s.id)]));
  const ageOf = (a) => {
    const since = agentsBy.get(a)?.since;
    if (typeof since === "number" && Number.isFinite(since)) return Math.max(0, now - since);
    const e = o.stamps instanceof Map ? o.stamps.get(a) : null;
    return typeof e?.at === "number" ? Math.max(0, now - e.at) : null;
  };
  const row = (t, depth, lead, space) => {
    const a = str(t.address);
    const paneless = paneList ? !paneBy.has(a) && !agentsBy.has(a) : null;
    let label = "", acct = "";
    try { label = str(labelFn(t)); } catch {}
    try { acct = str(acctFn(t)); } catch {}
    let kind = "";
    try { kind = str(kindFn(t)); } catch {}
    let model = "";
    try { model = str(modelFn(t)); } catch {}
    return { address: a, label: label || a, depth, lead, kind, model, status: agStatus(t.status, paneless === true), acct, age: ageOf(a), space, spaceName: spaceName.get(space) ?? "", paneless };
  };
  // A root's tree, depth-first; a child sits in its root's space (a paneless "seat" has none of its own).
  const walk = (t, depth, lead, space, out, seen) => {
    const list = (kids.get(str(t.address)) ?? []).filter((k) => keep.has(str(k.address)) && !seen.has(str(k.address)));
    for (const [i, k] of list.entries()) {
      seen.add(str(k.address));
      const last = i === list.length - 1;
      out.push(row(k, depth, [...lead, last ? "└" : "├"].join(""), space));
      walk(k, depth + 1, [...lead, last ? " " : "│"], space, out, seen);
    }
  };
  const hubName = typeof o.hubName === "function" ? o.hubName : () => "";
  const groups = new Map();
  for (const r of roots) {
    let space = ownSpace(r);
    if (!space) for (const k of kids.get(str(r.address)) ?? []) { space = ownSpace(k); if (space) break; }
    if (!space) continue; // no local space: a remote or unplaced terminal
    const out0 = [row(r, 0, "", space)];
    walk(r, 1, [], space, out0, new Set([str(r.address)]));
    if (!groups.has(space)) groups.set(space, []);
    let hub = false;
    try { hub = Boolean(isHub(r)); } catch {}
    out0[0].hub = hub;
    if (hub) {
      let name = "";
      try { name = str(hubName(r)); } catch {}
      name = name || str(sp.find((x) => str(x.id) === space)?.name);
      if (name) out0[0].label = `${out0[0].label} · ${name}`;
    }
    const out = typeof o.subs === "function" ? withSubs(out0, o.subs, now) : out0;
    groups.get(space).push({ hub, rows: out });
  }
  // Spaces in index order; within one, hub (PO) trees first, then the others in host order.
  const flat = [...groups.entries()].sort((x, y) => order.get(x[0]) - order.get(y[0]))
    .flatMap(([, trees]) => [...trees.filter((g) => g.hub), ...trees.filter((g) => !g.hub)].flatMap((g) => g.rows));
  const hubs = flat.filter((r) => r.hub), seen = new Map();
  for (const r of hubs) {
    const n = (seen.get(r.label) ?? 0) + 1;
    seen.set(r.label, n);
    if (n > 1) r.label = `${r.label} ${n}`;
  }
  return flat;
}

// The subagents a terminal runs, as rows right under it (one level deeper): o.subs(address) -> [{id, label, started}]. A sub row's address is
// "<terminal>#sub:<id>" and `parent` is its terminal (a click opens that terminal).
function withSubs(rows, subs, now) {
  const out = [];
  for (const r of rows) {
    out.push(r);
    let list = [];
    try { list = Array.isArray(subs(r.address)) ? subs(r.address) : []; } catch {}
    const base = str(r.lead).replace(/└/g, " ").replace(/├/g, "│");
    list.forEach((x, i) => {
      if (!x || !str(x.id)) return;
      const started = Number(x.started) || 0;
      out.push({ address: `${r.address}#sub:${str(x.id)}`, parent: r.address, sub: true, label: str(x.label) || "서브에이전트", depth: r.depth + 1, kind: r.kind, model: "", lead: `${base}${i === list.length - 1 ? "└" : "├"}`, status: "working", acct: "", age: started ? Math.max(0, now - started) : null, space: r.space, spaceName: r.spaceName, paneless: false });
    });
  }
  return out;
}

// A tree (a depth-0 row and the rows under it) that has sat idle or done for longer than AG_OLD_MS, not a hub: folded at the end of the list
// ("오래 쉬는 에이전트"), not shown as running. -> { rows, old }, both in the given order.
export const AG_OLD_MS = 24 * 60 * 60 * 1000;
export function agentSplit(rows, oldMs = AG_OLD_MS) {
  const list = Array.isArray(rows) ? rows : [], keep = [], old = [];
  for (let i = 0; i < list.length;) {
    let j = i + 1;
    while (j < list.length && list[j].depth !== 0) j++;
    const tree = list.slice(i, j);
    const quiet = (r) => !r.sub && (r.status === "idle" || r.status === "done") && typeof r.age === "number" && r.age > oldMs;
    (tree[0].depth === 0 && !tree[0].hub && tree.every(quiet) ? old : keep).push(...tree);
    i = j;
  }
  return { rows: keep, old };
}

// The rows split into consecutive space groups: [{ space, name, rows }].
export function agentGroups(rows) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const last = out[out.length - 1];
    if (last && last.space === r.space) last.rows.push(r);
    else out.push({ space: r.space, name: r.spaceName || r.space, rows: [r] });
  }
  return out;
}
