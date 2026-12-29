// The unpacked extension in real Chromium, on a stand-in for leetcode.com.
//
// run.cjs loads the content scripts as ordinary page scripts, so it cannot see
// anything that depends on Chrome keeping an extension apart from the page.
// That hid a real bug: moving around LeetCode was only noticed on Back and
// Forward. Here Chrome loads the extension itself, the address really is
// https://leetcode.com, and this file answers every request. Nothing reaches
// the network and no account is involved.
//
//   node test/e2e/extension.cjs [folder of the extension to load]
//
// CI only: needs playwright and its chromium.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(process.argv[2] || path.join(__dirname, "..", ".."));
const SITE = "https://leetcode.com";
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).version;

// The shipped rating table is used as it is, so the slugs have to be real ones.
const rated = fs
  .readFileSync(path.join(ROOT, "data", "ratings.tsv"), "utf8")
  .split("\n")
  .filter((l) => l && !l.startsWith("#") && !l.startsWith("slug\t"))
  .map((l) => l.split("\t"))
  .slice(0, 300)
  .map((f) => ({ slug: f[0], rating: f[1], title: f[5] || f[0] }));
const ONE = rated[10];
const TWO = rated.slice(11).find((p) => p.rating !== ONE.rating);

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>stand-in</title></head><body>
<nav><a id="me" href="/u/mockuser/">me</a> <a id="other" href="/u/someoneelse/">other</a>
<a id="one" href="/problems/${ONE.slug}/">one</a> <a id="two" href="/problems/${TWO.slug}/">two</a>
<a id="list" href="/problemset/">list</a></nav>
<div id="app"></div>
<script>
  // Draws like the real site: the address changes first, the page a bit later,
  // and whatever was inside the old page is thrown away.
  const app = document.getElementById("app");
  function draw() {
    const p = location.pathname;
    app.innerHTML = "";
    setTimeout(() => {
      if (p !== location.pathname) return;
      if (p.startsWith("/u/")) app.innerHTML = '<div class="column lc-lg:max-w-[1000px]" style="width:1000px"><h1>' + p + "</h1></div>";
      else if (p.startsWith("/problems/")) app.innerHTML = '<div class="head"><h1>' + p + '</h1><div class="pill">Medium</div></div>';
      else app.innerHTML = '<ul><li><a class="row" href="/problems/${ONE.slug}/">A rated problem</a></li></ul>';
    }, 300);
  }
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a");
    if (!a) return;
    e.preventDefault();
    history.pushState({}, "", a.getAttribute("href"));
    draw();
  });
  window.addEventListener("popstate", draw);
  window.redraw = draw;
  draw();
