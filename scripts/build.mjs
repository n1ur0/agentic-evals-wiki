import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build as viteBuild } from 'vite'
import { checkDist } from './links.mjs'
import { CATEGORIES, KINDS, renderAll } from '../src/render.mjs'

const root = process.cwd()
const dist = path.join(root, 'dist')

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

const cssFiles = walk(dist).filter((file) => file.endsWith('.css'))
const jsFiles = walk(dist).filter((file) => file.endsWith('.js'))
if (jsFiles.length) fail(`vite emitted javascript: ${jsFiles.join(', ')}`)
if (cssFiles.length !== 1) fail(`expected one stylesheet, found ${cssFiles.length}`)
const cssFile = path.relative(dist, cssFiles[0]).split(path.sep).join('/')

const pages = renderAll(
  { frameworks, metrics, sources, excerpts },
  { cssFile, normaliseUrl },
)
const expectToc = frameworks.length + metrics.length > 0
for (const page of pages) {
  const details = (page.html.match(/<details\b/g) || []).length
  if (page.file === 'index.html') {
    if (details !== (expectToc ? 1 : 0)) fail(`${page.file}: expected ${expectToc ? 1 : 0} details, found ${details}`)
  } else if (page.file === 'sources/index.html') {
    if (sources.length && details < 1) fail('sources/index.html: quote lists missing')
  } else if (details !== 0) {
    fail(`${page.file}: details used outside the contents list and the sources page`)
  }
  if (page.file !== '404.html' && /<script\b/i.test(page.html)) fail(`${page.file}: script`)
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

let cssRaw = 0
let cssGz = 0
let inline = ''
let jsBytes = 0
let fontBytes = 0
for (const file of walk(dist)) {
  const ext = path.extname(file).toLowerCase()
  const buf = readFileSync(file)
  if (ext === '.css') {
    cssRaw += buf.length
    cssGz += gzipSync(buf).length
  } else if (ext === '.js' || ext === '.mjs') jsBytes += buf.length
  else if (['.woff', '.woff2', '.ttf', '.otf', '.eot'].includes(ext)) fontBytes += buf.length
  else if (ext === '.html') {
    const html = buf.toString('utf8')
    if (/<script\b/i.test(html)) fail(`script in ${file}`)
    const re = /<style[^>]*>([\s\S]*?)<\/style>/gi
    let match
    while ((match = re.exec(html))) inline += match[1]
  }
}
const inlineBuf = Buffer.from(inline)
const inlineGz = inlineBuf.length ? gzipSync(inlineBuf).length : 0
const combinedGz = gzipSync(Buffer.concat([
  ...walk(dist).filter((file) => file.endsWith('.css')).map((file) => readFileSync(file)),
  inlineBuf,
])).length
console.log(`validationRan ${validationRan}`)
console.log(`validateVersion ${validateVersion}`)
console.log(`routes ${pages.length}`)
console.log(`css ${cssRaw} B uncompressed, stylesheet gzip ${cssGz} B, inline style ${inlineBuf.length} B (gzip ${inlineGz} B), css+inline gzip ${combinedGz} B`)
console.log(`js ${jsBytes} B`)
console.log(`fonts ${fontBytes} B`)
if (combinedGz > 100 * 1024) fail(`css gzip ${combinedGz} exceeds 100 KB`)
if (jsBytes !== 0 || fontBytes !== 0) fail('js or font budget missed')

const budgets = path.join(root, 'tools', 'budgets.mjs')
if (existsSync(budgets)) {
  const result = spawnSync(process.execPath, [budgets], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  })
  if (result.status !== 0) process.exit(result.status === null ? 1 : result.status)
}
