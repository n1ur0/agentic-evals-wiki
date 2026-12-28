# Content schema

The wiki is built from three JSON documents under `content/` (override with
`WIKI_CONTENT_DIR`), plus one committed excerpt per source under
`content/.sources/<source-id>.json`:

- `frameworks.json` — `{ "frameworks": Framework[] }`
- `metrics.json` — `{ "metrics": Metric[] }`
- `sources.json` — `{ "sources": Source[] }`

`tools/validate.mjs` is the schema gate (`rule1-schema` … `rule6-tiers`).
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
| `last_verified` | `YYYY-MM-DD` | not in the future |

A framework page's "sources disagree" aside is not a content field. `src/render.mjs` renders it only when `evidence.license` quotes a non-OSI licence (Elastic License / ELv2) and a different official cited quote says "open-source" — Phoenix, where the docs say "open-source platform" and the LICENSE file is Elastic License 2.0. A quote or a limitation that says "open source" about some other tool does not render the aside: the match cannot tell the subject apart (AgentCore Evaluations' third-party evaluators page says that about DeepEval and AutoEval). An explicit `conflicts: [{ field, source_ids (≥ 2), note }]` field is not in this schema.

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
