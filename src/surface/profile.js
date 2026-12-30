/**
 * The profile panel: everything the old extension did, and the things it
 * could not do because it never had the full problem set in hand.
 *
 * The shape of the work is: fetch the problem list once and cache it, join it
 * to the shipped rating table, then compute locally. After the first sync a
 * view of your own profile costs two small requests (who is signed in, your
 * latest solves), which is the difference between an extension you leave
 * installed and one you uninstall after a week.
 */
(function (root) {
  "use strict";
  const LCA = (root.LCA = root.LCA || {});
  const { el, card, stat, svgBox, link, waitForAnchor, tabs, download, fmt, pct } = LCA.ui;

  const UNIVERSE_TTL = 12 * 60 * 60 * 1000;
  // Stored as recent2 and contest2: up to 2.0.1 a failed read was saved under
  // the plain names as if the account had nothing.
  const RECENT_TTL = 30 * 60 * 1000;
  const CONTEST_TTL = 6 * 60 * 60 * 1000;
  // Your level moves over weeks. With the list's 12 hours, the chip on a
  // problem page lost "above your level" the day after a profile visit.
  const LEVEL_TTL = 30 * 24 * 60 * 60 * 1000;
  const PANEL_ID = "lca-panel";

  /**
   * Where to put the panel.
   *
   * Four strategies, tried in order, because LeetCode's profile markup is
   * generated Tailwind and changes between builds. The first one that finds a
   * node wins, and which one won is logged, so when a future build breaks
   * strategy 1 the console says "attached via strategy 3" instead of nothing.
   *
   * The last two match almost any page, so ANCHOR_HOLDS keeps them back for a
   * few seconds. Otherwise they win before the profile has been drawn, and
   * the panel ends up under the footer.
   */
  const ANCHOR_HOLDS = [0, 0, 3000, 6000];

  function anchors() {
    return [
      // 1. The main column on the profile, found by its own width class.
      () => document.querySelector('[class*="lc-lg:max-w-["]'),
      // 2. The column that holds the recent-submissions card, walked up to a
      //    block-level parent wide enough to hold a chart.
      () => {
        const head = Array.from(document.querySelectorAll("div,section")).find((n) => {
          const t = (n.textContent || "").trim();
          return t.startsWith("Recent AC") || t.startsWith("Solved Problems") || t.startsWith("Community Stats");
        });
        let n = head;
        for (let i = 0; n && i < 6; i++) {
          if (n.getBoundingClientRect().width > 480) return n.parentElement || n;
          n = n.parentElement;
        }
        return null;
      },
      // 3. The widest direct descendant of the app root.
      () => {
        const roots = document.querySelectorAll("#__next > div > div, main");
        let best = null;
        let bestW = 0;
        for (const r of roots) {
          const w = r.getBoundingClientRect().width;
          if (w > bestW) {
            bestW = w;
            best = r;
          }
        }
        return bestW > 480 ? best : null;
      },
      // 4. Give up gracefully and own a strip at the end of the body, rather
      //    than rendering nothing at all.
      () => document.body,
    ];
  }

  function skeleton() {
    const spinner = el("span", { class: "lca-spinner" });
    const statusText = el("span", { class: "lca-status-text", text: "Starting up" });
    const bar = el("div", { class: "lca-progress-fill" });
    const progress = el("div", { class: "lca-progress" }, [bar]);
    const status = el("div", { class: "lca-status" }, [spinner, statusText, progress]);
    const body = el("div", { class: "lca-body" });

    const panel = el("section", { class: "lca-panel", id: PANEL_ID }, [
      el("header", { class: "lca-head" }, [
        el("h2", { class: "lca-title", text: "Rating Analytics" }),
        el("span", { class: "lca-badge", text: "v2" }),
      ]),
      status,
      body,
    ]);

    // done() takes the status line away. A re-sync and a late error both need
    // it back, or the panel sits empty and says nothing.
    function showStatus() {
      if (!status.parentNode) panel.insertBefore(status, body);
    }

    return {
      panel: panel,
      body: body,
      begin: () => {
        status.textContent = "";
        for (const part of [spinner, statusText, progress]) status.appendChild(part);
        progress.classList.remove("is-on");
        bar.style.width = "0%";
        showStatus();
      },
      say: (msg) => {
        statusText.textContent = msg;
      },
      progress: (done, total) => {
        progress.classList.add("is-on");
        bar.style.width = total ? Math.round((done / total) * 100) + "%" : "0%";
      },
      done: () => status.remove(),
      fail: (msg, onRetry) => {
        if (LCA.ui.extensionGone()) return sayGone(panel);
        status.textContent = "";
        status.appendChild(el("p", { class: "lca-error", text: msg }));
        status.appendChild(retryButton(onRetry));
        showStatus();
      },
    };
  }

  /** The numbers already on screen stay; one line says why the buttons stopped. */
  function sayGone(panel) {
    if (!panel) return;
    // A load that was under way would otherwise spin for ever.
    const status = panel.querySelector(".lca-status:not(.lca-gone)");
    if (status) status.remove();
    if (panel.querySelector(".lca-gone")) return;
    const line = el("div", { class: "lca-status lca-gone", role: "status" }, [
      el("span", { text: "Rating Analytics was updated or removed. Reload the page to carry on." }),
      el("button", { class: "lca-btn", type: "button", text: "Reload page", onclick: () => location.reload() }),
    ]);
    panel.insertBefore(line, panel.querySelector(".lca-body"));
  }

  /** A card for a part that could not be read, next to parts that could. */
  function unread(title, text, onRetry) {
    return card(title, null, el("div", { class: "lca-row" }, [el("p", { class: "lca-note", text: text }), retryButton(onRetry)]));
  }

  const STORE_PAGE = "https://chromewebstore.google.com/detail/leetcode-analytics/pcgnpclciloahjpjhhmjbalpcdmlkpba/reviews";
  const ISSUES = "https://github.com/Atishyy27/leetcode-analytics/issues/new";

  /** The one line the panel may add about itself. When and for how long: core/notes.js. */
  async function aboutUs(body, hadOlder, showRecent) {
    const now = new Date();
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
    const got = LCA.notes.open(((await LCA.store.get("about")) || {}).value, day, hadOlder);
    await LCA.store.set("about", got.state);
    if (!got.show) return;

    const over = () => {
      line.remove();
      LCA.store.set("about", LCA.notes.close(got.state, got.show, day));
    };
    const button = (text, then) =>
      el("button", {
        class: "lca-btn",
        type: "button",
        text: text,
        onclick: () => {
          over();
          if (then) then();
        },
      });
    const goTo = (href, text) => {
      const a = LCA.ui.link(href, text, "lca-btn");
      a.addEventListener("click", over);
      return a;
    };
    const line =
      got.show === "news"
        ? el("div", { class: "lca-row lca-about" }, [
            el("span", { text: "New: problems you solved come back before you forget them. Today's are also on the toolbar icon." }),
            button("Show me", showRecent),
            button("Close"),
          ])
        : el("div", { class: "lca-row lca-about" }, [
            el("span", { text: "Is this panel useful to you? A review helps other people find it." }),
            goTo(STORE_PAGE, "Write a review"),
            goTo(ISSUES, "Report a problem"),
            button("No thanks"),
          ]);
    if (got.show === "news") body.prepend(line);
    else body.appendChild(line);
  }

  function retryButton(onRetry) {
    const btn = el("button", {
      class: "lca-btn",
      type: "button",
      text: "Retry",
      onclick: () => {
        btn.disabled = true;
        onRetry();
      },
    });
    return btn;
  }

  async function cachedUniverse(me, ui, signal, force) {
    const key = "universe:" + me;
    if (!force) {
      const hit = await LCA.store.get(key);
      if (hit && hit.value) {
        const rows = LCA.pack.unpack(hit.value);
        if (rows) return { rows: rows, at: hit.at, fresh: false };
      }
    }

    ui.say("Reading your problem list from LeetCode");
    const rows = await LCA.gql.fetchUniverse((d, t) => {
      ui.progress(d, t);
      ui.say(`Reading your problem list (${d} of ${t} pages)`);
    }, signal);

    await LCA.store.set(key, LCA.pack.pack(rows, { me: me }), UNIVERSE_TTL);
    return { rows: rows, at: Date.now(), fresh: true };
  }

  function overviewTab(ctx) {
    const { joined, curve, crossover, summary, slots, table, universeAt, recentAdded, maybeMore, recentError, me, contest } = ctx;
    const stale = LCA.freshen.staleLine(table.snapshot, Date.now(), table.note);
    let newer = "";
    if (recentError) {
      newer = " Your recent submissions could not be read just now, so solves since then are not counted.";
    } else if (recentAdded) {
      newer =
        ` ${fmt(recentAdded)} newer solve${recentAdded === 1 ? "" : "s"} came from your recent submissions.` +
        (maybeMore ? " There may be more than the twenty LeetCode returns: use Re-sync now on the Data tab." : "");
    }

    const tiles = el("div", { class: "lca-stats" }, [
      stat("rated solves", fmt(joined.ratedSolved), `of ${fmt(joined.ratedTotal)} rated problems`),
      stat("half-solved at", crossover ? fmt(crossover) : "—", "where your coverage crosses 50%"),
      stat("top-10 mean", summary.top10 ? fmt(summary.top10) : "—", "mean of your 10 hardest"),
      stat("hardest", summary.max ? fmt(summary.max) : "—", "single hardest solved"),
    ]);

    const slotBars = slots.map((s) => ({
      label: s.slot,
      value: s.rate === null ? 0 : s.rate * 100,
      note: `${s.solved}/${s.total}`,
      title: `${s.slot}: solved ${s.solved} of ${s.total}`,
    }));

    const share = LCA.card.button(() => ({
      me: me,
      crossover: crossover,
      ratedSolved: joined.ratedSolved,
      ratedTotal: joined.ratedTotal,
      hardest: summary.max,
      contest: contest && contest.rating,
      curve: curve,
    }));

    return el("div", {}, [
      tiles,
      share,
      card(
        "Coverage by rating band",
        "Bars are how many you solved. The line is what share of that band exists and is done.",
        svgBox(LCA.svg.coverageChart(curve, { crossover: crossover }))
      ),
      card(
        "Contest slots",
        "Q1 and Q2 are warm-ups, Q4 decides contest rating. The split says whether topics or the clock is the limit.",
        svgBox(LCA.svg.hbars(slotBars, { labelW: 48, width: 560 }))
      ),
      el("p", { class: "lca-note" }, [
        `${fmt(joined.unratedSolved)} of your solves have no rating in the table: they were never in a rated contest, or the dataset does not cover them. They are excluded from every number above. Rating snapshot ${table.snapshot}, ${fmt(table.count)} problems, ${table.source}. Problem list read ${ago(universeAt)}.${newer}`,
      ]),
      stale ? el("p", { class: "lca-note lca-stale", text: stale }) : null,
    ]);
  }

  function topicsTab(ctx) {
    const { matrix, weak } = ctx;

    const bars = weak.slice(0, 12).map((w) => ({
      label: w.topic,
      value: w.deficit,
      note: `${w.solved}/${w.total}`,
      title: `${w.topic}: solved ${w.solved} of ${w.total}, ${w.expected.toFixed(1)} expected at your coverage`,
    }));

    return el("div", {}, [
      card(
        "Topic by rating band",
        "A stronger colour is a larger share of that topic solved in that band. Hollow means the band holds no problems with that tag.",
        svgBox(LCA.svg.heatmap(matrix))
      ),
      card(
        "Behind for someone who solves what you solve",
        "Measured against your own band-by-band coverage, not against other people. Positive bars are topics where you are short.",
        svgBox(LCA.svg.hbars(bars, { labelW: 170, width: 620, empty: "Not enough tagged problems yet." }))
      ),
    ]);
  }

  function nextTab(ctx) {
    const { universe, weak, crossover, summary, settings } = ctx;

    const base = crossover || summary.median || 1500;
    const from = crossover ? "from your coverage" : summary.median ? "the median of what you solved" : "a starting point, no rated solves yet";
    let offset = settings.targetOffset;

    const list = el("div", { class: "lca-reco" });
    const label = el("span", { class: "lca-target-value" });

    function paint() {
      const target = Math.round(base + offset);
      label.textContent = String(target);
      const picks = LCA.analysis.recommend(universe, { target: target, weakTopics: weak, count: 12 });
      list.textContent = "";
      if (picks.length === 0) {
        list.appendChild(el("p", { class: "lca-note", text: "Nothing unsolved in that window. Push the target up." }));
        return;
      }
      for (const p of picks) {
        list.appendChild(
          el("div", { class: "lca-reco-row" }, [
            el("span", { class: "lca-reco-rating", text: String(p.rating) }),
            link("https://leetcode.com/problems/" + p.slug + "/", p.title, "lca-reco-title"),
            el("span", { class: "lca-reco-tags", text: (p.tags || []).slice(0, 3).join(" · ") }),
            el("span", { class: "lca-reco-slot", text: p.index || "" }),
          ])
        );
      }
    }

    function bump(d) {
      offset = Math.max(-300, Math.min(600, offset + d));
      LCA.store.setSettings({ targetOffset: offset });
      paint();
    }

    const controls = el("div", { class: "lca-target" }, [
      el("span", { text: "target" }),
      el("button", { class: "lca-btn", type: "button", text: "−50", onclick: () => bump(-50) }),
      label,
      el("button", { class: "lca-btn", type: "button", text: "+50", onclick: () => bump(50) }),
      el("span", { class: "lca-note-inline", text: `base ${Math.round(base)}, ${from}` }),
    ]);

    paint();

    return el("div", {}, [
      card(
        "What to solve next",
        "Unsolved, free, just above where your coverage breaks down, weighted towards topics you are behind on. No model, just the table.",
        el("div", {}, [controls, list])
      ),
    ]);
  }

  /** Your own profile starts with what is due; the solves below are shown to anyone. */
  function recentTab(ctx) {
    return el("div", {}, [ctx.revisit ? ctx.revisit.node : null, recentCard(ctx)]);
  }

  function recentCard(ctx) {
    const { recent } = ctx;
    if (ctx.recentError) return unread("Recent solves", `Could not read the recent submissions (${ctx.recentError}).`, ctx.retry);
    if (!recent || recent.items.length === 0) {
      const why =
        recent && recent.unmatched > 0
          ? `The last ${fmt(recent.unmatched)} accepted solves here have no contest rating, so there is nothing to plot.`
          : "LeetCode returned no recent accepted submissions for this profile.";
      return card("Recent solves", null, el("p", { class: "lca-note", text: why }));
    }

    const pts = recent.items.map((i) => ({ t: i.solvedAt, rating: i.rating, title: i.title, slug: i.slug }));
    const times = pts.map((p) => p.t);
    const from = new Date(Math.min.apply(null, times) * 1000).toISOString().slice(0, 10);
    const to = new Date(Math.max.apply(null, times) * 1000).toISOString().slice(0, 10);

    return card(
      "Recent accepted, by rating",
      `One dot per solve. The line is a least-squares fit, not a path. ${recent.unmatched} recent solves had no community rating and are not plotted.`,
      svgBox(LCA.svg.scatterOverTime(pts, { fromLabel: from, toLabel: to }))
    );
  }

  function contestTab(ctx) {
    const { contest, summary, crossover } = ctx;
    if (ctx.contestError) return unread("Contest", `Could not read the contest record (${ctx.contestError}).`, ctx.retry);
    if (!contest) {
      return card("Contest", null, el("p", { class: "lca-note", text: "No contest record on this profile." }));
    }

    const practice = crossover || (summary ? summary.top10 : null);
    const cal = LCA.analysis.calibration(practice, contest.rating);
    const basis = crossover ? "from coverage, not contests" : practice ? "mean of your 10 hardest solves" : summary ? "no rated solves yet" : "only on your own profile";

    return el("div", {}, [
      el("div", { class: "lca-stats" }, [
        stat("contest rating", fmt(contest.rating), `${fmt(contest.attendedContestsCount)} contests`),
        stat("practice level", practice ? fmt(practice) : "—", basis),
        stat("gap", cal.gap === null ? "—" : (cal.gap > 0 ? "+" : "") + fmt(cal.gap), "practice minus contest"),
        stat("global rank", fmt(contest.globalRanking), contest.topPercentage ? "top " + contest.topPercentage.toFixed(1) + "%" : ""),
      ]),
      cal.reading ? el("p", { class: "lca-note", text: cal.reading }) : null,
    ]);
  }

  function dataTab(ctx, rerun) {
    const { joined, table, universeAt, me } = ctx;
    const bytesLine = el("span", { class: "lca-note-inline", text: "measuring cache…" });
    LCA.store.bytes().then((b) => {
      bytesLine.textContent = b === null ? "cache size unavailable" : `cache holds ${(b / 1024).toFixed(0)}K`;
    });

    const said = el("p", { class: "lca-note lca-import-note", role: "status" });

    async function exportJson() {
      let list;
      try {
        list = await ctx.revisit.record();
        said.textContent = "";
      } catch (err) {
        said.textContent = `Your revisit list could not be read (${err.message}), so it is not in the file.`;
      }
      download(
        `leetcode-${me}-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify({ user: me, snapshot: table.snapshot, generated: new Date().toISOString(), revisit: list, problems: ctx.universe }, null, 1),
        "application/json"
      );
    }

    const picker = el("input", {
      type: "file",
      accept: ".json,application/json",
      hidden: "hidden",
      onchange: async () => {
        const file = picker.files[0];
        if (!file) return;
        try {
          said.textContent = await ctx.revisit.importText(await file.text());
        } catch (err) {
          said.textContent = `That file could not be read (${err.message}).`;
        }
        // Or choosing the same file twice would not count as a change.
        picker.value = "";
      },
    });

    return el("div", {}, [
      card(
        "Where these numbers come from",
        null,
        el("div", { class: "lca-kv" }, [
          kv("rating table", `${fmt(table.count)} problems, snapshot ${table.snapshot}, ${table.source}`),
          kv("problem list", `${fmt(joined.ratedTotal + joined.unratedTotal)} problems, read ${ago(universeAt)}`),
          kv("rated / unrated", `${fmt(joined.ratedTotal)} rated, ${fmt(joined.unratedTotal)} without a rating`),
          kv("your solves", `${fmt(joined.ratedSolved)} rated, ${fmt(joined.unratedSolved)} unrated`),
          kv("account", me),
        ])
      ),
      card(
        "Take it with you",
        "These run entirely in this tab. Nothing is uploaded anywhere. The JSON holds your revisit list too, and importing it adds to the list you have instead of replacing it.",
        el("div", {}, [
          el("div", { class: "lca-row" }, [
            el("button", {
              class: "lca-btn",
              type: "button",
              text: "Export CSV",
              onclick: () => download(`leetcode-${me}-${new Date().toISOString().slice(0, 10)}.csv`, LCA.join.toCsv(ctx.universe), "text/csv"),
            }),
            el("button", {
              class: "lca-btn",
              type: "button",
              text: "Export JSON",
              onclick: exportJson,
            }),
            el("button", { class: "lca-btn", type: "button", text: "Import revisit list", onclick: () => picker.click() }),
            el("button", { class: "lca-btn", type: "button", text: "Re-sync now", onclick: () => rerun(true) }),
            bytesLine,
            picker,
          ]),
          said,
        ])
      ),
    ]);
  }

  function kv(k, v) {
    return el("div", { class: "lca-kv-row" }, [el("span", { class: "lca-kv-k", text: k }), el("span", { class: "lca-kv-v", text: String(v) })]);
  }

  function ago(ts) {
    if (!Number.isFinite(ts)) return "just now";
    const mins = Math.round((Date.now() - ts) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + " minutes ago";
    const hrs = Math.round(mins / 60);
    if (hrs < 48) return hrs + " hours ago";
    return Math.round(hrs / 24) + " days ago";
  }

  /**
   * Someone else's profile, or one we cannot tell apart from it: say plainly
   * how little is knowable, and still show what LeetCode gives to anyone.
   */
  function publicView(ctx) {
    let head;
    if (ctx.who.state === "error") {
      head = el("div", { class: "lca-status" }, [
        el("p", {
          class: "lca-error",
          text: `Could not check who is signed in to LeetCode (${ctx.who.message}). If this is your profile, your coverage, topics and what to solve next are missing until that works.`,
        }),
        retryButton(ctx.retry),
      ]);
    } else if (ctx.who.state === "signedOut") {
      head = el("p", { class: "lca-note" }, [
        "You are not signed in to LeetCode. Sign in to see your own coverage, topics and what to solve next. Without that, LeetCode only returns an account's twenty most recent accepted submissions. What follows is those solves, rated.",
      ]);
    } else {
      head = el("p", { class: "lca-note" }, [
        "This is not your profile. LeetCode will only return another account's twenty most recent accepted submissions, so coverage, topics and recommendations are not computable here. What follows is those solves, rated.",
      ]);
    }
    return el("div", {}, [head, recentTab(ctx), ctx.contest || ctx.contestError ? contestTab(ctx) : null]);
  }

  /** Resolves true once a panel was put on the page. */
  async function run(username, signal) {
    const existing = document.getElementById(PANEL_ID);
    if (existing) existing.remove();

    const settings = await LCA.store.getSettings();
    if (!settings.onProfile) return;

    const found = await waitForAnchor(anchors(), 12000, { holds: ANCHOR_HOLDS, signal: signal });
    // The reader may have left while we waited; a panel drawn now would sit on
    // somebody else's page with a spinner that never ends.
    if (signal && signal.aborted) return;
    if (!found) {
      console.warn("[LCA] no anchor on this profile page, nothing rendered");
      return;
    }
    console.log("[LCA] attached via strategy", found.strategy + 1);

    const ui = skeleton();
    LCA.theme.bind(ui.panel);
    found.node.appendChild(ui.panel);

    // Runs in the panel that is already there. Starting over would take it off
    // the page and wait for the profile column again.
    const retry = () => build(false);

    async function build(force) {
      ui.body.textContent = "";
      ui.begin();
      try {
        ui.say("Loading the rating table");
        const table = await LCA.data.load();

        ui.say("Checking who you are signed in as");
        const who = await LCA.gql.whoAmI(signal);
        const me = who.state === "user" ? who.username : null;
        const own = !!me && me.toLowerCase() === username.toLowerCase();

        // On your own profile the recent list is also what keeps the cached
        // problem list current, so it is read every time (one request).
        ui.say("Reading recent submissions");
        const readRecent = () => LCA.gql.fetchRecent(username, 20, signal);
        const [gotRecent, gotContest] = await Promise.all([
          settle(own ? readRecent() : withCache("recent2:" + username, RECENT_TTL, readRecent, force)),
          settle(withCache("contest2:" + username, CONTEST_TTL, () => LCA.gql.fetchContest(username, signal), force)),
        ]);
        const recentRaw = gotRecent.value || [];
        const recent = LCA.join.fromRecent(recentRaw, table.bySlug);
        const contest = gotContest.value;

        if (!own) {
          ui.done();
          ui.body.appendChild(
            publicView({
              who: who,
              recent: recent,
              recentError: gotRecent.error,
              contest: contest,
              contestError: gotContest.error,
              summary: null,
              crossover: null,
              table: table,
              retry: retry,
            })
          );
          return;
        }

        const uni = await cachedUniverse(me, ui, signal, force);
        const layered = LCA.freshen.applyRecent(uni.rows, recentRaw, uni.at);
        const joined = LCA.join.build(layered.rows, table.bySlug);
        const universe = joined.universe;

        const solvedRatings = universe.filter((p) => p.solved).map((p) => p.rating);
        const summary = LCA.ratings.summarise(solvedRatings);
        const curve = LCA.analysis.coverageCurve(universe, settings.bucket);
        const crossover = LCA.analysis.crossoverRating(curve, 0.5);
        const weak = LCA.analysis.weakTopics(universe, settings.bucket);
        const matrix = LCA.analysis.topicMatrix(universe, settings.bucket);
        const slots = LCA.analysis.slotCoverage(universe);

        // Every version so far has left this behind, so it tells an update from a first install.
        const hadOlder = !!(await LCA.store.get("level"));

        // Hand the level to the problem-page chip. It runs on pages that have
        // no reason to sync the whole problem list, so without this it can
        // only say "1711" and not "1711, above where you are".
        if (Number.isFinite(crossover)) {
          await LCA.store.set("level", Math.round(crossover), LEVEL_TTL);
        } else {
          // Kept for a month, so without this a second account on the same
          // browser would be judged by the first one's level.
          await LCA.store.del("level");
        }

        // For the toolbar list, which has no page to read either from.
        const target = Math.round((crossover || summary.median || 1500) + settings.targetOffset);
        const picks = LCA.analysis.recommend(universe, { target: target, weakTopics: weak, count: 12 });
        await LCA.store.set("me", me);
        await LCA.store.set("next", { account: me, picks: picks.map((p) => ({ slug: p.slug, title: p.title, rating: p.rating })) }, LEVEL_TTL);

        // The due count sits on the tab, or nobody would know there is a list.
        let due = 0;
        let recentButton = null;
        const showDue = () => {
          if (recentButton) recentButton.textContent = due ? `Recent (${due})` : "Recent";
        };
        const revisit = await LCA.revisitCard.open({
          account: me,
          recent: recentRaw,
          rows: layered.rows,
          bySlug: table.bySlug,
          onDue: (n) => {
            due = n;
            showDue();
          },
        });

        const ctx = {
          me: me,
          revisit: revisit,
          universe: universe,
          joined: joined,
          summary: summary,
          curve: curve,
          crossover: crossover,
          weak: weak,
          matrix: matrix,
          slots: slots,
          recent: recent,
          recentError: gotRecent.error,
          contest: contest,
          contestError: gotContest.error,
          table: table,
          universeAt: uni.at,
          recentAdded: layered.added,
          maybeMore: layered.maybeMore,
          settings: settings,
          retry: retry,
        };

        ui.done();
        const t = tabs([
          { name: "overview", label: "Overview", build: () => overviewTab(ctx) },
          { name: "topics", label: "Topics", build: () => topicsTab(ctx) },
          { name: "next", label: "Next up", build: () => nextTab(ctx) },
          { name: "recent", label: "Recent", build: () => recentTab(ctx) },
          { name: "contest", label: "Contest", build: () => contestTab(ctx) },
          { name: "data", label: "Data", build: () => dataTab(ctx, build) },
        ]);
        recentButton = t.strip.querySelector('[data-tab="recent"]');
        showDue();
        ui.body.appendChild(t.strip);
        ui.body.appendChild(t.body);
        // Never worth losing the panel over.
        await aboutUs(ui.body, hadOlder, () => t.show("recent")).catch((err) => console.warn("[LCA]", err));
      } catch (err) {
        if (err && err.name === "AbortError") return;
        console.error("[LCA]", err);
        ui.fail(err.message || String(err), retry);
      }
    }

    await build(false);
    return true;
  }

  /**
   * A failed read and an empty one are different answers, and only the empty
   * one may be cached. One bad reply used to say "No contest record on this
   * profile" for the next six hours.
   */
  async function settle(promise) {
    try {
      return { value: await promise, error: null };
    } catch (err) {
      if (err && err.name === "AbortError") throw err;
      return { value: null, error: (err && err.message) || "the request failed" };
    }
  }

  async function withCache(key, ttl, fn, force) {
    if (!force) {
      const hit = await LCA.store.get(key);
      if (hit) return hit.value;
    }
    const value = await fn();
    await LCA.store.set(key, value, ttl);
    return value;
  }

  LCA.profile = { sayGone, run: run, PANEL_ID: PANEL_ID };
})(typeof globalThis !== "undefined" ? globalThis : self);
