// Search page: a static index of every framework, metric, and source as a real
// link, plus one same-origin script (assets/search.js) that filters the list.
// With scripting off the page is still a complete index.
import test from 'node:test'
import assert from 'node:assert/strict'
import { renderAll } from './render.mjs'

const opts = { cssFile: 'assets/style.css', normaliseUrl: (url) => url }

function excerpt(fetchedAt = '2026-01-01') {
  return { excerpt: 'quoted sentence', fetchedAt, status: 200 }
}

function source(id, title = id) {
  return {
    id,
    url: `https://example.test/${id}`,
    tier: 'official-docs',
    title,
    quote: 'quoted sentence',
    accessed: '2026-01-01',
    publisher: 'Example',
  }
}

function dataset() {
  const fw = {
    id: 'fw',
    name: 'Fw Framework',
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
    name: 'Mt Metric',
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
  const sources = ids.map((id) => source(id, `Source title ${id}`))
  return { data: { frameworks: [fw], metrics: [metric], sources, excerpts } }
}

function page(pages, file) {
  const found = pages.find((item) => item.file === file)
  assert.ok(found, file)
  return found.html
}

test('search page lists every framework, metric, and source as a real link', () => {
  const { data } = dataset()
  const html = page(renderAll(data, opts), 'search/index.html')
  assert.match(html, /<h1>Search<\/h1>/)
  assert.match(html, /aria-current="page">Search<\/a>/)
  assert.match(html, /<li class="search-item"><a href="\.\.\/frameworks\/fw\/index\.html">Fw Framework<\/a><\/li>/)
  assert.match(html, /<li class="search-item"><a href="\.\.\/metrics\/mt\/index\.html">Mt Metric<\/a><\/li>/)
  for (const s of data.sources) {
    assert.ok(html.includes(`<li class="search-item"><a href="../sources/index.html#src-${s.id}">${s.title}</a></li>`), s.id)
  }
  const items = (html.match(/class="search-item"/g) || []).length
  assert.equal(items, data.frameworks.length + data.metrics.length + data.sources.length)
  for (const group of ['frameworks', 'metrics', 'sources']) assert.match(html, new RegExp(`data-group="${group}"`))
})

test('search page ships a labelled input and a noscript sentence', () => {
  const { data } = dataset()
  const html = page(renderAll(data, opts), 'search/index.html')
  assert.match(html, /<label for="search-q">Search by name<\/label>/)
  assert.match(html, /<input id="search-q" name="q" type="search"/)
  assert.match(html, /<noscript><p class="muted">Scripting is off\./)
})

test('the search page carries the one script; every other page carries none', () => {
  const { data } = dataset()
  const pages = renderAll(data, opts)
  const search = page(pages, 'search/index.html')
  const scripts = search.match(/<script\b/gi) || []
  assert.equal(scripts.length, 1)
  assert.ok(search.includes('<script src="../assets/search.js" defer></script>'))
  for (const item of pages) {
    if (item.file === 'search/index.html') continue
    assert.ok(!/<script\b/i.test(item.html), item.file)
  }
})

test('with scripting off nothing is hidden: no search item or group starts hidden', () => {
  const { data } = dataset()
  const html = page(renderAll(data, opts), 'search/index.html')
  assert.doesNotMatch(html, /class="search-item"[^>]*hidden/)
  assert.doesNotMatch(html, /class="search-group"[^>]*hidden/)
  assert.match(html, /<p id="search-empty" class="empty" hidden>/)
})

test('every page links to the search page from the section nav', () => {
  const { data } = dataset()
  const pages = renderAll(data, opts)
  for (const item of pages) {
    if (item.file === '404.html') continue
    if (item.file === 'search/index.html') {
      assert.match(item.html, /<a href="index\.html" aria-current="page">Search<\/a>/)
      continue
    }
    assert.ok(/href="[^"]*search\/index\.html"[^>]*>Search<\/a>/.test(item.html), item.file)
  }
})
