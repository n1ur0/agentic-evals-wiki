import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { checkDist } from './links.mjs'

const root = process.cwd()
const dist = path.join(root, 'dist')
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
  if (rel === 'frameworks/kind/judge-service/index.html') return 'kind-empty'
  if (rel === 'frameworks/kind/eval-framework/index.html') return 'kind'
  if (rel === 'frameworks/arize-phoenix/index.html') return 'framework-conflict'
  if (rel === 'frameworks/agent-harm/index.html') return 'framework-nulls'
  if (rel === 'metrics/index.html') return 'metrics-index'
  if (rel === 'metrics/category/outcome/index.html') return 'category'
  if (rel === 'metrics/pass-at-k/index.html') return 'metric-formula'
  if (rel === 'metrics/task-success/index.html') return 'metric-plain'
  if (rel === 'sources/index.html') return 'sources'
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
const harm = readHtml('frameworks/agent-harm/index.html')
const empty = readHtml('frameworks/kind/judge-service/index.html')
const formula = readHtml('metrics/pass-at-k/index.html')
const plain = readHtml('metrics/task-success/index.html')
const promptfoo = readHtml('frameworks/promptfoo/index.html')
if (!phoenix.includes('sources disagree')) fail('phoenix missing sources disagree')
if (!phoenix.includes('open-source platform')) fail('phoenix missing open-source claim')
if (!phoenix.includes('Elastic License 2.0')) fail('phoenix missing license claim')
if (!phoenix.includes('class="fact-license"')) fail('phoenix license row hidden')
if (harm.includes('class="fact-license"') || harm.includes('class="fact-website"')) fail('agent-harm showed a null field')
if (/>null</.test(harm)) fail('agent-harm rendered null')
if (harm.includes('sources disagree')) fail('agent-harm false conflict')
if (promptfoo.includes('sources disagree')) fail('promptfoo false conflict')
if (!empty.includes('0 entries') || !empty.includes('All frameworks')) fail('empty kind')
if (!formula.includes('class="formula"')) fail('formula hidden')
if (plain.includes('class="formula"')) fail('null formula shown')
if (htmlFiles.some((rel) => /last verified|verified/i.test(readHtml(rel)) && rel)) {
  const hits = htmlFiles.filter((rel) => /verified/i.test(readHtml(rel)))
  if (hits.length) fail(`pages contain verified: ${hits.join(', ')}`)
}
if (htmlFiles.some((rel) => readHtml(rel).includes('2026-11-02'))) fail('last_verified leaked')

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

const browser = await chromium.launch({ headless: true, args: ['--hide-scrollbars'] })
const browserVersion = browser.version()
try {
  const context = await browser.newContext({ viewport: null })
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
      const bad = reqs.filter((req) => {
        if (req.url.startsWith('data:')) return false
        if (rel === '404.html') return !req.url.startsWith('file:')
        return req.type === 'script' || req.type === 'font' || req.type === 'image' || !req.url.startsWith('file:')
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
          const r = await window.axe.run(document, { runOnly: { type: 'tag', values: runTags } })
          const slim = (list) => list.map((item) => ({
            id: item.id,
            impact: item.impact,
            help: item.help,
            nodes: item.nodes.slice(0, 8).map((node) => ({ target: node.target, html: node.html, failureSummary: node.failureSummary || '' })),
          }))
          return { violations: slim(r.violations), incomplete: slim(r.incomplete) }
        }, tags)
        axeResults[`${rel}@${pass.width}`] = result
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
            const link = document.querySelector('main a')
            if (link) {
              rows.push({ name: 'link', ratio: cr(getComputedStyle(link).color, bgOf(link)), bar: 4.5 })
              link.focus()
              const ring = getComputedStyle(link)
              rows.push({ name: 'focus', ratio: cr(ring.outlineColor, bgOf(link)), bar: 3, outline: ring.outlineStyle })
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
  if (deep.status !== 200 || !deepBody.includes('<h1>Phoenix</h1>')) fail(`http deep ${deep.status}`)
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
    const child = await start(bin, ['-m', 'http.server', '8877'], dist, /Serving HTTP/)
    try {
      const deep = await fetch('http://127.0.0.1:8877/frameworks/arize-phoenix/index.html')
      const missing = await fetch('http://127.0.0.1:8877/not-a-page')
      const body = await missing.text()
      writeFileSync(path.join(qa, 'python-404-body.html'), body)
      pyNote = `${bin} deep ${deep.status}; unknown ${missing.status}; own body (not 404.html): ${!body.includes('That path is not in this wiki.')}`
      if (deep.status !== 200) fail(`python deep ${deep.status}`)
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
writeFileSync(path.join(qa, 'summary.json'), `${JSON.stringify({ failures, routes: htmlFiles, python: pyNote, background }, null, 2)}\n`)
if (failures.length) {
  console.error(`GATE FAIL ${failures.length}`)
  process.exit(1)
}
console.log(`GATE OK ${htmlFiles.length} routes`)
console.log(pyNote)
console.log(JSON.stringify(versions))
