/**
 * Problems to revisit: when a solved problem should come back, and in what
 * order.
 *
 * A problem comes back 3 days after it was solved. "Still know it" moves it to
 * 7, then 21, 60 and 150 days, and it stays at 150. "Had to look it up" sends
 * it back to 3. Leaving it alone changes nothing.
 *
 * Where that shape comes from: SM-2, the algorithm behind SuperMemo
 * (https://super-memory.org/english/ol/sm2.htm, read 23 Dec 2026). There
 * the gaps are 1 day, 6 days, then the last gap times a factor that starts at
 * 2.5, and a failed recall starts the item "from the beginning". Ours grow by
 * 2.3 to 3 each time and fail the same way. The exact numbers are a choice,
 * not a measurement: a problem is slower to redo than a flash card, so the
 * first gap is longer, and there is no
 * per-problem factor to tune.
 *
 * Per problem, all times in epoch seconds and 0 for "not known":
 *   first  earliest solve LeetCode gave us a date for
 *   seen   latest solve LeetCode gave us a date for
 *   rev    last time the reader answered
 *   ok     "Still know it" answers in a row
 *   due    when it comes back
 *
 * Only an answer moves the schedule. Solving a problem again updates "seen"
 * and nothing else, because a solve does not say whether the editorial was
 * open.
 */
