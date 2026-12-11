// Herdr 앱과 모든 터미널이 쓰는 CPU·메모리 합계를 PC 전체 대비로 아래 상태 줄에 작게 보여 주고,
// 누르면 합계 막대와 프로젝트(스페이스)별 AI 세션 사용량 팝업을 연다(#214).
// 한 번 갱신 = `ps` 한 번(코어 수·메모리 크기는 처음에 `sysctl` 한 번). 터미널의 셸 pid·AI 여부·이름은 terminals() 기록(pid, program, labels.where)에서 읽는다. 세션 화면은 건드리지 않는다.
// 갱신 주기는 herdr 공유 값 settings.resourceRefreshSec(초: 5·10·30·60, 기본 10)이고 매 틱 다시 읽어 설정 창에서 바꾸면 바로 따른다.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, props, exec, terminals, shared, openOverlay, closeOverlay, window, checking } from "herdr";

const REFRESH_KEY = "settings.resourceRefreshSec";
const REFRESH_ALLOWED = [5, 10, 30, 60];
const REFRESH_DEFAULT_MS = 10000;
const TICK_MS = 1000; // 설정 값이 바뀐 걸 빨리 알아채려고 1초마다 깨어나 "이번에 갱신할 때인가"만 본다(가벼운 계산).
const EXEC_TIMEOUT = 5000;
const PS_ARGS = ["-axo", "pid=,ppid=,pcpu=,rss=,comm="];
const HERDR_NAMES = new Set(["Herdr", "herdr-core"]); // 앱과 코어
const SHELLS = new Set(["zsh", "bash", "sh", "fish", "pwsh", "nu"]);
const DASH = "—";

// 갱신 주기(ms). 허용 목록(5·10·30·60초)에 없는 값은 모두 10초.
export function refreshMs(v) {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return REFRESH_ALLOWED.includes(n) ? n * 1000 : REFRESH_DEFAULT_MS;
}

// 메모리(KB) -> "512MB" / "2.1GB"(1024MB 이상은 소수 한 자리 GB).
export function fmtMem(kb) {
  const mb = Math.max(0, Number(kb) || 0) / 1024;
  if (Math.round(mb) >= 1024) return `${(mb / 1024).toFixed(1)}GB`;
  return `${Math.round(mb)}MB`;
}

// CPU(%, 코어 하나가 100) -> "38%". 정수로 반올림한다.
export function fmtCpu(pct) {
  return `${Math.round(Math.max(0, Number(pct) || 0))}%`;
}

// `ps -axo pid=,ppid=,pcpu=,rss=,comm=` 출력 -> [{pid, ppid, cpu, rss, comm}]. comm은 줄의 나머지라 공백이 들어 있을 수 있다. 읽을 수 없는 줄은 건너뛴다.
export function parsePs(text) {
  const out = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.,]+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line);
    if (!m) continue;
    const cpu = Number(m[3].replace(",", "."));
    if (!Number.isFinite(cpu)) continue;
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), cpu, rss: Number(m[4]), comm: m[5] });
  }
  return out;
}

const baseName = (comm) => String(comm ?? "").split(/[\\/]/).pop();
export const isHerdrProc = (p) => HERDR_NAMES.has(baseName(p.comm));

// ppid -> 자식 프로세스 목록
function childrenMap(procs) {
  const kids = new Map();
  for (const p of procs) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p);
  }
  return kids;
}

// root와 모든 자손의 cpu·rss 합. visited에 든 pid는 건너뛰고(두 번 세지 않는다) 센 pid를 visited에 넣는다.
function walk(byPid, kids, rootPid, visited) {
  const t = { cpu: 0, rss: 0, count: 0 };
  const stack = [byPid.get(rootPid)].filter(Boolean);
  while (stack.length) {
    const p = stack.pop();
    if (visited.has(p.pid)) continue;
    visited.add(p.pid);
    t.cpu += p.cpu; t.rss += p.rss; t.count++;
    for (const c of kids.get(p.pid) ?? []) stack.push(c);
  }
  return t;
}

