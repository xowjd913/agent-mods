#!/usr/bin/env node
"use strict";
// Makes the relay's Web Push (VAPID, RFC 8292) key pair: a P-256 key written to <outfile> (0600, never overwritten) as
// { public: <65-byte uncompressed point, base64url>, privateJwk: <JWK> }. Only the public key is printed.
//   node remote/tools/vapid-keys.cjs ~/.herdr-vapid.json
// Then: wrangler secret put VAPID_PUBLIC (the printed key) and VAPID_PRIVATE_JWK (the privateJwk as JSON) -- see remote/README.md.
const fs = require("fs");
const { webcrypto } = require("crypto");

const b64u = (buf) => Buffer.from(buf).toString("base64url");
async function makeVapid() {
  const k = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const privateJwk = await webcrypto.subtle.exportKey("jwk", k.privateKey);
  return { public: b64u(await webcrypto.subtle.exportKey("raw", k.publicKey)), privateJwk: { kty: privateJwk.kty, crv: privateJwk.crv, x: privateJwk.x, y: privateJwk.y, d: privateJwk.d } };
}
module.exports = { makeVapid };

if (require.main === module) {
  const out = process.argv[2];
  if (!out) { console.error("사용법: node remote/tools/vapid-keys.cjs <저장할 파일, 예: ~/.herdr-vapid.json>"); process.exit(2); }
  makeVapid().then((v) => {
    try { fs.writeFileSync(out, JSON.stringify(v, null, 2) + "\n", { flag: "wx", mode: 0o600 }); }
    catch (e) {
      if (e.code === "EEXIST") { console.error(`${out}이(가) 이미 있습니다. 덮어쓰지 않습니다(키를 바꾸면 휴대폰마다 알림을 다시 켜야 합니다).`); process.exit(1); }
      throw e;
    }
    console.log(`${out}에 저장했습니다(0600). 공개 키(VAPID_PUBLIC):\n${v.public}`);
  }).catch((e) => { console.error(e.message); process.exit(1); });
}
