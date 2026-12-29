import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { checkDist } from './links.mjs'
import { conflictEntries, blockquoteEdgesOk } from '../src/render.mjs'

const root = process.cwd()
const dist = path.resolve(root, process.env.WIKI_DIST_DIR || 'dist')
const qa = path.join(root, 'qa', 'f1')
const shots = path.join(qa, 'screenshots')
mkdirSync(shots, { recursive: true })
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
const failures = []

function walk(dir, acc = []) {
  for (const name of readdirSync(dir).sort()) {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) walk(p, acc)
    else acc.push(p)
  }
  return acc
}

function relOf(file) {
  return path.relative(dist, file).split(path.sep).join('/')
}

function routeType(rel) {
  if (rel === 'index.html') return 'home'
  if (rel === 'frameworks/index.html') return 'frameworks-index'
  if (rel === 'frameworks/kind/judge-service/index.html') return 'kind-judge-service'
  if (rel === 'frameworks/kind/eval-framework/index.html') return 'kind'
  if (rel === 'frameworks/arize-phoenix/index.html') return 'framework-conflict'
  if (rel === 'frameworks/agent-harm/index.html') return 'framework-nulls'
  if (rel === 'metrics/index.html') return 'metrics-index'
  if (rel === 'metrics/category/outcome/index.html') return 'category'
  if (rel === 'metrics/pass-at-k/index.html') return 'metric-formula'
  if (rel === 'metrics/task-success/index.html' || rel === 'metrics/task-completion/index.html') return 'metric-plain'
  if (rel === 'sources/index.html') return 'sources'
  if (rel === 'search/index.html') return 'search'
  if (rel === '404.html') return 'not-found'
  return null
}

function fail(message) {
  failures.push(message)
  console.error(message)
}

function readHtml(rel) {
  return readFileSync(path.join(dist, ...rel.split('/')), 'utf8')
}

const htmlFiles = walk(dist).filter((file) => file.endsWith('.html')).map(relOf).sort()
const linkProblems = checkDist(dist)
writeFileSync(path.join(qa, 'links.txt'), linkProblems.length ? linkProblems.join('\n') : 'ok\n')
if (linkProblems.length) fail(`link check ${linkProblems.length}`)

const phoenix = readHtml('frameworks/arize-phoenix/index.html')
const judgeKind = readHtml('frameworks/kind/judge-service/index.html')
const formula = readHtml('metrics/pass-at-k/index.html')
// Fixture catalogue uses task-success; the shipped catalogue's null-formula metric is task-completion.
const plainRel = existsSync(path.join(dist, 'metrics', 'task-success', 'index.html'))
  ? 'metrics/task-success/index.html'
  : 'metrics/task-completion/index.html'
const plain = readHtml(plainRel)
if (!phoenix.includes('open-source platform')) fail('phoenix missing open-source claim')
if (!phoenix.includes('Elastic License 2.0')) fail('phoenix missing license claim')
if (!/class="[^"]*\bfact-license\b/.test(phoenix)) fail('phoenix license row hidden')
// Derived from the catalogue, not a hard-coded id. A page is a conflict page
// when its framework has at least one renderable conflicts entry (non-empty
// array, field not id / source_ids / conflicts). Zero pages and one page both pass.
const contentDir = path.resolve(root, process.env.WIKI_CONTENT_DIR || 'content')
const catalogue = JSON.parse(readFileSync(path.join(contentDir, 'frameworks.json'), 'utf8'))
const catalogueFrameworks = Array.isArray(catalogue) ? catalogue : (catalogue.frameworks || [])
const expectedConflict = catalogueFrameworks
  .filter((fw) => conflictEntries(fw).length > 0)
  .map((fw) => `frameworks/${fw.id}/index.html`)
  .sort()
