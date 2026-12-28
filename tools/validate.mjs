#!/usr/bin/env node
// tools/validate.mjs — the hermetic, offline content gate (rules 1–6).
//
//   WIKI_CONTENT_DIR=tools/fixtures/valid node tools/validate.mjs
//
// Reads <WIKI_CONTENT_DIR>/{sources,frameworks,metrics}.json and
// <WIKI_CONTENT_DIR>/.sources/<id>.json.  Zero network.  Every failure is
// reported (never just the first) as
//
//   <kind> <id>: <rule>: <detail>
//
// and the process exits 1.  On success it prints the dataset counts and exits 0.
//
// Rules:
//   1 rule1-schema     required fields, types, enums, https URLs, kebab unique
//                      ids, length caps, dates <= today, sources unique on
//                      (normaliseUrl(url), normaliseQuote(quote)); optional
//                      free-text notes (framework.evidence_note,
//                      metric.formula_note, source.formula_note) must be
//                      non-empty strings of at most 600 chars when present
//   2 rule2-resolution every source_ids / evidence / metric_evidence value
//                      resolves; every required evidence key present;
//                      metric_evidence keyed exactly by metric_ids;
//                      evidence.formula present iff formula != null
//   2b rule2b-evidence-subset  every evidence.* / metric_evidence.* id is also
//                      listed in that entry's source_ids (mirrors build.mjs N8
//                      check so a bad entry fails here, naming both ids)
//   2c rule2c-conflicts  optional framework.conflicts array: each entry is
//                      { field, source_ids, note } with field a resolvable
//                      dotted path (<= 80 chars, unique per framework),
//                      source_ids >= 2 unique ids listed in the framework's
//                      source_ids whose source tier is in OFFICIAL_TIERS, and
//                      a non-empty note (<= 600 chars)
//   2d rule2d-evidence-note  a framework with any false capability flag
//                      (capabilities.agents === "none", or capabilities.
//                      trajectory / llm_judge / human_eval === false) must
//                      carry a top-level non-empty evidence_note (<= 600 chars,
//                      length enforced by rule 1); agents: "partial" does not
//                      trigger it
//   3 rule3-symmetry   framework.metric_ids <-> metric.framework_ids
//   4 rule4-minima     dataset and per-row minimum counts
//   5 rule5-hermetic   every source has a committed excerpt, status 200, whose
//                      url equals the source url after normaliseUrl() and
//                      whose normalised text contains the normalised quote
//   6 rule6-tiers      evidence.* / metric_evidence.* point at official-* only
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { normaliseQuote, normaliseUrl } from "./normalise.mjs";

const RULE1 = "rule1-schema";
const RULE2 = "rule2-resolution";
const RULE2B = "rule2b-evidence-subset";
const RULE2C = "rule2c-conflicts";
const RULE2D = "rule2d-evidence-note";
const RULE3 = "rule3-symmetry";
const RULE4 = "rule4-minima";
const RULE5 = "rule5-hermetic";
const RULE6 = "rule6-tiers";

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIERS = ["official-docs", "official-repo", "official-blog", "third-party"];
// Mirrors disagreement() in src/render.mjs (a437bfa), which treats a source as
// official iff String(s.tier).startsWith("official-"); the heuristic has no
// explicit list, so the set is derived from the rule 1 TIERS enum.
const OFFICIAL_TIERS = TIERS.filter((t) => t.startsWith("official-"));
const CONFLICT_KEYS = ["field", "source_ids", "note"];
const KINDS = ["eval-framework", "benchmark-harness", "observability", "judge-service"];
const TOOLING_KINDS = ["eval-framework", "observability", "judge-service"];
const MODELS = ["open-source", "open-core", "commercial"];
const LANGUAGES = ["Python", "TypeScript/JavaScript", "Go", "Rust", "Other"];
const AGENTS = ["native", "partial", "none"];
const CAPABILITIES = ["agents", "trajectory", "llm_judge", "human_eval"];
const CATEGORIES = ["outcome", "process", "judge-quality", "efficiency", "safety"];
// kept in sync with tools/sources-core.mjs RENDERINGS
const RENDERINGS = ["html", "pdf", "script-payload", "discourse-md"];
const FW_EVIDENCE_KEYS = [
  "license",
  "model",
  "capabilities.agents",
  "capabilities.trajectory",
  "capabilities.llm_judge",
  "capabilities.human_eval",
];
const METRIC_EVIDENCE_KEYS = ["definition", "formula"];

const MIN_FRAMEWORKS = 12;
const MIN_KINDS = 3;
const MIN_TOOLING = 8;
const MIN_METRICS = 15;
const MIN_CATEGORIES = 4;
const MIN_SOURCES = 40;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string";
const isNonEmptyStr = (v) => typeof v === "string" && v.trim().length > 0;
const charLen = (s) => [...s].length;

