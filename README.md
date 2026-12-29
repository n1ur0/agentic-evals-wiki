serve it: npx http-server dist

Deployed: https://n1ur0.github.io/agentic-evals-wiki/ (from 4fe3cf9, GitHub Pages, 2026-12-28)

Open `dist/index.html` from disk (`file://`). The page is styled by the linked stylesheet, and every internal link is a relative path ending in `index.html`, so it resolves without a server.

`python3 -m http.server`, started inside `dist/`, returns 200 for deep links and its own 404 body (`Error code: 404`, `File not found`) for unknown paths — not `404.html`. Unknown paths serve `404.html` only under `npx http-server dist`.

The build reads `WIKI_CONTENT_DIR` (default `content`) and writes one directory of static HTML per route. Fixture: `WIKI_CONTENT_DIR=src/fixtures/content npm run build`. `vite preview` is not a gate.

## Search

`search/index.html` lists every framework, metric, and source as a real link. One same-origin script (`assets/search.js`, copied from `src/search.js` by the build) filters the list in place; with scripting off every link still works. `tools/budgets.mjs` allows one script under 8 KB gzip; `docs/search-decision.md` records the contract.

## Content schema

The dataset lives in `content/` (`frameworks.json`, `metrics.json`, `sources.json`, with fetched excerpts in `content/.sources/`), plus optional editorial pages in `content/perspectives.json`. The full data model, including the optional `evidence_note` (framework) and `formula_note` (metric or source) fields, is documented in [`docs/content-schema.md`](docs/content-schema.md). The "sources disagree" aside is the framework's `conflicts` field, not a prose detector: each entry renders one aside (the note, then a link to each cited source), and a framework with no entries renders none.

## Commit identity

Each worker commits as its own profile. The repo-local `user.name` / `user.email` is the orchestrator's and is not for worker commits. Before committing, set a per-worker identity:

```
git config user.name <profile>
git config user.email <profile>@local
```

Or pass it for one commit: `git -c user.name=<profile> -c user.email=<profile>@local commit`. Do not rewrite history to fix an old author; add a `Co-authored-by: <profile> <profile>@local` trailer on later commits instead.
