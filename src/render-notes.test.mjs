// Optional evidence_note / formula_note fields: shown when present, and the
// rendered pages emit no note markup at all when the fields are absent.
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderAll } from './render.mjs'

const opts = { cssFile: 'assets/style.css', normaliseUrl: (url) => url }

function excerpt(fetchedAt = '2026-01-01') {
  return { excerpt: 'quoted sentence', fetchedAt, status: 200 }
}

function source(id) {
  return {
    id,
    url: `https://example.test/${id}`,
    tier: 'official-docs',
    title: id,
    quote: 'quoted sentence',
    accessed: '2026-01-01',
    publisher: 'Example',
  }
}

function dataset() {
  const fw = {
    id: 'fw',
    name: 'Fw',
    org: 'Org',
    kind: 'eval-framework',
    website: null,
    repo: null,
    license: null,
    model: 'open-source',
    languages: ['Python'],
    summary: 'A framework.',
    capabilities: { agents: 'none', trajectory: false, llm_judge: false, human_eval: false },
    metric_ids: ['mt'],
    metric_evidence: { mt: 's-me' },
    strengths: ['one'],
    limitations: ['two'],
    source_ids: ['s-model', 's-agents', 's-traj', 's-judge', 's-human', 's-lic', 's-me', 's-def', 's-formula'],
    evidence: {
      license: 's-lic',
      model: 's-model',
      'capabilities.agents': 's-agents',
      'capabilities.trajectory': 's-traj',
      'capabilities.llm_judge': 's-judge',
      'capabilities.human_eval': 's-human',
    },
  }
  const metric = {
    id: 'mt',
    name: 'Mt',
    aliases: [],
    category: 'outcome',
    definition: 'A definition.',
    formula: 'x / y',
    measures: 'A measure.',
    when_to_use: ['when'],
    pitfalls: ['pit'],
    framework_ids: ['fw'],
    source_ids: ['s-def', 's-formula'],
    evidence: { definition: 's-def', formula: 's-formula' },
  }
  const ids = ['s-model', 's-agents', 's-traj', 's-judge', 's-human', 's-lic', 's-me', 's-def', 's-formula']
  const excerpts = new Map(ids.map((id) => [id, excerpt()]))
  return { fw, metric, data: { frameworks: [fw], metrics: [metric], sources: ids.map(source), excerpts } }
}

function page(pages, file) {
  const found = pages.find((item) => item.file === file)
  assert.ok(found, file)
  return found.html
}

test('absent notes emit no note markup on any page', () => {
  const { data } = dataset()
  const pages = renderAll(data, opts)
  for (const p of pages) {
    assert.doesNotMatch(p.html, /class="note"/, p.file)
    assert.doesNotMatch(p.html, /Evidence note:/, p.file)
    assert.doesNotMatch(p.html, /Formula note:/, p.file)
  }
})

test('evidence_note renders on the framework page only', () => {
  const { fw, data } = dataset()
  fw.evidence_note = 'Indirect negative: no official sentence states agent support.'
  const pages = renderAll(data, opts)
  const html = page(pages, 'frameworks/fw/index.html')
  assert.match(html, /<p class="note"><strong>Evidence note:<\/strong> Indirect negative: no official sentence states agent support\.<\/p>/)
  assert.doesNotMatch(page(pages, 'metrics/mt/index.html'), /Evidence note:/)
  assert.doesNotMatch(page(pages, 'sources/index.html'), /Evidence note:/)
})

test('metric formula_note renders in the formula section', () => {
  const { metric, data } = dataset()
  metric.formula_note = 'The estimator is printed in Figure 3.'
  const pages = renderAll(data, opts)
  const html = page(pages, 'metrics/mt/index.html')
  assert.match(html, /<section class="claim"><h2>Formula<\/h2><p class="formula">x \/ y<\/p>.*<p class="note"><strong>Formula note:<\/strong> The estimator is printed in Figure 3\.<\/p><\/section>/)
  assert.doesNotMatch(page(pages, 'frameworks/fw/index.html'), /Formula note:/)
  assert.doesNotMatch(page(pages, 'sources/index.html'), /Formula note:/)
})

test('source formula_note renders on the sources page and in the formula section that cites it', () => {
  const { data } = dataset()
  const src = data.sources.find((s) => s.id === 's-formula')
  src.formula_note = 'Equation appears at the top of column two.'
  const pages = renderAll(data, opts)
  assert.match(page(pages, 'sources/index.html'), /<p class="note"><strong>Formula note:<\/strong> Equation appears at the top of column two\.<\/p>/)
  assert.match(page(pages, 'metrics/mt/index.html'), /<p class="note"><strong>Formula note:<\/strong> Equation appears at the top of column two\.<\/p>/)
  assert.doesNotMatch(page(pages, 'frameworks/fw/index.html'), /Formula note:/)
})

test('a metric formula_note and its formula source note both render once when equal', () => {
  const { metric, data } = dataset()
  metric.formula_note = 'Same pointer.'
  data.sources.find((s) => s.id === 's-formula').formula_note = 'Same pointer.'
  const html = page(renderAll(data, opts), 'metrics/mt/index.html')
  assert.equal((html.match(/Formula note:/g) || []).length, 1)
})
