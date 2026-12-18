// 계정 패널: 저장소별 GitHub 계정 도구(herdr/gh-account)를 설치하고, 매핑을 보고 바꾸고, 저장소가 어느 계정을 쓰는지 확인한다.
// - 설치: 설치 상태를 보여 주고, 바뀔 것을 먼저 보여 준 뒤 설치·업데이트·원래대로 되돌리기를 한다.
// - 이 저장소는 어느 계정?: 폴더나 owner/repo 하나가 gh, git push, 커밋 신원에 쓸 계정과 접속 시험.
// - 저장소 owner: 모든 스페이스 폴더와 그 탭의 터미널 폴더에서 찾은 저장소를 owner 하나에 한 줄로 묶고, owner 마다 쓸 계정을 고른다(owner/* 규칙).
//   저장소 목록은 접혀 있고 owner 줄을 누르면 펼친다.
// - 기본 계정, gh 에 로그인된 계정과 계정 추가(gh auth login --web), 규칙 목록(순서 바꾸기·지우기·더하기).
// 모든 일은 이 모드에 함께 설치되는 gh-account CLI 로 하고, 이 패널은 토큰을 읽거나 보여 주지 않는다.
// gh 활성 계정은 바꾸지 않는다. 계정 추가만 예외로, gh 가 새 계정을 활성으로 바꾸므로 로그인 직후 원래 계정으로 한 번 되돌린다(CLI 의 login run).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Popover } from "gpui-base";
import { theme, exec, appHome, checking, spaces, panes, window, run, shared, setShared } from "herdr";

const APP = () => `${appHome()}/mods/gh-accounts/gh-account.cjs`;
const CAPP = () => `${appHome()}/mods/gh-accounts/claude-account.cjs`;
const AAPP = () => `${appHome()}/mods/gh-accounts/agent-account.cjs`;
const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const inputIds = new WeakMap();
// 받은함은 창을 누를 때마다 150ms 뒤 키보드를 가져간다. 그 위에 떠 있는 이 창의 입력칸이 키보드를 가진 동안은 이 값으로 알린다(inbox navFocus).
const KB_KEY = "kb.overlay", KB_WHO = "gh-accounts";
const kbHold = (on) => { try { if (on) setShared(KB_KEY, { who: KB_WHO, at: Date.now() }); else if (shared(KB_KEY)?.who === KB_WHO) setShared(KB_KEY, null); } catch {} };
let inputSeq = 0;
const TIMEOUT = 30000, TEST_TIMEOUT = 60000, REFRESH_MS = 60000, LOGIN_POLL_MS = 2000;
const NONE = "-none-";
const INSET_R = 24; // 내용의 오른쪽 여백(px). settings/main.js 의 INSET_R 과 같은 값(스크롤바에 컨트롤이 붙지 않게)
const PATTERN = /^([A-Za-z0-9_-]+)\/(\*|[A-Za-z0-9_.-]+)$/;
const REPO = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/;
const RUNNING = new Set(["starting", "waiting"]);
const DEVICE_URL = "https://github.com/login/device";
const MISSING_HINT = "패널에 함께 설치되는 gh-account.cjs 를 찾지 못했습니다. 이 모드 저장소 폴더에서 sh herdr/install.sh --add gh-accounts 로 다시 설치한 뒤 새로고침하세요.";

// 로그인 셸에서 읽은 PATH. GUI 앱은 PATH 가 짧아 터미널과 다른 gh·node 를 찾을 수 있어 한 번 읽어 모든 호출에 넘긴다.
let shellPath = null;

// gh-account CLI 를 부른다. HERDR_APP_HOME 을 이 Herdr 설정 폴더로 맞춰, 터미널의 gh 래퍼·git 도우미와 같은 매핑 파일을 쓴다.
const cli = (args, timeout = TIMEOUT) => exec("env",
  [`HERDR_APP_HOME=${appHome()}`, ...(shellPath ? [`PATH=${shellPath}`] : []), "node", APP(), ...args], { timeout });
// claude-account CLI(Claude 계정 목록·전환·로그인). 같은 PATH 를 넘기고, 로그인 시작은 이 CLI 가 hc 로 백그라운드 터미널을 연다.
const ccli = (args, timeout = TIMEOUT) => exec("env",
  [`HERDR_APP_HOME=${appHome()}`, ...(shellPath ? [`PATH=${shellPath}`] : []), "node", CAPP(), ...args], { timeout });
// agent-account CLI(Codex 계정·Antigravity 로그인). 첫 인자가 CLI 종류다.
const acli = (kind, args, timeout = TIMEOUT) => exec("env",
  [`HERDR_APP_HOME=${appHome()}`, ...(shellPath ? [`PATH=${shellPath}`] : []), "node", AAPP(), kind, ...args], { timeout });
