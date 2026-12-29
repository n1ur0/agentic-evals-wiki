import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build as viteBuild } from 'vite'
import { checkDist } from './links.mjs'
import { CATEGORIES, KINDS, renderAll, relHref } from '../src/render.mjs'

const root = process.cwd()
const dist = path.resolve(root, process.env.WIKI_DIST_DIR || 'dist')

function fail(message) {
  console.error(message)
  process.exit(1)
}

function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc
  for (const name of readdirSync(dir).sort()) {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) walk(p, acc)
    else acc.push(p)
  }
  return acc
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = stable(value[key])
    return out
  }
  return value
}

const validator = path.join(root, 'tools', 'validate.mjs')
const skip = process.env.WIKI_SKIP_VALIDATE === '1'
if (skip && existsSync(validator)) {
  fail('Refusing to build: WIKI_SKIP_VALIDATE is set and tools/validate.mjs exists.')
}

let validationRan = false
if (!skip) {
  if (!existsSync(validator)) {
    fail('tools/validate.mjs is missing. The skip switch applies only while that file is absent.')
  }
  const result = spawnSync(process.execPath, [validator], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  })
  if (result.status !== 0) process.exit(result.status === null ? 1 : result.status)
  validationRan = true
}

let validateVersion = null
let normaliseUrl = (url) => url
const versionPath = path.join(root, 'tools', 'version.mjs')
const normalisePath = path.join(root, 'tools', 'normalise.mjs')
if (existsSync(versionPath)) {
  const mod = await import(pathToFileURL(versionPath).href)
  validateVersion = await mod.toolsVersion()
}
if (existsSync(normalisePath)) {
  const mod = await import(pathToFileURL(normalisePath).href)
  normaliseUrl = mod.normaliseUrl
}

const contentDir = path.resolve(root, process.env.WIKI_CONTENT_DIR || 'content')
for (const name of ['frameworks.json', 'metrics.json', 'sources.json']) {
  if (!existsSync(path.join(contentDir, name))) fail(`missing ${name} in ${contentDir}`)
}
const frameworks = readJson(path.join(contentDir, 'frameworks.json')).frameworks || []
const metrics = readJson(path.join(contentDir, 'metrics.json')).metrics || []
const sources = readJson(path.join(contentDir, 'sources.json')).sources || []
const perspectivesPath = path.join(contentDir, 'perspectives.json')
const perspectives = existsSync(perspectivesPath) ? readJson(perspectivesPath).perspectives || [] : []
const excerpts = new Map()
for (const source of sources) {
  const excerptPath = path.join(contentDir, '.sources', `${source.id}.json`)
  if (!existsSync(excerptPath)) fail(`source ${source.id}: missing excerpt`)
  const excerpt = readJson(excerptPath)
  if (excerpt.status !== 200) fail(`source ${source.id}: excerpt status ${excerpt.status} !== 200`)
  if (!excerpt.fetchedAt) fail(`source ${source.id}: excerpt fetchedAt missing`)
  excerpts.set(source.id, excerpt)
}

await viteBuild({
  root,
  configFile: path.join(root, 'vite.config.js'),
  logLevel: 'warn',
})

// The only shipped script: src/search.js copied verbatim to assets/search.js.
// Vite is a CSS-only build, so any other .js file means Vite emitted javascript.
const searchScript = 'assets/search.js'
const searchSource = path.join(root, 'src', 'search.js')
if (!existsSync(searchSource)) fail(`missing ${searchSource}`)
mkdirSync(path.join(dist, 'assets'), { recursive: true })
writeFileSync(path.join(dist, ...searchScript.split('/')), readFileSync(searchSource))

const cssFiles = walk(dist).filter((file) => file.endsWith('.css'))
const jsFiles = walk(dist).filter((file) => file.endsWith('.js'))
const unexpectedJs = jsFiles.filter((file) => path.relative(dist, file).split(path.sep).join('/') !== searchScript)
if (unexpectedJs.length) fail(`vite emitted javascript: ${unexpectedJs.join(', ')}`)
if (cssFiles.length !== 1) fail(`expected one stylesheet, found ${cssFiles.length}`)
const cssFile = path.relative(dist, cssFiles[0]).split(path.sep).join('/')

