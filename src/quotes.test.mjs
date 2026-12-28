// Claim rows quote sources[id].quote. The ±200 window stays in <details>.
// A false capability flag, and agents: "none", are an absence, not a verified claim.
import test from 'node:test'
import assert from 'node:assert/strict'
import { blockquoteEdgesOk, renderAll } from './render.mjs'

const opts = { cssFile: 'assets/style.css', normaliseUrl: (url) => url }

function decode(html) {
  return html
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function blockquotes(html) {
  return [...html.matchAll(/<blockquote>([\s\S]*?)<\/blockquote>/g)].map((m) => decode(m[1]))
}

function stripClaims(html) {
  return html
    .replace(/<div class="claim(?: [^"]*)?">[\s\S]*?<\/div>/g, '')
    .replace(/<li class="claim">[\s\S]*?<\/li>/g, '')
    .replace(/<section class="claim">[\s\S]*?<\/section>/g, '')
}

function row(html, label) {
  const match = html.match(new RegExp(`<div class="(?:claim|claim-absent)(?: [^"]*)?"><dt>${label}</dt><dd>[\\s\\S]*?</dd></div>`))
  assert.ok(match, `row ${label}`)
  return match[0]
}

function source(id, quote, title = id) {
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

function windowFor(quote, fetchedAt) {
  return { excerpt: `d to ${quote} jailbreaks`, fetchedAt, status: 200, rendering: 'html' }
}

function framework(id, over) {
  return {
    id,
    name: id,
    org: 'Org',
    kind: 'eval-framework',
    website: null,
    repo: null,
    license: null,
    model: 'open-source',
    languages: ['Python'],
    summary: 'A framework.',
    capabilities: { agents: 'native', trajectory: true, llm_judge: true, human_eval: true },
    metric_ids: [],
    metric_evidence: {},
    strengths: ['one'],
    limitations: ['two'],
    source_ids: [],
    evidence: {},
    ...over,
  }
}

// noted: false flags and agents=none are absences, plus an evidence_note.
// bare: a false flag and no note. Quotes differ from their windows, and one
// rendered quote carries "&" and "<" plus a non-ASCII sentence.
function fixture() {
  const notedAgents = 'The cited page never names an agent runtime.'
  const notedModel = 'Precision & recall < 1 is the recorded bar.'
  const notedLicense = 'Released under the MIT terms.'
  const notedJudge = 'An LLM judge scores the trace using κ.'
  const notedTraj = 'No trajectory metric is named.'
  const notedHuman = 'No human scoring mode is named.'
  const notedMetric = 'Task success is the share of completed runs.'
  const bareModel = 'The harness runs the tasks locally.'
  const bareAgents = 'Agents call tools inside the harness.'
  const bareTraj = 'The run stores the tool path.'
  const bareJudge = 'A model grades the final answer.'
  const bareHuman = 'Annotators are not part of the harness.'
  const bareLicense = 'No licence file is published.'
  const sources = [
    source('n-model', notedModel, 'Noted model'),
    source('n-lic', notedLicense, 'Noted license'),
    source('n-agents', notedAgents, 'Noted agents'),
    source('n-traj', notedTraj, 'Noted trajectory'),
    source('n-judge', notedJudge, 'Noted judge'),
    source('n-human', notedHuman, 'Noted human'),
    source('n-me', notedMetric, 'Noted metric'),
    source('n-def', 'Task success counts a run that finished.', 'Definition'),
    source('n-formula', 'Score equals finished divided by started.', 'Formula'),
    source('b-model', bareModel, 'Bare model'),
    source('b-lic', bareLicense, 'Bare license'),
    source('b-agents', bareAgents, 'Bare agents'),
    source('b-traj', bareTraj, 'Bare trajectory'),
    source('b-judge', bareJudge, 'Bare judge'),
    source('b-human', bareHuman, 'Bare human'),
  ]
  const dates = {
    'n-model': '2026-01-02',
    'n-lic': '2026-02-03',
    'n-agents': '2026-03-04',
    'n-traj': '2026-04-04',
    'n-judge': '2026-05-06',
    'n-human': '2026-06-07',
    'n-me': '2026-07-08',
    'n-def': '2026-08-09',
    'n-formula': '2026-09-10',
    'b-model': '2026-01-11',
    'b-lic': '2026-01-12',
    'b-agents': '2026-01-13',
    'b-traj': '2026-01-14',
    'b-judge': '2026-01-15',
    'b-human': '2026-01-16',
  }
  const noted = framework('noted', {
    license: 'MIT',
    capabilities: { agents: 'none', trajectory: false, llm_judge: true, human_eval: false },
    metric_ids: ['mt'],
    metric_evidence: { mt: 'n-me' },
    evidence_note: 'Indirect: no official sentence states trajectory or human scoring.',
    evidence: {
      license: 'n-lic',
      model: 'n-model',
      'capabilities.agents': 'n-agents',
      'capabilities.trajectory': 'n-traj',
      'capabilities.llm_judge': 'n-judge',
      'capabilities.human_eval': 'n-human',
    },
  })
  const bare = framework('bare', {
    kind: 'benchmark-harness',
    capabilities: { agents: 'native', trajectory: true, llm_judge: true, human_eval: false },
    evidence: {
      license: 'b-lic',
      model: 'b-model',
      'capabilities.agents': 'b-agents',
      'capabilities.trajectory': 'b-traj',
      'capabilities.llm_judge': 'b-judge',
      'capabilities.human_eval': 'b-human',
    },
  })
  const metric = {
    id: 'mt',
    name: 'Task success',
    aliases: [],
    category: 'outcome',
    definition: 'A run counts when it finishes.',
    formula: 'finished / started',
    measures: 'Completion.',
    when_to_use: ['when'],
    pitfalls: ['pit'],
    framework_ids: ['noted'],
    source_ids: ['n-def', 'n-formula'],
    evidence: { definition: 'n-def', formula: 'n-formula' },
  }
  for (const fw of [noted, bare]) {
    fw.source_ids = [...new Set([...Object.values(fw.evidence), ...Object.values(fw.metric_evidence)])]
  }
  const excerpts = new Map(sources.map((s) => [s.id, windowFor(s.quote, dates[s.id])]))
  return {
    noted,
    bare,
    quotes: Object.fromEntries(sources.map((s) => [s.id, s.quote])),
    data: { frameworks: [noted, bare], metrics: [metric], sources, excerpts },
  }
}

function pagesOf(data) {
  return renderAll(data, opts)
}

function page(pages, file) {
  const found = pages.find((item) => item.file === file)
  assert.ok(found, file)
  return found.html
}

test('claim-row blockquotes equal the source quote after entity decoding', () => {
  const { data, quotes } = fixture()
  const pages = pagesOf(data)
  const noted = page(pages, 'frameworks/noted/index.html')
  const expected = [
    ['Model', quotes['n-model']],
    ['License', quotes['n-lic']],
    ['LLM judge', quotes['n-judge']],
  ]
  for (const [label, quote] of expected) {
    const got = blockquotes(row(noted, label))
    assert.deepEqual(got, [quote], label)
  }
  const metricRow = noted.match(/<li class="claim">[\s\S]*?<\/li>/)
  assert.ok(metricRow, 'metric claim')
  assert.deepEqual(blockquotes(metricRow[0]), [quotes['n-me']])
  const metric = page(pages, 'metrics/mt/index.html')
  assert.deepEqual(blockquotes(metric.match(/<section class="claim"><h2>Definition<\/h2>[\s\S]*?<\/section>/)[0]), [quotes['n-def']])
  assert.deepEqual(blockquotes(metric.match(/<section class="claim"><h2>Formula<\/h2>[\s\S]*?<\/section>/)[0]), [quotes['n-formula']])
  assert.equal(noted.includes('κ'), true, 'non-ASCII quote stays UTF-8')
  assert.match(row(noted, 'Model'), /Precision &amp; recall &lt; 1/)
  assert.doesNotMatch(row(noted, 'Model'), /&quot;|&#39;/)
})

test('framework and metric pages have no blockquote outside a claim row', () => {
  const { data } = fixture()
  const pages = pagesOf(data)
  for (const item of pages) {
    if (item.file === 'sources/index.html') continue
    assert.equal(stripClaims(item.html).includes('<blockquote>'), false, item.file)
  }
  const sources = page(pages, 'sources/index.html')
  const { quotes } = fixture()
  for (const text of blockquotes(sources)) {
    assert.ok(Object.values(quotes).includes(text), text)
  }
})

test('false capability flags render no blockquote and say not advertised', () => {
  const { data } = fixture()
  const pages = pagesOf(data)
  const noted = page(pages, 'frameworks/noted/index.html')
  const bare = page(pages, 'frameworks/bare/index.html')
  const notedAgents = row(noted, 'Agents')
  const notedTraj = row(noted, 'Trajectory')
  const notedHuman = row(noted, 'Human evaluation')
  const bareHuman = row(bare, 'Human evaluation')
  for (const html of [notedAgents, notedTraj, notedHuman, bareHuman]) {
    assert.equal(html.includes('<blockquote>'), false)
    assert.equal(html.includes('<details'), false)
    assert.equal(html.includes('source-link'), false)
    assert.match(html, /<dd>no</)
  }
  assert.match(notedAgents, /<p class="muted">not advertised in official sources as of 2026-03-04<\/p>/)
  assert.match(notedTraj, /<p class="muted">not advertised in official sources as of 2026-04-04<\/p>/)
  assert.match(notedHuman, /<p class="muted">not advertised in official sources as of 2026-06-07<\/p>/)
  assert.match(bareHuman, /<p class="muted">not advertised in official sources as of 2026-01-16<\/p>/)
  assert.match(row(bare, 'Agents'), /<blockquote>Agents call tools inside the harness\.<\/blockquote>/)
  assert.match(noted, /<p class="note"><strong>Evidence note:<\/strong> Indirect: no official sentence states trajectory or human scoring\.<\/p>/)
  assert.doesNotMatch(bare, /Evidence note:/)
  assert.doesNotMatch(bare, /class="note"/)
  assert.equal(noted.includes('No trajectory metric is named.'), false)
  assert.equal(bare.includes('Annotators are not part of the harness.'), false)
  assert.equal(bare.includes('No licence file is published.'), false)
})

test('the excerpt window appears only inside Context details', () => {
  const { data, quotes } = fixture()
  const pages = pagesOf(data)
  const noted = page(pages, 'frameworks/noted/index.html')
  const window = `d to ${quotes['n-judge']} jailbreaks`
  const details = [...noted.matchAll(/<details class="context"><summary>Context<\/summary><p>([\s\S]*?)<\/p><\/details>/g)].map((m) => decode(m[1]))
  assert.ok(details.includes(window), 'window rendered in Context')
  const outside = decode(noted.replace(/<details class="context">[\s\S]*?<\/details>/g, ''))
  assert.equal(outside.includes(window), false)
  assert.equal(outside.includes('d to '), false)
  const sources = page(pages, 'sources/index.html')
  assert.equal(sources.includes('d to '), false, 'sources page does not print the window')
  assert.match(row(noted, 'LLM judge'), /<details class="context"><summary>Context<\/summary>/)
})

test('blockquoteEdgesOk rejects a mid-word cut and accepts a sentence', () => {
  assert.equal(blockquoteEdgesOk('d to the jailbreaks and back'), false)
  assert.equal(blockquoteEdgesOk('we use an LLM judge in grading.'), true)
})

test('claim blockquotes do not start or end mid-word', () => {
  const { data } = fixture()
  const pages = pagesOf(data)
  for (const item of pages) {
    if (item.file === 'sources/index.html') continue
    for (const text of blockquotes(item.html)) {
      assert.equal(blockquoteEdgesOk(text), true, `${item.file}: ${text.slice(0, 40)}`)
    }
  }
})
