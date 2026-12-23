// Laying the recent accepted list over a cached problem list.
const T = require("./harness.cjs");
const F = require("../src/core/freshen.js");
const pack = require("../src/core/pack.js");
const join = require("../src/core/join.js");

const rows = ["a", "b", "c", "d"].map((s, i) => ({ slug: s, title: s, difficulty: "Easy", solved: s === "d", paidOnly: false, tags: ["Array"], acRate: 50 }));
const bySlug = new Map(rows.map((r, i) => [r.slug, { rating: 1500 + i, id: String(i), contest: "weekly-contest-1", index: "Q1", title: r.slug }]));

// two of the three unsolved are in recent, plus one already solved
let r = F.applyRecent(rows, [{ slug: "a" }, { slug: "b" }, { slug: "d" }]);
T.eq(r.added, 2, "two newly solved problems are found");
T.eq(r.rows.filter((p) => p.solved).map((p) => p.slug), ["a", "b", "d"], "a, b and the old d are solved");
T.eq(r.maybeMore, false, "two new solves is not a full window");
T.eq(rows.filter((p) => p.solved).length, 1, "the cached rows are not mutated");

// the join counts move by exactly the added number
const before = join.build(rows, bySlug).ratedSolved;
const after = join.build(r.rows, bySlug).ratedSolved;
T.eq(after - before, 2, "ratedSolved goes up by 2");

// nothing new: the very same array comes back
r = F.applyRecent(rows, [{ slug: "d" }]);
T.eq(r.added, 0, "an already solved problem adds nothing");
T.ok(r.rows === rows, "no new array when nothing changed");

// unknown slug is ignored, never invented
r = F.applyRecent(rows, [{ slug: "not-in-the-list" }]);
T.eq(r.added, 0, "an unknown slug is ignored");
T.eq(r.rows.length, rows.length, "the list does not grow");

// case-insensitive slugs
r = F.applyRecent(rows, [{ slug: "A" }]);
T.eq(r.added, 1, "slug case does not matter");

// empty and junk input
T.eq(F.applyRecent(rows, []).added, 0, "empty recent adds nothing");
T.eq(F.applyRecent(rows, null).added, 0, "null recent adds nothing");
T.eq(F.applyRecent(rows, [null, {}, { slug: "" }]).added, 0, "junk entries add nothing");

// a full window of new solves may hide more
const many = Array.from({ length: 30 }, (_, i) => ({ slug: "p" + i, title: "p" + i, difficulty: "Easy", solved: false, paidOnly: false, tags: [], acRate: 1 }));
const recent20 = many.slice(0, 20).map((p) => ({ slug: p.slug }));
r = F.applyRecent(many, recent20);
T.eq(r.added, 20, "20 new solves are all added");
T.eq(r.maybeMore, true, "a full window flags that there may be more");
T.eq(r.rows.filter((p) => p.solved).length, 20, "the 10 older ones stay unsolved");

// the honest version of that: 20 slots, all solved after the list was read
const readAt = 1700000000000;
const at = (n, sec) => Array.from({ length: n }, (_, i) => ({ slug: "p" + i, solvedAt: 1700000000 + sec }));
T.eq(F.applyRecent(many, at(20, 60), readAt).maybeMore, true, "20 solves since the list was read may hide a 21st");
const oneOld = at(20, 60);
oneOld[19].solvedAt = 1700000000 - 60;
T.eq(F.applyRecent(many, oneOld, readAt).maybeMore, false, "one older solve in the 20 means nothing is missing");
const resolved = many.map((p, i) => Object.assign({}, p, { solved: i === 0 }));
r = F.applyRecent(resolved, at(20, 60), readAt);
T.eq([r.added, r.maybeMore], [19, true], "a problem solved again does not hide the gap");
T.eq(F.applyRecent(many, at(19, 60), readAt).maybeMore, false, "19 solves cannot hide any");

// the stale line does not ask for a switch that is already on
const old = Date.parse("2026-12-23T00:00:00Z");
T.ok(/turn on weekly refresh/.test(F.staleLine("2026-11-25", old)), "refresh off: the line says how to turn it on");
const tried = F.staleLine("2026-11-25", old, "the permission is not granted");
T.ok(/is on but did not work \(the permission is not granted\)/.test(tried) && !/turn on/.test(tried), "refresh on but failing: the line says why instead");

// survives the cache round trip the profile uses
const back = pack.unpack(pack.pack(rows, { me: "x" }));
T.eq(F.applyRecent(back, [{ slug: "c" }]).added, 1, "works on rows that came out of the cache format");

process.exit(T.report("freshen"));
