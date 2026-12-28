// The "Sources disagree" aside renders only from framework.conflicts.
// Prose, including a cited quote about other tools, never opens the aside.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { renderAll } from './render.mjs'

const opts = { cssFile: 'assets/style.css', normaliseUrl: (url) => url }

function src(id, quote, title = id) {
  return {
    id,
    url: `https://example.test/${id}`,
    tier: 'official-docs',
    title,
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
  src('s-model', 'The service is billed per run.'),
  src('s-lic', 'No separate terms page is published.'),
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
  return html
}

function asides(html) {
  return [...html.matchAll(/<aside class="conflict">[\s\S]*?<\/aside>/g)].map((m) => m[0])
}

function catalogue(name) {
  return JSON.parse(readFileSync(new URL(`../content/${name}`, import.meta.url), 'utf8'))
}

test('a framework without conflicts renders no aside', () => {
  const html = render(framework({ id: 'plain' }), [])
  assert.deepEqual(asides(html), [])
})

test('an empty conflicts array renders no aside', () => {
  const html = render(framework({ id: 'empty', conflicts: [] }), [])
  assert.deepEqual(asides(html), [])
})

test('one conflicts entry renders one aside with the note and both source links', () => {
  const license = src('s-terms', 'Terms are recorded on the project terms page.', 'Terms page')
  const docs = src('s-docs', 'The docs page describes the same field in other words.', 'Docs page')
  const note = 'The docs page and the terms page do not describe this field the same way. The catalogue keeps the recorded value.'
  const html = render(framework({
    id: 'phoenix-shape',
    kind: 'observability',
    model: 'open-core',
    license: 'recorded-value',
    repo: 'https://example.test/repo',
    conflicts: [{ field: 'license', source_ids: ['s-terms', 's-docs'], note }],
  }), [license, docs])
  const blocks = asides(html)
  assert.equal(blocks.length, 1)
  const block = blocks[0]
  assert.match(block, /<p class="conflict-note">Sources disagree<\/p>/)
  assert.ok(block.includes(note))
  assert.match(block, /<a class="source-link" href="https:\/\/example\.test\/s-terms">source: Terms page<\/a>/)
  assert.match(block, /<a class="source-link" href="https:\/\/example\.test\/s-docs">source: Docs page<\/a>/)
  assert.equal(block.includes('<blockquote>'), false)
  const section = html.match(/<section><h2>Capabilities<\/h2>[\s\S]*?<\/section>/)
  assert.ok(section, 'capabilities section')
  assert.ok(section[0].includes(block))
})

test('bedrock-agentcore-evaluations prose renders no aside when conflicts is absent', () => {
  const record = catalogue('frameworks.json').frameworks.find((fw) => fw.id === 'bedrock-agentcore-evaluations')
  const quote = catalogue('sources.json').sources.find((s) => s.id === 'aws-agentcore-third-party-evaluators')
  assert.ok(record, 'bedrock framework record')
  assert.ok(quote, 'third-party evaluator source')
  const third = src(quote.id, quote.quote, quote.title)
  third.url = quote.url
  const html = render(framework({
    id: 'bedrock-agentcore-evaluations',
    limitations: record.limitations,
    summary: record.summary,
    evidence_note: record.evidence_note,
    evidence: {
      license: 's-lic',
      model: quote.id,
      'capabilities.agents': 's-agents',
      'capabilities.trajectory': 's-traj',
      'capabilities.llm_judge': 's-judge',
      'capabilities.human_eval': 's-human',
    },
  }), [third])
  assert.deepEqual(asides(html), [])
  assert.ok(html.includes(quote.quote))
  assert.ok(html.includes(record.limitations[2]))
})

test('two conflicts entries render two asides', () => {
  const a = src('s-a', 'First page.', 'First page')
  const b = src('s-b', 'Second page.', 'Second page')
  const c = src('s-c', 'Third page.', 'Third page')
  const noteA = 'First recorded difference for the license field.'
  const noteB = 'Second recorded difference for the model field.'
  const html = render(framework({
    id: 'two',
    conflicts: [
      { field: 'license', source_ids: ['s-a', 's-b'], note: noteA },
      { field: 'model', source_ids: ['s-b', 's-c'], note: noteB },
    ],
  }), [a, b, c])
  const blocks = asides(html)
  assert.equal(blocks.length, 2)
  assert.ok(blocks[0].includes(noteA))
  assert.ok(blocks[1].includes(noteB))
  assert.match(blocks[0], /https:\/\/example\.test\/s-a/)
  assert.match(blocks[0], /https:\/\/example\.test\/s-b/)
  assert.match(blocks[1], /https:\/\/example\.test\/s-b/)
  assert.match(blocks[1], /https:\/\/example\.test\/s-c/)
  assert.equal(blocks[0].match(/<p class="conflict-note">Sources disagree<\/p>/g).length, 1)
  assert.equal(blocks[1].match(/<p class="conflict-note">Sources disagree<\/p>/g).length, 1)
})

test('a conflicts entry whose field is id, source_ids, or conflicts renders no aside', () => {
  const a = src('s-a', 'First page.', 'First page')
  const b = src('s-b', 'Second page.', 'Second page')
  const note = 'This entry names the conflicts array itself and must not render.'
  for (const field of ['id', 'source_ids', 'conflicts']) {
    const html = render(framework({
      id: `meta-${field}`,
      conflicts: [{ field, source_ids: ['s-a', 's-b'], note }],
    }), [a, b])
    assert.deepEqual(asides(html), [], field)
    assert.equal(html.includes(note), false, field)
  }
})

test('a meta-key entry does not render beside a real entry', () => {
  const a = src('s-a', 'First page.', 'First page')
  const b = src('s-b', 'Second page.', 'Second page')
  const hidden = 'Meta entry note that must stay off the page.'
  const shown = 'Real entry note that must be the only aside.'
  const html = render(framework({
    id: 'mixed',
    conflicts: [
      { field: 'conflicts', source_ids: ['s-a', 's-b'], note: hidden },
      { field: 'license', source_ids: ['s-a', 's-b'], note: shown },
    ],
  }), [a, b])
  const blocks = asides(html)
  assert.equal(blocks.length, 1)
  assert.ok(blocks[0].includes(shown))
  assert.equal(html.includes(hidden), false)
})
