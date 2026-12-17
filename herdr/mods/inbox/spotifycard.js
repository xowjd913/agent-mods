// #299: the Spotify now-playing card under the chat sidebar's agents list. A retained view of its own (cx.new from Inbox.init): its timer polls
// osascript and only its own `cx.notify()` redraws it, so the Inbox is never redrawn for a second tick. Absent (an empty box) unless Spotify
// is playing or paused on a track. macOS only: the Inbox creates it only there.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome, window } from "herdr";
import { NOW_PLAYING_SCRIPT, controlScript, readPoll, fmtElapsed, fmtRemaining, progressPct, artFile } from "./spotify.js";

const FAST_MS = 1000; // a card being drawn that plays
const SLOW_MS = 4000; // hidden, paused, or not mounted (nobody sees a change)
const SEEN_MS = 3500; // the card counts as mounted when it drew this lately
const REPOLL_MS = 300; // after a control press
const ART_RETRY_MS = 30000;
const HUNG_MS = 8000; // exec's own timeout is not trusted: a run that never settles would stop the card for good (tick lets go of it)
const STUCK_MS = 2500; // the card asked to be redrawn this long ago and its render never ran: the Inbox draws it instead (see inline)
const IMG_SUB = "data/inbox/img/";
// Fetches the picture to <dir>/<file> through a .part file, then drops the older sp-*.jpg. Arguments, never text spliced into the script.
const ART_SH = 'umask 077; d="$1"; f="$2"; mkdir -p "$d" && curl -fsSL --max-time 5 -o "$d/$f.part" "$3" && mv -f "$d/$f.part" "$d/$f" && find "$d" -maxdepth 1 -name "sp-*.jpg" ! -name "$f" -delete || { rm -f "$d/$f.part"; exit 1; }';

// The Inbox hands its palette and size function over here from its own render (a plain object, no bridge call): the card reads them when it draws.
// `log` is the Inbox's diag; `card` is the live card, so the Inbox can draw it inline when the card's own view does not get drawn.
export const spotifyStyle = { t: null, fz: (n) => n, log: null, card: null };
const log = (msg) => { try { spotifyStyle.log?.(`spotify: ${msg}`); } catch {} };

let flight = null; // one osascript at a time, shared by every copy of the card
let flightAt = 0;
function nowPlaying() {
  if (!flight) {
    flightAt = Date.now();
    const mine = Promise.resolve(exec("osascript", ["-e", NOW_PLAYING_SCRIPT], { timeout: 5000 })).then(readPoll, (e) => readPoll(null, e))
      .finally(() => { if (flight === mine) flight = null; });
    flight = mine;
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
    this.denied = false; // macOS refused the Apple Event: the card says so instead of staying empty
    this.logged = ""; // the last state written to the log
    this.wantAt = 0; // when the card last asked for a redraw with something to show
    this.drewAt = 0; // when its own render last ran with something to show
    this.drewLog = "";
    this.inline = false; // its own view does not get drawn: the Inbox draws body() inside the sidebar instead
    spotifyStyle.card = this;
    log("card created");
    cx.timer.every(FAST_MS, (c) => this.tick(c));
  }

  tick(cx) {
    if (window()?.visible === false) return;
    const now = Date.now();
    if (flight && now - flightAt > HUNG_MS) { log("osascript hung, let go"); flight = null; this.polling = false; }
    if (!this.inline && this.wantAt > this.drewAt && now - this.wantAt > STUCK_MS) { this.inline = true; log("card view not drawn: the sidebar draws it"); }
    const fast = this.info?.state === "playing" && now - this.drawnAt < SEEN_MS;
    if (now - this.pollAt < (fast ? FAST_MS : SLOW_MS) - 150) return;
    this.poll(cx);
  }

  async poll(cx) {
    if (this.polling) return;
    this.polling = true;
    this.pollAt = Date.now();
    try {
      const { info, err, denied } = await nowPlaying();
      this.info = info;
      this.denied = denied;
      const state = err ? `error ${err}` : info ? `${info.state} ${info.name}` : "nothing playing";
      if (state !== this.logged) { this.logged = state; log(state); }
      if (info) this.fetchArt(info.art, cx);
      const sig = this.sigOf(info);
      if (sig !== this.sig) { this.sig = sig; this.ask(cx); }
    } catch (e) { log(`poll failed: ${String(e?.message ?? e).slice(0, 120)}`); } finally { this.polling = false; }
  }

  shows() { return Boolean(this.info || this.denied); }

  ask(cx) {
    if (this.shows() && this.wantAt <= this.drewAt) this.wantAt = Date.now();
    try { cx.notify(); } catch {}
  }

  sigOf(info) {
    const { t, fz } = spotifyStyle;
    return [this.denied, info?.state, info?.name, info?.artist, Math.floor(info?.position ?? 0), info?.duration, this.art?.ready, t?.foreground, t?.raised, t?.accent, fz(100)].join("\u0001");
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
      .finally(() => { this.artBusy = false; art.at = Date.now(); if (art.ready && this.art === art) { this.sig = ""; this.ask(cx); } });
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
    const { t, fz } = spotifyStyle;
    const now = `${Boolean(this.info)}/${this.denied}/${Boolean(t)}/${this.inline}`;
    if (now !== this.drewLog) { this.drewLog = now; log(`render info=${Boolean(this.info)} denied=${this.denied} theme=${Boolean(t)} inline=${this.inline}`); }
    if (this.inline || !t) return div().flex_none().h(0);
    try {
      const el = this.body(t, fz);
      if (this.shows()) this.drewAt = this.drawnAt;
      return el;
    } catch (e) {
      log(`render failed: ${String(e?.message ?? e).slice(0, 160)}`);
      this.inline = true;
      return div().flex_none().h(0);
    }
  }

  // The card itself, or an empty box when there is nothing to show. The Inbox calls it too when it draws the card inline.
  body(t, fz) {
    const info = this.info;
    if (!info && this.denied) {
      return v_flex().id("sp-card").flex_none().m(6)
        .child(div().flex_none().p(8).rounded(10).bg(t.raised).border(1).border_color(t.border).text_size(fz(10.5)).text_color(t.muted)
          .tooltip("시스템 설정 > 개인정보 보호 및 보안 > 자동화에서 Herdr 아래 Spotify를 켜세요")
          .child("Spotify 제어 권한이 없어 재생 카드를 못 띄웁니다. 시스템 설정 > 개인정보 보호 및 보안 > 자동화에서 Herdr의 Spotify를 켜세요."));
    }
    if (!info) return div().flex_none().h(0);
    const side = fz(42);
    const art = this.art?.ready ? image(`${IMG_SUB}${this.art.file}`).w(side).h(side) : div().size_full().bg(t.chrome);
    return v_flex().id("sp-card").flex_none().m(6)
      .child(v_flex().flex_none().p(8).gap(6).rounded(10).bg(t.raised).border(1).border_color(t.border).shadow_md()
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
