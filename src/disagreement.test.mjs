// The "sources disagree" aside is an inference, not a content field.
// AWS shape: a commercial page quotes "open source" about third-party tools
// and its licence evidence is a pricing page → no aside.
// Phoenix shape: an official quote says "open-source platform" and
// evidence.license quotes Elastic License 2.0 → aside linking both sources.
import test from 'node:test'
import assert from 'node:assert/strict'
import { disagreement, renderAll } from './render.mjs'

const opts = { cssFile: 'assets/style.css', normaliseUrl: (url) => url }

function src(id, quote) {
  return {
    id,
    url: `https://example.test/${id}`,
    tier: 'official-docs',
    title: id,
    quote,
    accessed: '2026-01-01',
    publisher: 'Example',
  }
}

function excerptFor(s) {
  return { excerpt: s.quote, fetchedAt: '2026-01-01', rendering: 'html', status: 200 }
}

function framework(over) {
  return {
    id: 'fw',
    name: 'Fw',
    org: 'Org',
    kind: 'judge-service',
    website: 'https://example.test/fw',
    repo: null,
    license: null,
    model: 'commercial',
    languages: ['Python'],
    summary: 'A hosted evaluator.',
    capabilities: { agents: 'native', trajectory: false, llm_judge: true, human_eval: false },
    metric_ids: [],
    metric_evidence: {},
    strengths: ['hosted scoring'],
    limitations: ['billed per run'],
    source_ids: [],
    evidence: {
      license: 's-lic',
      model: 's-model',
      'capabilities.agents': 's-agents',
      'capabilities.trajectory': 's-traj',
      'capabilities.llm_judge': 's-judge',
      'capabilities.human_eval': 's-human',
    },
    ...over,
  }
}

const caps = [
  src('s-agents', 'The service scores agent traces.'),
  src('s-traj', 'No separate trajectory metric is documented.'),
  src('s-judge', 'An LLM judge scores the trace.'),
  src('s-human', 'No human scoring mode is documented.'),
]

function render(fw, sources) {
  const all = [...caps, ...sources]
  const seen = new Map(all.map((s) => [s.id, s]))
  const list = [...seen.values()]
  fw.source_ids = list.map((s) => s.id)
  const excerpts = new Map(list.map((s) => [s.id, excerptFor(s)]))
  const html = renderAll(
    { frameworks: [fw], metrics: [], sources: list, excerpts },
    opts,
  ).find((page) => page.file === `frameworks/${fw.id}/index.html`).html
  return { fw, byId: new Map(list.map((s) => [s.id, s])), html }
}

function aside(html) {
  const match = html.match(/<aside class="conflict">[\s\S]*?<\/aside>/)
  return match ? match[0] : ''
}

test('commercial vendor quote about open-source third parties renders no conflict', () => {
  const pricing = src('s-price', 'Offers flexible, consumption-based pricing with no upfront commitments.')
  const third = src(
    's-third',
    'Built-in evaluators are tested by the vendor. DeepEval and AutoEval are open source evaluators, and the vendor does not make claims about their quality.',
  )
  const fw = framework({
    id: 'vendor',
    model: 'commercial',
    license: null,
    limitations: [
      'Commercial vendor service with consumption-based pricing',
      'Third-party DeepEval and AutoEval evaluators are open-source tools the vendor hosts',
    ],
    evidence: {
      license: 's-price',
      model: 's-price',
      'capabilities.agents': 's-agents',
      'capabilities.trajectory': 's-traj',
      'capabilities.llm_judge': 's-judge',
      'capabilities.human_eval': 's-human',
    },
  })
  const { byId, html } = render(fw, [pricing, third])
  assert.deepEqual(disagreement(fw, byId), [])
  assert.equal(aside(html), '')
  assert.doesNotMatch(html, /sources disagree/)
})

test('a recorded "sources disagree" limitation does not fire without a non-OSI licence quote', () => {
  const pricing = src('s-price', 'Offers flexible, consumption-based pricing with no upfront commitments.')
  const claim = src('s-claim', 'The service is described as an open-source platform in one paragraph.')
  const fw = framework({
    id: 'phrase-only',
    model: 'commercial',
    limitations: ['Sources disagree: one page says open-source and the pricing page does not.'],
    evidence: {
      license: 's-price',
      model: 's-price',
      'capabilities.agents': 's-agents',
      'capabilities.trajectory': 's-traj',
      'capabilities.llm_judge': 's-judge',
      'capabilities.human_eval': 's-human',
    },
  })
  const { byId, html } = render(fw, [pricing, claim])
  assert.deepEqual(disagreement(fw, byId), [])
  assert.equal(aside(html), '')
})

test('Phoenix shape: open-source platform quote plus Elastic License 2.0 links both sources', () => {
  const license = src('s-lic', 'Elastic License 2.0 (ELv2)')
  const claim = src('s-claim', 'Phoenix is an open-source platform to trace, evaluate, and improve AI agents.')
  const fw = framework({
    id: 'phoenix-shape',
    kind: 'observability',
    model: 'open-core',
    license: 'Elastic-2.0',
    repo: 'https://example.test/repo',
    limitations: [
      'Sources disagree: the documentation calls it an open-source platform, but the LICENSE file is Elastic License 2.0.',
    ],
    evidence: {
      license: 's-lic',
      model: 's-lic',
      'capabilities.agents': 's-agents',
      'capabilities.trajectory': 's-traj',
      'capabilities.llm_judge': 's-judge',
      'capabilities.human_eval': 's-human',
    },
  })
  const { byId, html } = render(fw, [license, claim])
  const rows = disagreement(fw, byId).map((s) => s.id)
  assert.deepEqual(rows, ['s-claim', 's-lic'])
  const block = aside(html)
  assert.match(block, /sources disagree/)
  assert.match(block, /https:\/\/example\.test\/s-claim/)
  assert.match(block, /https:\/\/example\.test\/s-lic/)
  assert.equal(html.match(/<aside class="conflict">/g).length, 1)
})
