// N8: the fetched date is the max over source_ids ∪ evidence.* ∪ metric_evidence.*,
// and a record whose evidence source is missing from source_ids fails the build.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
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

// path -> sha256 for every file under dir (missing dir -> {}).
function snapshotDir(dir) {
  const out = {}
  const walk = (d) => {
    if (!existsSync(d)) return
    for (const name of readdirSync(d).sort()) {
      const p = path.join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else out[path.relative(dir, p).split(path.sep).join('/')] = createHash('sha256').update(readFileSync(p)).digest('hex')
    }
  }
  walk(dir)
  return out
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
  const distDir = mkdtempSync(path.join(tmpdir(), 'wiki-n8-dist-'))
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

    // Rule 2b rejects the bad entry at validation time, naming both ids.
    const validate = spawnSync(process.execPath, [path.join(root, 'tools', 'validate.mjs')], {
      cwd: root,
      env: { ...process.env, WIKI_CONTENT_DIR: dir },
      encoding: 'utf8',
    })
    assert.equal(validate.status, 1, validate.stderr)
    const rule2b = new RegExp(
      `framework ${fw.id}: rule2b-evidence-subset: evidence\\.model references source "${dropped}" which is not listed in source_ids`,
    )
    assert.match(validate.stderr, rule2b)

    // Build never reaches its own late check; it exits with the validator error.
    const before = snapshotDir(path.join(root, 'dist'))
    const build = spawnSync(process.execPath, [path.join(root, 'scripts', 'build.mjs')], {
      cwd: root,
      env: { ...process.env, WIKI_CONTENT_DIR: dir, WIKI_DIST_DIR: distDir },
      encoding: 'utf8',
      timeout: 150000,
    })
    const output = `${build.stdout || ''}\n${build.stderr || ''}`
    assert.notEqual(build.status, 0, output)
    assert.match(output, rule2b)
    assert.doesNotMatch(output, /evidence source missing from source_ids/)
    assert.deepEqual(snapshotDir(path.join(root, 'dist')), before, 'real dist/ must be untouched')
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(distDir, { recursive: true, force: true })
  }
})

test('build honours WIKI_DIST_DIR and leaves the real dist/ byte-identical', { timeout: 180000 }, () => {
  const distDir = mkdtempSync(path.join(tmpdir(), 'wiki-dist-'))
  const realDist = path.join(root, 'dist')
  try {
    const before = snapshotDir(realDist)
    const build = spawnSync(process.execPath, [path.join(root, 'scripts', 'build.mjs')], {
      cwd: root,
      env: {
        ...process.env,
        WIKI_CONTENT_DIR: path.join(root, 'tools', 'fixtures', 'valid'),
        WIKI_DIST_DIR: distDir,
      },
      encoding: 'utf8',
      timeout: 150000,
    })
    assert.equal(build.status, 0, `${build.stdout || ''}\n${build.stderr || ''}`)
    assert.ok(existsSync(path.join(distDir, 'index.html')), 'index.html written to WIKI_DIST_DIR')
    assert.ok(existsSync(path.join(distDir, 'manifest.json')), 'manifest.json written to WIKI_DIST_DIR')
    assert.deepEqual(snapshotDir(realDist), before, 'real dist/ must be byte-identical after a temp-dir build')
  } finally {
    rmSync(distDir, { recursive: true, force: true })
  }
})

test('sources page documents the PDF pdftotext-only limitation and does not match /offer no Ctrl-F/', () => {
  const { data } = dataset()
  const withoutPdf = page(renderAll(data, opts), 'sources/index.html')
  assert.doesNotMatch(withoutPdf, /pdftotext|Ctrl-F/, 'no PDF note when no source excerpt is a PDF')
  assert.doesNotMatch(withoutPdf, /class="note pdf-note"/)

  data.excerpts.set('s-model', { ...data.excerpts.get('s-model'), rendering: 'pdf' })
  const html = page(renderAll(data, opts), 'sources/index.html')
  assert.match(html, /class="note pdf-note"/)
  assert.match(html, /pdftotext-verified only/)
  assert.match(html, /no DOM text/)
  assert.match(html, /window\.find cannot see these quotes/)
  assert.match(html, /PDF viewer's own find bar/)
  assert.doesNotMatch(html, /offer no Ctrl-F/)
})
