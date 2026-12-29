/**
 * The two lines the panel may add about itself, and when each one is over.
 *
 *   news  what an update added, for people who had an older version
 *   ask   a rating or a bug report, once somebody has come back on five days
 *
 * One line at most, never both. Any press ends it for good, and one that is
 * ignored stops by itself after it was there on three days. The record is
 * not cache, so clearing the cache does not start it again, and it never leaves
 * the browser.
 *
 *   days, day   how many days the panel was opened on, and the last of them
 *   first       the first of those days
 *   news        the last news that is over
 *   newsDays    days the current news was shown
 *   asked       true once the question is over
 *   askDays     days it was shown
 */
(function (root, factory) {
  const api = factory();
  root.LCA = root.LCA || {};
  root.LCA.notes = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : self, function () {
  "use strict";

  const NEWS = "2.4";
  const ASK_AFTER_VISITS = 5;
  const ASK_AFTER_DAYS = 7;
  const SHOW_DAYS = 3;

  const count = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0);
  const daysApart = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

  /**
   * raw is what was stored (or nothing), day is today as YYYY-MM-DD, and
   * hadOlder says whether this browser used a version from before the news.
   * Returns what to show now and the record to store.
   */
  function open(raw, day, hadOlder) {
    const s = Object.assign({}, raw && typeof raw === "object" ? raw : null);
    const firstTime = !s.first;
    const newDay = s.day !== day;
    if (firstTime) {
      s.first = day;
      if (!hadOlder) s.news = NEWS;
    }
    if (newDay) {
      s.day = day;
      s.days = count(s.days) + 1;
    }

    let show = null;
    if (s.news !== NEWS) {
      if (newDay) s.newsDays = count(s.newsDays) + 1;
      if (count(s.newsDays) > SHOW_DAYS) s.news = NEWS;
      else show = "news";
    }
    // Not on a day that already carried the news.
    else if (!s.asked && count(s.days) >= ASK_AFTER_VISITS && daysApart(s.first, day) >= ASK_AFTER_DAYS) {
      if (s.over !== day) {
        if (newDay || !count(s.askDays)) s.askDays = count(s.askDays) + 1;
        if (count(s.askDays) > SHOW_DAYS) s.asked = true;
        else show = "ask";
      }
    }
    return { show: show, state: s };
  }

  /** Somebody pressed something on the line, so it does not come back. */
  function close(state, which, day) {
    return Object.assign({}, state, which === "news" ? { news: NEWS, over: day } : { asked: true });
  }

  return { open, close, NEWS, ASK_AFTER_VISITS, ASK_AFTER_DAYS, SHOW_DAYS };
});
