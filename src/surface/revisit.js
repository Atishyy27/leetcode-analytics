/**
 * The "Due today" card, and the only code that reads or writes the revisit
 * list. The rules are in core/revisit.js.
 *
 * Every change is made to the copy in storage, not to the one on screen, so a
 * second tab that is still showing this morning's list cannot undo anything.
 */
(function (root) {
  "use strict";
  const LCA = (root.LCA = root.LCA || {});
  const { el, card, link, fmt } = LCA.ui;

  function today() {
    const d = new Date();
    const midnight = (add) => Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate() + add).getTime() / 1000);
    return { now: Math.floor(d.getTime() / 1000), start: midnight(0), end: midnight(1) };
  }

  const inDays = (n) => (n <= 1 ? "tomorrow" : `in ${fmt(n)} days`);

  function seenText(days) {
    if (days === null) return "solve date unknown";
    if (days === 0) return "seen today";
    return `seen ${fmt(days)} day${days === 1 ? "" : "s"} ago`;
  }

  /**
   * opts: { account, recent, rows, bySlug, onDue }
   *   recent  the twenty latest solves, already fetched for the panel
   *   rows    the whole problem list, for titles and for which are solved
   *   bySlug  the rating table
   *   onDue   told how many are due, now and after every change
   */
  async function open(opts) {
    const R = LCA.revisit;
    const titles = new Map(opts.rows.map((p) => [p.slug, p.title]));
    const titleOf = (slug) => titles.get(slug) || slug;
    const ratingOf = (slug) => {
      const r = opts.bySlug.get(slug);
      return r ? r.rating : null;
    };

    let state = new Map();
    let note = "";
    let bad = false;

    /**
     * fn(state) returns the next state, or the same one for "no change".
     * Returns false when it could not be saved, and says so in the card.
     */
    async function change(fn, showUnsaved) {
      let next = null;
      try {
        await LCA.store.updateRevisit(opts.account, async (raw) => {
          const got = R.decode(raw);
          if (got.unreadable) {
            // Writing a new list over one that could not be set aside would lose it.
            if ((await LCA.store.keepUnreadable(opts.account, raw)) === false) throw new Error("the old list could not be set aside");
            note = "Your saved revisit list could not be read. It was set aside, and a new list starts from your latest solves.";
            bad = true;
          }
          if (got.dropped) console.warn("[LCA] revisit list: dropped", got.dropped, "unreadable rows");
          next = fn(got.state);
          return next === got.state && !got.unreadable ? undefined : R.encode(next);
        });
        state = next;
        return true;
      } catch (err) {
        if (next && showUnsaved) state = next;
        note = `Your revisit list could not be ${next ? "saved" : "read"} (${(err && err.message) || err}).`;
        bad = true;
        return false;
      }
    }

    // The note is one element for the life of the card, or a screen reader
    // would never hear it change.
    const box = el("div", {});
    const noteLine = el("p", { role: "status", tabindex: "-1" });
    const foot = el("div", {});
    const node = card(
      "Due today",
      "Solved problems come back after 3 days, then 7, 21, 60 and 150. One you had to look up starts again at 3. New ones are picked up from your twenty latest solves whenever you open this page.",
      el("div", {}, [box, noteLine, foot])
    );

    async function reply(p, knewIt, buttons) {
      for (const b of buttons) b.disabled = true;
      note = "";
      bad = false;
      const day = today();
      const saved = await change((s) => R.answer(s, p.slug, knewIt, day));
      const e = state.get(p.slug);
      if (saved && !bad && e) note = `${titleOf(p.slug)} comes back ${inDays(Math.ceil((e.due - day.now) / R.DAY))}.`;
      const inHere = box.contains(document.activeElement) || document.activeElement === document.body;
      paint();
      // The pressed button is gone. Without this a keyboard starts over from the top of LeetCode.
      if (inHere) (box.querySelector("button") || noteLine).focus({ preventScroll: true });
    }

    function row(p) {
      const buttons = [];
      const button = (text, knewIt) => {
        const b = el("button", {
          class: "lca-btn",
          type: "button",
          text: text,
          "aria-label": `${text}: ${titleOf(p.slug)}`,
          // The list moves up after an answer, so the second half of a double
          // click would answer the next problem.
          onclick: (ev) => {
            if (ev.detail <= 1) reply(p, knewIt, buttons);
          },
        });
        buttons.push(b);
        return b;
      };
      return el("div", { class: "lca-due-row" }, [
        el("span", { class: "lca-reco-rating", text: p.rating === null ? "—" : String(p.rating), title: p.rating === null ? "no community rating" : null }),
        link("https://leetcode.com/problems/" + p.slug + "/", titleOf(p.slug), "lca-reco-title"),
        el("span", { class: "lca-due-seen", text: seenText(p.days) }),
        el("span", { class: "lca-due-acts" }, [button("Still know it", true), button("Had to look it up", false)]),
      ]);
    }

    function restLine(plan) {
      const parts = [];
      if (plan.waiting) parts.push(`${fmt(plan.waiting)} more waiting, at most ${R.DAILY} a day.`);
      else if (plan.today.length) parts.push("No others waiting.");
      if (plan.nextInDays !== null) parts.push(`The next one is due ${inDays(plan.nextInDays)}.`);
      return parts.join(" ");
    }

    /** Older solves have no date anywhere, so they only come in one by one, on request. */
    function adder() {
      const older = opts.rows.filter((p) => p.solved && !state.has(p.slug));
      if (older.length === 0) return null;
      const input = el("input", {
        class: "lca-input",
        type: "text",
        list: "lca-revisit-older",
        placeholder: "An older problem you solved",
        "aria-label": "An older problem you solved",
      });
      const add = async (ev) => {
        ev.preventDefault();
        const want = input.value.trim().toLowerCase();
        if (!want) return;
        const hit = older.find((p) => p.title.toLowerCase() === want || p.slug === want);
        note = "";
        bad = false;
        if (!hit) {
          note = "That is not an older solve of yours. Pick one from the list that opens as you type.";
          bad = true;
          paint(input.value);
          return;
        }
        const day = today();
        const saved = await change((s) => R.addByHand(s, hit.slug, day.now));
        if (saved && !bad) {
          const shown = R.plan(state, day, ratingOf).today.some((p) => p.slug === hit.slug);
          note = `${hit.title} added${shown ? "." : ", behind the ones already waiting."}`;
        }
        paint();
        const again = foot.querySelector(".lca-input");
        if (again) again.focus({ preventScroll: true });
      };
      return el("form", { class: "lca-row lca-due-add", onsubmit: add }, [
        input,
        el("datalist", { id: "lca-revisit-older" }, older.map((p) => el("option", { value: p.title }))),
        el("button", { class: "lca-btn", type: "submit", text: "Add to revisit" }),
      ]);
    }

    function paint(typed) {
      const plan = R.plan(state, today(), ratingOf);
      if (opts.onDue) opts.onDue(plan.today.length);
      let empty = null;
      if (plan.total === 0) empty = "Nothing here yet: a problem you solve comes back three days later.";
      else if (plan.today.length === 0) empty = plan.waiting ? "That is all for today." : "Nothing is due today.";

      box.textContent = "";
      box.appendChild(empty ? el("p", { class: "lca-note lca-due-empty", text: empty }) : el("div", { class: "lca-reco" }, plan.today.map(row)));
      if (plan.total) box.appendChild(el("p", { class: "lca-note lca-due-rest", text: restLine(plan) }));

      noteLine.className = (bad ? "lca-error" : "lca-note") + " lca-due-note";
      noteLine.textContent = note;

      foot.textContent = "";
      const form = adder();
      if (form) foot.appendChild(form);
      if (form && typed) form.querySelector(".lca-input").value = typed;
    }

    /** What the JSON export carries, read at the moment of the click. */
    async function record() {
      return R.encode(R.decode(await LCA.store.readRevisit(opts.account)).state);
    }

    /** Takes the text of an exported file. Returns one sentence for the reader. */
    async function importText(text) {
      let file = null;
      try {
        file = JSON.parse(text);
      } catch (err) {
        /* said below */
      }
      if (!file || typeof file !== "object") return "That file is not a JSON export from this extension.";
      if (!file.revisit) return "That file has no revisit list in it.";
      if (String(file.user || "").toLowerCase() !== opts.account.toLowerCase()) {
        return `That file belongs to ${file.user || "nobody in particular"}, and you are signed in as ${opts.account}. Nothing was changed.`;
      }
      const got = R.decode(file.revisit);
      if (got.unreadable) return "The revisit list in that file could not be read. Nothing was changed.";

      note = "";
      bad = false;
      let added = 0;
      const saved = await change((s) => {
        const next = R.merge(s, R.saneAll(got.state, today().now));
        added = next.size - s.size;
        return next;
      });
      paint();
      if (!saved) return note;
      const lost = got.dropped ? ` ${fmt(got.dropped)} unreadable row${got.dropped === 1 ? " was" : "s were"} left out.` : "";
      return `Read ${fmt(got.state.size)} problem${got.state.size === 1 ? "" : "s"}, ${fmt(added)} of them new to your list.${lost}`;
    }

    await change((s) => R.addSolves(s, opts.recent), true);
    paint();
    return { node: node, record: record, importText: importText };
  }

  LCA.revisitCard = { open: open };
})(typeof globalThis !== "undefined" ? globalThis : self);