// rootPid 프로세스와 그 자손 전체의 합 -> {cpu, rss, count}. rootPid가 목록에 없으면 모두 0.
export function subtreeTotals(procs, rootPid) {
  return walk(new Map(procs.map((p) => [p.pid, p])), childrenMap(procs), rootPid, new Set());
}


// procs와 terms([{address, label, ai, pid, ...}])로 합계를 만든다. 한 프로세스는 한 번만 센다(중첩된 터미널은 먼저 나온 쪽에 든다).
// 목록에 없는 pid(이미 끝난 터미널)는 건너뛴다. sessions는 cpu 큰 순이고 묶음에 쓰는 space·spaceName·parent·short를 그대로 넘긴다.
export function summarize(procs, terms) {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const kids = childrenMap(procs);
  const visited = new Set();
  const herdr = { cpu: 0, rss: 0 };
  for (const p of procs) {
    if (!isHerdrProc(p)) continue;
    visited.add(p.pid);
    herdr.cpu += p.cpu; herdr.rss += p.rss;
  }
  const ai = { cpu: 0, rss: 0, count: 0 }, other = { cpu: 0, rss: 0, count: 0 };
  const sessions = [];
  for (const t of terms ?? []) {
    if (!byPid.has(t.pid)) continue;
    const s = walk(byPid, kids, t.pid, visited);
    if (!s.count) continue;
    const g = t.ai ? ai : other;
    g.cpu += s.cpu; g.rss += s.rss; g.count++;
    sessions.push({
      address: t.address, label: t.label, cpu: s.cpu, rss: s.rss, ai: Boolean(t.ai),
      short: t.short ?? t.label, space: t.space ?? "", spaceName: t.spaceName ?? "", parent: t.parent ?? null,
    });
  }
  sessions.sort((a, b) => b.cpu - a.cpu);
  return { herdr, ai, other, sessions };
}

// Herdr 앱과 모든 터미널의 합 -> {cpu, rss}
export function total(d) {
  return { cpu: d.herdr.cpu + d.ai.cpu + d.other.cpu, rss: d.herdr.rss + d.ai.rss + d.other.rss };
}

// 터미널 기록 -> AI 세션인가. program.agent(앱의 프로그램 표)가 있으면 그대로 따르고,
// 없으면 agent·report.app·app 이름이 있고 평범한 셸이 아닐 때 AI다.
export function isAiTerminal(t) {
  const prog = t?.program;
  if (prog && typeof prog === "object" && typeof prog.agent === "boolean") return prog.agent;
  const name = String(t?.agent ?? t?.report?.app ?? t?.app ?? (typeof prog === "string" ? prog : "") ?? "").trim().toLowerCase();
  return Boolean(name) && !SHELLS.has(baseName(name));
}

const whereOf = (t) => String(t?.where || t?.labels?.where || "");

// 목록에 보일 이름: name, where(labels.where도), 제목, 주소 순.
export function termLabel(t) {
  return String(t?.name || whereOf(t) || t?.title || t?.address || "");
}

// where("스페이스 / 탭 · 프로젝트")를 스페이스 이름과 나머지로 나눈다. " / "가 없으면 전체가 나머지.
export function splitWhere(where) {
  const w = String(where ?? "").trim();
  const i = w.indexOf(" / ");
  return i < 0 ? { space: "", rest: w } : { space: w.slice(0, i).trim(), rest: w.slice(i + 3).trim() };
}

// 묶음 안에서 보일 짧은 이름: name, where에서 스페이스를 뺀 나머지, 제목, 주소 순.
export function shortLabel(t) {
  return String(t?.name || splitWhere(whereOf(t)).rest || t?.title || t?.address || "");
}

// terminals() 기록 -> summarize에 넣을 terms. 셸 pid는 기록의 pid다.
// 원격(주소에 "/")·live 아닌 것·pid 없는 것은 뺀다.
export function buildTerms(list) {
  const out = [];
  for (const t of list ?? []) {
    const a = t?.address;
    if (typeof a !== "string" || a.includes("/") || (t.state && t.state !== "live")) continue;
    if (!Number.isInteger(t.pid)) continue;
    out.push({
      address: a, label: termLabel(t), ai: isAiTerminal(t), pid: t.pid,
      short: shortLabel(t), space: String(t?.labels?.["herdr.space"] ?? ""), spaceName: splitWhere(whereOf(t)).space,
      parent: typeof t.parent === "string" && t.parent ? t.parent : null,
    });
  }
  return out;
}

