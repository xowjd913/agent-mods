// #299: the pure parts of the Spotify now-playing card (see spotifycard.js): the osascript scripts, their output, the clock text, the artwork name.
// Nothing here touches the app, so a node test can import it.

// `is running` keeps the query from launching Spotify; "off" means it is not running.
export const NOW_PLAYING_SCRIPT = `if application "Spotify" is running then
tell application "Spotify" to return (player state as string) & "|" & (name of current track) & "|" & (artist of current track) & "|" & (player position) & "|" & (duration of current track) & "|" & (artwork url of current track)
else
return "off"
end if`;

const CONTROLS = { playpause: "playpause", next: "next track", previous: "previous track" };
export function controlScript(action) {
  const verb = CONTROLS[action];
  return verb ? `if application "Spotify" is running then tell application "Spotify" to ${verb}` : null;
}

const toNumber = (text) => {
  const n = Number(String(text ?? "").trim().replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

// "state|name|artist|position(s)|duration(ms)|artwork url" -> {state, name, artist, position, duration, art}, or null when there is nothing to show
// (not running, stopped, no track, an error text). The three fields on the right are fixed; a "|" in a title or an artist lands in the name.
export function parseNowPlaying(out) {
  const parts = String(out ?? "").trim().split("|");
  if (parts.length < 6) return null;
  const state = parts[0].trim();
  if (state !== "playing" && state !== "paused") return null;
  const art = parts[parts.length - 1].trim();
  const duration = toNumber(parts[parts.length - 2]) / 1000;
  const position = toNumber(parts[parts.length - 3]);
  const middle = parts.slice(1, -3);
  const artist = middle.length > 1 ? middle[middle.length - 1].trim() : "";
  const name = (middle.length > 1 ? middle.slice(0, -1) : middle).join("|").trim();
  if (!name) return null;
  return { state, name, artist, position: duration > 0 ? Math.min(position, duration) : position, duration, art };
}

// One osascript run ({code, stdout, stderr} from exec, or null when it threw or timed out) -> {info, err, denied}. `err` is a short reason
// for the log when nothing can be shown for a failure; `denied` marks the macOS Automation refusal (-1743), which only the person can lift.
export function readPoll(r, thrown) {
  if (!r) return { info: null, err: `no result${thrown ? `: ${String(thrown?.message ?? thrown).slice(0, 120)}` : ""}`, denied: false };
  if (r.code === 0) return { info: parseNowPlaying(r.stdout), err: null, denied: false };
  const text = String(r.stderr ?? r.stdout ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  return { info: null, err: `code ${r.code}: ${text}`, denied: /-1743|not authori[sz]ed/i.test(text) };
}

const clock = (seconds) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
export const fmtElapsed = (position) => clock(position);
export const fmtRemaining = (position, duration) => `−${clock(Math.max(0, Math.floor(duration) - Math.floor(position)))}`;
export const progressPct = (position, duration) => (duration > 0 ? Math.max(0, Math.min(100, (position / duration) * 100)) : 0);

// Only Spotify's own image host is fetched.
const ART_HOST = "https://i.scdn.co/";
export const artOk = (url) => typeof url === "string" && url.startsWith(ART_HOST) && url.length > ART_HOST.length && !/[\s\u0000-\u001F]/.test(url);
// The picture's file name: the URL's last path segment kept to [A-Za-z0-9]; null when the URL may not be fetched.
export function artFile(url) {
  if (!artOk(url)) return null;
  const id = url.split(/[?#]/)[0].split("/").pop().replace(/[^A-Za-z0-9]/g, "").slice(0, 64);
  return id ? `sp-${id}.jpg` : null;
}