const conflictPages = htmlFiles.filter((rel) => readHtml(rel).includes('class="conflict"')).sort()
const conflictLine = `conflict pages [${conflictPages.join(', ') || 'none'}]`
console.log(conflictLine)
if (conflictPages.join('|') !== expectedConflict.join('|')) {
  fail(`${conflictLine}, expected [${expectedConflict.join(', ') || 'none'}]`)
}
for (const rel of expectedConflict) {
  if (!existsSync(path.join(dist, ...rel.split('/')))) {
    fail(`${rel} missing`)
    continue
  }
  const html = readHtml(rel)
  const id = rel.split('/')[1]
  const fw = catalogueFrameworks.find((item) => item.id === id)
  const want = conflictEntries(fw).length
  const got = (html.match(/<aside class="conflict">/g) || []).length
  if (got !== want) fail(`${rel} asides ${got}, expected ${want}`)
  if (!html.includes('>Sources disagree<')) fail(`${rel} missing Sources disagree heading`)
}
// Null fields are omitted, not printed. AgentHarm's website is set in the shipped catalogue, so that row may show.
const nullPages = htmlFiles.filter((rel) => />null<|>undefined</.test(readHtml(rel)))
if (nullPages.length) fail(`rendered null: ${nullPages.join(', ')}`)
// license: null must not render a licence row. Which ids are null comes from
// the catalogue: agent-harm is MIT, so a hard-coded id list false-fails.
for (const fw of catalogueFrameworks) {
  if (fw.license != null) continue
  const rel = `frameworks/${fw.id}/index.html`
  if (!htmlFiles.includes(rel)) continue
  if (/class="[^"]*\bfact-license\b/.test(readHtml(rel))) fail(`${rel} renders a licence row for a null licence`)
}
for (const rel of [
  'frameworks/microsoft-foundry/index.html',
  'frameworks/bedrock-agentcore-evaluations/index.html',
]) {
  if (readHtml(rel).includes('class="fact-repo"')) fail(`${rel} renders a repository row for a null repo`)
}
// Fixture catalogue: empty judge-service kind, with a way back to the index.
// Shipped v2 catalogue: two evidenced entries (no "0 entries" claim).
const judgeEntries = (judgeKind.match(/<article class="entry">/g) || []).length
if (judgeEntries === 0) {
  if (!judgeKind.includes('0 entries') || !judgeKind.includes('All frameworks')) fail('empty kind')
} else {
  if (judgeKind.includes('0 entries')) fail('judge-service claims 0 entries while listing frameworks')
  if (judgeEntries < 2) fail(`judge-service entries ${judgeEntries}, expected 0 or >= 2`)
  if (!judgeKind.includes('bedrock-agentcore-evaluations/index.html')) fail('judge-service missing bedrock-agentcore-evaluations')
  if (!judgeKind.includes('microsoft-foundry/index.html')) fail('judge-service missing microsoft-foundry')
}
if (!formula.includes('class="formula"')) fail('formula hidden')
if (plain.includes('class="formula"')) fail('null formula shown')
// "pdftotext-verified" on the Sources page is the PDF note, not a leaked last_verified field.
const verifiedHits = htmlFiles.filter((rel) => /last verified/i.test(readHtml(rel)))
if (verifiedHits.length) fail(`pages contain last verified: ${verifiedHits.join(', ')}`)
if (htmlFiles.some((rel) => readHtml(rel).includes('2026-11-02'))) fail('last_verified leaked')

// Claim blockquotes are the catalogue quote, not the ±200 window. Chrome phrases
// are the excerpt-chrome set plus the GitHub file-header strings that leaked
// into frozen windows ("Raw Copy raw file", renovate.json, uv.lock).
const BLOCKQUOTE_CHROME = [
  [/Copy page/, 'Copy page'],
  [/Copy Markdown/, 'Copy Markdown'],
  [/On this page/, 'On this page'],
  [/Next steps/, 'Next steps'],
  [/View source|Report an issue/, 'View source / Report an issue'],
  [/Skip to main content/, 'Skip to main content'],
  [/[A-Za-z0-9._-]+\.md History \d+ lines/, 'GitHub blob file header'],
  [/View a markdown version/, 'AWS markdown-version banner'],
  [/DocumentationAmazon/, 'AWS docs breadcrumb banner'],
  [/Raw Copy raw file/, 'Raw Copy raw file'],
  [/renovate\.json/, 'renovate.json'],
  [/uv\.lock/, 'uv.lock'],
]

function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function claimQuotes(fw, sourceById) {
  const out = []
  const push = (id) => {
    const source = sourceById.get(id)
    if (!source) {
      fail(`${fw.id}: missing source ${id}`)
      return
    }
    out.push(source.quote)
  }
  const evidence = fw.evidence || {}
  if (evidence.model) push(evidence.model)
  if (fw.license != null && evidence.license) push(evidence.license)
  const caps = [
    ['capabilities.agents', fw.capabilities && fw.capabilities.agents],
    ['capabilities.trajectory', fw.capabilities && fw.capabilities.trajectory],
    ['capabilities.llm_judge', fw.capabilities && fw.capabilities.llm_judge],
    ['capabilities.human_eval', fw.capabilities && fw.capabilities.human_eval],
  ]
  for (const [key, value] of caps) {
    if (value === false || value === 'none') continue
    if (evidence[key]) push(evidence[key])
  }
  for (const id of [...(fw.metric_ids || [])].sort()) {
    if (fw.metric_evidence && fw.metric_evidence[id]) push(fw.metric_evidence[id])
  }
  return out
}