let pages
try {
  pages = renderAll(
    { frameworks, metrics, sources, excerpts, perspectives },
    { cssFile, normaliseUrl, searchScript },
  )
} catch (err) {
  fail(err instanceof Error ? err.message : String(err))
}
const expectToc = frameworks.length + metrics.length > 0
for (const page of pages) {
  const details = (page.html.match(/<details\b/g) || []).length
  const context = (page.html.match(/<details class="context">/g) || []).length
  const other = details - context
  if (context !== (page.html.match(/<details class="context"><summary>Context<\/summary>/g) || []).length) {
    fail(`${page.file}: context details must be a summary labelled Context`)
  }
  if (page.file === 'index.html') {
    if (context !== 0) fail(`${page.file}: claim context does not belong on the home page`)
    if (other !== (expectToc ? 1 : 0)) fail(`${page.file}: expected ${expectToc ? 1 : 0} details, found ${other}`)
  } else if (page.file === 'sources/index.html') {
    if (context !== 0) fail('sources/index.html: claim context does not belong on the sources page')
    if (sources.length && other < 1) fail('sources/index.html: quote lists missing')
  } else if (other !== 0) {
    fail(`${page.file}: details used outside the contents list, claim context, and the sources page`)
  }
  const scripts = (page.html.match(/<script\b/gi) || []).length
  if (page.file === 'search/index.html') {
    const tag = `<script src="${relHref('search/index.html', searchScript)}" defer></script>`
    if (scripts !== 1 || !page.html.includes(tag)) fail(`${page.file}: expected the one search script, found ${scripts}`)
  } else if (scripts) {
    fail(`${page.file}: script`)
  }
}

for (const page of pages) {
  const dest = path.join(dist, ...page.file.split('/'))
  mkdirSync(path.dirname(dest), { recursive: true })
  writeFileSync(dest, page.html)
}

const tooling = new Set(['eval-framework', 'observability', 'judge-service'])
const manifest = {
  counts: {
    frameworks: frameworks.length,
    metrics: metrics.length,
    sources: sources.length,
  },
  frameworks: [...frameworks]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((fw) => ({
      id: fw.id,
      kind: fw.kind,
      metric_ids: [...fw.metric_ids].sort(),
      tooling: tooling.has(fw.kind),
    })),
  metrics: [...metrics]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((metric) => ({
      category: metric.category,
      framework_ids: [...metric.framework_ids].sort(),
      id: metric.id,
    })),
  sources: [...sources]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((source) => {
      const excerpt = excerpts.get(source.id)
      return {
        fetchedAt: excerpt.fetchedAt,
        id: source.id,
        status: excerpt.status,
        url: normaliseUrl(source.url),
      }
    }),
  validateVersion,
  validationRan,
}
writeFileSync(path.join(dist, 'manifest.json'), `${JSON.stringify(stable(manifest), null, 2)}\n`)

if (!existsSync(path.join(dist, 'search', 'index.html'))) fail('missing search page search/index.html')
for (const kind of KINDS) {
  const file = path.join(dist, 'frameworks', 'kind', kind, 'index.html')
  if (!existsSync(file)) fail(`missing kind page ${kind}`)
}
for (const category of CATEGORIES) {
  const file = path.join(dist, 'metrics', 'category', category, 'index.html')
  if (!existsSync(file)) fail(`missing category page ${category}`)
}

const problems = checkDist(dist)
if (problems.length) fail(problems.join('\n'))

for (const file of walk(dist)) {
  if (path.extname(file).toLowerCase() !== '.html') continue
  const rel = path.relative(dist, file).split(path.sep).join('/')
  const scripts = (readFileSync(file, 'utf8').match(/<script\b/gi) || []).length
  if (rel === 'search/index.html') {
    if (scripts !== 1) fail(`search/index.html: expected 1 script, found ${scripts}`)
  } else if (scripts) fail(`script in ${rel}`)
}
console.log(`validationRan ${validationRan}`)
console.log(`validateVersion ${validateVersion}`)
console.log(`routes ${pages.length}`)

const budgets = path.join(root, 'tools', 'budgets.mjs')
if (existsSync(budgets)) {
  const result = spawnSync(process.execPath, [budgets], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  })
  if (result.status !== 0) process.exit(result.status === null ? 1 : result.status)
}
