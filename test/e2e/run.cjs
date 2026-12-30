// Browser tests against a mocked LeetCode page. Run in CI only (needs
// playwright and a browser): node test/e2e/run.cjs [outDir]
//
// A small server builds a fake LeetCode profile page that loads the extension's
// real content scripts, in the order manifest.json lists them, after
// test/e2e/mock.js has replaced chrome.* and fetch. Nothing here touches the
// network or a real account.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const OUT = path.resolve(process.argv[2] || path.join(ROOT, "docs", "review-2026-11-25", "shots"));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
const cs = manifest.content_scripts[0];

const MIME = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".tsv": "text/plain" };

// How the profile column arrives: there from the start, drawn 800 ms late inside
// a wide <main> (what a page still loading looks like), or never.
const COLUMN = '<div class="mock-main lc-lg:max-w-[1000px]"></div>';
const COLUMNS = {
  ready: COLUMN,
  late: `<main class="mock-wide"></main><script>setTimeout(() => { document.querySelector(".mock-wide").innerHTML = ${JSON.stringify(COLUMN)}; }, 800);</script>`,
  none: "",
};

function page(column) {
  const scripts = ["/test/e2e/mock.js"].concat(cs.js.map((s) => "/" + s));
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>mock leetcode</title>
${cs.css.map((c) => `<link rel="stylesheet" href="/${c}">`).join("\n")}
<style>body{margin:0;font-family:system-ui,sans-serif;background:#f7f8fa;color:#1a1a1a}
.mock-nav{height:48px;background:#fff;border-bottom:1px solid #ddd;padding:12px 16px;box-sizing:border-box}
.mock-main{max-width:1000px;margin:16px auto;padding:0 12px;box-sizing:border-box}</style></head>
<body><div class="mock-nav">mock LeetCode</div>
${COLUMNS[column] === undefined ? COLUMNS.ready : COLUMNS[column]}
${scripts.map((s) => `<script src="${s}"></script>`).join("\n")}
</body></html>`;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (/^\/u\/[^/]+\/?$/.test(url.pathname)) {
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(page(url.searchParams.get("col")));
  }
  const file = path.join(ROOT, decodeURIComponent(url.pathname));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    return res.end("not found");
  }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
  res.end(fs.readFileSync(file));
});

let passed = 0;
const failed = [];
function check(cond, what) {
  if (cond) passed++;
  else failed.push(what);
  console.log((cond ? "PASS  " : "FAIL  ") + what);
}

async function shot(locator, name) {
  fs.mkdirSync(OUT, { recursive: true });
  let file = path.join(OUT, name + ".png");
  await locator.screenshot({ path: file });
  if (fs.statSync(file).size > 300 * 1024) {
    fs.unlinkSync(file);
    file = path.join(OUT, name + ".jpg");
    await locator.screenshot({ path: file, type: "jpeg", quality: 70 });
  }
  check(fs.statSync(file).size <= 300 * 1024, `${path.basename(file)} is under 300 KB (${Math.round(fs.statSync(file).size / 1024)} KB)`);
}

const VIEWS = [
  { tag: "desktop", width: 1280, height: 900 },
  { tag: "360", width: 360, height: 740 },
];

(async () => {
  const { chromium } = require("playwright");
  await new Promise((r) => server.listen(4173, r));
  const base = "http://localhost:4173";
  const browser = await chromium.launch();

  async function open(view, scenario, user) {
    const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height } });
    const pg = await ctx.newPage();
    const errors = [];
    pg.on("pageerror", (e) => errors.push(String(e)));
    await pg.goto(`${base}/u/${user || "mockuser"}/?s=${scenario}`);
    return { ctx, pg, errors };
  }
  const panel = (pg) => pg.locator("#lca-panel");

  for (const view of VIEWS) {
    const t = view.tag;

    // --- signed out ---
    {
      const { ctx, pg, errors } = await open(view, "signedout");
      await pg.locator("#lca-panel .lca-note").first().waitFor({ timeout: 15000 });
      const text = await panel(pg).innerText();
      check(/not signed in to LeetCode/.test(text), `[${t}] signed out says you are not signed in`);
      check(!/This is not your profile/.test(text), `[${t}] signed out does not say "not your profile"`);
      check(errors.length === 0, `[${t}] signed out has no page errors ${errors.join("|")}`);
      await shot(panel(pg), `signed-out-${t}`);
      await ctx.close();
    }

    // --- lookup failed (HTTP 500 past the retries) ---
    {
      const { ctx, pg, errors } = await open(view, "error");
      await pg.locator("#lca-panel .lca-error").waitFor({ timeout: 20000 });
      const text = await panel(pg).innerText();
      check(/Could not check who is signed in/.test(text), `[${t}] a failed lookup says so`);
      check(!/This is not your profile/.test(text), `[${t}] a failed lookup does not say "not your profile"`);
      check((await pg.locator("#lca-panel button", { hasText: "Retry" }).count()) === 1, `[${t}] a Retry button is offered`);
      check(/Recent accepted, by rating/.test(text), `[${t}] a failed lookup still shows the public solves`);
      const box = await panel(pg).boundingBox();
      check(box.width <= view.width, `[${t}] error panel fits the viewport (${Math.round(box.width)} px)`);
      check(errors.length === 0, `[${t}] error state has no page errors ${errors.join("|")}`);
      await shot(panel(pg), `lookup-failed-${t}`);
      await ctx.close();
    }

    // --- network failure ---
    {
      const { ctx, pg } = await open(view, "neterr");
      await pg.locator("#lca-panel .lca-error").waitFor({ timeout: 20000 });
      check(/Failed to fetch/.test(await panel(pg).innerText()), `[${t}] a network failure carries its cause`);
      await ctx.close();
    }

    // --- failed, then Retry works ---
    {
      const { ctx, pg } = await open(view, "flaky");
      await pg.locator("#lca-panel .lca-error").waitFor({ timeout: 20000 });
      const before = await pg.evaluate(() => window.__calls.filter((c) => c === "globalData").length);
      check(before === 4, `[${t}] the lookup was tried 4 times before giving up (${before})`);
      await pg.locator("#lca-panel button", { hasText: "Retry" }).click();
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 20000 });
      const after = await pg.evaluate(() => window.__calls.filter((c) => c === "globalData").length);
      check(after === 5, `[${t}] one click on Retry makes one more lookup (${after})`);
      check(/rated solves/i.test(await panel(pg).innerText()), `[${t}] after Retry the panel shows your numbers`);
      await ctx.close();
    }

    // --- slow response ---
    {
      const { ctx, pg } = await open(view, "slow");
      await pg.locator("#lca-panel .lca-spinner").waitFor({ timeout: 5000 });
      check(/Checking who you are signed in as/.test(await panel(pg).innerText()), `[${t}] a slow lookup shows the spinner and what it waits for`);
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
      check(true, `[${t}] a slow lookup still ends in the panel`);
      await ctx.close();
    }

    // --- somebody else's profile while the lookup fails: their solves still show ---
    {
      const { ctx, pg } = await open(view, "error", "someoneelse");
      await pg.locator("#lca-panel .lca-error").waitFor({ timeout: 20000 });
      check(/Recent accepted, by rating/.test(await panel(pg).innerText()), `[${t}] another person's solves survive a failed lookup`);
      await ctx.close();
    }

    // --- one failed contest read is not "no contest record", and is not remembered ---
    {
      const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height } });
      const pg = await ctx.newPage();
      const contestTab = pg.locator("#lca-panel .lca-tab", { hasText: "Contest" });
      await pg.goto(`${base}/u/mockuser/?s=contesterr`);
      await contestTab.click({ timeout: 25000 });
      const said = await panel(pg).innerText();
      check(/Could not read the contest record/.test(said), `[${t}] a failed contest read says so`);
      check(!/No contest record on this profile/.test(said), `[${t}] a failed contest read does not claim there is no record`);
      await pg.goto(`${base}/u/mockuser/?s=ok`);
      await contestTab.click({ timeout: 25000 });
      const asked = await pg.evaluate(() => window.__calls.filter((c) => c === "userContestRankingInfo").length);
      check(asked === 1, `[${t}] the next visit asks again instead of trusting the failure (${asked})`);
      check(/No contest record on this profile/.test(await panel(pg).innerText()), `[${t}] a real empty answer still says there is no record`);
      await ctx.close();
    }

    // --- recent solves could not be read: the numbers admit it ---
    {
      const { ctx, pg } = await open(view, "recenterr");
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
      check(/recent submissions could not be read just now/.test(await panel(pg).innerText()), `[${t}] the overview says newer solves are not counted`);
      await pg.locator("#lca-panel .lca-tab", { hasText: "Recent" }).click();
      check(/Could not read the recent submissions/.test(await panel(pg).innerText()), `[${t}] the Recent tab says the read failed`);
      check(/Due today/.test(await panel(pg).innerText()), `[${t}] and the revisit list is still there`);
      await ctx.close();
    }

    // --- Re-sync now shows its progress ---
    {
      const { ctx, pg } = await open(view, "resync-slow");
      await pg.locator("#lca-panel .lca-tab", { hasText: "Data" }).click({ timeout: 25000 });
      await pg.locator("#lca-panel button", { hasText: "Re-sync now" }).click();
      const seen = await pg
        .locator("#lca-panel .lca-status-text", { hasText: "Reading your problem list" })
        .waitFor({ timeout: 5000 })
        .then(() => true, () => false);
      check(seen, `[${t}] a re-sync shows what it is doing instead of an empty panel`);
      check(await pg.locator("#lca-panel .lca-spinner").isVisible(), `[${t}] and a spinner`);
      await shot(panel(pg), `resync-${t}`);
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
      check((await pg.locator("#lca-panel .lca-spinner").count()) === 0, `[${t}] the spinner goes away when the re-sync is done`);
      await ctx.close();
    }

    // --- a re-sync that fails says so, and Retry brings the panel back ---
    {
      const { ctx, pg } = await open(view, "resync-err");
      await pg.locator("#lca-panel .lca-tab", { hasText: "Data" }).click({ timeout: 25000 });
      await pg.locator("#lca-panel button", { hasText: "Re-sync now" }).click();
      const failedLine = pg.locator("#lca-panel .lca-error");
      const shown = await failedLine.waitFor({ timeout: 20000 }).then(() => true, () => false);
      check(shown && /500/.test(await failedLine.innerText()), `[${t}] a failed re-sync shows the reason`);
      await pg.locator("#lca-panel button", { hasText: "Retry" }).click();
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
      check(/100/.test(await pg.locator("#lca-panel .lca-stat").first().innerText()), `[${t}] Retry brings back the last good numbers`);
      await ctx.close();
    }

    // --- the panel's own line: news after an update, a question later, once each ---
    {
      const seeded = async (notes, level) => {
        const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height } });
        const pg = await ctx.newPage();
        await pg.goto(`${base}/test/e2e/mock.js`);
        await pg.evaluate(([n, l]) => {
          const all = {};
          if (n) all["lca2:about"] = { v: n, at: Date.now(), exp: null };
          if (l) all["lca2:level"] = { v: 1700, at: Date.now(), exp: Date.now() + 1e9 };
          localStorage.setItem("lca-mock-storage", JSON.stringify(all));
        }, [notes, level]);
        const view_ = async () => {
          await pg.goto(`${base}/u/mockuser/?s=ok`);
          await pg.locator("#lca-panel .lca-stat").first().waitFor({ timeout: 25000 });
          await pg.waitForFunction(() => /"lca2:about"/.test(localStorage.getItem("lca-mock-storage")));
          await pg.waitForTimeout(200);
        };
        await view_();
        return { ctx, pg, again: view_, line: pg.locator("#lca-panel .lca-about") };
      };
      const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

      const fresh = await seeded(null, false);
      check((await fresh.line.count()) === 0, `[${t}] a first install is told nothing about news or reviews`);
      check(/^Recent \([1-5]\)$/.test((await fresh.pg.locator("#lca-panel .lca-tab", { hasText: "Recent" }).innerText()).trim()), `[${t}] the Recent tab says how many are due`);
      await fresh.ctx.close();

      const updated = await seeded(null, true);
      check(/come back before you forget/.test(await updated.line.innerText()), `[${t}] an update says what is new`);
      await shot(panel(updated.pg), `news-${t}`);
      await updated.line.getByText("Show me").click();
      check(await updated.pg.locator("#lca-panel .lca-due-row").first().isVisible(), `[${t}] Show me opens the list`);
      const tab = updated.pg.locator("#lca-panel .lca-tab", { hasText: "Recent" });
      const had = (await tab.innerText()).trim();
      await updated.pg.locator("#lca-panel .lca-due-row").first().getByText("Still know it").click();
      await updated.pg.waitForTimeout(300);
      check((await tab.innerText()).trim() !== had, `[${t}] and an answer changes the count on the tab`);
      await updated.again();
      check((await updated.line.count()) === 0, `[${t}] and the news does not come back`);
      await updated.ctx.close();

      const regular = { first: daysAgo(20), day: daysAgo(2), days: 6, news: "2.4" };
      const asked = await seeded(regular, true);
      check(/Write a review/.test(await asked.line.innerText()) && /Report a problem/.test(await asked.line.innerText()), `[${t}] a regular is asked, with both answers side by side`);
      check(/chromewebstore\.google\.com\/detail\/leetcode-analytics\/pcgnpclciloahjpjhhmjbalpcdmlkpba/.test(await asked.line.locator("a").first().getAttribute("href")), `[${t}] the review link goes to the store page`);
      await shot(panel(asked.pg), `ask-${t}`);
      await asked.line.getByText("No thanks").click();
      await asked.pg.waitForTimeout(100);
      await asked.again();
      check((await asked.line.count()) === 0, `[${t}] No thanks is the last time it asks`);
      await asked.ctx.close();
    }

    // --- the extension is updated or removed while the page is open ---
    {
      const { ctx, pg } = await open(view, "ok");
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
      const before = await pg.locator("#lca-panel .lca-stat").first().innerText();
      await pg.evaluate(() => {
        const dead = () => { throw new Error("Extension context invalidated."); };
        delete chrome.runtime.id;
        chrome.runtime.sendMessage = dead;
        for (const k of Object.keys(chrome.storage.local)) chrome.storage.local[k] = dead;
      });
      const gone = pg.locator("#lca-panel .lca-gone");
      await gone.waitFor({ timeout: 5000 });
      check(/updated or removed/.test(await gone.innerText()), `[${t}] a removed extension says so in plain words`);
      check((await pg.locator("#lca-panel .lca-stat").first().innerText()) === before, `[${t}] and the numbers stay on screen`);
      await shot(pg.locator("#lca-panel"), `gone-${t}`);
      await pg.locator("#lca-panel .lca-tab", { hasText: "Data" }).click();
      await pg.locator("#lca-panel button", { hasText: "Re-sync now" }).click();
      await pg.waitForTimeout(1500);
      const said = await panel(pg).innerText();
      check(!/invalidated/.test(said) && !/Retry/.test(said) && (await pg.locator("#lca-panel .lca-spinner").count()) === 0, `[${t}] no raw error and no Retry that cannot work`);
      check((await gone.count()) === 1, `[${t}] and the line is there once`);
      await gone.locator("button").click();
      await pg.locator("#lca-panel .lca-stat").first().waitFor({ timeout: 25000 });
      check((await gone.count()) === 0, `[${t}] Reload page brings the panel back`);
      await ctx.close();
    }

    // --- the profile column is drawn after the extension starts ---
    {
      const { ctx, pg } = await open(view, "ok&col=late");
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
      const home = await pg.evaluate(() => document.getElementById("lca-panel").parentElement.className || document.getElementById("lca-panel").parentElement.tagName);
      check(/mock-main/.test(home), `[${t}] the panel waits for the profile column (${home})`);
      await ctx.close();
    }

    // --- twenty solves, none of them rated: not the same as no solves ---
    {
      const { ctx, pg } = await open(view, "unrated", "someoneelse");
      await pg.locator("#lca-panel .lca-note").first().waitFor({ timeout: 25000 });
      const text = await panel(pg).innerText();
      check(/last 3 accepted solves here have no contest rating/.test(text), `[${t}] unrated solves are described as unrated`);
      check(!/returned no recent accepted submissions/.test(text), `[${t}] and not as missing`);
      await ctx.close();
    }

    // --- old ratings: the stale line ---
    {
      const { ctx, pg, errors } = await open(view, "ok-stale");
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
      const line = pg.locator("#lca-panel .lca-stale");
      check((await line.count()) === 1, `[${t}] old ratings show the stale line`);
      check(/Ratings are \d+ days old/.test(await line.innerText()), `[${t}] the stale line says how old`);
      check(errors.length === 0, `[${t}] stale state has no page errors ${errors.join("|")}`);
      await shot(panel(pg), `ratings-stale-${t}`);
      await ctx.close();
    }

    // --- fresh ratings: no stale line ---
    {
      const { ctx, pg } = await open(view, "ok");
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
      check((await pg.locator("#lca-panel .lca-stale").count()) === 0, `[${t}] fresh ratings show no stale line`);
      const tiles = await pg.locator("#lca-panel .lca-stat").first().innerText();
      check(/100/.test(tiles), `[${t}] first read counts 100 rated solves (${tiles.replace(/\n/g, " ")})`);
      await shot(panel(pg), `overview-fresh-${t}`);

      // The share picture: a real PNG at 1200 x 630, made in the page.
      const [file] = await Promise.all([pg.waitForEvent("download"), pg.getByText("Save as image").click()]);
      const png = fs.readFileSync(await file.path());
      const ok = png.slice(1, 4).toString() === "PNG" && png.readUInt32BE(16) === 1200 && png.readUInt32BE(20) === 630;
      check(ok, `[${t}] Save as image gives a 1200 x 630 picture (${png.length} bytes)`);
      check(/^leetcode-mockuser-\d{4}-\d{2}-\d{2}\.png$/.test(file.suggestedFilename()), `[${t}] named after the account and the day (${file.suggestedFilename()})`);
      check(/Saved/.test(await panel(pg).innerText()), `[${t}] and the panel says it is saved`);
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(path.join(OUT, `share-card-${t}.png`), png);
      await ctx.close();
    }

    // --- new solves count without a resync (same browser context, so the cache survives) ---
    {
      const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height } });
      const pg = await ctx.newPage();
      await pg.goto(`${base}/u/mockuser/?s=solve1`);
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
      const first = await pg.locator("#lca-panel .lca-stat").first().innerText();
      check(/100/.test(first), `[${t}] before: 100 rated solves`);
      const listCalls1 = await pg.evaluate(() => window.__calls.filter((c) => c === "problemsetQuestionList").length);
      check(listCalls1 === 4, `[${t}] the first sync reads the list (330 problems, 4 pages, got ${listCalls1})`);

      await pg.goto(`${base}/u/mockuser/?s=solve2`);
      await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
      const second = await pg.locator("#lca-panel .lca-stat").first().innerText();
      check(/103/.test(second), `[${t}] after 3 new solves the panel says 103 (${second.replace(/\n/g, " ")})`);
      const calls2 = await pg.evaluate(() => window.__calls.slice());
      check(calls2.filter((c) => c === "problemsetQuestionList").length === 0, `[${t}] the second view does not re-read the list`);
      check(calls2.filter((c) => c === "recentAcSubmissions").length === 1, `[${t}] the second view makes one recent-solves request`);
      check(/3 newer solves came from your recent submissions/.test(await panel(pg).innerText()), `[${t}] the panel says where the 3 came from`);
      await shot(panel(pg), `new-solves-${t}`);
      await ctx.close();
    }

    // --- due today: what is on the card, one answer, and it stays answered ---
    {
      const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height } });
      const pg = await ctx.newPage();
      const errors = [];
      pg.on("pageerror", (e) => errors.push(String(e)));
      const rows = pg.locator("#lca-panel .lca-due-row");
      const card = pg.locator("#lca-panel .lca-card", { hasText: "Due today" });
      const openRecent = async (who) => {
        await pg.goto(`${base}/u/${who || "mockuser"}/?s=ok&me=${who || "mockuser"}`);
        await pg.locator("#lca-panel .lca-tab", { hasText: "Recent" }).click({ timeout: 25000 });
      };
      const titles = () => pg.locator("#lca-panel .lca-due-row .lca-reco-title").allInnerTexts();

      await openRecent();
      check((await titles()).join() === "Problem 90,Problem 40,Problem 5", `[${t}] three solves from a month ago are due, equally late, hardest first (${await titles()})`);
      const first = await rows.first().innerText();
      check(/1576/.test(first) && /seen 30 days ago/.test(first), `[${t}] a row has the rating and the days since it was seen (${first.replace(/\n/g, " ")})`);
      check((await rows.first().locator("a").getAttribute("href")) === "https://leetcode.com/problems/p-090/", `[${t}] a row links to the problem`);
      check(/No others waiting/.test(await card.innerText()), `[${t}] the card says nothing else is waiting`);
      check(!/Probably forgotten/.test(await panel(pg).innerText()), `[${t}] the old card is gone`);
      const spill = await pg.evaluate(() => [...document.querySelectorAll("#lca-panel, #lca-panel .lca-due-row, #lca-panel .lca-due-add")].filter((n) => n.scrollWidth > n.clientWidth + 2 || n.getBoundingClientRect().right > innerWidth).map((n) => n.className));
      check(spill.length === 0, `[${t}] the card fits ${view.width} px (${spill})`);
      await shot(panel(pg), `due-today-${t}`);

      await rows.first().getByText("Still know it").click();
      await pg.locator("#lca-panel .lca-due-note", { hasText: "Problem 90 comes back in 7 days." }).waitFor({ timeout: 5000 });
      check((await titles()).join() === "Problem 40,Problem 5", `[${t}] Still know it takes the problem off the list`);
      check(await pg.evaluate(() => { const a = document.activeElement; return a.matches(".lca-due-row button") && /Problem 40/.test(a.getAttribute("aria-label")); }), `[${t}] and the keyboard is on the next problem`);
      await openRecent();
      check((await titles()).join() === "Problem 40,Problem 5", `[${t}] and it is still off after a reload`);
      check(/The next one is due in 7 days/.test(await card.innerText()), `[${t}] the card says when the next one is due`);
      const calls = await pg.evaluate(() => window.__calls.slice().sort().join());
      check(calls === "globalData,recentAcSubmissions", `[${t}] the list costs no extra request (${calls})`);

      await rows.first().getByText("Had to look it up").click();
      await pg.locator("#lca-panel .lca-due-note", { hasText: "Problem 40 comes back in 3 days." }).waitFor({ timeout: 5000 });
      check((await titles()).join() === "Problem 5", `[${t}] Had to look it up brings it back in 3 days`);

      // An older solve, by name.
      const input = pg.locator("#lca-panel .lca-input");
      await input.fill("Problem 250");
      await pg.getByText("Add to revisit").click();
      await pg.locator("#lca-panel .lca-due-note.lca-error").waitFor({ timeout: 5000 });
      check((await titles()).length === 1, `[${t}] a problem that is not solved cannot be added`);
      await input.fill("Problem 7");
      await pg.getByText("Add to revisit").click();
      await pg.locator("#lca-panel .lca-due-note", { hasText: "Problem 7 added." }).waitFor({ timeout: 5000 });
      const added = await rows.filter({ hasText: "Problem 7" }).innerText();
      check(/solve date unknown/.test(added), `[${t}] an older solve is listed without a made-up date (${added.replace(/\n/g, " ")})`);
      await shot(card, `due-answered-${t}`);

      // Somebody else signs in, in the same browser.
      await openRecent("seconduser");
      check((await rows.count()) === 0, `[${t}] a second account does not see the first one's list`);
      check(/Nothing here yet: a problem you solve comes back three days later/.test(await card.innerText()), `[${t}] an empty list says so in one sentence`);
      await shot(card, `due-empty-${t}`);

      // The options page button, run for real against the same storage.
      const opt = await ctx.newPage();
      await opt.addInitScript({ path: path.join(__dirname, "mock.js") });
      await opt.goto(`${base}/options.html`);
      await opt.locator("#clear").click();
      await opt.locator("#msg", { hasText: "revisit list kept" }).waitFor({ timeout: 5000 });
      const left = await opt.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("lca-mock-storage"))).sort().join());
      check(/lca2:revisit:mockuser/.test(left) && !/universe/.test(left), `[${t}] clear cache keeps the revisit list and drops the rest (${left})`);
      await opt.close();
      await openRecent();
      check((await titles()).sort().join() === "Problem 5,Problem 7", `[${t}] the first account's answers survive a cache clear`);

      // Export, then import into a browser that has its own list.
      await pg.locator("#lca-panel .lca-tab", { hasText: "Data" }).click();
      const [file] = await Promise.all([pg.waitForEvent("download"), pg.getByText("Export JSON").click()]);
      const saved = await file.path();
      const exported = JSON.parse(fs.readFileSync(saved, "utf8"));
      check(Object.keys(exported.revisit.p).sort().join() === "p-005,p-007,p-040,p-090", `[${t}] the JSON export holds the list (${Object.keys(exported.revisit.p)})`);
      check(errors.length === 0, `[${t}] the whole run has no page errors ${errors.join("|")}`);

      const other = await open(view, "ok");
      const importNote = other.pg.locator("#lca-panel .lca-import-note");
      await other.pg.locator("#lca-panel .lca-tab", { hasText: "Recent" }).click({ timeout: 25000 });
      await other.pg.locator("#lca-panel .lca-due-row", { hasText: "Problem 5" }).getByText("Still know it").click();
      await other.pg.locator("#lca-panel .lca-due-note", { hasText: "Problem 5 comes back" }).waitFor({ timeout: 5000 });
      await other.pg.locator("#lca-panel .lca-tab", { hasText: "Data" }).click();
      const pick = (name, text) => other.pg.locator("#lca-panel input[type=file]").setInputFiles({ name: name, mimeType: "application/json", buffer: Buffer.from(text) });
      await pick("someone.json", JSON.stringify(Object.assign({}, exported, { user: "someoneelse" })));
      await importNote.filter({ hasText: "belongs to someoneelse" }).waitFor({ timeout: 5000 });
      check(true, `[${t}] another account's file is refused`);
      await pick("mine.json", JSON.stringify(exported));
      await importNote.filter({ hasText: "Read 4 problems, 1 of them new to your list." }).waitFor({ timeout: 5000 });
      await other.pg.locator("#lca-panel .lca-tab", { hasText: "Recent" }).click();
      const afterImport = await other.pg.locator("#lca-panel .lca-due-row .lca-reco-title").allInnerTexts();
      check(afterImport.join() === "Problem 7", `[${t}] an import keeps this browser's answer and adds the file's (${afterImport})`);
      await other.ctx.close();
      await ctx.close();
    }

    // --- two tabs answer different problems at the same moment ---
    {
      const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height } });
      const tabsOpen = [await ctx.newPage(), await ctx.newPage()];
      for (const pg of tabsOpen) {
        await pg.goto(`${base}/u/mockuser/?s=ok`);
        await pg.locator("#lca-panel .lca-tab", { hasText: "Recent" }).click({ timeout: 25000 });
      }
      const say = (pg, title) => pg.locator("#lca-panel .lca-due-row", { hasText: title }).getByText("Still know it").click();
      await Promise.all([say(tabsOpen[0], "Problem 5"), say(tabsOpen[1], "Problem 40")]);
      for (const pg of tabsOpen) await pg.locator("#lca-panel .lca-due-note", { hasText: "comes back in 7 days" }).waitFor({ timeout: 5000 });
      await tabsOpen[0].reload();
      await tabsOpen[0].locator("#lca-panel .lca-tab", { hasText: "Recent" }).click({ timeout: 25000 });
      const left = await tabsOpen[0].locator("#lca-panel .lca-due-row .lca-reco-title").allInnerTexts();
      check(left.join() === "Problem 90", `[${t}] two tabs answering at once both count (${left})`);
      await ctx.close();
    }

    // --- a saved list that cannot be read ---
    {
      const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height } });
      const pg = await ctx.newPage();
      await pg.addInitScript(() => {
        if (!localStorage.getItem("lca-mock-storage")) localStorage.setItem("lca-mock-storage", JSON.stringify({ "lca2:revisit:mockuser": { v: "garbage", at: 1, exp: null } }));
      });
      await pg.goto(`${base}/u/mockuser/?s=ok`);
      await pg.locator("#lca-panel .lca-tab", { hasText: "Recent" }).click({ timeout: 25000 });
      check(/could not be read. It was set aside/.test(await panel(pg).innerText()), `[${t}] an unreadable list is admitted`);
      check((await pg.locator("#lca-panel .lca-due-row").count()) === 3, `[${t}] and a new one starts from the latest solves`);
      const kept = await pg.evaluate(() => JSON.parse(localStorage.getItem("lca-mock-storage"))["lca2:revisit:mockuser:unreadable"].v);
      check(kept === "garbage", `[${t}] and the old one is kept (${kept})`);
      await ctx.close();
    }

    // --- somebody else's profile has no list of yours on it ---
    {
      const { ctx, pg } = await open(view, "ok", "someoneelse");
      await pg.locator("#lca-panel .lca-card").first().waitFor({ timeout: 25000 });
      check(!/Due today/.test(await panel(pg).innerText()), `[${t}] another person's profile shows no Due today card`);
      await ctx.close();
    }
  }

  // --- a page with no usable column at all (moving between pages is tested in extension.cjs) ---
  {
    const { ctx, pg } = await open(VIEWS[0], "ok&col=none");
    await pg.locator("#lca-panel .lca-tab").first().waitFor({ timeout: 25000 });
    check(await pg.evaluate(() => document.getElementById("lca-panel").parentElement === document.body), "with no column the panel still shows, at the end of the page");
    await ctx.close();
  }

  await browser.close();
  server.close();
  console.log(`\n${failed.length === 0 ? "ALL PASS" : failed.length + " FAILED"}  ${passed} checks passed`);
  for (const f of failed) console.log("   -  " + f);
  process.exit(failed.length === 0 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  server.close();
  process.exit(1);
});
