const test = require("node:test");
const assert = require("node:assert/strict");

const User = require("../models/User");
const backendClient = require("../services/backendClient");
const researchController = require("../controllers/researchController");

function mockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(k, v) {
      this.headers[k] = v;
    },
    json(data) {
      this.body = data;
      return this;
    },
    send(data) {
      this.body = data;
      return this;
    },
  };
  return res;
}

test("1. rewriteAssetUrls rewrites FastAPI /api/v1/assets URLs to Express /api/assets proxy", () => {
  const payload = {
    citations: [{ evidence_id: "ev1", visual_asset_url: "/api/v1/assets/abc-123" }],
    visual_assets: [{ id: "abc-123", url: "/api/v1/assets/abc-123" }],
  };
  const out = researchController.rewriteAssetUrls(payload);
  assert.equal(out.citations[0].visual_asset_url, "/api/assets/abc-123");
  assert.equal(out.visual_assets[0].url, "/api/assets/abc-123");
});

test("2. listPapers syncs authenticated user and returns user's research library", async () => {
  const origFindById = User.findById;
  const origSync = backendClient.syncIdentity;
  const origList = backendClient.listResearchPapers;

  try {
    User.findById = () => ({
      lean: async () => ({ _id: "mongo-u1", email: "alice@test.local", name: "Alice" }),
    });
    backendClient.syncIdentity = async () => ({ userId: "pg-uuid-1", subjectId: null });
    backendClient.listResearchPapers = async (pgUserId) => {
      assert.equal(pgUserId, "pg-uuid-1");
      return [{ document: { id: "doc-1", display_name: "Paper.pdf" }, version_count: 1, analysis_count: 2 }];
    };

    const req = { session: { userId: "mongo-u1" } };
    const res = mockRes();
    await researchController.listPapers(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.papers.length, 1);
    assert.equal(res.body.papers[0].document.display_name, "Paper.pdf");
  } finally {
    User.findById = origFindById;
    backendClient.syncIdentity = origSync;
    backendClient.listResearchPapers = origList;
  }
});

test("3. askPaperQuestion proxies grounded visual RAG and rewrites asset URLs", async () => {
  const origFindById = User.findById;
  const origSync = backendClient.syncIdentity;
  const origQuery = backendClient.queryGroundedRag;

  try {
    User.findById = () => ({
      lean: async () => ({ _id: "mongo-u1", email: "alice@test.local", customApiKey: "k1" }),
    });
    backendClient.syncIdentity = async () => ({ userId: "pg-uuid-1", subjectId: null });
    backendClient.queryGroundedRag = async (pgUserId, payload, userDoc) => {
      assert.equal(pgUserId, "pg-uuid-1");
      assert.equal(payload.document_id, "doc-99");
      assert.equal(userDoc.customApiKey, "k1");
      return {
        answer: "Diagram shows encoder [EV-1].",
        confidence: "High",
        insufficient_evidence: false,
        citations: [{ evidence_id: "ev-1", visual_asset_url: "/api/v1/assets/asset-9" }],
        visual_assets: [{ id: "asset-9", url: "/api/v1/assets/asset-9" }],
      };
    };

    const req = {
      session: { userId: "mongo-u1" },
      params: { paperId: "doc-99" },
      body: { query: "Explain the diagram", conversation: [] },
    };
    const res = mockRes();
    await researchController.askPaperQuestion(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.citations[0].visual_asset_url, "/api/assets/asset-9");
    assert.equal(res.body.visual_assets[0].url, "/api/assets/asset-9");
  } finally {
    User.findById = origFindById;
    backendClient.syncIdentity = origSync;
    backendClient.queryGroundedRag = origQuery;
  }
});

