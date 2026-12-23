/**
 * Talking to LeetCode's own GraphQL endpoint, politely.
 *
 * What v1 did and why it is gone:
 *
 * 1. It asked the background worker for LEETCODE_SESSION and csrftoken and
 *    then set a "Cookie" header on fetch. Cookie is a forbidden header name:
 *    the browser strips it and never says so. The call worked anyway, because
 *    credentials:"include" on a same-origin request already sends the real
 *    cookies. So the entire cookie pipeline, and the "cookies" permission that
 *    paid for it, did nothing except make the permission prompt worse.
 *
 * 2. It fired one request per 50 problems, all at once, with Promise.all. On
 *    a 3,700 problem set that is roughly 74 simultaneous POSTs to an endpoint
 *    that rate limits. The first 429 then threw a TypeError, because the
 *    response was dereferenced as .data.problemsetQuestionList.total without
 *    a check.
 *
 * 3. In public mode it fetched tags one problem at a time, up to 500 round
 *    trips, for data that is identical for every user on earth.
 *
 * Here: pages of 100, three at a time, exponential backoff on 429 and 5xx,
 * every response shape checked before it is read, a clock on every request,
 * and the whole thing cancellable because a user who navigates away should
 * stop costing LeetCode requests.
 *
 * A request that failed throws. It never comes back as null or an empty list,
 * because the caller cannot tell that apart from "this account has none".
 */
