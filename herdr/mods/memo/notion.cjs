// notion.cjs: uploads one memo to a Notion page through the Notion API, for the memo mod (#165). memo.cjs runs it.
// Login is an internal-integration token the person saves in the memo settings (config.json, owner-only file). The token is only sent to api.notion.com
// as an Authorization header: it is never printed, returned to the screen, or put in an error message.
// A memo becomes a child page of the configured parent page. The memo's page id is remembered, so uploading again replaces that page's content (an update).
// Every function that calls the API takes `request({method, path, body})` -> {status, json}, so tests can pass a mock and never touch Notion.
"use strict";

const API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const MAX_UPLOAD_BYTES = 1024 * 1024;
const MAX_TEXT = 2000; // Notion's limit of one rich_text content
const MAX_BLOCKS_PER_CALL = 100;
const MAX_BLOCKS = 1000;
const TIMEOUT_MS = 30000;

const LANGS = new Set(["javascript", "typescript", "python", "java", "c", "c++", "c#", "go", "rust", "ruby", "php", "swift", "kotlin", "shell", "bash", "json", "yaml", "html", "css", "sql", "markdown", "plain text", "diff", "xml"]);
const LANG_ALIAS = { js: "javascript", ts: "typescript", py: "python", sh: "shell", zsh: "shell", yml: "yaml", md: "markdown", cpp: "c++", cs: "c#", text: "plain text", txt: "plain text", "": "plain text" };

