# tools/

Hermetic tooling for the Agentic Evals Wiki. Nothing here touches the network
except `fetch-sources.mjs` / `verify-sources.mjs` (both opt-in, run explicitly).

| File | Purpose |
| --- | --- |
| `validate.mjs` | Offline content gate over `$WIKI_CONTENT_DIR` (rules 1–6). Exit 0 prints counts, exit 1 prints every failure as `<kind> <id>: <rule>: <detail>`. |
| `normalise.mjs` | URL / quote normalisation shared by the validator and the excerpt fetcher. |
| `sources-core.mjs` | Source fetch + excerpt extraction (HTML, PDF, discourse-md, script-payload, deterministic priority order `html → pdf → discourse-md → script-payload`; a GitHub blob payload match records `script-payload` with `variant: "blob-json-only"` only when the page has no rendered lines, else `variant: "blob-rendered-span-split"`, and cuts the excerpt window from the payload's `rawLines` segment). |
| `fetch-sources.mjs`, `verify-sources.mjs` | Write / read-only verify `content/.sources/<id>.json`. `fetch-sources` is idempotent: an excerpt with the same url/rendering/variant/text and quote is left byte-identical (`fetchedAt` preserved); the report is `written N / unchanged M / kept-old K`. |
| `budgets.mjs` | CSS / JS / font size budgets over `dist/`: at most one script and `js_total_gz <= 8 KB` (8192 B), fonts 0 B, CSS gzip <= 100 KB. |
| `version.mjs` | `toolsVersion()` — sha256 over every `tools/*.mjs` (sorted, BOM-stripped, CRLF→LF). |
| `fixtures/` | Content fixtures for the validator tests: `valid` plus one negative per rule. |

Run `npm run test:tools` (which is `node --test tools/`) after any change here.

## Validator rules

- **rule 2d — `rule2d-evidence-note`**: a framework that carries any `false`
  capability flag — `capabilities.agents === "none"`, or
  `capabilities.trajectory` / `capabilities.llm_judge` /
  `capabilities.human_eval` `=== false` — **must** carry a top-level
  non-empty `evidence_note` string (the ≤ 600-char cap, type and
  non-emptiness are enforced by rule 1 under `framework.evidence_note`).
  `capabilities.agents: "partial"` does **not** trigger the rule, and a
  framework whose flags are all truthy needs no note. Flags are named in
  canonical order (`agents=none`, `trajectory`, `llm_judge`, `human_eval`):

  ```
  framework tau-bench: rule2d-evidence-note: false flag(s) trajectory, llm_judge, human_eval require evidence_note
  ```

  Fixtures: `tools/fixtures/evidence-note-missing` (exits 1),
  `tools/fixtures/evidence-note-present` (exits 0);
  `tools/schema-evidence-note.test.mjs` covers the rest.
