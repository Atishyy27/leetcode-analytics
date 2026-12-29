// When a solved problem comes back, and in what order. Times are epoch seconds.
const t = require("./harness.cjs");
const R = require("../src/core/revisit.js");

const DAY = R.DAY;
const START = 1_760_054_400; // a midnight
const NOW = START + 10 * 3600;
const dayAt = (now) => ({ now: now, start: now - 10 * 3600, end: now + 14 * 3600 });
const today = dayAt(NOW);
const entry = (o) => Object.assign({ first: 0, seen: 0, rev: 0, ok: 0, due: NOW }, o);
const slugs = (p) => p.today.map((x) => x.slug);

// --- a solve ----------------------------------------------------------------
const one = R.addSolves(new Map(), [{ slug: "two-sum", solvedAt: NOW }]);
t.eq(one.get("two-sum"), { first: NOW, seen: NOW, rev: 0, ok: 0, due: NOW + 3 * DAY }, "a solved problem comes back after 3 days");
t.ok(R.addSolves(one, [{ slug: "two-sum", solvedAt: NOW }]) === one, "seeing the same solve again changes nothing, not even the Map");
t.eq(R.addSolves(new Map(), [{ slug: "x", solvedAt: NaN }, { slug: "", solvedAt: NOW }, null, { slug: "y" }, { slug: "z", solvedAt: 0 }]).size, 0, "a solve with no date or no slug is never given one");
t.eq(R.addSolves(new Map(), null).size, 0, "no recent list at all is fine");

const twice = [{ slug: "a", solvedAt: NOW }, { slug: "a", solvedAt: NOW - 9 * DAY }];
t.eq(R.addSolves(new Map(), twice).get("a").first, NOW - 9 * DAY, "of two solves in one list the earlier one is the first");
t.eq(R.addSolves(new Map(), twice).get("a").seen, NOW, "and the later one is the last seen");

const answered = new Map([["a", entry({ first: NOW - 20 * DAY, seen: NOW - 20 * DAY, rev: NOW - 5 * DAY, ok: 1, due: NOW + 2 * DAY })]]);
const again = R.addSolves(answered, [{ slug: "a", solvedAt: NOW - DAY }]).get("a");
t.eq([again.seen, again.ok, again.due], [NOW - DAY, 1, NOW + 2 * DAY], "solving it again is noted, and moves nothing");
t.eq(answered.get("a").seen, NOW - 20 * DAY, "the old state is not mutated");

// --- added by hand ----------------------------------------------------------
const hand = R.addByHand(new Map(), "old-one", NOW);
t.eq(hand.get("old-one"), { first: 0, seen: 0, rev: 0, ok: 0, due: NOW }, "a problem added by hand is due now and has no solve date");
t.eq(R.plan(hand, today).today[0].days, null, "and its age is unknown, not zero");
t.ok(R.addByHand(answered, "a", NOW) === answered, "adding one that is already there does not reset it");

// --- every transition -------------------------------------------------------
let s = one;
let now = NOW + 3 * DAY;
for (const gap of [7, 21, 60, 150, 150, 150]) {
  s = R.answer(s, "two-sum", true, dayAt(now));
  t.eq((s.get("two-sum").due - now) / DAY, gap, `Still know it moves on to ${gap} days`);
  now += gap * DAY;
}
t.eq(s.get("two-sum").ok, 6, "six answers in a row are counted");
s = R.answer(s, "two-sum", false, dayAt(now));
t.eq([s.get("two-sum").ok, (s.get("two-sum").due - now) / DAY], [0, 3], "Had to look it up goes back to the first step from the last one");
t.eq(s.get("two-sum").first, NOW, "the first solve is never lost");
s = R.answer(one, "two-sum", false, dayAt(NOW + 3 * DAY));
t.eq([s.get("two-sum").ok, s.get("two-sum").due], [0, NOW + 6 * DAY], "Had to look it up on the first step stays on the first step");

t.eq(R.plan(one, dayAt(NOW + 4 * DAY)).today.length, 1, "a problem left alone is on the list");
t.eq(R.plan(one, dayAt(NOW + 5 * DAY)).today.length, 1, "and on the next day's list too, unchanged");

t.ok(R.answer(one, "two-sum", true, today) === one, "a problem that is not due cannot be answered");
const onceDay = dayAt(NOW + 3 * DAY);
const once = R.answer(one, "two-sum", true, onceDay);
t.ok(R.answer(once, "two-sum", true, onceDay) === once, "so a double click, or a second tab, moves it once");
t.ok(R.answer(one, "nope", true, today) === one, "answering a problem that is not there does nothing");

