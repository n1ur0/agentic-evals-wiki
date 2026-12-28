// Live-path tests through the real fetch path: a local http.createServer stands
// in for the web.  Covers fetch-sources.mjs (writes excerpts only on success)
// and verify-sources.mjs (read-only, exit taxonomy 0 / 1 / 2 / 3).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FETCH_SOURCES = join(HERE, "fetch-sources.mjs");
const VERIFY_SOURCES = join(HERE, "verify-sources.mjs");
const TODAY = new Date().toISOString().slice(0, 10);

function runScript(script, contentDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, WIKI_CONTENT_DIR: contentDir },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${script} timed out\n${stdout}\n${stderr}`));
    }, 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      const text = `${stdout}${stderr}`.trim();
      resolve({ status: code, stdout, stderr, lines: text ? text.split(/\r?\n/) : [] });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
}

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}`, port);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

async function refusedPort() {
  const server = http.createServer(() => {});
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  return port;
}

function makeContentDir(sources, excerpts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wiki-live-"));
  writeFileSync(join(dir, "sources.json"), JSON.stringify({ sources }, null, 2) + "\n");
  if (Object.keys(excerpts).length > 0) {
    mkdirSync(join(dir, ".sources"), { recursive: true });
    for (const [id, ex] of Object.entries(excerpts)) {
      writeFileSync(join(dir, ".sources", `${id}.json`), JSON.stringify(ex, null, 2) + "\n");
    }
  }
  return dir;
}

function hashTree(dir) {
  if (!existsSync(dir)) return "absent";
  const h = createHash("sha256");
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) {
        h.update(`D:${relative(dir, p)}\n`);
        walk(p);
      } else {
        h.update(`F:${relative(dir, p)}\n`);
        h.update(readFileSync(p));
      }
    }
  };
  walk(dir);
  return h.digest("hex");
}

function makePdf(text) {
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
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
  return Buffer.from(out, "latin1");
}

const html = (body) => `<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`;

function excerptOf(dir, id) {
  return JSON.parse(readFileSync(join(dir, ".sources", `${id}.json`), "utf8"));
}

