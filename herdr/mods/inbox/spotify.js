// #299: the pure parts of the Spotify now-playing card (see spotifycard.js): the osascript scripts, their output, the clock text, the artwork name.
// Nothing here touches the app, so a node test can import it.

// `is running` keeps the query from launching Spotify; "off" means it is not running.
export const NOW_PLAYING_SCRIPT = `if application "Spotify" is running then
tell application "Spotify" to return (player state as string) & "|" & (name of current track) & "|" & (artist of current track) & "|" & (player position) & "|" & (duration of current track) & "|" & (artwork url of current track) & "|" & (id of current track)
else
return "off"
end if`;

const CONTROLS = { playpause: "playpause", next: "next track", previous: "previous track" };
export function controlScript(action) {
  const verb = CONTROLS[action];
  return verb ? `if application "Spotify" is running then tell application "Spotify" to ${verb}` : null;
}

// Only a real track gets a list entry and a play command; local files, episodes and ads have other ids.
const TRACK_ID = /^spotify:track:[A-Za-z0-9]{10,40}$/;
export const trackIdOk = (id) => typeof id === "string" && TRACK_ID.test(id);
// `play track` brings the Spotify window to the front and turns shuffle off: the script puts back the app that was in front (only if Spotify took
// its place within ~1.5 s) and the shuffle setting.
export const playTrackScript = (id) => (trackIdOk(id) ? `if application "Spotify" is running then
set f to (path to frontmost application as text)
tell application "Spotify"
set s to shuffling
play track "${id}"
end tell
repeat 15 times
delay 0.1
set n to (path to frontmost application as text)
if n is not f and n ends with "Spotify.app:" then
tell application f to activate
exit repeat
end if
end repeat
tell application "Spotify" to if shuffling is not s then set shuffling to s
end if` : null);

const toNumber = (text) => {
  const n = Number(String(text ?? "").trim().replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? n : 0;
};

// "state|name|artist|position(s)|duration(ms)|artwork url|track id" -> {state, name, artist, position, duration, art, id}, or null when there is nothing to show
// (not running, stopped, no track, an error text). The four fields on the right are fixed; a "|" in a title or an artist lands in the name. id is null unless it is a track id.
export function parseNowPlaying(out) {
  const parts = String(out ?? "").trim().split("|");
  if (parts.length < 7) return null;
  const state = parts[0].trim();
  if (state !== "playing" && state !== "paused") return null;
  const id = parts[parts.length - 1].trim();
  const art = parts[parts.length - 2].trim();
  const duration = toNumber(parts[parts.length - 3]) / 1000;
  const position = toNumber(parts[parts.length - 4]);
  const middle = parts.slice(1, -4);
  const artist = middle.length > 1 ? middle[middle.length - 1].trim() : "";
  const name = (middle.length > 1 ? middle.slice(0, -1) : middle).join("|").trim();
  if (!name) return null;
  return { state, name, artist, position: duration > 0 ? Math.min(position, duration) : position, duration, art, id: trackIdOk(id) ? id : null };
}

export const RECENT_CAP = 20;
// The new entry goes first, an older one with the same id is dropped, the list is cut to cap. Returns a new list.
export const pushRecent = (list, entry, cap = RECENT_CAP) => [entry, ...list.filter((e) => e.id !== entry.id)].slice(0, cap);
// The stored list's text -> entries; anything missing, corrupt or not a track becomes nothing.
export function parseRecent(text, cap = RECENT_CAP) {
  let raw;
  try { raw = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const list = [];
  for (const e of raw) {
    if (!e || typeof e !== "object" || !trackIdOk(e.id) || seen.has(e.id) || typeof e.name !== "string" || !e.name) continue;
    seen.add(e.id);
    list.push({ id: e.id, name: e.name, artist: typeof e.artist === "string" ? e.artist : "", art: artOk(e.art) ? e.art : "" });
  }
  return list.slice(0, cap);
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

// The picture files to keep: the current track's and the list's. Everything else named sp-*.jpg may go.
export const keepArtFiles = (currentArt, list) => [currentArt, ...list.map((e) => e.art)].map(artFile).filter(Boolean);