// --- the edge of the day ----------------------------------------------------
t.eq(R.plan(new Map([["a", entry({ due: today.end - 1 })]]), today).today.length, 1, "due later today is due today");
const tomorrow = R.plan(new Map([["a", entry({ due: today.end })]]), today);
t.eq([tomorrow.today.length, tomorrow.nextInDays], [0, 1], "due at midnight is tomorrow's");
t.eq(R.plan(one, today).nextInDays, 3, "a problem solved this morning is due in 3 days");

// --- order ------------------------------------------------------------------
const order = new Map([
  ["long-gap", entry({ rev: NOW - 154 * DAY, ok: 5, due: NOW - 4 * DAY })],
  ["short-gap", entry({ first: NOW - 5 * DAY, seen: NOW - 5 * DAY, due: NOW - 2 * DAY })],
  ["easy", entry({ first: NOW - 4 * DAY, seen: NOW - 4 * DAY, due: NOW - DAY })],
  ["hard", entry({ first: NOW - 4 * DAY, seen: NOW - 4 * DAY, due: NOW - DAY - 60 })],
  ["unrated", entry({ first: NOW - 4 * DAY, seen: NOW - 4 * DAY, due: NOW - DAY - 90 })],
]);
const rating = { "long-gap": 3000, "short-gap": 1200, easy: 1300, hard: 2400 };
const ordered = R.plan(order, today, (k) => rating[k]);
t.eq(slugs(ordered), ["short-gap", "hard", "easy", "unrated", "long-gap"], "late against its own gap first, then the harder one, unrated last");
t.eq(ordered.today[3].rating, null, "no rating stays null");
t.eq(ordered.today.map((x) => x.days), [5, 4, 4, 4, 154], "days since last seen counts from the solve or the answer, whichever is later");

// --- the cap ----------------------------------------------------------------
const many = new Map();
for (let i = 0; i < 12; i++) many.set("p" + i, entry({ first: NOW - 40 * DAY, seen: NOW - 40 * DAY, due: NOW - 37 * DAY }));
let p = R.plan(many, today, (k) => 1000 + Number(k.slice(1)));
t.eq(slugs(p), ["p11", "p10", "p9", "p8", "p7"], "twelve are due and five are shown");
t.eq(p.waiting, 7, "the other seven are waiting");
let left = many;
for (const k of slugs(p)) left = R.answer(left, k, true, today);
p = R.plan(left, today);
t.eq([p.today.length, p.waiting, p.answered], [0, 7, 5], "after five answers the day is over, and the rest still wait");
t.eq(R.plan(left, dayAt(NOW + DAY)).today.length, 5, "and five more come up the next day");

// --- empty ------------------------------------------------------------------
t.eq(R.plan(new Map(), today), { today: [], waiting: 0, nextInDays: null, answered: 0, total: 0 }, "an empty list is empty, not an error");

// --- a clock that was wrong -------------------------------------------------
const future = new Map([["a", entry({ first: NOW - 30 * DAY, seen: NOW - 30 * DAY, rev: NOW + 2000 * DAY, ok: 2, due: NOW + 2021 * DAY })]]);
p = R.plan(future, today);
t.eq([slugs(p), p.today[0].days], [["a"], 30], "an answer dated years ahead does not hide the problem for years");
const repaired = R.answer(future, "a", true, today).get("a");
t.eq([repaired.rev, repaired.ok, repaired.due], [NOW, 3, NOW + 60 * DAY], "answering it puts the dates right and keeps the streak");

const healthy = new Map([["a", entry({ first: NOW - 9 * DAY, seen: NOW - 9 * DAY, rev: NOW - DAY, ok: 1, due: NOW + 6 * DAY })]]);
const yearAgo = R.plan(healthy, dayAt(NOW - 365 * DAY));
t.eq([yearAgo.today.length, yearAgo.today[0].days], [1, null], "with the clock a year behind the problem shows, and no age is made up");
t.eq(R.plan(healthy, today).nextInDays, 6, "and when the clock is right again so is the schedule");
t.eq(R.plan(R.addSolves(new Map(), [{ slug: "a", solvedAt: NOW + 120 }]), today).nextInDays, 3, "two minutes of difference with LeetCode's clock is not a wrong clock");