function metricClaimQuotes(metric) {
  const out = []
  const push = (id) => {
    const source = sourceById.get(id)
    if (!source) {
      fail(`${metric.id}: missing source ${id}`)
      return
    }
    out.push(source.quote)
  }
  const evidence = metric.evidence || {}
  if (evidence.definition) push(evidence.definition)
  if (metric.formula != null && evidence.formula) push(evidence.formula)
  return out
}

function sweepClaimBlockquotes(rel, want) {
  const html = readHtml(rel)
  const texts = [...html.matchAll(/<blockquote>([\s\S]*?)<\/blockquote>/g)].map((match) => decodeEntities(match[1]))
  quoteExpected += want.length
  if (texts.length !== want.length) fail(`${rel} blockquotes ${texts.length}, expected ${want.length}`)
  const n = Math.min(texts.length, want.length)
  let matched = 0
  for (let i = 0; i < n; i++) {
    if (texts[i] === want[i]) {
      quoteMatched++
      matched++
    } else fail(`${rel} blockquote ${i + 1} is not the content quote`)
    if (!blockquoteEdgesOk(texts[i])) {
      midWord++
      fail(`${rel} blockquote ${i + 1} mid-word edge: ${JSON.stringify(texts[i].slice(0, 24))} … ${JSON.stringify(texts[i].slice(-24))}`)
    }
    for (const [re, name] of BLOCKQUOTE_CHROME) {
      if (re.test(texts[i])) {
        chromeHits++
        fail(`${rel} blockquote chrome: ${name}`)
      }
    }
  }
  const outside = html
    .replace(/<div class="claim(?: [^"]*)?">[\s\S]*?<\/div>/g, '')
    .replace(/<li class="claim">[\s\S]*?<\/li>/g, '')
    .replace(/<section class="claim">[\s\S]*?<\/section>/g, '')
  if (outside.includes('<blockquote>')) fail(`${rel} blockquote outside a claim row`)
  return matched
}

const sourcesDoc = JSON.parse(readFileSync(path.join(contentDir, 'sources.json'), 'utf8'))
const catalogueSources = Array.isArray(sourcesDoc) ? sourcesDoc : (sourcesDoc.sources || [])
const sourceById = new Map(catalogueSources.map((source) => [source.id, source]))
let quoteExpected = 0
let quoteMatched = 0
let metricExpected = 0
let metricMatched = 0
let midWord = 0
let chromeHits = 0
let falseFlags = 0
let absentLines = 0
for (const fw of catalogueFrameworks) {
  const caps = fw.capabilities || {}
  if (caps.agents === 'none') falseFlags++
  for (const key of ['trajectory', 'llm_judge', 'human_eval']) {
    if (caps[key] === false) falseFlags++
  }
  const rel = `frameworks/${fw.id}/index.html`
  if (!htmlFiles.includes(rel)) {
    fail(`${rel} missing for blockquote sweep`)
    continue
  }
  const html = readHtml(rel)
  absentLines += (html.match(/not advertised in official sources as of /g) || []).length
  sweepClaimBlockquotes(rel, claimQuotes(fw, sourceById))
}
const metricsDoc = JSON.parse(readFileSync(path.join(contentDir, 'metrics.json'), 'utf8'))
const catalogueMetrics = Array.isArray(metricsDoc) ? metricsDoc : (metricsDoc.metrics || [])
for (const metric of catalogueMetrics) {
  const rel = `metrics/${metric.id}/index.html`
  if (!htmlFiles.includes(rel)) {
    fail(`${rel} missing for blockquote sweep`)
    continue
  }
  const want = metricClaimQuotes(metric)
  const before = quoteExpected
  const matched = sweepClaimBlockquotes(rel, want)
  metricExpected += quoteExpected - before
  metricMatched += matched
}
if (absentLines !== falseFlags) fail(`not advertised ${absentLines}, false flags ${falseFlags}`)
const blockquoteLine = `blockquote sweep ${quoteMatched}/${quoteExpected} metrics ${metricMatched}/${metricExpected} mid-word ${midWord} chrome ${chromeHits} not-advertised ${absentLines}/${falseFlags}`
console.log(blockquoteLine)

