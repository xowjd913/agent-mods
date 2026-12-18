// Herdr 0.1.16 기본 workspace-status 모드를 복제하고 오른쪽에 Claude 사용률을 붙였다.
// Claude 사용률은 ~/.claude/usage-limits.json(Claude Code 상태 줄이 기록)을 읽는다. 네트워크 호출은 없다.
// Codex 사용률은 같은 폴더의 agent-usage.cjs(Codex 세션 기록의 마지막 rate_limits, 파일만 읽음)를 1분마다 한 번 실행해 붙인다. Codex 기록이 없으면 보이지 않는다.
// #206: with more Claude accounts (~/.herdr-inbox/claude-accounts.json) it also reads each account folder's usage-limits.json and shows numbers only,
//   e.g. "기본 5h 2% 7d 25% | 개인 5h 4% 7d 10%". Login state comes only from the 계정 panel's cache (loggedIn); no token or credential file is read.
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, home, readTextFile, exec, appHome } from "herdr";

const REFRESH_MS = 60 * 1000; // 1분마다 다시 읽는다.
const STALE_MS = 10 * 60 * 1000; // 10분 넘게 갱신되지 않으면 Unknown으로 본다.
const WARN = 80; // 이 값 이상이면 경고 색으로 보여 준다.
const LABEL = { five_hour: "5h", seven_day: "7d" };
const TRACK_W = 44; // 선 막대 전체 폭(px). 아래 상태 줄이 좁아서 짧게 잡았다.
const TRACK_H = 3; // 선 두께(px)
const MIN_FILL = 2; // 0보다 크면 최소 이만큼은 보이게 한다(px).
const STORE_FILE = ".herdr-inbox/claude-accounts.json"; // claude-account.cjs account list (id, label, dir only)
const LOGIN_CACHE = ".herdr-inbox/claude-accounts-cache.json"; // login state left by the 계정 panel (loggedIn)
const ACCTS_MAX = 8; // read at most this many accounts besides the default one
const ACCT_ID = /^[a-z0-9][a-z0-9-]{0,18}$/;
const STATE_TEXT = { login: "로그인 필요", none: "사용률 없음" };

// 채운 선의 폭(px). 0 이하·NaN은 0, 0보다 크면 최소 MIN_FILL, 100%를 넘어도 track을 넘치지 않는다.
export function fillWidth(percent, track = TRACK_W) {
  const p = Number.isFinite(percent) ? Math.max(0, percent) : 0;
  if (p === 0) return 0;
  return Math.min(track, Math.max(MIN_FILL, Math.round((p / 100) * track)));
}

// usage-limits.json 내용을 { rows } 또는 { state }로 바꾼다. state는 Unknown일 때 이유다.
//   missing: 파일이 없음(기록기를 켜지 않았거나 아직 한 번도 기록하지 못함), invalid: 깨졌거나 쓸 수 있는 한도가 없음, stale: 10분 넘게 갱신되지 않음(staleMin은 지난 분).
export function usageState(raw, now) {
  if (!raw) return { state: "missing" };
  let data;
  try { data = JSON.parse(raw); } catch { return { state: "invalid" }; }
  const updated = Date.parse(data?.updatedAt ?? "");
  if (!Number.isFinite(updated)) return { state: "invalid" };
  if (now - updated > STALE_MS) return { state: "stale", staleMin: Math.floor((now - updated) / 60000) };
  const rows = (Array.isArray(data.limits) ? data.limits : [])
    .filter((l) => LABEL[l?.kind] && Number.isFinite(l.percentUsed))
    .map((l) => ({ label: LABEL[l.kind], percent: Math.round(l.percentUsed) }));
  return rows.length ? { rows } : { state: "invalid" };
}

// Unknown 옆에 붙이는 짧은 안내. 파일이 없을 때만 기록기를 켜는 방법을 알려 준다.
export function unknownHint(s) {
  if (s?.state === "missing") return "no usage file · install --statusline";
  if (s?.state === "stale") return `stale ${s.staleMin}m`;
  return "";
}

