/**
 * chrome.storage.local with an expiry date on everything.
 *
 * v1 had no cache at all: every profile view re-downloaded the rating dataset
 * and re-walked the API. The opposite mistake is a cache with no expiry, which
 * is how an extension ends up confidently showing a count from three weeks ago.
 * So nothing goes in without a ttl, and get() returning null covers both
 * "never stored" and "too old" because the caller should treat them the same.
 *
 * Three things are not cache and are kept apart from it below: the settings,
 * the revisit list, which cannot be downloaded again from anywhere, and the
 * record of what the panel already said about itself ("about").
 */
(function (root) {
  "use strict";
  const LCA = (root.LCA = root.LCA || {});

  const PREFIX = "lca2:";
  const has = typeof chrome !== "undefined" && chrome.storage && chrome.storage.local;

  function key(k) {
    return PREFIX + k;
  }

  function get(k) {
    if (!has) return Promise.resolve(null);
    return new Promise((resolve) => {
      chrome.storage.local.get([key(k)], (res) => {
        if (chrome.runtime.lastError) return resolve(null);
        const box = res[key(k)];
        if (!box || typeof box !== "object") return resolve(null);
        if (Number.isFinite(box.exp) && Date.now() > box.exp) {
          // Drop it on read rather than leaving dead bytes in the quota.
          chrome.storage.local.remove([key(k)], () => void chrome.runtime.lastError);
          return resolve(null);
        }
        resolve({ value: box.v, at: box.at, exp: box.exp });
      });
    });
  }

  function set(k, value, ttlMs) {
    if (!has) return Promise.resolve(false);
    const box = { v: value, at: Date.now(), exp: Number.isFinite(ttlMs) ? Date.now() + ttlMs : null };
    return new Promise((resolve) => {
      chrome.storage.local.set({ [key(k)]: box }, () => {
        // Over quota is the expected failure and it must not be fatal: the
        // caller can still work, just slower.
        if (chrome.runtime.lastError) {
          console.warn("[LCA] cache write failed:", chrome.runtime.lastError.message);
          return resolve(false);
        }
        resolve(true);
      });
    });
  }

  function del(k) {
    if (!has) return Promise.resolve();
    return new Promise((resolve) => chrome.storage.local.remove([key(k)], () => resolve()));
  }

  // options.js has the same rule for its "Clear cached data" button.
  function isCache(fullKey) {
    return fullKey.startsWith(PREFIX) && fullKey !== key(SETTINGS_KEY) && fullKey !== key("about") && !fullKey.startsWith(key(REVISIT));
  }

  function clearAll() {
    if (!has) return Promise.resolve(0);
    return new Promise((resolve) => {
      chrome.storage.local.get(null, (all) => {
        const mine = Object.keys(all || {}).filter(isCache);
        if (mine.length === 0) return resolve(0);
        chrome.storage.local.remove(mine, () => resolve(mine.length));
      });
    });
  }

  function bytes() {
    if (!has || !chrome.storage.local.getBytesInUse) return Promise.resolve(null);
    return new Promise((resolve) => chrome.storage.local.getBytesInUse(null, (b) => resolve(b)));
  }

  /** Settings are not cache: no ttl, survives a cache clear. */
  const SETTINGS_KEY = "settings";
  const DEFAULTS = {
    onProfile: true,
    onProblem: true,
    onProblemset: true,
    targetOffset: 100,
    liveRatings: false,
    bucket: 100,
  };

  function getSettings() {
    if (!has) return Promise.resolve(Object.assign({}, DEFAULTS));
    return new Promise((resolve) => {
      chrome.storage.local.get([key(SETTINGS_KEY)], (res) => {
        const raw = res && res[key(SETTINGS_KEY)];
        resolve(Object.assign({}, DEFAULTS, (raw && raw.v) || {}));
      });
    });
  }

  function setSettings(patch) {
    return getSettings().then((cur) => {
      const next = Object.assign({}, cur, patch);
      return new Promise((resolve) => {
        chrome.storage.local.set({ [key(SETTINGS_KEY)]: { v: next, at: Date.now(), exp: null } }, () => resolve(next));
      });
    });
  }

  /**
   * The revisit list: one record per account, no ttl.
   *
   * get() answers null when a read fails, which is right for a cache. Here it
   * would mean writing an empty list over a full one, so this read rejects.
   */
  const REVISIT = "revisit:";

  const revisitKey = (account) => REVISIT + String(account).toLowerCase();

  function readRevisit(account) {
    if (!has) return Promise.reject(new Error("no extension storage on this page"));
    const k = key(revisitKey(account));
    return new Promise((resolve, reject) => {
      chrome.storage.local.get([k], (res) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        const box = res[k];
        if (box === undefined || box === null) return resolve(null);
        resolve(box.v === undefined ? box : box.v);
      });
    });
  }

  let lastTurn = Promise.resolve();

  /**
   * One read-change-write at a time. chrome.storage has no transactions, so
   * without the lock two tabs read the same list and the slower one erases the
   * other's answer. Where Web Locks are missing, this tab still queues behind
   * itself.
   */
  function inTurn(name, fn) {
    if (typeof navigator !== "undefined" && navigator.locks) return navigator.locks.request(name, fn);
    const mine = lastTurn.then(fn);
    lastTurn = mine.catch(() => {});
    return mine;
  }

  /**
   * change(raw) gets what is stored (null for nothing) and returns what to
   * store, or undefined to leave it alone. Rejects when it could not be saved.
   */
  function updateRevisit(account, change) {
    const k = revisitKey(account);
    return inTurn(key(k), async () => {
      const next = await change(await readRevisit(account));
      if (next === undefined || (await set(k, next))) return;
      // Most likely full. Everything else here can be downloaded again.
      await clearAll();
      if (!(await set(k, next))) throw new Error("the browser refused to store it");
    });
  }

  /**
   * Whose list to show where there is no profile page to say so: the account
   * seen last, or the list that changed last. null when there is none.
   */
  async function lastAccount() {
    if (!has) return null;
    const all = await new Promise((resolve) => chrome.storage.local.get(null, (res) => resolve(res || {})));
    const start = key(REVISIT);
    const lists = Object.keys(all).filter((k) => k.startsWith(start) && !k.endsWith(":unreadable"));
    const me = all[key("me")] && all[key("me")].v;
    if (me && lists.includes(key(revisitKey(me)))) return me;
    lists.sort((a, b) => ((all[b] && all[b].at) || 0) - ((all[a] && all[a].at) || 0));
    return lists.length ? lists[0].slice(start.length) : null;
  }

  /** Put a record we cannot read to one side, where nothing writes over it. */
  function keepUnreadable(account, raw) {
    return set(revisitKey(account) + ":unreadable", raw);
  }

  LCA.store = { get, set, del, clearAll, bytes, getSettings, setSettings, readRevisit, updateRevisit, lastAccount, keepUnreadable, DEFAULTS, PREFIX };
})(typeof globalThis !== "undefined" ? globalThis : self);