// ---- settings
// A pasted page URL (https://www.notion.so/Title-<32 hex>?v=..#..) or a bare id -> "8-4-4-4-12" id.
function parsePageId(raw) {
  const s = String(raw ?? "").trim();
  if (!s) throw new Error("올릴 노션 페이지 주소를 정하세요");
  const base = s.replace(/[?#].*$/, "").replace(/\/+$/, "");
  const m = /(?:^|[/-])([0-9a-f]{32})$|(?:^|\/)[^/]*?-?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(base);
  if (m) m[1] = (m[1] ?? m[2]).replace(/-/g, "");
  if (!m || (/^https?:/i.test(s) && !/^https:\/\/([a-z0-9-]+\.)?notion\.(so|site)\//i.test(s))) throw new Error("노션 페이지 주소(또는 페이지 ID)가 올바르지 않습니다");
  const h = m[1].toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function checkToken(raw) {
  const t = String(raw ?? "").trim();
  if (!/^[A-Za-z0-9_-]{20,300}$/.test(t)) throw new Error("노션 토큰이 올바르지 않습니다(secret_… 또는 ntn_… 로 시작하는 연동 토큰)");
  return t;
}
const clip = (s, n) => { const a = Array.from(String(s ?? "").replace(/\s+/g, " ").trim()); return a.length > n ? a.slice(0, n - 1).join("") + "…" : a.join(""); };

// ---- markdown -> blocks
function richText(text) {
  const chars = Array.from(String(text ?? ""));
  const out = [];
  for (let i = 0; i < chars.length; i += MAX_TEXT) out.push({ type: "text", text: { content: chars.slice(i, i + MAX_TEXT).join("") } });
  return out.length ? out : [];
}
const block = (type, text, extra = {}) => ({ object: "block", type, [type]: { rich_text: richText(text), ...extra } });

// Body text of the memo (the title line `# Title` becomes the page title, so it is dropped when it is the first heading) -> Notion blocks.
function markdownToBlocks(md) {
  const lines = String(md ?? "").replace(/^﻿/, "").split(/\r?\n/);
  const blocks = [];
  let para = [], fence = null, code = [];
  const flush = () => { if (para.length) { blocks.push(block("paragraph", para.join("\n"))); para = []; } };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (fence) {
      if (/^(```|~~~)\s*$/.test(line.trim())) {
        const lang = LANG_ALIAS[fence.lang] ?? (LANGS.has(fence.lang) ? fence.lang : "plain text");
        blocks.push(block("code", code.join("\n"), { language: lang }));
        fence = null; code = [];
      } else code.push(raw);
      continue;
    }
    const f = /^(```|~~~)\s*([\w+#-]*)/.exec(line.trim());
    if (f) { flush(); fence = { lang: f[2].toLowerCase() }; continue; }
    let m;
    if (!line.trim()) { flush(); continue; }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { flush(); blocks.push(block(`heading_${Math.min(m[1].length, 3)}`, m[2])); }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); blocks.push({ object: "block", type: "divider", divider: {} }); }
    else if ((m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line))) { flush(); blocks.push(block("to_do", m[2], { checked: m[1] !== " " })); }
    else if ((m = /^\s*[-*+]\s+(.*)$/.exec(line))) { flush(); blocks.push(block("bulleted_list_item", m[1])); }
    else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) { flush(); blocks.push(block("numbered_list_item", m[1])); }
    else if ((m = /^\s*>\s?(.*)$/.exec(line))) { flush(); blocks.push(block("quote", m[1])); }
    else para.push(line);
  }
  if (fence) blocks.push(block("code", code.join("\n"), { language: "plain text" }));
  flush();
  return blocks;
}
// Drops the first `# Title` line (it is the page title) and returns {title, blocks}. `title` is the memo title from memo.cjs.
function memoToPage(title, text) {
  const lines = String(text ?? "").replace(/^﻿/, "").split(/\r?\n/);
  const i = lines.findIndex((l) => l.trim());
  const body = i >= 0 && /^#\s+/.test(lines[i]) ? lines.slice(i + 1) : lines;
  const blocks = markdownToBlocks(body.join("\n"));
  if (blocks.length > MAX_BLOCKS) throw new Error(`블록이 너무 많습니다(${MAX_BLOCKS}개까지). 메모를 나누어 올리세요`);
  return { title: clip(title, 200) || "제목 없음", blocks };
}

// ---- running the API
// {status, json}. Never throws on HTTP errors; throws {kind: "network" | "timeout"} shaped errors as plain Error with .kind.
async function realRequest({ method, path, body, token }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(API + path, { method, signal: ctl.signal, headers: { Authorization: `Bearer ${token}`, "Notion-Version": NOTION_VERSION, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  } catch (e) {
    const err = new Error(e?.name === "AbortError" ? "노션 응답이 너무 늦습니다. 잠시 뒤 다시 하세요" : "노션에 연결하지 못했습니다. 인터넷 연결을 확인하세요");
    err.kind = e?.name === "AbortError" ? "timeout" : "network";
    throw err;
  } finally { clearTimeout(timer); }
}
function mapError(res, what) {
  const s = res.status, code = res.json?.code;
  if (s === 401) return "노션 토큰이 맞지 않습니다(401). 설정에서 토큰을 다시 넣으세요";
  if (s === 403) return "이 연동에는 권한이 없습니다(403). 연동 설정에서 ‘콘텐츠 삽입·업데이트’ 권한이 켜져 있는지 확인하세요";
  if (s === 404) return what === "page" ? "페이지를 찾지 못했습니다(404). 주소를 확인하고, 그 페이지의 ‘연결’ 메뉴에서 이 연동을 추가했는지 확인하세요" : "대상을 찾지 못했습니다(404)";
  if (s === 429) return "노션 요청이 너무 많습니다(429). 잠시 뒤 다시 하세요";
  if (s >= 500) return `노션 서버 오류입니다(${s}). 잠시 뒤 다시 하세요`;
  if (s === 400 || s === 409) return `노션이 요청을 받지 않았습니다(${s}${code ? ` ${code}` : ""}): ${clip(res.json?.message, 80)}`;
  return `노션 요청이 실패했습니다(${s})`;
}
const must = (res, what) => { if (res.status < 200 || res.status >= 300) throw new Error(mapError(res, what)); return res.json; };

// Reads the parent page (checks the token and that the integration is connected to the page). Returns {title-less ok}.
async function check(parentId, request) {
  must(await request({ method: "GET", path: `/pages/${parentId}` }), "page");
  return { ok: true };
}
async function listChildren(id, request) {
  const ids = [];
  let cursor = "";
  for (let n = 0; n < 50; n++) {
    const j = must(await request({ method: "GET", path: `/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}` }), "block");
    for (const b of j?.results ?? []) if (b?.id) ids.push(b.id);
    if (!j?.has_more || !j?.next_cursor) break;
    cursor = j.next_cursor;
  }
  return ids;
}
async function appendBlocks(id, blocks, request) {
  for (let i = 0; i < blocks.length; i += MAX_BLOCKS_PER_CALL)
    must(await request({ method: "PATCH", path: `/blocks/${id}/children`, body: { children: blocks.slice(i, i + MAX_BLOCKS_PER_CALL) } }), "block");
}
// Uploads {title, blocks}. `pageId` = the page remembered for this memo ("" = none). Creates a child page of `parentId`, or replaces the content of the remembered page
// (a page that is gone or archived is created again). Returns {pageId, url, created}.
async function upload({ parentId, pageId }, { title, blocks }, request) {
  if (pageId) {
    const cur = await request({ method: "GET", path: `/pages/${pageId}` });
    const gone = cur.status === 404 || (cur.status === 200 && (cur.json?.archived || cur.json?.in_trash));
    if (!gone) {
      must(cur, "page");
      must(await request({ method: "PATCH", path: `/pages/${pageId}`, body: { properties: { title: { title: richText(title) } } } }), "page");
      for (const b of await listChildren(pageId, request)) must(await request({ method: "DELETE", path: `/blocks/${b}` }), "block");
      await appendBlocks(pageId, blocks, request);
      return { pageId, url: safeUrl(cur.json?.url), created: false };
    }
  }
  const first = blocks.slice(0, MAX_BLOCKS_PER_CALL);
  const j = must(await request({ method: "POST", path: "/pages", body: { parent: { page_id: parentId }, properties: { title: { title: richText(title) } }, children: first } }), "page");
  if (!j?.id) throw new Error("노션이 만든 페이지를 알려 주지 않았습니다");
  await appendBlocks(j.id, blocks.slice(MAX_BLOCKS_PER_CALL), request);
  return { pageId: j.id, url: safeUrl(j.url), created: true };
}
const safeUrl = (u) => (typeof u === "string" && /^https:\/\/([a-z0-9-]+\.)?notion\.so\//i.test(u) ? u : "");
const makeRequest = (token) => (r) => realRequest({ ...r, token });

module.exports = { MAX_UPLOAD_BYTES, parsePageId, checkToken, richText, markdownToBlocks, memoToPage, mapError, check, upload, makeRequest };