const axeSource = readFileSync(path.join(root, 'node_modules', 'axe-core', 'axe.min.js'), 'utf8')
const axeVersion = JSON.parse(readFileSync(path.join(root, 'node_modules', 'axe-core', 'package.json'), 'utf8')).version
const playwrightVersion = JSON.parse(readFileSync(path.join(root, 'node_modules', 'playwright', 'package.json'), 'utf8')).version

const passes = [
  { width: 1280, height: 900, axe: true, shot: true, net: true },
  { width: 360, height: 800, axe: true, shot: true, net: false },
  { width: 768, height: 900, axe: false, shot: false, net: false },
  { width: 640, height: 900, axe: false, shot: false, net: false },
]

const network = {}
const axeResults = {}
const reflow = {}
const contrast = {}
let background = null

if (failures.length) {
  writeFileSync(path.join(qa, 'summary.json'), `${JSON.stringify({ failures }, null, 2)}\n`)
  console.error(`GATE FAIL early ${failures.length}`)
  process.exit(1)
}

async function contrastIncomplete(page) {
  return page.evaluate(async (runTags) => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: runTags } })
    const nodes = r.incomplete.filter((item) => item.id === 'color-contrast')
    return {
      violations: r.violations.length,
      contrast: nodes.reduce((n, item) => n + item.nodes.length, 0),
    }
  }, tags)
}

// Morty's repro: focusing a.skip (off-screen until :focus) makes axe report one
// spurious color-contrast incomplete on .home-mark. Blur must return to baseline.
async function focusSkipRegression(context) {
  const rel = htmlFiles.includes('frameworks/deepeval/index.html')
    ? 'frameworks/deepeval/index.html'
    : 'index.html'
  const page = await context.newPage()
  const client = await context.newCDPSession(page)
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await page.goto(pathToFileURL(path.join(dist, ...rel.split('/'))).href, { waitUntil: 'load' })
  await page.addScriptTag({ content: axeSource })
  const unfocused = await contrastIncomplete(page)
  const focusedEl = await page.evaluate(() => {
    const a = document.querySelector('a.skip')
    if (a) a.focus()
    const el = document.activeElement
    if (!el) return null
    return `${el.tagName.toLowerCase()}.${String(el.className || '').trim()}`
  })
  const focused = await contrastIncomplete(page)
  const blurredEl = await page.evaluate(() => {
    const el = document.activeElement
    if (el && el !== document.body && el !== document.documentElement && typeof el.blur === 'function') el.blur()
    const now = document.activeElement
    return now ? now.tagName.toLowerCase() : 'none'
  })
  const blurred = await contrastIncomplete(page)
  await page.close()
  return {
    rel,
    width: 1280,
    focusedEl,
    blurredEl,
    unfocused: unfocused.contrast,
    focused: focused.contrast,
    blurred: blurred.contrast,
    violations: {
      unfocused: unfocused.violations,
      focused: focused.violations,
      blurred: blurred.violations,
    },
  }
}

// Search page acceptance: with scripting on, typing an exact entry name shows
// that name and no others; with scripting off, every framework, metric, and
// source stays a real link (no hidden attribute, relative href).
async function searchChecks(context, browser) {
  const rel = 'search/index.html'
  const url = pathToFileURL(path.join(dist, ...rel.split('/'))).href
  const expected = catalogueFrameworks.length + catalogueMetrics.length + catalogueSources.length
  const names = catalogueFrameworks.map((fw) => fw.name)
  const query =
    names.find((name) => !catalogueSources.some((s) => s.title.toLowerCase() === name.toLowerCase())) || names[0]

  const page = await context.newPage()
  const errors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  page.on('pageerror', (err) => errors.push(String(err)))
  await page.goto(url, { waitUntil: 'load' })
  const total = await page.evaluate(() => document.querySelectorAll('.search-item a').length)
  const statusBefore = await page.textContent('#search-status')
  await page.fill('#search-q', query)
  const visible = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.search-item'))
      .filter((el) => !el.hidden)
      .map((el) => el.textContent.trim()),
  )
  const hiddenCount = await page.evaluate(
    () => Array.from(document.querySelectorAll('.search-item')).filter((el) => el.hidden).length,
  )
  const statusAfter = await page.textContent('#search-status')
  await page.fill('#search-q', '')
  const restored = await page.evaluate(
    () => Array.from(document.querySelectorAll('.search-item')).filter((el) => !el.hidden).length,
  )
  await page.close()

  const noJsContext = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } })
  const noJsPage = await noJsContext.newPage()
  await noJsPage.goto(url, { waitUntil: 'load' })
  const noJsHrefs = await noJsPage.evaluate(() =>
    Array.from(document.querySelectorAll('.search-item a')).map((a) => a.getAttribute('href')),
  )
  const noJsVisible = await noJsPage.evaluate(
    () => Array.from(document.querySelectorAll('.search-item')).filter((el) => !el.hidden && el.offsetParent !== null).length,
  )
  await noJsContext.close()

  return {
    rel,
    expected,
    total,
    query,
    visible,
    hiddenCount,
    statusBefore,
    statusAfter,
    restored,
    errors,
    noJsLinks: noJsHrefs.length,
    noJsVisible,
    noJsHrefs,
  }
}

