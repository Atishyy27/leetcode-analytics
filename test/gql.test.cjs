// gql.js against a mocked fetch. No network: LeetCode is replaced by a script
// of canned responses, one per call, so every status the client has to survive
// can be forced.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const T = require("./harness.cjs");

function load(responses) {
  const calls = [];
  const clocks = [];
  const sandbox = {
    document: { cookie: "csrftoken=abc" },
    DOMException: DOMException,
    AbortController: AbortController,
    Object: Object,
    JSON: JSON,
    Promise: Promise,
    Number: Number,
    Math: Math,
    Error: Error,
    // Backoff sleeps run at once, the delay logic is not what is under test.
    // The request clock is longer than any backoff, so it is held here and only
    // rings when a response is marked hangs.
    setTimeout: (fn, ms) => {
      if (ms < 15000) { fn(); return 0; }
      clocks.push(fn);
      return clocks.length;
    },
    clearTimeout: (id) => { if (id) clocks[id - 1] = null; },
    fetch: async (url, init) => {
      calls.push({ url: url, body: JSON.parse(init.body) });
      const next = responses.shift();
      if (!next) throw new Error("mock ran out of responses");
      if (next.throws) throw new TypeError(next.throws);
      if (next.after) await next.after;
      const hang = () => new Promise((_resolve, reject) => {
        const quit = () => reject(new DOMException("aborted", "AbortError"));
        if (init.signal.aborted) return quit();
        init.signal.addEventListener("abort", quit, { once: true });
        if (next.leave) return next.leave();
        clocks[clocks.length - 1]();
      });
      if (next.hangs) return hang();
      return {
        status: next.status,
        ok: next.status >= 200 && next.status < 300,
        headers: { get: () => null },
        json: async () => {
          if (next.bodyHangs) return hang();
          if (next.notJson) throw new SyntaxError("Unexpected token <");
          return next.json;
        },
      };
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", "platform", "gql.js"), "utf8"), sandbox);
  return { gql: sandbox.LCA.gql, calls: calls, pending: () => clocks.filter(Boolean).length };
}

const ok = (data) => ({ status: 200, json: { data: data } });

(async () => {
  // signed in
  let m = load([ok({ userStatus: { username: "alice", isSignedIn: true } })]);
  T.eq(await m.gql.whoAmI(), { state: "user", username: "alice" }, "signed in gives the username");
  T.eq(m.calls.length, 1, "one request for the identity lookup");
  T.eq(m.calls[0].body.operationName, "globalData", "operation name is globalData");

  // signed out is its own answer, not an error
  m = load([ok({ userStatus: { username: "", isSignedIn: false } })]);
  T.eq(await m.gql.whoAmI(), { state: "signedOut" }, "signed out is reported as signed out");

  // userStatus missing entirely: LeetCode changed shape, so say error not signed out
  m = load([ok({})]);
  const odd = await m.gql.whoAmI();
  T.eq(odd.state, "error", "a missing userStatus is an error, not signed out");

  // 429 forever: 1 try + 3 retries then an error with the status in it
  m = load([{ status: 429 }, { status: 429 }, { status: 429 }, { status: 429 }]);
  const r429 = await m.gql.whoAmI();
  T.eq(r429.state, "error", "429 past the retries is an error");
  T.ok(/429/.test(r429.message), "the error names the 429");
  T.eq(m.calls.length, 4, "429 is tried 4 times, then given up");

  // 500 then success: the retry saves it
  m = load([{ status: 500 }, ok({ userStatus: { username: "bob", isSignedIn: true } })]);
  T.eq(await m.gql.whoAmI(), { state: "user", username: "bob" }, "a 500 followed by success recovers");

  // 500 forever
  m = load([{ status: 500 }, { status: 500 }, { status: 500 }, { status: 500 }]);
  T.eq((await m.gql.whoAmI()).state, "error", "500 past the retries is an error");

  // network failure (what a timeout looks like once fetch gives up)
  m = load([{ throws: "Failed to fetch" }, { throws: "Failed to fetch" }, { throws: "Failed to fetch" }, { throws: "Failed to fetch" }]);
  const net = await m.gql.whoAmI();
  T.eq(net.state, "error", "network failure is an error");
  T.ok(/Failed to fetch/.test(net.message), "the error carries the cause");

  // GraphQL errors field
  m = load([{ status: 200, json: { errors: [{ message: "rate limited" }] } }]);
  const gerr = await m.gql.whoAmI();
  T.eq(gerr.state, "error", "a graphql errors field is an error");

  // an endpoint that never answers: tried twice, then said out loud
  m = load([{ hangs: true }, { hangs: true }]);
  const silent = await m.gql.whoAmI();
  T.eq(silent.state, "error", "no answer is an error, not an endless spinner");
  T.ok(/did not answer within 15 seconds/.test(silent.message), "the error says LeetCode did not answer");
  T.eq(m.calls.length, 2, "a silent endpoint is tried twice, not four times");
  T.eq(m.pending(), 0, "no clock is left running afterwards");

  // silent once, then fine
  m = load([{ hangs: true }, ok({ userStatus: { username: "carol", isSignedIn: true } })]);
  T.eq(await m.gql.whoAmI(), { state: "user", username: "carol" }, "one silent try followed by an answer recovers");

  // headers arrive, the body never does
  m = load([{ status: 200, bodyHangs: true }, { status: 200, bodyHangs: true }]);
  T.ok(/did not answer/.test((await m.gql.whoAmI()).message), "a body that stalls is caught by the same clock");

  // a reply that is not JSON is not a timeout
  m = load([{ status: 200, notJson: true }]);
  T.ok(/not JSON/.test((await m.gql.whoAmI()).message), "an html error page is reported as not JSON");
  T.eq(m.calls.length, 1, "a reply that is not JSON is not retried");

  // leaving the page while a request hangs is a navigation, never an error screen
  const leaving = new AbortController();
  m = load([{ hangs: true, leave: () => leaving.abort() }]);
  let left = null;
  try { await m.gql.whoAmI(leaving.signal); } catch (e) { left = e && e.name; }
  T.eq(left, "AbortError", "leaving mid-request stops with AbortError");
  T.eq(m.calls.length, 1, "nothing is retried after leaving");
  T.eq(m.pending(), 0, "leaving clears the clock");

  // the problem list gets a longer clock than a username
  m = load([{ hangs: true }, { hangs: true }]);
  let slow = null;
  try { await m.gql.fetchUniverse(); } catch (e) { slow = e.message; }
  T.ok(/within 45 seconds/.test(slow), "a page of the list is given 45 seconds");

  // one page that fails for good stops the other readers
  let started = 0;
  let stoppedBy = null;
  try {
    await m.gql.pool(Array.from({ length: 30 }, (_, i) => i), async (i) => {
      started++;
      await Promise.resolve();
      if (i === 1) throw new Error("page 2 failed");
      return i;
    }, 3);
  } catch (e) { stoppedBy = e.message; }
  for (let i = 0; i < 100; i++) await Promise.resolve();
  T.eq(stoppedBy, "page 2 failed", "the failure is the one that is reported");
  T.ok(started < 8, "the other readers stop soon after (" + started + " of 30 started)");

  // a page that turns up after the read has failed stays quiet
  let release;
  const gate = new Promise((r) => { release = r; });
  const third = { problemsetQuestionList: { total: 300, questions: Array.from({ length: 100 }, (_, i) => ({ titleSlug: "r" + i, title: "R" + i })) } };
  const progress = [];
  m = load([ok(third), { status: 400 }, Object.assign({ after: gate }, ok(third))]);
  T.ok(/400/.test(await (async () => { try { await m.gql.fetchUniverse((d) => progress.push(d)); return ""; } catch (e) { return e.message; } })()), "the read fails on its second page");
  const reported = progress.length;
  release();
  for (let i = 0; i < 100; i++) await Promise.resolve();
  T.eq(progress.length, reported, "the third page arrives late and does not touch the progress line");

  // a page that arrives without its rows is a failure, not a hole
  const list = (n) => ({ problemsetQuestionList: { total: 200, questions: Array.from({ length: n }, (_, i) => ({ titleSlug: "q" + i, title: "Q" + i })) } });
  m = load([ok(list(100)), ok({ problemsetQuestionList: null })]);
  let hole = null;
  try { await m.gql.fetchUniverse(); } catch (e) { hole = e.message; }
  T.ok(/did not arrive/.test(hole), "a page with no rows field is not kept as empty");

  // a failed read is never an empty answer
  const dead = () => [{ status: 500 }, { status: 500 }, { status: 500 }, { status: 500 }];
  const threw = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };
  m = load(dead());
  T.ok(/500/.test(await threw(() => m.gql.fetchRecent("alice", 20))), "a failed recent read throws, it is not an empty list");
  m = load(dead());
  T.ok(/500/.test(await threw(() => m.gql.fetchContest("alice"))), "a failed contest read throws, it is not 'no record'");

  // and a real empty answer still is one
  m = load([ok({ recentAcSubmissionList: [] })]);
  T.eq(await m.gql.fetchRecent("alice", 20), [], "no recent solves is an empty list");
  m = load([ok({ userContestRanking: null })]);
  T.eq(await m.gql.fetchContest("alice"), null, "never entered a contest is null");
  m = load([ok({ recentAcSubmissionList: [{ id: "1", title: "Two Sum", titleSlug: "two-sum", timestamp: "1700000000" }] })]);
  T.eq(await m.gql.fetchRecent("alice", 20), [{ slug: "two-sum", title: "Two Sum", solvedAt: 1700000000 }], "a recent solve keeps its shape");

  // abort is not swallowed into an error screen
  const ac = new AbortController();
  m = load([{ throws: "x" }]);
  ac.abort();
  let aborted = false;
  try {
    await m.gql.pool([1], async () => 1, 1, ac.signal);
  } catch (e) {
    aborted = e && e.name === "AbortError";
  }
  T.ok(aborted, "an aborted pool stops with AbortError");

  // the whole problem list: pages of 100, count of requests
  const page = (n) => ({ problemsetQuestionList: { total: 250, questions: Array.from({ length: n }, (_, i) => ({ titleSlug: "p" + i, title: "P" + i, difficulty: "Easy", status: i === 0 ? "ac" : null, isPaidOnly: false, acRate: 50, topicTags: [{ name: "Array" }] })) } });
  m = load([ok(page(100)), ok(page(100)), ok(page(50))]);
  const uni = await m.gql.fetchUniverse();
  T.eq(uni.length, 250, "250 problems come back from 3 pages");
  T.eq(m.calls.length, 3, "250 problems is 3 requests");
  T.eq(uni[0].solved, true, "status ac means solved");
  T.eq(uni[1].solved, false, "null status means unsolved");

  process.exit(T.report("gql"));
})();
