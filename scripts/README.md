# Gates

Run against the current `dist/` (this does not build):

```
node scripts/gate-f1.mjs
```

Evidence is written to `qa/f1/` (gitignored). Exit 0 prints `GATE OK`.

The judge-service kind page is empty in the fixture ("0 entries" and a link reading "All frameworks") and populated in the shipped catalogue (at least two entries, including `microsoft-foundry` and `bedrock-agentcore-evaluations`, and no "0 entries" claim). The gate accepts either shape.

## Focus before axe

`a.skip` sits off-screen (`transform: translateY(-200%)`) until `:focus`, when it covers the header brand. axe-core then reports a `color-contrast` incomplete on `.home-mark` ("overlapped by another element") even though that link's own contrast is fine. ROOT2 focused `a.skip` — `document.querySelector('main a, a')` matches it, because the skip link is the first `<a>` — before `axe.run`, and recorded 93 of those incompletes.

`scripts/gate-f1.mjs` blurs `document.activeElement` when it is not `body` or `html`, in the same `page.evaluate` as `axe.run`. The run fails if axe still sees any other focused element. A regression on `frameworks/deepeval/index.html` at 1280 focuses `a.skip` on purpose and asserts the color-contrast incomplete count goes unfocused → focused (baseline + 1) → blurred (back to baseline). The suite's count for that same page must equal the unfocused baseline, and no result may include a `.home-mark` overlap incomplete. The three counts are in `qa/f1/focus-regression.json`.

The focus-ring sample still calls `focus()` on `main a:not(.skip)` after axe, then blurs. That sample is not the skip link.

## Pseudo-element contrast

axe-core does not measure text on pseudo-elements. Decision: check it here with `getComputedStyle`, not with a new dependency and not with an axe rule.

Measured, on the route-type pages at 1280 (the same pass as the other computed contrast rows):

- `::before` and `::after` whose computed `content` is a single quoted string and which are visible (`display`, `visibility`, `opacity`)
- the pseudo's `color` against its own opaque background, otherwise the same ancestor background used for element text
- bar 4.5:1
- the only generated text in `src/styles.css` is `summary::before` (`+` when closed; en dash when `details[open]`), color `--ink`

Not measured, on purpose:

- `::marker`, `::first-line`, `::first-letter`, `::selection`, `::placeholder`, `::-webkit-details-marker`
- `content` that is `attr()`, `counter()`, `url()`, or more than one value
- the `details[open]` glyph, unless that `details` is already open (it uses the same `--ink` token as the closed `+`)
- glyphs painted as a background image, border, or shadow
- pseudo-elements on pages that are not in the route-type sample

Rows are stored in `qa/f1/contrast.json` under names starting with `pseudo `.

## Search page

`search/index.html` carries the one budgeted script (`assets/search.js`); every
other route carries none. The gate allows exactly one `script` request on the
search page (resolved to `dist/assets/search.js`) and zero elsewhere, rejects
any non-`file:` request, and still runs axe with focus blurred. Before the
passes it types a framework name into `#search-q` and asserts every visible
label is that exact name, non-matching entries are hidden, and clearing the
field restores every entry; with `javaScriptEnabled: false` it asserts every
framework, metric, and source is still a relative link. Results are written to
`qa/f1/search.json`. `http-server` and `python -m http.server` must also serve
`search/index.html` with 200 and ignore `?q=` (the full list still ships).

## Conflict pages

The expected set is derived at gate time from `frameworks.json` in `WIKI_CONTENT_DIR` (default `content/`), the same directory the build reads. A framework is a conflict page when `conflictEntries` in `src/render.mjs` returns at least one entry: `conflicts` is a non-empty array, and entries whose `field` is `id`, `source_ids`, or `conflicts` are ignored and do not count. The gate expects `class="conflict"` on exactly `frameworks/<id>/index.html` for those ids, one `<aside>` per remaining entry, and no other page. An empty set (no framework carries a renderable entry) and a one-page set both pass. The line `conflict pages [...]` is printed before the axe run.

## Blockquote sweep

Before axe, the gate compares every framework-page and metric-page claim blockquote to the content quote. Framework order is model, licence when set, truthy capabilities (`agents: none` is an absence, same as boolean `false`), then metrics sorted by id. Metric order is the definition, then the formula when `formula` is set. Boolean `false` flags and `agents: none` are not claims: the page says `not advertised in official sources as of YYYY-MM-DD` and has no blockquote. The line is:

```
blockquote sweep N/N metrics M/M mid-word 0 chrome 0 not-advertised F/F
```

`N` is framework claim rows plus metric claim rows. `M` is the metric-page part of that sweep. `F` counts boolean `false` flags and `agents: none`. A mismatch, a blockquote outside a `class="claim"` row, a mid-word edge (the quote does not start on a word or end on a word or sentence), or a chrome marker inside a blockquote fails the gate. The edge check is conservative: a real quote ending in `,` or `[1]`, or starting `e.g.` / `e-mail`, is a false red, never a false green. Chrome markers are the excerpt-chrome phrases plus `Raw Copy raw file`, `renovate.json` and `uv.lock`. The same line is printed again under `GATE OK`.
