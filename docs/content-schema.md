# Content schema

The wiki is built from three JSON documents under `content/` (override with
`WIKI_CONTENT_DIR`), plus one committed excerpt per source under
`content/.sources/<source-id>.json`:

- `frameworks.json` — `{ "frameworks": Framework[] }`
- `metrics.json` — `{ "metrics": Metric[] }`
- `sources.json` — `{ "sources": Source[] }`

`tools/validate.mjs` is the schema gate (`rule1-schema`, `rule2-resolution`,
`rule2b-evidence-subset`, `rule2c-conflicts` … `rule6-tiers`).
`scripts/build.mjs` runs it before rendering, and `src/render.mjs` turns the
records into static HTML. Every field below is required unless marked
**optional**.

## Optional free-text note fields

Two optional fields let a researcher put their reasoning or a formula pointer
on the rendered page instead of in a handoff. Both are **absent by default**
(omit the key entirely); when no record carries them the built pages are
byte-identical to a build without them.

Validation (`rule1-schema`): when a note field is present it must be a non-empty
string of at most 600 characters. `null`, numbers, booleans, arrays, objects and
blank strings are rejected. Absent means the key is not in the JSON object.

Rendered markup: a present note renders as
`<p class="note"><strong>Evidence note:</strong> …</p>` or
`<p class="note"><strong>Formula note:</strong> …</p>`. When the field is absent
no note markup is emitted at all.

A capability flag that is boolean `false` (trajectory, llm_judge, human_eval)
or `agents: none` is not a verified claim. Its row shows `no` and
`<p class="muted">not advertised in official sources as of YYYY-MM-DD</p>`,
using that flag's evidence source `fetchedAt` (the day). It has no
blockquote, no context window, and no source link. The evidence note,
when present, stays once in the Capabilities section beside those rows.

Every other claim (model, licence, a truthy capability, a metric on the
framework page, a metric definition, a metric formula) renders
`<blockquote>` as `sources[id].quote` verbatim, escaping only `&`, `<` and
`>`. The ±200-character excerpt is not that quote. It is the secondary text
inside `<details class="context"><summary>Context</summary>…</details>` under
the blockquote. The Sources page still prints `quote` in its own blockquote
and does not print the window.

### `framework.evidence_note` (string, optional)

Sits alongside the framework's `evidence` triples. Use it when a capability
flag is `false` (or `agents` is `none`) but no official sentence states the
negative, so the cited quote is only indirect evidence. It renders in the
Capabilities section of that framework's page.

Example (framework object):

```json
{
  "id": "lighteval",
  "capabilities": { "agents": "none", "trajectory": false, "llm_judge": true, "human_eval": false },
  "evidence": {
    "capabilities.agents": "lighteval-agents",
    "capabilities.human_eval": "lighteval-agents"
  },
  "evidence_note": "agents=none and human_eval=false are indirect: the cited page ..."
}
```

### `metric.formula_note` (string, optional)

A pointer to where the metric's formula appears on the cited page, used when
the estimator cannot be quoted linearly (the pass@k case). It renders in the
metric page's Formula section, after the formula and its source quote. If the
metric has no `formula` (`null`) the note still renders in a Formula section of
its own.

Example (metric object):

```json
{
  "id": "pass-at-k",
  "formula": "pass@k = E_problems[ 1 − C(n − c, k) / C(n, k) ], ...",
  "formula_note": "The unbiased estimator is displayed in Figure 3 of the PDF.",
  "evidence": { "definition": "passk-chen-html-solved", "formula": "passk-chen-paper" }
}
```

### `source.formula_note` (string, optional)

The same pointer placed on a source record instead of the metric. It renders
under that source's quote on the Sources page, and in the Formula section of
any metric that cites this source as `evidence.formula`. If both the metric and
its formula source carry the identical note text, the metric page prints it
once.

Example (source object):