const byRss = (a, b) => b.rss - a.rss;

// AI 세션을 프로젝트(스페이스)별로 묶는다 -> [{key, name, cpu, rss, items:[{...session, child}]}], 메모리 큰 묶음부터.
// 리더(parent가 있는 세션)는 부모(PO)의 묶음에 들고 부모 바로 아래에 child: true로 놓인다. 스페이스를 모르면 부모(없으면 자신) 주소로 묶는다.
export function groupSessions(sessions) {
  const ai = (sessions ?? []).filter((s) => s.ai);
  const byAddr = new Map(ai.map((s) => [s.address, s]));
  const rootOf = (s) => {
    const seen = new Set();
    let r = s;
    while (r.parent && byAddr.has(r.parent) && !seen.has(r.address)) { seen.add(r.address); r = byAddr.get(r.parent); }
    return r;
  };
  const groups = new Map();
  for (const s of ai) {
    const r = rootOf(s);
    const key = r.space || s.space || r.address;
    if (!groups.has(key)) groups.set(key, { key, name: "", cpu: 0, rss: 0, items: [] });
    const g = groups.get(key);
    g.cpu += s.cpu; g.rss += s.rss; g.items.push(s);
  }
  for (const g of groups.values()) {
    const inGroup = new Set(g.items.map((s) => s.address));
    const roots = g.items.filter((s) => !(s.parent && inGroup.has(s.parent))).sort(byRss);
    const out = [], placed = new Set();
    const put = (s, child) => { if (placed.has(s.address)) return; placed.add(s.address); out.push({ ...s, child }); };
    for (const r of roots) {
      put(r, false);
      for (const c of g.items.filter((s) => s.parent === r.address).sort(byRss)) put(c, true);
    }
    for (const s of [...g.items].sort(byRss)) put(s, true); // 더 깊이 달린 것
    g.items = out;
    g.name = roots.find((s) => s.spaceName)?.spaceName || g.items.find((s) => s.spaceName)?.spaceName || roots[0]?.short || g.key;
  }
  return [...groups.values()].sort(byRss);
}

// `sysctl -n hw.ncpu hw.memsize` 출력 -> {cores, memKb}. 둘 중 하나라도 읽지 못하면 null.
export function parseMachine(text) {
  const [a, b] = String(text ?? "").trim().split(/\s+/).map(Number);
  if (!Number.isInteger(a) || a <= 0 || !Number.isFinite(b) || b <= 0) return null;
  return { cores: a, memKb: b / 1024 };
}

// PC 전체 대비 비율(%). CPU는 코어 하나가 100인 값을 코어 수로 나누고, 메모리는 실제 메모리로 나눈다. 모르면 null.
export const cpuShare = (cpu, m) => (m?.cores ? Math.max(0, Number(cpu) || 0) / m.cores : null);
export const memShare = (kb, m) => (m?.memKb ? (Math.max(0, Number(kb) || 0) / m.memKb) * 100 : null);

// 비율 -> "8.3%"(10 미만은 소수 한 자리) / "18%" / "0%". null이면 DASH.
export function fmtPct(p) {
  if (p == null || !Number.isFinite(p)) return DASH;
  const v = Math.max(0, p);
  const r = Math.round(v * 10) / 10;
  if (r === 0) return "0%";
  return r < 10 ? `${r.toFixed(1)}%` : `${Math.round(v)}%`;
}

// CPU를 보이는 글: PC를 알면 PC 전체 대비, 모르면 코어 하나 기준.
export const cpuText = (cpu, m) => (m?.cores ? fmtPct(cpuShare(cpu, m)) : fmtCpu(cpu));

// 메모리 크기(KB) -> PC 이름표용 "24GB"(정수 GB)
export const fmtTotalMem = (kb) => `${Math.round(Math.max(0, Number(kb) || 0) / 1024 / 1024)}GB`;

