// #241: the pure part of the chat sidebar's "스페이스" section (the rows, the badge letter, the git tail). It imports no Herdr module, so the
// tests import it directly. The host's spaces() list is the input; the shipped spaces mod draws the same rows in the terminal sidebar.

// How often one folder's ahead/behind counts are read again (ms), and the git command that reads them (left = ahead, right = behind).
export const SP_GIT_MS = 30000;
export const AHEAD_BEHIND = ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"];

// The filter seam: which spaces the section lists. Local spaces only for now (machine null); remote machines widen this later.
export const localSpace = (s) => Boolean(s) && !s.machine;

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
        channel: mine.find((c) => c.po) ?? mine[0] ?? null,
      };
    });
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
