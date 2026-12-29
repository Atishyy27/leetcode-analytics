/**
 * One question after an accepted solution: did you solve it yourself, or did
 * you look it up? The answer decides when the problem comes back.
 *
 * LeetCode does not announce a submission, so two things count as a hint that
 * one was made: the address gaining a submission number, and the result line
 * reading "Accepted". A hint is not trusted. LeetCode's own list of recent
 * solves has to show this problem, solved in the last few minutes, or nothing
 * is asked. Opening an old submission therefore asks nothing.
 */
(function (root) {
  "use strict";
  const LCA = (root.LCA = root.LCA || {});
  const { el, fmt } = LCA.ui;

  const BOX_ID = "lca-ask";
  const FRESH_S = 600;
  // Judging takes a moment, and the recent list a moment more.
  const LOOKS_MS = [1200, 2500, 4000, 7000];
  const THANKS_MS = 5000;

  let slug = null;
  let hint = null;
  let round = 0;
  let account = null;
  const done = new Set(); // solves already asked about on this page

  function hintNow() {
    const m = location.pathname.match(/\/submissions\/(\d+)/);
    const line = document.querySelector('[data-e2e-locator="submission-result"]');
    const text = line ? line.textContent.trim() : "";
    if (text && text !== "Accepted") return null;
    return m || text ? (m ? m[1] : "") + "|" + text : null;
  }

  function hide() {
    const box = document.getElementById(BOX_ID);
    if (box) box.remove();
  }

  function leave() {
    if (slug === null) return;
    slug = null;
    round += 1;
    hide();
  }

  /** Called twice a second while a problem is open. */
  function look(here) {
    if (here !== slug) {
      leave();
      slug = here;
      // What is on the page already was not submitted just now.
      hint = hintNow();
      return;
    }
    const now = hintNow();
    if (now === hint) return;
    hint = now;
    if (now) check(here, ++round).catch((err) => console.warn("[LCA]", err));
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function check(here, mine) {
    if (!(await LCA.store.getSettings()).onProblem) return;
    for (const ms of LOOKS_MS) {
      await wait(ms);
      if (mine !== round) return;
      if (!account) {
        const who = await LCA.gql.whoAmI();
        if (who.state === "signedOut") return;
        if (who.state !== "user") continue;
        account = who.username;
      }
      const recent = await LCA.gql.fetchRecent(account, 5).catch(() => []);
      if (mine !== round) return;
      const now = Math.floor(Date.now() / 1000);
      const solve = recent.find((s) => s.slug === here && Math.abs(now - s.solvedAt) < FRESH_S);
      if (!solve) continue;
      const id = here + ":" + solve.solvedAt;
      if (!done.has(id)) ask(solve, id);
      return;
    }
  }

  function ask(solve, id) {
    hide();
    const box = el("section", { class: "lca-ask", id: BOX_ID, "aria-label": "Rating Analytics" });
    const line = el("p", { role: "status", text: "Accepted. Did you solve it yourself?" });
    const acts = el("div", { class: "lca-row" });
    const reply = async (knewIt) => {
      done.add(id);
      for (const b of acts.children) b.disabled = true;
      try {
        const days = await save(solve, knewIt);
        line.textContent = `It comes back in ${fmt(days)} days.`;
        acts.remove();
        setTimeout(() => box.remove(), THANKS_MS);
      } catch (err) {
        done.delete(id);
        line.textContent = `That could not be saved (${(err && err.message) || err}).`;
        for (const b of acts.children) b.disabled = false;
      }
    };
    const button = (text, onclick, label) => el("button", { class: "lca-btn", type: "button", text: text, "aria-label": label, onclick: onclick });
    acts.append(
      button("Solved it myself", () => reply(true)),
      button("Had to look it up", () => reply(false)),
      button("✕", () => {
        done.add(id);
        box.remove();
      }, "Close")
    );
    box.append(line, acts);
    LCA.theme.bind(box);
    document.body.appendChild(box);
  }

  /** Returns in how many days the problem comes back. */
  async function save(solve, knewIt) {
    const R = LCA.revisit;
    const day = R.dayOf(new Date());
    let entry = null;
    await LCA.store.set("me", account);
    await LCA.store.updateRevisit(account, (raw) => {
      const got = R.decode(raw);
      // The profile page knows how to set such a list aside. Here it stays as it is.
      if (got.unreadable) throw new Error("your saved list is damaged, open your profile to repair it");
      const next = R.solved(got.state, solve, knewIt, day);
      entry = next.get(solve.slug);
      return next === got.state ? undefined : R.encode(next);
    });
    return Math.max(1, Math.round((entry.due - day.now) / R.DAY));
  }

  LCA.solved = { look: look, leave: leave, BOX_ID: BOX_ID };
})(typeof globalThis !== "undefined" ? globalThis : self);
