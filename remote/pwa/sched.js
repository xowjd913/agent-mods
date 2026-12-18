// #324 Desk schedules (예약) on the phone: the list, one schedule's page, and the new / edit sheet.
// The bridge answers {t:"sched", id, op, ...} with {t:"sched", id, ok, ...} by running the desk's schedules CLI; this module only
// asks and draws. Everything is built with DOM nodes and textContent. The helpers at the top are pure (remote/test/sched.test.cjs).

export const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"]; // schedules.cjs WEEKDAY_KO: 0 is Sunday
export const PRESETS = [["hourly", "매시간"], ["daily", "매일"], ["weekdays", "평일"], ["weekly", "매주"]];
export const PROGRAMS = ["claude", "codex", "antigravity"]; // herdr/agent-kinds/agent-kinds.cjs IDS (the phone cannot require it)
export const NAME_MAX = 60, PROMPT_MAX = 8000; // the bridge's SCHED_NAME_MAX / SCHED_PROMPT_MAX
const SID_RE = /^[0-9a-f]{8}$/, TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/, CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const str = (v, n) => (typeof v === "string" ? v : "").slice(0, n);

// A schedule in words, like the desk's list ("평일 09:00", "매시간 30분", "매주 월 09:00"); cron and RRULE show their text.
export function schedWords(s) {
  if (!s || typeof s !== "object") return "알 수 없음";
  if (s.kind === "preset") {
    const t = TIME_RE.test(s.time) ? s.time : "09:00";
    if (s.preset === "hourly") return `매시간 ${t.slice(3)}분`;
    if (s.preset === "daily") return `매일 ${t}`;
    if (s.preset === "weekdays") return `평일 ${t}`;
    if (s.preset === "weekly") return `매주 ${WEEKDAYS[Number(s.weekday ?? 1)] ?? "?"} ${t}`;
    return "알 수 없음";
  }
  if (s.kind === "cron" || s.kind === "rrule") return `${s.kind === "cron" ? "cron" : "RRULE"} ${str(s.text, 200)}`.trim();
  return "알 수 없음";
}

