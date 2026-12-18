// The rules the 코디네이터 and the leaders start with. A profile's `prompts.mediator` / `prompts.leader` pick them: a value starting with "/" is a slash command sent as it is
// (e.g. "/PO"; "$PO" in Codex), any other value is a rules file path ("~" expanded). Empty = automatic: the private skills when this PC has them, else the rules bundled in ./rules.
// Pure (paths and the existence check are injected). `node prompts.cjs mediator [--kind <id>]|leader` prints one JSON line {line, slash} for the desk (mods cannot require .cjs).
"use strict";
const os = require("os");
const path = require("path");
const fs = require("fs");

const PRIVATE_MEDIATOR = "~/.claude/skills/po/SKILL.md";
const PRIVATE_LEADER = "~/.claude/skills/leader/leader-start.sh";
const PRIVATE_COORDINATOR = "~/.claude/skills/coordinator/SKILL.md";
// Where the rules repo puts the coordinator skill for the other CLIs (assumed, not measured yet): Codex skills, Antigravity skills (CLI-only folder first).
const PRIVATE_COORDINATOR_OF = {
  claude: (home) => [expand(PRIVATE_COORDINATOR, home)],
  codex: (home, env) => [path.join(env.CODEX_HOME || path.join(home, ".codex"), "skills", "coordinator", "SKILL.md"), path.join(home, ".agents", "skills", "coordinator", "SKILL.md")],
  antigravity: (home) => [".gemini/antigravity-cli/skills", ".gemini/skills", ".gemini/config/skills", ".agents/skills"].map((d) => path.join(home, d, "coordinator", "SKILL.md")),
};
const KIND_LINE = { claude: "/coordinator", codex: "$coordinator", antigravity: "/coordinator" }; // agent-kinds.cjs coordinatorLine (main.js passes the kind id only)
const BUNDLED = { mediator: "mediator.md", leader: "leader.md", coordinator: "coordinator.md" };

const expand = (p, home) => (/^~(?=$|[\\/])/.test(p) ? home + p.slice(1) : p);
const fileLine = (file, home) => `Read ${path.resolve(home, expand(file, home))} and follow it as your role rules.`;
const fileExists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const defaults = (ctx = {}) => ({ home: ctx.home ?? os.homedir(), modDir: ctx.modDir ?? __dirname, exists: ctx.exists ?? fileExists, kind: KIND_LINE[ctx.kind] ? ctx.kind : "claude", env: ctx.env ?? process.env });

// -> {kind: "private"} (today's texts: herdr-team.sh and the leader skill) or {kind: "line", line}.
function resolveLeaderRule(profile, ctx) {
  const { home, modDir, exists } = defaults(ctx);
  const value = String(profile?.promptLeader ?? "").trim();
  if (value) return { kind: "line", line: value.startsWith("/") ? value : fileLine(value, home) };
  if (exists(expand(PRIVATE_LEADER, home))) return { kind: "private" };
  return { kind: "line", line: fileLine(path.join(modDir, "rules", BUNDLED.leader), home) };
}

// -> {line, slash}: the line sent to a new 코디네이터. A slash command is sent alone; a rules file line also tells the 코디네이터 to hand the leader rule to the leaders it starts.
// ctx.kind = the coordinator's agent CLI: its own skill line ("$coordinator" in Codex) and skill place; the private /PO skill is Claude's only.
function resolveMediatorLine(profile, ctx) {
  const { home, modDir, exists, kind, env } = defaults(ctx);
  const value = String(profile?.promptMediator ?? "").trim();
  const skillLine = KIND_LINE[kind];
  let line;
  if (value) line = value.startsWith("/") ? (skillLine.startsWith("$") ? `$${value.slice(1)}` : value) : fileLine(value, home);
  else if (profile?.preset === "coordinator") return PRIVATE_COORDINATOR_OF[kind](home, env).some(exists) ? { line: skillLine, slash: true } : { line: fileLine(path.join(modDir, "rules", BUNDLED.coordinator), home), slash: false };
  else if (kind === "claude" && exists(expand(PRIVATE_MEDIATOR, home))) line = "/PO";
  else line = fileLine(path.join(modDir, "rules", BUNDLED.mediator), home);
  const slash = /^[/$]/.test(line);
  if (slash) return { line, slash };
  const leader = resolveLeaderRule(profile, ctx);
  return { line: leader.kind === "line" ? `${line} When you launch a leader, put this line in its first message: ${leader.line}` : line, slash };
}

if (require.main === module) {
  let out = { line: "/PO", slash: true }; // a profile that cannot be read: today's behavior
  try {
    const profile = require("./profile.cjs").loadProfile();
    const at = process.argv.indexOf("--kind");
    let kind = at > 0 ? process.argv[at + 1] : undefined;
    if (!kind) { try { kind = require("./agent-cli.cjs").choice("coordinator").program; } catch {} } // no kind given: the coordinator's chosen CLI
    out = process.argv[2] === "leader" ? resolveLeaderRule(profile) : resolveMediatorLine(profile, { kind });
  } catch {}
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

module.exports = { resolveMediatorLine, resolveLeaderRule, PRIVATE_MEDIATOR, PRIVATE_LEADER, PRIVATE_COORDINATOR };