(function (root) {
  "use strict";
  const LCA = (root.LCA = root.LCA || {});

  const ENDPOINT = "https://leetcode.com/graphql/";
  const PAGE = 100;
  const CONCURRENCY = 3;
  const MAX_RETRY = 3;
  const TIMEOUT_MS = 15000;
  // A page of the problem list is a hundred rows and three are read at once,
  // so a slow line needs longer for it than for a username.
  const LIST_TIMEOUT_MS = 45000;

  function csrf() {
    const m = /(?:^|;\s*)csrftoken=([^;]+)/.exec(document.cookie || "");
    return m ? decodeURIComponent(m[1]) : null;
  }

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      if (signal) {
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            reject(new DOMException("aborted", "AbortError"));
          },
          { once: true }
        );
      }
    });
  }

  /**
   * One try with a clock on it. fetch() never gives up by itself, so a
   * connection that died quietly left the panel spinning for as long as the
   * tab stayed open. The clock covers reading the body as well.
   */
  async function once(init, signal, limitMs) {
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      ctl.abort();
    }, limitMs);
    if (signal) {
      if (signal.aborted) ctl.abort();
      else signal.addEventListener("abort", stop, { once: true });
    }

    try {
      const res = await fetch(ENDPOINT, Object.assign({}, init, { signal: ctl.signal }));
      if (!res.ok) return { res: res };
      try {
        return { res: res, json: await res.json() };
      } catch (err) {
        if (ctl.signal.aborted) throw err;
        return { res: res, notJson: true };
      }
    } catch (err) {
      if (late && !(signal && signal.aborted)) {
        const slow = new Error(`LeetCode did not answer within ${limitMs / 1000} seconds`);
        slow.late = true;
        throw slow;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", stop);
    }
  }

  async function post(query, variables, opName, signal, limitMs) {
    const token = csrf();
    const headers = { "Content-Type": "application/json" };
    if (token) headers["x-csrftoken"] = token;
    const init = {
      method: "POST",
      headers: headers,
      credentials: "include",
      body: JSON.stringify({ operationName: opName || null, query: query, variables: variables || {} }),
    };

    let attempt = 0;
    for (;;) {
      let got;
      try {
        got = await once(init, signal, limitMs || TIMEOUT_MS);
      } catch (err) {
        if (err && err.name === "AbortError") throw err;
        // Every silent try costs the reader the full wait, so it gets one more
        // chance rather than three.
        if (err.late && attempt >= 1) throw err;
        if (attempt >= MAX_RETRY) throw new Error(`network failed after ${attempt + 1} tries: ${err.message}`);
        await sleep(400 * Math.pow(2, attempt), signal);
        attempt++;
        continue;
      }
      const res = got.res;

      if (res.status === 429 || res.status >= 500) {
        if (attempt >= MAX_RETRY) throw new Error(`LeetCode returned ${res.status} after ${attempt + 1} tries`);
        // Respect Retry-After when it is there, otherwise back off.
        const ra = Number(res.headers.get("retry-after"));
        const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : 600 * Math.pow(2, attempt);
        await sleep(Math.min(wait, 8000), signal);
        attempt++;
        continue;
      }

      if (!res.ok) throw new Error(`LeetCode returned ${res.status}`);
      if (got.notJson) throw new Error("LeetCode returned something that is not JSON");

      const json = got.json;
      if (json && json.errors && json.errors.length) {
        throw new Error(json.errors.map((e) => e.message).join("; "));
      }
      if (!json || !json.data) throw new Error("LeetCode returned no data field");
      return json.data;
    }
  }

  /** Run tasks n at a time, in order, stopping early if aborted or if one fails. */
  async function pool(items, worker, concurrency, signal) {
    const n = Math.max(1, concurrency || CONCURRENCY);
    const out = new Array(items.length);
    let next = 0;
    let failed = false;

    async function run() {
      for (;;) {
        if (failed) return;
        if (signal && signal.aborted) throw new DOMException("aborted", "AbortError");
        const i = next++;
        if (i >= items.length) return;
        try {
          out[i] = await worker(items[i], i);
        } catch (err) {
          // The others would go on reading a list nobody is waiting for.
          failed = true;
          throw err;
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
    return out;
  }

  const Q_ME = `query globalData { userStatus { username isSignedIn } }`;

  const Q_LIST = `query problemsetQuestionList($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
  problemsetQuestionList: questionList(categorySlug: $categorySlug, limit: $limit, skip: $skip, filters: $filters) {
    total: totalNum
    questions: data {
      titleSlug
      title
      difficulty
      status
      isPaidOnly
      acRate
      topicTags { slug name }
    }
  }
}`;

  const Q_RECENT = `query recentAcSubmissions($username: String!, $limit: Int!) {
  recentAcSubmissionList(username: $username, limit: $limit) { id title titleSlug timestamp }
}`;

  const Q_CONTEST = `query userContestRankingInfo($username: String!) {
  userContestRanking(username: $username) {
    attendedContestsCount
    rating
    globalRanking
    totalParticipants
    topPercentage
  }
}`;

  /**
   * Who is signed in, as one of three answers instead of a username-or-null.
   * null used to cover both "nobody" and "the lookup failed", and the profile
   * then told a signed-in person that their own page was not theirs.
   *   { state: "user", username }   signed in
   *   { state: "signedOut" }        LeetCode answered and nobody is signed in
   *   { state: "error", message }   the lookup itself failed
   */
  async function whoAmI(signal) {
    try {
      const d = await post(Q_ME, {}, "globalData", signal);
      const u = d.userStatus;
      if (u && u.isSignedIn && u.username) return { state: "user", username: u.username };
      if (u && u.isSignedIn === false) return { state: "signedOut" };
      return { state: "error", message: "LeetCode did not say who is signed in" };
    } catch (err) {
      if (err && err.name === "AbortError") throw err;
      return { state: "error", message: (err && err.message) || "the request failed" };
    }
  }

  /**
   * The whole problem set, with your solved status on each row.
   *
   * status comes back for whoever is logged in, never for the profile being
   * viewed, which is the one thing about this endpoint that will mislead a
   * reader if it is not said out loud. The caller is responsible for only
   * treating it as "solved" on your own profile; every surface here does.
   */
  async function fetchUniverse(onProgress, signal) {
    const first = await post(
      Q_LIST,
      { categorySlug: "", skip: 0, limit: PAGE, filters: {} },
      "problemsetQuestionList",
      signal,
      LIST_TIMEOUT_MS
    );
    const head = first && first.problemsetQuestionList;
    if (!head || !Array.isArray(head.questions)) throw new Error("problem list came back in an unexpected shape");

    const total = Number(head.total) || head.questions.length;
    const pages = [];
    for (let skip = PAGE; skip < total; skip += PAGE) pages.push(skip);

    const all = head.questions.slice();
    let done = 1;
    let over = false;
    if (onProgress) onProgress(done, pages.length + 1);

    const rest = await pool(
      pages,
      async (skip) => {
        const d = await post(Q_LIST, { categorySlug: "", skip: skip, limit: PAGE, filters: {} }, "problemsetQuestionList", signal, LIST_TIMEOUT_MS);
        done++;
        if (onProgress && !over) onProgress(done, pages.length + 1);
        const box = d && d.problemsetQuestionList;
        // Kept as an empty page, this would be a hole in the list for 12 hours.
        if (!box || !Array.isArray(box.questions)) throw new Error("part of the problem list did not arrive");
        return box.questions;
      },
      CONCURRENCY,
      signal
    ).finally(() => {
      // A page still on its way when another failed must not move the progress
      // line of the retry that came after.
      over = true;
    });

    for (const chunk of rest) all.push.apply(all, chunk);

    return all.map((q) => ({
      slug: q.titleSlug,
      title: q.title,
      difficulty: q.difficulty,
      solved: q.status === "ac",
      paidOnly: !!q.isPaidOnly,
      acRate: Number(q.acRate),
      tags: (q.topicTags || []).map((t) => t.name),
    }));
  }

  async function fetchRecent(username, limit, signal) {
    const d = await post(Q_RECENT, { username: username, limit: limit || 20 }, "recentAcSubmissions", signal);
    return (d.recentAcSubmissionList || []).map((s) => ({
      slug: s.titleSlug,
      title: s.title,
      solvedAt: Number(s.timestamp),
    }));
  }

  /** null means the account has never entered a contest, nothing else. */
  async function fetchContest(username, signal) {
    const d = await post(Q_CONTEST, { username: username }, "userContestRankingInfo", signal);
    return d.userContestRanking || null;
  }

  LCA.gql = { ENDPOINT, PAGE, CONCURRENCY, TIMEOUT_MS, post, pool, whoAmI, fetchUniverse, fetchRecent, fetchContest, csrf };
})(typeof globalThis !== "undefined" ? globalThis : self);
