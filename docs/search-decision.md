# Search is parked

v1 is zero client JavaScript. This note does not add search, a `<script>`, or a dependency. It records the contract change each shape would require. Nothing here is implemented; the user has to choose first.

The contract today, enforced by `tools/budgets.mjs` and `scripts/gate-f1.mjs`:

- `js_total_raw` and `js_total_gz` are 0 B. That counts `.js` files and every `<script>` block, including an empty one and `<script src>`.
- On a `file://` open the gate rejects a script, font, or image request, and any request that is not `file:`.
- Every route is static HTML. Internal links are relative and end in `index.html`, so a page works from disk, from `npx http-server dist`, and from `python -m http.server` started inside `dist/`. Unknown paths serve `404.html` only under `http-server`; Python serves its own 404 body. A host-specific search URL cannot be part of v1.

## (a) Progressive enhancement, `<noscript>`-safe, with a JS budget

One same-origin script filters entries that are already in the HTML. With scripting off, those links still work. `<noscript>` may add a sentence pointing at the index; it must not be the only copy of the list.

Contract change: the zero-JS ban becomes a budget. Proposed cap: one script, gzip ≤ 8 KB, nothing added to `package.json`, no third-party request. `budgets.mjs` would fail a second script or a byte over 8 KB instead of failing any script. The gate would allow exactly one same-origin script request on pages that include it, and would still fail fonts, images, and any other host. `file://` and `python -m http.server` stay valid because the script and the HTML are relative files.

Acceptance if this is approved:

- Scripting disabled: every framework, metric, and source is still a real link on its index page.
- Scripting on: typing a framework, metric, or source name shows that entry and no others.
- `node tools/budgets.mjs` fails a second `<script>` or a script over 8 KB gzip, and passes the one budgeted script.
- Gate: script requests are 1 on the search page and 0 elsewhere; no request leaves the origin; axe still runs with focus blurred.
- `file://` and `python -m http.server` still open every route, including search, with no query endpoint.

## (b) Prebuilt index, or a server page

A build-time HTML index — every name already a link — does not change the zero-JS, `file://`, or any-host gates. Those pages already exist: Frameworks, Metrics, and Sources. Find-in-page is the search.

A host that answers `?q=` is a different contract. `file://` cannot run it, and neither can `python -m http.server`. Those two gates would have to exempt search, or v1 would drop portability and document one required server. That is not acceptable while the site promises any static host.

## (c) Keep it parked

No script, no new dependency, no gate change. Readers use the three indexes and the browser's find.

## Recommendation

Stay with (c). (b) as static HTML is already shipped; a query server gives up `file://` and any-host. (a) is the only shape that adds real filtering without giving those up, and it is still a contract change — the 0 B JavaScript gate becomes an 8 KB budget — that needs an explicit go-ahead. Do not implement it in this tree.
