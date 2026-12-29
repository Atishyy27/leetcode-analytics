// The Chrome Web Store photos, 1280x800, taken from the real extension.
//   node test/e2e/store-shots.cjs [out folder]        CI only, needs playwright
//
// The account is a made-up one with a believable spread of solves, and every
// photo says so. The ratings, titles and contests are the shipped ones.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ROOT = path.join(__dirname, "..", "..");
const OUT = path.resolve(process.argv[2] || "store");
const SITE = "https://leetcode.com";

const rated = fs.readFileSync(path.join(ROOT, "data", "ratings.tsv"), "utf8").split("\n")
  .filter((l) => l && !l.startsWith("#") && !l.startsWith("slug\t")).map((l) => l.split("\t"))
  .map((f) => ({ slug: f[0], rating: Number(f[1]), id: Number(f[2]), contest: f[3], index: f[4], title: f[5] }));

// The same "random" number for the same problem every time, so a retake looks the same.
const dice = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); return ((h ^ (h >>> 15)) >>> 0) / 4294967296; };
const WORDS = [["Tree", /tree|node|ancestor/i], ["Graph", /graph|path|network|city|cities|edge|island/i], ["String", /string|word|palindrom|substring|letter|vowel|character/i], ["Matrix", /matrix|grid|cell/i], ["Dynamic Programming", /ways|maximum score|cost|subsequence|partition/i], ["Greedy", /minimum (operations|moves|number)|maximize|minimize/i], ["Binary Search", /k-th|kth|smallest|speed|capacity/i], ["Bit Manipulation", /xor|bit|binary/i], ["Math", /number|digit|sum|divisor|prime|count/i]];
const tags = (p) => { const t = WORDS.filter(([, r]) => r.test(p.title)).map(([n]) => n).slice(0, 2); return ["Array", ...t]; };
const WEAK = { Graph: 0.35, "Dynamic Programming": 0.45, "Bit Manipulation": 0.6 };
const solved = (p) => {
  const chance = 0.62 / (1 + Math.exp((p.rating - 1680) / 130));
  const held = Math.min(1, ...tags(p).map((t) => WEAK[t] ?? 1));
  return dice(p.slug) < chance * held;
};
const done = rated.filter(solved);
const now = Math.floor(Date.now() / 1000);
const recent = done.filter((p) => p.rating > 1400).sort((a, b) => dice("r" + a.slug) - dice("r" + b.slug)).slice(0, 20);

function answer(b) {
  const v = b.variables || {};
  if (b.operationName === "globalData") return { userStatus: { username: "sample", isSignedIn: true } };
  if (b.operationName === "problemsetQuestionList") {
    const all = rated.map((p) => ({ titleSlug: p.slug, title: p.title, difficulty: p.rating < 1400 ? "Easy" : p.rating < 2100 ? "Medium" : "Hard", status: solved(p) ? "ac" : null, isPaidOnly: false, acRate: 30 + 40 * dice("a" + p.slug), topicTags: tags(p).map((n) => ({ slug: n.toLowerCase().replace(/ /g, "-"), name: n })) }));
    return { problemsetQuestionList: { total: all.length, questions: all.slice(v.skip, v.skip + v.limit) } };
  }
  if (b.operationName === "recentAcSubmissions") return { recentAcSubmissionList: recent.map((p, i) => ({ id: String(i), title: p.title, titleSlug: p.slug, timestamp: String(now - 7200 - i * 61000) })) };
  if (b.operationName === "userContestRankingInfo") return { userContestRanking: { attendedContestsCount: 38, rating: 1742.6, globalRanking: 61240, totalParticipants: 780000, topPercentage: 8.4, badge: null } };
  return {};
}

