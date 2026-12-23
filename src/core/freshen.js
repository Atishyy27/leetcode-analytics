/**
 * Keeping what the panel shows honest about its age.
 *
 * applyRecent: the cached problem list is a full read of LeetCode and is
 * trusted for 12 hours. Your 20 latest accepted solves cost one request and
 * already say which of those problems are now done, so they are laid over the
 * cached list in memory. The cache itself is not rewritten, so its age stays
 * the age of the full read.
 *
 * staleLine: the rating table is a snapshot and the dataset changes weekly,
 * so when the snapshot is old the panel says so.
 */
(function (root, factory) {
  const api = factory();
  root.LCA = root.LCA || {};
  root.LCA.freshen = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : self, function () {
  "use strict";

  const STALE_DAYS = 21;
  const RECENT_LIMIT = 20;

  /**
   * rows:   the unpacked problem list, { slug, solved, ... }
   * recent: [{ slug }] from the recent accepted list
   *
   * added counts problems that were unsolved in the cache and are solved in
   * recent. maybeMore is true when all 20 slots are filled with solves made
   * after the list was read, because then there may be a 21st nobody returned.
   */
  function applyRecent(rows, recent, readAtMs) {
    const list = Array.isArray(recent) ? recent : [];
    const slugs = new Set();
    for (const r of list) {
      const s = String((r && r.slug) || "").toLowerCase();
      if (s) slugs.add(s);
    }
    if (slugs.size === 0) return { rows: rows, added: 0, maybeMore: false };

    let added = 0;
    const out = rows.map((p) => {
      if (p.solved || !slugs.has(String(p.slug || "").toLowerCase())) return p;
      added += 1;
      return Object.assign({}, p, { solved: true });
    });

    const full = list.length >= RECENT_LIMIT;
    const maybeMore = full && Number.isFinite(readAtMs) ? list.every((r) => r && r.solvedAt * 1000 > readAtMs) : added >= RECENT_LIMIT;
    return { rows: added ? out : rows, added: added, maybeMore: maybeMore };
  }

  function snapshotAgeDays(snapshot, nowMs) {
    const t = Date.parse(snapshot);
    if (!Number.isFinite(t)) return null;
    return Math.floor((nowMs - t) / 86400000);
  }

  /**
   * What to say when the ratings are old, null when they are not. note is why
   * a refresh that is switched on fell back to the shipped table; telling that
   * reader to switch it on would be wrong.
   */
  function staleLine(snapshot, nowMs, note) {
    const days = snapshotAgeDays(snapshot, nowMs);
    if (days === null || days <= STALE_DAYS) return null;
    const next = note ? `Weekly refresh is on but did not work (${note}).` : "Click the extension icon and turn on weekly refresh.";
    return `Ratings are ${days} days old, so problems from newer contests may show no rating. ${next}`;
  }

  return { applyRecent, snapshotAgeDays, staleLine, STALE_DAYS, RECENT_LIMIT };
});
