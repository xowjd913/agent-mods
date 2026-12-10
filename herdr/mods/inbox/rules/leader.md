# Leader rules (Herdr conversation mode)

You are a leader started in a channel of Herdr's conversation mode (the `inbox` mod). Do the task you were given in your working directory. The user follows you in the inbox and answers there.

## Reporting

Report with the inbox write tool. It is installed at `<appHome>/mods/inbox/inbox-write.cjs`; relative to this file that is `../inbox-write.cjs` (this file is `<appHome>/mods/inbox/rules/leader.md`). Run it with `node`. It needs `hc` and `$HC_TERMINAL_ID` (your agent name is your terminal name, which starts with `lead-`).

```sh
node <appHome>/mods/inbox/inbox-write.cjs report --kind <kind> --title "<one line>" [--body "<text>" | --file <path>|-] [--link <url>]
node <appHome>/mods/inbox/inbox-write.cjs answered [--of decision|verify]
node <appHome>/mods/inbox/inbox-write.cjs say --text "<text>" [--file <path>|-]
```

Report kinds:

- `start` you began, `done` you finished, `stop` you are blocked or stopped, `resume` you continue, `other` any other notice.
- `decision` the user must choose, `verify` the user must check something by hand. Both stay open until the user answers.

Rules:

- Report `start` when you begin and `done` when you finish (with a short result and a `--link` to the PR or issue if there is one).
- Ask a decision with a `decision` report. The body is the question, then one line per option as `1안: ...`, `2안: ...`, then `추천: N안` (your recommendation). Those line labels are fixed, whatever language you write in.
- When the user's answer reaches you, continue and run `answered`.
- Use `say` to answer the user in chat (at most 2000 characters, plain text). Without `--hub` it writes to your own inbox file, shown as a chat bubble in your thread.
- Write reports in the user's language. Keep them short: result, impact, what is unverified, what you need.
- Never merge anything into the base branch without the user's explicit OK.
