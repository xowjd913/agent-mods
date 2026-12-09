// #299: the Spotify now-playing card under the chat sidebar's agents list. A retained view of its own (cx.new from Inbox.init): its timer polls
// osascript and only its own `cx.notify()` redraws it, so the Inbox is never redrawn for a second tick. Absent (an empty box) unless Spotify
// is playing or paused on a track. macOS only: the Inbox creates it only there.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome, window } from "herdr";
import { NOW_PLAYING_SCRIPT, controlScript, parseNowPlaying, fmtElapsed, fmtRemaining, progressPct, artFile } from "./spotify.js";

const FAST_MS = 1000; // a card being drawn that plays
const SLOW_MS = 4000; // hidden, paused, or not mounted (nobody sees a change)
const SEEN_MS = 3500; // the card counts as mounted when it drew this lately
const REPOLL_MS = 300; // after a control press
const ART_RETRY_MS = 30000;
const IMG_SUB = "data/inbox/img/";
// Fetches the picture to <dir>/<file> through a .part file, then drops the older sp-*.jpg. Arguments, never text spliced into the script.
const ART_SH = 'umask 077; d="$1"; f="$2"; mkdir -p "$d" && curl -fsSL --max-time 5 -o "$d/$f.part" "$3" && mv -f "$d/$f.part" "$d/$f" && find "$d" -maxdepth 1 -name "sp-*.jpg" ! -name "$f" -delete || { rm -f "$d/$f.part"; exit 1; }';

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
      this.info = info;
      if (info) this.fetchArt(info.art, cx);
      const sig = this.sigOf(info);
      if (sig !== this.sig) { this.sig = sig; cx.notify(); }
    } catch {} finally { this.polling = false; }
  }

  sigOf(info) {
    const { t, fz } = spotifyStyle;
    return [info?.state, info?.name, info?.artist, Math.floor(info?.position ?? 0), info?.duration, this.art?.ready, t?.foreground, t?.raised, t?.accent, fz(100)].join("\u0001");
  }

  fetchArt(url, cx) {
    const file = artFile(url);
    if (!file) { this.art = null; return; }
    if (this.artBusy || (this.art?.file === file && (this.art.ready || Date.now() - this.art.at < ART_RETRY_MS))) return;
    const art = { file, ready: false, at: Date.now() };
    this.art = art;
    this.artBusy = true;
    exec("sh", ["-c", ART_SH, "sh", `${appHome()}/data/inbox/img`, file, url], { timeout: 10000 })
      .then((r) => { art.ready = r?.code === 0; }, () => {})
      .finally(() => { this.artBusy = false; art.at = Date.now(); if (art.ready && this.art === art) { this.sig = ""; cx.notify(); } });
  }

  control(action, cx) {
    const script = controlScript(action);
    if (!script) return;
    exec("osascript", ["-e", script], { timeout: 5000 }).catch(() => {}).finally(() => { try { cx.timer.after(REPOLL_MS, (c) => this.poll(c)); } catch {} });
  }

  btn(t, fz, id, icon, tip, action, main) {
    return div().id(id).flex_none().size(fz(main ? 30 : 26)).rounded(6).flex().items_center().justify_center().cursor_pointer()
      .on_mouse_down("left", (_e, c) => c.stop_propagation()).hover((s) => s.bg(t.hover)).on_click((_e, c) => this.control(action, c)).tooltip(tip)
      .child(svg(`mods/inbox/icons/${icon}.svg`).size(fz(main ? 17 : 15)).text_color(main ? t.foreground : t.muted).flex_none());
  }

  render(_cx) {
    this.drawnAt = Date.now();
    const info = this.info, { t, fz } = spotifyStyle;
    if (!info || !t) return div().flex_none().h(0);
    const side = fz(42);
    const art = this.art?.ready ? image(`${IMG_SUB}${this.art.file}`).w(side).h(side) : div().size_full().bg(t.chrome);
    return v_flex().id("sp-card").flex_none().child(div().flex_none().h(1).mx(8).mt(8).mb(2).bg(t.border))
      .child(v_flex().flex_none().mx(8).mt(6).p(8).gap(6).rounded(8).bg(t.raised)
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
          .child(this.btn(t, fz, "sp-prev", "skip-back", "이전 곡", "previous", false))
          .child(this.btn(t, fz, "sp-play", info.state === "playing" ? "pause" : "play", info.state === "playing" ? "일시정지" : "재생", "playpause", true))
          .child(this.btn(t, fz, "sp-next", "skip-forward", "다음 곡", "next", false))));
  }
}
