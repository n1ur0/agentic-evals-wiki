import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

const HINTS = new Set(['prefetch', 'preconnect', 'dns-prefetch', 'modulepreload'])

function walk(dir, acc = []) {
  for (const name of readdirSync(dir).sort()) {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) walk(p, acc)
    else acc.push(p)
  }
  return acc
}

function decodeAttr(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

function parseTags(html) {
  const stripped = html.replace(/<!--[\s\S]*?-->/g, '')
  const tags = []
  const re = /<([a-zA-Z][\w:-]*)\b([^>]*)>/g
  let m
  while ((m = re.exec(stripped))) {
    const attrs = {}
    const are = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
    let a
    while ((a = are.exec(m[2]))) attrs[a[1].toLowerCase()] = decodeAttr(a[2] ?? a[3] ?? '')
    tags.push({ tag: m[1].toLowerCase(), attrs })
  }
  return tags
}

function hasFilename(urlPath) {
  const base = urlPath.split('/').pop()
  return Boolean(base && base.includes('.'))
}

function inspect(html, fromFile, distDir) {
  const issues = []
  const tags = parseTags(html)
  const scriptTags = tags.filter((t) => t.tag === 'script')
  // The search page carries exactly one same-origin external script. Every
  // other page carries none. An inline body on any page is rejected.
  if (fromFile === 'search/index.html') {
    if (scriptTags.length !== 1) issues.push({ kind: 'script', value: `${scriptTags.length} <script> tags, expected 1` })
    for (const tag of scriptTags) {
      if (!tag.attrs.src) issues.push({ kind: 'script', value: '<script> without src' })
    }
  } else if (scriptTags.length) {
    issues.push({ kind: 'script', value: '<script' })
  }
  if (scriptTags.length) {
    const bodies = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)]
      .map((m) => m[1])
      .filter((body) => body.trim())
    if (bodies.length) issues.push({ kind: 'inline-script', value: '<script> body' })
  }
  if (/\son[a-z]+\s*=/i.test(html)) issues.push({ kind: 'inline-handler', value: 'on*' })
  if (fromFile !== '404.html' && /<style[\s>]/i.test(html)) issues.push({ kind: 'inline-style', value: '<style' })

  for (const { tag, attrs } of tags) {
    const rel = (attrs.rel || '').toLowerCase()
    if (rel.split(/\s+/).some((part) => HINTS.has(part))) {
      issues.push({ kind: 'prefetch-hint', value: rel })
    }
    const url = attrs.href || attrs.src
    if (!url) continue
    const isAnchor = tag === 'a'
    if (url.startsWith('javascript:')) {
      issues.push({ kind: 'javascript-url', value: url })
      continue
    }
    if (!isAnchor) {
      if (url.startsWith('data:') || url.startsWith('blob:')) continue
      if (/^https?:\/\//i.test(url) || url.startsWith('//')) {
        issues.push({ kind: 'third-party-subresource', value: url })
        continue
      }
    } else if (/^(https?:|mailto:|tel:)/i.test(url)) {
      continue
    } else if (url.startsWith('//')) {
      issues.push({ kind: 'protocol-relative', value: url })
      continue
    }
    if (url.startsWith('#')) continue
    const noHash = url.split('#')[0].split('?')[0]
    if (noHash === '') continue
    if (noHash.startsWith('/')) {
      issues.push({ kind: 'leading-slash', value: noHash })
      continue
    }
    if (!hasFilename(noHash)) {
      issues.push({ kind: 'directory-target', value: url })
      continue
    }
    const fromDir = path.posix.dirname(fromFile)
    const resolved = path.posix.normalize(path.posix.join(fromDir, noHash))
    if (resolved.startsWith('..') || path.posix.isAbsolute(resolved)) {
      issues.push({ kind: 'missing-target', value: url })
      continue
    }
    const target = path.join(distDir, ...resolved.split('/'))
    if (!existsSync(target) || statSync(target).isDirectory()) {
      issues.push({ kind: 'missing-target', value: `${url} -> ${resolved}` })
    }
  }
  return issues
}

export function checkDist(distDir) {
  const problems = []
  const files = walk(distDir).filter((f) => f.endsWith('.html'))
  const rels = new Set(files.map((f) => path.relative(distDir, f).split(path.sep).join('/')))
  if (!rels.has('404.html')) problems.push('404.html: missing')

  for (const abs of files) {
    const rel = path.relative(distDir, abs).split(path.sep).join('/')
    const html = readFileSync(abs, 'utf8')
    const issues = inspect(html, rel, distDir)
    if (rel === '404.html') {
      const leading = issues.filter((i) => i.kind === 'leading-slash')
      const other = issues.filter((i) => i.kind !== 'leading-slash')
      const hasStyle = /<style[\s>]/i.test(html)
      const home = leading.length === 1 && leading[0].value === '/index.html'
      const externalCss = /<link\b[^>]*stylesheet/i.test(html)
      if (!hasStyle || !home || externalCss || other.length) {
        const detail = other.map((i) => `${i.kind}:${i.value}`).join('; ') || 'none'
        problems.push(`404.html: inverse assertion failed (style=${hasStyle}, home=${home}, externalCss=${externalCss}, other=${detail})`)
      }
    } else {
      for (const i of issues) problems.push(`${rel}: ${i.kind}: ${i.value}`)
    }
  }
  return problems
}