const LIST = rated.filter((p) => p.rating > 1300 && p.rating < 2300).sort((a, b) => dice("l" + a.slug) - dice("l" + b.slug)).slice(0, 6);
const ONE = rated.find((p) => p.slug === "find-minimum-diameter-after-merging-two-trees") || rated.find((p) => p.rating > 1850 && p.index === "Q3");
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const level = (r) => (r < 1400 ? ["Easy", "#1a9f86"] : r < 2100 ? ["Medium", "#c98500"] : ["Hard", "#d9363e"]);
const page = (dark, head, body) => `<!doctype html><html class="${dark ? "dark" : ""}"><head><meta charset="utf-8"><title>photo</title><style>
*{box-sizing:border-box} body{margin:0;width:1280px;height:800px;overflow:hidden;font-family:"Liberation Sans",Arial,sans-serif;background:${dark ? "#101011" : "#eceef1"};color:${dark ? "#f2f3f5" : "#17181a"}}
.cap{height:132px;padding:34px 60px 0}.cap h1{margin:0;font-size:42px;line-height:1.1;letter-spacing:-.02em}
.note{position:fixed;right:60px;bottom:14px;font-size:14px;color:${dark ? "#a8abb2" : "#5d626b"};background:${dark ? "#101011" : "#eceef1"};padding:4px 8px;z-index:9}
.stage{padding:0 60px}.sheet{background:${dark ? "#1f1f21" : "#fff"};border-radius:12px;padding:44px 52px;font-size:22px}
.row{display:flex;align-items:center;gap:18px;padding:17px 4px;border-top:1px solid ${dark ? "#38383b" : "#e3e6ea"}}.row:first-child{border-top:0}.row a{color:inherit;text-decoration:none;flex:1}
</style></head><body><div class="cap"><h1>${head}</h1></div><div class="stage">${body}</div><div class="note">Sample account</div></body></html>`;
const PROFILE = '<div class="column lc-lg:max-w-[1160px]" style="width:1160px"></div>';
const SHOTS = [
  { file: "1-coverage", dark: false, url: "/u/sample/", tab: "overview", head: "See which ratings you have really covered" },
  { file: "2-topics", dark: true, url: "/u/sample/", tab: "topics", head: "Find the topics you are behind on" },
  { file: "3-revisit", dark: false, url: "/u/sample/", tab: "recent", head: "Revisit a problem before you forget it" },
  { file: "4-problem", dark: true, url: `/problems/${ONE.slug}/`, head: "Every problem shows its real rating",
    body: `<div class="sheet" style="padding:110px 64px"><h2 style="margin:0 0 44px;font-size:50px;line-height:1.15">${esc(`${ONE.id}. ${ONE.title}`)}</h2><div class="head" style="display:flex;align-items:center;gap:12px;font-size:20px;zoom:1.9"><div class="pill" style="color:${level(ONE.rating)[1]};font-size:14px">${level(ONE.rating)[0]}</div></div></div>`, wait: "#lca-chip" },
  { file: "5-list", dark: false, url: "/problemset/", head: "Ratings on the whole problem list",
    body: `<div class="sheet" style="zoom:1.35;padding:20px 36px">${LIST.map((p) => `<div class="row"><a class="row-link" href="/problems/${p.slug}/">${esc(`${p.id}. ${p.title}`)}</a><span style="color:${level(p.rating)[1]};width:90px">${level(p.rating)[0]}</span></div>`).join("")}</div>`, wait: ".lca-inline-rating" },
];

(async () => {
  const { chromium } = require("playwright");
  fs.mkdirSync(OUT, { recursive: true });
  let bad = 0;
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "lca-photo-")), {
    channel: "chromium", headless: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`],
  });
  let now_ = SHOTS[0];
  await ctx.route(SITE + "/**", (route) => {
    const q = route.request();
    if (new URL(q.url()).pathname.startsWith("/graphql")) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ data: answer(q.postDataJSON()) }) });
    if (q.resourceType() === "document") return route.fulfill({ contentType: "text/html", body: page(now_.dark, now_.head, now_.body || PROFILE) });
    return route.fulfill({ status: 404, body: "" });
  });
  const pg = await ctx.newPage();
  for (const s of SHOTS) {
    now_ = s;
    await pg.goto(SITE + s.url);
    const ok = await pg.locator(s.wait || "#lca-panel .lca-tab").first().waitFor({ timeout: 30000 }).then(() => true, () => false);
    if (s.tab) await pg.locator("#lca-panel .lca-tab", { hasText: { overview: "Overview", topics: "Topics", next: "Next up", recent: "Recent" }[s.tab] }).click().catch(() => {});
    await pg.waitForTimeout(700);
    await pg.screenshot({ path: path.join(OUT, s.file + ".png") });
    console.log((ok ? "PASS  " : "FAIL  ") + s.file);
    if (!ok) bad++;
  }
  console.log(`sample: ${done.length} of ${rated.length} solved`);
  await ctx.close();
  process.exit(bad ? 1 : 0);
})();
