// #241: the pure part of the chat sidebar's "스페이스" section (the rows, the badge letter, the git tail). It imports no Herdr module, so the
// tests import it directly. The host's spaces() list is the input; the shipped spaces mod draws the same rows in the terminal sidebar.

// How often one folder's ahead/behind counts are read again (ms), and the git command that reads them (left = ahead, right = behind).
export const SP_GIT_MS = 30000;
export const AHEAD_BEHIND = ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"];

// The filter seam: which spaces a list keeps. localSpace: this computer's only (machine null; the git counts read only those folders);
// anySpace: every machine's (#243: the section lists remote machines' spaces too).
export const localSpace = (s) => Boolean(s) && !s.machine;
export const anySpace = (s) => Boolean(s);

// The rows of the section: the spaces `keep` accepts, in the host's index order, each with the channel that opens on a click (the first
// channel of that space, one with a PO first), else null. `spaces` / `channels` may be null (the list could not be read): no rows.
export function spaceRows(spaces, channels, keep = localSpace) {
  if (!Array.isArray(spaces)) return [];
  const chans = Array.isArray(channels) ? channels.filter((c) => c && !c.archived && c.space != null) : [];
  return spaces
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => s && s.id != null && keep(s))
    .sort((a, b) => order(a.s.index, a.i) - order(b.s.index, b.i) || a.i - b.i)
    .map(({ s }) => {
      const id = String(s.id);
      const mine = chans.filter((c) => String(c.space) === id);
      return {
        id,
        name: String(s.name ?? id),
        branch: typeof s.branch === "string" && s.branch ? s.branch : null,
        active: Boolean(s.active),
        status: s.status ?? null,
        folder: typeof s.folder === "string" && s.folder ? s.folder : null,
        machine: typeof s.machine === "string" && s.machine ? s.machine : null,
        channel: mine.find((c) => c.po) ?? mine[0] ?? null,
      };
    });
}
// #243: the section's rows grouped by machine: this computer first, then the remote machines by name. A remote machine is listed when it has
// spaces or when machines() reports its layout ready (connected, so its "+" can make one). With no remote machine there is one group with
// head false (the section looks as before: no machine sub-header). connected: this computer always; a remote machine when its layout is
// "ready", or, when machines() does not list it, when its spaces are in the list (they came from its layout).
export const LOCAL_LABEL = "이 컴퓨터";
export function spaceGroups(spaces, machines, channels) {
  const rows = spaceRows(spaces, channels, anySpace);
  const ms = Array.isArray(machines) ? machines.filter((m) => m && typeof m.name === "string" && m.name) : [];
  const layout = (name) => ms.find((m) => m.name === name)?.layout ?? null;
  const remote = [...new Set([...rows.map((r) => r.machine).filter(Boolean), ...ms.filter((m) => m.layout === "ready").map((m) => m.name)])].sort();
  if (!remote.length) return [{ machine: null, label: LOCAL_LABEL, connected: true, head: false, rows }];
  return [null, ...remote].map((m) => {
    const mine = rows.filter((r) => r.machine === m);
    const l = m == null ? "ready" : layout(m);
    return { machine: m, label: m ?? LOCAL_LABEL, connected: l === "ready" || (l == null && mine.length > 0), head: true, rows: mine };
  });
}

// #243: a drag of space `from` dropped on space `to` (ids as the rows carry them, strings): the space.move arguments, the host's own id and
// the 1-based index of the target in the host's full spaces() list (what the spaces mod sends), or null: the same space, an id not in the
// list, or two machines (a space moves only among its own machine's).
export function spaceMove(spaces, from, to) {
  if (!Array.isArray(spaces) || from == null || to == null || String(from) === String(to)) return null;
  const a = spaces.findIndex((s) => s && String(s.id) === String(from));
  const b = spaces.findIndex((s) => s && String(s.id) === String(to));
  if (a < 0 || b < 0 || (spaces[a].machine || null) !== (spaces[b].machine || null)) return null;
  return { id: spaces[a].id, index: b + 1 };
}
// Where the drop line of target `to` goes while `from` is dragged over it: "bottom" when moving down the list, "top" when moving up, else null.
export function spaceDropSide(spaces, from, to) {
  if (!spaceMove(spaces, from, to)) return null;
  const a = spaces.findIndex((s) => s && String(s.id) === String(from));
  const b = spaces.findIndex((s) => s && String(s.id) === String(to));
  return a < b ? "bottom" : "top";
}
const order = (index, i) => (Number.isFinite(Number(index)) && index != null ? Number(index) : 1e9 + i);