```json
{
  "id": "passk-chen-paper",
  "publisher": "arXiv — Chen et al. (OpenAI)",
  "title": "Evaluating Large Language Models Trained on Code, §2.1 Functional Correctness (arXiv:2107.03374v2, PDF)",
  "url": "https://arxiv.org/pdf/2107.03374",
  "accessed": "2026-12-28",
  "tier": "official-docs",
  "quote": "which pass unit tests, and calculate the unbiased estimator",
  "formula_note": "The unbiased estimator is displayed in Figure 3 ..."
}
```

## `framework.conflicts` (array, optional)

Makes "sources disagree" an explicit, validated field so the site never infers
a conflict from prose. A text match cannot tell the subject apart (AgentCore
Evaluations' third-party evaluators page says "open source" about DeepEval and
AutoEval, not about itself).

Absent by default (omit the key entirely); when no framework carries it the
built pages are byte-identical to a build without it. Shape:

```json
"conflicts": [
  {
    "field": "license",
    "source_ids": ["arize-phoenix-license", "arize-phoenix-open-source-claim"],
    "note": "The docs page calls Phoenix an open-source platform; the LICENSE file quotes Elastic License 2.0 (ELv2). The catalogue records Elastic-2.0."
  }
]
```

Example (framework object, abridged):

```json
{
  "id": "arize-phoenix",
  "license": "Elastic-2.0",
  "source_ids": ["arize-phoenix-license", "arize-phoenix-open-source-claim"],
  "evidence": { "license": "arize-phoenix-license" },
  "conflicts": [
    {
      "field": "license",
      "source_ids": ["arize-phoenix-license", "arize-phoenix-open-source-claim"],
      "note": "The docs page calls Phoenix an open-source platform; the LICENSE file quotes Elastic License 2.0 (ELv2). The catalogue records Elastic-2.0."
    }
  ]
}
```

Validation (`rule2c-conflicts`; every error names the framework id, the entry
index `conflicts[i]` and the offending value):

- `conflicts` is absent, or a non-empty array. `null`, a non-array and `[]` are
  rejected.
- Each entry is an object with exactly the keys `field`, `source_ids`, `note`;
  unknown keys and missing keys are rejected.
- `field`: non-empty string of at most 80 chars; a dotted path into the
  framework record that must resolve — intermediate segments must be objects
  and the final key must exist (its value may be `null`). The same `field`
  twice in one framework is rejected.
- `source_ids`: array of at least 2 unique non-empty strings; every id must be
  listed in the framework's `source_ids` (same semantics as
  `rule2b-evidence-subset`) and the referenced source's `tier` must be in
  `OFFICIAL_TIERS`.
- `OFFICIAL_TIERS` = `official-docs`, `official-repo`, `official-blog`.
  At a437bfa, `disagreement()` in `src/render.mjs` treated a tier as official
  when `tier.startsWith("official-")` and kept no explicit list, so this set
  is derived from the rule 1 tier enum and mirrored as `OFFICIAL_TIERS` in
  `tools/validate.mjs`. That heuristic is deleted; nothing renders from it.
- `note`: non-empty string of at most 600 chars.

Rendered as one 'Sources disagree' aside per entry in the framework's Capabilities section: the note, then one link per source id. Nothing fires from prose. The aside comes only from `conflicts`.

## Records at a glance

### Source

| Field | Type | Notes |
|---|---|---|
| `id` | kebab slug | unique |
| `publisher`, `title` | non-empty string | |
| `url` | https URL | unique on `(normaliseUrl(url), normaliseQuote(quote))` |
| `accessed` | `YYYY-MM-DD` | not in the future |
| `tier` | `official-docs` \| `official-repo` \| `official-blog` \| `third-party` | evidence must point at `official-*` |
| `quote` | non-empty string | ≤ 300 chars, must appear in the committed excerpt |
| `formula_note` | string, optional | ≤ 600 chars |

### Framework