test("4. research.js parses 9 structured breakdown sections and formats BibTeX actions cleanly", () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");

  const code = fs.readFileSync(path.join(__dirname, "../public/js/research.js"), "utf8");
  const noop = () => {};
  const sandbox = {
    window: { innerWidth: 1280, addEventListener: noop },
    document: {
      body: { dataset: {}, style: {}, appendChild: noop, removeChild: noop },
      getElementById: () => null,
      addEventListener: noop,
      querySelectorAll: () => [],
    },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: { clipboard: { writeText: async () => {} } },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL: noop },
    Blob: class { constructor(parts, opts) { this.parts = parts; this.opts = opts; } },
    Set,
    Map,
    Array,
    JSON,
    Math,
    Date,
    RegExp,
    Error,
    Number,
    String,
    Boolean,
    setTimeout,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  const sampleBreakdown = `
### 1. Paper Overview
Attention Is All You Need introduces the Transformer.

### 2. Abstract in Simple Terms
Sequence models without recurrent layers.

### 3. Research Problem
Sequential computation prevents parallelization.

### 4. Research Objectives
Replace RNNs with multi-headed attention.

### 5. Proposed Methodology
Complete self-attention architecture.

### 6. Experimental Setup
WMT 2014 English-German and English-French.

### 7. Results and Findings
28.4 BLEU score, beating ensembles.

### 8. Limitations
Not stated in paper: Quadratic memory complexity with sequence length.

### 9. Key Takeaways
Transformer achieves state of the art with parallel training.
`;

  const sections = sandbox.parseAnalysisSections(sampleBreakdown);
  assert.equal(sections.length, 9);
  assert.equal(sections[0].title, "1. Paper Overview");
  assert.equal(sections[8].title, "9. Key Takeaways");
  assert.ok(sections[0].icon.includes("fa-book-open"));
  assert.ok(sections[7].icon.includes("fa-triangle-exclamation"));

  // BibTeX parsing
  const bibSample = `### 1. BibTeX Entry
\`\`\`bibtex
@article{vaswani2017attention,
  title={Attention is all you need},
  author={Vaswani, Ashish},
  year={2017}
}
\`\`\`

### 2. Standard Academic Formats
APA: Vaswani (2017)...`;

  const bibSections = sandbox.parseAnalysisSections(bibSample);
  assert.equal(bibSections.length, 2);
  assert.equal(bibSections[0].title, "1. BibTeX Entry");
  assert.ok(bibSections[0].icon.includes("fa-quote-left"));
});

test("5. visualComponents.js exports openDiagramInspector with zoom, pan, and fit controls", () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");

  const code = fs.readFileSync(path.join(__dirname, "../public/js/visualComponents.js"), "utf8");
  const noop = () => {};
  const mockElements = new Map();

  const sandbox = {
    window: { innerWidth: 1280, addEventListener: noop },
    document: {
      body: { appendChild: noop },
      getElementById: (id) => mockElements.get(id) || null,
      createElement: (tag) => {
        const el = {
          tagName: tag.toUpperCase(),
          id: "",
          className: "",
          innerHTML: "",
          classList: {
            contains: () => false,
            remove: noop,
            add: noop,
          },
          addEventListener: noop,
          querySelector: () => null,
          querySelectorAll: () => [],
          style: {},
        };
        return el;
      },
      addEventListener: noop,
    },
    navigator: { clipboard: { writeText: async () => {} } },
    Set,
    Map,
    Array,
    JSON,
    Math,
    Date,
    RegExp,
    Error,
    Number,
    String,
    Boolean,
    setTimeout: noop,
    console,
  };
  sandbox.window.global = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  assert.ok(sandbox.window.AskMyNotesVisuals);
  assert.equal(typeof sandbox.window.AskMyNotesVisuals.openDiagramInspector, "function");
  assert.equal(typeof sandbox.window.AskMyNotesVisuals.diaFitToScreen, "function");
  assert.equal(typeof sandbox.window.AskMyNotesVisuals.diaResetZoom, "function");
  assert.equal(typeof sandbox.window.AskMyNotesVisuals.closeDiagramInspector, "function");
});

test("6. research.js parseAnalysisSections categorizes critique, methodology, and citations with custom styling", () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");

  const code = fs.readFileSync(path.join(__dirname, "../public/js/research.js"), "utf8");
  const noop = () => {};
  const sandbox = {
    window: { innerWidth: 1280, addEventListener: noop },
    document: {
      body: { dataset: {}, style: {}, appendChild: noop, removeChild: noop },
      getElementById: () => null,
      addEventListener: noop,
      querySelectorAll: () => [],
    },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: { clipboard: { writeText: async () => {} } },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL: noop },
    Blob: class { constructor(parts, opts) { this.parts = parts; this.opts = opts; } },
    Set,
    Map,
    Array,
    JSON,
    Math,
    Date,
    RegExp,
    Error,
    Number,
    String,
    Boolean,
    setTimeout,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  // Peer critique parsing
  const critiqueSample = `
> [!NOTE]
> AI-enhanced analysis is verified.

### 1. Strengths
- Highly novel formulation.

### 2. Limitations
- Author-Acknowledged Limitations: High computational memory.
- Potential Methodological Weaknesses: Limited dataset benchmarks.

### 3. Critical Evaluation
- Reproducibility concerns.

### 5. Reviewer Recommendation & Rationale
- Recommendation: Strong Accept.
`;

  const critiqueSections = sandbox.parseAnalysisSections(critiqueSample);
  assert.ok(critiqueSections.preamble.includes("AI-enhanced analysis is verified"));
  assert.equal(critiqueSections.length, 4);
  assert.ok(critiqueSections[0].customBorder.includes("border-emerald-500"));
  assert.ok(critiqueSections[1].customBorder.includes("border-amber-500"));
  assert.ok(critiqueSections[3].customBorder.includes("border-indigo-500"));
});


