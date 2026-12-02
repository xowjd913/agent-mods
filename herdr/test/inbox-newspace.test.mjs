// node --test herdr/test/inbox-newspace.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { newSpaceArgs, reopenSpaceArgs, PICK_FOLDER } from "../mods/inbox/newspace.js";

test("newSpaceArgs: 고른 폴더 이름으로 space.new 인자를 만든다", () => {
  assert.deepEqual(newSpaceArgs({ code: 0, stdout: "/Users/me/code/my repo/\n" }), { name: "my repo", folder: "/Users/me/code/my repo", tab: "PO · my repo", argv: ["claude", "--remote-control", "PO"], task: "/PO" });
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
  assert.deepEqual(reopenSpaceArgs("/a/b"), { name: "b", folder: "/a/b", tab: "PO · b", argv: ["claude", "--remote-control", "PO"], task: "/PO" });
});
test("reopenSpaceArgs: 빈 값·상대 경로·루트·문자열이 아닌 값은 null", () => {
  for (const bad of ["", "  ", "rel/dir", "/", undefined, null, 5]) assert.equal(reopenSpaceArgs(bad), null, String(bad));
});

test("reopenSpaceArgs: Windows absolute paths work (C:\\x, C:/x, \\\\server\\x); relative ones do not", async () => {
  const { reopenSpaceArgs } = await import("../mods/inbox/newspace.js");
  const a = reopenSpaceArgs("C:\\Users\\me\\MascozPublisher\\");
  assert.equal(a.name, "MascozPublisher");
  assert.equal(a.folder, "C:\\Users\\me\\MascozPublisher");
  assert.equal(a.tab, "PO · MascozPublisher");
  assert.equal(reopenSpaceArgs("C:/Users/me/Repo").name, "Repo");
  assert.equal(reopenSpaceArgs("\\\\srv\\share\\Repo").name, "Repo");
  assert.equal(reopenSpaceArgs("Users\\me\\Repo"), null);
  assert.equal(reopenSpaceArgs("C:\\"), null);
});
