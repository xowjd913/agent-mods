// Herdr 자신과 AI 세션이 CPU·메모리를 얼마나 쓰는지 아래 상태 줄에 작게 보여 주고, 누르면 세션별 사용량 팝업을 연다(#214).
// 한 번 갱신 = `ps` 한 번. 터미널의 셸 pid·AI 여부·이름은 terminals() 기록(pid, program, labels.where)에서 읽는다. 세션 화면은 건드리지 않는다.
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

// procs와 terms([{address, label, ai, pid}])로 합계를 만든다. 한 프로세스는 한 번만 센다(중첩된 터미널은 먼저 나온 쪽에 든다).
// 목록에 없는 pid(이미 끝난 터미널)는 건너뛴다. sessions는 cpu 큰 순.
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
    sessions.push({ address: t.address, label: t.label, cpu: s.cpu, rss: s.rss, ai: Boolean(t.ai) });
  }
  sessions.sort((a, b) => b.cpu - a.cpu);
  return { herdr, ai, other, sessions };
}

// 터미널 기록 -> AI 세션인가. program.agent(앱의 프로그램 표)가 있으면 그대로 따르고,
// 없으면 agent·report.app·app 이름이 있고 평범한 셸이 아닐 때 AI다.
export function isAiTerminal(t) {
  const prog = t?.program;
  if (prog && typeof prog === "object" && typeof prog.agent === "boolean") return prog.agent;
  const name = String(t?.agent ?? t?.report?.app ?? t?.app ?? (typeof prog === "string" ? prog : "") ?? "").trim().toLowerCase();
  return Boolean(name) && !SHELLS.has(baseName(name));
}

// 목록에 보일 이름: name, where(labels.where도), 제목, 주소 순.
export function termLabel(t) {
  return String(t?.name || t?.where || t?.labels?.where || t?.title || t?.address || "");
}

// terminals() 기록 -> summarize에 넣을 terms. 셸 pid는 기록의 pid다.
// 원격(주소에 "/")·live 아닌 것·pid 없는 것은 뺀다.
export function buildTerms(list) {
  const out = [];
  for (const t of list ?? []) {
    const a = t?.address;
    if (typeof a !== "string" || a.includes("/") || (t.state && t.state !== "live")) continue;
    if (!Number.isInteger(t.pid)) continue;
    out.push({ address: a, label: termLabel(t), ai: isAiTerminal(t), pid: t.pid });
  }
  return out;
}

const safeProps = () => { try { return props() ?? {}; } catch { return {}; } };
const safeTerminals = () => { try { return terminals() ?? []; } catch { return []; } };
const stop = (_e, cx) => cx.stop_propagation();

// 막대에 보일 짧은 글: "Herdr 3% 210MB · AI 4개 38% 2.1GB"
export function barText(d) {
  if (!d) return DASH;
  return `Herdr ${fmtCpu(d.herdr.cpu)} ${fmtMem(d.herdr.rss)} · AI ${d.ai.count}개 ${fmtCpu(d.ai.cpu)} ${fmtMem(d.ai.rss)}`;
}

export default class ResourceMonitor extends View {
  init(p, cx) {
    this.part = (p ?? safeProps()).part ?? "bar";
    this.data = null;     // 마지막으로 성공한 합계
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

  // 한 번 갱신: ps 한 번. 바뀐 게 있을 때만 다시 그린다.
  async refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    try {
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
    const d = this.data;
    return `${this.failed}|${d ? barText(d) : ""}|${this.part === "detail" && d ? d.sessions.map((s) => `${s.address}:${s.label}:${fmtCpu(s.cpu)}:${fmtMem(s.rss)}:${s.ai}`).join(",") : ""}`;
  }

  render() {
    const t = theme();
    return this.part === "detail" ? this.detail(t) : this.bar(t);
  }

  bar(t) {
    const d = this.data;
    const color = !d ? t.dim : this.failed ? t.dim : t.muted;
    return h_flex().id("resource-monitor").size_full().px(10).items_center().justify_end().cursor_pointer().text_size(11.8).hover((s) => s.bg(t.hover))
      .on_click(() => { try { openOverlay({ mod: "resource-monitor", kind: "popup", width: 360, height: 420, props: { part: "detail" } }); } catch {} })
      .child(div().min_w(0).truncate().text_color(color).child(d ? barText(d) : DASH));
  }

  row(t, id, label, cpu, mem, opts = {}) {
    return h_flex().id(id).flex_none().h(opts.h ?? 26).px(8).gap(8).items_center().rounded(6).text_size(12.5)
      .child(div().flex_1().min_w(0).truncate().text_color(opts.dim ? t.muted : t.foreground).child(label))
      .child(div().flex_none().w(46).text_right().text_color(t.muted).child(cpu))
      .child(div().flex_none().w(62).text_right().text_color(t.muted).child(mem));
  }

  detail(t) {
    const d = this.data;
    const sec = refreshMs(shared(REFRESH_KEY)) / 1000;
    const head = (text) => h_flex().flex_none().px(8).pt(10).pb(3).text_size(11).font_semibold().text_color(t.dim).child(text);
    const rows = [];
    if (d) {
      rows.push(this.row(t, "rm-herdr", "Herdr", fmtCpu(d.herdr.cpu), fmtMem(d.herdr.rss)));
      rows.push(head(`AI 세션 ${d.ai.count}개`));
      const ai = d.sessions.filter((s) => s.ai);
      if (!ai.length) rows.push(div().px(8).h(24).text_size(12).text_color(t.dim).child("실행 중인 AI 세션이 없습니다"));
      for (const s of ai) rows.push(this.row(t, `rm-s-${s.address}`, s.label, fmtCpu(s.cpu), fmtMem(s.rss)));
      rows.push(div().flex_none().h(1).mx(8).mt(8).bg(t.border));
      rows.push(this.row(t, "rm-other", `기타 터미널 ${d.other.count}개`, fmtCpu(d.other.cpu), fmtMem(d.other.rss), { dim: true, h: 30 }));
    } else {
      rows.push(div().px(8).py(10).text_size(12).text_color(t.dim).child(this.failed ? `${DASH} 사용량을 읽지 못했습니다` : "읽는 중…"));
    }
    return v_flex().size_full().bg(t.popover)
      .child(h_flex().flex_none().h(40).px(14).items_center().justify_between().border_b(1).border_color(t.border)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child("리소스 사용"))
        .child(div().id("rm-close").p(4).rounded(5).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop).on_click((_e, cx) => { try { closeOverlay(safeProps().overlay); } catch {} cx.notify(); }).tooltip("닫기")
          .child(svg("mods/pane/close.svg").size(13))))
      .child(h_flex().flex_none().px(14).py(6).text_size(11).text_color(this.failed ? t.blocked : t.dim)
        .child(this.failed && d ? `읽지 못해 이전 값을 보여 줍니다 · ${sec}초마다 갱신` : `${sec}초마다 갱신 · 설정 창에서 바꾸기`))
      .child(v_flex().id("rm-list").flex_1().min_h(0).px(6).pb(6).overflow_y_scrollbar().children(rows));
  }
}
