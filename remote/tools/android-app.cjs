#!/usr/bin/env node
"use strict";
// #324: builds the phone app (remote/pwa) as an Android app (Trusted Web Activity) that opens the relay's page without a URL bar and
// shows its notifications as "Herdr", not Chrome. Uses Bubblewrap's library (@bubblewrap/core, installed into the work folder), the JDK
// that ships with Android Studio and the Android SDK (build-tools 36.1.0).
//   node remote/tools/android-app.cjs [--host <relay host>]   (default: the host in ~/.herdr-remote.json, never printed)
// Work folder ~/.herdr-remote-android (HERDR_ANDROID_DIR), 0700: the signing key (herdr.keystore) and its password (keystore.json, 0600)
// are made once and kept; every build bumps versionCode so the new APK installs over the old one. Output: <work>/herdr.apk.
// Then set the relay secret it prints (ANDROID_APP) so /.well-known/assetlinks.json vouches for the app -- see remote/README.md.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const http = require("http");
const { execFileSync } = require("child_process");

const PACKAGE = "dev.herdr.remote";
const ALIAS = "herdr";
const BUBBLEWRAP = "@bubblewrap/core@1.28.1";
const BUILD_TOOLS = "36.1.0"; // what that Bubblewrap version calls (zipalign, apksigner)
const HOST_RE = /^[a-z0-9.-]+(:\d+)?$/i;

