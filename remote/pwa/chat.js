// Pure chat logic of the phone app (no DOM), shared with the tests in remote/test.

// Which of the person's lines each 중재자 reply answers, like the desk (inbox.cjs timeline, #259 / #264). The PO hook writes {me, pid} when a prompt
// arrives and {say, pid} when the turn ends; a prompt typed while a turn runs gets the running turn's pid, and its answer comes later under a new pid
// with no `me` line. So a say with pid P answers the oldest unanswered `me` of P, else the oldest unanswered `me` of a pid that already had its say.
// A leader's <hc> line waits in the same queue but is never the person's: the say answering it gets hcFrom = that leader.
// -> { ans: Map(say rec -> me rec), hcFrom: Map(say rec -> leader name) }
export function pairSays(hub) {
  const ans = new Map(), hcFrom = new Map(), waiting = [], said = new Set();
  for (const r of hub) {
    if (r.kind === "me") { waiting.push(r); continue; }
    if (r.kind !== "say" || !r.pid) continue;
    let i = waiting.findIndex((m) => m.pid === r.pid);
    const direct = i >= 0;
    if (!direct) i = waiting.findIndex((m) => m.pid && said.has(m.pid) && m.at <= r.at);
    said.add(r.pid);
    if (i < 0) continue;
    const [m] = waiting.splice(i, 1);
    if (direct) for (let j = waiting.length - 1; j >= 0; j--) if (waiting[j].pid !== r.pid && waiting[j].at < m.at) waiting.splice(j, 1);
    if (m.hc) hcFrom.set(r, m.hc); else ans.set(r, m);
  }
  return { ans, hcFrom };
}
