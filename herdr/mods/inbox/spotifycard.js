// #299: the Spotify now-playing card under the chat sidebar's agents list. A retained view of its own (cx.new from Inbox.init): its timer polls
// osascript and only its own `cx.notify()` redraws it, so the Inbox is never redrawn for a second tick. Absent (an empty box) unless Spotify
// is playing or paused on a track. macOS only: the Inbox creates it only there.
// #302: it also keeps the recent tracks (data/inbox/spotify-recent.json) and, opened with the list button, shows them to pick one to play.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome, window, readTextFile, writeTextFile } from "herdr";
import { NOW_PLAYING_SCRIPT, controlScript, playTrackScript, parseNowPlaying, pushRecent, parseRecent, keepArtFiles, fmtElapsed, fmtRemaining, progressPct, artFile, artOk } from "./spotify.js";

const FAST_MS = 1000; // a card being drawn that plays
const SLOW_MS = 4000; // hidden, paused, or not mounted (nobody sees a change)
const SEEN_MS = 3500; // the card counts as mounted when it drew this lately
const REPOLL_MS = 300; // after a control press
const ART_RETRY_MS = 30000;
const IMG_SUB = "data/inbox/img/";
const IMG_DIR = () => `${appHome()}/data/inbox/img`;
const RECENT_FILE = () => `${appHome()}/data/inbox/spotify-recent.json`;
// Fetches the picture to <dir>/<file> through a .part file. Arguments, never text spliced into the script.
const ART_SH = 'umask 077; d="$1"; f="$2"; mkdir -p "$d" && curl -fsSL --max-time 5 -o "$d/$f.part" "$3" && mv -f "$d/$f.part" "$d/$f" || { rm -f "$d/$f.part"; exit 1; }';
// Deletes every sp-*.jpg in <dir> whose name is not among the remaining arguments.
const CLEAN_SH = 'd="$1"; shift; for f in "$d"/sp-*.jpg; do [ -e "$f" ] || continue; b="${f##*/}"; for k in "$@"; do [ "$k" = "$b" ] && continue 2; done; rm -f "$f"; done';
const LIST_SH = 'ls -1 "$1" 2>/dev/null';

// The Inbox hands its palette and size function over here from its own render (a plain object, no bridge call): the card reads them when it draws.
export const spotifyStyle = { t: null, fz: (n) => n };

let flight = null; // one osascript at a time, shared by every copy of the card
function nowPlaying() {
  if (!flight) {
    flight = exec("osascript", ["-e", NOW_PLAYING_SCRIPT], { timeout: 5000 })
      .then((r) => (r?.code === 0 ? parseNowPlaying(r.stdout) : null), () => null)
      .finally(() => { flight = null; });
  }
  return flight;
}

export class SpotifyCard extends View {
  init(_props, cx) {
    this.info = null; // the last parse; null: nothing to show
    this.sig = "";
    this.pollAt = 0;
    this.drawnAt = 0;
    this.polling = false;
    this.art = null; // {file, ready, at} of the picture being fetched or fetched
    this.artBusy = false;
    this.recent = []; // newest first, the list the button opens
    this.open = false;
    this.lastId = null; // the track id last put in the list
    this.have = new Set(); // sp-*.jpg names known to be on disk
    this.thumbBusy = false;
    this.thumbFailed = new Map(); // file -> when its fetch failed
    this.saving = false;
    this.saveWanted = false;
    this.dirReady = false;
    this.loading = readTextFile(RECENT_FILE()).then((text) => { this.recent = parseRecent(text); }, () => {});
    cx.timer.every(FAST_MS, (c) => this.tick(c));
  }

  tick(cx) {
    if (window()?.visible === false) return;
    const now = Date.now();
    const fast = this.info?.state === "playing" && now - this.drawnAt < SEEN_MS;
    if (now - this.pollAt < (fast ? FAST_MS : SLOW_MS) - 150) return;
    this.poll(cx);
  }

  async poll(cx) {
    if (this.polling) return;
    this.polling = true;
    this.pollAt = Date.now();
    try {
      const info = await nowPlaying();
      await this.loading;
      this.info = info;
      if (info) { this.fetchArt(info.art, cx); this.remember(info); }
      const sig = this.sigOf(info);
      if (sig !== this.sig) { this.sig = sig; cx.notify(); }
    } catch {} finally { this.polling = false; }
  }

