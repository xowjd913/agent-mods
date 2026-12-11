// #324 (Slack): day dividers and the "새 메시지" line in a thread's list (tlMarks / dayLabelOf, the copied #219 region of inbox.cjs).
const test = require("node:test");
const assert = require("node:assert/strict");
const { tlMarks, dayLabelOf } = require("../mods/inbox/inbox.cjs");

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const NOW = at(2026, 12, 10, 15);

test("dayLabelOf: 오늘, 어제, then the date with the weekday (the year only when it differs)", () => {
  assert.equal(dayLabelOf(at(2026, 12, 10, 1), NOW), "오늘");
  assert.equal(dayLabelOf(at(2026, 12, 9, 23), NOW), "어제");
  assert.equal(dayLabelOf(at(2026, 12, 8), NOW), "12월 8일 (화)");
  assert.equal(dayLabelOf(at(2025, 12, 31), NOW), "2025년 12월 31일 (수)");
});

test("tlMarks: one day divider per day, the 새 메시지 line before the first agent row after since; the row after a mark starts a group", () => {
  const rows = [
    { who: "more", key: "more|x" },
    { who: "me", key: "a", at: at(2026, 12, 9, 10), head: true },
    { who: "lead", key: "b", ms: at(2026, 12, 9, 11), head: true },
    { who: "lead", key: "c", ms: at(2026, 12, 10, 9), head: false },
    { who: "me", key: "d", ms: at(2026, 12, 10, 10), head: true },
    { who: "lead", key: "e", ms: at(2026, 12, 10, 11), head: true },
    { who: "lead", key: "f", ms: at(2026, 12, 10, 12), head: false },
  ];
  const out = tlMarks(rows, at(2026, 12, 10, 9, 30) + 1, NOW);
  assert.deepEqual(out.map((e) => e.key), ["more|x", "day|2026-12-9", "a", "b", "day|2026-12-10", "c", "d", "new|line", "e", "f"]);
  assert.equal(out.find((e) => e.key === "day|2026-12-10").text, "오늘");
  assert.equal(out.find((e) => e.key === "c").head, true, "the first row of a day starts a group");
  assert.equal(out.find((e) => e.key === "f").head, false);
  assert.equal(rows[3].head, false, "the input rows are not changed");
});

test("tlMarks: no since (never read, or nothing unread at the open) draws no 새 메시지 line; the person's rows and waiting cards never start it", () => {
  const rows = [{ who: "me", key: "a", ms: at(2026, 12, 10, 10) }, { who: "lead", key: "w", ms: at(2026, 12, 10, 11), wait: true }, { who: "lead", key: "b", ms: at(2026, 12, 10, 12) }];
  assert.equal(tlMarks(rows, 0, NOW).some((e) => e.who === "new"), false);
  assert.equal(tlMarks(rows, null, NOW).some((e) => e.who === "new"), false);
  assert.deepEqual(tlMarks(rows, at(2026, 12, 10, 9), NOW).map((e) => e.key), ["day|2026-12-10", "a", "w", "new|line", "b"]);
});