// 상태 줄 글: "합계 CPU 8.3% · 메모리 4.3GB (18%) · AI 8"
export function barText(d, m) {
  if (!d) return DASH;
  const sum = total(d);
  const mem = m?.memKb ? `${fmtMem(sum.rss)} (${fmtPct(memShare(sum.rss, m))})` : fmtMem(sum.rss);
  return `합계 CPU ${cpuText(sum.cpu, m)} · 메모리 ${mem} · AI ${d.ai.count}`;
}

const safeProps = () => { try { return props() ?? {}; } catch { return {}; } };
const safeTerminals = () => { try { return terminals() ?? []; } catch { return []; } };
const stop = (_e, cx) => cx.stop_propagation();

const POPUP_W = 420;
const POPUP_H = 560;
const METER_W = 200; // 합계 칸 막대 폭(px)
const METER_H = 6;
const ROW_BAR_W = 56; // 세션 줄 막대 폭(px)
const ROW_BAR_H = 4;
const MACHINE_TRIES = 3; // PC 정보(sysctl)를 읽어 보는 횟수. 못 읽으면 코어 하나 기준으로 보인다.

// 0..1 비율 -> 막대 픽셀. 0보다 크면 최소 1px은 보이게 한다.
export function fracPx(frac, w) {
  const f = Number.isFinite(frac) ? Math.min(1, Math.max(0, frac)) : 0;
  return f === 0 ? 0 : Math.max(1, Math.round(f * w));
}

export default class ResourceMonitor extends View {
  init(p, cx) {
    this.part = (p ?? safeProps()).part ?? "bar";
    this.data = null;     // 마지막으로 성공한 합계
    this.machine = null;  // {cores, memKb}
    this.machineTries = 0;
    this.failed = false;  // 마지막 갱신이 실패했는지(숫자는 흐리게 남긴다)
    this.busy = false;    // 갱신이 진행 중이면 다음 틱은 건너뛴다
    this.sig = "";        // 마지막으로 그린 내용의 요약: 같으면 다시 그리지 않는다
    if (checking()) return;
    cx.spawn(async (cx) => {
      let last = 0;
      try {
        for (;;) {
          const every = refreshMs(shared(REFRESH_KEY));
          const now = Date.now();
          if (window()?.visible !== false && now - last >= every) { last = now; await this.refresh(cx); }
          await cx.sleep(TICK_MS);
        }
      } catch {} // 뷰가 닫히면 cx를 쓸 때 던진다: 타이머를 여기서 끝낸다
    });
  }

  // PC의 코어 수·메모리는 한 번만 읽는다(못 읽으면 몇 번만 더 해 본다).
  async readMachine() {
    if (this.machine || this.machineTries >= MACHINE_TRIES) return;
    this.machineTries++;
    try {
      const r = await exec("sysctl", ["-n", "hw.ncpu", "hw.memsize"], { timeout: EXEC_TIMEOUT });
      if (r.code === 0) this.machine = parseMachine(r.stdout);
    } catch {}
  }