</script></body></html>`;

let justSolved = null;
function answer(body) {
  const v = body.variables || {};
  if (body.operationName === "globalData") return { userStatus: { username: "mockuser", isSignedIn: true } };
  if (body.operationName === "problemsetQuestionList") {
    const all = rated.map((p, i) => ({
      titleSlug: p.slug, title: p.title, difficulty: "Medium", status: i < 100 ? "ac" : null, isPaidOnly: false, acRate: 50, topicTags: [{ slug: "array", name: "Array" }],
    }));
    return { problemsetQuestionList: { total: all.length, questions: all.slice(v.skip, v.skip + v.limit) } };
  }
  if (body.operationName === "recentAcSubmissions") {
    const t = Math.floor(Date.now() / 1000) - 40 * 86400;
    const fresh = justSolved ? [{ id: "99", title: justSolved.title, titleSlug: justSolved.slug, timestamp: String(Math.floor(Date.now() / 1000) - 5) }] : [];
    return { recentAcSubmissionList: fresh.concat(rated.slice(0, 3).map((p, i) => ({ id: String(i), title: p.title, titleSlug: p.slug, timestamp: String(t - i * 3600) }))) };
  }
  if (body.operationName === "userContestRankingInfo") return { userContestRanking: null };
  return {};
}

let passed = 0;
const failed = [];
function check(cond, what) {
  if (cond) passed++;
  else failed.push(what);
  console.log((cond ? "PASS  " : "FAIL  ") + what);
}

(async () => {
  const { chromium } = require("playwright");
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "lca-ext-")), {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
  });
  await ctx.route(SITE + "/**", async (route) => {
    const req = route.request();
    if (new URL(req.url()).pathname.startsWith("/graphql")) {
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ data: answer(req.postDataJSON()) }) });
    }
    if (req.resourceType() === "document") return route.fulfill({ contentType: "text/html", body: PAGE });
    return route.fulfill({ status: 404, body: "" });
  });

  const pg = await ctx.newPage();
  const appears = (loc, ms) => loc.first().waitFor({ timeout: ms || 12000 }).then(() => true, () => false);
  const gone = async (sel) => {
    for (let i = 0; i < 40; i++) {
      if ((await pg.locator(sel).count()) === 0) return true;
      await pg.waitForTimeout(100);
    }
    return false;
  };
  const tabs = pg.locator("#lca-panel .lca-tab");
  const notMine = pg.locator("#lca-panel", { hasText: "This is not your profile" });
  const chip = (p) => pg.locator("#lca-chip", { hasText: p.rating });

  await pg.goto(SITE + "/u/mockuser/");
  check(await appears(tabs, 30000), "a fresh load of your profile shows your numbers");
  check(await pg.evaluate(() => !!document.querySelector(".column #lca-panel")), "the panel sits inside the profile column");

  await pg.click("#other");
  check(await appears(notMine), "a click to somebody else's profile is noticed");
  check((await tabs.count()) === 0, "and your own numbers are not left on their page");

  await pg.click("#one");
  check(await appears(chip(ONE)), "a problem opened by a click shows its rating without a reload");
  check(await gone("#lca-panel"), "the profile panel does not follow you to the problem");

  await pg.click("#two");
  check(await appears(chip(TWO)), "the next problem shows its own rating");
  check((await pg.locator("#lca-chip").count()) === 1, "and there is only one rating on the page");

  await pg.goBack();
  check(await appears(chip(ONE)), "Back returns to the first problem's rating");

  await pg.click("#list");
  check(await appears(pg.locator("a.row .lca-inline-rating", { hasText: ONE.rating })), "the problem list opened by a click shows ratings");

  // A list that reuses its rows: same link element, another problem.
  await pg.evaluate((slug) => {
    document.querySelector("a.row").setAttribute("href", "/problems/" + slug + "/");
  }, TWO.slug);
  check(await appears(pg.locator("a.row .lca-inline-rating", { hasText: TWO.rating })), "a reused row shows the new problem's rating");
  check((await pg.locator("a.row .lca-inline-rating").count()) === 1, "and not the old one next to it");

  await pg.click("#me");
  check(await appears(tabs, 20000), "coming back to your profile by a click brings the panel back");
  await pg.evaluate(() => window.redraw());
  check(await gone("#lca-panel"), "(the stand-in redraws the page and drops the panel)");
  check(await appears(tabs), "the panel returns after LeetCode redraws the page");

  // Leaving while the panel is still waiting for its place.
  await pg.evaluate(() => { document.getElementById("app").innerHTML = ""; history.pushState({}, "", "/u/someoneelse/"); });
  await pg.waitForTimeout(1200);
  await pg.click("#list");
  await pg.waitForTimeout(7000);
  check((await pg.locator("#lca-panel").count()) === 0, "leaving before the panel is placed leaves nothing behind");

  // After an accepted solution, and what the toolbar icon says about it.
  const ask = pg.locator("#lca-ask");
  const submit = (n) => pg.evaluate((id) => history.pushState({}, "", location.pathname.replace(/\/submissions.*/, "/") + "submissions/" + id + "/"), n);
  await pg.click("#two");
  await appears(chip(TWO));
  await submit(1);
  await pg.waitForTimeout(5000);
  check((await ask.count()) === 0, "opening an old submission asks nothing");
  justSolved = TWO;
  await submit(2);
  check(await appears(ask, 20000), "an accepted solution brings the question");
  fs.mkdirSync("shots", { recursive: true });
  await pg.screenshot({ path: `shots/solved-ask-${VERSION}.png` });
  await pg.getByText("Had to look it up").click().catch(() => {});
  check(await appears(ask.getByText("It comes back in 3 days."), 5000), "and the answer says when it comes back");
  check(await gone("#lca-ask") || (await pg.waitForTimeout(3000), await gone("#lca-ask")), "and then it goes away");

  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 10000 }));
  const badge = () => sw.evaluate(() => chrome.action.getBadgeText({}));
  check((await badge()) === "3", `the toolbar icon says 3 are due (${await badge()})`);
  const pop = await ctx.newPage();
  await pop.setViewportSize({ width: 400, height: 580 });
  await pop.goto(new URL("/popup.html", sw.url()).href);
  const row = pop.locator(".lca-due-row", { has: pop.locator(".lca-btn") });
  check(await appears(row, 10000), "the toolbar list opens");
  check((await row.count()) === 3, "with the same 3 problems");
  check(await pop.getByText("Try next").isVisible().catch(() => false), "and one new problem to try");
  check(await pop.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "and nothing is cut off");
  await pop.screenshot({ path: "shots/popup-light.png" });
  await pop.emulateMedia({ colorScheme: "dark" });
  await pop.waitForTimeout(200);
  await pop.screenshot({ path: "shots/popup-dark.png" });
  await row.first().getByText("Still know it").click().catch(() => {});
  await pop.waitForTimeout(500);
  check((await row.count()) === 2 && (await badge()) === "2", "an answer there takes it off the list and the icon");
  await pop.close();

  // Settings, then a real uninstall. This goes last: nothing is left after it.
  const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 10000 }));
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  await ctx.route("https://atishay.tech/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>goodbye</title>" }));
  await pg.goto(new URL("/options.html", worker.url()).href);
  check((await pg.locator("body").innerText()).includes("Version " + version), "settings shows the real version");
  check(await pg.getByRole("link", { name: "Report a bug or a wrong rating" }).isVisible().catch(() => false), "settings has a link to report a bug");
  fs.mkdirSync("shots", { recursive: true });
  await pg.setViewportSize({ width: 390, height: 844 });
  check(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "settings fits a narrow window");
  await pg.screenshot({ path: `shots/settings-${version}-390.png`, fullPage: true });
  await pg.setViewportSize({ width: 1280, height: 900 });
  await pg.screenshot({ path: `shots/settings-${version}-1280.png`, fullPage: true });
  await ctx.newPage(); // keeps the window open when the settings tab goes away
  const want = "https://atishay.tech/goodbye/leetcode-analytics/?v=" + version;
  await pg.evaluate(() => chrome.management.uninstallSelf({ showConfirmDialog: false })).catch(() => {});
  let open = [];
  for (let i = 0; i < 50 && !open.includes(want); i++) {
    await new Promise((r) => setTimeout(r, 200));
    open = ctx.pages().map((p) => p.url());
  }
  check(open.includes(want), "removing the extension opens the goodbye page with the version");
  if (!open.includes(want)) console.log("      open tabs: " + open.join(", "));

  await ctx.close();
  console.log(`\n${failed.length === 0 ? "ALL PASS" : failed.length + " FAILED"}  ${passed} checks passed`);
  for (const f of failed) console.log("   -  " + f);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
