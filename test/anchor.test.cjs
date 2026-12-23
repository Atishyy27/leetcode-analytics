// waitForAnchor with a hand-turned clock and a fake document. The rule under
// test: a finder that matches almost any page must not win while the right
// place is still being drawn.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const T = require("./harness.cjs");

function world() {
  const w = { now: 1000, mutate: null, tick: null, stopped: 0 };
  const sandbox = {
    Promise: Promise,
    Map: Map,
    Number: Number,
    Date: { now: () => w.now },
    document: { documentElement: {} },
    MutationObserver: class {
      constructor(cb) { w.mutate = cb; }
      observe() {}
      disconnect() { w.stopped++; }
    },
    setInterval: (fn) => { w.tick = fn; return 1; },
    clearInterval: () => { w.tick = null; },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", "platform", "ui.js"), "utf8"), sandbox);
  w.wait = sandbox.LCA.ui.waitForAnchor;
  return w;
}

const HOLDS = [0, 3000];
async function settled(p) {
  let out = "waiting";
  p.then((v) => { out = v; });
  for (let i = 0; i < 5; i++) await Promise.resolve();
  return out;
}

(async () => {
  // the profile column shows up 800 ms late, the catch-all is there from the start
  let w = world();
  let column = null;
  let p = w.wait([() => column, () => "body"], 12000, { holds: HOLDS });
  T.eq(await settled(p), "waiting", "the catch-all does not win on the first look");
  w.now += 800;
  column = "column";
  w.mutate();
  T.eq(await settled(p), { node: "column", strategy: 0 }, "the column wins when it appears");
  T.ok(w.stopped > 0 && w.tick === null, "the observer and the timer are both stopped");

  // the column never comes: the catch-all gets its turn after the hold
  w = world();
  p = w.wait([() => null, () => "body"], 12000, { holds: HOLDS });
  w.now += 2500;
  w.tick();
  T.eq(await settled(p), "waiting", "still holding at 2.5 seconds");
  w.now += 1000;
  w.tick();
  T.eq(await settled(p), { node: "body", strategy: 1 }, "the catch-all answers after 3 seconds, with no mutation needed");

  // already there: no waiting at all
  w = world();
  T.eq(await settled(w.wait([() => "column", () => "body"], 12000, { holds: HOLDS })), { node: "column", strategy: 0 }, "a column that is already there is used at once");

  // nothing ever matches
  w = world();
  p = w.wait([() => null], 5000);
  w.now += 5600;
  w.tick();
  T.eq(await settled(p), null, "null after the timeout");

  // the reader leaves
  w = world();
  const ctl = new AbortController();
  p = w.wait([() => null], 5000, { signal: ctl.signal });
  ctl.abort();
  T.eq(await settled(p), null, "leaving the page ends the wait");
  T.ok(w.stopped > 0 && w.tick === null, "and stops watching");
  w = world();
  T.eq(await settled(w.wait([() => "column"], 5000, { signal: ctl.signal })), null, "an already cancelled wait does not start");

  // bursts of mutations do not mean bursts of scans
  w = world();
  let looks = 0;
  w.wait([() => { looks++; return null; }], 5000);
  for (let i = 0; i < 50; i++) { w.now += 2; w.mutate(); }
  T.eq(looks, 1, "50 mutations in 100 ms cost no extra scan");
  w.now += 100;
  w.mutate();
  T.eq(looks, 2, "a scan runs again once 150 ms have passed");

  // callers that pass no options keep the old behaviour
  w = world();
  T.eq(await settled(w.wait([() => null, () => "second"], 5000)), { node: "second", strategy: 1 }, "without holds the first match wins");

  process.exit(T.report("anchor"));
})();