// The leading emoji of a space name (the same rule as the spaces mod's avatar), else its first letter uppercased, else "?".
const EMOJI = /^(?:[#*0-9]️?⃣|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=️)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))️?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:‍\p{Extended_Pictographic}️?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}‍])/u;
export function spaceBadge(name) {
  const s = String(name ?? "").trim();
  return EMOJI.exec(s)?.[0] ?? ([...s][0]?.toUpperCase() ?? "?");
}

// "branch ↑2 ↓5": the branch with its ahead / behind counts, a zero count left out. "" with no branch.
export function gitTail(o) {
  const branch = typeof o?.branch === "string" ? o.branch : "";
  if (!branch) return "";
  const n = (x) => (Number.isInteger(x) && x > 0 ? x : 0);
  return [branch, n(o.ahead) ? `↑${n(o.ahead)}` : "", n(o.behind) ? `↓${n(o.behind)}` : ""].filter(Boolean).join(" ");
}

// The output of AHEAD_BEHIND ("2\t5\n") as { ahead, behind }; anything else (no upstream, an error text) is null.
export function parseAheadBehind(stdout) {
  const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(String(stdout ?? ""));
  return m ? { ahead: Number(m[1]), behind: Number(m[2]) } : null;
}

// A space's stored color (shared("space.colors")[id]: an ANSI name or "#hex", as the spaces mod keeps it) as a 7-char hex, else null
// (the caller falls back to its own tint). The ANSI names map to the spaces mod's own marks first, then to the theme.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
export function spaceColor(stored, t) {
  if (typeof stored !== "string" || !stored) return null;
  const c = MARK[stored] ?? (stored.startsWith("#") ? stored : t?.[stored]);
  return typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c : null;
}

// The status dot of a row: the theme key of its color and its tooltip, or null (idle / unknown: no dot).
export function spaceStatus(status) {
  if (status === "blocked") return { key: "blocked", label: "기다림" };
  if (status === "working") return { key: "working", label: "작업 중" };
  if (status === "done") return { key: "done", label: "완료" };
  return null;
}

// ---- #362 스페이스 폴더: Herdr sets a space's folder only in space.new, so "폴더 바꾸기" makes a space in the new folder (the old one's name when someone
// named it), puts it in the old one's place, moves the old one's channels to it (inbox.cjs channel-space) and closes the old one only when no agent works there.
// A folder typed or picked for a space: trimmed, a leading "~" made `home`, trailing separators dropped (a bare root stays). "" when it is not an absolute path.
export function spaceFolder(folder, home = "") {
  let f = String(folder ?? "").trim();
  if (/^~([\\/]|$)/.test(f)) {
    const h = String(home ?? "").trim().replace(/[\\/]+$/, "");
    if (!/^(\/|[A-Za-z]:[\\/]?)/.test(h) && h !== "") return "";
    f = (h || "") + f.slice(1);
    if (!f) f = "/";
  }
  if (/[\x00-\x1f\x7f]/.test(f) || !/^(\/|[A-Za-z]:[\\/])/.test(f)) return "";
  const t = f.replace(/[\\/]+$/, "");
  return !t ? "/" : /^[A-Za-z]:$/.test(t) ? `${t}\\` : t;
}
// The folder a new coordinator or worker of space `sp` starts in. `folder` is only where Herdr opened the space, while an unnamed space shows
// "where its first terminal is now": when the two disagree, the ancestor of a terminal's folder that the shown name names wins (what the person sees). Pure.
export function spaceCwd(sp, panes, home = "") {
  const f = spaceFolder(sp?.folder || home, home);
  const name = String(sp?.name ?? "");
  const base = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (!sp || sp.named || !name || base(f) === name) return f;
  const tabs = (Array.isArray(sp.tabs) ? sp.tabs : []).filter((t) => t && t.id != null).sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0));
  for (const t of tabs) {
    for (const p of Array.isArray(panes) ? panes : []) {
      if (!p || !p.terminal || String(p.tab) !== String(t.id)) continue;
      let d = spaceFolder(p.cwd, home);
      while (d && d !== "/" && !/^[A-Za-z]:\\$/.test(d)) {
        if (base(d) === name) return d;
        const up = d.replace(/[\\/][^\\/]*$/, "");
        if (up === d) break;
        d = up || "/";
      }
    }
  }
  return f;
}
// An agent works in the space (working, or waiting on the person mid-task): closing it would end that work.
export const spaceBusy = (s) => s?.status === "working" || s?.status === "blocked";
// What "폴더 바꾸기" of space `id` to `folder` does: {from (the space), folder, args (space.new's), busy} or {error} (a Korean reason). Pure.
export function spaceFolderPlan(spaces, id, folder, home = "") {
  const from = (Array.isArray(spaces) ? spaces : []).find((s) => s && id != null && String(s.id) === String(id)) ?? null;
  if (!from) return { error: "그 스페이스를 찾지 못했습니다" };
  if (from.machine) return { error: "다른 컴퓨터의 스페이스는 폴더를 바꿀 수 없습니다" };
  const f = spaceFolder(folder, home);
  if (!f) return { error: "폴더 경로가 올바르지 않습니다. /로 시작하는 전체 경로를 쓰세요" };
  if (spaceFolder(from.folder || home, home) === f) return { error: "지금과 같은 폴더입니다" };
  return { from, folder: f, args: { folder: f, ...(from.named && from.name ? { name: String(from.name) } : {}) }, busy: spaceBusy(from) };
}
// The space a space.new just made: a local one whose id is not in `before`, the one in `folder` first; null while none shows yet.
export function spaceMade(spaces, before, folder, home = "") {
  const had = new Set((before ?? []).map(String));
  const fresh = (Array.isArray(spaces) ? spaces : []).filter((s) => s && s.id != null && !s.machine && !had.has(String(s.id)));
  return fresh.find((s) => spaceFolder(s.folder, home) === folder) ?? fresh[0] ?? null;
}