// The Bubblewrap manifest fields we set on top of what it reads from the web manifest.
function twaFields(prev, keystore) {
  const versionCode = (Number(prev?.versionCode) || 0) + 1;
  return {
    packageId: PACKAGE, enableNotifications: true, fallbackType: "customtabs", generatorApp: "herdr-remote",
    signingKey: { path: keystore, alias: ALIAS }, appVersionCode: versionCode, appVersionName: `1.0.${versionCode}`,
  };
}
// "SHA256: AB:CD:..." from `keytool -list -v`.
function sha256Of(keytoolOut) {
  const m = /SHA-?256:\s*((?:[0-9A-F]{2}:){31}[0-9A-F]{2})/i.exec(keytoolOut);
  return m ? m[1].toUpperCase() : null;
}
function hostOf(argv, cfgFile) {
  const i = argv.indexOf("--host");
  if (i >= 0) return argv[i + 1];
  try { return JSON.parse(fs.readFileSync(cfgFile, "utf8")).host; } catch { return null; }
}
// The icons and web manifest come from this checkout (a local server for the build), so the app matches the repo even before a deploy.
function serveIcons(dir) {
  const srv = http.createServer((req, res) => {
    const f = path.join(dir, path.basename(decodeURIComponent(new URL(req.url, "http://x").pathname)));
    if (!/\.(png|json)$/.test(f) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": f.endsWith(".json") ? "application/json" : "image/png" }); fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok(srv)));
}
const firstDir = (list) => list.find((p) => p && fs.existsSync(p)) || null;
module.exports = { twaFields, sha256Of, hostOf, serveIcons, PACKAGE };

async function main() {
  const host = hostOf(process.argv, path.join(os.homedir(), ".herdr-remote.json"));
  if (!host || !HOST_RE.test(host)) throw new Error("릴레이 주소가 없습니다. 먼저 bridge pair를 하거나 --host <릴레이 주소>를 주세요.");
  const jdk = firstDir([process.env.HERDR_JDK, "/Applications/Android Studio.app/Contents/jbr"]);
  const sdk = firstDir([process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(os.homedir(), "Library/Android/sdk")]);
  if (!jdk) throw new Error("JDK를 찾지 못했습니다. Android Studio를 설치하거나 HERDR_JDK=<JDK 폴더>를 주세요.");
  if (!sdk || !fs.existsSync(path.join(sdk, "build-tools", BUILD_TOOLS))) throw new Error(`Android SDK build-tools ${BUILD_TOOLS}가 없습니다. Android Studio의 SDK Manager에서 설치하세요.`);
  const javaHome = process.platform === "darwin" ? path.join(jdk, "Contents/Home") : jdk;
  const keytool = path.join(javaHome, "bin/keytool");

  const work = process.env.HERDR_ANDROID_DIR || path.join(os.homedir(), ".herdr-remote-android");
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(path.join(work, "node_modules/@bubblewrap/core"))) {
    console.log(`${BUBBLEWRAP} 설치 중...`);
    execFileSync("npm", ["i", "--silent", "--no-audit", "--no-fund", "--prefix", work, BUBBLEWRAP], {
      stdio: "inherit", env: { ...process.env, npm_config_cache: path.join(work, "npm-cache") }, // ~/.npm may hold root-owned dirs
    });
  }
  const bw = require(path.join(work, "node_modules/@bubblewrap/core"));

  // Signing key: made once. Losing it means uninstalling the app on the phone before a newer build installs.
  const keystore = path.join(work, "herdr.keystore"), secretFile = path.join(work, "keystore.json");
  if (!fs.existsSync(keystore)) {
    fs.writeFileSync(secretFile, JSON.stringify({ password: crypto.randomBytes(18).toString("hex") }) + "\n", { mode: 0o600 });
    const pw = JSON.parse(fs.readFileSync(secretFile, "utf8")).password;
    execFileSync(keytool, ["-genkeypair", "-keystore", keystore, "-storetype", "PKCS12", "-alias", ALIAS, "-keyalg", "RSA", "-keysize", "2048",
      "-validity", "10000", "-dname", "CN=Herdr Remote", "-storepass:env", "HERDR_KS"], { env: { ...process.env, HERDR_KS: pw }, stdio: "ignore" });
    console.log(`서명 키를 만들었습니다: ${keystore}`);
  }
  const pw = JSON.parse(fs.readFileSync(secretFile, "utf8")).password;
  const fp = sha256Of(execFileSync(keytool, ["-list", "-v", "-keystore", keystore, "-alias", ALIAS, "-storepass:env", "HERDR_KS"], { env: { ...process.env, HERDR_KS: pw } }).toString());
  if (!fp) throw new Error("서명 키의 SHA-256 지문을 읽지 못했습니다.");

  const stateFile = path.join(work, "state.json");
  let prev = null; try { prev = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch {}
  const webManifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../pwa/manifest.json"), "utf8"));
  const twa = bw.TwaManifest.fromWebManifestJson(new URL(`https://${host}/manifest.json`), webManifest);
  Object.assign(twa, twaFields(prev, keystore));
  const icons = await serveIcons(path.join(__dirname, "../pwa")), base = `http://127.0.0.1:${icons.address().port}`;
  Object.assign(twa, { iconUrl: `${base}/icon-512.png`, maskableIconUrl: `${base}/icon-maskable-512.png`, monochromeIconUrl: undefined, webManifestUrl: new URL(`${base}/manifest.json`) });

  const project = path.join(work, "project");
  fs.rmSync(project, { recursive: true, force: true });
  fs.mkdirSync(project);
  console.log("안드로이드 프로젝트 만드는 중...");
  try { await new bw.TwaGenerator().createTwaProject(project, twa, new bw.ConsoleLog("generate")); } finally { icons.close(); }
  const config = new bw.Config(jdk, sdk);
  const sdkTools = new bw.AndroidSdkTools(process, config, new bw.JdkHelper(process, config)); // not create(): it wants sdkmanager, which Android Studio's SDK may lack
  process.chdir(project);
  console.log("빌드 중(처음에는 Gradle을 받느라 몇 분 걸립니다)...");
  await new bw.GradleWrapper(process, sdkTools, project).assembleRelease();
  const unsigned = path.join(project, "app/build/outputs/apk/release/app-release-unsigned.apk"), apk = path.join(work, "herdr.apk");
  execFileSync(path.join(sdk, "build-tools", BUILD_TOOLS, "zipalign"), ["-c", "-p", "4", unsigned], { stdio: "ignore" });
  execFileSync(path.join(sdk, "build-tools", BUILD_TOOLS, "apksigner"), ["sign", "--ks", keystore, "--ks-key-alias", ALIAS,
    "--ks-pass", "env:HERDR_KS", "--key-pass", "env:HERDR_KS", "--out", apk, unsigned], { env: { ...process.env, JAVA_HOME: javaHome, HERDR_KS: pw }, stdio: "ignore" });
  fs.writeFileSync(stateFile, JSON.stringify({ versionCode: twa.appVersionCode, fingerprint: fp }) + "\n");

  // a copy where the person can find it (the work folder is hidden); HERDR_APK_OUT moves it
  const out = process.env.HERDR_APK_OUT || path.join(os.homedir(), "Downloads", "herdr.apk");
  let shown = apk;
  try { fs.copyFileSync(apk, out); shown = out; } catch { /* no Downloads folder: the work-folder path is printed */ }
  console.log(`\nAPK: ${shown} (버전 ${twa.appVersionName})`);
  console.log(`릴레이 비밀값 ANDROID_APP (처음 한 번, 키가 바뀌면 다시):\n  ${PACKAGE}:${fp}`);
  console.log("  cd remote/relay && npx wrangler secret put ANDROID_APP   # 위 값을 붙여 넣기");
}

if (require.main === module) main().catch((e) => { console.error(e.message || e); process.exit(1); });