  // 한 번 갱신: ps 한 번. 바뀐 게 있을 때만 다시 그린다.
  async refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.readMachine();
      let data = null;
      try {
        const r = await exec("ps", PS_ARGS, { timeout: EXEC_TIMEOUT });
        if (r.code === 0) {
          const procs = parsePs(r.stdout);
          if (procs.length) data = summarize(procs, buildTerms(safeTerminals()));
        }
      } catch {}
      this.failed = !data;
      if (data) this.data = data;
      const sig = this.signature();
      if (sig !== this.sig) { this.sig = sig; cx.notify(); }
    } finally {
      this.busy = false;
    }
  }

  signature() {
    const d = this.data, m = this.machine;
    const rows = this.part === "detail" && d
      ? d.sessions.map((s) => `${s.address}:${s.short}:${s.spaceName}:${s.parent}:${cpuText(s.cpu, m)}:${fmtMem(s.rss)}:${s.ai}`).join(",")
        + `|${cpuText(d.herdr.cpu, m)}:${fmtMem(d.herdr.rss)}:${cpuText(d.other.cpu, m)}:${fmtMem(d.other.rss)}:${d.other.count}`
      : "";
    return `${this.failed}|${barText(d, m)}|${rows}`;
  }

  render() {
    const t = theme();
    return this.part === "detail" ? this.detail(t) : this.bar(t);
  }

  bar(t) {
    const d = this.data, m = this.machine;
    const el = h_flex().id("resource-monitor").size_full().px(10).gap(5).items_center().justify_end().cursor_pointer().text_size(11.8).hover((s) => s.bg(t.hover))
      .tooltip("Herdr 앱과 모든 터미널의 합계 · CPU·메모리 비율은 이 PC 전체 대비 · 누르면 프로젝트별로 봅니다")
      .on_click(() => { try { openOverlay({ mod: "resource-monitor", kind: "popup", width: POPUP_W, height: POPUP_H, props: { part: "detail" } }); } catch {} });
    if (!d) return el.child(div().text_color(t.dim).child(DASH));
    const sum = total(d);
    const val = this.failed ? t.dim : t.foreground;
    const sep = () => div().text_color(t.border).child("·");
    return el
      .child(div().flex_none().text_color(t.dim).child("합계"))
      .child(div().flex_none().text_color(t.dim).child("CPU")).child(div().flex_none().text_color(val).child(cpuText(sum.cpu, m)))
      .child(sep())
      .child(div().flex_none().text_color(t.dim).child("메모리")).child(div().flex_none().text_color(val).child(fmtMem(sum.rss)))
      .when(Boolean(m?.memKb), (x) => x.child(div().flex_none().text_color(t.muted).child(`(${fmtPct(memShare(sum.rss, m))})`)))
      .child(sep())
      .child(div().min_w(0).truncate().text_color(t.muted).child(`AI ${d.ai.count}`));
  }

  // 겹쳐 쌓은 막대: parts = [{frac(0..1, 전체 폭 대비), color}]
  meter(t, w, h, parts) {
    const segs = [];
    let used = 0;
    for (const p of parts) {
      const px = Math.min(fracPx(p.frac, w), w - used);
      if (px <= 0) continue;
      segs.push(div().flex_none().h(h).w(px).bg(p.color));
      used += px;
    }
    return h_flex().flex_none().w(w).h(h).rounded(h).overflow_hidden().bg(t.border).children(segs);
  }

  // 합계 칸: CPU·메모리 막대(Herdr·AI·기타를 색으로 나눠 쌓는다)와 색 설명
  summary(t, d, m) {
    const sum = total(d);
    const colors = { herdr: t.accent, ai: t.working, other: t.muted };
    const cpuFrac = (c) => (m?.cores ? c / (m.cores * 100) : sum.cpu > 0 ? c / sum.cpu : 0);
    const memFrac = (kb) => (m?.memKb ? kb / m.memKb : sum.rss > 0 ? kb / sum.rss : 0);
    const meterRow = (label, value, sub, frac) => h_flex().flex_none().h(24).gap(10).items_center()
      .child(div().flex_none().w(46).text_size(12).text_color(t.muted).child(label))
      .child(this.meter(t, METER_W, METER_H, ["herdr", "ai", "other"].map((k) => ({ frac: frac(d[k]), color: colors[k] }))))
      .child(div().flex_none().text_size(13).font_semibold().text_color(t.foreground).child(value))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(sub));
    const memSub = m?.memKb ? `${fmtPct(memShare(sum.rss, m))} / ${fmtTotalMem(m.memKb)}` : "";
    const cpuSub = m?.cores ? `코어 ${m.cores}개 기준` : "코어 하나 = 100%";
    const legend = (key, label, g) => h_flex().flex_none().h(22).gap(8).items_center().text_size(12)
      .child(div().flex_none().size(8).rounded(4).bg(colors[key]))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(label))
      .child(div().flex_none().w(52).text_right().text_color(t.muted).child(cpuText(g.cpu, m)))
      .child(div().flex_none().w(62).text_right().text_color(t.muted).child(fmtMem(g.rss)));
    return v_flex().flex_none().mx(8).mt(8).p(10).gap(2).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().flex_none().pb(4).gap(6).items_center()
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("합계"))
        .child(div().text_size(11).text_color(t.dim).child("Herdr 앱과 모든 터미널 · 막대는 PC 전체 대비")))
      .child(meterRow("CPU", cpuText(sum.cpu, m), cpuSub, (g) => cpuFrac(g.cpu)))
      .child(meterRow("메모리", fmtMem(sum.rss), memSub, (g) => memFrac(g.rss)))
      .child(div().flex_none().h(1).my(6).bg(t.border))
      .child(legend("herdr", "Herdr 앱", d.herdr))
      .child(legend("ai", `AI 세션 ${d.ai.count}개`, d.ai))
      .child(legend("other", `기타 터미널 ${d.other.count}개`, d.other));
  }

  // 세션 한 줄: 이름(리더는 들여쓰기) · 합계 대비 메모리 막대 · CPU · 메모리
  sessionRow(t, s, m, sumRss) {
    return h_flex().id(`rm-s-${s.address}`).flex_none().h(24).pl(s.child ? 22 : 10).pr(10).gap(8).items_center().text_size(12.5)
      .child(div().flex_1().min_w(0).truncate().text_color(s.child ? t.muted : t.foreground).child(s.child ? `└ ${s.short}` : s.short))
      .child(this.meter(t, ROW_BAR_W, ROW_BAR_H, [{ frac: sumRss > 0 ? s.rss / sumRss : 0, color: t.working }]))
      .child(div().flex_none().w(46).text_right().text_color(t.muted).child(cpuText(s.cpu, m)))
      .child(div().flex_none().w(58).text_right().text_color(t.muted).child(fmtMem(s.rss)));
  }

  detail(t) {
    const d = this.data, m = this.machine;
    const sec = refreshMs(shared(REFRESH_KEY)) / 1000;
    const rows = [];
    if (d) {
      rows.push(this.summary(t, d, m));
      const sumRss = total(d).rss;
      const groups = groupSessions(d.sessions);
      rows.push(h_flex().flex_none().px(10).pt(12).pb(2).gap(6).items_center()
        .child(div().text_size(11).font_semibold().text_color(t.dim).child("프로젝트별 AI 세션"))
        .child(div().text_size(11).text_color(t.dim).child("· 막대는 합계 메모리 대비")));
      if (!groups.length) rows.push(div().px(10).h(24).text_size(12).text_color(t.dim).child("실행 중인 AI 세션이 없습니다"));
      for (const g of groups) {
        rows.push(v_flex().flex_none().mx(8).mt(4)
          .child(h_flex().flex_none().h(26).px(10).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
            .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(g.name))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(`${g.items.length}개`))
            .child(div().flex_none().w(46).text_right().text_color(t.muted).child(cpuText(g.cpu, m)))
            .child(div().flex_none().w(58).text_right().text_color(t.muted).child(fmtMem(g.rss))))
          .children(g.items.map((s) => this.sessionRow(t, s, m, sumRss))));
      }
    } else {
      rows.push(div().px(10).py(10).text_size(12).text_color(t.dim).child(this.failed ? `${DASH} 사용량을 읽지 못했습니다` : "읽는 중…"));
    }
    return v_flex().size_full().bg(t.popover)
      .child(h_flex().flex_none().h(40).px(14).items_center().justify_between().border_b(1).border_color(t.border)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child("리소스 사용"))
        .child(div().id("rm-close").p(4).rounded(5).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop).on_click((_e, cx) => { try { closeOverlay(safeProps().overlay); } catch {} cx.notify(); }).tooltip("닫기")
          .child(svg("mods/pane/close.svg").size(13))))
      .child(v_flex().id("rm-list").flex_1().min_h(0).pb(8).overflow_y_scrollbar().children(rows))
      .child(h_flex().flex_none().h(28).px(14).items_center().border_t(1).border_color(t.border).text_size(11).text_color(this.failed ? t.blocked : t.dim)
        .child(this.failed && d ? `읽지 못해 이전 값을 보여 줍니다 · ${sec}초마다 갱신` : `${sec}초마다 갱신 · 설정 창의 리소스 모니터 칸에서 바꾸기`));
  }
}