(function (root, factory) {
  const api = factory();
  root.LCA = root.LCA || {};
  root.LCA.revisit = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : self, function () {
  "use strict";

  const VERSION = 1;
  const DAY = 86400;
  const STEPS = [3, 7, 21, 60, 150];
  const DAILY = 5;
  const SLUG = /^[a-z0-9][a-z0-9_-]{0,199}$/;

  function gapDays(ok) {
    return STEPS[Math.min(ok, STEPS.length - 1)];
  }

  // The state is a Map because "constructor" is a legal slug and a plain
  // object already has one.
  function encode(state) {
    const p = {};
    for (const [slug, e] of state) p[slug] = [e.first, e.seen, e.rev, e.ok, e.due];
    return { v: VERSION, p: p };
  }

  function entryOf(row) {
    if (!Array.isArray(row) || row.length !== 5) return null;
    if (!row.every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
    if (row[4] === 0) return null;
    return { first: row[0], seen: row[1], rev: row[2], ok: row[3], due: row[4] };
  }

  /**
   * One bad row costs that row. A record that is not ours at all comes back
   * as unreadable, so the caller can keep it instead of writing over it.
   */
  function decode(raw) {
    const state = new Map();
    if (raw === null || raw === undefined) return { state: state, dropped: 0, unreadable: false };
    if (typeof raw !== "object" || raw.v !== VERSION || !raw.p || typeof raw.p !== "object" || Array.isArray(raw.p)) {
      return { state: state, dropped: 0, unreadable: true };
    }
    let dropped = 0;
    for (const slug of Object.keys(raw.p)) {
      const e = SLUG.test(slug) ? entryOf(raw.p[slug]) : null;
      if (e) state.set(slug, e);
      else dropped += 1;
    }
    return { state: state, dropped: dropped, unreadable: false };
  }

  const earliest = (a, b) => (a && b ? Math.min(a, b) : a || b);

  /** Two copies of one problem. The order of the arguments never matters. */
  function mergeEntry(a, b) {
    let lead = a;
    if (b.rev !== a.rev) lead = b.rev > a.rev ? b : a;
    else if (b.ok !== a.ok) lead = b.ok < a.ok ? b : a;
    else if (b.due < a.due) lead = b;
    return {
      first: earliest(a.first, b.first),
      seen: Math.max(a.seen, b.seen),
      rev: lead.rev,
      ok: lead.ok,
      due: lead.due,
    };
  }

  function merge(a, b) {
    const out = new Map(a);
    for (const [slug, e] of b) out.set(slug, out.has(slug) ? mergeEntry(out.get(slug), e) : e);
    return out;
  }

  const same = (a, b) => a.first === b.first && a.seen === b.seen && a.rev === b.rev && a.ok === b.ok && a.due === b.due;

  /**
   * Lay the recent accepted list over the state. Returns the very same Map
   * when nothing is new, so the caller can skip the write.
   */
  function addSolves(state, recent) {
    let out = state;
    for (const s of recent || []) {
      const slug = String((s && s.slug) || "").toLowerCase();
      const t = Math.floor(Number(s && s.solvedAt));
      if (!SLUG.test(slug) || !Number.isFinite(t) || t <= 0) continue;
      const old = out.get(slug);
      const next = old
        ? { first: earliest(old.first, t), seen: Math.max(old.seen, t), rev: old.rev, ok: old.ok, due: old.due }
        : { first: t, seen: t, rev: 0, ok: 0, due: t + STEPS[0] * DAY };
      if (old && same(old, next)) continue;
      if (out === state) out = new Map(state);
      out.set(slug, next);
    }
    return out;
  }

  /** An older solve the reader asked for. No date is known, so none is stored. */
  function addByHand(state, slug, now) {
    if (state.has(slug)) return state;
    return new Map(state).set(slug, { first: 0, seen: 0, rev: 0, ok: 0, due: now });
  }

  /**
   * A date from the future means the clock was wrong, then or now. It says
   * nothing, so it is ignored and the problem is asked about today, instead of
   * hiding until 2031. Applied when reading and not written back: if it is
   * today's clock that is wrong, fixing it brings the real schedule back.
   */
  function sane(e, now) {
    const limit = now + DAY;
    const known = (t) => (t > limit ? 0 : t);
    const lost = e.rev > limit || e.due > limit + gapDays(e.ok) * DAY;
    return { first: known(e.first), seen: known(e.seen), rev: known(e.rev), ok: e.ok, due: lost ? now : e.due };
  }

  /**
   * For a list that comes from a file. There the future dates do have to go
   * before the merge, or an answer dated 2031 would beat every real one.
   */
  function saneAll(state, now) {
    const out = new Map();
    for (const [slug, e] of state) out.set(slug, sane(e, now));
    return out;
  }

  /**
   * day: { now, start, end } where start and end are the reader's midnights,
   * so something due at 3 pm is already on the list at breakfast.
   */
  function isDue(e, day) {
    return sane(e, day.now).due < day.end;
  }

  /**
   * One answer. Only a problem that is due can be answered: a double click, or
   * a second tab still showing the old list, would otherwise move it twice.
   */
  function answer(state, slug, knewIt, day) {
    const old = state.get(slug);
    if (!old || !isDue(old, day)) return state;
    const e = sane(old, day.now);
    const ok = knewIt ? e.ok + 1 : 0;
    return new Map(state).set(slug, { first: e.first, seen: e.seen, rev: day.now, ok: ok, due: day.now + gapDays(ok) * DAY });
  }

  /**
   * A solve that was accepted just now, and whether it took help. A new problem
   * solved alone skips the first gap. One that was due counts as answered. One
   * practised early waits its own gap again, counted from now: that gap has not
   * been tested yet, so solving it twice in a week must not climb the ladder. Looking it up starts over.
   */
  function solved(state, solve, knewIt, day) {
    const old = state.get(solve.slug);
    const base = addSolves(state, [solve]);
    if (old && isDue(old, day)) return answer(base, solve.slug, knewIt, day);
    const e = base.get(solve.slug);
    if (!e) return state;
    const first = !old || (old.first === solve.solvedAt && old.rev === 0 && old.ok === 0);
    const ok = knewIt ? (first ? 1 : e.ok) : 0;
    return new Map(base).set(solve.slug, { first: e.first, seen: e.seen, rev: e.rev, ok: ok, due: day.now + gapDays(ok) * DAY });
  }

  /** The reader's own day around a Date, in epoch seconds. */
  function dayOf(d) {
    const midnight = (add) => Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate() + add).getTime() / 1000);
    return { now: Math.floor(d.getTime() / 1000), start: midnight(0), end: midnight(1) };
  }

  /**
   * Today's list. Most overdue first, measured against the problem's own gap:
   * two days late matters on a 3 day gap and not on a 150 day one. Whole days,
   * so problems equally late are ordered by rating, hardest first.
   *
   * At most DAILY a day, counting the ones already answered today. Without
   * that, clearing five would only bring up five more.
   *
   * ratingOf(slug) may return null for a problem with no community rating.
   */
  function plan(state, day, ratingOf) {
    const due = [];
    let next = null;
    let answered = 0;

    for (const [slug, raw] of state) {
      const e = sane(raw, day.now);
      if (e.rev >= day.start && e.rev < day.end) answered += 1;
      if (e.due >= day.end) {
        if (next === null || e.due < next) next = e.due;
        continue;
      }
      const rating = ratingOf ? ratingOf(slug) : null;
      const last = Math.max(e.seen, e.rev);
      due.push({
        slug: slug,
        rating: Number.isFinite(rating) ? rating : null,
        days: last ? Math.max(0, Math.floor((day.now - last) / DAY)) : null,
        late: Math.max(0, Math.floor((day.now - e.due) / DAY)) / gapDays(e.ok),
      });
    }

    due.sort((a, b) => b.late - a.late || (b.rating || 0) - (a.rating || 0) || (a.slug < b.slug ? -1 : 1));
    const today = due.slice(0, Math.max(0, DAILY - answered));
    return {
      today: today,
      waiting: due.length - today.length,
      nextInDays: next === null ? null : Math.floor((next - day.end) / DAY) + 1,
      answered: answered,
      total: state.size,
    };
  }

  return { VERSION, DAY, STEPS, DAILY, gapDays, encode, decode, merge, addSolves, addByHand, saneAll, isDue, answer, solved, dayOf, plan };
});
