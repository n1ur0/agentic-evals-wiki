// N8: the fetched date is the max over source_ids ∪ evidence.* ∪ metric_evidence.*,
// and a record whose evidence source is missing from source_ids fails the build.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  evidenceSourceIds,
  fetchedIds,
  pageFetched,
  renderAll,
} from './render.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const opts = { cssFile: 'assets/style.css', normaliseUrl: (url) => url }

function excerpt(fetchedAt) {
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
    source_ids: ['s-model', 's-agents', 's-traj', 's-judge', 's-human', 's-lic', 's-me', 's-old'],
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
    source_ids: ['s-def', 's-formula', 's-old'],
    evidence: { definition: 's-def', formula: 's-formula' },
  }
  const ids = [
    's-model', 's-agents', 's-traj', 's-judge', 's-human', 's-lic', 's-me', 's-old', 's-def', 's-formula',
  ]
  const dates = {
    's-model': '2024-01-01',
    's-agents': '2024-02-01',
    's-traj': '2024-03-01',
    's-judge': '2024-04-01',
    's-human': '2024-05-01',
    's-lic': '2024-06-01',
    's-me': '2026-09-01',
    's-old': '2019-01-01',
    's-def': '2025-01-01',
    's-formula': '2026-11-01',
  }
  const excerpts = new Map(ids.map((id) => [id, excerpt(dates[id])]))
  return {
    fw,
    metric,
    data: { frameworks: [fw], metrics: [metric], sources: ids.map(source), excerpts },
  }
}

function page(pages, file) {
  const found = pages.find((item) => item.file === file)
  assert.ok(found, file)
  return found.html
}

test('fetched date is the max over source_ids and evidence sources', () => {
  const { fw, metric, data } = dataset()
  for (const id of evidenceSourceIds(fw)) assert.ok(fetchedIds(fw, 'framework').includes(id), id)
  for (const id of evidenceSourceIds(metric)) assert.ok(fetchedIds(metric, 'metric').includes(id), id)
  // s-me is only the metric_evidence date; s-formula is only evidence.formula.
  // Both are newer than every other cited excerpt.
  assert.equal(pageFetched(fw, data.excerpts, 'framework'), '2026-09-01')
  assert.equal(pageFetched(metric, data.excerpts, 'metric'), '2026-11-01')

  const pages = renderAll(data, opts)
  assert.match(page(pages, 'frameworks/fw/index.html'), /fetched 2026-09-01/)
  assert.match(page(pages, 'frameworks/index.html'), /fetched 2026-09-01/)
  assert.match(page(pages, 'frameworks/kind/eval-framework/index.html'), /fetched 2026-09-01/)
  assert.match(page(pages, 'metrics/mt/index.html'), /fetched 2026-11-01/)
  assert.match(page(pages, 'metrics/index.html'), /fetched 2026-11-01/)
  assert.match(page(pages, 'metrics/category/outcome/index.html'), /fetched 2026-11-01/)
})

test('renderAll fails when an evidence source is missing from source_ids', () => {
  const { data } = dataset()
  data.frameworks[0].source_ids = data.frameworks[0].source_ids.filter((id) => id !== 's-me')
  assert.throws(
    () => renderAll(data, opts),
    /framework fw: evidence source missing from source_ids: metric_evidence\.mt=s-me/,
  )
})

test('renderAll fails when a metric evidence source is missing from source_ids', () => {
  const { data } = dataset()
  data.metrics[0].source_ids = data.metrics[0].source_ids.filter((id) => id !== 's-formula')
  assert.throws(
    () => renderAll(data, opts),
    /metric mt: evidence source missing from source_ids: evidence\.formula=s-formula/,
  )
})

test('a null evidence value is not required to be a source id', () => {
  const { metric, data } = dataset()
  metric.formula = null
  metric.evidence = { definition: 's-def', formula: null }
  metric.source_ids = ['s-def']
  assert.equal(pageFetched(metric, data.excerpts, 'metric'), '2025-01-01')
})

test('build fails on a fixture whose evidence source is missing from source_ids', { timeout: 180000 }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wiki-n8-'))
  try {
    cpSync(path.join(root, 'tools', 'fixtures', 'valid'), dir, { recursive: true })
    const fwPath = path.join(dir, 'frameworks.json')
    const doc = JSON.parse(readFileSync(fwPath, 'utf8'))
    const fw = doc.frameworks.find((item) => {
      const id = item.evidence && item.evidence.model
      const ids = item.source_ids || []
      return typeof id === 'string' && ids.includes(id) && ids.some((other) => other !== id)
    })
    assert.ok(fw, 'valid fixture has a framework whose model evidence id can be removed')
    const dropped = fw.evidence.model
    fw.source_ids = fw.source_ids.filter((id) => id !== dropped)
    writeFileSync(fwPath, `${JSON.stringify(doc, null, 2)}\n`)

    const validate = spawnSync(process.execPath, [path.join(root, 'tools', 'validate.mjs')], {
      cwd: root,
      env: { ...process.env, WIKI_CONTENT_DIR: dir },
      encoding: 'utf8',
    })
    assert.equal(validate.status, 0, validate.stderr)

    const build = spawnSync(process.execPath, [path.join(root, 'scripts', 'build.mjs')], {
      cwd: root,
      env: { ...process.env, WIKI_CONTENT_DIR: dir },
      encoding: 'utf8',
      timeout: 150000,
    })
    const output = `${build.stdout || ''}\n${build.stderr || ''}`
    assert.notEqual(build.status, 0, output)
    assert.match(output, new RegExp(`framework ${fw.id}: evidence source missing from source_ids:`))
    assert.match(output, new RegExp(`evidence\\.model=${dropped}`))
    assert.doesNotMatch(output, /validate: FAILED/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