// --- merging ----------------------------------------------------------------
const mine = new Map([
  ["both", entry({ first: 200, seen: 900, rev: 1000, ok: 2, due: 5000 })],
  ["only-mine", entry({ due: 10 })],
  ["tie", entry({ rev: 50, ok: 3, due: 80 })],
  ["undated", entry({ due: 700 })],
]);
const theirs = new Map([
  ["both", entry({ first: 100, seen: 1500, rev: 800, ok: 4, due: 9000 })],
  ["only-theirs", entry({ due: 20 })],
  ["tie", entry({ rev: 50, ok: 0, due: 60 })],
  ["undated", entry({ first: 300, seen: 300, due: 900 })],
]);
const flat = (m) => [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1));
const m = R.merge(mine, theirs);
t.eq(m.get("both"), { first: 100, seen: 1500, rev: 1000, ok: 2, due: 5000 }, "the later answer wins, the earliest solve and latest sighting are kept");
t.eq([m.has("only-mine"), m.has("only-theirs"), m.size], [true, true, 5], "nothing from either side is lost");
t.eq(m.get("tie").ok, 0, "two answers in the same second: the cautious one wins");
t.eq(m.get("undated").first, 300, "a known date beats an unknown one");
t.eq(flat(R.merge(theirs, mine)), flat(m), "the order of merging does not matter");
t.eq(flat(R.merge(m, theirs)), flat(m), "merging the same copy again changes nothing");

const dated = R.merge(healthy, R.saneAll(future, NOW));
t.eq(dated.get("a").rev, NOW - DAY, "an imported answer from the future does not beat a real one");

// --- the stored record ------------------------------------------------------
t.eq(flat(R.decode(JSON.parse(JSON.stringify(R.encode(mine)))).state), flat(mine), "a record survives being stored");
t.eq(R.decode(null), { state: new Map(), dropped: 0, unreadable: false }, "nothing stored is an empty list, not a broken one");
for (const junk of ["garbage", 7, [], {}, { v: 2, p: {} }, { v: 1 }, { v: 1, p: [] }]) {
  t.eq(R.decode(junk).unreadable, true, `${JSON.stringify(junk)} is unreadable`);
}
const partly = R.decode({ v: 1, p: { good: [1, 1, 0, 0, 9], short: [1], text: [1, 1, 0, 0, "9"], minus: [1, 1, 0, -1, 9], never: [1, 1, 0, 0, 0], "../x": [1, 1, 0, 0, 9], constructor: [1, 1, 0, 0, 9] } });
t.eq([[...partly.state.keys()], partly.dropped, partly.unreadable], [["good", "constructor"], 5, false], "bad rows go one by one and good ones stay");

// --- 2,000 problems ---------------------------------------------------------
const big = new Map();
for (let i = 0; i < 2000; i++) big.set("a-problem-with-a-long-name-" + i, entry({ first: NOW - i * DAY, seen: NOW - i * DAY, rev: i % 2 ? NOW - (i % 90) * DAY : 0, ok: i % 6, due: NOW + ((i % 200) - 100) * DAY }));
const began = Date.now();
p = R.plan(big, today, () => 1500);
const merged = R.merge(big, R.decode(R.encode(big)).state);
const took = Date.now() - began;
t.eq([p.total, merged.size], [2000, 2000], "2,000 problems all count");
t.ok(p.today.length <= 5 && p.waiting > 900, `and five or fewer are shown (${p.today.length}, ${p.waiting} waiting)`);
t.ok(took < 500, `planning, storing and merging 2,000 problems is quick (${took} ms)`);
const size = JSON.stringify(R.encode(big)).length;
t.ok(size < 250 * 1024, `and the record stays small (${Math.round(size / 1024)} KB)`);

// --- the answer right after a solve ---
{
  const now = 1_800_000_000;
  const day = { now: now, start: now - 3600, end: now + 3600 };
  const s = { slug: "two-sum", solvedAt: now - 30 };
  const gap = (state) => (state.get("two-sum").due - now) / R.DAY;
  const alone = R.solved(new Map(), s, true, day);
  t.eq([gap(alone), alone.get("two-sum").ok], [7, 1], "a new problem solved alone comes back in 7 days");
  t.eq(gap(R.solved(new Map(), s, false, day)), 3, "one that was looked up comes back in 3");
  t.eq(gap(R.solved(R.addSolves(new Map(), [s]), s, true, day)), 7, "also when the profile page had already listed it");
  t.eq(gap(R.solved(alone, s, true, day)), 7, "answering twice for one solve changes nothing");
  const known = (due, ok) => new Map([["two-sum", { first: now - 90 * R.DAY, seen: now - 30 * R.DAY, rev: now - 30 * R.DAY, ok: ok, due: due }]]);
  t.eq(gap(R.solved(known(now - R.DAY, 2), s, true, day)), 60, "one that was due moves up a step");
  t.eq(gap(R.solved(known(now + 40 * R.DAY, 3), s, true, day)), 60, "one practised early does not climb");
  t.eq(gap(R.solved(known(now + 40 * R.DAY, 3), s, false, day)), 3, "one that had to be looked up starts over");
  t.eq(R.plan(alone, day).answered, 0, "a new solve does not use up one of today's five");
}

process.exit(t.report("revisit") ? 1 : 0);
