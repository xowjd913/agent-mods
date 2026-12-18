// node --test herdr/test/agent-cli.test.cjs
// 코디네이터·워커가 쓸 에이전트 CLI 설정(agent-cli.json)과 그 도우미(inbox/agent-cli.cjs). 임시 폴더만 쓴다.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const AK = require("../agent-kinds/agent-kinds.cjs");
const CODEX_AUTO = () => process.platform === "win32" ? [] : ["--add-dir", AK.hcStateDir(), "--add-dir", AK.inboxDirOf(), "-c", "sandbox_workspace_write.network_access=true"];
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

test("채널별: 채널의 역할이 있으면 그 채널만 그 값을 쓰고, 없으면 기본값을 따른다", () => {
  const dir = tmp();
  C.write(dir, { coordinator: { program: "claude", model: "opus" }, worker: { program: "claude" } });
  let r = C.write(dir, { channel: "ch-a1", worker: { program: "codex", effort: "high" } });
  assert.equal(r.saved, true, r.error);
  assert.deepEqual(r.store.channels, { "ch-a1": { worker: { program: "codex", model: "", effort: "high", perm: "" } } });
  assert.deepEqual(r.channel.own, { coordinator: null, worker: { program: "codex", model: "", effort: "high", perm: "" }, reviewer: null });
  assert.equal(r.channel.effective.worker.program, "codex");
  assert.equal(r.channel.effective.coordinator.model, "opus", "a role the channel did not set is the default's");
  assert.equal(r.effective.worker.program, "claude", "the default is untouched");
  assert.equal(C.choice("worker", dir, "ch-a1").program, "codex");
  assert.equal(C.choice("worker", dir, "ch-zz").program, "claude");
  assert.equal(C.choice("worker", dir).program, "claude");
  assert.equal(r.channels["ch-a1"].worker.effort, "high");
  // a patch without program over a channel with no role of its own starts from the default
  r = C.write(dir, { channel: "ch-a1", coordinator: { effort: "low" } });
  assert.deepEqual(r.store.channels["ch-a1"].coordinator, { program: "claude", model: "opus", effort: "low", perm: "" });
  // null = back to the default; a channel left with nothing is dropped, and so is the channels key
  r = C.write(dir, { channel: "ch-a1", coordinator: null, worker: null });
  assert.equal(r.store.channels["ch-a1"], undefined);
  assert.equal("channels" in JSON.parse(fs.readFileSync(path.join(dir, C.FILE), "utf8")), false);
});

test("채널별: 잘못된 채널 id·기본값 지우기·그 CLI에 없는 값은 거절하고, 깨진 channels 값은 읽을 때 버린다", () => {
  const dir = tmp();
  C.write(dir, { channel: "ch-b", worker: { program: "antigravity" } });
  const before = fs.readFileSync(path.join(dir, C.FILE), "utf8");
  assert.match(C.write(dir, { channel: "../x", worker: { program: "codex" } }).error, /채널 id/);
  assert.match(C.write(dir, { coordinator: null }).error, /기본값은 지울 수 없습니다/);
  assert.match(C.write(dir, { channel: "ch-b", worker: { effort: "ultra" } }).error, /스레드\(워커\): 노력/);
  assert.equal(fs.readFileSync(path.join(dir, C.FILE), "utf8"), before);
  fs.writeFileSync(path.join(dir, C.FILE), JSON.stringify({ v: 1, channels: { "bad id": { worker: { program: "codex" } }, "ch-c": { worker: { program: "gemini" }, coordinator: "x" }, "ch-d": { coordinator: { program: "codex", effort: "xhigh" } } } }));
  assert.deepEqual(C.read(dir).store.channels, { "ch-d": { coordinator: { program: "codex", model: "", effort: "xhigh", perm: "" } } });
});