  sigOf(info) {
    const { t, fz } = spotifyStyle;
    return [info?.state, info?.name, info?.artist, Math.floor(info?.position ?? 0), info?.duration, this.art?.ready, info?.id, this.open, this.have.size, this.recent.map((e) => e.id).join(","), t?.foreground, t?.raised, t?.accent, fz(100)].join("\u0001");
  }

  fetchArt(url, cx) {
    const file = artFile(url);
    if (!file) { this.art = null; return; }
    if (this.artBusy || (this.art?.file === file && (this.art.ready || Date.now() - this.art.at < ART_RETRY_MS))) return;
    const art = { file, ready: false, at: Date.now() };
    this.art = art;
    this.artBusy = true;
    exec("sh", ["-c", ART_SH, "sh", IMG_DIR(), file, url], { timeout: 10000 })
      .then((r) => { art.ready = r?.code === 0; if (art.ready) this.have.add(file); }, () => {})
      .finally(() => { this.artBusy = false; art.at = Date.now(); if (art.ready && this.art === art) { this.sig = ""; cx.notify(); } });
  }

  // A new valid track id goes to the front of the list; the file and the picture files follow only when the list really changed.
  remember(info) {
    if (!info.id || info.id === this.lastId) return;
    this.lastId = info.id;
    const next = pushRecent(this.recent, { id: info.id, name: info.name, artist: info.artist, art: artOk(info.art) ? info.art : "" });
    if (JSON.stringify(next) === JSON.stringify(this.recent)) return;
    this.recent = next;
    this.saveRecent();
    this.cleanArt(info.art);
  }

  saveRecent() {
    this.saveWanted = true;
    if (this.saving) return;
    this.saving = true;
    (async () => {
      try {
        if (!this.dirReady) { await exec("sh", ["-c", 'umask 077; mkdir -p "$1"', "sh", `${appHome()}/data/inbox`], { timeout: 5000 }); this.dirReady = true; }
        while (this.saveWanted) {
          this.saveWanted = false;
          const text = JSON.stringify(this.recent);
          const cur = await readTextFile(RECENT_FILE());
          if (cur !== text) await writeTextFile(RECENT_FILE(), text, cur);
        }
      } catch {} finally { this.saving = false; }
    })();
  }

  cleanArt(currentArt) {
    const keep = keepArtFiles(currentArt, this.recent);
    for (const file of [...this.have]) if (!keep.includes(file)) this.have.delete(file);
    exec("sh", ["-c", CLEAN_SH, "sh", IMG_DIR(), ...keep], { timeout: 10000 }).catch(() => {});
  }

  toggleList(cx) {
    this.open = !this.open;
    cx.notify();
    if (!this.open) return;
    exec("sh", ["-c", LIST_SH, "sh", IMG_DIR()], { timeout: 5000 })
      .then((r) => { if (r?.code === 0) for (const name of String(r.stdout).split("\n")) if (/^sp-[A-Za-z0-9]+\.jpg$/.test(name)) this.have.add(name); }, () => {})
      .finally(() => { this.sig = ""; cx.notify(); this.nextThumb(cx); });
  }

  // One missing thumbnail at a time, only while the list is open.
  nextThumb(cx) {
    if (!this.open || this.thumbBusy) return;
    const now = Date.now();
    const entry = this.recent.find((e) => { const f = artFile(e.art); return f && !this.have.has(f) && now - (this.thumbFailed.get(f) ?? 0) > ART_RETRY_MS; });
    if (!entry) return;
    const file = artFile(entry.art);
    this.thumbBusy = true;
    exec("sh", ["-c", ART_SH, "sh", IMG_DIR(), file, entry.art], { timeout: 10000 })
      .then((r) => { if (r?.code === 0) this.have.add(file); else this.thumbFailed.set(file, Date.now()); }, () => { this.thumbFailed.set(file, Date.now()); })
      .finally(() => { this.thumbBusy = false; this.sig = ""; try { cx.notify(); this.nextThumb(cx); } catch {} });
  }

  repoll(cx) { try { cx.timer.after(REPOLL_MS, (c) => this.poll(c)); } catch {} }

  control(action, cx) {
    const script = controlScript(action);
    if (!script) return;
    exec("osascript", ["-e", script], { timeout: 5000 }).catch(() => {}).finally(() => this.repoll(cx));
  }

  playTrack(id, cx) {
    const script = playTrackScript(id);
    if (!script) return;
    exec("osascript", ["-e", script], { timeout: 5000 }).catch(() => {}).finally(() => this.repoll(cx));
  }

