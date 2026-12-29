# Search decision

Search is implemented as (a): a static search page whose entries are already in
the HTML, filtered by one same-origin script. The user approved the contract
change on 2026-12-29; (b) and (c) remain recorded below for reference.

## Shipped shape (a): progressive enhancement with a JS budget

`search/index.html` renders every framework, metric, and source as a real link
(sources link to `../sources/index.html#src-<id>`). `assets/search.js` — one
same-origin script, no dependency, no third-party request — filters that list:
typing a full entry name shows that name and no others; a partial query shows
every name containing it; clearing the field restores all entries. Matching is
case-insensitive on the link text, whitespace collapsed.

The contract today, enforced by `tools/budgets.mjs`, `scripts/links.mjs`, and
`scripts/gate-f1.mjs`:

- `js_total_gz` is capped at 8 KB (8192 B) and at most one script is allowed —
  one `.js` file with its `<script src>` tag, or one inline `<script>` block.
  A second script or a byte over 8 KB fails `tools/budgets.mjs`.
- Only `search/index.html` carries the script; every other page carries none.
  `scripts/links.mjs` and the build fail a script anywhere else, an inline
  script body, an `on*` handler, or more than one script tag on the search page.
- On a `file://` open the gate allows exactly one script request on the search
  page (that `assets/search.js` file) and zero elsewhere, and still rejects
  fonts, images, and any request that is not `file:`. axe still runs with focus
  blurred.
- Every route is static HTML. Internal links are relative and end in
  `index.html`, so a page works from disk, from `npx http-server dist`, and
  from `python -m http.server` started inside `dist/`. `?q=` on the search page
  is ignored by those static hosts — the script reads it when present, the
  full list still ships. Unknown paths serve `404.html` only under
  `http-server`; Python serves its own 404 body.

Acceptance checks:

- Scripting disabled: every framework, metric, and source is still a real link
  on the search page (gate opens it with `javaScriptEnabled: false` and checks
  the count and that no href is absolute or hidden).
- Scripting on: typing a framework, metric, or source name shows that entry
  and no others (gate types a framework name and asserts every visible label is
  that exact name, non-matching entries are hidden, and clearing restores all).
- `node tools/budgets.mjs` fails a second script or a script over 8 KB gzip,
  and passes the one budgeted script.
- Gate: script requests are 1 on the search page and 0 elsewhere; no request
  leaves the origin; axe still runs with focus blurred.
- `file://` and `python -m http.server` still open every route, including
  search, with no query endpoint.

## (b) Prebuilt index, or a server page

A build-time HTML index — every name already a link — does not change the
zero-JS or any-host gates. The search page is that index. A host that answers
`?q=` is a different contract: `file://` and `python -m http.server` cannot run
it, so it would drop portability and require one documented server.

## (c) Keep it parked

No script, no new dependency, no gate change. Readers use the three indexes and
the browser's find. This was the v1 recommendation before search was approved.