let regression = null
const browser = await chromium.launch({ headless: true, args: ['--hide-scrollbars'] })
const browserVersion = browser.version()
try {
  const context = await browser.newContext({ viewport: null })
  regression = await focusSkipRegression(context)
  writeFileSync(path.join(qa, 'focus-regression.json'), `${JSON.stringify(regression, null, 2)}\n`)
  if (regression.focusedEl !== 'a.skip') fail(`focus regression focused ${regression.focusedEl}, expected a.skip`)
  if (regression.violations.unfocused || regression.violations.focused || regression.violations.blurred) {
    fail(`focus regression violations ${JSON.stringify(regression.violations)}`)
  }
  if (regression.blurred !== regression.unfocused) {
    fail(`focus regression blurred ${regression.blurred} !== unfocused baseline ${regression.unfocused}`)
  }
  if (regression.focused !== regression.unfocused + 1) {
    fail(`focus regression focused ${regression.focused} !== unfocused baseline + 1 (${regression.unfocused + 1})`)
  }
  const search = await searchChecks(context, browser)
  writeFileSync(path.join(qa, 'search.json'), `${JSON.stringify(search, null, 2)}\n`)
  if (search.total !== search.expected) fail(`search page lists ${search.total} entries, expected ${search.expected}`)
  if (!search.visible.length) fail(`search exact name ${JSON.stringify(search.query)} showed nothing`)
  const wantName = search.query.trim().toLowerCase().replace(/\s+/g, ' ')
  for (const label of search.visible) {
    const gotName = label.trim().toLowerCase().replace(/\s+/g, ' ')
    if (gotName !== wantName) fail(`search exact name ${JSON.stringify(search.query)} also showed ${JSON.stringify(label)}`)
  }
  if (search.hiddenCount === 0) fail('search did not hide non-matching entries')
  if (search.restored !== search.expected) fail(`search clear restored ${search.restored}, expected ${search.expected}`)
  if (!/^\d+ of \d+ entries$/.test(search.statusAfter.trim())) fail(`search status ${JSON.stringify(search.statusAfter)}`)
  if (search.errors.length) fail(`search console ${search.errors.join(' | ')}`)
  if (search.noJsLinks !== search.expected || search.noJsVisible !== search.expected) {
    fail(`search no-js links ${search.noJsLinks}/${search.noJsVisible}, expected ${search.expected}`)
  }
  for (const href of search.noJsHrefs) {
    if (!href || /^(?:https?:|\/\/|\/)/i.test(href)) fail(`search no-js href ${JSON.stringify(href)}`)
  }
  for (const pass of passes) {
    for (const rel of htmlFiles) {
      const page = await context.newPage()
      const errors = []
      const reqs = []
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text())
      })
      page.on('pageerror', (err) => errors.push(String(err)))
      page.on('request', (req) => reqs.push({ url: req.url(), type: req.resourceType() }))
      const client = await context.newCDPSession(page)
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: pass.width,
        height: pass.height,
        deviceScaleFactor: 1,
        mobile: false,
      })
      const url = pathToFileURL(path.join(dist, ...rel.split('/'))).href
      await page.goto(url, { waitUntil: 'load' })
      const box = await page.evaluate(() => ({
        innerWidth: window.innerWidth,
        scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      }))
      if (box.innerWidth !== pass.width) fail(`${rel} @${pass.width}: innerWidth ${box.innerWidth}`)
      if (box.scrollWidth > box.innerWidth) fail(`${rel} @${pass.width}: scrollWidth ${box.scrollWidth} > ${box.innerWidth}`)
      reflow[`${rel}@${pass.width}`] = box
      if (errors.length) fail(`${rel} @${pass.width}: console ${errors.join(' | ')}`)
      // Contract: exactly one script request on search/index.html, none elsewhere,
      // and that request is the same-origin assets/search.js.
      const scripts = reqs.filter((req) => req.type === 'script')
      const scriptBudget = rel === 'search/index.html' ? 1 : 0
      if (scripts.length !== scriptBudget) fail(`${rel} @${pass.width}: script requests ${scripts.length}, expected ${scriptBudget}`)
      if (rel === 'search/index.html' && scripts.length === 1) {
        const want = pathToFileURL(path.join(dist, 'assets', 'search.js')).href
        if (scripts[0].url !== want) fail(`${rel} @${pass.width}: script ${scripts[0].url}, expected ${want}`)
      }
      const bad = reqs.filter((req) => {
        if (req.url.startsWith('data:')) return false
        if (rel === '404.html') return !req.url.startsWith('file:')
        if (req.type === 'script') return !req.url.startsWith('file:')
        return req.type === 'font' || req.type === 'image' || !req.url.startsWith('file:')
      })
      const sheets = reqs.filter((req) => req.type === 'stylesheet')
      if (bad.length) fail(`${rel} @${pass.width}: requests ${bad.map((req) => req.url).join(' ')}`)
      if (rel !== '404.html' && sheets.length !== 1) fail(`${rel} @${pass.width}: stylesheets ${sheets.length}`)
      if (rel === '404.html' && sheets.length !== 0) fail(`404 stylesheets ${sheets.length}`)
      if (pass.net) network[rel] = reqs.map((req) => ({ url: req.url, type: req.type }))
      if (pass.shot && routeType(rel)) {
        await page.screenshot({ path: path.join(shots, `${routeType(rel)}-${pass.width}.png`), fullPage: true })
      }
      if (rel === 'index.html' && pass.width === 1280) {
        background = await page.evaluate(() => {
          const body = document.body
          const sheet = document.styleSheets[0]
          return {
            bg: getComputedStyle(body).backgroundColor,
            inline: body.getAttribute('style'),
            sheets: document.styleSheets.length,
            href: sheet ? sheet.href : null,
          }
        })
        if (background.inline || background.sheets < 1 || !String(background.href || '').includes('.css')) {
          fail(`background not from stylesheet ${JSON.stringify(background)}`)
        }
        if (background.bg !== 'rgb(231, 238, 242)') fail(`unexpected background ${background.bg}`)
      }
      if (pass.axe) {
        await page.addScriptTag({ content: axeSource })
        const result = await page.evaluate(async (runTags) => {
          const el = document.activeElement
          if (el && el !== document.body && el !== document.documentElement && typeof el.blur === 'function') el.blur()
          const now = document.activeElement
          const activeAtRun = !now
            ? 'none'
            : (now === document.body || now === document.documentElement)
              ? now.tagName.toLowerCase()
              : `${now.tagName.toLowerCase()}.${String(now.className || '').trim()}`
          const r = await window.axe.run(document, { runOnly: { type: 'tag', values: runTags } })
          const slim = (list) => list.map((item) => ({
            id: item.id,
            impact: item.impact,
            help: item.help,
            nodes: item.nodes.slice(0, 8).map((node) => ({ target: node.target, html: node.html, failureSummary: node.failureSummary || '' })),
          }))
          const contrastNodes = r.incomplete
            .filter((item) => item.id === 'color-contrast')
            .flatMap((item) => item.nodes)
          const skipOverlap = contrastNodes.filter((node) => {
            const target = (node.target || []).join(' ')
            return target.includes('home-mark') || String(node.html || '').includes('home-mark')
          }).length
          return {
            violations: slim(r.violations),
            incomplete: slim(r.incomplete),
            activeAtRun,
            contrastIncomplete: contrastNodes.length,
            skipOverlap,
          }
        }, tags)
        axeResults[`${rel}@${pass.width}`] = result
        if (result.activeAtRun !== 'body' && result.activeAtRun !== 'html') {
          fail(`${rel} @${pass.width}: axe ran while focused (${result.activeAtRun})`)
        }
        if (result.violations.length) {
          fail(`${rel} @${pass.width}: axe ${result.violations.map((item) => item.id).join(', ')}`)
        }
        if (pass.width === 1280 && routeType(rel)) {
          contrast[rel] = await page.evaluate(() => {
            function lin(c) { return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
            function L(rgb) {
              const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgb)
              if (!m) return null
              return 0.2126 * lin(+m[1] / 255) + 0.7152 * lin(+m[2] / 255) + 0.0722 * lin(+m[3] / 255)
            }
            function cr(a, b) {
              const x = L(a)
              const y = L(b)
              if (x == null || y == null) return null
              return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
            }
            function bgOf(el) {
              let node = el
              while (node) {
                const c = getComputedStyle(node).backgroundColor
                if (c && c !== 'transparent' && !/,\s*0\)/.test(c)) return c
                node = node.parentElement
              }
              return getComputedStyle(document.body).backgroundColor
            }
            const rows = []
            const body = getComputedStyle(document.body)
            rows.push({ name: 'text', ratio: cr(body.color, body.backgroundColor), bar: 4.5 })
            const link = document.querySelector('main a:not(.skip)')
            if (link) {
              rows.push({ name: 'link', ratio: cr(getComputedStyle(link).color, bgOf(link)), bar: 4.5 })
              link.focus()
              const ring = getComputedStyle(link)
              rows.push({ name: 'focus', ratio: cr(ring.outlineColor, bgOf(link)), bar: 3, outline: ring.outlineStyle })
              if (typeof link.blur === 'function') link.blur()
            }
            const conflict = document.querySelector('.conflict')
            if (conflict) {
              const c = getComputedStyle(conflict)
              rows.push({ name: 'conflict', ratio: cr(c.color, c.backgroundColor), bar: 4.5 })
            }
            const badge = document.querySelector('.badge')
            if (badge) {
              const c = getComputedStyle(badge)
              rows.push({ name: 'badge', ratio: cr(c.color, c.backgroundColor), bar: 4.5 })
            }
            // axe ignores pseudo-elements. Measure ::before/::after only when content is one quoted string.
            function quotedContent(value) {
              if (!value || value === 'none' || value === 'normal') return ''
              const m = /^"([^"]*)"$/.exec(value)
              return m ? m[1] : null
            }
            for (const el of document.querySelectorAll('body *')) {
              for (const pseudo of ['::before', '::after']) {
                const cs = getComputedStyle(el, pseudo)
                const text = quotedContent(cs.content)
                if (text == null || !text.trim()) continue
                if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue
                const own = cs.backgroundColor
                const bg = own && own !== 'transparent' && !/,\s*0\)/.test(own) ? own : bgOf(el)
                const cls = String(el.className || '').trim().split(/\s+/).filter(Boolean).join('.')
                rows.push({
                  name: `pseudo ${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${pseudo}`,
                  ratio: cr(cs.color, bg),
                  bar: 4.5,
                  content: text,
                })
              }
            }
            return rows
          })
          for (const row of contrast[rel]) {
            if (row.ratio != null && row.ratio < row.bar) fail(`${rel} contrast ${row.name} ${row.ratio.toFixed(2)} < ${row.bar}`)
          }
        }
      }
      await page.close()
    }
  }
  await context.close()
} finally {
  await browser.close()
}