| Field | Type | Notes |
|---|---|---|
| `id` | kebab slug | unique |
| `name`, `org`, `summary` | non-empty string | `summary` ≤ 240 chars |
| `kind` | `eval-framework` \| `benchmark-harness` \| `observability` \| `judge-service` | |
| `website`, `repo` | https URL or `null` | |
| `license` | string or `null` | |
| `model` | `open-source` \| `open-core` \| `commercial` | |
| `languages` | array of `Python` \| `TypeScript/JavaScript` \| `Go` \| `Rust` \| `Other` | |
| `capabilities` | `{ agents, trajectory, llm_judge, human_eval }` | `agents` is `native` \| `partial` \| `none`; the rest boolean |
| `metric_ids` | string[] | resolves to metrics; symmetric with `metric.framework_ids` |
| `metric_evidence` | `{ <metric_id>: <source_id> }` | keyed exactly by `metric_ids` |
| `strengths`, `limitations` | string[] | ≥ 1 each |
| `source_ids` | string[] | ≥ 1; must include every evidence and metric_evidence source id |
| `evidence` | `{ license, model, capabilities.agents, capabilities.trajectory, capabilities.llm_judge, capabilities.human_eval }` | each a source id |
| `evidence_note` | string, optional | ≤ 600 chars |
| `conflicts` | array, optional | `[{ field, source_ids, note }]`; see `framework.conflicts` above; `rule2c-conflicts` |
| `last_verified` | `YYYY-MM-DD` | not in the future |

A framework page's "sources disagree" aside comes from the explicit `conflicts`
field (above), never from prose.

### Metric

| Field | Type | Notes |
|---|---|---|
| `id` | kebab slug | unique |
| `name`, `definition`, `measures` | non-empty string | `definition` ≤ 400, `measures` ≤ 240 chars |
| `aliases`, `when_to_use`, `pitfalls` | string[] | ≥ 1 each for `when_to_use` and `pitfalls` |
| `category` | `outcome` \| `process` \| `judge-quality` \| `efficiency` \| `safety` | |
| `formula` | string or `null` | `evidence.formula` present iff `formula` is non-`null` |
| `formula_note` | string, optional | ≤ 600 chars |
| `framework_ids` | string[] | ≥ 1; symmetric with `framework.metric_ids` |
| `source_ids` | string[] | ≥ 1; must include every evidence source id |
| `evidence` | `{ definition, formula? }` | source ids |
| `last_verified` | `YYYY-MM-DD` | not in the future |

### Excerpt (`content/.sources/<id>.json`)

`url` (matches the source after `normaliseUrl`), `fetchedAt` (`YYYY-MM-DD`, not
in the future), `rendering` (`html` | `pdf` | `script-payload` |
`discourse-md`), `status` (must be `200`), `excerpt` (non-empty string
containing the source's normalised quote). Regenerate with
`npm run fetch:sources`; check read-only with `npm run verify:sources`.

## Perspectives (optional)

`content/perspectives.json` — `{ "perspectives": Perspective[] }` — holds editorial
pages rendered under `perspectives/<id>/index.html`, linked from the site nav
only when the file exists and is non-empty. The validator does not cover them;
`src/render.mjs` fails the build on an invalid id or a link to an unknown
framework/metric.

Each perspective is `{ id, title, summary, updated?, sections }`. `id` is a
kebab slug; `updated` is an optional date string. A section is
`{ heading?, paragraphs?, bullets?, table? }`; a table is `{ head: string[],
rows: string[][] }`. Text cells may link into the catalogue with
`[Label](metric:<metric-id>)` or `[Label](fw:<framework-id>)`; every other
character is rendered as plain text. A perspective page carries no source
blockquote and is labelled editorial, so it never counts toward the blockquote
sweep.

## Rendered-check standard

1. A reader opens the cited source and presses Ctrl-F with no clicks; cite dedicated pages, never tabbed landing pages.
2. Cut quotes to contiguous plain-text clauses — window.find cannot cross inline <code> boundaries.
3. PDF sources have no DOM in the Chrome PDF plugin: their excerpts are pdftotext-verified only and the Sources page labels them so.
4. Run an exhaustive window.find sweep over every html excerpt before any freeze.
