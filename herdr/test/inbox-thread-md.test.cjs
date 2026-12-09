// node --test herdr/test/inbox-thread-md.test.cjs
// #312: a thread opened for the first time showed a message as raw Markdown (** marks, list lines on one line) until it was opened again, and "#309" in a
// herdr-mods room linked to OverTheHand/Mascoz (the most common repo of all leaders).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const I = require("../mods/inbox/inbox.cjs");

const src = fs.readFileSync(path.join(__dirname, "../mods/inbox/main.js"), "utf8").replace(/\r\n/g, "\n");
const method = (name) => {
  const a = src.indexOf(`\n  ${name}(`);
  assert.ok(a > 0, name);
  return src.slice(a, src.indexOf("\n  }\n", a));
};

test("md(): the plain stand-in has its own id, so the converted Markdown is a new view (the host kept the first view's HTML mode)", () => {
  const md = method("md");
  assert.match(md, /this\.text\(`\$\{id\}~cold`, mdColdHtml\(plain\)\)/);
  assert.doesNotMatch(md, /this\.text\(id, mdColdHtml/);
});

const L = (leader, ...links) => ({ leader, items: links.map((link) => ({ link })) });
const leaders = [
  L("lead-a", "https://github.com/OverTheHand/Mascoz/pull/1", "https://github.com/OverTheHand/Mascoz/pull/2"),
  L("lead-b", "https://github.com/OverTheHand/Mascoz/issues/3"),
  L("lead-render-stall", "https://github.com/xowjd913/agent-mods/pull/311"),
  L("lead-quiet"),
];

test("roomLeadKey: the room's leader ids, order-free, mediator lines left out", () => {
  const k = I.roomLeadKey([{ who: "l:lead-render-stall" }, { who: "po" }, { who: "l:lead-quiet" }, { who: "l:lead-render-stall" }]);
  assert.equal(k, "lead-quiet\nlead-render-stall");
  assert.equal(I.roomLeadKey([{ who: "l:lead-quiet" }, { who: "l:lead-render-stall" }]), k);
  assert.equal(I.roomLeadKey([]), "");
});

test("#N links to the room's repo, not the most common one; a room without links gets no link", () => {
  assert.equal(I.pillRepo(leaders.flatMap((l) => l.items.map((x) => x.link))), "OverTheHand/Mascoz", "all leaders: Mascoz wins (the old behavior)");
  const room = I.roomRepoLeaders(leaders, I.roomLeadKey([{ who: "l:lead-render-stall" }, { who: "l:lead-quiet" }]));
  const repo = I.pillRepo(room.flatMap((l) => l.items.map((x) => x.link)));
  assert.equal(repo, "xowjd913/agent-mods");
  assert.match(I.chatPills("수정(#309)", { repo }).s, /xowjd913\/agent-mods\/issues\/309/);
  const none = I.pillRepo(I.roomRepoLeaders(leaders, I.roomLeadKey([{ who: "l:lead-quiet" }])).flatMap((l) => l.items.map((x) => x.link)));
  assert.equal(none, "");
  assert.doesNotMatch(I.chatPills("수정(#309)", { repo: none }).s, /github\.com/);
  assert.deepEqual(I.roomRepoLeaders(leaders, ""), []);
});

test("view() scopes the repo to the picked room; every draw starts without one", () => {
  assert.match(src, /this\.roomLeadIds = pick \? roomLeadKey\(raw\) : null;/);
  assert.match(method("full"), /this\.roomLeadIds = null;/);
  const pr = method("pillRepoNow");
  assert.match(pr, /this\.repoMemo\.ids !== ids/);
  assert.match(pr, /roomRepoLeaders\(lead, ids\)/);
});