function isDate(v) {
  if (typeof v !== "string" || !DATE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isHttpsUrl(v) {
  if (typeof v !== "string") return false;
  let u;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  return u.protocol === "https:" && u.hostname.length > 0;
}

export function validateContent(contentDir) {
  const TODAY = new Date().toISOString().slice(0, 10);
  const errors = [];
  const add = (kind, id, rule, detail) => {
    errors.push({ kind, id, rule, detail, line: `${kind} ${id}: ${rule}: ${detail}` });
  };

  const readDoc = (file) => {
    const p = join(contentDir, file);
    if (!existsSync(p)) {
      add("content", file, RULE1, `missing file ${file}`);
      return null;
    }
    try {
      return JSON.parse(readFileSync(p, "utf8"));
    } catch (e) {
      add("content", file, RULE1, `not valid JSON: ${e.message}`);
      return null;
    }
  };

  const sourcesDoc = readDoc("sources.json");
  const frameworksDoc = readDoc("frameworks.json");
  const metricsDoc = readDoc("metrics.json");

  const sources = Array.isArray(sourcesDoc?.sources) ? sourcesDoc.sources : [];
  const frameworks = Array.isArray(frameworksDoc?.frameworks) ? frameworksDoc.frameworks : [];
  const metrics = Array.isArray(metricsDoc?.metrics) ? metricsDoc.metrics : [];
  if (sourcesDoc && !Array.isArray(sourcesDoc.sources)) add("content", "sources.json", RULE1, `expected { "sources": Source[] }`);
  if (frameworksDoc && !Array.isArray(frameworksDoc.frameworks)) add("content", "frameworks.json", RULE1, `expected { "frameworks": Framework[] }`);
  if (metricsDoc && !Array.isArray(metricsDoc.metrics)) add("content", "metrics.json", RULE1, `expected { "metrics": Metric[] }`);

  const checkStringArray = (kind, id, value, label) => {
    if (!Array.isArray(value)) {
      add(kind, id, RULE1, `${label} must be an array`);
      return;
    }
    value.forEach((v, i) => {
      if (!isStr(v)) add(kind, id, RULE1, `${label}[${i}] must be a string`);
      else if (v.trim().length === 0) add(kind, id, RULE1, `${label}[${i}] must not be empty`);
    });
  };

  // Optional free-text note fields: absent by default, and if present they must
  // be non-empty strings (never null, never a container).
  const checkNote = (kind, id, record, field) => {
    if (!Object.prototype.hasOwnProperty.call(record, field)) return;
    const value = record[field];
    if (!isNonEmptyStr(value)) {
      add(kind, id, RULE1, `${field} must be a non-empty string (got ${JSON.stringify(value)})`);
    } else if (charLen(value) > 600) {
      add(kind, id, RULE1, `${field} is ${charLen(value)} chars, cap is 600`);
    }
  };

  // ── rule 1: sources ───────────────────────────────────────────────────────
  const sourceById = new Map();
  const seenSourceIds = new Set();
  const seenUrlQuote = new Map();
  const excerptPresent = new Set();

  sources.forEach((s, idx) => {
    if (!isObj(s)) {
      add("source", `#${idx}`, RULE1, "entry is not an object");
      return;
    }
    const id = isStr(s.id) ? s.id : `#${idx}`;
    let first = true;
    if (!isStr(s.id)) {
      add("source", id, RULE1, `id must be a kebab slug (got ${JSON.stringify(s.id)})`);
    } else if (!KEBAB.test(s.id)) {
      add("source", id, RULE1, `id must be a kebab slug (got ${JSON.stringify(s.id)})`);
    }
    if (isStr(s.id)) {
      if (seenSourceIds.has(s.id)) {
        add("source", s.id, RULE1, "duplicate id");
        first = false;
      } else {
        seenSourceIds.add(s.id);
      }
    }
    if (!isNonEmptyStr(s.publisher)) add("source", id, RULE1, "publisher must be a non-empty string");
    if (!isNonEmptyStr(s.title)) add("source", id, RULE1, "title must be a non-empty string");
    if (!isHttpsUrl(s.url)) add("source", id, RULE1, `url must be an https URL (got ${JSON.stringify(s.url)})`);
    if (!isDate(s.accessed)) {
      add("source", id, RULE1, `accessed must be a YYYY-MM-DD date (got ${JSON.stringify(s.accessed)})`);
    } else if (s.accessed > TODAY) {
      add("source", id, RULE1, `accessed ${s.accessed} is in the future (today is ${TODAY})`);
    }
    if (!TIERS.includes(s.tier)) {
      add("source", id, RULE1, `tier must be one of ${TIERS.join(" | ")} (got ${JSON.stringify(s.tier)})`);
    }
    if (!isNonEmptyStr(s.quote)) {
      add("source", id, RULE1, "quote must be a non-empty string");
    } else if (charLen(s.quote) > 300) {
      add("source", id, RULE1, `quote is ${charLen(s.quote)} chars, cap is 300`);
    }
    checkNote("source", id, s, "formula_note");
    if (first && isStr(s.url) && isStr(s.quote)) {
      const key = `${normaliseUrl(s.url)}\u0000${normaliseQuote(s.quote)}`;
      const owner = seenUrlQuote.get(key);
      if (owner !== undefined && owner !== s.id) {
        add("source", id, RULE1, `duplicate (normalised url, normalised quote) — already source ${owner}`);
      } else if (owner === undefined) {
        seenUrlQuote.set(key, s.id);
      }
    }
    if (first && isStr(s.id)) sourceById.set(s.id, s);
  });

  // ── rule 1: frameworks ────────────────────────────────────────────────────
  const frameworkById = new Map();
  const seenFrameworkIds = new Set();

  frameworks.forEach((f, idx) => {
    if (!isObj(f)) {
      add("framework", `#${idx}`, RULE1, "entry is not an object");
      return;
    }
    const id = isStr(f.id) ? f.id : `#${idx}`;
    if (!isStr(f.id) || !KEBAB.test(f.id)) add("framework", id, RULE1, `id must be a kebab slug (got ${JSON.stringify(f.id)})`);
    let first = true;
    if (isStr(f.id)) {
      if (seenFrameworkIds.has(f.id)) {
        add("framework", f.id, RULE1, "duplicate id");
        first = false;
      } else {
        seenFrameworkIds.add(f.id);
      }
    }
    if (!isNonEmptyStr(f.name)) add("framework", id, RULE1, "name must be a non-empty string");
    if (!isNonEmptyStr(f.org)) add("framework", id, RULE1, "org must be a non-empty string");
    if (!KINDS.includes(f.kind)) add("framework", id, RULE1, `kind must be one of ${KINDS.join(" | ")} (got ${JSON.stringify(f.kind)})`);
    if (!(f.website === null || isHttpsUrl(f.website))) add("framework", id, RULE1, `website must be null or an https URL (got ${JSON.stringify(f.website)})`);
    if (!(f.repo === null || isHttpsUrl(f.repo))) add("framework", id, RULE1, `repo must be null or an https URL (got ${JSON.stringify(f.repo)})`);
    if (!(f.license === null || isNonEmptyStr(f.license))) add("framework", id, RULE1, `license must be null or an SPDX id string (got ${JSON.stringify(f.license)})`);
    if (!MODELS.includes(f.model)) add("framework", id, RULE1, `model must be one of ${MODELS.join(" | ")} (got ${JSON.stringify(f.model)})`);
    if (!Array.isArray(f.languages)) {
      add("framework", id, RULE1, "languages must be an array");
    } else {
      for (const lang of f.languages) {
        if (!LANGUAGES.includes(lang)) add("framework", id, RULE1, `languages entry ${JSON.stringify(lang)} is not one of ${LANGUAGES.join(" | ")}`);
      }
    }
    if (!isNonEmptyStr(f.summary)) add("framework", id, RULE1, "summary must be a non-empty string");
    else if (charLen(f.summary) > 240) add("framework", id, RULE1, `summary is ${charLen(f.summary)} chars, cap is 240`);
    checkNote("framework", id, f, "evidence_note");
    if (!isObj(f.capabilities)) {
      add("framework", id, RULE1, "capabilities must be an object");
    } else {
      for (const k of CAPABILITIES) {
        if (!(k in f.capabilities)) add("framework", id, RULE1, `capabilities.${k} missing`);
      }
      if ("agents" in f.capabilities && !AGENTS.includes(f.capabilities.agents)) {
        add("framework", id, RULE1, `capabilities.agents must be one of ${AGENTS.join(" | ")} (got ${JSON.stringify(f.capabilities.agents)})`);
      }
      for (const k of ["trajectory", "llm_judge", "human_eval"]) {
        if (k in f.capabilities && typeof f.capabilities[k] !== "boolean") {
          add("framework", id, RULE1, `capabilities.${k} must be a boolean (got ${JSON.stringify(f.capabilities[k])})`);
        }
      }
      for (const k of Object.keys(f.capabilities)) {
        if (!CAPABILITIES.includes(k)) add("framework", id, RULE1, `capabilities.${k} is not a known capability`);
      }
    }
    checkStringArray("framework", id, f.metric_ids, "metric_ids");
    checkStringArray("framework", id, f.strengths, "strengths");
    checkStringArray("framework", id, f.limitations, "limitations");
    checkStringArray("framework", id, f.source_ids, "source_ids");
    if (!isObj(f.metric_evidence)) {
      add("framework", id, RULE1, "metric_evidence must be an object");
    } else {
      for (const [k, v] of Object.entries(f.metric_evidence)) {
        if (!isStr(v)) add("framework", id, RULE1, `metric_evidence.${k} must be a source id string`);
      }
    }
    if (!isObj(f.evidence)) {
      add("framework", id, RULE1, "evidence must be an object");
    } else {
      for (const [k, v] of Object.entries(f.evidence)) {
        if (!FW_EVIDENCE_KEYS.includes(k)) add("framework", id, RULE1, `evidence.${k} is not a known evidence key`);
        else if (!isStr(v)) add("framework", id, RULE1, `evidence.${k} must be a source id string`);
      }
    }
    if (!isDate(f.last_verified)) {
      add("framework", id, RULE1, `last_verified must be a YYYY-MM-DD date (got ${JSON.stringify(f.last_verified)})`);
    } else if (f.last_verified > TODAY) {
      add("framework", id, RULE1, `last_verified ${f.last_verified} is in the future (today is ${TODAY})`);
    }
    if (first && isStr(f.id)) frameworkById.set(f.id, f);
  });

  // ── rule 1: metrics ───────────────────────────────────────────────────────
  const metricById = new Map();
  const seenMetricIds = new Set();

  metrics.forEach((m, idx) => {
    if (!isObj(m)) {
      add("metric", `#${idx}`, RULE1, "entry is not an object");
      return;
    }
    const id = isStr(m.id) ? m.id : `#${idx}`;
    if (!isStr(m.id) || !KEBAB.test(m.id)) add("metric", id, RULE1, `id must be a kebab slug (got ${JSON.stringify(m.id)})`);
    let first = true;
    if (isStr(m.id)) {
      if (seenMetricIds.has(m.id)) {
        add("metric", m.id, RULE1, "duplicate id");
        first = false;
      } else {
        seenMetricIds.add(m.id);
      }
    }
    if (!isNonEmptyStr(m.name)) add("metric", id, RULE1, "name must be a non-empty string");
    checkStringArray("metric", id, m.aliases, "aliases");
    if (!CATEGORIES.includes(m.category)) add("metric", id, RULE1, `category must be one of ${CATEGORIES.join(" | ")} (got ${JSON.stringify(m.category)})`);
    if (!isNonEmptyStr(m.definition)) add("metric", id, RULE1, "definition must be a non-empty string");
    else if (charLen(m.definition) > 400) add("metric", id, RULE1, `definition is ${charLen(m.definition)} chars, cap is 400`);
    if (!(m.formula === null || isNonEmptyStr(m.formula))) add("metric", id, RULE1, `formula must be null or a non-empty string (got ${JSON.stringify(m.formula)})`);
    checkNote("metric", id, m, "formula_note");
    if (!isNonEmptyStr(m.measures)) add("metric", id, RULE1, "measures must be a non-empty string");
    else if (charLen(m.measures) > 240) add("metric", id, RULE1, `measures is ${charLen(m.measures)} chars, cap is 240`);
    checkStringArray("metric", id, m.when_to_use, "when_to_use");
    checkStringArray("metric", id, m.pitfalls, "pitfalls");
    checkStringArray("metric", id, m.framework_ids, "framework_ids");
    checkStringArray("metric", id, m.source_ids, "source_ids");
    if (!isObj(m.evidence)) {
      add("metric", id, RULE1, "evidence must be an object");
    } else {
      for (const [k, v] of Object.entries(m.evidence)) {
        if (!METRIC_EVIDENCE_KEYS.includes(k)) add("metric", id, RULE1, `evidence.${k} is not a known evidence key`);
        else if (!isStr(v)) add("metric", id, RULE1, `evidence.${k} must be a source id string`);
      }
    }
    if (!isDate(m.last_verified)) {
      add("metric", id, RULE1, `last_verified must be a YYYY-MM-DD date (got ${JSON.stringify(m.last_verified)})`);
    } else if (m.last_verified > TODAY) {
      add("metric", id, RULE1, `last_verified ${m.last_verified} is in the future (today is ${TODAY})`);
    }
    if (first && isStr(m.id)) metricById.set(m.id, m);
  });

  // ── rule 2: resolution ────────────────────────────────────────────────────
  for (const f of frameworkById.values()) {
    const id = f.id;
    const ev = isObj(f.evidence) ? f.evidence : {};
    for (const key of FW_EVIDENCE_KEYS) {
      if (!(key in ev)) add("framework", id, RULE2, `evidence.${key} missing`);
      else if (isStr(ev[key]) && !sourceById.has(ev[key])) add("framework", id, RULE2, `evidence.${key} references unknown source "${ev[key]}"`);
    }
    if (Array.isArray(f.source_ids)) {
      for (const sid of f.source_ids) {
        if (isStr(sid) && !sourceById.has(sid)) add("framework", id, RULE2, `source_ids entry "${sid}" does not resolve to a source`);
      }
    }
    const mids = Array.isArray(f.metric_ids) ? f.metric_ids.filter(isStr) : [];
    for (const mid of mids) {
      if (!metricById.has(mid)) add("framework", id, RULE2, `metric_ids entry "${mid}" does not resolve to a metric`);
    }
    const me = isObj(f.metric_evidence) ? f.metric_evidence : {};
    for (const mid of mids) {
      if (!(mid in me)) add("framework", id, RULE2, `metric_evidence.${mid} missing`);
    }
    for (const key of Object.keys(me)) {
      if (!mids.includes(key)) add("framework", id, RULE2, `metric_evidence.${key} has no matching metric_ids entry`);
    }
    for (const [mid, sid] of Object.entries(me)) {
      if (isStr(sid) && !sourceById.has(sid)) add("framework", id, RULE2, `metric_evidence.${mid} references unknown source "${sid}"`);
    }
  }

  for (const m of metricById.values()) {
    const id = m.id;
    if (Array.isArray(m.source_ids)) {
      for (const sid of m.source_ids) {
        if (isStr(sid) && !sourceById.has(sid)) add("metric", id, RULE2, `source_ids entry "${sid}" does not resolve to a source`);
      }
    }
    if (Array.isArray(m.framework_ids)) {
      for (const fid of m.framework_ids) {
        if (isStr(fid) && !frameworkById.has(fid)) add("metric", id, RULE2, `framework_ids entry "${fid}" does not resolve to a framework`);
      }
    }
    const ev = isObj(m.evidence) ? m.evidence : {};
    if (!("definition" in ev)) {
      add("metric", id, RULE2, "evidence.definition missing");
    } else if (isStr(ev.definition) && !sourceById.has(ev.definition)) {
      add("metric", id, RULE2, `evidence.definition references unknown source "${ev.definition}"`);
    }
    const formulaIsSet = m.formula !== null;
    if (formulaIsSet && !("formula" in ev)) {
      add("metric", id, RULE2, "evidence.formula missing (formula is non-null)");
    } else if (!formulaIsSet && "formula" in ev) {
      add("metric", id, RULE2, "evidence.formula present but formula is null");
    } else if ("formula" in ev && isStr(ev.formula) && !sourceById.has(ev.formula)) {
      add("metric", id, RULE2, `evidence.formula references unknown source "${ev.formula}"`);
    }
  }

  // ── rule 2b: evidence ids must be listed in source_ids ───────────────────
  // build.mjs (N8) refuses a record whose evidence id is not in source_ids;
  // checking it here turns a late, cryptic build failure into a validator
  // error naming the entry id and the unlisted evidence id.
  const checkEvidenceSubset = (kind, record, maps) => {
    if (!Array.isArray(record.source_ids)) return;
    const cited = new Set(record.source_ids.filter(isStr));
    for (const [label, map] of maps) {
      if (!isObj(map)) continue;
      for (const [key, sid] of Object.entries(map)) {
        if (isStr(sid) && !cited.has(sid)) {
          add(kind, record.id, RULE2B, `${label}.${key} references source "${sid}" which is not listed in source_ids`);
        }
      }
    }
  };
  for (const f of frameworkById.values()) {
    checkEvidenceSubset("framework", f, [
      ["evidence", f.evidence],
      ["metric_evidence", f.metric_evidence],
    ]);
  }
  for (const m of metricById.values()) {
    checkEvidenceSubset("metric", m, [["evidence", m.evidence]]);
  }

  // ── rule 2c: framework.conflicts ──────────────────────────────────────────
  // "sources disagree" is an explicit, validated field so the site never
  // infers a conflict from prose.  Every error names the framework id, the
  // entry index (conflicts[i]) and the offending value.
  const resolvesPath = (obj, path) => {
    let cur = obj;
    for (const seg of path.split(".")) {
      if (!isObj(cur) || !Object.prototype.hasOwnProperty.call(cur, seg)) return false;
      cur = cur[seg];
    }
    return true;
  };
  for (const f of frameworkById.values()) {
    if (!Object.prototype.hasOwnProperty.call(f, "conflicts")) continue;
    const conflicts = f.conflicts;
    if (!Array.isArray(conflicts) || conflicts.length === 0) {
      add("framework", f.id, RULE2C, `conflicts must be a non-empty array (got ${JSON.stringify(conflicts)})`);
      continue;
    }
    const seenFields = new Map();
    conflicts.forEach((entry, i) => {
      const at = `conflicts[${i}]`;
      if (!isObj(entry)) {
        add("framework", f.id, RULE2C, `${at} must be an object (got ${JSON.stringify(entry)})`);
        return;
      }
      for (const k of Object.keys(entry)) {
        if (!CONFLICT_KEYS.includes(k)) add("framework", f.id, RULE2C, `${at} has unknown key ${JSON.stringify(k)}`);
      }
      for (const k of CONFLICT_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(entry, k)) add("framework", f.id, RULE2C, `${at}.${k} missing`);
      }
      if (Object.prototype.hasOwnProperty.call(entry, "field")) {
        const field = entry.field;
        if (!isNonEmptyStr(field)) {
          add("framework", f.id, RULE2C, `${at}.field must be a non-empty string (got ${JSON.stringify(field)})`);
        } else if (charLen(field) > 80) {
          add("framework", f.id, RULE2C, `${at}.field is ${charLen(field)} chars, cap is 80 (got ${JSON.stringify(field)})`);
        } else if (seenFields.has(field)) {
          add("framework", f.id, RULE2C, `${at}.field ${JSON.stringify(field)} is a duplicate (already conflicts[${seenFields.get(field)}])`);
        } else {
          seenFields.set(field, i);
          if (!resolvesPath(f, field)) {
            add("framework", f.id, RULE2C, `${at}.field ${JSON.stringify(field)} does not resolve on the framework record`);
          }
        }
      }
      if (Object.prototype.hasOwnProperty.call(entry, "source_ids")) {
        const sids = entry.source_ids;
        if (!Array.isArray(sids)) {
          add("framework", f.id, RULE2C, `${at}.source_ids must be an array (got ${JSON.stringify(sids)})`);
        } else {
          let idsWellFormed = true;
          sids.forEach((sid, j) => {
            if (!isNonEmptyStr(sid)) {
              add("framework", f.id, RULE2C, `${at}.source_ids[${j}] must be a non-empty string (got ${JSON.stringify(sid)})`);
              idsWellFormed = false;
            }
          });
          if (sids.length < 2) {
            add("framework", f.id, RULE2C, `${at}.source_ids must have at least 2 ids (got ${JSON.stringify(sids)})`);
          }
          const seen = new Set();
          sids.forEach((sid, j) => {
            if (!isNonEmptyStr(sid)) return;
            if (seen.has(sid)) add("framework", f.id, RULE2C, `${at}.source_ids[${j}] ${JSON.stringify(sid)} is a duplicate id`);
            else seen.add(sid);
          });
          if (idsWellFormed) {
            const listed = Array.isArray(f.source_ids) ? f.source_ids.filter(isStr) : [];
            sids.forEach((sid, j) => {
              if (!listed.includes(sid)) {
                add("framework", f.id, RULE2C, `${at}.source_ids[${j}] ${JSON.stringify(sid)} is not listed in framework source_ids`);
                return;
              }
              const src = sourceById.get(sid);
              if (!src) {
                add("framework", f.id, RULE2C, `${at}.source_ids[${j}] ${JSON.stringify(sid)} does not resolve to a source`);
                return;
              }
              if (!OFFICIAL_TIERS.includes(src.tier)) {
                add(
                  "framework",
                  f.id,
                  RULE2C,
                  `${at}.source_ids[${j}] ${JSON.stringify(sid)} has tier ${JSON.stringify(src.tier)} — must be one of ${OFFICIAL_TIERS.join(" | ")}`,
                );
              }
            });
          }
        }
      }
      if (Object.prototype.hasOwnProperty.call(entry, "note")) {
        const note = entry.note;
        if (!isNonEmptyStr(note)) {
          add("framework", f.id, RULE2C, `${at}.note must be a non-empty string (got ${JSON.stringify(note)})`);
        } else if (charLen(note) > 600) {
          add("framework", f.id, RULE2C, `${at}.note is ${charLen(note)} chars, cap is 600 (got ${JSON.stringify(note)})`);
        }
      }
    });
  }

  // ── rule 2d: false capability flags require evidence_note ─────────────────
  // A false flag (or agents: "none") renders without a supporting quote, so
  // the reasoning must ship in the framework-level evidence_note.  Flags are
  // named in canonical capability order; the note's <= 600-char cap, type and
  // non-emptiness are enforced by rule 1, so this rule only fires when the
  // note is absent or blank.  agents: "partial" alone does not trigger it.
  for (const f of frameworkById.values()) {
    if (!isObj(f.capabilities)) continue;
    const falseFlags = [];
    if (f.capabilities.agents === "none") falseFlags.push("agents=none");
    for (const k of ["trajectory", "llm_judge", "human_eval"]) {
      if (f.capabilities[k] === false) falseFlags.push(k);
    }
    if (falseFlags.length === 0) continue;
    if (!isNonEmptyStr(f.evidence_note)) {
      add("framework", f.id, RULE2D, `false flag(s) ${falseFlags.join(", ")} require evidence_note`);
    }
  }

  // ── rule 3: symmetry ──────────────────────────────────────────────────────
  for (const f of frameworkById.values()) {
    if (!Array.isArray(f.metric_ids)) continue;
    for (const mid of f.metric_ids) {
      if (!isStr(mid)) continue;
      const m = metricById.get(mid);
      if (!m || !Array.isArray(m.framework_ids)) continue;
      if (!m.framework_ids.includes(f.id)) {
        add("framework", f.id, RULE3, `metric_ids includes "${mid}" but metric ${mid}.framework_ids does not include "${f.id}"`);
      }
    }
  }
  for (const m of metricById.values()) {
    if (!Array.isArray(m.framework_ids)) continue;
    for (const fid of m.framework_ids) {
      if (!isStr(fid)) continue;
      const f = frameworkById.get(fid);
      if (!f || !Array.isArray(f.metric_ids)) continue;
      if (!f.metric_ids.includes(m.id)) {
        add("metric", m.id, RULE3, `framework_ids includes "${fid}" but framework ${fid}.metric_ids does not include "${m.id}"`);
      }
    }
  }

  // ── rule 4: minima ────────────────────────────────────────────────────────
  const fwList = [...frameworkById.values()];
  const mList = [...metricById.values()];
  const sList = [...sourceById.values()];
  const kindsPresent = new Set(fwList.map((f) => f.kind).filter((k) => KINDS.includes(k)));
  const toolingCount = fwList.filter((f) => TOOLING_KINDS.includes(f.kind)).length;
  const categoriesPresent = new Set(mList.map((m) => m.category).filter((c) => CATEGORIES.includes(c)));

  if (fwList.length < MIN_FRAMEWORKS) add("dataset", "frameworks", RULE4, `count ${fwList.length} < minimum ${MIN_FRAMEWORKS}`);
  if (kindsPresent.size < MIN_KINDS) add("dataset", "frameworks.kind", RULE4, `${kindsPresent.size} distinct kinds < minimum ${MIN_KINDS} (of ${KINDS.length})`);
  if (toolingCount < MIN_TOOLING) add("dataset", "frameworks.kind.tooling", RULE4, `${toolingCount} tooling-kind frameworks (${TOOLING_KINDS.join(" | ")}) < minimum ${MIN_TOOLING}`);
  if (mList.length < MIN_METRICS) add("dataset", "metrics", RULE4, `count ${mList.length} < minimum ${MIN_METRICS}`);
  if (categoriesPresent.size < MIN_CATEGORIES) add("dataset", "metrics.category", RULE4, `${categoriesPresent.size} distinct categories < minimum ${MIN_CATEGORIES} (of ${CATEGORIES.length})`);
  if (sList.length < MIN_SOURCES) add("dataset", "sources", RULE4, `count ${sList.length} < minimum ${MIN_SOURCES}`);

  for (const f of fwList) {
    const midCount = Array.isArray(f.metric_ids) ? f.metric_ids.length : 0;
    const strengthCount = Array.isArray(f.strengths) ? f.strengths.length : 0;
    const limitationCount = Array.isArray(f.limitations) ? f.limitations.length : 0;
    const sourceCount = Array.isArray(f.source_ids) ? f.source_ids.length : 0;
    if (midCount < 2) add("framework", f.id, RULE4, `metric_ids count ${midCount} < minimum 2`);
    if (strengthCount < 1) add("framework", f.id, RULE4, `strengths count ${strengthCount} < minimum 1`);
    if (limitationCount < 1) add("framework", f.id, RULE4, `limitations count ${limitationCount} < minimum 1`);
    if (sourceCount < 1) add("framework", f.id, RULE4, `source_ids count ${sourceCount} < minimum 1`);
  }
  for (const m of mList) {
    const fidCount = Array.isArray(m.framework_ids) ? m.framework_ids.length : 0;
    const pitfallCount = Array.isArray(m.pitfalls) ? m.pitfalls.length : 0;
    const wtCount = Array.isArray(m.when_to_use) ? m.when_to_use.length : 0;
    const sourceCount = Array.isArray(m.source_ids) ? m.source_ids.length : 0;
    if (fidCount < 1) add("metric", m.id, RULE4, `framework_ids count ${fidCount} < minimum 1`);
    if (pitfallCount < 1) add("metric", m.id, RULE4, `pitfalls count ${pitfallCount} < minimum 1`);
    if (wtCount < 1) add("metric", m.id, RULE4, `when_to_use count ${wtCount} < minimum 1`);
    if (sourceCount < 1) add("metric", m.id, RULE4, `source_ids count ${sourceCount} < minimum 1`);
  }

  // ── rule 5: hermetic excerpts ─────────────────────────────────────────────
  for (const s of sList) {
    const id = s.id;
    const p = join(contentDir, ".sources", `${id}.json`);
    if (!existsSync(p)) {
      add("source", id, RULE5, `missing excerpt .sources/${id}.json`);
      continue;
    }
    let ex;
    try {
      ex = JSON.parse(readFileSync(p, "utf8"));
    } catch (e) {
      add("source", id, RULE5, `excerpt .sources/${id}.json is not valid JSON`);
      continue;
    }
    if (!isObj(ex)) {
      add("source", id, RULE5, "excerpt is not a JSON object");
      continue;
    }
    let ok = true;
    if (!isNonEmptyStr(ex.url)) {
      add("source", id, RULE5, "excerpt.url must be a non-empty string");
      ok = false;
    } else if (isNonEmptyStr(s.url) && normaliseUrl(ex.url) !== normaliseUrl(s.url)) {
      add(
        "source",
        id,
        RULE5,
        `excerpt.url "${ex.url}" does not match source.url "${s.url}" (normalised: "${normaliseUrl(ex.url)}" vs "${normaliseUrl(s.url)}")`,
      );
      ok = false;
    }
    if (!isDate(ex.fetchedAt)) {
      add("source", id, RULE5, `excerpt.fetchedAt must be a YYYY-MM-DD date (got ${JSON.stringify(ex.fetchedAt)})`);
      ok = false;
    } else if (ex.fetchedAt > TODAY) {
      add("source", id, RULE5, `excerpt.fetchedAt ${ex.fetchedAt} is in the future (today is ${TODAY})`);
      ok = false;
    }
    if (!RENDERINGS.includes(ex.rendering)) {
      add("source", id, RULE5, `excerpt.rendering must be one of ${RENDERINGS.join(" | ")} (got ${JSON.stringify(ex.rendering)})`);
      ok = false;
    }
    if (ex.status !== 200) {
      add("source", id, RULE5, `excerpt.status is ${JSON.stringify(ex.status)}, rule requires 200`);
      ok = false;
    }
    if (!isNonEmptyStr(ex.excerpt)) {
      add("source", id, RULE5, "excerpt.excerpt must be a non-empty string");
      ok = false;
    } else if (isStr(s.quote) && !normaliseQuote(ex.excerpt).includes(normaliseQuote(s.quote))) {
      add("source", id, RULE5, "excerpt does not contain the normalised quote");
      ok = false;
    }
    if (ok) excerptPresent.add(id);
  }

  // ── rule 6: tiers ─────────────────────────────────────────────────────────
  const checkTier = (kind, id, label, sid) => {
    if (!isStr(sid)) return;
    const src = sourceById.get(sid);
    if (!src || !isStr(src.tier)) return;
    if (!src.tier.startsWith("official-")) {
      add(kind, id, RULE6, `${label} points at ${src.tier} source "${sid}" — evidence must be official-*`);
    }
  };
  for (const f of frameworkById.values()) {
    if (isObj(f.evidence)) {
      for (const [k, sid] of Object.entries(f.evidence)) checkTier("framework", f.id, `evidence.${k}`, sid);
    }
    if (isObj(f.metric_evidence)) {
      for (const [mid, sid] of Object.entries(f.metric_evidence)) checkTier("framework", f.id, `metric_evidence.${mid}`, sid);
    }
  }
  for (const m of metricById.values()) {
    if (isObj(m.evidence)) {
      for (const [k, sid] of Object.entries(m.evidence)) checkTier("metric", m.id, `evidence.${k}`, sid);
    }
  }

  return {
    errors,
    counts: {
      frameworks: fwList.length,
      kinds: kindsPresent.size,
      tooling: toolingCount,
      metrics: mList.length,
      categories: categoriesPresent.size,
      sources: sList.length,
      excerpts: excerptPresent.size,
    },
  };
}

function isMain() {
  return process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
}

if (isMain()) {
  const contentDir = resolve(process.cwd(), process.env.WIKI_CONTENT_DIR || "content");
  let result;
  try {
    result = validateContent(contentDir);
  } catch (e) {
    console.error(`content ${contentDir}: ${RULE1}: ${e.message}`);
    process.exit(1);
  }
  if (result.errors.length > 0) {
    for (const e of result.errors) console.error(e.line);
    console.error(`validate: FAILED — ${result.errors.length} error(s) in ${contentDir}`);
    process.exit(1);
  }
  const c = result.counts;
  console.log(`validate: OK — ${contentDir}`);
  console.log(`  frameworks: ${c.frameworks} (kinds: ${c.kinds} of 4; tooling kinds: ${c.tooling})`);
  console.log(`  metrics: ${c.metrics} (categories: ${c.categories} of 5)`);
  console.log(`  sources: ${c.sources} (excerpts present: ${c.excerpts})`);
  process.exit(0);
}