test("채널별: 방(po) id로 물어도 channels.json에서 그 방의 채널을 찾아 쓴다, launch도 channel을 받는다", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "channels.json"), JSON.stringify({ v: 1, channels: [{ id: "ch-e", name: "e", po: "po-room1" }] }));
  C.write(dir, { channel: "ch-e", coordinator: { program: "codex" } });
  assert.equal(C.choice("coordinator", dir, "po-room1").program, "codex");
  assert.equal(C.read(dir, "po-room1").channel.key, "ch-e");
  assert.equal(C.launch("coordinator", { channel: "ch-e" }, dir).kind, "codex");
  assert.equal(C.launch("coordinator", {}, dir).kind, "claude");
  const run = (...a) => spawnSync(process.execPath, [path.join(__dirname, "../mods/inbox/agent-cli.cjs"), ...a], { encoding: "utf8", env: { ...process.env, HERDR_INBOX_DIR: dir } });
  const g = JSON.parse(run("get", "--channel", "ch-e").stdout);
  assert.equal(g.channel.effective.coordinator.program, "codex");
  assert.equal(JSON.parse(run("launch", "coordinator", JSON.stringify({ channel: "ch-e" })).stdout).kind, "codex");
  assert.equal(run("get", "--chan").status, 2);
});

test("채널별: 데스크는 채널(방)의 코디네이터를 그 채널 값으로 띄우고, 채널 편집이 그 채널 값을 읽고 쓴다", () => {
  const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(src, /\[AGENT_CLI\(\), "launch", "coordinator", \.\.\.\(chId \? \[JSON\.stringify\(\{ channel: chId \}\)\] : \[\]\)\]/);
  assert.match(src, /const launch = await this\.coordLaunch\(ch\.id\);/, "코디네이터 켜기");
  assert.equal((src.match(/this\.coordLaunch\(this\.roomCh\(room\)\)/g) ?? []).length, 3, "Claude 새로 시작(확인 줄·실행), 새 세션 시작");
  assert.match(src, /run\(\["get", "--channel", d\.ch\.id\], 8000\)/);
  assert.match(src, /\[AGENT_CLI\(\), "set", JSON\.stringify\(\{ channel: d\.ch\.id, \.\.\.d\.cli \}\)\]/);
});

test("리뷰어: 없는 예전 파일은 그대로 읽고, 빈 program은 기본(모델·노력·권한 없음), 저장해도 다른 역할은 그대로", () => {
  const dir = tmp();
  const old = { v: 1, coordinator: { program: "codex", model: "", effort: "high", perm: "auto" }, worker: { program: "antigravity", model: "", effort: "low", perm: "" } };
  fs.writeFileSync(path.join(dir, C.FILE), JSON.stringify(old));
  let r = C.read(dir);
  assert.equal(r.ok, true);
  assert.deepEqual(r.store.reviewer, { program: "", model: "", effort: "", perm: "" });
  assert.deepEqual(r.effective.reviewer, { program: "", model: "", effort: "", perm: "" }, "기본 = 규칙이 구현자와 다른 도구를 고름: claude로 채우지 않는다");
  assert.deepEqual(C.choice("reviewer", dir), { program: "", model: "", effort: "", perm: "" });
  r = C.write(dir, { reviewer: { program: "codex", effort: "high", perm: "auto" } });
  assert.equal(r.saved, true, r.error);
  assert.deepEqual(r.store.reviewer, { program: "codex", model: "", effort: "high", perm: "auto" });
  assert.deepEqual(r.store.coordinator, old.coordinator);
  assert.deepEqual(r.store.worker, old.worker);
  r = C.write(dir, { reviewer: { program: "antigravity", model: "Gemini 3.7 Flash (Low)" } });
  assert.deepEqual(r.store.reviewer, { program: "antigravity", model: "Gemini 3.7 Flash (Low)", effort: "", perm: "" }, "프로그램을 바꾸면 노력·권한을 비운다");
  r = C.write(dir, { reviewer: { program: "" } });
  assert.deepEqual(r.store.reviewer, { program: "", model: "", effort: "", perm: "" });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, C.FILE), "utf8"));
  assert.deepEqual(saved.reviewer, { program: "", model: "", effort: "", perm: "" });
  assert.deepEqual([saved.coordinator, saved.worker], [old.coordinator, old.worker]);
  const before = fs.readFileSync(path.join(dir, C.FILE), "utf8");
  for (const [patch, re] of [
    [{ reviewer: { model: "opus" } }, /리뷰어: 모델·노력·권한은 프로그램을 고른 뒤/],
    [{ reviewer: { program: "agy" } }, /리뷰어: 프로그램\(program\)/],
    [{ reviewer: { program: "codex", effort: "max" } }, /리뷰어: 노력/],
    [{ reviewer: null }, /리뷰어: 기본값은 지울 수 없습니다/],
  ]) assert.match(C.write(dir, patch).error, re, JSON.stringify(patch));
  assert.equal(fs.readFileSync(path.join(dir, C.FILE), "utf8"), before);
  fs.writeFileSync(path.join(dir, C.FILE), JSON.stringify({ v: 1, reviewer: { model: "gpt-5", effort: "high" } }));
  assert.deepEqual(C.read(dir).store.reviewer, { program: "", model: "", effort: "", perm: "" }, "프로그램 없는 손 값은 버린다");
  assert.equal(C.launch("reviewer", {}, dir).ok, false, "리뷰어는 이 저장소가 띄우지 않는다");
});

