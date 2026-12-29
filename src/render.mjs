import path from 'node:path'

export const KINDS = ['benchmark-harness', 'eval-framework', 'judge-service', 'observability']
export const CATEGORIES = ['efficiency', 'judge-quality', 'outcome', 'process', 'safety']

const LABELS = {
  'benchmark-harness': 'Benchmark harness',
  'eval-framework': 'Eval framework',
  'judge-service': 'Judge service',
  observability: 'Observability',
  efficiency: 'Efficiency',
  'judge-quality': 'Judge quality',
  outcome: 'Outcome',
  process: 'Process',
  safety: 'Safety',
}

const TIERS = {
  'official-docs': 'Official docs',
  'official-repo': 'Official repo',
  'official-blog': 'Official blog',
  'third-party': 'Third party',
}

const ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Crect width='16' height='16' fill='%230f3d56'/%3E%3C/svg%3E"

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]))
}

// Claim quotes escape only the three characters that would break text content.
// Apostrophes and non-ASCII stay as characters (a quote is not an attribute).
function textEsc(value) {
  return String(value).replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]))
}

const EDGE_WORD = /[\p{L}\p{N}]/u

// A claim blockquote is a whole quote, not a ±200 cut. The first token starts
// a word (length >= 2, a single A/a/I, or a single capital before a hyphen, as
// in "G-Eval"); the last character ends a word or a sentence.
// Conservative on purpose: a real quote that ends in "," or "[1]", or that
// starts "e.g." / "e-mail", is reported as a mid-word edge. That is a false
// red at freeze, never a false green. Refine in a later wave.
export function blockquoteEdgesOk(text) {
  const t = String(text ?? '').trim()
  if (!t) return false
  const body = t.replace(/^[\s"'“‘«(\[]+/u, '')
  const first = body[0]
  if (!first || !EDGE_WORD.test(first)) return false
  const firstWord = (body.match(/^([\p{L}\p{N}]+)/u) || [])[1]
  const hyphenated = body[firstWord.length] === '-'
  const startOk =
    firstWord.length >= 2 ||
    (/^[A-Z]$/.test(firstWord) && hyphenated) ||
    /^[aAiI]$/.test(firstWord) ||
    /^\p{N}/u.test(firstWord)
  if (!startOk) return false
  const last = t.at(-1)
  const endWord = (t.match(/([\p{L}\p{N}]+)[^\p{L}\p{N}]*$/u) || [])[1] || ''
  const endPunct = /[.!?…;:)"'”’]/.test(last)
  return endPunct || EDGE_WORD.test(last) && (/\p{N}/u.test(last) || endWord.length >= 2 || /^[aAiI]$/.test(endWord))
}

function byId(a, b) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function relHref(fromFile, toFile) {
  const rel = path.posix.relative(path.posix.dirname(fromFile), toFile)
  return rel === '' ? path.posix.basename(toFile) : rel
}

function label(slug) {
  return LABELS[slug] || slug
}

function day(value) {
  const text = String(value ?? '')
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null
}

function maxFetched(ids, excerpts) {
  let max = null
  for (const id of ids) {
    const ex = excerpts.get(id)
    const d = day(ex && ex.fetchedAt)
    if (d && (max === null || d > max)) max = d
  }
  return max
}

function stringValues(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
  const out = []
  for (const value of Object.values(obj)) {
    if (typeof value === 'string' && value) out.push(value)
  }
  return out
}

// evidence.* and metric_evidence.* values are source ids. The page date is the
// max over source_ids ∪ those ids. They have to be a subset of source_ids too,
// or the build fails — the two maxima then coincide by construction.
export function evidenceSourceIds(record) {
  return [...stringValues(record && record.evidence), ...stringValues(record && record.metric_evidence)]
}

export function assertEvidenceInSourceIds(record, kind) {
  const cited = new Set(Array.isArray(record.source_ids) ? record.source_ids : [])
  const missing = []
  const ev = record && record.evidence && typeof record.evidence === 'object' && !Array.isArray(record.evidence) ? record.evidence : {}
  for (const [key, value] of Object.entries(ev)) {
    if (typeof value === 'string' && value && !cited.has(value)) missing.push(`evidence.${key}=${value}`)
  }
  const me = record && record.metric_evidence && typeof record.metric_evidence === 'object' && !Array.isArray(record.metric_evidence) ? record.metric_evidence : {}
  for (const [key, value] of Object.entries(me)) {
    if (typeof value === 'string' && value && !cited.has(value)) missing.push(`metric_evidence.${key}=${value}`)
  }
  if (missing.length) {
    throw new Error(`${kind} ${record.id}: evidence source missing from source_ids: ${missing.join(', ')}`)
  }
}

export function fetchedIds(record, kind) {
  assertEvidenceInSourceIds(record, kind)
  const cited = Array.isArray(record.source_ids) ? record.source_ids : []
  return [...cited, ...evidenceSourceIds(record)]
}

export function pageFetched(record, excerpts, kind) {
  return maxFetched(fetchedIds(record, kind), excerpts)
}

function aggregateFetched(records, excerpts, kind) {
  const ids = []
  for (const record of records) ids.push(...fetchedIds(record, kind))
  return maxFetched(ids, excerpts)
}

// Rendered asides come only from framework.conflicts. A field that names the
// record itself (id, source_ids, conflicts) is a valid path for the validator
// and is not a claim about catalogue content, so those entries are skipped.
export const CONFLICT_META_FIELDS = new Set(['id', 'source_ids', 'conflicts'])

export function conflictEntries(fw) {
  const entries = Array.isArray(fw && fw.conflicts) ? fw.conflicts : []
  return entries.filter((entry) => entry && typeof entry === 'object' && !CONFLICT_META_FIELDS.has(entry.field))
}

function shell({ title, fromFile, cssFile, current, crumbs, main, fetched, hasPerspectives = false, script = null }) {
  const home = relHref(fromFile, 'index.html')
  const sections = [
    ['frameworks', 'Frameworks', relHref(fromFile, 'frameworks/index.html')],
    ['metrics', 'Metrics', relHref(fromFile, 'metrics/index.html')],
    ['sources', 'Sources', relHref(fromFile, 'sources/index.html')],
  ]
  if (hasPerspectives) sections.push(['perspectives', 'Perspectives', relHref(fromFile, 'perspectives/index.html')])
  sections.push(['search', 'Search', relHref(fromFile, 'search/index.html')])
  const nav = sections
    .map(([key, text, href]) => `<a href="${esc(href)}"${current === key ? ' aria-current="page"' : ''}>${text}</a>`)
    .join('')
  const foot = fetched ? `<footer class="site-footer"><p>fetched ${esc(fetched)}</p></footer>` : ''
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<link rel="icon" href="${ICON}">
<link rel="stylesheet" href="${esc(relHref(fromFile, cssFile))}">
${script ? `<script src="${esc(relHref(fromFile, script))}" defer></script>\n` : ''}</head>
<body>
<a class="skip" href="#content">Skip to content</a>
<header class="site-header">
<a class="home-mark" href="${esc(home)}"${current === 'home' ? ' aria-current="page"' : ''}>Agentic Evals Wiki</a>
<nav aria-label="Sections">${nav}</nav>
</header>
<main id="content">
${crumbs || ''}
${main}
</main>
${foot}
</body>
</html>
`
}

function crumbNav(fromFile, items) {
  const lis = items
    .map((item) => `<li><a href="${esc(relHref(fromFile, item.file))}">${esc(item.label)}</a></li>`)
    .join('')
  return `<nav aria-label="Breadcrumb"><ol class="crumbs">${lis}</ol></nav>`
}

function sourceBits(s) {
  return `<blockquote>${textEsc(s.quote)}</blockquote><details class="context"><summary>Context</summary><p>${textEsc(s.excerpt)}</p></details><p><a class="source-link" href="${esc(s.url)}">source: ${esc(s.title)}</a></p>`
}

function absentFlag(name, source) {
  const date = day(source.fetchedAt) || ''
  return `<div class="claim-absent"><dt>${esc(name)}</dt><dd>no<p class="muted">not advertised in official sources as of ${esc(date)}</p></dd></div>`
}

function noteHtml(label, value) {
  return value ? `<p class="note"><strong>${esc(label)}:</strong> ${esc(value)}</p>` : ''
}

function kindNav(fromFile, frameworks) {
  const links = KINDS.map((kind) => {
    const n = frameworks.filter((fw) => fw.kind === kind).length
    const href = relHref(fromFile, `frameworks/kind/${kind}/index.html`)
    return `<a href="${esc(href)}">${esc(label(kind))} <span class="count">${n}</span></a>`
  }).join('')
  return `<nav class="index-nav" aria-label="Framework kinds">${links}</nav>`
}

function categoryNav(fromFile, metrics) {
  const links = CATEGORIES.map((category) => {
    const n = metrics.filter((m) => m.category === category).length
    const href = relHref(fromFile, `metrics/category/${category}/index.html`)
    return `<a href="${esc(href)}">${esc(label(category))} <span class="count">${n}</span></a>`
  }).join('')
  return `<nav class="index-nav" aria-label="Metric categories">${links}</nav>`
}

function emptyBlock(href, text) {
  return `<p class="empty">0 entries</p><p><a href="${esc(href)}">${esc(text)}</a></p>`
}

// Perspective prose links to catalogue entries with a small inline form:
// [Label](metric:g-eval) or [Label](fw:opik). Targets must resolve to an
// existing framework or metric page, so a renamed id fails the build instead
// of leaving a dead link in an editorial page.
const PERSPECTIVE_LINK = /\[([^\]]+)\]\((fw|metric):([a-z0-9]+(?:-[a-z0-9]+)*)\)/g

function inlineText(text, fromFile, refs) {
  const source = String(text)
  let out = ''
  let last = 0
  let match
  PERSPECTIVE_LINK.lastIndex = 0
  while ((match = PERSPECTIVE_LINK.exec(source))) {
    out += esc(source.slice(last, match.index))
    const [, label, kind, id] = match
    const target = refs[kind].get(id)
    if (!target) throw new Error(`perspective: unknown ${kind} target ${JSON.stringify(id)}`)
    out += `<a href="${esc(relHref(fromFile, target))}">${esc(label)}</a>`
    last = match.index + match[0].length
  }
  out += esc(source.slice(last))
  return out
}

function perspectiveTable(table, fromFile, refs) {
  const head = (table.head || []).map((cell) => `<th scope="col">${inlineText(cell, fromFile, refs)}</th>`).join('')
  const rows = (table.rows || [])
    .map((row) => `<tr>${row.map((cell) => `<td>${inlineText(cell, fromFile, refs)}</td>`).join('')}</tr>`)
    .join('')
  return `<div class="table-wrap"><table class="perspective-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`
}

export function renderAll(data, opts) {
  const cssFile = opts.cssFile
  const normaliseUrl = opts.normaliseUrl
  const frameworks = [...data.frameworks].sort(byId)
  const metrics = [...data.metrics].sort(byId)
  const sources = [...data.sources].sort(byId)
  const excerpts = data.excerpts
  const sourceById = new Map(sources.map((s) => [s.id, s]))
  const metricById = new Map(metrics.map((m) => [m.id, m]))

  function pack(id) {
    const s = sourceById.get(id)
    if (!s) throw new Error(`missing source ${id}`)
    const ex = excerpts.get(id)
    if (!ex) throw new Error(`missing excerpt ${id}`)
    return {
      ...s,
      excerpt: ex.excerpt,
      fetchedAt: ex.fetchedAt,
      rendering: ex.rendering,
      status: ex.status,
      normalUrl: normaliseUrl(s.url),
    }
  }

  const pages = []

  function add(file, html) {
    pages.push({ file, html })
  }

  const perspectives = [...(data.perspectives || [])].sort(byId)
  const shellFor = (args) => shell({ ...args, hasPerspectives: perspectives.length > 0 })

  const homeFile = 'index.html'
  const tocItems = frameworks.length + metrics.length
  const toc = tocItems
    ? `<details class="toc"><summary>Contents</summary><div class="toc-cols"><section><h2>Frameworks</h2><ul>${frameworks
        .map((fw) => `<li><a href="${esc(relHref(homeFile, `frameworks/${fw.id}/index.html`))}">${esc(fw.name)}</a></li>`)
        .join('')}</ul></section><section><h2>Metrics</h2><ul>${metrics
        .map((m) => `<li><a href="${esc(relHref(homeFile, `metrics/${m.id}/index.html`))}">${esc(m.name)}</a></li>`)
        .join('')}</ul></section></div></details>`
    : ''
  const homeCounts =
    frameworks.length === 0 && metrics.length === 0
      ? '<p class="empty">0 entries</p>'
      : `<p class="counts">${frameworks.length} frameworks, ${metrics.length} metrics, ${sources.length} sources.</p>`
  add(
    homeFile,
    shellFor({
      title: 'Agentic Evals Wiki',
      fromFile: homeFile,
      cssFile,
      current: 'home',
      fetched: maxFetched(sources.map((s) => s.id), excerpts),
      main: `<h1>Agentic Evals Wiki</h1>
<p class="lede">A read-only catalogue of the frameworks that evaluate AI agents and the metrics they implement.</p>
${homeCounts}
${kindNav(homeFile, frameworks)}
${categoryNav(homeFile, metrics)}
${toc}`,
    }),
  )

  const fwIndex = 'frameworks/index.html'
  const fwList = frameworks
    .map(
      (fw) => `<article class="entry"><h2><a href="${esc(relHref(fwIndex, `frameworks/${fw.id}/index.html`))}">${esc(fw.name)}</a></h2><p>${esc(fw.summary)}</p><p class="meta">${esc(fw.org)}</p></article>`,
    )
    .join('')
  add(
    fwIndex,
    shellFor({
      title: 'Frameworks | Agentic Evals Wiki',
      fromFile: fwIndex,
      cssFile,
      current: 'frameworks',
      crumbs: crumbNav(fwIndex, [{ file: 'index.html', label: 'Home' }]),
      fetched: aggregateFetched(frameworks, excerpts, 'framework'),
      main: `<h1>Frameworks</h1>
${kindNav(fwIndex, frameworks)}
${frameworks.length ? fwList : emptyBlock(relHref(fwIndex, 'index.html'), 'Home')}`,
    }),
  )

  for (const kind of KINDS) {
    const file = `frameworks/kind/${kind}/index.html`
    const rows = frameworks.filter((fw) => fw.kind === kind)
    const list = rows
      .map(
        (fw) => `<article class="entry"><h2><a href="${esc(relHref(file, `frameworks/${fw.id}/index.html`))}">${esc(fw.name)}</a></h2><p>${esc(fw.summary)}</p><p class="meta">${esc(fw.org)}</p></article>`,
      )
      .join('')
    add(
      file,
      shellFor({
        title: `${label(kind)} | Agentic Evals Wiki`,
        fromFile: file,
        cssFile,
        current: 'frameworks',
        crumbs: crumbNav(file, [
          { file: 'index.html', label: 'Home' },
          { file: 'frameworks/index.html', label: 'Frameworks' },
        ]),
        fetched: aggregateFetched(rows, excerpts, 'framework'),
        main: `<h1>${esc(label(kind))}</h1>
${rows.length ? list : emptyBlock(relHref(file, 'frameworks/index.html'), 'All frameworks')}`,
      }),
    )
  }

  for (const fw of frameworks) {
    const file = `frameworks/${fw.id}/index.html`
    const facts = []
    facts.push(`<div><dt>Organization</dt><dd>${esc(fw.org)}</dd></div>`)
    facts.push(
      `<div><dt>Kind</dt><dd><a href="${esc(relHref(file, `frameworks/kind/${fw.kind}/index.html`))}">${esc(label(fw.kind))}</a></dd></div>`,
    )
    const modelSrc = pack(fw.evidence.model)
    facts.push(`<div class="claim"><dt>Model</dt><dd>${esc(fw.model)}${sourceBits(modelSrc)}</dd></div>`)
    if (fw.license != null) {
      const licenseSrc = pack(fw.evidence.license)
      facts.push(`<div class="claim fact-license"><dt>License</dt><dd>${esc(fw.license)}${sourceBits(licenseSrc)}</dd></div>`)
    }
    facts.push(`<div><dt>Languages</dt><dd>${esc((fw.languages || []).join(', '))}</dd></div>`)
    if (fw.website != null) {
      facts.push(`<div class="fact-website"><dt>Website</dt><dd><a href="${esc(fw.website)}">${esc(fw.website)}</a></dd></div>`)
    }
    if (fw.repo != null) {
      facts.push(`<div class="fact-repo"><dt>Repository</dt><dd><a href="${esc(fw.repo)}">${esc(fw.repo)}</a></dd></div>`)
    }
    const caps = [
      ['Agents', fw.capabilities.agents, 'capabilities.agents'],
      ['Trajectory', fw.capabilities.trajectory, 'capabilities.trajectory'],
      ['LLM judge', fw.capabilities.llm_judge, 'capabilities.llm_judge'],
      ['Human evaluation', fw.capabilities.human_eval, 'capabilities.human_eval'],
    ]
    const capHtml = caps
      .map(([name, value, key]) => {
        const src = pack(fw.evidence[key])
        // Boolean false and agents: "none" are absences, not verified claims.
        if (value === false || value === 'none') return absentFlag(name, src)
        const shown = value === true ? 'yes' : value
        return `<div class="claim"><dt>${esc(name)}</dt><dd>${esc(shown)}${sourceBits(src)}</dd></div>`
      })
      .join('\n')
    const metricHtml = [...fw.metric_ids]
      .sort()
      .map((id) => {
        const metric = metricById.get(id)
        if (!metric) throw new Error(`framework ${fw.id} metric ${id} missing`)
        const s = pack(fw.metric_evidence[id])
        return `<li class="claim"><a href="${esc(relHref(file, `metrics/${id}/index.html`))}">${esc(metric.name)}</a>${sourceBits(s)}</li>`
      })
      .join('')
    const conflictHtml = conflictEntries(fw).map((entry) => {
      const links = entry.source_ids.map((id) => {
        const s = pack(id)
        return `<p><a class="source-link" href="${esc(s.url)}">source: ${esc(s.title)}</a></p>`
      }).join('')
      return `<aside class="conflict"><p class="conflict-note">Sources disagree</p><p>${esc(entry.note)}</p>${links}</aside>`
    }).join('')
    const cited = [...fw.source_ids]
      .sort()
      .map((id) => {
        const s = pack(id)
        return `<li><a class="source-link" href="${esc(s.url)}">source: ${esc(s.title)}</a></li>`
      })
      .join('')
    add(
      file,
      shellFor({
        title: `${fw.name} | Agentic Evals Wiki`,
        fromFile: file,
        cssFile,
        current: 'frameworks',
        crumbs: crumbNav(file, [
          { file: 'index.html', label: 'Home' },
          { file: 'frameworks/index.html', label: 'Frameworks' },
          { file: `frameworks/kind/${fw.kind}/index.html`, label: label(fw.kind) },
        ]),
        fetched: pageFetched(fw, excerpts, 'framework'),
        main: `<h1>${esc(fw.name)}</h1>
<p class="lede">${esc(fw.summary)}</p>
<dl class="rows">${facts.join('')}</dl>
<section><h2>Capabilities</h2>${conflictHtml}<dl class="rows">${capHtml}</dl>${noteHtml('Evidence note', fw.evidence_note)}</section>
<section><h2>Metrics</h2><ul>${metricHtml}</ul></section>
<section><h2>Strengths</h2><ul>${(fw.strengths || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ul></section>
<section><h2>Limitations</h2><ul>${(fw.limitations || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ul></section>
<section><h2>Sources</h2><ul>${cited}</ul></section>`,
      }),
    )
  }

  const metIndex = 'metrics/index.html'
  const metList = metrics
    .map(
      (m) => `<article class="entry"><h2><a href="${esc(relHref(metIndex, `metrics/${m.id}/index.html`))}">${esc(m.name)}</a></h2><p>${esc(m.definition)}</p><p class="meta">${esc(label(m.category))}</p></article>`,
    )
    .join('')
  add(
    metIndex,
    shellFor({
      title: 'Metrics | Agentic Evals Wiki',
      fromFile: metIndex,
      cssFile,
      current: 'metrics',
      crumbs: crumbNav(metIndex, [{ file: 'index.html', label: 'Home' }]),
      fetched: aggregateFetched(metrics, excerpts, 'metric'),
      main: `<h1>Metrics</h1>
${categoryNav(metIndex, metrics)}
${metrics.length ? metList : emptyBlock(relHref(metIndex, 'index.html'), 'Home')}`,
    }),
  )

  for (const category of CATEGORIES) {
    const file = `metrics/category/${category}/index.html`
    const rows = metrics.filter((m) => m.category === category)
    const list = rows
      .map(
        (m) => `<article class="entry"><h2><a href="${esc(relHref(file, `metrics/${m.id}/index.html`))}">${esc(m.name)}</a></h2><p>${esc(m.definition)}</p></article>`,
      )
      .join('')
    add(
      file,
      shellFor({
        title: `${label(category)} | Agentic Evals Wiki`,
        fromFile: file,
        cssFile,
        current: 'metrics',
        crumbs: crumbNav(file, [
          { file: 'index.html', label: 'Home' },
          { file: 'metrics/index.html', label: 'Metrics' },
        ]),
        fetched: aggregateFetched(rows, excerpts, 'metric'),
        main: `<h1>${esc(label(category))}</h1>
${rows.length ? list : emptyBlock(relHref(file, 'metrics/index.html'), 'All metrics')}`,
      }),
    )
  }

  for (const metric of metrics) {
    const file = `metrics/${metric.id}/index.html`
    const def = pack(metric.evidence.definition)
    const alias = metric.aliases && metric.aliases.length ? `<p>Also called ${esc(metric.aliases.join(', '))}.</p>` : ''
    const formulaSource = metric.formula != null ? pack(metric.evidence.formula) : null
    const formulaNote = noteHtml('Formula note', metric.formula_note)
    const sourceFormulaNote =
      formulaSource && formulaSource.formula_note && formulaSource.formula_note !== metric.formula_note
        ? noteHtml('Formula note', formulaSource.formula_note)
        : ''
    const formula = formulaSource
      ? `<section class="claim"><h2>Formula</h2><p class="formula">${esc(metric.formula)}</p>${sourceBits(formulaSource)}${formulaNote}${sourceFormulaNote}</section>`
      : formulaNote
        ? `<section><h2>Formula</h2>${formulaNote}</section>`
        : ''
    const users = [...(metric.framework_ids || [])].sort()
    const userHtml = users.length
      ? `<ul>${users
          .map((id) => {
            const fw = frameworks.find((item) => item.id === id)
            if (!fw) throw new Error(`metric ${metric.id} framework ${id} missing`)
            return `<li><a href="${esc(relHref(file, `frameworks/${id}/index.html`))}">${esc(fw.name)}</a></li>`
          })
          .join('')}</ul>`
      : emptyBlock(relHref(file, 'frameworks/index.html'), 'All frameworks')
    add(
      file,
      shellFor({
        title: `${metric.name} | Agentic Evals Wiki`,
        fromFile: file,
        cssFile,
        current: 'metrics',
        crumbs: crumbNav(file, [
          { file: 'index.html', label: 'Home' },
          { file: 'metrics/index.html', label: 'Metrics' },
          { file: `metrics/category/${metric.category}/index.html`, label: label(metric.category) },
        ]),
        fetched: pageFetched(metric, excerpts, 'metric'),
        main: `<h1>${esc(metric.name)}</h1>
${alias}
<p><a href="${esc(relHref(file, `metrics/category/${metric.category}/index.html`))}">${esc(label(metric.category))}</a></p>
<section class="claim"><h2>Definition</h2><p>${esc(metric.definition)}</p>${sourceBits(def)}</section>
${formula}
<section><h2>What it measures</h2><p>${esc(metric.measures)}</p></section>
<section><h2>When to use</h2><ul>${(metric.when_to_use || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ul></section>
<section><h2>Pitfalls</h2><ul>${(metric.pitfalls || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ul></section>
<section><h2>Frameworks</h2>${userHtml}</section>`,
      }),
    )
  }

  const srcFile = 'sources/index.html'
  const groups = new Map()
  for (const s of sources) {
    const packed = pack(s.id)
    if (!groups.has(packed.normalUrl)) groups.set(packed.normalUrl, [])
    groups.get(packed.normalUrl).push(packed)
  }
  const groupHtml = [...groups.keys()]
    .sort()
    .map((url) => {
      const items = groups.get(url)
      const n = items.length
      const rows = items
        .map(
          (s) => `<li id="src-${esc(s.id)}"><p class="badge">${esc(TIERS[s.tier] || s.tier)}</p><p>accessed ${esc(s.accessed)}</p><p>fetched ${esc(day(s.fetchedAt) || '')}</p><p>${esc(s.publisher)}, ${esc(s.title)}</p><blockquote>${textEsc(s.quote)}</blockquote>${noteHtml('Formula note', s.formula_note)}</li>`,
        )
        .join('')
      return `<section class="url-group"><h2><a href="${esc(url)}">${esc(url)}</a></h2><details><summary>${n} ${n === 1 ? 'quote' : 'quotes'}</summary><ul>${rows}</ul></details></section>`
    })
    .join('')
  const pdfCount = [...groups.values()].flat().filter((s) => s.rendering === 'pdf').length
  // QA not_covered: PDF quotes are verified with pdftotext only. The Chrome
  // PDF viewer has no DOM text (window.find cannot see it) but its own find
  // bar does answer Ctrl-F. Say that, not "browsers offer no Ctrl-F".
  const pdfNote = pdfCount
    ? `<p class="note pdf-note">PDF sources (${pdfCount}): excerpts are pdftotext-verified only. The quoted text is matched against pdftotext output. A PDF has no DOM text, so window.find cannot see these quotes; use the PDF viewer's own find bar, or the excerpt shown here.</p>`
    : ''
  add(
    srcFile,
    shellFor({
      title: 'Sources | Agentic Evals Wiki',
      fromFile: srcFile,
      cssFile,
      current: 'sources',
      crumbs: crumbNav(srcFile, [{ file: 'index.html', label: 'Home' }]),
      fetched: maxFetched(sources.map((s) => s.id), excerpts),
      main: `<h1>Sources</h1>
${sources.length ? `<p class="lede">${groups.size} ${groups.size === 1 ? 'page' : 'pages'}, ${sources.length} quotes.</p>${pdfNote}${groupHtml}` : emptyBlock(relHref(srcFile, 'index.html'), 'Home')}`,
    }),
  )

  const searchFile = 'search/index.html'
  const searchLink = (href, name) => `<li class="search-item"><a href="${esc(href)}">${esc(name)}</a></li>`
  const searchGroup = (group, heading, items) =>
    `<section class="search-group" data-group="${esc(group)}"><h2>${esc(heading)} <span class="count">${items.length}</span></h2><ul class="search-list">${items.join('')}</ul></section>`
  const fwSearch = frameworks.map((fw) => searchLink(relHref(searchFile, `frameworks/${fw.id}/index.html`), fw.name))
  const metricSearch = metrics.map((m) => searchLink(relHref(searchFile, `metrics/${m.id}/index.html`), m.name))
  const sourceSearch = sources.map((s) =>
    searchLink(`${relHref(searchFile, 'sources/index.html')}#src-${s.id}`, s.title),
  )
  add(
    searchFile,
    shellFor({
      title: 'Search | Agentic Evals Wiki',
      fromFile: searchFile,
      cssFile,
      current: 'search',
      script: opts.searchScript || 'assets/search.js',
      crumbs: crumbNav(searchFile, [{ file: 'index.html', label: 'Home' }]),
      fetched: maxFetched(sources.map((s) => s.id), excerpts),
      main: `<h1>Search</h1>
<p class="lede">Filter every framework, metric, and source by name. Every entry below is a link.</p>
<form class="search-form" role="search" method="get" action="">
<label for="search-q">Search by name</label>
<input id="search-q" name="q" type="search" autocomplete="off" spellcheck="false">
</form>
<noscript><p class="muted">Scripting is off. Every entry is still listed below; use the Frameworks, Metrics, and Sources indexes, or your browser's find.</p></noscript>
<p id="search-status" class="muted" aria-live="polite"></p>
<p id="search-empty" class="empty" hidden>No entries match that name.</p>
${searchGroup('frameworks', 'Frameworks', fwSearch)}
${searchGroup('metrics', 'Metrics', metricSearch)}
${searchGroup('sources', 'Sources', sourceSearch)}`,
    }),
  )

  if (perspectives.length) {
    const refs = {
      fw: new Map(frameworks.map((fw) => [fw.id, `frameworks/${fw.id}/index.html`])),
      metric: new Map(metrics.map((m) => [m.id, `metrics/${m.id}/index.html`])),
    }
    const perIndex = 'perspectives/index.html'
    const perList = perspectives
      .map(
        (p) => `<article class="entry"><h2><a href="${esc(relHref(perIndex, `perspectives/${p.id}/index.html`))}">${esc(p.title)}</a></h2><p>${esc(p.summary)}</p><p class="meta">Perspective${p.updated ? ` · updated ${esc(p.updated)}` : ''}</p></article>`,
      )
      .join('')
    add(
      perIndex,
      shellFor({
        title: 'Perspectives | Agentic Evals Wiki',
        fromFile: perIndex,
        cssFile,
        current: 'perspectives',
        crumbs: crumbNav(perIndex, [{ file: 'index.html', label: 'Home' }]),
        fetched: maxFetched(sources.map((s) => s.id), excerpts),
        main: `<h1>Perspectives</h1>
<p class="lede">How teams can use the catalogue. These pages are editorial: they are not backed by a source quote.</p>
${perList}`,
      }),
    )
    for (const p of perspectives) {
      if (!p || typeof p.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p.id)) {
        throw new Error(`perspective: invalid id ${JSON.stringify(p && p.id)}`)
      }
      const file = `perspectives/${p.id}/index.html`
      const sections = (p.sections || [])
        .map((section) => {
          const parts = ['<section>']
          if (section.heading) parts.push(`<h2>${esc(section.heading)}</h2>`)
          for (const para of section.paragraphs || []) parts.push(`<p>${inlineText(para, file, refs)}</p>`)
          if ((section.bullets || []).length) {
            parts.push(`<ul>${section.bullets.map((b) => `<li>${inlineText(b, file, refs)}</li>`).join('')}</ul>`)
          }
          if (section.table) parts.push(perspectiveTable(section.table, file, refs))
          parts.push('</section>')
          return parts.join('\n')
        })
        .join('\n')
      add(
        file,
        shellFor({
          title: `${p.title} | Agentic Evals Wiki`,
          fromFile: file,
          cssFile,
          current: 'perspectives',
          crumbs: crumbNav(file, [
            { file: 'index.html', label: 'Home' },
            { file: perIndex, label: 'Perspectives' },
          ]),
          fetched: maxFetched(sources.map((s) => s.id), excerpts),
          main: `<h1>${esc(p.title)}</h1>
<p class="lede">${esc(p.summary)}</p>
<p class="meta">Perspective${p.updated ? ` · updated ${esc(p.updated)}` : ''}. Editorial: claims about products are ours; linked metrics and frameworks point to catalogue entries and their evidence.</p>
${sections}`,
        }),
      )
    }
  }

  add(
    '404.html',
    `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page not found | Agentic Evals Wiki</title>
<link rel="icon" href="${ICON}">
<style>
body { margin: 0; background: #e7eef2; color: #14202b; font-family: "Iowan Old Style", Palatino, "Palatino Linotype", Georgia, serif; font-size: 1.0625rem; line-height: 1.55; }
main { max-width: 40rem; padding: 2rem 1rem; }
a { color: #0f3d56; min-height: 44px; display: inline-flex; align-items: center; }
a:focus { outline: 3px solid #0f3d56; outline-offset: 2px; }
</style>
</head>
<body>
<main>
<h1>Page not found</h1>
<p>That path is not in this wiki.</p>
<p><a href="/index.html">Home</a></p>
</main>
</body>
</html>
`,
  )

  return pages
}
