// notion.cjs: uploads one memo to a Notion page through the Notion API, for the memo mod (#165). memo.cjs runs it.
// Login is an internal-integration token the person saves in the memo settings (config.json, owner-only file). The token is only sent to api.notion.com
// as an Authorization header: it is never printed, returned to the screen, or put in an error message.
// The target is a page (the memo becomes a child page of it) or a database (the memo becomes a new row; properties are filled from `이름: 값` lines under the memo title).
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
  if (!m || (/^https?:/i.test(s) && !/^https:\/\/([a-z0-9-]+\.)?notion\.(so|site|com)\//i.test(s))) throw new Error("노션 페이지 주소(또는 페이지 ID)가 올바르지 않습니다");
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
// Property lines: right under the title line, `이름: 값` lines whose name is a property of the database (case-insensitive, name before the first ":" or "：").
// They fill that property by its type and are left out of the page body. Only used for a database target (schema = {name: type}).
const URL_RE = /https?:\/\/[^\s<>"')\]]+/;
const MEMO_NAMES = new Set(["memo", "메모", "내용", "노트", "note", "notes"]);
const URL_NAMES = new Set(["url", "링크", "link", "주소"]);
function propValue(type, raw) {
  const v = String(raw ?? "").trim();
  if (!v && type !== "checkbox") return null;
  if (type === "url") return { url: v };
  if (type === "select") return { select: { name: v.replace(/,/g, " ") } };
  if (type === "status") return { status: { name: v } };
  if (type === "multi_select") return { multi_select: v.split(/\s*,\s*/).filter(Boolean).map((name) => ({ name })) };
  if (type === "rich_text") return { rich_text: richText(v) };
  if (type === "number") { const n = Number(v.replace(/,/g, "")); return Number.isFinite(n) ? { number: n } : null; }
  if (type === "checkbox") return { checkbox: /^(true|yes|y|1|o|ㅇ|예|네|체크|완료|v|✓|✔|x)$/i.test(v) };
  if (type === "date") return { date: { start: v } };
  if (type === "email") return { email: v };
  if (type === "phone_number") return { phone_number: v };
  return null;
}
function memoToPage(title, text, schema = null, picks = null) {
  const lines = String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const i = lines.findIndex((l) => l.trim());
  let rest = i >= 0 ? lines.slice(i + 1) : [];
  if (i >= 0 && !/^#\s+/.test(lines[i]) && !schema) rest = lines; // a page target keeps the whole text when there is no # title
  if (i >= 0 && !/^#\s+/.test(lines[i]) && schema) rest = lines.slice(i + 1);
  const explicit = {}, derived = {}, filled = [];
  if (schema) {
    const byName = new Map(Object.entries(schema.props).map(([n, t]) => [n.toLowerCase(), [n, t]]));
    while (rest.length && !rest[0].trim()) rest.shift();
    while (rest.length) {
      const m = /^\s*([^:：\n]{1,60}?)\s*[:：]\s*(.*)$/.exec(rest[0]);
      const hit = m && byName.get(m[1].trim().toLowerCase());
      if (!hit || hit[0] === schema.titleProp) break;
      const val = propValue(hit[1], m[2]);
      if (val) { explicit[hit[0]] = val; filled.push(`${hit[0]}: ${clip(m[2], 40)}`); }
      rest.shift();
    }
  }
  if (schema) {
    // Choice-like properties (select, multi_select, status, checkbox, date, number...) are also read from lines further down, outside code fences;
    // text and url properties are only read right under the title, since such lines are common in ordinary prose.
    const LOOSE = new Set(["select", "multi_select", "status", "checkbox", "date", "number", "email", "phone_number"]);
    const byLower = new Map(Object.entries(schema.props).map(([n, t]) => [n.toLowerCase(), [n, t]]));
    let fence = false;
    rest = rest.filter((l) => {
      if (/^\s*(```|~~~)/.test(l)) { fence = !fence; return true; }
      if (fence) return true;
      const m = /^\s*([^:：\n]{1,60}?)\s*[:：]\s*(.+?)\s*$/.exec(l);
      const hit = m && byLower.get(m[1].trim().toLowerCase());
      if (!hit || !LOOSE.has(hit[1]) || hit[0] in explicit) return true;
      const val = propValue(hit[1], m[2]);
      if (!val) return true;
      explicit[hit[0]] = val; filled.push(`${hit[0]}: ${clip(m[2], 40)}`);
      return false;
    });
  }
  if (schema && picks) {
    // Choices made in the app (a list of option names per property) replace what the memo lines said; an empty list clears the property.
    for (const [n, names] of Object.entries(picks)) {
      const ty = schema.props[n];
      if (!Array.isArray(names) || !["select", "multi_select", "status"].includes(ty)) continue;
      const i = filled.findIndex((x) => x.startsWith(n + ":"));
      if (i >= 0) filled.splice(i, 1);
      delete explicit[n];
      const list = names.map(String).filter(Boolean);
      if (!list.length) continue;
      explicit[n] = ty === "multi_select" ? { multi_select: list.map((name) => ({ name })) } : { [ty]: { name: list[0].replace(/,/g, " ") } };
      filled.push(`${n}: ${clip(list.join(", "), 40)}`);
    }
  }
  const body = rest.join("\n");
  const blocks = markdownToBlocks(body);
  if (blocks.length > MAX_BLOCKS) throw new Error(`블록이 너무 많습니다(${MAX_BLOCKS}개까지). 메모를 나누어 올리세요`);
  const t = clip(title, 200) || "제목 없음";
  if (schema) {
    // Not given on a line: a text property called memo/메모 gets the body, a url property called URL/링크 gets the first link of the body. Only when a row is created.
    for (const [n, ty] of Object.entries(schema.props)) {
      if (n in explicit || n === schema.titleProp) continue;
      const k = n.toLowerCase();
      if (ty === "rich_text" && MEMO_NAMES.has(k) && body.trim()) { derived[n] = { rich_text: richText(Array.from(body.trim()).slice(0, 1990).join("")) }; filled.push(`${n}: 본문`); }
      else if (ty === "url" && URL_NAMES.has(k)) { const u = URL_RE.exec(body)?.[0]; if (u) { derived[n] = { url: u }; filled.push(`${n}: ${clip(u, 40)}`); } }
    }
  }
  return { title: t, blocks, explicit, derived, filled };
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

// Reads the target (checks the token and that the integration is connected to it): a database -> {kind: "database", schema: {titleProp, props: {name: type}}}, else a page -> {kind: "page"}.
async function check(parentId, request) {
  const db = await request({ method: "GET", path: `/databases/${parentId}` });
  if (db.status === 200 && db.json?.properties) {
    const props = {}, options = {};
    let titleProp = "";
    for (const [n, p] of Object.entries(db.json.properties)) {
      props[n] = p?.type;
      if (p?.type === "title") titleProp = n;
      const list = p?.[p?.type]?.options;
      if (["select", "multi_select", "status"].includes(p?.type) && Array.isArray(list)) options[n] = list.map((o) => String(o?.name ?? "")).filter(Boolean);
    }
    if (!titleProp) throw new Error("이 데이터베이스에는 제목 속성이 없어 올릴 수 없습니다");
    return { ok: true, kind: "database", schema: { titleProp, props, options } };
  }
  must(await request({ method: "GET", path: `/pages/${parentId}` }), "page");
  return { ok: true, kind: "page" };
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
// Uploads a memo page ({title, blocks, explicit, derived} from memoToPage). `target` = {parentId, pageId, kind, schema}; pageId = the page remembered for this memo ("" = none).
// Creates a child page / a database row, or replaces the content of the remembered page (a page that is gone or archived is created again). Returns {pageId, url, created}.
async function upload({ parentId, pageId, kind = "page", schema = null }, { title, blocks, explicit = {}, derived = {} }, request) {
  const titleKey = kind === "database" ? schema.titleProp : "title";
  const titleProp = { [titleKey]: { title: richText(title) } };
  if (pageId) {
    const cur = await request({ method: "GET", path: `/pages/${pageId}` });
    const gone = cur.status === 404 || (cur.status === 200 && (cur.json?.archived || cur.json?.in_trash));
    if (!gone) {
      must(cur, "page");
      must(await request({ method: "PATCH", path: `/pages/${pageId}`, body: { properties: { ...titleProp, ...(kind === "database" ? explicit : {}) } } }), "page");
      for (const b of await listChildren(pageId, request)) must(await request({ method: "DELETE", path: `/blocks/${b}` }), "block");
      await appendBlocks(pageId, blocks, request);
      return { pageId, url: safeUrl(cur.json?.url), created: false };
    }
  }
  const first = blocks.slice(0, MAX_BLOCKS_PER_CALL);
  const parent = kind === "database" ? { database_id: parentId } : { page_id: parentId };
  const properties = kind === "database" ? { ...derived, ...explicit, ...titleProp } : titleProp;
  const j = must(await request({ method: "POST", path: "/pages", body: { parent, properties, children: first } }), "page");
  if (!j?.id) throw new Error("노션이 만든 페이지를 알려 주지 않았습니다");
  await appendBlocks(j.id, blocks.slice(MAX_BLOCKS_PER_CALL), request);
  return { pageId: j.id, url: safeUrl(j.url), created: true };
}
const safeUrl = (u) => (typeof u === "string" && /^https:\/\/([a-z0-9-]+\.)?notion\.so\//i.test(u) ? u : "");
const makeRequest = (token) => (r) => realRequest({ ...r, token });

// Sends a page/row to Notion's trash (restorable there). A page that is already gone or in the trash counts as done.
async function trash(pageId, request) {
  const cur = await request({ method: "GET", path: `/pages/${pageId}` });
  if (cur.status === 404 || (cur.status === 200 && (cur.json?.archived || cur.json?.in_trash))) return { trashed: false };
  must(cur, "page");
  must(await request({ method: "PATCH", path: `/pages/${pageId}`, body: { archived: true } }), "page");
  return { trashed: true };
}

module.exports = { trash, MAX_UPLOAD_BYTES, parsePageId, checkToken, richText, markdownToBlocks, memoToPage, mapError, check, upload, makeRequest };
