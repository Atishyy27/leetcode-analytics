# LeetCode Rating Analytics

A free Chrome extension that shows the contest rating of LeetCode problems, finds
your weak topics, and brings solved problems back for revision with spaced
repetition. It works on your profile, on problem pages and in the problem list.

[Add to Chrome](https://chromewebstore.google.com/detail/leetcode-analytics/pcgnpclciloahjpjhhmjbalpcdmlkpba)
(also works in Brave, Edge and other Chromium browsers)

LeetCode tells you a problem is "Medium". The community rating dataset knows it
was Q3 of weekly contest 106 and came out at 1711. This puts that number where
you are already looking.

## Common questions

**How do I see the rating of a LeetCode problem?** Install the extension and open
the problem. The rating, the contest and the slot (Q1 to Q4) are next to the
difficulty. Only problems from rated contests have one.

**How do I know what rating of LeetCode problems I can solve?** Open your own
profile. The Overview tab shows what share of each rating band you have solved,
and where that drops below half.

**How do I find my weak topics on LeetCode?** The Topics tab compares every topic
with your own overall level, by rating.

**How do I revise LeetCode problems so I do not forget them?** Solved problems come
back after 3, 7, 21, 60 and 150 days, at most five a day. If you had to look one
up, it starts again at 3.

**Does it predict my rating after a contest?** No. It shows how hard problems were,
not how your contest rating will change.

**Is it free, and what happens to my data?** It is free and open source. Your
LeetCode data stays in your browser.

Version 2 is a rewrite. What it does that v1 did not, and why, is below.

## What you get

**On your profile.** Coverage by rating band, which is the chart the whole
thing exists for: not how many problems you solved in each band, but what
share of the problems that exist in each band you have done. A raw count peaks
in the middle for everyone, because LeetCode has far more 1500s than 2500s.
Dividing by what is available leaves the actual shape of one person's ability,
and the point where that curve crosses 50% is a defensible answer to "what
rating am I".

Also: a topic by rating-band grid, the topics you are behind on measured
against your own coverage rather than against other people, contest slot
coverage (Q1 through Q4, which separates "my topics are weak" from "I never
finish a contest"), your recent solves plotted against time, a short list of
problems due for another look, your contest rating next to your practice
level, and CSV or JSON export.

**Due today.** A problem you solve comes back after 3 days. Say "Still know it"
and it comes back after 7, then 21, 60 and 150. Say "Had to look it up" and it
starts again at 3. At most five a day, most overdue first, and leaving one
alone changes nothing. The gaps grow the way
[SM-2](https://super-memory.org/english/ol/sm2.htm) grows them; the exact
numbers are a choice. New solves come from the twenty latest that LeetCode
returns with a date. Older solves have no date, so they are only added when you
add them. The list stays in this browser, one per account, survives "Clear
cached data", and travels in the JSON export.

**On a problem page.** A chip next to the difficulty: rating, contest, slot,
and whether that sits above or below your own level. After an accepted
solution, one question: did you solve it yourself, or look it up? The answer
puts the problem on your revisit list for 7 or 3 days from now.

**On the toolbar icon.** The number of problems due today. Click it for the
list and one new problem to try.

**In the problem list.** The rating inline on every row, colour-banded.

## What it costs you

Your LeetCode data stays in your browser. The extension has no server, no
analytics and no account. If you remove it, Chrome opens a page on atishay.tech
that asks why. Its address carries the version number and nothing about you.
That page counts visits and the reason you tap.

A default install declares exactly one permission, `storage`. The rating
dataset ships inside the extension, so a fresh install makes **zero**
third-party requests. The only calls it ever makes are to leetcode.com's own
GraphQL endpoint, signed in as you, from a leetcode.com page, which is the
same call the site makes to draw its own problem list.

There is one optional extra: refreshing the rating dataset from GitHub weekly.
It is off, it asks for the host permission from the options page and never at
install, and the permission is re-checked on every single call so revoking it
at `chrome://extensions` stops the traffic immediately.

## Install

1. `chrome://extensions` (or `brave://extensions`)
2. Developer mode on
3. Load unpacked, select this folder
4. Open any LeetCode page

After changing code: reload with the circular arrow on the extension card,
then refresh the LeetCode tab.

## Develop

```
node test/run.cjs        all test suites
node tools/check.cjs     the build check, run before loading
node tools/build-data.cjs path/to/ratings.txt   refresh the bundled dataset
```

`tools/check.cjs` exists because of v1. Its manifest listed
`libs/chart.min.js` and the file on disk was `libs/chart.umd.min.js`, so
Chrome refused to load the extension and the repo as committed did not run at
all. The check verifies every file the manifest names exists, that every
module in `src/` is actually loaded by the manifest, that the permission list
has not grown, that the shipped dataset holds the rows it claims, and that no
CSS rule is unnamespaced enough to restyle leetcode.com itself.

## What changed from v1, and why

**It loads.** See above.

**The cookie plumbing is gone, and the `cookies` permission with it.** v1
asked the service worker for `LEETCODE_SESSION` and `csrftoken`, then set a
`Cookie` header on fetch. `Cookie` is a forbidden header name: the browser
strips it silently. The requests worked anyway, because `credentials:
"include"` on a same-origin request already sends the real cookies. So the
entire pipeline, and the scariest permission in the manifest, did nothing.

**It no longer fires 74 simultaneous requests.** v1 paginated the whole
problem set 50 at a time inside one `Promise.all`. On a 3,700 problem set that
is about 74 concurrent POSTs to an endpoint that rate limits, and the first
429 threw a `TypeError` because the response was read without a check. v2 uses
pages of 100, three at a time, with exponential backoff, `Retry-After`
support, and a shape check on every response.

**It caches.** v1 re-downloaded the dataset and re-walked the API on every
single profile view. v2 syncs once, keeps the result for 12 hours, and after
that your own profile costs two small requests: who is signed in, and your
latest solves.

**A failed request is never shown as an empty answer.** Every request to
LeetCode has a clock on it, and when one fails the panel says what could not be
read and offers a Retry. It does not claim you have no contest record.

**Moving around LeetCode without a reload works.** Chrome keeps an extension's
scripts apart from the page's, so wrapping `history.pushState` hears nothing.
One timer reads the address twice a second instead.

**Public profiles are honest.** v1 fetched tags one problem at a time, up to
500 round trips, for data identical for every user on earth. It also claimed
"public profile mode" based on a condition that was almost never true. LeetCode
only returns another account's 20 most recent accepted submissions, so v2 says
exactly that and shows only what it can actually compute.

**Chart.js is gone.** 200K of UMD bundle loaded into every leetcode.com page,
including the problem editor, to draw two charts. v2 draws SVG by hand: no
dependency, themes for free because inline SVG inherits CSS custom properties,
and chart code that is a pure string function and therefore testable.

**It follows your theme.** v1 hardcoded a dark palette and painted a dark card
into the middle of LeetCode's light mode.

**Histograms have no holes.** v1 built its bands from the brackets that
happened to be present, so a band you have never solved vanished and the two
either side were drawn adjacent. A cliff looked like a smooth slope.

**`/problemset/all/` is no longer a user called "all".** v1 took the last path
segment as a username and excluded six reserved words.

## Data

Problem ratings come from
[zerotrac/leetcode_problem_rating](https://github.com/zerotrac/leetcode_problem_rating),
which fits a rating to each contest problem from contest results. Only
problems that appeared in a rated contest have one: about 2,600 of LeetCode's
4,124 (counted 25 Nov 2026). Everything else is counted and reported separately, never folded in
silently.

The bundled snapshot date is printed on the panel.