function start(cmd, args, cwd, ready) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let buf = ''
    let settled = false
    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(new Error(`${cmd} timed out: ${buf.slice(0, 400)}`))
    }, 20000)
    const onData = (chunk) => {
      buf += chunk.toString()
      if (ready.test(buf)) finish(null, child)
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('error', (err) => finish(err))
    child.on('exit', (code) => finish(new Error(`${cmd} exited ${code}: ${buf.slice(0, 400)}`)))
  })
}

const httpBin = path.join(root, 'node_modules', 'http-server', 'bin', 'http-server')
const httpPort = 18765
let httpChild
try {
  httpChild = await start(process.execPath, [httpBin, dist, '-p', String(httpPort), '-c-1'], root, /Available on/i)
  const deep = await fetch(`http://127.0.0.1:${httpPort}/frameworks/arize-phoenix/index.html`)
  const deepBody = await deep.text()
  if (deep.status !== 200 || !deepBody.includes('Phoenix</h1>')) fail(`http deep ${deep.status} ${deepBody.includes('Phoenix')}`)
  const searchHttp = await fetch(`http://127.0.0.1:${httpPort}/search/index.html`)
  if (searchHttp.status !== 200) fail(`http search ${searchHttp.status}`)
  const metric = await fetch(`http://127.0.0.1:${httpPort}/metrics/pass-at-k/index.html`)
  if (metric.status !== 200) fail(`http metric ${metric.status}`)
  const missing = await fetch(`http://127.0.0.1:${httpPort}/not-a-page`)
  const missingBody = await missing.text()
  const file404 = readFileSync(path.join(dist, '404.html'), 'utf8')
  writeFileSync(path.join(qa, 'http-404.json'), JSON.stringify({
    status: missing.status,
    matchesFile: missingBody === file404,
    hasMarker: missingBody.includes('Page not found'),
    hasHome: missingBody.includes('href="/index.html"'),
  }, null, 2))
  if (!missingBody.includes('Page not found') || !missingBody.includes('href="/index.html"')) fail(`http 404 body status ${missing.status}`)
} catch (err) {
  fail(`http-server ${err.message}`)
} finally {
  if (httpChild) httpChild.kill()
}