const missingTool = (r) => r.code !== 0 && /Cannot find module|MODULE_NOT_FOUND/.test(r.stderr || "");
const base = (p) => String(p ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop();
const lines = (r) => [...String(r.stdout || "").split("\n"), ...String(r.stderr || "").split("\n")].map((l) => l.trim()).filter(Boolean);
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

const CL_WIN_NOTE = "Windows에서는 아직 지원하지 않습니다(이슈 #121 후속)";
const isWin = () => window()?.platform === "windows"; // Claude 계정 전환·추가는 macOS·Linux 에서만(반쪽 경로를 내보내지 않는다)

function openUrl(url) {
  const p = window()?.platform;
  if (p === "macos") return exec("open", [url]);
  return exec("xdg-open", [url]);
}
function copyText(text) {
  if (window()?.platform === "macos") return exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", text]);
  return exec("sh", ["-c", 'printf %s "$1" | { xclip -selection clipboard 2>/dev/null || wl-copy; }', "sh", text]);
}

// 볼 폴더: 모든 스페이스(기계 스페이스 빼고)의 폴더와 그 스페이스 탭에 있는 창들의 지금 폴더. 같은 폴더는 한 번만.
// folders 는 "이 저장소는 어느 계정?" 목록에 쓸 스페이스 폴더들이다. 폴더가 같은 스페이스는 하나로 친다.
function scanDirs() {
  const ps = panes() ?? [];
  const folders = [], dirs = [];
  for (const s of (spaces() ?? []).filter((x) => !x.machine)) {
    const tabs = new Set((s.tabs ?? []).map((t) => t.id));
    if (s.folder && !folders.includes(s.folder)) folders.push(s.folder);
    for (const d of [s.folder, ...ps.filter((p) => p.cwd && tabs.has(p.tab)).map((p) => p.cwd)]) if (d && !dirs.includes(d)) dirs.push(d);
  }
  return { folders, dirs };
}

export default class Accounts extends View {
  init(_props, cx) {
    this.data = null;      // list --json: { accounts, map, error }
    this.status = null;    // status --json
    this.owners = [];      // space --json 의 owners: [{ owner, personal, rule, repos }]
    this.folders = [];     // 스페이스 폴더들(같은 폴더는 한 번)
    this.scanError = null;
    this.expanded = new Set(); // 저장소 목록을 펼친 owner(소문자)
    this.defaultAsk = null;    // 기본 계정 바꾸기 확인 카드: { account, uses, keeps }
    this.error = null;
    this.missing = false;
    this.busy = false;
    this.queued = false;
    this.saving = false;
    this.note = null;      // { text, bad }
    this.dd = null;        // 열린 드롭다운 id
    this.newAcct = null;
    this.focusKey = null;
    this.plan = null;      // { kind: "install" | "uninstall", data }
    this.target = null;    // 이 저장소는 어느 계정?: { key, label, repo?, dir? }
    this.result = null;    // check --json
    this.probing = false;
    this.loginAsk = false; // 계정 추가 확인 카드
    this.login = null;     // login status --json (진행 중일 때만)
    this.polling = false;
    this.cl = null;        // Claude 계정: claude-account list 결과 { selected, accounts }
    this.clMissing = false;
    this.clBusy = false;
    this.clAsk = false;    // Claude 계정 추가 이름 입력 카드
    this.clConfirm = null; // { id, label, kind: "logout" | "remove" }
    this.clLogin = null;   // claude-account login status (진행 중일 때만)
    this.clPolling = false;
    this.clInput = this.input("계정 이름(예: 회사, 개인)");
    this.clRuleInput = this.input("폴더 경로 또는 owner/repo");
    this.clRuleAcct = null; // 규칙에 쓸 계정: 계정 id 또는 "default"(기본 계정)
    this.agState("codex");
    this.agState("antigravity");
    this.ruleInput = this.input("owner/* 또는 owner/repo");
    this.targetInput = this.input("폴더 경로 또는 owner/repo");
    if (checking()) return;
    kbHold(false);
    this.load(cx);
    cx.timer.every(REFRESH_MS, (cx) => { if (!this.saving) this.load(cx); });
    cx.timer.every(LOGIN_POLL_MS, (cx) => { this.poll(cx); this.pollClaude(cx); this.pollAgent(cx, "codex"); this.pollAgent(cx, "antigravity"); });
  }

  // 주기 갱신·로그인 폴링이 끝나 다시 그릴 때, 입력 중이던 칸의 포커스가 풀리면 되돌린다.
  soft(cx) {
    const f = this.focusKey;
    cx.notify();
    if (!f) return;
    try { cx.timer.after(30, () => { if (this.focusKey !== f) { try { f.focus(); } catch {} } }); } catch {}
  }

  input(placeholder) {
    const s = InputState.new({ value: "", placeholder });
    inputIds.set(s, ++inputSeq);
    s.on("focus", (_e, cx) => { this.focusKey = s; kbHold(true); cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focusKey === s) { this.focusKey = null; kbHold(false); } cx.notify(); });
    return s;
  }

  async close() { kbHold(false); }

  load(cx) {
    if (this.busy) { this.queued = true; return; }
    this.busy = true;
    this.soft(cx);
    const scan = scanDirs();
    cx.spawn(async (cx) => {
      try {
        if (shellPath === null) {
          const p = await cli(["shell-path"]);
          if (missingTool(p)) { this.missing = true; this.data = null; this.status = null; this.owners = []; this.error = null; return; }
          const v = String(p.stdout || "").trim();
          shellPath = p.code === 0 && v && !v.includes("\n") ? v : "";
        }
        const r = await cli(["list", "--json"]);
        if (missingTool(r)) { this.missing = true; this.data = null; this.status = null; this.owners = []; this.error = null; return; }
        this.missing = false;
        const d = JSON.parse(r.stdout);
        this.status = parse((await cli(["status", "--json"])).stdout);
        const lg = parse((await cli(["login", "status", "--json"])).stdout);
        if (lg && RUNNING.has(lg.state)) { this.login = lg; this.loginAsk = false; }
        let owners = [], scanError = null;
        if (scan.dirs.length) {
          const x = await cli(["space", "--json", ...scan.dirs]);
          const j = parse(x.stdout);
          owners = j?.owners ?? [];
          scanError = j ? j.error : `저장소를 읽지 못했습니다 ${String(x.stderr || "").trim().slice(0, 120)}`;
        }
        this.data = d;
        this.owners = owners;
        this.folders = scan.folders;
        this.scanError = scanError;
        this.error = d.error ?? null;
      } catch (e) { this.error = `불러오기 실패: ${String(e?.message ?? e).slice(0, 180)}`; }
      finally {
        this.busy = false;
        this.soft(cx);
        this.loadClaude(cx);
        this.loadAgent(cx, "codex");
        this.loadAgent(cx, "antigravity");
        if (this.queued) { this.queued = false; this.load(cx); }
      }
    });
  }

  // 무언가 바꾸는 명령을 하나 돌리고, 결과 줄을 보여 준 뒤 다시 읽는다. 한 번에 하나만.
  run(cx, args, { ok = "바꿨습니다.", after } = {}) {
    this.dd = null;
    if (this.saving) return;
    this.saving = true;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await cli(args);
        const text = lines(r).join(" · ").slice(0, 600);
        this.note = { text: text || (r.code === 0 ? ok : `실패했습니다(코드 ${r.code}).`), bad: r.code !== 0 || /주의:/.test(text) };
        if (after) after(r);
      } catch (e) { this.note = { text: `실행하지 못했습니다: ${String(e?.message ?? e).slice(0, 180)}`, bad: true }; }
      finally { this.saving = false; cx.notify(); this.load(cx); }
    });
  }
  change(cx, args) { this.run(cx, args); }

  // ---- 설치 ----

  // 바뀔 것을 먼저 읽어 확인 카드로 보여 준다. 실제 설치·되돌리기는 카드의 단추로만 한다.
  askPlan(cx, kind) {
    if (this.saving) return;
    this.saving = true;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await cli([kind, "--dry-run", "--json"]);
        const data = parse(r.stdout);
        if (!data) this.note = { text: `바뀔 것을 읽지 못했습니다. ${lines(r).join(" · ").slice(0, 300)}`, bad: true };
        else this.plan = { kind, data };
      } catch (e) { this.note = { text: `바뀔 것을 읽지 못했습니다: ${String(e?.message ?? e).slice(0, 180)}`, bad: true }; }
      finally { this.saving = false; cx.notify(); }
    });
  }

  doPlan(cx) {
    const p = this.plan;
    if (!p || (p.kind === "install" && (p.data.blocked?.length || p.data.supported === false))) return;
    this.plan = null;
    this.run(cx, [p.kind], { ok: p.kind === "install" ? "설치했습니다." : "원래대로 되돌렸습니다.", after: () => { this.result = null; } });
  }

  installBlock(t) {
    const s = this.status;
    const out = [];
    if (!s) {
      out.push(div().px(8).text_size(11.5).text_color(t.blocked).child("설치 상태를 읽지 못했습니다."));
      return out;
    }
    const issues = [];
    if (s.installed) {
      if (!s.filesOk) issues.push("설치한 파일 일부가 없거나 바뀌었습니다. 업데이트하세요.");
      if (s.appCurrent === false) issues.push("설치된 도구가 이 패널과 버전이 다릅니다. 업데이트하세요.");
      if (!s.block) issues.push("git 전역 설정에 gh-account 블록이 없습니다. 업데이트하세요.");
      if (!s.wrapperFirst) issues.push(`터미널의 gh 명령은 매핑을 따르지 않습니다(${s.inPath ? `${s.firstGh} 의 gh 가 먼저 찾힘` : `${s.binDir} 가 PATH 에 없음`}). 셸 설정에 export PATH="${s.binDir}:$PATH" 를 더하세요. git push 와 커밋 신원은 따릅니다.`);
    }
    if (!s.identity) issues.push(`git ${s.git || "(버전 모름)"} 은(는) 커밋 신원을 바꿀 수 없습니다(2.36 이상 필요). 인증은 됩니다.`);
    if (s.map && !s.map.ok) issues.push(`매핑 파일이 깨져 있습니다: ${s.map.error}`);
    const ok = s.installed && !issues.length;
    out.push(h_flex().px(8).h(24).gap(7).items_center().text_size(12.5)
      .child(div().flex_none().size(7).rounded(4).bg(!s.installed ? t.dim : ok ? t.working : t.idle ?? t.blocked))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground)
        .child(s.installed ? `설치됨 · ${s.binDir}` : "설치 안 됨 · 규칙을 정해도 gh·git 이 쓰지 않습니다")));
    for (const i of issues) out.push(div().px(8).pl(22).text_size(11).text_color(t.idle ?? t.blocked).child(i));
    if (this.plan) out.push(this.planCard(t));
    else {
      out.push(h_flex().px(8).pt(4).pb(4).gap(6)
        .child(this.button(t, "inst-install", s.installed ? (ok ? "다시 설치…" : "업데이트…") : "설치…", (cx) => this.askPlan(cx, "install"), { primary: !ok }))
        .when(s.installed || s.block, (el) => el.child(this.button(t, "inst-uninstall", "원래대로 되돌리기…", (cx) => this.askPlan(cx, "uninstall")))));
    }
    return out;
  }

  planCard(t) {
    const p = this.plan, d = p.data;
    const install = p.kind === "install";
    const stop = install && (d.blocked?.length || d.supported === false);
    return v_flex().mx(8).my(4).p(8).gap(4).rounded(8).border(1).border_color(stop ? t.blocked : t.accent).bg(t.background)
      .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(install ? "설치하면 이렇게 바뀝니다" : "되돌리면 이렇게 바뀝니다"))
      .children((d.lines ?? []).map((l) => div().text_size(11).text_color(/^\s*(주의|다른 파일)/.test(l) || /멈춤/.test(l) ? t.blocked : t.muted).child(l)))
      .when(Boolean(stop), (el) => el.child(div().text_size(11).text_color(t.blocked)
        .child(d.supported === false ? "이 OS 는 아직 지원하지 않습니다." : "이 도구가 만들지 않은 파일이 있어 설치할 수 없습니다. 그 파일을 옮긴 뒤 다시 여세요.")))
      .when(!install, (el) => el.child(div().text_size(11).text_color(t.muted).child("되돌린 뒤에는 모든 저장소가 설치 전처럼 gh 활성 계정과 원래 자격 증명을 씁니다.")))
      .child(h_flex().pt(4).gap(6)
        .child(this.button(t, "plan-go", install ? "설치하기" : "되돌리기", (cx) => this.doPlan(cx), { primary: true, disabled: Boolean(stop) }))
        .child(this.button(t, "plan-cancel", "취소", (cx) => { this.plan = null; cx.notify(); })));
  }

  // ---- 이 저장소는 어느 계정? ----

  targetItems() {
    const items = this.folders.map((f) => ({ value: `dir:${f}`, label: `${base(f) || f} (스페이스 폴더)`, dir: f }));
    for (const o of this.owners) for (const r of o.repos) {
      const key = r.dir ? `dir:${r.dir}` : `repo:${r.repo}`;
      if (!items.some((i) => i.value === key)) items.push({ value: key, label: r.repo, hint: r.dir ? base(r.dir) : "", ...(r.dir ? { dir: r.dir } : { repo: r.repo }) });
    }
    return items;
  }

  pickTarget(cx, it) {
    this.target = { key: it.value, label: it.label, dir: it.dir, repo: it.repo };
    this.result = null;
    this.probe(cx, false);
  }

  typedTarget(cx) {
    const v = this.targetInput.value().trim();
    if (!v) { this.note = { text: "폴더 경로나 owner/repo 를 적으세요.", bad: true }; cx.notify(); return; }
    const repo = REPO.test(v) && !/^[.~]/.test(v);
    this.target = { key: `typed:${v}`, label: v, ...(repo ? { repo: v } : { dir: v }) };
    this.result = null;
    this.probe(cx, false);
  }

  probe(cx, test) {
    const tg = this.target;
    if (!tg || this.probing) return;
    this.probing = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const args = ["check", ...(tg.repo ? ["-R", tg.repo] : [tg.dir]), "--json", ...(test ? ["--test"] : [])];
        const r = await cli(args, test ? TEST_TIMEOUT : TIMEOUT);
        const c = parse(r.stdout);
        if (this.target !== tg) return;
        this.result = c ?? { failed: lines(r).join(" · ").slice(0, 300) || `확인하지 못했습니다(코드 ${r.code}).` };
      } catch (e) { if (this.target === tg) this.result = { failed: `확인하지 못했습니다: ${String(e?.message ?? e).slice(0, 180)}` }; }
      finally { this.probing = false; cx.notify(); }
    });
  }

  fact(t, label, value, sub) {
    return h_flex().px(8).pl(16).gap(8).items_start().text_size(11.5)
      .child(div().w(64).flex_none().text_color(t.dim).child(label))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_color(t.foreground).child(value))
        .when(Boolean(sub), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(sub))));
  }

  resultBlock(t) {
    const c = this.result;
    if (!c) return [];
    if (c.failed) return [div().px(8).pl(16).text_size(11.5).text_color(t.blocked).child(c.failed)];
    const out = [];
    if (!c.repo) out.push(div().px(8).pl(16).text_size(11.5).text_color(t.dim).child("github.com 원격을 찾지 못했습니다. 이 폴더의 gh·git 은 원래 계정을 씁니다."));
    else {
      out.push(div().px(8).pl(16).pt(2).text_size(12).font_semibold().text_color(t.foreground).child(c.repo));
      out.push(this.fact(t, "매핑", c.account ?? "없음", c.account ? (c.by === "rule" ? `규칙 ${c.match}` : "기본 계정") : "규칙도 기본 계정도 없음"));
      const gh = c.gh ?? {};
      out.push(this.fact(t, "gh 명령", gh.account ?? "(활성 계정 없음)", gh.how === "mapped" ? "매핑 계정" : gh.how === "path" ? "래퍼가 쓰이지 않아 gh 활성 계정" : "gh 활성 계정"));
      const push = c.push ?? {};
      out.push(this.fact(t, "git push", push.how === "ssh" ? "SSH 키" : push.how === "prior" ? "원래 자격 증명" : push.account,
        push.how === "ssh" ? "SSH 원격은 이 도구가 인증하지 않습니다" : push.how === "prior" ? "키체인 등 설치 전과 같은 방법" : "매핑 계정 토큰"));
      const id = c.identity;
      out.push(this.fact(t, "커밋 신원", !id || id.how === "none" ? "정해지지 않음" : `${id.name ?? "?"} <${id.email ?? "?"}>`,
        !id || id.how === "none" ? "" : id.how === "mapped" ? `${id.account ? `${id.account} 계정` : "매핑 계정"}의 신원` : id.how === "env" ? "환경 변수" : `직접 정한 값${id.origin ? ` · ${id.origin}` : ""}`));
    }
    for (const w of c.warn ?? []) out.push(div().px(8).pl(16).text_size(11).text_color(t.blocked).child(`주의: ${w}`));
    if (c.test) {
      const x = c.test;
      const access = { admin: "관리자", push: "push 가능", pull: "읽기만", none: "권한 없음", notfound: "저장소를 찾지 못함(권한 없음)", error: "권한을 읽지 못함" }[x.access] ?? "";
      out.push(div().px(8).pl(16).pt(2).text_size(11.5).text_color(x.ok ? t.working : t.blocked)
        .child(`접속 시험 ${x.ok ? "성공" : "실패"}${x.login ? ` · ${x.login} 계정으로 접속` : ""}${access ? ` · ${access}` : ""}${x.message ? ` · ${x.message}` : ""}`));
    }
    if (c.repo) out.push(h_flex().px(8).pl(16).pt(4).pb(2)
      .child(this.button(t, "chk-test", this.probing ? "시험 중…" : "접속 시험", (cx) => this.probe(cx, true), { disabled: this.probing || !c.gh?.account })));
    return out;
  }

  // ---- 계정 추가 ----

  startLogin(cx) {
    if (this.saving) return;
    this.loginAsk = false;
    this.saving = true;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await cli(["login", "start", "--json"]);
        const j = parse(r.stdout);
        if (j?.ok) this.login = j.login ?? { state: "starting" };
        else this.note = { text: j?.message ?? (lines(r).join(" · ").slice(0, 300) || "계정 추가를 시작하지 못했습니다."), bad: true };
      } catch (e) { this.note = { text: `계정 추가를 시작하지 못했습니다: ${String(e?.message ?? e).slice(0, 180)}`, bad: true }; }
      finally { this.saving = false; cx.notify(); }
    });
  }

  poll(cx) {
    if (!this.login || !RUNNING.has(this.login.state) || this.polling) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        const j = parse((await cli(["login", "status", "--json"])).stdout);
        if (!j) return;
        if (RUNNING.has(j.state)) { this.login = j; return; }
        this.login = null;
        if (j.state === "done") {
          const kept = j.prev ? ` gh 활성 계정은 ${j.prev} 그대로입니다.` : "";
          this.note = j.restored === false ? { text: `${j.added ?? "새"} 계정을 더했습니다. ${j.message ?? ""}`, bad: true }
            : { text: `${j.added ?? "새"} 계정을 더했습니다.${kept}`, bad: false };
        } else this.note = { text: j.message ?? "계정 추가가 끝나지 않았습니다.", bad: j.state !== "cancelled" };
        this.load(cx);
      } catch { /* 다음에 다시 읽는다 */ }
      finally { this.polling = false; this.soft(cx); }
    });
  }

  cancelLogin(cx) { this.run(cx, ["login", "cancel"], { ok: "계정 추가를 그만두는 중입니다." }); }

  loginBlock(t) {
    const out = [];
    const prev = (this.data?.accounts ?? []).find((a) => a.active)?.login;
    if (this.login) {
      const l = this.login;
      const url = l.url || DEVICE_URL;
      const card = v_flex().mx(8).my(4).p(8).gap(6).rounded(8).border(1).border_color(t.accent).bg(t.background)
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("계정 추가 중"));
      if (!l.code) card.child(div().text_size(11.5).text_color(t.dim).child("gh 를 시작하는 중입니다…"));
      else {
        card.child(div().text_size(11.5).text_color(t.muted).child("1. 일회용 코드를 복사합니다. 2. 브라우저 열기를 눌러 GitHub 에 더할 계정으로 로그인하고 코드를 넣습니다. 3. 승인하면 여기가 저절로 끝납니다."))
          .child(h_flex().gap(8).items_center()
            .child(div().text_size(20).font_semibold().text_color(t.foreground).child(l.code))
            .child(this.button(t, "login-copy", "코드 복사", (cx) => { copyText(l.code); this.note = { text: "코드를 복사했습니다.", bad: false }; cx.notify(); })))
          .child(div().text_size(11).text_color(t.dim).child(url));
      }
      card.child(h_flex().gap(6)
        .child(this.button(t, "login-open", "브라우저 열기", () => { openUrl(url); }, { primary: true, disabled: !l.code }))
        .child(this.button(t, "login-cancel", "그만두기", (cx) => this.cancelLogin(cx))));
      out.push(card);
    } else if (this.loginAsk) {
      out.push(v_flex().mx(8).my(4).p(8).gap(4).rounded(8).border(1).border_color(t.idle ?? t.accent).bg(t.background)
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("계정 추가"))
        .child(div().text_size(11).text_color(t.muted).child("브라우저로 GitHub 에 로그인해 gh 에 계정을 더합니다. 토큰은 gh 가 보관하고 이 패널은 보지 않습니다."))
        .child(div().text_size(11).text_color(t.muted).child(`gh 는 로그인이 끝나면 새 계정을 활성 계정으로 바꿉니다. 이 패널은 그 직후 원래 활성 계정${prev ? `(${prev})` : ""}으로 한 번 되돌립니다.`))
        .child(div().text_size(11).text_color(t.blocked).child("다른 세션이 gh 명령이나 git push 를 하는 중이면 누르지 마세요. 되돌리기 전 잠깐 동안 그 세션들이 새 계정을 쓸 수 있습니다."))
        .child(h_flex().pt(4).gap(6)
          .child(this.button(t, "login-go", "시작", (cx) => this.startLogin(cx), { primary: true }))
          .child(this.button(t, "login-no", "취소", (cx) => { this.loginAsk = false; cx.notify(); }))));
    }
    return out;
  }

  // ---- Claude 계정 ----

  // 목록을 읽고, 로그인 여부를 모르거나 오래된 계정은 하나씩 확인한다(claude auth status 는 느려서 렌더가 아니라 여기서만).
  loadClaude(cx) {
    if (this.clBusy || checking()) return;
    this.clBusy = true;
    cx.spawn(async (cx) => {
      try {
        let r = await ccli(["list"]);
        if (missingTool(r)) { this.clMissing = true; this.cl = null; return; }
        this.clMissing = false;
        let d = parse(r.stdout);
        if (!d) return;
        this.cl = d;
        this.soft(cx);
        const stale = d.accounts.filter((a) => !a.status || !a.status.fresh);
        for (const a of stale) await ccli(["status", ...(a.id ? ["--id", a.id] : [])], 60000);
        if (stale.length) {
          r = await ccli(["list"]);
          d = parse(r.stdout);
          if (d) this.cl = d;
        }
        const lg = parse((await ccli(["login", "status"])).stdout);
        this.clLogin = lg && RUNNING.has(lg.state) ? lg : null;
        if (this.clLogin) this.clAsk = false;
      } catch { /* 다음 새로고침에 다시 읽는다 */ }
      finally { this.clBusy = false; this.soft(cx); }
    });
  }

  // 바꾸는 명령 하나. 끝나면 note 를 보여 주고 목록을 다시 읽는다.
  claudeRun(cx, args, { ok, timeout, after } = {}) {
    this.dd = null;
    if (this.saving) return;
    this.saving = true;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await ccli(args, timeout);
        const j = parse(r.stdout);
        if (r.code === 0 && j?.ok !== false) this.note = { text: ok ?? "바꿨습니다.", bad: false };
        else this.note = { text: j?.message ?? (lines(r).join(" · ").slice(0, 300) || `실패했습니다(코드 ${r.code}).`), bad: true };
        if (after) await after(r, j);
      } catch (e) { this.note = { text: `실행하지 못했습니다: ${String(e?.message ?? e).slice(0, 180)}`, bad: true }; }
      finally { this.saving = false; cx.notify(); this.loadClaude(cx); }
    });
  }

  selectClaude(cx, id) {
    if (id && isWin()) { this.note = { text: CL_WIN_NOTE, bad: true }; cx.notify(); return; }
    const ok = "새로 여는 세션부터 이 계정을 씁니다. 지금 돌고 있는 세션은 그대로입니다.";
    // 아직 로그인이 안 된 계정이면 고르는 것은 되지만 새 세션이 로그인 화면에서 멈출 수 있으니 바로 알린다.
    this.claudeRun(cx, ["select", ...(id ? ["--id", id] : [])], { ok, after: (_r, j) => { if (j?.ok && j.warning) this.note = { text: `${ok} ${j.warning}`, bad: true }; } });
  }

  // ---- Claude 계정 규칙(#206): 폴더·저장소마다 새 세션이 쓸 계정. 맞는 규칙이 없으면 위의 "새 세션에 사용" 계정을 쓴다 ----
  // 폴더 경로(/, ~ 또는 드라이브 글자로 시작)면 --path, 아니면 owner 나 owner/repo 로 보고 --repo.
  clRuleTarget(text) {
    const v = String(text ?? "").trim();
    if (!v) return null;
    return /^([/~\\]|[A-Za-z]:[\\/])/.test(v) ? ["--path", v] : ["--repo", v];
  }

  clRuleSet(cx, target, account) {
    if (account !== "default" && isWin()) { this.note = { text: CL_WIN_NOTE, bad: true }; cx.notify(); return; }
    this.claudeRun(cx, ["rule", "add", ...target, "--account", account], { ok: "규칙을 저장했습니다. 새로 여는 세션부터 적용됩니다." });
  }

  addClaudeRule(cx) {
    const target = this.clRuleTarget(this.clRuleInput.value());
    if (!target) { this.note = { text: "폴더 경로나 owner/repo 를 적으세요.", bad: true }; cx.notify(); return; }
    if (!this.clRuleAcct) { this.note = { text: "쓸 계정을 고르세요.", bad: true }; cx.notify(); return; }
    this.clRuleInput.set_value("");
    this.clRuleSet(cx, target, this.clRuleAcct);
  }

  claudeRuleItems() {
    return (this.cl?.accounts ?? []).map((a) => ({ value: a.id ?? "default", label: a.id ? a.label : "기본 계정" }));
  }

  claudeRuleRow(t, r, i) {
    const target = r.path !== undefined ? ["--path", r.path] : ["--repo", r.repo];
    const items = this.claudeRuleItems();
    if (!items.some((it) => it.value === r.account)) items.push({ value: r.account, label: r.account, hint: "목록에 없음" });
    return h_flex().id(`cl-rule-${i}`).flex_none().px(8).h(32).gap(4).items_center().rounded(6).hover((s) => s.bg(t.hover))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(r.path !== undefined ? "폴더" : "저장소"))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(r.path ?? r.repo))
      .child(this.dropdown(t, `cl-rule-acct-${i}`, { items, value: r.account, w: 120, onPick: (v, cx) => this.clRuleSet(cx, target, v) }))
      .child(this.iconButton(t, `cl-rule-del-${i}`, "✕", "규칙 지우기", (cx) => this.claudeRun(cx, ["rule", "remove", ...target], { ok: "규칙을 지웠습니다." })));
  }

  claudeRulesBlock(t) {
    const out = [];
    const rules = this.cl?.rules ?? [];
    out.push(this.heading(t, "Claude 계정 규칙", false, "폴더나 저장소마다 새 세션이 쓸 계정을 정합니다. 폴더 규칙(더 깊은 폴더가 먼저)이 저장소 규칙(owner/repo가 owner보다 먼저)보다 먼저 맞고, 맞는 규칙이 없으면 위의 '새 세션에 사용' 계정을 씁니다."));
    out.push(div().px(8).text_size(11).text_color(t.dim).child("이 폴더나 저장소에서 여는 새 세션은 고른 계정으로 엽니다. 맞는 규칙이 없으면 위의 '새 세션에 사용' 계정을 씁니다."));
    if (!rules.length) out.push(div().px(8).text_size(12).text_color(t.dim).child("규칙이 없습니다."));
    rules.forEach((r, i) => out.push(this.claudeRuleRow(t, r, i)));
    out.push(h_flex().px(8).pt(6).pb(10).gap(6).items_center()
      .child(div().flex_1().min_w(0).child(this.textInput(t, this.clRuleInput)))
      .child(this.dropdown(t, "cl-rule-new-acct", { items: this.claudeRuleItems(), value: this.clRuleAcct, placeholder: "계정", w: 110,
        onPick: (v, cx) => { this.clRuleAcct = v; cx.notify(); } }))
      .child(this.button(t, "cl-rule-add", "추가", (cx) => this.addClaudeRule(cx), { primary: true })));
    return out;
  }

  // 이름을 받아 계정 폴더를 만들고 바로 로그인 터미널을 연다. 로그인을 시작하지 못해도 계정은 목록에 남아 "로그인" 단추로 다시 시도할 수 있다.
  addClaude(cx) {
    if (isWin()) { this.note = { text: CL_WIN_NOTE, bad: true }; cx.notify(); return; }
    const label = this.clInput.value().trim();
    if (!label) { this.note = { text: "계정 이름을 적으세요.", bad: true }; cx.notify(); return; }
    this.claudeRun(cx, ["add", "--label", label], {
      ok: "계정을 더했습니다.",
      after: async (_r, j) => {
        if (!j?.ok) return;
        this.clInput.set_value("");
        this.clAsk = false;
        await this.startClaudeLogin(j.id, `${j.label} 계정을 더했습니다.`);
      },
    });
  }

  async startClaudeLogin(id, prefix = "") {
    const r = await ccli(["login", "start", "--id", id]);
    const j = parse(r.stdout);
    if (j?.ok) { this.clLogin = j.login; this.note = { text: `${prefix} 로그인 주소를 기다리는 중입니다.`.trim(), bad: false }; }
    else this.note = { text: `${prefix} ${j?.message ?? "로그인을 시작하지 못했습니다."} 목록의 로그인 단추로 다시 시도하세요.`.trim(), bad: true };
  }

  pollClaude(cx) {
    if (!this.clLogin || !RUNNING.has(this.clLogin.state) || this.clPolling) return;
    this.clPolling = true;
    cx.spawn(async (cx) => {
      try {
        const j = parse((await ccli(["login", "status"])).stdout);
        if (!j) return;
        if (RUNNING.has(j.state)) { this.clLogin = j; return; }
        this.clLogin = null;
        const who = j.label ? `${j.label} ` : "";
        if (j.state === "done") this.note = { text: j.duplicate ? `${who}로그인에 성공했습니다. 주의: ${j.message}` : `${who}로그인에 성공했습니다.`, bad: Boolean(j.duplicate) };
        else if (j.state === "cancelled") this.note = { text: j.message ?? "로그인을 그만뒀습니다.", bad: false };
        else this.note = { text: `${who}로그인에 실패했습니다. ${j.message ?? ""}`.trim(), bad: true };
        this.loadClaude(cx);
      } catch { /* 다음에 다시 읽는다 */ }
      finally { this.clPolling = false; this.soft(cx); }
    });
  }

  usageText(u) { return u && u.length ? u.map((x) => `${x.label} ${x.percent}%`).join(" · ") : ""; }

  claudeRow(t, a, canAct) {
    const on = a.selected;
    const known = a.status && a.status.loggedIn !== null && a.status.loggedIn !== undefined;
    const state = !a.status ? "확인 중…" : a.status.loggedIn === true ? `로그인됨${a.status.authMethod ? ` · ${a.status.authMethod}` : ""}` : known ? "로그인 안 됨" : "확인하지 못함";
    const stateColor = a.status?.loggedIn === true ? t.muted : a.status?.loggedIn === false ? t.blocked : t.dim;
    const key = a.id ?? "default";
    const usage = this.usageText(a.usage);
    const running = Boolean(this.clLogin && RUNNING.has(this.clLogin.state));
    return v_flex().flex_none().px(8).py(4).gap(3).rounded(6)
      .child(h_flex().id(`cl-pick-${key}`).gap(8).items_center().cursor_pointer()
        .on_click((_e, cx) => { if (!on && !this.saving && !(a.id && isWin())) this.selectClaude(cx, a.id); })
        .child(div().flex_none().size(14).rounded(7).border(1).border_color(on ? t.accent : t.input).flex().items_center().justify_center()
          .when(on, (e) => e.child(div().size(8).rounded(4).bg(t.accent))))
        .child(h_flex().flex_1().min_w(0).gap(6).items_center()
          .child(div().flex_none().text_size(12.5).text_color(t.foreground).child(a.label))
          .when(typeof a.email === "string" && Boolean(a.email), (e) => e.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(a.email))))
        .when(on, (e) => e.child(div().flex_none().text_size(11).text_color(t.accent).child("새 세션에 사용")))
        .child(div().flex_none().text_size(11).text_color(stateColor).child(state)))
      .when(Boolean(a.id) || Boolean(usage), (el) => el.child(h_flex().pl(22).gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(usage ? `사용량 ${usage}` : a.id ? `폴더 ${a.folder}` : ""))
        .when(Boolean(a.id), (e) => e
          .when(a.status?.loggedIn !== true, (x) => x.child(this.button(t, `cl-login-${key}`, "로그인", (cx) => this.claudeRun(cx, ["login", "start", "--id", a.id], {
            ok: "로그인 주소를 기다리는 중입니다.",
            after: async (_r, j) => { if (j?.ok) this.clLogin = j.login; },
          }), { disabled: !canAct || running || isWin() })))
          .when(a.status?.loggedIn === true, (x) => x.child(this.button(t, `cl-logout-${key}`, "로그아웃", (cx) => { this.clConfirm = { id: a.id, label: a.label, kind: "logout" }; cx.notify(); }, { disabled: !canAct })))
          .child(this.button(t, `cl-remove-${key}`, "목록에서 빼기", (cx) => { this.clConfirm = { id: a.id, label: a.label, kind: "remove" }; cx.notify(); }, { disabled: !canAct })))));
  }

  claudeConfirmCard(t) {
    const c = this.clConfirm;
    const logout = c.kind === "logout";
    return v_flex().mx(8).my(4).p(8).gap(4).rounded(8).border(1).border_color(t.accent).bg(t.background)
      .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(logout ? `${c.label} 계정을 로그아웃할까요?` : `${c.label} 계정을 목록에서 뺄까요?`))
      .child(div().text_size(11).text_color(t.muted).child(logout
        ? "이 계정 폴더의 로그인만 지웁니다. 기본 계정과 다른 계정에는 영향이 없고, 지금 돌고 있는 세션도 그대로입니다."
        : "목록에서만 빼고 계정 폴더는 디스크에 그대로 둡니다. 새로 여는 세션이 기본 계정을 쓰게 될 수 있습니다."))
      .child(h_flex().pt(4).gap(6)
        .child(this.button(t, "cl-confirm-go", logout ? "로그아웃" : "빼기", (cx) => {
          this.clConfirm = null;
          this.claudeRun(cx, [c.kind, "--id", c.id], { ok: logout ? `${c.label} 계정에서 로그아웃했습니다.` : `${c.label} 계정을 목록에서 뺐습니다. 폴더는 그대로 있습니다.` });
        }, { primary: true }))
        .child(this.button(t, "cl-confirm-no", "취소", (cx) => { this.clConfirm = null; cx.notify(); })));
  }

  claudeLoginCard(t) {
    const l = this.clLogin;
    const mac = window()?.platform === "macos";
    const card = v_flex().mx(8).my(4).p(8).gap(6).rounded(8).border(1).border_color(t.accent).bg(t.background)
      .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(`${l.label ?? "Claude"} 계정 로그인 중`));
    if (!l.url) card.child(div().text_size(11.5).text_color(t.dim).child("로그인 주소를 기다리는 중입니다…"));
    else {
      card.child(div().text_size(11.5).text_color(t.muted).child(`1. 주소 복사를 누릅니다. 2. 시크릿 창(${mac ? "Cmd+Shift+N" : "Ctrl+Shift+N"})에서 열기: 새 시크릿 창에 붙여 넣고, 더할 Claude 계정으로 로그인합니다. 3. 승인하면 여기가 저절로 끝납니다.`))
        .child(div().text_size(11).text_color(t.dim).max_h(48).overflow_hidden().child(l.url))
        .child(this.button(t, "cl-login-copy", "주소 복사", (cx) => { copyText(l.url); this.note = { text: "주소를 복사했습니다. 시크릿 창에 붙여 넣으세요.", bad: false }; cx.notify(); }, { primary: true }));
    }
    card.child(h_flex().gap(6).child(this.button(t, "cl-login-cancel", "그만두기", (cx) => this.claudeRun(cx, ["login", "cancel"], { ok: "로그인을 그만두는 중입니다.", after: () => { this.clLogin = null; } }))));
    return card;
  }

  claudeBlock(t) {
    const out = [];
    const canAct = Boolean(this.cl);
    out.push(this.heading(t, "Claude 계정", false, "새로 여는 세션이 쓸 Claude 계정을 고릅니다. 지금 돌고 있는 세션은 그대로이고, 새로 여는 세션부터 적용됩니다. 한도가 차도 저절로 바꾸지 않습니다.",
      this.button(t, "cl-add", this.clLogin ? "로그인 중…" : this.clAsk ? "추가 중…" : "계정 추가…", (cx) => this.openClaudeAdd(cx), { disabled: !canAct || this.clAsk || Boolean(this.clLogin) || isWin() })));
    if (isWin()) out.push(div().px(8).text_size(11.5).text_color(t.idle ?? t.dim).child(CL_WIN_NOTE));
    if (this.clMissing) { out.push(div().px(8).text_size(11.5).text_color(t.idle ?? t.dim).child(MISSING_HINT.replace("gh-account.cjs", "claude-account.cjs"))); return out; }
    if (!this.cl) { out.push(div().px(8).text_size(11.5).text_color(t.dim).child("불러오는 중…")); return out; }
    // 진행 중인 카드(확인·로그인·이름 입력)는 제목 바로 아래에 둔다. 계정 줄 뒤(목록 맨 끝)에 두면 스크롤 밖으로 밀려 눌러도 아무것도 안 뜬 것처럼 보인다(#126).
    if (this.clConfirm) out.push(this.claudeConfirmCard(t));
    if (this.clLogin) out.push(this.claudeLoginCard(t));
    else if (this.clAsk) {
      out.push(v_flex().mx(8).my(4).p(8).gap(6).rounded(8).border(1).border_color(t.idle ?? t.accent).bg(t.background)
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("Claude 계정 추가"))
        .child(div().text_size(11).text_color(t.muted).child("계정 이름을 적고 시작을 누르면 이 계정 전용 폴더를 만들고 로그인 주소를 보여 줍니다. 설정·스킬·훅은 기본 계정과 같은 것을 씁니다. 토큰은 Claude 가 보관하고 이 패널은 보지 않습니다. 같은 계정으로 또 로그인하지 않았는지 확인하려고 계정 ID를 읽어 해시로만 비교합니다. 저장하거나 보여 주지 않습니다."))
        .child(this.textInput(t, this.clInput))
        .child(h_flex().pt(2).gap(6)
          .child(this.button(t, "cl-add-go", "시작", (cx) => this.addClaude(cx), { primary: true }))
          .child(this.button(t, "cl-add-no", "취소", (cx) => { this.clAsk = false; cx.notify(); }))));
    }
    for (const a of this.cl.accounts) out.push(this.claudeRow(t, a, canAct));
    out.push(...this.claudeRulesBlock(t));
    return out;
  }

  // 계정 추가… 를 누르면 이름 칸을 열고(제목 바로 아래에 그려진다) 그 칸에 글자 입력을 맞춘다.
  openClaudeAdd(cx) {
    this.clAsk = true;
    cx.notify();
    try { cx.timer.after(50, () => { try { this.clInput.focus(); } catch {} }); } catch {}
  }

  // ---- Codex 계정·Antigravity 로그인(agent-account CLI). Claude 계정과 같은 모양이고, 상태는 this.ag[kind] 에 둔다 ----

  agState(kind) {
    this.ag ??= {};
    return (this.ag[kind] ??= { list: null, missing: false, busy: false, ask: false, confirm: null, login: null, polling: false,
      input: this.input("계정 이름(예: 회사, 개인)"), ruleInput: this.input("폴더 경로 또는 owner/repo"), ruleAcct: null });
  }

  // 목록을 읽고, 로그인 여부를 모르거나 오래된 계정은 하나씩 확인한다(codex login status·agy login --status 는 느려서 렌더가 아니라 여기서만).
  loadAgent(cx, kind) {
    const s = this.agState(kind);
    if (s.busy || checking()) return;
    s.busy = true;
    cx.spawn(async (cx) => {
      try {
        let r = await acli(kind, ["list"]);
        if (missingTool(r)) { s.missing = true; s.list = null; return; }
        s.missing = false;
        let d = parse(r.stdout);
        if (!d) return;
        s.list = d;
        this.soft(cx);
        const stale = d.accounts.filter((a) => !a.status || !a.status.fresh);
        for (const a of stale) await acli(kind, ["status", ...(a.id ? ["--id", a.id] : [])], 60000);
        if (stale.length) {
          r = await acli(kind, ["list"]);
          d = parse(r.stdout);
          if (d) s.list = d;
        }
        const lg = parse((await acli(kind, ["login", "status"])).stdout);
        s.login = lg && RUNNING.has(lg.state) ? lg : null;
        if (s.login) s.ask = false;
      } catch { /* 다음 새로고침에 다시 읽는다 */ }
      finally { s.busy = false; this.soft(cx); }
    });
  }

  // 바꾸는 명령 하나. 끝나면 note 를 보여 주고 목록을 다시 읽는다.
  agentRun(cx, kind, args, { ok, timeout, after } = {}) {
    this.dd = null;
    if (this.saving) return;
    this.saving = true;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await acli(kind, args, timeout);
        const j = parse(r.stdout);
        if (r.code === 0 && j?.ok !== false) this.note = { text: ok ?? "바꿨습니다.", bad: false };
        else this.note = { text: j?.message ?? (lines(r).join(" · ").slice(0, 300) || `실패했습니다(코드 ${r.code}).`), bad: true };
        if (after) await after(r, j);
      } catch (e) { this.note = { text: `실행하지 못했습니다: ${String(e?.message ?? e).slice(0, 180)}`, bad: true }; }
      finally { this.saving = false; cx.notify(); this.loadAgent(cx, kind); }
    });
  }

  // 로그인 터미널(백그라운드 hc 터미널)을 앞에 띄운다. 기기 코드·붙여 넣을 코드·오류를 볼 때 쓴다.
  showTerminal(addr) { if (addr) { try { run("terminal.peek", { terminal: addr }); } catch {} } }

  startAgentLogin(cx, kind, id, prefix = "", extra = []) {
    const s = this.agState(kind);
    return (async () => {
      const r = await acli(kind, ["login", "start", ...(id ? ["--id", id] : []), ...extra], 60000);
      const j = parse(r.stdout);
      if (j?.ok) {
        s.login = j.login;
        const browser = kind === "antigravity" && !extra.includes("--device");
        this.note = { text: `${prefix} ${browser ? "열린 브라우저에서 Google 로그인을 끝내세요." : "로그인 주소를 기다리는 중입니다."}`.trim(), bad: false };
      } else this.note = { text: `${prefix} ${j?.message ?? "로그인을 시작하지 못했습니다."} 로그인 단추로 다시 시도하세요.`.trim(), bad: true };
      this.soft(cx);
    })();
  }

  pollAgent(cx, kind) {
    const s = this.ag?.[kind];
    if (!s || !s.login || !RUNNING.has(s.login.state) || s.polling) return;
    s.polling = true;
    cx.spawn(async (cx) => {
      try {
        const j = parse((await acli(kind, ["login", "status"])).stdout);
        if (!j) return;
        if (RUNNING.has(j.state)) { s.login = j; return; }
        s.login = null;
        const who = j.label ? `${j.label} ` : "";
        if (j.state === "done") this.note = { text: `${who}로그인에 성공했습니다.`, bad: false };
        else if (j.state === "cancelled") this.note = { text: j.message ?? "로그인을 그만뒀습니다.", bad: false };
        else this.note = { text: `${who}로그인에 실패했습니다. ${j.message ?? ""}`.trim(), bad: true };
        this.loadAgent(cx, kind);
      } catch { /* 다음에 다시 읽는다 */ }
      finally { s.polling = false; this.soft(cx); }
    });
  }

  selectCodex(cx, id) {
    if (id && isWin()) { this.note = { text: CL_WIN_NOTE, bad: true }; cx.notify(); return; }
    const ok = "새로 여는 Codex 세션부터 이 계정을 씁니다. 지금 돌고 있는 세션은 그대로입니다.";
    this.agentRun(cx, "codex", ["select", ...(id ? ["--id", id] : [])], { ok, after: (_r, j) => { if (j?.ok && j.warning) this.note = { text: `${ok} ${j.warning}`, bad: true }; } });
  }

  addCodex(cx) {
    if (isWin()) { this.note = { text: CL_WIN_NOTE, bad: true }; cx.notify(); return; }
    const s = this.agState("codex");
    const label = s.input.value().trim();
    if (!label) { this.note = { text: "계정 이름을 적으세요.", bad: true }; cx.notify(); return; }
    this.agentRun(cx, "codex", ["add", "--label", label], {
      ok: "계정을 더했습니다.",
      after: async (_r, j) => {
        if (!j?.ok) return;
        s.input.set_value("");
        s.ask = false;
        await this.startAgentLogin(cx, "codex", j.id, `${j.label} 계정을 더했습니다.`);
      },
    });
  }

  openCodexAdd(cx) {
    const s = this.agState("codex");
    s.ask = true;
    cx.notify();
    try { cx.timer.after(50, () => { try { s.input.focus(); } catch {} }); } catch {}
  }

  codexRuleItems() {
    return (this.ag?.codex?.list?.accounts ?? []).map((a) => ({ value: a.id ?? "default", label: a.id ? a.label : "기본 계정" }));
  }

  codexRuleSet(cx, target, account) {
    if (account !== "default" && isWin()) { this.note = { text: CL_WIN_NOTE, bad: true }; cx.notify(); return; }
    this.agentRun(cx, "codex", ["rule", "add", ...target, "--account", account], { ok: "규칙을 저장했습니다. 새로 여는 Codex 세션부터 적용됩니다." });
  }

  addCodexRule(cx) {
    const s = this.agState("codex");
    const target = this.clRuleTarget(s.ruleInput.value());
    if (!target) { this.note = { text: "폴더 경로나 owner/repo 를 적으세요.", bad: true }; cx.notify(); return; }
    if (!s.ruleAcct) { this.note = { text: "쓸 계정을 고르세요.", bad: true }; cx.notify(); return; }
    s.ruleInput.set_value("");
    this.codexRuleSet(cx, target, s.ruleAcct);
  }

  codexRulesBlock(t) {
    const s = this.agState("codex");
    const out = [];
    const rules = s.list?.rules ?? [];
    out.push(this.heading(t, "Codex 계정 규칙", false, "폴더나 저장소마다 새 Codex 세션이 쓸 계정을 정합니다. Claude 계정 규칙과 같은 순서로 맞고, 맞는 규칙이 없으면 위의 '새 세션에 사용' 계정을 씁니다."));
    if (!rules.length) out.push(div().px(8).text_size(12).text_color(t.dim).child("규칙이 없습니다."));
    rules.forEach((r, i) => {
      const target = r.path !== undefined ? ["--path", r.path] : ["--repo", r.repo];
      const items = this.codexRuleItems();
      if (!items.some((it) => it.value === r.account)) items.push({ value: r.account, label: r.account, hint: "목록에 없음" });
      out.push(h_flex().id(`cx-rule-${i}`).flex_none().px(8).h(32).gap(4).items_center().rounded(6).hover((x) => x.bg(t.hover))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(r.path !== undefined ? "폴더" : "저장소"))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(r.path ?? r.repo))
        .child(this.dropdown(t, `cx-rule-acct-${i}`, { items, value: r.account, w: 120, onPick: (v, cx) => this.codexRuleSet(cx, target, v) }))
        .child(this.iconButton(t, `cx-rule-del-${i}`, "✕", "규칙 지우기", (cx) => this.agentRun(cx, "codex", ["rule", "remove", ...target], { ok: "규칙을 지웠습니다." }))));
    });
    out.push(h_flex().px(8).pt(6).pb(10).gap(6).items_center()
      .child(div().flex_1().min_w(0).child(this.textInput(t, s.ruleInput)))
      .child(this.dropdown(t, "cx-rule-new-acct", { items: this.codexRuleItems(), value: s.ruleAcct, placeholder: "계정", w: 110,
        onPick: (v, cx) => { s.ruleAcct = v; cx.notify(); } }))
      .child(this.button(t, "cx-rule-add", "추가", (cx) => this.addCodexRule(cx), { primary: true })));
    return out;
  }

  agentState(a) {
    const known = a.status && a.status.loggedIn !== null && a.status.loggedIn !== undefined;
    return {
      text: !a.status ? "확인 중…" : a.status.loggedIn === true ? `로그인됨${a.status.authMethod ? ` · ${a.status.authMethod}` : ""}` : known ? "로그인 안 됨" : "확인하지 못함",
      color: (t) => (a.status?.loggedIn === true ? t.muted : a.status?.loggedIn === false ? t.blocked : t.dim),
    };
  }

  codexRow(t, a, canAct) {
    const s = this.agState("codex");
    const on = a.selected;
    const st = this.agentState(a);
    const key = a.id ?? "default";
    const running = Boolean(s.login && RUNNING.has(s.login.state));
    return v_flex().flex_none().px(8).py(4).gap(3).rounded(6)
      .child(h_flex().id(`cx-pick-${key}`).gap(8).items_center().cursor_pointer()
        .on_click((_e, cx) => { if (!on && !this.saving && !(a.id && isWin())) this.selectCodex(cx, a.id); })
        .child(div().flex_none().size(14).rounded(7).border(1).border_color(on ? t.accent : t.input).flex().items_center().justify_center()
          .when(on, (e) => e.child(div().size(8).rounded(4).bg(t.accent))))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(a.label))
        .when(on, (e) => e.child(div().flex_none().text_size(11).text_color(t.accent).child("새 세션에 사용")))
        .child(div().flex_none().text_size(11).text_color(st.color(t)).child(st.text)))
      .when(Boolean(a.sameAs), (el) => el.child(div().pl(22).text_size(11).text_color(t.blocked).child(`'${a.sameAs}'과 같은 계정에 로그인돼 있습니다. 다른 계정으로 로그인하거나 목록에서 빼세요.`)))
      .when(Boolean(a.id), (el) => el.child(h_flex().pl(22).gap(6).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(`폴더 ${a.folder}`))
        .when(a.status?.loggedIn !== true, (x) => x.child(this.button(t, `cx-login-${key}`, "로그인", (cx) => this.agentRun(cx, "codex", ["login", "start", "--id", a.id], {
          ok: "로그인 주소를 기다리는 중입니다.",
          after: async (_r, j) => { if (j?.ok) s.login = j.login; },
        }), { disabled: !canAct || running || isWin() })))
        .when(a.status?.loggedIn === true, (x) => x.child(this.button(t, `cx-logout-${key}`, "로그아웃", (cx) => { s.confirm = { id: a.id, label: a.label, kind: "logout" }; cx.notify(); }, { disabled: !canAct })))
        .child(this.button(t, `cx-remove-${key}`, "목록에서 빼기", (cx) => { s.confirm = { id: a.id, label: a.label, kind: "remove" }; cx.notify(); }, { disabled: !canAct }))));
  }

  codexConfirmCard(t) {
    const s = this.agState("codex");
    const c = s.confirm;
    const logout = c.kind === "logout";
    return v_flex().mx(8).my(4).p(8).gap(4).rounded(8).border(1).border_color(t.accent).bg(t.background)
      .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(logout ? `${c.label} Codex 계정을 로그아웃할까요?` : `${c.label} Codex 계정을 목록에서 뺄까요?`))
      .child(div().text_size(11).text_color(t.muted).child(logout
        ? "이 계정 폴더의 로그인(auth.json)만 지웁니다. 기본 계정과 다른 계정에는 영향이 없고, 지금 돌고 있는 세션도 그대로입니다."
        : "목록에서만 빼고 계정 폴더는 디스크에 그대로 둡니다. 새로 여는 Codex 세션이 기본 계정을 쓰게 될 수 있습니다."))
      .child(h_flex().pt(4).gap(6)
        .child(this.button(t, "cx-confirm-go", logout ? "로그아웃" : "빼기", (cx) => {
          s.confirm = null;
          this.agentRun(cx, "codex", [c.kind, "--id", c.id], { ok: logout ? `${c.label} 계정에서 로그아웃했습니다.` : `${c.label} 계정을 목록에서 뺐습니다. 폴더는 그대로 있습니다.` });
        }, { primary: true }))
        .child(this.button(t, "cx-confirm-no", "취소", (cx) => { s.confirm = null; cx.notify(); })));
  }

  agentLoginCard(t, kind) {
    const s = this.agState(kind);
    const l = s.login;
    const mac = window()?.platform === "macos";
    const card = v_flex().mx(8).my(4).p(8).gap(6).rounded(8).border(1).border_color(t.accent).bg(t.background)
      .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(kind === "antigravity" ? "Antigravity 로그인 중" : `${l.label ?? "Codex"} 계정 로그인 중`));
    const ag = kind === "antigravity";
    if (ag && !l.device && !l.url) card.child(div().text_size(11.5).text_color(t.muted).child("열린 브라우저에서 쓸 Google 계정으로 로그인하세요. 끝나면 여기가 저절로 닫힙니다. 브라우저가 안 열렸으면 그만두고 '코드로 로그인'을 쓰세요."));
    else if (!l.url) card.child(div().text_size(11.5).text_color(t.dim).child("로그인 주소를 기다리는 중입니다…"));
    else {
      card.child(div().text_size(11.5).text_color(t.muted).child(ag
        ? "1. 주소 복사를 누르고 브라우저에 붙여 넣어 Google 계정으로 로그인합니다. 2. 브라우저가 보여 주는 코드를 복사합니다. 3. 터미널 보기를 눌러 그 코드를 붙여 넣고 Enter를 누르면 여기가 저절로 끝납니다."
        : `1. 주소 복사를 누릅니다. 2. 시크릿 창(${mac ? "Cmd+Shift+N" : "Ctrl+Shift+N"})에 붙여 넣고, 더할 ChatGPT 계정으로 로그인합니다. 3. 승인하면 여기가 저절로 끝납니다.`))
        .child(div().text_size(11).text_color(t.dim).max_h(48).overflow_hidden().child(l.url))
        .when(Boolean(l.device && l.screen), (e) => e.child(div().text_size(11).text_color(t.muted).max_h(96).overflow_hidden().child(l.screen)))
        .child(this.button(t, `${kind}-login-copy`, "주소 복사", (cx) => { copyText(l.url); this.note = { text: "주소를 복사했습니다. 시크릿 창에 붙여 넣으세요.", bad: false }; cx.notify(); }, { primary: true }));
    }
    card.child(h_flex().gap(6)
      .child(this.button(t, `${kind}-login-show`, "터미널 보기", () => this.showTerminal(l.terminal)))
      .child(this.button(t, `${kind}-login-cancel`, "그만두기", (cx) => this.agentRun(cx, kind, ["login", "cancel"], { ok: "로그인을 그만두는 중입니다.", after: () => { s.login = null; } }))));
    return card;
  }

  codexBlock(t) {
    const s = this.agState("codex");
    const out = [];
    const canAct = Boolean(s.list);
    out.push(this.heading(t, "Codex 계정", false, "새로 여는 Codex 세션(코디네이터·워커·예약)이 쓸 계정을 고릅니다. 계정마다 CODEX_HOME 폴더가 따로 있고, 지금 돌고 있는 세션은 그대로입니다.",
      this.button(t, "cx-add", s.login ? "로그인 중…" : s.ask ? "추가 중…" : "계정 추가…", (cx) => this.openCodexAdd(cx), { disabled: !canAct || s.ask || Boolean(s.login) || isWin() })));
    if (isWin()) out.push(div().px(8).text_size(11.5).text_color(t.idle ?? t.dim).child(CL_WIN_NOTE));
    if (s.missing) { out.push(div().px(8).text_size(11.5).text_color(t.idle ?? t.dim).child(MISSING_HINT.replace("gh-account.cjs", "agent-account.cjs"))); return out; }
    if (!s.list) { out.push(div().px(8).text_size(11.5).text_color(t.dim).child("불러오는 중…")); return out; }
    if (s.confirm) out.push(this.codexConfirmCard(t));
    if (s.login) out.push(this.agentLoginCard(t, "codex"));
    else if (s.ask) {
      out.push(v_flex().mx(8).my(4).p(8).gap(6).rounded(8).border(1).border_color(t.idle ?? t.accent).bg(t.background)
        .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child("Codex 계정 추가"))
        .child(div().text_size(11).text_color(t.muted).child("계정 이름을 적고 시작을 누르면 이 계정 전용 폴더(~/.codex-accounts)를 만들고 로그인 주소를 보여 줍니다. AGENTS.md·스킬·훅은 기본 계정과 같은 것을 쓰고, config.toml은 복사해 로그인을 그 폴더의 파일에만 두게 합니다. 토큰은 Codex 가 보관하고 이 패널은 보지 않습니다. 같은 계정으로 또 로그인했는지는 확인하지 않습니다."))
        .child(this.textInput(t, s.input))
        .child(h_flex().pt(2).gap(6)
          .child(this.button(t, "cx-add-go", "시작", (cx) => this.addCodex(cx), { primary: true }))
          .child(this.button(t, "cx-add-no", "취소", (cx) => { s.ask = false; cx.notify(); }))));
    }
    for (const a of s.list.accounts) out.push(this.codexRow(t, a, canAct));
    out.push(...this.codexRulesBlock(t));
    return out;
  }

  // Antigravity 는 로그인을 컴퓨터에 하나만 둔다(OS 키체인): 계정 바꾸기 = 로그아웃 후 로그인. 둘 다 열린 세션에도 닿으니 한 번 묻는다.
  antigravityConfirmCard(t) {
    const s = this.agState("antigravity");
    const c = s.confirm;
    const sw = c.kind === "switch";
    return v_flex().mx(8).my(4).p(8).gap(4).rounded(8).border(1).border_color(t.accent).bg(t.background)
      .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(sw ? "다른 Google 계정으로 바꿀까요?" : "Antigravity에서 로그아웃할까요?"))
      .child(div().text_size(11).text_color(t.muted).child(sw
        ? "지금 계정에서 로그아웃(agy logout)한 뒤 로그인을 시작합니다. 로그인은 이 컴퓨터에 하나뿐이라 이미 열린 Antigravity 세션도 새 계정을 쓰고, 로그인을 끝낼 때까지 요청이 실패합니다."
        : "agy logout 으로 이 컴퓨터의 Antigravity 로그인을 지웁니다. 열린 Antigravity 세션도 다시 로그인할 때까지 요청이 실패합니다."))
      .child(h_flex().pt(4).gap(6)
        .child(this.button(t, "ag-confirm-go", sw ? "바꾸기" : "로그아웃", (cx) => {
          s.confirm = null;
          if (sw) this.startAgentLogin(cx, "antigravity", null, "", ["--switch"]);
          else this.agentRun(cx, "antigravity", ["logout"], { ok: "Antigravity에서 로그아웃했습니다." });
        }, { primary: true }))
        .child(this.button(t, "ag-confirm-no", "취소", (cx) => { s.confirm = null; cx.notify(); })));
  }

  antigravityBlock(t) {
    const s = this.agState("antigravity");
    const out = [];
    const a = s.list?.accounts?.[0] ?? null;
    out.push(this.heading(t, "Antigravity", false, "Antigravity CLI(agy)의 Google 로그인입니다. agy login --status 로 확인하고, 로그인·로그아웃·계정 바꾸기는 agy login / agy logout 을 부릅니다."));
    if (s.missing) { out.push(div().px(8).text_size(11.5).text_color(t.idle ?? t.dim).child(MISSING_HINT.replace("gh-account.cjs", "agent-account.cjs"))); return out; }
    if (!a) { out.push(div().px(8).text_size(11.5).text_color(t.dim).child("불러오는 중…")); return out; }
    if (s.confirm) out.push(this.antigravityConfirmCard(t));
    if (s.login) out.push(this.agentLoginCard(t, "antigravity"));
    const st = this.agentState(a);
    const busy = Boolean(s.login) || isWin();
    const on = a.status?.loggedIn === true;
    out.push(h_flex().flex_none().px(8).py(4).gap(6).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(a.label))
      .child(div().flex_none().text_size(11).text_color(st.color(t)).child(st.text))
      .when(!on, (e) => e
        .child(this.button(t, "ag-login", "로그인", (cx) => { this.startAgentLogin(cx, "antigravity", null); }, { disabled: busy }))
        .child(this.button(t, "ag-login-code", "코드로 로그인", (cx) => { this.startAgentLogin(cx, "antigravity", null, "", ["--device"]); }, { disabled: busy })))
      .when(on, (e) => e
        .child(this.button(t, "ag-switch", "다른 계정으로", (cx) => { s.confirm = { kind: "switch" }; cx.notify(); }, { disabled: busy }))
        .child(this.button(t, "ag-logout", "로그아웃", (cx) => { s.confirm = { kind: "logout" }; cx.notify(); }, { disabled: busy }))));
    if (s.list.note) out.push(div().px(8).pb(10).text_size(11).text_color(t.dim).child(s.list.note));
    return out;
  }

  // ---- 공통 그리기 ----

  button(t, id, label, onClick, { primary = false, disabled = false } = {}) {
    const off = disabled || this.saving;
    return div().id(id).flex_none().h(26).px(10).rounded(6).flex().items_center().text_size(12)
      .when(primary, (e) => e.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary, (e) => e.border(1).border_color(t.input).bg(t.background).text_color(t.foreground))
      .when(off, (e) => e.opacity(0.5))
      .when(!off, (e) => e.cursor_pointer().hover((s) => s.opacity(0.88)))
      .on_click((_e, cx) => { if (!disabled && !this.saving) onClick(cx); }).child(label);
  }

  accountItems(noneLabel, extra) {
    const accts = this.data?.accounts ?? [];
    const items = [{ value: NONE, label: noneLabel }, { sep: true },
      ...accts.map((a) => ({ value: a.login, label: a.login, hint: a.active ? "gh 활성" : a.state && a.state !== "success" ? "로그인 문제" : "" }))];
    if (extra && !accts.some((a) => a.login === extra)) items.push({ value: extra, label: extra, hint: "로그인 안 됨" });
    return items;
  }

  // schedules 패널과 같은 드롭다운: 트리거(현재 값 + 쉐브론) → 눌러 목록 → 고르면 닫힘.
  dropdown(t, id, { items, value, onPick, menuW = 220, placeholder = "", w = 150 }) {
    const open = this.dd === id && !this.saving;
    const cur = items.find((i) => !i.sep && i.value === value);
    const trigger = h_flex().id(`${id}-btn`).w(w).flex_none().h(26).px(8).gap(6).items_center().rounded(6).border(1)
      .border_color(open ? t.accent : t.input).bg(t.background).text_size(12).cursor_pointer()
      .when(this.saving, (e) => e.opacity(0.5))
      .child(div().flex_1().min_w(0).truncate().text_color(cur ? t.foreground : t.dim).child(cur ? cur.label : placeholder))
      .child(svg(ICON("chevron-down")).size(11).flex_none().text_color(t.dim));
    const rows = items.map((it, i) => {
      if (it.sep) return div().flex_none().h(1).my(4).bg(t.border);
      const on = it.value === value;
      return h_flex().id(`${id}-i${i}`).flex_none().min_h(28).px(8).gap(8).items_center().rounded(5).cursor_pointer()
        .text_size(12.5).text_color(t.foreground).hover((s) => s.bg(t.hover)).when(on, (e) => e.bg(t.selected))
        .on_click((_e, cx) => { this.dd = null; kbHold(Boolean(this.focusKey)); if (it.value !== value) onPick(it.value, cx); else cx.notify(); })
        .child(div().w(14).flex_none().flex().items_center().when(on, (e) => e.child(svg(ICON("check")).size(12))))
        .child(div().flex_1().min_w(0).truncate().child(it.label))
        .when(Boolean(it.hint), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(it.hint)));
    });
    const content = v_flex().id(`${id}-menu`).w(menuW).max_h(320).overflow_y_scrollbar().p(4).gap(1).rounded(8).border(1).border_color(t.border)
      .bg(t.popover ?? t.raised).shadow_lg().children(rows);
    return Popover.new(`${id}-pop`).anchor("top_right").open(open)
      .on_open_change((o, cx) => { if (this.saving) return; this.dd = o ? id : this.dd === id ? null : this.dd; kbHold(Boolean(this.dd || this.focusKey)); cx.notify(); })
      .trigger(trigger).content(content);
  }

  iconButton(t, id, label, tip, onClick, disabled = false) {
    return div().id(id).flex_none().w(20).h(20).rounded(4).flex().items_center().justify_center().text_size(12)
      .text_color(disabled ? t.border : t.dim)
      .when(!disabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { if (!this.saving) onClick(cx); }))
      .tooltip(tip).child(label);
  }

  heading(t, text, first, hint, action) {
    return v_flex().flex_none().px(8).pt(first ? 4 : 14).pb(4).gap(2)
      .when(!first, (el) => el.border_t(1).border_color(t.border).mt(6))
      .child(h_flex().items_center().justify_between()
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(text))
        .when(Boolean(action), (el) => el.child(action)))
      .when(Boolean(hint), (el) => el.child(div().text_size(11).text_color(t.dim).child(hint)));
  }

  textInput(t, state) {
    return div().id(`in-${inputIds.get(state)}`).w_full().child(this.textInputBox(t, state));
  }

  textInputBox(t, state) {
    return Input.new(state).h(26).px(8).items_center().rounded(6).border(1)
      .border_color(this.focusKey === state ? t.accent : t.input).bg(t.background).text_size(12).text_color(t.foreground);
  }

  // 저장소 한 줄의 계정 설명.
  repoNote(r, owner) {
    if (!r.account) return "매핑 없음 · gh 활성 계정";
    if (r.by === "default") return `${r.account} · 기본 계정`;
    if (r.by === "owner") return `${r.account} · 로그인된 계정의 저장소`;
    if (r.match && r.match.toLowerCase() !== `${owner}/*`.toLowerCase()) return `${r.account} · 규칙 ${r.match}`;
    return r.account;
  }

  // owner 한 줄: 누르면 저장소 목록을 펼치거나 접는다. 드롭다운은 owner/* 규칙을 만들거나 바꾸거나 지운다.
  ownerBlock(t, o) {
    const key = o.owner.toLowerCase();
    const open = this.expanded.has(key);
    const id = `own-${o.owner}`;
    const other = this.personalOther(o);
    return v_flex().flex_none().px(8).py(3).gap(2)
      .child(h_flex().gap(8).items_center()
        .child(h_flex().id(`own-fold-${o.owner}`).flex_1().min_w(0).gap(5).items_center().cursor_pointer()
          .on_click((_e, cx) => { if (open) this.expanded.delete(key); else this.expanded.add(key); cx.notify(); })
          .child(div().w(10).flex_none().text_size(10).text_color(t.dim).child(open ? "▾" : "▸"))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(`${o.owner}/*`))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(`저장소 ${o.repos.length}`)))
        .child(this.dropdown(t, id, {
          items: this.accountItems("규칙 없음", o.rule), value: o.rule ?? NONE,
          onPick: (v, cx) => this.change(cx, v === NONE ? ["unset", `${o.owner}/*`] : ["set", `${o.owner}/*`, v]),
        })))
      .when(Boolean(other), (el) => el.child(div().pl(15).text_size(11).text_color(t.blocked)
        .child(`주의: ${o.owner} 은(는) 로그인된 계정인데 ${other} 계정을 씁니다. 개인 저장소라면 ${o.owner} 로 고르세요.`)))
      .when(open, (el) => el.children(o.repos.map((r) => h_flex().pl(15).gap(6).items_center().text_size(11)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(r.repo.split("/").pop()))
        .child(div().flex_none().max_w(200).truncate().text_color(r.account ? t.dim : t.idle ?? t.dim).child(this.repoNote(r, o.owner))))));
  }

  // 로그인된 계정과 같은 owner 의 저장소가 다른 계정을 쓰면 그 계정 이름들. 없으면 "".
  personalOther(o) {
    if (!o.personal) return "";
    const own = o.owner.toLowerCase();
    return [...new Set(o.repos.map((r) => r.account).filter((a) => a && a.toLowerCase() !== own))].join(", ");
  }

  // ---- 기본 계정 ----

  // 기본 계정을 account 로 바꾸면: 규칙에 없는 저장소(uses)는 그 계정을 쓰고,
  // 로그인된 다른 계정의 저장소(keeps)는 gh-account 가 default 대신 그 계정을 쓴다. 찾은 저장소로만 계산한다.
  defaultPreview(account) {
    const uses = [], keeps = [];
    const acct = account.toLowerCase();
    for (const o of this.owners) for (const r of o.repos) {
      if (r.by === "rule") continue;
      if (o.personal && o.owner.toLowerCase() !== acct) keeps.push(r.repo);
      else uses.push(r.repo);
    }
    return { account, uses, keeps };
  }

  pickDefault(cx, v) {
    if (v === NONE) { this.defaultAsk = null; this.change(cx, ["default", "none"]); return; }
    this.defaultAsk = this.defaultPreview(v);
    cx.notify();
  }

  defaultCard(t) {
    const a = this.defaultAsk;
    const list = (xs) => xs.length > 6 ? `${xs.slice(0, 6).join(", ")} 외 ${xs.length - 6}개` : xs.join(", ");
    return v_flex().mx(8).my(4).p(8).gap(4).rounded(8).border(1).border_color(t.accent).bg(t.background)
      .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(`기본 계정을 ${a.account} 로 바꿀까요?`))
      .child(div().text_size(11).text_color(t.muted).child(a.uses.length ? `${a.account} 를 쓰게 될 저장소: ${list(a.uses)}` : "찾은 저장소 중 이 계정을 새로 쓸 저장소는 없습니다."))
      .when(a.keeps.length > 0, (el) => el.child(div().text_size(11).text_color(t.muted).child(`로그인된 계정의 저장소라 그 계정을 그대로 씀: ${list(a.keeps)}`)))
      .child(div().text_size(11).text_color(t.dim).child("규칙에 없는 다른 저장소도 이 계정을 씁니다."))
      .child(h_flex().pt(4).gap(6)
        .child(this.button(t, "default-go", "바꾸기", (cx) => { const v = a.account; this.defaultAsk = null; this.change(cx, ["default", v]); }, { primary: true }))
        .child(this.button(t, "default-cancel", "취소", (cx) => { this.defaultAsk = null; cx.notify(); })));
  }

  ruleRow(t, r, i, n) {
    return h_flex().id(`rule-${i}`).flex_none().px(8).h(32).gap(4).items_center().rounded(6).hover((s) => s.bg(t.hover))
      .child(div().w(16).flex_none().text_size(11).text_color(t.dim).child(String(i + 1)))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(r.match))
      .child(this.dropdown(t, `rule-acct-${i}`, { items: this.accountItems("(지우기)", r.account).slice(2), value: r.account, w: 120,
        onPick: (v, cx) => this.change(cx, ["set", r.match, v]) }))
      .child(this.iconButton(t, `rule-up-${i}`, "↑", "위로(먼저 맞게)", (cx) => this.change(cx, ["move", r.match, "up"]), i === 0))
      .child(this.iconButton(t, `rule-down-${i}`, "↓", "아래로", (cx) => this.change(cx, ["move", r.match, "down"]), i === n - 1))
      .child(this.iconButton(t, `rule-del-${i}`, "✕", "규칙 지우기", (cx) => this.change(cx, ["unset", r.match])));
  }

  addRule(cx) {
    const pattern = this.ruleInput.value().trim();
    if (!PATTERN.test(pattern)) { this.note = { text: "규칙은 owner/* 나 owner/repo 모양으로 적으세요.", bad: true }; cx.notify(); return; }
    if (!this.newAcct) { this.note = { text: "쓸 계정을 고르세요.", bad: true }; cx.notify(); return; }
    this.ruleInput.set_value("");
    this.change(cx, ["set", pattern, this.newAcct]);
  }

  render(cx) {
    const t = theme();
    const d = this.data, map = d?.map;
    const accounts = d?.accounts;
    const body = [];
    if (d) {
      body.push(this.heading(t, "설치", true, "gh 래퍼, git 자격 증명 도우미, 커밋 신원 설정입니다. 설치해야 아래 규칙이 gh·git 에 쓰입니다."));
      body.push(...this.installBlock(t));

      const items = this.targetItems();
      body.push(this.heading(t, "이 저장소는 어느 계정?", false, "고른 저장소의 gh 명령, git push, 커밋 신원이 쓸 계정을 보여 줍니다."));
      body.push(h_flex().px(8).pb(2).gap(6).items_center()
        .child(this.dropdown(t, "chk-target", { items, value: this.target?.key ?? null, placeholder: items.length ? "스페이스·저장소 고르기" : "열린 저장소 없음", w: 260, menuW: 300,
          onPick: (v, cx) => { const it = items.find((i) => i.value === v); if (it) this.pickTarget(cx, it); } })));
      body.push(h_flex().px(8).pb(4).gap(6).items_center()
        .child(div().flex_1().min_w(0).child(this.textInput(t, this.targetInput)))
        .child(this.button(t, "chk-typed", "확인", (cx) => this.typedTarget(cx), { disabled: this.probing })));
      if (this.probing && !this.result) body.push(div().px(8).pl(16).text_size(11.5).text_color(t.dim).child("확인하는 중…"));
      body.push(...this.resultBlock(t));

      body.push(this.heading(t, "저장소 owner", false, "모든 스페이스 폴더와 그 탭의 터미널 폴더에서 찾은 저장소입니다. owner 마다 쓸 계정을 고르세요. owner 를 누르면 저장소를 펼칩니다."));
      if (this.scanError) body.push(div().px(8).text_size(11).text_color(t.blocked).child(this.scanError));
      else if (!this.owners.length) body.push(div().px(8).text_size(12).text_color(t.dim).child(this.folders.length ? "github.com 원격이 있는 저장소가 없습니다." : "열린 스페이스가 없습니다."));
      for (const o of this.owners) body.push(this.ownerBlock(t, o));

      body.push(this.heading(t, "기본 계정", false, "규칙에 없는 저장소에 씁니다. 없음이면 gh 활성 계정을 그대로 씁니다."));
      body.push(h_flex().px(8).pb(4).child(this.dropdown(t, "default", {
        items: this.accountItems("없음", map?.default), value: map?.default ?? NONE, w: 200,
        onPick: (v, cx) => this.pickDefault(cx, v),
      })));
      if (this.defaultAsk) body.push(this.defaultCard(t));

      const canAdd = !this.login && !this.loginAsk && Boolean(accounts);
      body.push(this.heading(t, "로그인된 계정", false, "gh 활성 계정은 이 패널이 바꾸지 않습니다. 계정 추가만 로그인 직후 원래 계정으로 되돌립니다.",
        this.button(t, "login-add", "계정 추가…", (cx) => { this.loginAsk = true; cx.notify(); }, { disabled: !canAdd })));
      if (!accounts) body.push(div().px(8).text_size(11.5).text_color(t.idle ?? t.dim).child("gh auth status --json 을 읽지 못했습니다(gh 2.60 이상 필요). 터미널에서 gh auth status 로 확인하세요."));
      else if (!accounts.length) body.push(div().px(8).text_size(12).text_color(t.dim).child("gh 에 로그인된 github.com 계정이 없습니다."));
      else for (const a of accounts) {
        body.push(h_flex().px(8).h(24).gap(7).items_center().text_size(12.5)
          .child(div().flex_none().size(7).rounded(4).bg(a.state && a.state !== "success" ? t.blocked : t.working))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(a.login))
          .when(a.active, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("gh 활성"))));
      }
      body.push(...this.loginBlock(t));

      const rules = map?.rules ?? [];
      body.push(this.heading(t, "규칙", false, "위에서부터 먼저 맞는 규칙이 이깁니다. owner/repo 규칙은 owner/* 보다 위에 두세요."));
      if (!map) body.push(div().px(8).text_size(11.5).text_color(t.blocked).child("매핑 파일을 읽지 못해 규칙을 보여 줄 수 없습니다."));
      else if (!rules.length) body.push(div().px(8).text_size(12).text_color(t.dim).child("규칙이 없습니다."));
      rules.forEach((r, i) => body.push(this.ruleRow(t, r, i, rules.length)));
      if (map) {
        body.push(h_flex().px(8).pt(6).pb(10).gap(6).items_center()
          .child(div().flex_1().min_w(0).child(this.textInput(t, this.ruleInput)))
          .child(this.dropdown(t, "new-acct", { items: this.accountItems("").slice(2), value: this.newAcct, placeholder: "계정", w: 110,
            onPick: (v, cx) => { this.newAcct = v; cx.notify(); } }))
          .child(this.button(t, "rule-add", "추가", (cx) => this.addRule(cx), { primary: true })));
      }
    }
    body.push(...this.claudeBlock(t), ...this.codexBlock(t), ...this.antigravityBlock(t));
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(38).px(14).flex_none().items_center().justify_between()
        .child(h_flex().gap(6).items_center()
          .child(div().text_size(15).font_semibold().text_color(t.foreground).child("계정"))
          .child(div().id("acct-refresh").p(3).rounded(5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => this.load(cx)).tooltip("새로고침")
            .child(this.busy || this.saving ? svg(ICON("spinner")).size(13).spin(900) : div().text_size(14).child("↻")))))
      .when(this.missing, (el) => el.child(div().px(14).pb(6).text_size(12).text_color(t.idle ?? t.foreground).child(MISSING_HINT)))
      .when(Boolean(this.error), (el) => el.child(div().px(14).pb(6).text_size(11).text_color(t.blocked).max_h(48).overflow_hidden().child(this.error)))
      .when(Boolean(this.note), (el) => el.child(div().px(14).pb(6).text_size(11).text_color(this.note.bad ? t.blocked : t.muted).max_h(64).overflow_hidden().child(this.note.text)))
      .when(!d && !this.error && !this.missing, (el) => el.child(div().px(14).text_size(12).text_color(t.dim).child("불러오는 중…")))
      .child(v_flex().id("acct-list").flex_1().min_h(0).pl(4).pr(INSET_R - 8).overflow_y_scrollbar().mode("always").children(body));
  }
}
