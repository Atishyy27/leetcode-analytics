/**
 * Entry point and single-page-app routing.
 *
 * LeetCode changes pages without reloading. This used to listen for that by
 * wrapping history.pushState, which cannot work from here: Chrome runs a
 * content script in a world of its own, so the page goes on calling its own
 * pushState and the wrapper is never reached. Only Back and Forward were
 * noticed. A problem opened from the list had no rating until a reload.
 *
 * So one timer reads the address twice a second. That is the whole navigation
 * signal, and there is only ever one of it. Each route change aborts the
 * previous one through an AbortController, so an in-flight sync for the page
 * you just left stops making requests instead of finishing and painting into
 * a page that is gone.
 */
(function (root) {
  "use strict";
  const LCA = (root.LCA = root.LCA || {});

  const LOOK_EVERY_MS = 500;
  const MAX_REDRAWS = 3;

  let controller = null;
  let lastKey = null;
  let seen = false;
  let redraws = 0;

  function keyOf(r) {
    return r.kind + ":" + (r.username || r.slug || "");
  }

  /** What this page carries once its run is finished, if it carries anything. */
  function ours(kind) {
    if (kind === "profile") return document.getElementById(LCA.profile.PANEL_ID);
    if (kind === "problem") return document.getElementById(LCA.problem.CHIP_ID);
    return null;
  }

  async function open(r) {
    if (controller) controller.abort();
    controller = new AbortController();
    const signal = controller.signal;

    LCA.problemset.stop();

    // LeetCode removes its own profile column and our panel with it, but a
    // panel that had to settle for the page body would follow the reader around.
    const left = document.getElementById(LCA.profile.PANEL_ID);
    if (left) left.remove();

    try {
      let placed = false;
      if (r.kind === "profile") placed = await LCA.profile.run(r.username, signal);
      else if (r.kind === "problem") placed = await LCA.problem.run(signal);
      else if (r.kind === "problemset") await LCA.problemset.run(signal);
      // Also when a redraw took it away while it was still loading.
      if (placed && !signal.aborted) seen = true;
    } catch (err) {
      if (err && err.name !== "AbortError") console.error("[LCA] route failed:", err);
    }
  }

  function look() {
    const r = LCA.route.parse(location.pathname);
    const key = keyOf(r);
    if (LCA.ui.extensionGone()) {
      LCA.solved.leave();
      const panel = document.getElementById(LCA.profile.PANEL_ID);
      if (key === lastKey) return LCA.profile.sayGone(panel);
      // On another page now, and nothing here can load for it.
      clearInterval(timer);
      LCA.problemset.stop();
      const chip = document.getElementById(LCA.problem.CHIP_ID);
      for (const node of [panel, chip]) if (node) node.remove();
      return;
    }
    if (r.kind === "problem") LCA.solved.look(r.slug);
    else LCA.solved.leave();
    if (key !== lastKey) {
      lastKey = key;
      seen = false;
      redraws = 0;
      open(r);
      return;
    }
    if (ours(r.kind)) {
      seen = true;
      return;
    }
    // It was here and now it is not: LeetCode redrew that part of the page and
    // took it along. Put it back, but a few times at most, never in a loop.
    if (seen && redraws < MAX_REDRAWS) {
      seen = false;
      redraws += 1;
      open(r);
    }
  }

  window.addEventListener("popstate", () => setTimeout(look, 0));
  const timer = setInterval(look, LOOK_EVERY_MS);
  look();
})(typeof globalThis !== "undefined" ? globalThis : self);
