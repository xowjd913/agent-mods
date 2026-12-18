// node --test herdr/test/agent-cli.test.cjs
// 코디네이터·워커가 쓸 에이전트 CLI 설정(agent-cli.json)과 그 도우미(inbox/agent-cli.cjs). 임시 폴더만 쓴다.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const AK = require("../agent-kinds/agent-kinds.cjs");
const CODEX_AUTO = () => process.platform === "win32" ? [] : ["--add-dir", AK.hcStateDir(), "-c", "sandbox_workspace_write.network_access=true"];
const AGY_SET = () => ["--settings", AK.agySessionSettings()];
const sh = (a) => `'${String(a).replace(/'/g, `'\\''`)}'`;
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const C = require("../mods/inbox/agent-cli.cjs");
const I = require("../mods/inbox/inbox.cjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "agentcli-"));
const WIN = process.platform === "win32";

test("파일이 없으면 지금과 같다: 모두 Claude, 코디네이터는 중재자 모델·노력", () => {
  const r = C.read(tmp());
  assert.equal(r.ok, true);
  assert.equal(r.exists, false);
  assert.deepEqual(r.effective.coordinator, { program: "claude", model: I.MEDIATOR_MODEL, effort: I.MEDIATOR_EFFORT, perm: "" });
  assert.deepEqual(r.effective.worker, { program: "claude", model: "", effort: "", perm: "" });
  assert.equal(C.MEDIATOR_MODEL, I.MEDIATOR_MODEL);
  assert.equal(C.MEDIATOR_EFFORT, I.MEDIATOR_EFFORT);
});

test("set: 고친 키만 바꾸고 0600으로 쓰며, 프로그램을 바꾸면 모델·노력·권한을 비운다", () => {
  const dir = tmp();
  let r = C.write(dir, { coordinator: { program: "claude", model: "opus", effort: "high", perm: "plan" } });
  assert.equal(r.saved, true, r.error);
  assert.deepEqual(r.store.coordinator, { program: "claude", model: "opus", effort: "high", perm: "plan" });
  r = C.write(dir, { coordinator: { program: "codex" } });
  assert.deepEqual(r.store.coordinator, { program: "codex", model: "", effort: "", perm: "" });
  assert.deepEqual(r.effective.coordinator, { program: "codex", model: "", effort: "medium", perm: "" });
  r = C.write(dir, { worker: { program: "antigravity", model: "Gemini 3.7 Flash (Low)", effort: "low" } });
  assert.equal(r.store.coordinator.program, "codex", "the other role is kept");
  assert.deepEqual(r.effective.worker, { program: "antigravity", model: "Gemini 3.7 Flash (Low)", effort: "low", perm: "" });
  if (!WIN) assert.equal(fs.statSync(path.join(dir, C.FILE)).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(dir), [C.FILE], "no tmp file left");
});

test("set: 그 CLI에 없는 값은 거절하고 파일은 그대로", () => {
  const dir = tmp();
  C.write(dir, { worker: { program: "antigravity" } });
  const before = fs.readFileSync(path.join(dir, C.FILE), "utf8");
  for (const [patch, re] of [
    [{ worker: { effort: "ultra" } }, /노력\(effort\)은 low, medium, high, xhigh, max/],
    [{ worker: { perm: "yolo" } }, /accept-edits/],
    [{ worker: { perm: "acceptEdits" } }, /권한\(perm\)/],
    [{ worker: { program: "llama" } }, /프로그램\(program\)/],
    [{ worker: { model: "a;b" } }, /모델\(model\)/],
    [{ worker: { model: "(x)" } }, /모델\(model\)/],
    [{ coordinator: { program: "codex", effort: "max" } }, /코디네이터: 노력/],
    [{ worker: "x" }, /올바르지/],
  ]) assert.match(C.write(dir, patch).error, re, JSON.stringify(patch));
  assert.equal(fs.readFileSync(path.join(dir, C.FILE), "utf8"), before);
});

test("읽기: 손으로 넣은 맞지 않는 값은 빈 값, 깨진 파일은 덮어쓰지 않고 choice는 기본값", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, C.FILE), JSON.stringify({ v: 1, coordinator: { program: "codex", effort: "max", perm: "yolo", model: "gpt-5", extra: 1 } }));
  assert.deepEqual(C.read(dir).store.coordinator, { program: "codex", model: "gpt-5", effort: "", perm: "" });
  fs.writeFileSync(path.join(dir, C.FILE), "{ broken");
  assert.equal(C.read(dir).ok, false);
  assert.equal(C.write(dir, { worker: { program: "codex" } }).ok, false);
  assert.equal(fs.readFileSync(path.join(dir, C.FILE), "utf8"), "{ broken");
  assert.deepEqual(C.choice("coordinator", dir), C.effectiveRole("coordinator", {}));
  fs.writeFileSync(path.join(dir, C.FILE), JSON.stringify({ v: 2 }));
  assert.equal(C.read(dir).ok, false, "a newer version is not ours to read");
});

test("launch: 역할의 argv·종료 줄·시작 줄, Remote Control 플래그는 Claude만, 계정 폴더도 Claude만", () => {
  const dir = tmp();
  let l = C.launch("coordinator", { accountDir: "/h/.claude-accounts/w", remote: "코디네이터 · a" }, dir);
  assert.deepEqual(l.argv, ["claude", "--model", I.MEDIATOR_MODEL, "--effort", I.MEDIATOR_EFFORT]);
  assert.equal(l.remoteFlag, "--remote-control");
  assert.equal(l.exitLine, "/exit");
  assert.equal(l.resumeLine, "/coordinator resume");
  assert.match(l.line, /^env 'CLAUDE_CONFIG_DIR=\/h\/\.claude-accounts\/w' claude .* '--remote-control' '코디네이터 · a'$/);
  C.write(dir, { coordinator: { program: "codex", model: "gpt-5", effort: "high", perm: "auto" } });
  l = C.launch("coordinator", { accountDir: "/h/.claude-accounts/w", remote: "x" }, dir);
  assert.deepEqual(l.argv, ["codex", "-m", "gpt-5", "-c", "model_reasoning_effort=high", "--approve-for-me", ...CODEX_AUTO()]);
  assert.equal(l.remoteFlag, null);
  assert.equal(l.line, `codex '-m' 'gpt-5' '-c' 'model_reasoning_effort=high' '--approve-for-me'${CODEX_AUTO().map((a) => ` ${sh(a)}`).join("")}`);
  assert.equal(l.coordinatorLine, "$coordinator");
  assert.equal(l.exitLine, "/quit");
  assert.equal(l.caps.usage, false);
  assert.equal(C.launch("nobody", {}, dir).ok, false);
});

test("kinds: 세 CLI와 추정 값 목록, Codex 모델은 예약 모드의 캐시 읽기로", () => {
  const cache = path.join(tmp(), "models_cache.json");
  fs.writeFileSync(cache, JSON.stringify({ models: [{ slug: "gpt-5.5", display_name: "GPT-5.5", priority: 1 }, { slug: "hidden", visibility: "hide" }] }));
  const prev = process.env.SCHEDULES_CODEX_CACHE;
  process.env.SCHEDULES_CODEX_CACHE = cache;
  try {
    const k = C.kinds(() => ["Gemini 3.7 Flash (Low)", "Claude Sonnet 4.6"]);
    assert.deepEqual(k.kinds.map((x) => x.id), ["claude", "codex", "antigravity"]);
    const codex = k.kinds.find((x) => x.id === "codex");
    assert.deepEqual(codex.models, ["gpt-5.5"]);
    assert.equal(codex.modelNames["gpt-5.5"], "GPT-5.5");
    assert.ok(k.assumed.length > 0);
    const agy = k.kinds.find((x) => x.id === "antigravity");
    assert.deepEqual(agy.efforts, ["low", "medium", "high", "xhigh", "max"]);
    assert.deepEqual(agy.models, ["Gemini 3.7 Flash (Low)", "Claude Sonnet 4.6"], "agy models 로 채운다");
    assert.deepEqual(C.kinds(() => []).kinds.find((x) => x.id === "antigravity").models, [], "agy 가 없으면 빈 목록");
  } finally { if (prev === undefined) delete process.env.SCHEDULES_CODEX_CACHE; else process.env.SCHEDULES_CODEX_CACHE = prev; }
});

test("명령줄: get | set | kinds | launch 는 JSON 한 줄, 잘못된 명령은 종료 코드 2", () => {
  const dir = tmp();
  const run = (...a) => spawnSync(process.execPath, [path.join(__dirname, "../mods/inbox/agent-cli.cjs"), ...a], { encoding: "utf8", env: { ...process.env, HERDR_INBOX_DIR: dir } });
  assert.equal(JSON.parse(run("get").stdout).ok, true);
  assert.equal(JSON.parse(run("set", JSON.stringify({ worker: { program: "codex" } })).stdout).saved, true);
  assert.equal(JSON.parse(run("launch", "worker").stdout).kind, "codex");
  assert.equal(JSON.parse(run("set", "{ bad").stdout).ok, false);
  assert.ok(Array.isArray(JSON.parse(run("kinds").stdout).kinds));
  assert.equal(run("nope").status, 2);
});