// A run's status as the phone shows it: [pill tone, word]. The desk's words are 완료 / 실패 / 입력 대기 / 놓침 / 실행 중 / 검사로 건너뜀.
export const STATUS_LABEL = {
  "완료": ["green", "성공"], "실패": ["red", "실패"], "입력 대기": ["orange", "입력 대기"],
  "놓침": ["gray", "놓침"], "실행 중": ["blue", "진행 중"], "검사로 건너뜀": ["gray", "건너뜀"],
};
export const statusLabel = (status) => STATUS_LABEL[status] ?? ["gray", str(status, 20) || "알 수 없음"];
// When a run happened, as the desk dates it: a missed or skipped run by its planned time, others by when it ended or started.
export function runAt(r) {
  if (!r || typeof r !== "object") return 0;
  const n = (k) => (Number.isFinite(r[k]) ? r[k] : 0);
  if (r.status === "놓침" || r.status === "검사로 건너뜀") return n("scheduledAt") || n("startedAt");
  return n("finishedAt") || n("startedAt") || n("scheduledAt");
}
// "오늘 09:00", "내일 09:00", "어제 21:30", else "12/14(월) 09:00" (the phone's own time zone).
export function whenText(t, now = Date.now()) {
  if (!Number.isFinite(t) || t <= 0) return "";
  const d = new Date(t), hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const day = (x) => { const y = new Date(x); y.setHours(0, 0, 0, 0); return y.getTime(); };
  const diff = Math.round((day(t) - day(now)) / 86400000);
  if (diff === 0) return `오늘 ${hm}`;
  if (diff === 1) return `내일 ${hm}`;
  if (diff === -1) return `어제 ${hm}`;
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAYS[d.getDay()]}) ${hm}`;
}
// A preset the form picked, in the bridge's shape; null when it is not complete.
export function presetOf(s) {
  if (!s || typeof s !== "object" || !PRESETS.some(([k]) => k === s.preset) || !TIME_RE.test(s.time)) return null;
  if (s.preset !== "weekly") return { kind: "preset", preset: s.preset, time: s.time };
  return Number.isInteger(s.weekday) && s.weekday >= 0 && s.weekday <= 6 ? { kind: "preset", preset: "weekly", time: s.time, weekday: s.weekday } : null;
}
// The request the phone sends, checked the way the bridge checks it: {ok:true, m} or {ok:false, msg}.
// validate / save with a sid edit that schedule (name, prompt and time only); without one they make a new schedule.
export function schedReq(op, f = {}) {
  const bad = (msg) => ({ ok: false, msg });
  if (!["list", "runs", "result", "toggle", "run", "validate", "save", "delete", "options"].includes(op)) return bad("알 수 없는 예약 요청입니다");
  const m = { op }, form = op === "validate" || op === "save", edit = form && f.sid !== undefined && f.sid !== "";
  if (["runs", "result", "toggle", "run", "delete"].includes(op) || edit) {
    if (typeof f.sid !== "string" || !SID_RE.test(f.sid)) return bad("예약 id가 올바르지 않습니다");
    m.sid = f.sid;
  }
  if (op === "result") { if (typeof f.rid !== "string" || !SID_RE.test(f.rid)) return bad("실행 id가 올바르지 않습니다"); m.rid = f.rid; }
  if (op === "toggle") { if (typeof f.on !== "boolean") return bad("켜기·끄기 값이 올바르지 않습니다"); m.on = f.on; }
  if (!form) return { ok: true, m };
  if (!edit || f.name !== undefined) {
    const name = typeof f.name === "string" ? f.name.trim() : "";
    if (!name || CTRL_RE.test(name)) return bad("이름을 입력하세요");
    if (name.length > NAME_MAX) return bad(`이름은 ${NAME_MAX}자 이하여야 합니다`);
    m.name = name;
  }
  if (!edit || f.prompt !== undefined) {
    if (typeof f.prompt !== "string" || !f.prompt.trim()) return bad("프롬프트를 입력하세요");
    if (f.prompt.length > PROMPT_MAX) return bad(`프롬프트는 ${PROMPT_MAX}자 이하여야 합니다`);
    if (f.prompt.includes("\u0000")) return bad("프롬프트에 쓸 수 없는 글자가 있습니다");
    m.prompt = f.prompt;
  }
  if (!edit || f.schedule !== undefined) {
    const s = presetOf(f.schedule);
    if (!s) return bad("반복(매시간·매일·평일·매주)과 시각을 고르세요");
    m.schedule = s;
  }
  if (!edit) {
    if (typeof f.folder !== "string" || !f.folder || CTRL_RE.test(f.folder)) return bad("작업 폴더를 고르세요");
    m.folder = f.folder;
    const program = f.program ?? "claude";
    if (!PROGRAMS.includes(program)) return bad(`프로그램은 ${PROGRAMS.join(", ")} 중 하나여야 합니다`);
    m.program = program;
  }
  return { ok: true, m };
}
// The bridge's answers, kept to the fields this module draws.
export function cleanRun(r) {
  if (!r || typeof r !== "object") return null;
  const o = { status: str(r.status, 20), trigger: str(r.trigger, 20) };
  if (typeof r.id === "string" && SID_RE.test(r.id)) o.id = r.id;
  for (const k of ["scheduledAt", "startedAt", "finishedAt"]) if (Number.isFinite(r[k])) o[k] = r[k];
  if (typeof r.error === "string" && r.error) o.error = r.error.slice(0, 300);
  // What the agent answered (the bridge reads it from the run's transcript): a preview here, the whole text through op "result".
  if (typeof r.result === "string" && r.result.trim()) { o.result = r.result.slice(0, 2000); if (r.resultCut === true || r.result.length > 2000) o.resultCut = true; }
  return o;
}
export function cleanItem(x) {
  if (!x || typeof x !== "object" || typeof x.id !== "string" || !SID_RE.test(x.id)) return null;
  const s = x.schedule && typeof x.schedule === "object" ? x.schedule : {};
  return {
    id: x.id, name: str(x.name, NAME_MAX) || "(이름 없음)", enabled: x.enabled === true, program: str(x.program, 10), model: str(x.model, 80), effort: str(x.effort, 40),
    prompt: str(x.prompt, PROMPT_MAX), cut: x.cut === true, schedule: s.kind === "preset" ? (presetOf(s) ?? { kind: "preset", preset: str(s.preset, 10), time: str(s.time, 5) }) : { kind: str(s.kind, 10), text: str(s.text, 200) },
    summary: str(x.summary, 300), folder: str(x.folder, 1000), worktree: x.worktree === true,
    nextRun: Number.isFinite(x.nextRun) ? x.nextRun : null, last: cleanRun(x.last), warnings: Array.isArray(x.warnings) ? x.warnings.slice(0, 3).map((w) => str(w, 200)).filter(Boolean) : [],
  };
}
export const cleanList = (list) => (Array.isArray(list) ? list.slice(0, 200).map(cleanItem).filter(Boolean) : []);
export const cleanRuns = (runs) => (Array.isArray(runs) ? runs.slice(0, 20).map(cleanRun).filter(Boolean) : []);
// The row's second line: "평일 09:00 · 다음 내일 09:00" (or 꺼짐).
export function nextLine(it, now = Date.now()) {
  const w = schedWords(it.schedule);
  if (!it.enabled) return `${w} · 꺼짐`;
  return it.nextRun ? `${w} · 다음 ${whenText(it.nextRun, now)}` : `${w} · 다음 실행 없음`;
}

// ---- UI ---------------------------------------------------------------------------------------------------------------------
// ctx: {h, sheet, toast, request(d, m, t, id, ms), randomId, getA, go, render, back}. Views: {type:"sched"} the list, {type:"sched", id} one schedule.
export function initSched(ctx) {
  const { h } = ctx;
  const st = { room: "", list: null, err: "", more: false, det: new Map(), pend: new Set() };
  const desk = () => { const A = ctx.getA(); return A && A.linked && A.desk ? A : null; };
  const fresh = () => { const A = ctx.getA(); if (A && st.room !== A.r) { st.room = A.r; st.list = null; st.err = ""; st.more = false; st.det.clear(); } };
  async function call(op, fields = {}, ms = 30000) {
    const chk = schedReq(op, fields);
    if (!chk.ok) throw new Error(chk.msg);
    const A = desk();
    if (!A) throw new Error("데스크톱이 연결되어 있을 때 할 수 있습니다");
    const id = ctx.randomId(6);
    const r = await ctx.request(A, { t: "sched", id, ...chk.m }, "sched", id, ms);
    if (!r || r.ok !== true) throw new Error(str(r?.msg, 300) || "데스크톱이 요청을 처리하지 못했습니다");
    return r;
  }
  async function once(key, fn) {
    if (st.pend.has(key)) return;
    st.pend.add(key); ctx.render();
    try { await fn(); } finally { st.pend.delete(key); ctx.render(); }
  }
  const putItem = (it) => {
    if (!it) return;
    if (st.list) { const i = st.list.findIndex((x) => x.id === it.id); if (i >= 0) st.list[i] = { ...it, prompt: st.list[i].cut && it.cut ? st.list[i].prompt : it.prompt }; else st.list.unshift(it); }
    const d = st.det.get(it.id); if (d) d.item = it;
  };
  const loadList = () => once("list", async () => {
    try { const r = await call("list"); st.list = cleanList(r.list); st.more = r.more === true; st.err = ""; }
    catch (e) { st.err = e.message; }
  });
  const loadRuns = (id) => once(`runs:${id}`, async () => {
    const d = st.det.get(id) ?? { item: st.list?.find((x) => x.id === id) ?? null, runs: null, err: "" };
    st.det.set(id, d);
    try { const r = await call("runs", { sid: id }); d.runs = cleanRuns(r.runs); d.err = ""; const it = cleanItem(r.item); if (it) { d.item = it; putItem(it); } }
    catch (e) { d.err = e.message; }
  });
  const itemOf = (id) => st.det.get(id)?.item ?? st.list?.find((x) => x.id === id) ?? null;

  async function toggle(it, on) {
    const prev = it.enabled;
    it.enabled = on; ctx.render();
    try { const r = await call("toggle", { sid: it.id, on }); it.enabled = r.enabled === true; ctx.toast(it.enabled ? `‘${it.name}’ 예약을 켰습니다` : `‘${it.name}’ 예약을 껐습니다`); }
    catch (e) { it.enabled = prev; ctx.toast(e.message); }
    loadList(); if (st.det.has(it.id)) loadRuns(it.id);
  }
  async function runNow(it) {
    if (!confirm(`‘${it.name}’ 예약을 지금 실행할까요? 데스크톱에서 새 터미널이 열립니다`)) return;
    try { await call("run", { sid: it.id }); ctx.toast("데스크톱에서 실행을 시작했습니다"); }
    catch (e) { ctx.toast(e.message); }
    setTimeout(() => loadRuns(it.id), 1500);
  }
  async function remove(it) {
    if (!confirm(`‘${it.name}’ 예약을 지울까요? 실행 기록도 함께 지워지고 되돌릴 수 없습니다`)) return;
    try { await call("delete", { sid: it.id }); ctx.toast("예약을 지웠습니다"); st.det.delete(it.id); if (st.list) st.list = st.list.filter((x) => x.id !== it.id); ctx.back(); loadList(); }
    catch (e) { ctx.toast(e.message); }
  }

  const sw = (it) => {
    const b = h("button", "schsw" + (it.enabled ? " on" : ""), h("i"));
    b.type = "button"; b.setAttribute("role", "switch"); b.setAttribute("aria-checked", String(it.enabled)); b.setAttribute("aria-label", `${it.name} 켜기·끄기`);
    b.onclick = (e) => { e.stopPropagation(); toggle(it, !it.enabled); };
    return b;
  };
  const lastPill = (r) => {
    if (!r) return h("span", "schlast", "실행 기록 없음");
    const [tone, word] = statusLabel(r.status), at = whenText(runAt(r));
    return h("span", "schlast", h("span", `pill ${tone}`, word), at ? ` ${at}` : "");
  };
  const row = (it) => {
    const main = h("button", "schmain", h("span", "schname", it.name), h("span", "schline", nextLine(it)), lastPill(it.last));
    main.type = "button"; main.onclick = () => open(it.id);
    return h("div", "schrow" + (it.enabled ? "" : " off"), main, sw(it));
  };
  const offNote = () => (desk() ? null : h("p", "fnote", "데스크톱이 꺼져 있어 바꿀 수 없습니다. 보이는 내용은 마지막으로 받은 것입니다."));

  function listView() {
    const box = h("div", "sched");
    const add = h("button", "crow add", h("span", "ch", "+"), h("span", "nm", "새 예약"));
    add.type = "button"; add.onclick = () => form(null);
    const re = h("button", "crow", h("span", "ch", "↻"), h("span", "nm", st.pend.has("list") ? "불러오는 중…" : "새로 고침"));
    re.type = "button"; re.onclick = () => loadList();
    if (!st.list) {
      box.append(h("div", "empty", h("div", "big", "⏰"), st.pend.has("list") ? "예약을 불러오는 중…" : st.err || (desk() ? "예약을 불러오는 중…" : "데스크톱이 연결되면 예약을 볼 수 있습니다")));
      if (st.err) box.append(re);
      return box;
    }
    box.append(offNote() ?? "", st.err ? h("p", "fnote", st.err) : "");
    box.append(h("div", "sec", h("span", "", `예약 ${st.list.length}개`)));
    if (!st.list.length) box.append(h("p", "fnote", "아직 예약이 없습니다. 정해진 시각에 데스크톱에서 프롬프트를 실행합니다."));
    box.append(h("div", "list", ...st.list.map(row)));
    if (st.more) box.append(h("p", "fnote", "예약이 많아 일부만 보입니다. 나머지는 데스크톱에서 보세요."));
    box.append(add, re);
    return box;
  }
  function detailView(id) {
    const d = st.det.get(id), it = itemOf(id);
    const box = h("div", "sched");
    if (!it) {
      box.append(h("div", "empty", h("div", "big", "⏰"), d?.err || (st.pend.has(`runs:${id}`) ? "불러오는 중…" : "예약을 찾지 못했습니다")));
      return box;
    }
    const btn = (label, fn, cls = "") => { const b = h("button", "chip " + cls, label); b.type = "button"; b.onclick = fn; return b; };
    box.append(h("div", "schdet",
      h("div", "schhead", h("div", "col", h("b", "", it.name), h("span", "schline", nextLine(it))), sw(it)),
      h("div", "schbtns", btn("▶ 지금 실행", () => runNow(it)), btn(it.enabled ? "끄기" : "켜기", () => toggle(it, !it.enabled)),
        btn("편집", () => form(it)), btn("삭제", () => remove(it), "bad")),
      offNote() ?? "", d?.err ? h("p", "fnote", d.err) : "",
      ...it.warnings.map((w) => h("p", "fnote warn", `⚠ ${w}`))));
    const field = (k, ...v) => h("div", "schf", h("span", "flab", k), h("div", "schv", ...v));
    box.append(field("반복", it.summary || schedWords(it.schedule)));
    box.append(field("프롬프트", h("div", "schpre", it.prompt), it.cut ? h("p", "fnote", "길어서 일부만 보입니다") : ""));
    box.append(field("작업 폴더", h("code", "", it.folder || "(없음)"), it.worktree ? h("p", "fnote", "실행마다 새 worktree에서 합니다") : ""));
    box.append(field("프로그램", [it.program || "claude", it.model, it.effort].filter(Boolean).join(" · ")));
    box.append(h("div", "sec", h("span", "", "최근 실행")));
    const runs = d?.runs;
    if (!runs) box.append(h("p", "fnote", st.pend.has(`runs:${id}`) ? "불러오는 중…" : "기록을 받지 못했습니다"));
    else if (!runs.length) box.append(h("p", "fnote", "아직 실행한 적이 없습니다"));
    else box.append(h("div", "list", ...runs.map((r) => {
      const [tone, word] = statusLabel(r.status);
      const row = h("div", "schrun", h("div", "top", h("span", `pill ${tone}`, word), h("span", "", r.trigger || ""), h("time", "", whenText(runAt(r)))), r.error ? h("p", "", r.error) : "",
        r.result ? h("div", "schres", h("div", "peek", r.result), h("span", "more", "결과 보기 ›")) : "");
      if (r.result) { row.classList.add("tap"); row.onclick = () => showResult(it, r); }
      return row;
    })));
    return box;
  }

  // One run's answer in a sheet: the preview at once, then the whole text from the desk when the preview was cut.
  function showResult(it, r) {
    const { sh } = ctx.sheet();
    const body = h("div", "schresult"), note = h("p", "fnote", r.resultCut ? "전체 결과를 불러오는 중…" : "");
    let text = r.result;
    const copy = h("button", "chip", "복사"); copy.type = "button"; copy.onclick = () => ctx.copy(text, copy);
    const draw = () => body.replaceChildren(ctx.md(text));
    sh.append(h("div", "shead", h("b", "", it.name), ` · ${r.status || ""} · ${whenText(runAt(r))}`), h("div", "schbtns", copy), note, body);
    draw();
    if (!r.resultCut || !r.id) { if (r.resultCut) note.textContent = "길어서 앞부분만 보입니다"; return; }
    call("result", { sid: it.id, rid: r.id }, 30000).then((o) => {
      if (typeof o.text === "string" && o.text) { text = o.text; draw(); }
      note.textContent = o.cut ? "너무 길어서 앞부분만 보입니다. 나머지는 데스크 터미널에서 확인하세요" : "";
    }).catch((e) => { note.textContent = `${e.message} · 앞부분만 보입니다`; });
  }

  // 새 예약 / 편집: 확인 asks the desk to check it and shows the next 3 runs; then the same button saves.
  async function form(it) {
    const edit = Boolean(it), { sh } = ctx.sheet();
    if (!desk()) { sh.append(h("div", "cinfo", h("b", "", "예약"), h("p", "", "데스크톱이 연결되어 있을 때 할 수 있습니다"))); return; }
    const sched = it?.schedule?.kind === "preset" ? { preset: it.schedule.preset, time: it.schedule.time, weekday: it.schedule.weekday ?? 1 } : { preset: edit ? "" : "weekdays", time: "09:00", weekday: 1 };
    let folder = "", program = "claude", checked = false;
    const name = h("input", "fin"); name.maxLength = NAME_MAX; name.placeholder = "예: 아침 PR 정리"; name.value = it?.name ?? "";
    const prompt = h("textarea", "fin schta"); prompt.maxLength = PROMPT_MAX; prompt.rows = 5; prompt.placeholder = "정해진 시각에 보낼 프롬프트"; prompt.value = it?.prompt ?? "";
    const longPrompt = edit && it.cut;
    if (longPrompt) prompt.readOnly = true;
    const time = h("input", "fin schtime"); time.type = "time"; time.value = sched.time;
    const presets = h("div", "chips schpad"), days = h("div", "chips schpad"), folders = h("div", "chips schpad"), progs = h("div", "chips schpad");
    const out = h("div", "schout"), ok = h("button", "item prim", "확인");
    const chip = (label, on, fn) => { const b = h("button", "chip" + (on ? " on" : ""), label); b.type = "button"; b.onclick = () => { fn(); draw(); reset(); }; return b; };
    const draw = () => {
      presets.replaceChildren(...PRESETS.map(([k, w]) => chip(w, sched.preset === k, () => { sched.preset = k; })));
      days.hidden = sched.preset !== "weekly";
      days.replaceChildren(...WEEKDAYS.map((w, i) => chip(w, sched.weekday === i, () => { sched.weekday = i; })));
      progs.replaceChildren(...PROGRAMS.map((p) => chip(p, program === p, () => { program = p; })));
    };
    let opts = null;
    const drawFolders = () => {
      if (!opts) { folders.replaceChildren(h("span", "hint", "폴더 목록을 받는 중…")); return; }
      if (!opts.length) { folders.replaceChildren(h("span", "hint", "고를 폴더가 없습니다. 데스크톱에서 예약을 하나 만들면 그 폴더를 여기서 고를 수 있습니다")); return; }
      folders.replaceChildren(...opts.map((f) => { const b = h("button", "chip schfold" + (folder === f ? " on" : ""), f.split("/").filter(Boolean).pop() || f); b.type = "button"; b.title = f; b.onclick = () => { folder = f; drawFolders(); reset(); }; return b; }));
    };
    const reset = () => { checked = false; ok.textContent = "확인"; out.replaceChildren(); };
    for (const el of [name, prompt, time]) el.addEventListener("input", reset);
    time.addEventListener("input", () => { sched.time = time.value; });
    const fields = () => {
      const f = { name: name.value, schedule: sched.preset ? { preset: sched.preset, time: time.value, ...(sched.preset === "weekly" ? { weekday: sched.weekday } : {}) } : undefined };
      if (!longPrompt) f.prompt = prompt.value;
      if (edit) { f.sid = it.id; if (!sched.preset) delete f.schedule; } else { f.folder = folder; f.program = program; }
      return f;
    };
    ok.onclick = async () => {
      ok.disabled = true;
      try {
        if (!checked) {
          out.replaceChildren(h("p", "fnote", "데스크톱에서 확인하는 중…"));
          const r = await call("validate", fields());
          if (!r.valid) { out.replaceChildren(...(r.errors ?? []).map((e) => h("p", "fnote bad", `• ${str(e, 200)}`))); return; }
          out.replaceChildren(h("div", "schnext", h("b", "", str(r.summary, 300) || "다음 실행"),
            ...(r.next ?? []).filter(Number.isFinite).slice(0, 3).map((t) => h("div", "", `• ${whenText(t)}`))),
          ...(r.warnings ?? []).map((w) => h("p", "fnote warn", `⚠ ${str(w, 200)}`)));
          checked = true; ok.textContent = edit ? "고친 내용 저장" : "예약 저장";
          return;
        }
        const r = await call("save", fields());
        const saved = cleanItem(r.item);
        sh.parentElement?.remove();
        ctx.toast(edit ? "예약을 고쳤습니다" : "예약을 만들었습니다");
        if (saved) { putItem(saved); if (!edit) open(saved.id); else loadRuns(saved.id); }
        loadList();
      } catch (e) { out.replaceChildren(h("p", "fnote bad", e.message)); }
      finally { ok.disabled = false; }
    };
    draw();
    sh.append(h("div", "shead", edit ? h("b", "", `‘${it.name}’ 편집`) : h("b", "", "새 예약")),
      h("label", "flab", "이름"), name, h("label", "flab", "프롬프트"), prompt,
      longPrompt ? h("p", "fnote", "프롬프트가 길어 폰에서는 고칠 수 없습니다. 이름과 시각만 바꿉니다") : "");
    if (!edit) sh.append(h("label", "flab", "작업 폴더"), folders, h("p", "fnote", "데스크톱 예약이 이미 쓰는 폴더 중에서 고릅니다"));
    sh.append(h("label", "flab", "반복"), presets, edit && !sched.preset ? h("p", "fnote", `지금: ${schedWords(it.schedule)}. 반복을 고르면 바뀝니다`) : "",
      days, h("label", "flab", "시각 (매시간은 분만 씁니다)"), time);
    if (!edit) sh.append(h("label", "flab", "프로그램"), progs);
    else sh.append(h("p", "fnote", "폴더·프로그램·모델은 데스크톱에서 바꿉니다"));
    sh.append(out, ok);
    if (!edit) {
      drawFolders();
      try { const r = await call("options"); opts = (Array.isArray(r.folders) ? r.folders : []).filter((f) => typeof f === "string" && f).slice(0, 50); if (opts.length === 1) folder = opts[0]; }
      catch (e) { opts = []; ctx.toast(e.message); }
      drawFolders();
    }
  }

  function open(id) {
    fresh();
    ctx.go(id ? { type: "sched", id } : { type: "sched" });
    if (id) loadRuns(id); else loadList();
  }
  return {
    open,
    // The page for {type:"sched"} or {type:"sched", id}; asks the desk once when nothing is loaded yet.
    view(v) {
      fresh();
      if (v.id) { if (!st.det.get(v.id)?.runs && !st.det.get(v.id)?.err && !st.pend.has(`runs:${v.id}`) && desk()) loadRuns(v.id); return detailView(v.id); }
      if (!st.list && !st.err && !st.pend.has("list") && desk()) loadList();
      return listView();
    },
    title: (v) => (v.id ? itemOf(v.id)?.name ?? "예약" : "예약"),
    sub: (v) => (v.id ? "예약" : "데스크톱에서 정해진 시각에 실행"),
  };
}