const pythons = ['python3', 'python']
let pyNote = 'python not found'
for (const bin of pythons) {
  try {
    const child = await start(bin, ['-u', '-m', 'http.server', '8877'], dist, /Serving HTTP/)
    try {
      const deep = await fetch('http://127.0.0.1:8877/frameworks/arize-phoenix/index.html')
      const missing = await fetch('http://127.0.0.1:8877/not-a-page')
      const body = await missing.text()
      writeFileSync(path.join(qa, 'python-404-body.html'), body)
      const searchDeep = await fetch('http://127.0.0.1:8877/search/index.html')
      const searchQuery = await fetch('http://127.0.0.1:8877/search/index.html?q=DeepEval')
      const searchQueryBody = await searchQuery.text()
      pyNote = `${bin} deep ${deep.status}; search ${searchDeep.status}; unknown ${missing.status}; own body (not 404.html): ${!body.includes('That path is not in this wiki.')}`
      if (deep.status !== 200) fail(`python deep ${deep.status}`)
      if (searchDeep.status !== 200) fail(`python search ${searchDeep.status}`)
      // Static host: ?q= is ignored and the full list still ships (no query endpoint).
      if (searchQuery.status !== 200 || !searchQueryBody.includes('Pydantic Evals')) fail(`python search query ${searchQuery.status}`)
    } finally {
      child.kill()
    }
    break
  } catch (err) {
    pyNote = `${bin} failed: ${err.message}`
  }
}
writeFileSync(path.join(qa, 'python-server.txt'), `${pyNote}\n`)

