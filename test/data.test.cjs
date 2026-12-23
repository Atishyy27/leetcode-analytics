// data.js against a service worker that can fail. A failed load must not be
// remembered, or the panel's Retry button hands back the same failure.
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const T = require("./harness.cjs");

function load(replies) {
  const asked = [];
  const chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(msg, cb) {
        asked.push(msg.type);
        const next = replies.shift();
        if (next === "throws") throw new Error("Extension context invalidated.");
        Promise.resolve().then(() => cb(next));
      },
    },
  };
  const sandbox = { chrome: chrome, Promise: Promise, Error: Error, String: String };
  sandbox.globalThis = sandbox;
  sandbox.LCA = {
    store: { getSettings: async () => ({ liveRatings: false }) },
    ratings: { parseTable: (text) => ({ text: text }) },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", "platform", "data.js"), "utf8"), sandbox);
  return { data: sandbox.LCA.data, asked: asked };
}

const good = { ok: true, text: "table", source: "bundled" };
const message = async (p) => { try { await p; return null; } catch (e) { return e.message; } };

(async () => {
  let m = load([{ ok: false, error: "worker asleep" }, good]);
  T.ok(/worker asleep/.test(await message(m.data.load())), "a failed load says why");
  T.eq((await m.data.load()).text, "table", "the next load tries again and works");
  T.eq(m.asked.length, 2, "the worker was asked twice");

  m = load(["throws", good]);
  T.ok(/context invalidated/.test(await message(m.data.load())), "a dead extension context is reported");
  T.eq((await m.data.load()).text, "table", "and is not remembered either");

  m = load([good]);
  const [a, b] = await Promise.all([m.data.load(), m.data.load()]);
  T.ok(a === b, "two callers at once share one table");
  T.ok((await m.data.load()) === a, "a loaded table is kept");
  T.eq(m.asked.length, 1, "three loads cost one message");

  m = load([undefined]);
  T.ok(/no response/.test(await message(m.data.load())), "no reply at all is an error");

  process.exit(T.report("data"));
})();