// usage-limits.json 내용을 [{label, percent}] 또는 null(Unknown)로 바꾼다.
export function parseUsage(raw, now) {
  return usageState(raw, now).rows ?? null;
}

// The store's text -> [{id, name, label, dir, selected}]: the default account first (id null, short name "기본", <home>/.claude), then each account whose
// dir is exactly <home>/.claude-accounts/<id> (same check as claude-account.cjs). selected = the account picked for new sessions. [] when no account is
// valid, which keeps the old single-account view. Mirrors inbox.cjs usageAccounts (a test compares them).
export function accountList(storeRaw, homeDir) {
  let s = null;
  try { s = JSON.parse(String(storeRaw ?? "")); } catch {}
  const h = String(homeDir ?? "").replace(/[\\/]+$/, "");
  if (!h || !s || !Array.isArray(s.accounts)) return [];
  const seen = new Set(), out = [];
  for (const a of s.accounts) {
    if (out.length >= ACCTS_MAX) break;
    if (!a || typeof a.id !== "string" || !ACCT_ID.test(a.id) || seen.has(a.id) || typeof a.dir !== "string") continue;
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

// The login cache's text -> {"default"|id: loggedIn}.
export function loginMap(cacheRaw) {
  let c = null;
  try { c = JSON.parse(String(cacheRaw ?? "")); } catch {}
  const out = {};
  if (c && typeof c === "object") for (const [k, v] of Object.entries(c)) if (v && typeof v.loggedIn === "boolean") out[k] = v.loggedIn;
  return out;
}

// Time left until a reset, e.g. "2시간 15분" (zero units dropped); "" when unknown or past.
export function timeLeft(ms, now) {
  const mins = Math.floor((ms - now) / 60000);
  if (!ms || !Number.isFinite(mins) || mins < 0) return "";
  if (mins === 0) return "1분 미만";
  return [[Math.floor(mins / 1440), "일"], [Math.floor(mins / 60) % 24, "시간"], [mins % 60, "분"]].filter(([n]) => n > 0).map(([n, u]) => n + u).join(" ");
}

// One account's segment: its rows, or without fresh numbers a state: "login" when the 계정 panel last saw it logged out, else "none". resets: reset times (ms) for the tooltip.
export function accountSegment(acct, raw, logins, now) {
  const rows = parseUsage(raw, now);
  const resets = {};
  if (rows) try { for (const l of JSON.parse(raw).limits) if (LABEL[l?.kind]) resets[LABEL[l.kind]] = Math.max(0, Date.parse(l.resetsAt ?? "") || 0); } catch {}
  const out = logins && logins[acct.id ?? "default"] === false;
  return { ...acct, rows, resets, state: rows ? "ok" : out ? "login" : "none" };
}

// Compact text of a segment: "기본 5h 2%·7d 25%", "개인 로그인 필요", "개인 사용률 없음" (same as inbox usageSegText).
export function segmentText(seg) {
  return `${seg.name} ${seg.rows ? seg.rows.map((r) => `${r.label} ${r.percent}%`).join("·") : STATE_TEXT[seg.state] ?? STATE_TEXT.none}`;
}

// Tooltip: one line per account (numbers, time left until each reset, the file read).
export function segmentsTip(segs, now) {
  const file = (d) => `${String(d ?? "").replace(/\/+$/, "")}/usage-limits.json`.replace(/^\/(?:Users|home)\/[^/]+(?=\/)/, "~");
  return (segs ?? []).map((s) => {
    let body;
    if (s.rows) {
      const left = s.rows.filter((r) => s.resets?.[r.label]).map((r) => { const l = timeLeft(s.resets[r.label], now); return l ? `${r.label} 초기화까지 ${l}` : `${r.label} 초기화 시각이 지났습니다`; });
      body = `${s.rows.map((r) => `${r.label} ${r.percent}%`).join(" · ")} · ${left.length ? left.join(" · ") : "초기화 시각 정보가 없습니다"}`;
    } else body = s.state === "login" ? "로그인되지 않은 계정입니다(계정 패널 기준)" : "사용률을 알 수 없습니다: 이 계정 세션이 아직 기록하지 않았거나 10분 넘게 갱신되지 않았습니다";
    return `${s.label}${s.selected ? "(새 세션에 사용)" : ""}: ${body} — ${file(s.dir)}`;
  }).join("\n");
}

// agent-usage.cjs's answer -> the Codex cards that have numbers, as segments {name, label, selected, rows [{label, percent}], resets {label: ms}}.
// One card is named "Codex"; several keep their account names.
export function codexSegments(stdout) {
  let a = null;
  try { a = JSON.parse(String(stdout ?? "")); } catch { return []; }
  const cards = (Array.isArray(a?.cards) ? a.cards : []).filter((c) => c?.kind === "codex" && Array.isArray(c.rows) && c.rows.length);
  return cards.slice(0, ACCTS_MAX).map((c) => {
    const rows = c.rows.filter((r) => r && Number.isFinite(r.percent)).slice(0, 3).map((r) => ({ label: String(r.short || r.name || ""), percent: r.percent }));
    const resets = {};
    for (const r of c.rows) if (r?.resetsAt && (r.short || r.name)) resets[r.short || r.name] = r.resetsAt;
    const label = String(c.label ?? "").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 40);
    return { name: label, label: `Codex ${label}`.trim(), selected: Boolean(c.selected), rows, resets, plan: String(c.plan ?? "") };
  }).filter((s) => s.rows.length);
}

// Tooltip of the Codex part: one line per account with reset times; the numbers are as of that account's last Codex reply.
export function codexTip(segs, now) {
  return (segs ?? []).map((s) => {
    const left = s.rows.filter((r) => s.resets?.[r.label]).map((r) => { const l = timeLeft(s.resets[r.label], now); return l ? `${r.label} 초기화까지 ${l}` : `${r.label} 초기화 시각이 지났습니다`; });
    return `${s.label}${s.plan ? ` (${s.plan})` : ""}: ${s.rows.map((r) => `${r.label} ${r.percent}%`).join(" · ")}${left.length ? ` · ${left.join(" · ")}` : ""} — Codex 마지막 응답 기준`;
  }).join("\n");
}

export default class UsageStatus extends View {
  init(_props, cx) {
    this.usage = null;
    this.why = { state: "missing" };
    this.segs = []; // #206: per-account segments; [] keeps the old single-account view
    this.codex = []; // Codex accounts with numbers (codexSegments); [] shows no Codex part
    cx.spawn(async (cx) => {
      for (;;) {
        let raw = null, store = null, cache = null;
        try { raw = await readTextFile(`${home()}/.claude/usage-limits.json`); } catch {}
        try { store = await readTextFile(`${home()}/${STORE_FILE}`); } catch {}
        const now = Date.now();
        const u = usageState(raw, now);
        this.usage = u.rows ?? null;
        this.why = u;
        const accts = accountList(store, home());
        if (accts.length) try { cache = await readTextFile(`${home()}/${LOGIN_CACHE}`); } catch {}
        const logins = loginMap(cache);
        const segs = [];
        for (const a of accts) {
          let r = raw;
          if (a.id) { r = null; try { r = await readTextFile(`${a.dir}/usage-limits.json`); } catch {} }
          segs.push(accountSegment(a, r, logins, now));
        }
        this.segs = segs;
        try { this.codex = codexSegments((await exec("node", [`${appHome()}/mods/usage-status/agent-usage.cjs`], { timeout: 20000 }))?.stdout); } catch { this.codex = []; }
        cx.notify();
        await cx.sleep(REFRESH_MS);
      }
    });
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  // #206: with several accounts, numbers only and no bars, kept narrow. The account picked for new sessions (계정 panel "새 세션에 사용") is emphasized:
  // the bottom bar has no session context, so the account the next session will use is the most useful reference.
  accountsView(t) {
    const row = h_flex().id("usage-accounts").gap(6).items_center().tooltip(segmentsTip(this.segs, Date.now())).child(div().text_color(t.dim).child("Claude"));
    return this.segs.reduce((el, s, i) => {
      let seg = h_flex().gap(4).items_center().child(div().max_w(80).truncate().text_color(s.selected ? t.foreground : t.dim).when(s.selected, (x) => x.font_semibold()).child(s.name));
      if (!s.rows) seg = seg.child(div().text_color(s.state === "login" ? t.blocked : t.dim).child(STATE_TEXT[s.state] ?? STATE_TEXT.none));
      else seg = s.rows.reduce((x, u) => x.child(div().text_color(t.dim).child(u.label)).child(div().text_color(u.percent >= WARN ? t.blocked : t.muted).child(`${u.percent}%`)), seg);
      return el.when(i > 0, (x) => x.child(div().text_color(t.border).child("|"))).child(seg);
    }, row);
  }

  usageView(t) {
    if (this.segs?.length) return this.accountsView(t);
    const row = h_flex().gap(8).items_center().child(div().text_color(t.dim).child("Claude"));
    if (!this.usage) {
      const hint = unknownHint(this.why);
      return row.child("Unknown").when(Boolean(hint), (el) => el.child(div().text_color(t.dim).child(`· ${hint}`)));
    }
    return this.usage.reduce((el, u) => {
      const warn = u.percent >= WARN;
      const color = warn ? t.blocked : t.muted; // 라벨·퍼센트 색
      const fill = warn ? t.blocked : t.foreground; // 채운 선은 테마에서 가장 또렷한 글자색(foreground), 빈 선(track)은 훨씬 어두운 t.border
      return el.child(h_flex().gap(5).items_center()
        .child(div().text_color(t.dim).child(u.label))
        .child(div().flex_none().w(TRACK_W).h(TRACK_H).rounded(TRACK_H).bg(t.border)
          .child(div().h(TRACK_H).w(fillWidth(u.percent)).rounded(TRACK_H).bg(fill)))
        .child(div().text_color(color).child(`${u.percent}%`)));
    }, row);
  }

  // The Codex part after the Claude one: "Codex 5h ▬ 5% 7d ▬ 3%" (bars like the single Claude view), or numbers only per account when there are several.
  codexView(t) {
    const segs = this.codex ?? [];
    const row = h_flex().id("usage-codex").gap(6).items_center().tooltip(codexTip(segs, Date.now())).child(div().text_color(t.dim).child("Codex"));
    if (segs.length === 1) return segs[0].rows.reduce((el, u) => el.child(this.bar(t, u)), row.gap(8));
    return segs.reduce((el, s, i) => {
      const seg = s.rows.reduce((x, u) => x.child(div().text_color(t.dim).child(u.label)).child(div().text_color(u.percent >= WARN ? t.blocked : t.muted).child(`${u.percent}%`)),
        h_flex().gap(4).items_center().child(div().max_w(80).truncate().text_color(s.selected ? t.foreground : t.dim).when(s.selected, (x) => x.font_semibold()).child(s.name)));
      return el.when(i > 0, (x) => x.child(div().text_color(t.border).child("|"))).child(seg);
    }, row);
  }

  bar(t, u) {
    const warn = u.percent >= WARN;
    return h_flex().gap(5).items_center()
      .child(div().text_color(t.dim).child(u.label))
      .child(div().flex_none().w(TRACK_W).h(TRACK_H).rounded(TRACK_H).bg(t.border)
        .child(div().h(TRACK_H).w(fillWidth(u.percent)).rounded(TRACK_H).bg(warn ? t.blocked : t.foreground)))
      .child(div().text_color(warn ? t.blocked : t.muted).child(`${u.percent}%`));
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} agents`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} needs you`))))
      .child(div().flex_1())
      .child(this.usageView(t))
      .when(Boolean(this.codex?.length), (el) => el.child(div().text_color(t.border).child("|")).child(this.codexView(t)))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