  btn(t, fz, id, icon, tip, onClick, main, color) {
    return div().id(id).flex_none().size(fz(main ? 30 : 26)).rounded(6).flex().items_center().justify_center().cursor_pointer()
      .on_mouse_down("left", (_e, c) => c.stop_propagation()).hover((s) => s.bg(t.hover)).on_click((_e, c) => onClick(c)).tooltip(tip)
      .child(svg(`mods/inbox/icons/${icon}.svg`).size(fz(main ? 17 : 15)).text_color(color ?? (main ? t.foreground : t.muted)).flex_none());
  }

  row(t, fz, entry, index, playingId) {
    const file = artFile(entry.art);
    const side = fz(24);
    const thumb = file && this.have.has(file) ? image(`${IMG_SUB}${file}`).w(side).h(side) : div().size_full().bg(t.chrome);
    const now = entry.id === playingId;
    return h_flex().id(`sp-rec-${index}`).flex_none().min_w(0).gap(8).items_center().px(4).py(3).rounded(6).cursor_pointer()
      .on_mouse_down("left", (_e, c) => c.stop_propagation()).hover((s) => s.bg(t.hover)).on_click((_e, c) => this.playTrack(entry.id, c))
      .child(div().flex_none().w(side).h(side).rounded(4).overflow_hidden().child(thumb))
      .child(v_flex().flex_1().min_w(0)
        .child(div().min_w(0).truncate().text_size(fz(11)).text_color(now ? t.accent : t.foreground).child(entry.name))
        .child(div().min_w(0).truncate().text_size(fz(10)).text_color(t.muted).child(entry.artist || " ")))
      .child(now ? svg("mods/inbox/icons/play.svg").size(fz(11)).text_color(t.accent).flex_none() : div().flex_none());
  }

  list(t, fz, playingId) {
    const body = this.recent.length
      ? v_flex().id("sp-recent").flex_none().max_h(fz(220)).overflow_y_scrollbar().children(this.recent.map((e, i) => this.row(t, fz, e, i, playingId)))
      : div().flex_none().py(6).text_size(fz(10.5)).text_color(t.dim).child("아직 들은 곡이 없습니다");
    return v_flex().flex_none().gap(4)
      .child(div().flex_none().h(1).bg(t.border))
      .child(div().flex_none().px(4).text_size(fz(10)).font_semibold().text_color(t.muted).child("최근 들은 곡"))
      .child(body);
  }

  render(_cx) {
    this.drawnAt = Date.now();
    const info = this.info, { t, fz } = spotifyStyle;
    if (!info || !t) return div().flex_none().h(0);
    const side = fz(42);
    const art = this.art?.ready ? image(`${IMG_SUB}${this.art.file}`).w(side).h(side) : div().size_full().bg(t.chrome);
    const card = v_flex().flex_none().p(8).gap(6).rounded(10).bg(t.raised).border(1).border_color(t.border).shadow_md()
        .child(h_flex().flex_none().gap(8).items_center().min_w(0)
          .child(div().flex_none().w(side).h(side).rounded(6).overflow_hidden().child(art))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().min_w(0).truncate().text_size(fz(11.5)).font_semibold().text_color(t.foreground).child(info.name))
            .child(div().min_w(0).truncate().text_size(fz(10.5)).text_color(t.muted).child(info.artist || " "))))
        .child(div().flex_none().h(3).rounded(2).bg(t.border).overflow_hidden().child(div().h_full().rounded(2).bg(t.accent).w(`${progressPct(info.position, info.duration)}%`)))
        .child(h_flex().flex_none().justify_between().text_size(fz(10)).text_color(t.dim)
          .child(div().child(fmtElapsed(info.position)))
          .child(div().child(fmtRemaining(info.position, info.duration))))
        .child(h_flex().flex_none().gap(4).justify_center().items_center()
          .child(div().flex_1())
          .child(this.btn(t, fz, "sp-prev", "skip-back", "이전 곡", (c) => this.control("previous", c), false))
          .child(this.btn(t, fz, "sp-play", info.state === "playing" ? "pause" : "play", info.state === "playing" ? "일시정지" : "재생", (c) => this.control("playpause", c), true))
          .child(this.btn(t, fz, "sp-next", "skip-forward", "다음 곡", (c) => this.control("next", c), false))
          .child(h_flex().flex_1().justify_end().child(this.btn(t, fz, "sp-list", "list", "최근 들은 곡", (c) => this.toggleList(c), false, this.open ? t.accent : t.muted))));
    if (this.open) card.child(this.list(t, fz, info.id));
    return v_flex().id("sp-card").flex_none().m(6).child(card);
  }
}
