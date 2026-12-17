// node --test herdr/test/inbox-newspace.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { MEDIATOR_CLAUDE, newSpaceArgs, reopenSpaceArgs, withAccount, PICK_FOLDER } from "../mods/inbox/newspace.js";

test("newSpaceArgs: 고른 폴더 이름으로 space.new 인자를 만든다", () => {
  assert.deepEqual(newSpaceArgs({ code: 0, stdout: "/Users/me/code/my repo/\n" }), { name: "my repo", folder: "/Users/me/code/my repo", tab: "코디네이터 · my repo", argv: ["claude", "--model", "claude-sonnet-5-5", "--effort", "medium", "--remote-control", "코디네이터 · my repo"], task: "/PO" });
});
test("newSpaceArgs: 취소·빈 출력·루트는 null", () => {
  assert.equal(newSpaceArgs({ code: 1, stdout: "", stderr: "User canceled. (-128)" }), null);
  assert.equal(newSpaceArgs({ code: 0, stdout: "\n" }), null);
  assert.equal(newSpaceArgs({ code: 0, stdout: "/\n" }), null);
  assert.equal(newSpaceArgs(null), null);
});
test("PICK_FOLDER는 폴더 선택 AppleScript다", () => assert.match(PICK_FOLDER[1], /choose folder/));
test("reopenSpaceArgs: 아는 폴더로 같은 space.new 인자를 만든다(선택창 없이)", () => {
  assert.deepEqual(reopenSpaceArgs("/Users/me/code/my repo/"), newSpaceArgs({ code: 0, stdout: "/Users/me/code/my repo/\n" }));
  assert.deepEqual(reopenSpaceArgs("/a/b"), { name: "b", folder: "/a/b", tab: "코디네이터 · b", argv: ["claude", "--model", "claude-sonnet-5-5", "--effort", "medium", "--remote-control", "코디네이터 · b"], task: "/PO" });
});
test("reopenSpaceArgs: 빈 값·상대 경로·루트·문자열이 아닌 값은 null", () => {
  for (const bad of ["", "  ", "rel/dir", "/", undefined, null, 5]) assert.equal(reopenSpaceArgs(bad), null, String(bad));
});

test("reopenSpaceArgs: Windows absolute paths work (C:\\x, C:/x, \\\\server\\x); relative ones do not", async () => {
  const { reopenSpaceArgs } = await import("../mods/inbox/newspace.js");
  const a = reopenSpaceArgs("C:\\Users\\me\\MascozPublisher\\");
  assert.equal(a.name, "MascozPublisher");
  assert.equal(a.folder, "C:\\Users\\me\\MascozPublisher");
  assert.equal(a.tab, "코디네이터 · MascozPublisher");
  assert.equal(reopenSpaceArgs("C:/Users/me/Repo").name, "Repo");
  assert.equal(reopenSpaceArgs("\\\\srv\\share\\Repo").name, "Repo");
  assert.equal(reopenSpaceArgs("Users\\me\\Repo"), null);
  assert.equal(reopenSpaceArgs("C:\\"), null);
});

test("withAccount #206: 계정 폴더가 있으면 argv 앞에 env CLAUDE_CONFIG_DIR=<dir>를 붙이고, 없으면 그대로", () => {
  const a = reopenSpaceArgs("/a/b"), d = "/Users/me/.claude-accounts/work";
  assert.deepEqual(withAccount(a, d), { ...a, argv: ["env", "CLAUDE_CONFIG_DIR=/Users/me/.claude-accounts/work", "claude", "--model", "claude-sonnet-5-5", "--effort", "medium", "--remote-control", "코디네이터 · b"] });
  assert.deepEqual(withAccount(a, "/Users/my me/.claude-accounts/w"), { ...a, argv: ["env", "CLAUDE_CONFIG_DIR=/Users/my me/.claude-accounts/w", "claude", "--model", "claude-sonnet-5-5", "--effort", "medium", "--remote-control", "코디네이터 · b"] }, "one argv token, no shell quoting");
  assert.deepEqual(a.argv, ["claude", "--model", "claude-sonnet-5-5", "--effort", "medium", "--remote-control", "코디네이터 · b"], "the input is not changed");
  for (const bad of [null, undefined, "", "rel/x", "/a\nb", 3]) assert.equal(withAccount(a, bad), a, String(bad));
  assert.equal(withAccount(null, d), null);
  // The inbox reads the account of a terminal from the argv env part (acctInfo stops at "claude" or a "-" token): the token is before "claude".
  const argv = withAccount(a, d).argv;
  assert.ok(argv.indexOf("CLAUDE_CONFIG_DIR=" + d) < argv.indexOf("claude"));
});

test("MEDIATOR_CLAUDE #294: 코디네이터 모델과 노력 수준이 한 곳에 있고 시작 인자가 그대로 쓴다", () => {
  assert.deepEqual(MEDIATOR_CLAUDE, { model: "claude-sonnet-5-5", effort: "medium" });
  const a = reopenSpaceArgs("/a/b").argv;
  assert.deepEqual(a.slice(0, 5), ["claude", "--model", MEDIATOR_CLAUDE.model, "--effort", MEDIATOR_CLAUDE.effort]);
});

test("reopenSpaceArgs: a coordinator's tab and Remote Control name", () => {
  const a = reopenSpaceArgs("/r/app", "/coordinator", "코디네이터");
  assert.equal(a.tab, "코디네이터 · app");
  assert.equal(a.argv[a.argv.length - 1], "코디네이터 · app");
  assert.equal(a.task, "/coordinator");
  assert.equal(reopenSpaceArgs("/r/app").tab, "코디네이터 · app");
});

test("reopenSpaceArgs: 코디네이터 CLI(agent-cli.cjs launch)의 argv, 원격 이름은 그 CLI에 플래그가 있을 때만", () => {
  const codex = { kind: "codex", argv: ["codex", "-c", "model_reasoning_effort=high"], remoteFlag: null };
  assert.deepEqual(reopenSpaceArgs("/r/app", "$coordinator", "코디네이터", codex).argv, ["codex", "-c", "model_reasoning_effort=high"]);
  assert.equal(reopenSpaceArgs("/r/app", "$coordinator", "코디네이터", codex).task, "$coordinator");
  const claude = { kind: "claude", argv: ["claude", "--model", "opus"], remoteFlag: "--remote-control" };
  assert.deepEqual(newSpaceArgs({ code: 0, stdout: "/r/app\n" }, "/coordinator", "코디네이터", claude).argv, ["claude", "--model", "opus", "--remote-control", "코디네이터 · app"]);
  assert.deepEqual(reopenSpaceArgs("/r/app", "/PO", "코디네이터", { argv: [] }).argv, reopenSpaceArgs("/r/app").argv, "a bad answer: Claude as before");
});