test("리뷰어 채널별: 워커처럼 그 채널만 덮어쓰고, null·빈 program은 기본값 따름", () => {
  const dir = tmp();
  C.write(dir, { reviewer: { program: "codex" } });
  let r = C.write(dir, { channel: "ch-r1", reviewer: { program: "claude", model: "opus", effort: "high" } });
  assert.equal(r.saved, true, r.error);
  assert.deepEqual(r.channel.own, { coordinator: null, worker: null, reviewer: { program: "claude", model: "opus", effort: "high", perm: "" } });
  assert.deepEqual(r.channel.effective.reviewer, { program: "claude", model: "opus", effort: "high", perm: "" });
  assert.deepEqual(r.effective.reviewer.program, "codex", "기본값은 그대로");
  assert.deepEqual(C.choice("reviewer", dir, "ch-r1").program, "claude");
  assert.deepEqual(C.choice("reviewer", dir, "ch-other").program, "codex");
  r = C.write(dir, { channel: "ch-r1", reviewer: { model: "sonnet" } });
  assert.deepEqual(r.channel.own.reviewer, { program: "claude", model: "sonnet", effort: "high", perm: "" }, "채널 값 위에 고친다");
  r = C.write(dir, { channel: "ch-r1", reviewer: { program: "" } });
  assert.equal(r.channel.own.reviewer, null);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, C.FILE), "utf8")).channels, undefined, "역할이 없는 채널은 뺀다");
  C.write(dir, { reviewer: { program: "" } });
  r = C.write(dir, { channel: "ch-r2", worker: { program: "codex" }, reviewer: { program: "antigravity" } });
  assert.deepEqual(Object.keys(r.store.channels["ch-r2"]).sort(), ["reviewer", "worker"]);
  assert.equal(C.write(dir, { channel: "ch-r3", reviewer: { model: "opus" } }).ok, false, "기본이 빈 program이면 프로그램 없이 모델만 정할 수 없다");
  r = C.write(dir, { channel: "ch-r2", reviewer: null });
  assert.deepEqual(r.channel.own, { coordinator: null, worker: r.store.channels["ch-r2"].worker, reviewer: null });
  assert.deepEqual(r.channel.effective.reviewer, { program: "", model: "", effort: "", perm: "" });
  fs.writeFileSync(path.join(dir, C.FILE), JSON.stringify({ v: 1, channels: { "ch-r4": { reviewer: { model: "x" } }, "ch-r5": { reviewer: { program: "codex" } } } }));
  assert.deepEqual(Object.keys(C.read(dir).store.channels), ["ch-r5"], "program 없는 채널 리뷰어는 버린다");
});

test("리뷰어 화면: 설정 창 세 번째 줄, 채널 편집, 폰 시트가 reviewer를 읽고 쓴다", () => {
  const settings = fs.readFileSync(path.join(__dirname, "../mods/settings/main.js"), "utf8");
  assert.match(settings, /\{ id: "reviewer", label: "리뷰어 기본값"/);
  assert.match(settings, /role\.id === "reviewer" \? \[\{ value: "", label: REVIEWER_AUTO \}\]/);
  const inbox = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8");
  assert.match(inbox, /reviewer: own\.reviewer \?\? null/);
  assert.match(inbox, /this\.chCliRole\(t, d, "reviewer", "리뷰어"\)/);
  const app = fs.readFileSync(path.join(__dirname, "../../remote/pwa/app.js"), "utf8");
  assert.match(app, /\.\.\.roleBox\("reviewer"\)/);
});
