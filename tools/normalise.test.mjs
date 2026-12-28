// Unit tests for tools/normalise.mjs — the one shared normaliser.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeEntities,
  excerptAround,
  isPdfBuffer,
  normaliseQuote,
  normaliseUrl,
  pdfToText,
  scriptPayloadText,
  stripHtml,
} from "./normalise.mjs";

test("normaliseQuote collapses whitespace including NBSP and newlines", () => {
  assert.equal(normaliseQuote("a\u00a0\u00a0b\u0009c\n\nd"), "a b c d");
  assert.equal(normaliseQuote("  padded\u00a0 "), "padded");
});

test("normaliseQuote drops soft hyphen, ZWSP, (R) and (TM)", () => {
  assert.equal(normaliseQuote("co\u00adoperate"), "cooperate");
  assert.equal(normaliseQuote("foo\u200bbar"), "foobar");
  assert.equal(normaliseQuote("Inspect\u00ae AI\u2122"), "Inspect AI");
});

test("normaliseQuote unifies curly quotes and en/em dashes", () => {
  assert.equal(normaliseQuote("\u2018a\u2019 and \u201cb\u201d"), "'a' and \"b\"");
  assert.equal(normaliseQuote("a\u2013b\u2014c"), "a-b-c");
});

test("normaliseQuote never lowercases and applies NFC", () => {
  assert.equal(normaliseQuote("Inspect AI (UK AISI)"), "Inspect AI (UK AISI)");
  assert.equal(normaliseQuote("e\u0301"), "\u00e9");
});

test("stripHtml block-inline: block tags -> space, inline tags -> nothing", () => {
  assert.equal(stripHtml("<p>one</p><p>two</p>", "block-inline"), "one two");
  assert.equal(stripHtml("<p>one <em>two</em></p>", "block-inline"), "one two");
  // inline tag vanishes so its text joins the neighbours
  assert.equal(stripHtml("<div>a<span>b</span>c</div>", "block-inline"), "abc");
});

test("stripHtml every-tag: every tag -> space", () => {
  assert.equal(stripHtml("<p>one</p><p>two</p>", "every-tag"), "one two");
  assert.equal(stripHtml("<div>a<span>b</span>c</div>", "every-tag"), "a b c");
});

test("both strippers drop script/style bodies and decode entities", () => {
  const html = "<style>.x{}</style><p>A &amp; B&nbsp;C</p><script>var hidden = 'secret';</script>";
  for (const mode of ["block-inline", "every-tag"]) {
    const t = stripHtml(html, mode);
    assert.equal(t, "A & B C", mode);
    assert.ok(!t.includes("secret"), mode);
  }
  assert.equal(decodeEntities("&#65;&#x42;&lt;"), "AB<");
});

test("scriptPayloadText reads escaped payloads inside <script>", () => {
  const html = `<div>shell</div><script>self.__next_f.push([1,"{\\"quote\\":\\"hello world\\"}"])</script>`;
  assert.ok(scriptPayloadText(html).includes('"quote":"hello world"'));
});

test("isPdfBuffer detects %PDF- magic bytes, not the suffix", () => {
  const dir = mkdtempSync(join(tmpdir(), "wiki-pdfmagic-"));
  try {
    // a .txt-named file holding PDF bytes is a PDF
    const txt = join(dir, "disguised.txt");
    writeFileSync(txt, Buffer.from("%PDF-1.7\n%\u00e2\u00e3\n", "latin1"));
    assert.equal(isPdfBuffer(readFileSync(txt)), true);
    // a .pdf-named file without the magic bytes is NOT a PDF
    const fake = join(dir, "notreally.pdf");
    writeFileSync(fake, "plain text that merely ends in .pdf\n");
    assert.equal(isPdfBuffer(readFileSync(fake)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pdfToText -layout extracts text when pdftotext is available", () => {
  // minimal one-page PDF with an uncompressed text stream
  const stream = "BT /F1 12 Tf 20 100 Td (PDF quote sentence survives.) Tj ET";
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 2000 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  let out = "%PDF-1.4\n";
  const offs = [];
  for (const o of objs) {
    offs.push(out.length);
    out += o;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offs) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const buf = Buffer.from(out, "latin1");
  assert.equal(isPdfBuffer(buf), true);
  const text = pdfToText(buf);
  if (text === null) return; // pdftotext not on PATH on this host
  assert.ok(normaliseQuote(text).includes("PDF quote sentence survives."));
});

test("normaliseUrl lowercases scheme+host, strips default port, fragment, tracking params, trailing slash", () => {
  assert.equal(normaliseUrl("HTTPS://Example.ORG:443/Path/?b=2&a=1#frag"), "https://example.org/Path?b=2&a=1");
  assert.equal(normaliseUrl("http://example.org:80/x/"), "http://example.org/x");
  assert.equal(normaliseUrl("https://example.org/"), "https://example.org/");
  assert.equal(
    normaliseUrl("https://example.org/p?id=7&utm_source=x&utm_medium=y&fbclid=1&gclid=2&z=9"),
    "https://example.org/p?id=7&z=9",
  );
  // query order is kept, never sorted
  assert.equal(normaliseUrl("https://example.org/p?z=1&a=2"), "https://example.org/p?z=1&a=2");
});

test("excerptAround returns ±200 normalised chars around the quote", () => {
  const quote = "the quoted sentence";
  const text = `${"A".repeat(250)} ${quote} ${"B".repeat(250)}`;
  const excerpt = excerptAround(text, quote, 200);
  assert.equal(excerpt, `${"A".repeat(199)} ${quote} ${"B".repeat(199)}`);
  assert.equal(excerptAround("nothing here", quote), null);
});
