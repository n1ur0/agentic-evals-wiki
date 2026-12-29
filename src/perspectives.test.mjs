// Perspectives: editorial pages rendered from content/perspectives.json. They
// only exist when the data carries perspectives, link into catalogue entries
// with [Label](metric:id) / [Label](fw:id), and fail the build on an unknown id.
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
  return { data: { frameworks: [fw], metrics: [metric], sources: ids.map(source), excerpts } }
}

function perspective() {
  return {
    id: 'p',
    title: 'A perspective',
    summary: 'A summary.',
    updated: '2026-01-02',
    sections: [
      {
        heading: 'Section',
        paragraphs: ['Use [Mt](metric:mt) and [Fw](fw:fw).'],
        bullets: ['Bullet with [Mt](metric:mt).'],
        table: {
          head: ['Question', 'Metric'],
          rows: [['Why?', '[Mt](metric:mt)']],
        },
      },
    ],
  }
}

function page(pages, file) {
  const found = pages.find((item) => item.file === file)
  assert.ok(found, file)
  return found.html
}

test('perspective pages render when data carries perspectives', () => {
  const { data } = dataset()
  const pages = renderAll({ ...data, perspectives: [perspective()] }, opts)
  const index = page(pages, 'perspectives/index.html')
  assert.match(index, /<a href="p\/index\.html">A perspective<\/a>/)
  assert.match(index, /aria-current="page">Perspectives<\/a>/)
  const html = page(pages, 'perspectives/p/index.html')
  assert.match(html, /<a href="\.\.\/\.\.\/metrics\/mt\/index\.html">Mt<\/a>/)
  assert.match(html, /<a href="\.\.\/\.\.\/frameworks\/fw\/index\.html">Fw<\/a>/)
  assert.match(html, /<table class="perspective-table">/)
  assert.match(html, /<th scope="col">Question<\/th>/)
  assert.match(html, /<td>Why\?<\/td>/)
  assert.ok(!/<script\b/i.test(html))
})

test('no perspectives data means no perspective pages and no nav link', () => {
  const { data } = dataset()
  const pages = renderAll(data, opts)
  assert.ok(!pages.some((item) => item.file.startsWith('perspectives/')))
  for (const item of pages) assert.ok(!item.html.includes('perspectives/index.html'), item.file)
})

test('an unknown perspective link target fails the render', () => {
  const { data } = dataset()
  const bad = { ...perspective(), sections: [{ paragraphs: ['Use [X](metric:nope).'] }] }
  assert.throws(() => renderAll({ ...data, perspectives: [bad] }, opts), /unknown metric target "nope"/)
})
