/**
 * What the toolbar icon opens: today's problems to revisit and one new problem
 * to try. It reads what your profile page already saved and asks LeetCode for
 * nothing.
 */
(function () {
  "use strict";
  const { el, card, link } = LCA.ui;

  const dark = matchMedia("(prefers-color-scheme: dark)");
  const paintTheme = () => {
    document.documentElement.classList.toggle("dark", dark.matches);
    document.documentElement.classList.toggle("light", !dark.matches);
  };
  paintTheme();
  dark.addEventListener("change", paintTheme);

  const panel = document.getElementById("panel");
  LCA.theme.bind(panel);

  function foot(account) {
    return el("footer", { class: "popup-foot" }, [
      link("https://leetcode.com/" + (account ? "u/" + encodeURIComponent(account) + "/" : ""), account ? "My profile" : "Open LeetCode"),
      el("button", { type: "button", text: "Settings", onclick: () => chrome.runtime.openOptionsPage() }),
    ]);
  }

  /** The first saved pick that has not been solved since, as far as we know. */
  async function tryNext(account) {
    const box = await LCA.store.get("next");
    if (!box || !box.value || box.value.account !== account) return null;
    const solved = LCA.revisit.decode(await LCA.store.readRevisit(account)).state;
    const p = (box.value.picks || []).find((x) => !solved.has(x.slug));
    if (!p) return null;
    return card(
      "Try next",
      "A new one, a step above your level.",
      el("div", { class: "lca-due-row" }, [
        el("span", { class: "lca-reco-rating", text: String(p.rating) }),
        link("https://leetcode.com/problems/" + p.slug + "/", p.title, "lca-reco-title"),
      ])
    );
  }

  async function main() {
    const account = await LCA.store.lastAccount();
    if (!account) {
      panel.append(
        card("Nothing here yet", null, el("p", { class: "lca-note", text: "Open your LeetCode profile once while signed in. Your list starts from your latest solves." })),
        foot(null)
      );
      return;
    }
    const table = await LCA.data.load();
    // Titles only. "solved" is left out, so the card offers no older solves to add.
    const rows = Array.from(table.bySlug, ([slug, r]) => ({ slug: slug, title: r.title }));
    const due = await LCA.revisitCard.open({
      account: account,
      recent: [],
      rows: rows,
      bySlug: table.bySlug,
      about: "Could you solve these again without help? One you had to look up comes back in 3 days.",
    });
    panel.append(due.node);
    const next = await tryNext(account);
    if (next) panel.append(next);
    panel.append(foot(account));
  }

  main().catch((err) => {
    console.error("[LCA]", err);
    panel.append(el("p", { class: "lca-error", text: `The list could not be read (${(err && err.message) || err}).` }), foot(null));
  });
})();
