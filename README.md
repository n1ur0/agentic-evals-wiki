serve it: npx http-server dist

Open `dist/index.html` from disk (`file://`). The page is styled by the linked stylesheet, and every internal link is a relative path ending in `index.html`, so it resolves without a server.

`python3 -m http.server`, started inside `dist/`, returns 200 for deep links and its own 404 body (`Error code: 404`, `File not found`) for unknown paths — not `404.html`. Unknown paths serve `404.html` only under `npx http-server dist`.

The build reads `WIKI_CONTENT_DIR` (default `content`) and writes one directory of static HTML per route. Fixture: `WIKI_CONTENT_DIR=src/fixtures/content npm run build`. `vite preview` is not a gate.
