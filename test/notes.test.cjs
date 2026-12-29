// When the panel may talk about itself, and when it has to stop.
const t = require("./harness.cjs");
const N = require("../src/core/notes.js");
const day = (n) => new Date(Date.UTC(2026, 11, 1 + n)).toISOString().slice(0, 10);

// Opens the panel on each of these days and returns what was shown.
function live(days, hadOlder, start) {
  let state = start;
  const shown = days.map((d) => {
    const r = N.open(state, day(d), hadOlder);
    state = JSON.parse(JSON.stringify(r.state));
    return r.show;
  });
  return { shown, state };
}

t.eq(live([0], false).shown, [null], "somebody new is told nothing");
t.eq(live([0, 1, 2, 3, 4], true).shown, ["news", "news", "news", null, null], "news stops after three days");
t.eq(live([0, 0, 0, 0, 1], true).shown, ["news", "news", "news", "news", "news"], "opening it often on one day counts as one day");
t.eq(live([0, 1, 2, 3, 4], false).shown, [null, null, null, null, null], "five visits in one week is too early to ask");
t.eq(live([0, 0, 0, 0, 0, 9], false).shown, [null, null, null, null, null, null], "many visits on one day are one visit");
t.eq(live([0, 1, 2, 3, 8, 9, 10, 11, 12, 40], false).shown, [null, null, null, null, "ask", "ask", "ask", null, null, null], "the question comes on the fifth day, stays for three, then never again");
t.eq(live([0, 1, 2, 3, 8, 8, 8, 8, 8], false).shown.slice(4), ["ask", "ask", "ask", "ask", "ask"], "and does not use itself up in one day");

const asking = live([0, 1, 2, 3, 8], false).state;
t.eq(live([8, 9, 30], false, N.close(asking, "ask", day(8))).shown, [null, null, null], "one press and it never asks again");

const s = live([0], true, { first: day(-20), day: day(-1), days: 9 });
t.eq(s.shown, ["news"], "news goes before the question");
const after = N.close(s.state, "news", day(0));
t.eq(live([0, 1], true, after).shown, [null, "ask"], "never both on one day");

for (const junk of [null, 5, "x", [], { days: "many", askDays: -1 }]) t.ok(N.open(junk, day(0), false).state.days === 1, `a broken record starts over (${JSON.stringify(junk)})`);
process.exit(t.report("notes") ? 1 : 0);