writeFileSync(path.join(qa, 'network.json'), `${JSON.stringify(network, null, 2)}\n`)
writeFileSync(path.join(qa, 'axe.json'), `${JSON.stringify(axeResults, null, 2)}\n`)
writeFileSync(path.join(qa, 'reflow.json'), `${JSON.stringify(reflow, null, 2)}\n`)
writeFileSync(path.join(qa, 'contrast.json'), `${JSON.stringify(contrast, null, 2)}\n`)
writeFileSync(path.join(qa, 'background.json'), `${JSON.stringify(background, null, 2)}\n`)
const versions = {
  node: process.version,
  axe: axeVersion,
  playwright: playwrightVersion,
  browser: browserVersion,
  httpServer: JSON.parse(readFileSync(path.join(root, 'node_modules', 'http-server', 'package.json'), 'utf8')).version,
}
writeFileSync(path.join(qa, 'versions.json'), `${JSON.stringify(versions, null, 2)}\n`)
let contrastTotal = 0
let spurious = 0
const spuriousAt = []
for (const [key, result] of Object.entries(axeResults)) {
  contrastTotal += result.contrastIncomplete || 0
  if (result.skipOverlap) {
    spurious += result.skipOverlap
    spuriousAt.push(key)
  }
}
if (regression) {
  const controlKey = `${regression.rel}@1280`
  const suiteCount = (axeResults[controlKey] && axeResults[controlKey].contrastIncomplete) || 0
  if (suiteCount !== regression.unfocused) {
    fail(`${controlKey} contrast incompletes ${suiteCount} !== unfocused baseline ${regression.unfocused}`)
  }
}
if (spurious) fail(`spurious skip-focus contrast incompletes ${spurious}: ${spuriousAt.slice(0, 8).join(', ')}`)
writeFileSync(path.join(qa, 'summary.json'), `${JSON.stringify({ failures, routes: htmlFiles, python: pyNote, background, regression, contrastIncomplete: contrastTotal, spuriousContrast: spurious }, null, 2)}\n`)
if (failures.length) {
  console.error(`GATE FAIL ${failures.length}`)
  process.exit(1)
}
console.log(`GATE OK ${htmlFiles.length} routes`)
console.log(blockquoteLine)
console.log(`contrast incompletes ${contrastTotal} spurious ${spurious} baseline ${regression ? regression.unfocused : 'n/a'} -> focused ${regression ? regression.focused : 'n/a'} -> blurred ${regression ? regression.blurred : 'n/a'}`)
console.log(pyNote)
console.log(JSON.stringify(versions))
