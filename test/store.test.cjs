// The revisit list in storage: what a cache clear, a full disk, a failed read
// and two writers at once do to it.
const t = require("./harness.cjs");

let data = {};
let failSets = 0;
let failGets = 0;
const runtime = { lastError: undefined };
function answer(cb, value, error) {
  setTimeout(() => {
    runtime.lastError = error ? { message: error } : undefined;
    cb(value);
    runtime.lastError = undefined;
  }, 1);
}
global.chrome = {
  runtime: runtime,
  storage: {
    local: {
      get(keys, cb) {
        if (failGets > 0) return failGets--, answer(cb, undefined, "read failed");
        const all = JSON.parse(JSON.stringify(data));
        answer(cb, keys === null ? all : Object.fromEntries(keys.filter((k) => k in all).map((k) => [k, all[k]])));
      },
      set(obj, cb) {
        if (failSets > 0) return failSets--, answer(cb, undefined, "QUOTA_BYTES quota exceeded");
        Object.assign(data, JSON.parse(JSON.stringify(obj)));
        answer(cb);
      },
      remove(keys, cb) {
        for (const k of keys) delete data[k];
        answer(cb);
      },
    },
  },
};
console.warn = () => {};
require("../src/platform/store.js");
const S = globalThis.LCA.store;
const caught = (p) => p.then(() => null, (e) => e.message);

(async () => {
  await S.updateRevisit("Someone", (raw) => {
    t.eq(raw, null, "nothing stored reads as null");
    return { n: 1 };
  });
  t.eq(await S.readRevisit("someone"), { n: 1 }, "the account name is not case sensitive");
  t.eq(data["lca2:revisit:someone"].exp, null, "the list has no expiry");
  t.eq(await S.readRevisit("other"), null, "another account has its own");

  // two writers at once
  await Promise.all([1, 2, 3].map(() => S.updateRevisit("someone", async (raw) => ({ n: raw.n + 1 }))));
  t.eq((await S.readRevisit("someone")).n, 4, "three changes at once all count");

  const before = JSON.stringify(data);
  await S.updateRevisit("someone", () => undefined);
  t.eq(JSON.stringify(data), before, "undefined means leave it alone");

  // whose list the toolbar shows
  t.eq(await S.lastAccount(), "someone", "with one list, that one");
  await S.updateRevisit("Second", () => ({ n: 1 }));
  await S.set("me", "SomeOne");
  t.eq(await S.lastAccount(), "SomeOne", "with two, the account seen last");
  await S.set("me", "nolist");
  t.ok(["someone", "second"].includes(await S.lastAccount()), "an account without a list is not chosen");
  await S.del("me");
  delete data["lca2:revisit:second"];

  // clear cache
  await S.setSettings({ bucket: 200 });
  await S.set("universe:someone", [1], 1000);
  await S.keepUnreadable("someone", "junk");
  await S.set("about", { asked: true });
  await S.clearAll();
  t.eq(Object.keys(data).sort(), ["lca2:about", "lca2:revisit:someone", "lca2:revisit:someone:unreadable", "lca2:settings"], "a cache clear keeps the settings and the revisit list");

  // full
  await S.set("universe:someone", [1], 1000);
  failSets = 1;
  await S.updateRevisit("someone", () => ({ n: 5 }));
  t.eq([(await S.readRevisit("someone")).n, "lca2:universe:someone" in data], [5, false], "when storage is full the cache makes room for the list");
  failSets = 2;
  t.ok(/refused/.test(await caught(S.updateRevisit("someone", () => ({ n: 6 })))), "and if that is not enough, it says so");
  t.eq((await S.readRevisit("someone")).n, 5, "with the old list intact");

  // a failed read must not turn into an empty list
  failGets = 1;
  let ran = false;
  t.eq(await caught(S.updateRevisit("someone", () => ((ran = true), { n: 0 }))), "read failed", "a failed read is an error");
  t.eq([ran, (await S.readRevisit("someone")).n], [false, 5], "and nothing is written over the list");
  await S.updateRevisit("someone", (raw) => ({ n: raw.n + 1 }));
  t.eq((await S.readRevisit("someone")).n, 6, "a failure does not block the next change");

  data["lca2:revisit:someone"] = "not even a box";
  t.eq(await S.readRevisit("someone"), "not even a box", "a broken box is handed over as it is, not hidden");

  // the browser's own lock, where there is one
  const asked = [];
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: { request: (name, fn) => (asked.push(name), fn()) } } });
  await S.updateRevisit("Someone", () => ({ n: 7 }));
  t.eq(asked, ["lca2:revisit:someone"], "tabs take turns through one lock per account");

  process.exit(t.report("store") ? 1 : 0);
})();