test("fetch-sources: clean page exits 0 and writes an excerpt with status 200", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>Alpha context. The quote sentence survives whitespace checks. Omega context.</p>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([{ id: "s1", url, quote: "The quote sentence survives whitespace checks" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s1 | ${url} | 200 | ok | ${TODAY}`), r.stdout);
        assert.match(r.stdout, /fetch-sources: written 1 \/ kept-old 0/);
        const ex = excerptOf(dir, "s1");
        assert.equal(ex.url, url);
        assert.equal(ex.status, 200);
        assert.equal(ex.rendering, "html");
        assert.match(ex.fetchedAt, /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(ex.excerpt.includes("The quote sentence survives whitespace checks."));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: mutated quote exits 1 and writes nothing", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>The page was edited and no longer carries the sentence.</p>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([{ id: "s1", url, quote: "this sentence is not on the page" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s1 | ${url} | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.match(r.stdout, /fetch-sources: written 0 \/ kept-old 1 \(s1\)/);
        assert.equal(existsSync(join(dir, ".sources", "s1.json")), false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: 403 exits 3 and writes nothing", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(403, { "content-type": "text/html" });
      res.end("<h1>Forbidden</h1>");
    },
    async (base) => {
      const url = `${base}/blocked`;
      const dir = makeContentDir([{ id: "s1", url, quote: "anything" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 3, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s1 | ${url} | 403 | http-error | ${TODAY}`), r.stdout);
        assert.equal(existsSync(join(dir, ".sources", "s1.json")), false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: refused port exits 2", async () => {
  const port = await refusedPort();
  const url = `http://127.0.0.1:${port}/page`;
  const dir = makeContentDir([{ id: "s1", url, quote: "anything" }]);
  try {
    const r = await runScript(FETCH_SOURCES, dir);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.ok(r.lines.includes(`s1 | ${url} | - | network-error | ${TODAY}`), r.stdout);
    assert.equal(existsSync(join(dir, ".sources", "s1.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fetch-sources: an HTML quote must survive BOTH tag strippers", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<div>alpha<span>beta</span>gamma</div>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([
        { id: "s-both", url, quote: "alpha" },
        { id: "s-every-only", url, quote: "alpha beta gamma" },
        { id: "s-block-only", url, quote: "alphabetagamma" },
      ]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s-both | ${url} | 200 | ok | ${TODAY}`), r.stdout);
        assert.ok(r.lines.includes(`s-every-only | ${url} | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.ok(r.lines.includes(`s-block-only | ${url} | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.match(r.stdout, /written 1 \/ kept-old 2 \(s-every-only, s-block-only\)/);
        assert.equal(excerptOf(dir, "s-both").rendering, "html");
        assert.equal(existsSync(join(dir, ".sources", "s-every-only.json")), false);
        assert.equal(existsSync(join(dir, ".sources", "s-block-only.json")), false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: quote inside a script payload records rendering script-payload", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html('<div id="app">shell only</div><script>window.__DATA__ = {"body":"the payload carries this sentence"}</script>'));
    },
    async (base) => {
      const url = `${base}/app`;
      const dir = makeContentDir([{ id: "s1", url, quote: "the payload carries this sentence" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        const ex = excerptOf(dir, "s1");
        assert.equal(ex.rendering, "script-payload");
        assert.ok(ex.excerpt.includes("the payload carries this sentence"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: Discourse shell falls back to <url>.md and records discourse-md", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/t/topic/1.md") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("# Topic\n\nThe discourse markdown carries this sentence.\n");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html('<meta name="generator" content="Discourse 3.2"><div id="main">loading…</div>'));
    },
    async (base) => {
      const url = `${base}/t/topic/1`;
      const dir = makeContentDir([{ id: "s1", url, quote: "The discourse markdown carries this sentence" }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        const ex = excerptOf(dir, "s1");
        assert.equal(ex.rendering, "discourse-md");
        assert.ok(ex.excerpt.includes("The discourse markdown carries this sentence"));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("fetch-sources: PDF is recognised by %PDF- magic bytes even at a .txt URL", async () => {
  const pdf = makePdf("PDF quote sentence survives.");
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(pdf);
    },
    async (base) => {
      const url = `${base}/document.txt`;
      const dir = makeContentDir([{ id: "s1", url, quote: "PDF quote sentence survives." }]);
      try {
        const r = await runScript(FETCH_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        const ex = excerptOf(dir, "s1");
        assert.equal(ex.rendering, "pdf");
        assert.ok(ex.excerpt.includes("PDF quote sentence survives."));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("verify-sources: clean run exits 0 and leaves the content dir byte-identical", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>The live page still carries the verified sentence.</p>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([{ id: "s1", url, quote: "The live page still carries the verified sentence" }], {
        s1: { url, fetchedAt: "2020-01-01", rendering: "html", status: 200, excerpt: "stale excerpt that is never refreshed by verify" },
      });
      try {
        const before = hashTree(dir);
        const r = await runScript(VERIFY_SOURCES, dir);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s1 | ${url} | 200 | ok | ${TODAY}`), r.stdout);
        assert.match(r.stdout, /verify-sources: 1 sources — 1 ok, 0 quote-missing, 0 http-error, 0 network-error — exit 0/);
        assert.equal(hashTree(dir), before, "verify-sources must never write to the content dir");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("verify-sources: mutated page exits 1 and leaves the committed excerpt untouched", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>The page changed.</p>"));
    },
    async (base) => {
      const url = `${base}/page`;
      const dir = makeContentDir([{ id: "s1", url, quote: "The live page still carries the verified sentence" }], {
        s1: { url, fetchedAt: "2020-01-01", rendering: "html", status: 200, excerpt: "committed excerpt stays put" },
      });
      try {
        const before = hashTree(dir);
        const r = await runScript(VERIFY_SOURCES, dir);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s1 | ${url} | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.equal(hashTree(dir), before);
        assert.equal(excerptOf(dir, "s1").excerpt, "committed excerpt stays put");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("verify-sources: reports every source and applies exit precedence 1 > 3 > 2", async () => {
  await withServer(
    (req, res) => {
      if (req.url === "/forbidden") {
        res.writeHead(403);
        res.end("no");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html("<p>page without the quote</p>"));
    },
    async (base) => {
      const deadPort = await refusedPort();
      const dir = makeContentDir(
        [
          { id: "s-http", url: `${base}/forbidden`, quote: "x" },
          { id: "s-net", url: `http://127.0.0.1:${deadPort}/page`, quote: "x" },
          { id: "s-rot", url: `${base}/page`, quote: "missing quote sentence" },
        ],
      );
      try {
        const r = await runScript(VERIFY_SOURCES, dir);
        // quote-missing (1) beats http-error (3) which beats network-error (2)
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.ok(r.lines.includes(`s-http | ${base}/forbidden | 403 | http-error | ${TODAY}`), r.stdout);
        assert.ok(r.lines.includes(`s-net | http://127.0.0.1:${deadPort}/page | - | network-error | ${TODAY}`), r.stdout);
        assert.ok(r.lines.includes(`s-rot | ${base}/page | 200 | quote-missing | ${TODAY}`), r.stdout);
        assert.match(r.stdout, /verify-sources: failed ids: s-http, s-net, s-rot/);
        assert.equal(existsSync(join(dir, ".sources")), false, "verify-sources must not create .sources");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

test("verify-sources: http-error (3) beats network-error (2); network alone exits 2", async () => {
  await withServer(
    (req, res) => {
      res.writeHead(403);
      res.end("no");
    },
    async (base) => {
      const deadPort = await refusedPort();
      const dir = makeContentDir([
        { id: "s-http", url: `${base}/forbidden`, quote: "x" },
        { id: "s-net", url: `http://127.0.0.1:${deadPort}/page`, quote: "x" },
      ]);
      try {
        const mixed = await runScript(VERIFY_SOURCES, dir);
        assert.equal(mixed.status, 3, mixed.stdout + mixed.stderr);

        const netDir = makeContentDir([{ id: "s-net", url: `http://127.0.0.1:${deadPort}/page`, quote: "x" }]);
        try {
          const net = await runScript(VERIFY_SOURCES, netDir);
          assert.equal(net.status, 2, net.stdout + net.stderr);
        } finally {
          rmSync(netDir, { recursive: true, force: true });
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
