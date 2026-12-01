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
    marked: { parse: (s) => s },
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
    marked: { parse: (s) => s },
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
  assert.equal(critiqueSections[1].customBorder.includes("border-amber-500"), true);
  assert.ok(critiqueSections[3].customBorder.includes("border-indigo-500"));
});

test("7. Diagram Inspector has no wheel zoom on #dia-viewport while zoom, reset, fit, drag-to-pan, shortcuts, and Copy Code work", async () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");

  const code = fs.readFileSync(path.join(__dirname, "../public/js/visualComponents.js"), "utf8");
  const elementsById = new Map();
  const docListeners = new Map();
  let copiedText = null;
  const toasts = [];

  function makeElement(tag, id = "") {
    const classes = new Set();
    const listeners = new Map();
    const attrs = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      _id: id,
      get id() { return this._id; },
      set id(v) {
        this._id = v;
        if (v) elementsById.set(v, this);
      },
      _innerHTML: "",
      get innerHTML() { return this._innerHTML; },
      set innerHTML(html) {
        this._innerHTML = html;
        const idMatches = String(html).matchAll(/id="([^"]+)"/g);
        for (const m of idMatches) {
          if (!elementsById.has(m[1])) {
            const child = makeElement("div", m[1]);
            if (m[1] === "dia-viewport") {
              child.clientWidth = 800;
              child.clientHeight = 500;
              child.getBoundingClientRect = () => ({ width: 800, height: 500 });
            }
            if (m[1] === "dia-zoom-readout") {
              child.innerText = "100%";
            }
          }
        }
      },
      innerText: "",
      textContent: "",
      style: {},
      classList: {
        add: (...cls) => cls.forEach((c) => classes.add(c)),
        remove: (...cls) => cls.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      set className(v) {
        classes.clear();
        String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
      },
      get className() {
        return Array.from(classes).join(" ");
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      appendChild: () => {},
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      listeners,
      trigger: (type, eventObj = {}) => {
        const list = listeners.get(type) || [];
        list.forEach((fn) => fn(eventObj));
      },
      querySelector: (sel) => {
        if (sel && sel.startsWith("#")) return elementsById.get(sel.slice(1)) || null;
        return null;
      },
      querySelectorAll: () => [],
    };
    if (id) elementsById.set(id, el);
    return el;
  }

  const sandbox = {
    window: { innerWidth: 1280, addEventListener: () => {} },
    document: {
      body: { appendChild: () => {}, removeChild: () => {} },
      getElementById: (id) => elementsById.get(id) || null,
      createElement: (tag) => makeElement(tag),
      addEventListener: (type, fn) => {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
    },
    navigator: {
      clipboard: {
        writeText: async (txt) => { copiedText = txt; },
      },
    },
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
    Promise,
    setImmediate,
    setTimeout: (fn) => fn(),
    console,
  };
  let rafCallback = null;
  let clonedSvg = null;
  sandbox.window.requestAnimationFrame = (fn) => { rafCallback = fn; };
  sandbox.window.showToast = (msg, kind) => toasts.push({ msg, kind });
  sandbox.window.global = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  const mockSvg = {
    tagName: "svg",
    viewBox: { baseVal: { width: 400, height: 200 } },
    style: { maxWidth: "400px" },
    getAttribute: (k) => (k === "width" ? "100%" : k === "height" ? null : null),
    removeAttribute: () => {},
    getBoundingClientRect: () => ({ width: 400, height: 200 }),
    cloneNode: () => {
      clonedSvg = {
        tagName: "svg",
        viewBox: { baseVal: { width: 400, height: 200 } },
        style: { maxWidth: "400px" },
        setAttribute: () => {},
        getAttribute: (k) => (k === "width" ? "100%" : null),
        removeAttribute: () => { clonedSvg.style = {}; },
        getBoundingClientRect: () => ({ width: 400, height: 200 }),
      };
      return clonedSvg;
    },
  };

  const rawMermaid = "flowchart TD\n  A[\"Start\"] --> B[\"End\"]";
  const mockCard = {
    tagName: "DIV",
    getAttribute: (k) => (k === "data-mermaid-code" ? rawMermaid : null),
    querySelector: (sel) => (sel === "svg" ? mockSvg : null),
  };

  sandbox.window.AskMyNotesVisuals.openDiagramInspector(mockCard);

  const modal = elementsById.get("diagramInspectorModal");
  const viewport = elementsById.get("dia-viewport");
  const canvas = elementsById.get("dia-canvas");
  const readout = elementsById.get("dia-zoom-readout");
  const zoomInBtn = elementsById.get("dia-zoom-in-btn");
  const zoomOutBtn = elementsById.get("dia-zoom-out-btn");
  const resetBtn = elementsById.get("dia-reset-btn");
  const fitBtn = elementsById.get("dia-fit-btn");
  const copyBtn = elementsById.get("dia-copy-code-btn");

  // Modal must already be visible BEFORE requestAnimationFrame runs diaFitToScreen
  assert.ok(modal && !modal.classList.contains("hidden"));
  assert.equal(typeof rafCallback, "function");
  assert.equal(clonedSvg.style.maxWidth, "none");
  assert.equal(canvas.style.transformOrigin, "0 0");
  rafCallback();
  assert.notEqual(readout.innerText, "100%");
  assert.ok(viewport);
  assert.equal(viewport.listeners.has("wheel"), false, "#dia-viewport must not attach a wheel listener");
  assert.equal(docListeners.has("wheel"), false, "document must not attach a wheel listener for diagram zoom");

  // Reset to 1:1 and test +/- zoom buttons
  resetBtn.trigger("click");
  assert.equal(readout.innerText, "100%");
  assert.equal(canvas.style.transform, "translate(0px, 0px) scale(1)");

  zoomInBtn.trigger("click");
  assert.equal(readout.innerText, "120%");
  assert.equal(canvas.style.transform, "translate(0px, 0px) scale(1.2)");

  zoomOutBtn.trigger("click");
  assert.equal(readout.innerText, "100%");

  // Fit to screen scales 400x200 SVG cleanly into 800x500 viewport
  fitBtn.trigger("click");
  assert.notEqual(readout.innerText, "100%");

  // Drag-to-pan updates translate offsets
  resetBtn.trigger("click");
  viewport.trigger("mousedown", { button: 0, clientX: 100, clientY: 100 });
  (docListeners.get("mousemove") || []).forEach((fn) => fn({ clientX: 145, clientY: 130 }));
  (docListeners.get("mouseup") || []).forEach((fn) => fn({}));
  assert.equal(canvas.style.transform, "translate(45px, 30px) scale(1)");

  // Keyboard shortcuts: +, =, -, _, 0, F, Escape
  const sendKey = (key) => (docListeners.get("keydown") || []).forEach((fn) => fn({ key, preventDefault: () => {}, target: { tagName: "DIV" } }));
  sendKey("0");
  assert.equal(readout.innerText, "100%");
  sendKey("+");
  assert.equal(readout.innerText, "120%");
  sendKey("=");
  assert.equal(readout.innerText, "140%");
  sendKey("-");
  assert.equal(readout.innerText, "120%");
  sendKey("_");
  assert.equal(readout.innerText, "100%");
  sendKey("f");
  assert.notEqual(readout.innerText, "100%");

  // Copy Mermaid Code
  copyBtn.trigger("click");
  await Promise.resolve();
  assert.equal(copiedText, rawMermaid);
  assert.ok(toasts.some((t) => t.kind === "success"));

  // Esc closes modal
  sendKey("Escape");
  assert.equal(modal.classList.contains("hidden"), true);
});

test("8. research.js streamlines toolbar, hides debug strings/callout markers, syncs sidebar counts, and renders Q&A snippet cards", () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");

  const visualCode = fs.readFileSync(path.join(__dirname, "../public/js/visualComponents.js"), "utf8");
  const researchCode = fs.readFileSync(path.join(__dirname, "../public/js/research.js"), "utf8");
  const noop = () => {};
  const outputEl = { innerHTML: "" };
  const qaBox = { innerHTML: "", scrollTop: 0, scrollHeight: 100 };
  const libraryList = { innerHTML: "" };
  const makeBtn = (initialCls = "") => {
    const cls = new Set(initialCls.split(/\s+/).filter(Boolean));
    return {
      disabled: false,
      className: initialCls,
      classList: {
        add: (...a) => a.forEach((x) => cls.add(x)),
        remove: (...a) => a.forEach((x) => cls.delete(x)),
        contains: (x) => cls.has(x),
      },
    };
  };
  const copyBtn = makeBtn();
  const mdBtn = makeBtn();
  const bibBtn = makeBtn("hidden");
  const regenBtn = makeBtn();
  const elMap = {
    "research-analysis-output": outputEl,
    "research-qa-messages": qaBox,
    "research-paper-list": libraryList,
    "analysis-copy-btn": copyBtn,
    "analysis-download-md-btn": mdBtn,
    "analysis-download-bib-btn": bibBtn,
    "analysis-regenerate-btn": regenBtn,
  };

  const sandbox = {
    window: { innerWidth: 1280, addEventListener: noop },
    document: {
      body: { dataset: {}, style: {}, appendChild: noop, removeChild: noop },
      getElementById: (id) => elMap[id] || null,
      addEventListener: noop,
      querySelectorAll: () => [],
    },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    marked: { parse: (s) => s },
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
    setTimeout: noop,
    console,
  };
  sandbox.window.global = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(visualCode, sandbox);
  sandbox.AskMyNotesVisuals = sandbox.window.AskMyNotesVisuals;
  vm.runInContext(researchCode, sandbox);

  vm.runInContext(`
    researchPapers = [
      { document: { id: "doc-1", display_name: "Test Paper", processing_status: "completed", active_version_number: 1, created_at: "2026-01-01T00:00:00Z" }, version_count: 1, analysis_count: 0 }
    ];
    activePaperDetail = {
      document: researchPapers[0].document,
      analyses: [{ id: "a1", status: "completed", analysis_mode: "methodology" }]
    };
    syncLibraryItemFromDetail(activePaperDetail);
    renderLibraryList();
  `, sandbox);
  assert.equal(libraryList.innerHTML.includes("1 analysis"), true);

  sandbox.renderAnalysisResult({
    analysis_mode: "methodology",
    revision_number: 1,
    was_cached: false,
    model_provider: "mock",
    model_name: "mock-1",
    content: "### 1. Research Approach\nGrounded [EV-1].\n\n### 9. Architecture Pipeline Diagram\n```mermaid\nflowchart TD\n  A[\"In\"] --> B[\"Out\"]\n```",
    citations: [{ evidence_id: "ev1", filename: "paper.pdf", page_number: 1, excerpt: "Raw excerpt", citation_tag: "EV-1" }],
    visual_assets: [],
  });

  assert.equal(outputEl.innerHTML.includes("Grounded Evidence &amp; Extracted Passages (1)"), true);
  assert.equal(outputEl.innerHTML.includes('data-action="zoom-diagram"'), true);
  assert.equal(outputEl.innerHTML.includes("mermaid-raw-source hidden"), true);
  assert.equal(outputEl.innerHTML.includes("Regenerate AI Analysis"), false);
  assert.equal(copyBtn.disabled, false);
  assert.equal(mdBtn.disabled, false);
  assert.equal(bibBtn.classList.contains("hidden"), true);

  sandbox.renderAnalysisResult({
    analysis_mode: "citations",
    revision_number: 1,
    was_cached: false,
    model_provider: "evidence_fallback",
    model_name: "evidence_preserving_extraction",
    content: "> [!NOTE]\n> AI synthesis is temporarily unavailable.\n\n### 1. Formatted Academic Citations\n- IEEE\n\n### 2. BibTeX Entry\n```bibtex\n@misc{TestPaper,\n  title = \"Test Paper\"\n}\n```\n\n### 3. Metadata Verification & Completeness\n- Missing: Author list, Publication Year",
    citations: [],
    visual_assets: [],
  });

  assert.equal(outputEl.innerHTML.includes("Evidence-Preserving Fallback"), true);
  assert.equal(outputEl.innerHTML.includes("[!NOTE]"), false);
  assert.equal(outputEl.innerHTML.includes("evidence_preserving_extraction"), false);
  assert.equal(outputEl.innerHTML.includes("evidence_fallback"), false);
  assert.equal(bibBtn.classList.contains("hidden"), false);

  // Q&A fallback renders clean snippet sub-cards with Page pill, no Embedded Visual prefix, and word-boundary truncation
  vm.runInContext(`
    qaMessages = [
      {
        role: "assistant",
        provider: "evidence_fallback",
        confidence: "Low",
        answer: "AI synthesis is currently unavailable.",
        citations: [
          {
            evidence_id: "ev-qa-1",
            filename: "paper.pdf",
            page_number: 3,
            excerpt: "Embedded Visual #1 in paper.pdf: Neural vocoders allow flexible vocal articulation across diverse speaker identities without clipping.",
            citation_tag: "EV-1"
          }
        ],
        visual_assets: []
      }
    ];
    renderQAMessages();
  `, sandbox);
  assert.equal(qaBox.innerHTML.includes("Page 3"), true);
  assert.equal(qaBox.innerHTML.includes("Embedded Visual #1"), false);
  assert.equal(qaBox.innerHTML.includes("[EV-1]"), false);
  assert.equal(qaBox.innerHTML.includes("Neural vocoders allow flexible vocal articulation"), true);
});

test("9. proxyDocumentDownload streams actual document bytes and Content-Disposition filename", async () => {
  const origFindById = User.findById;
  const origSync = backendClient.syncIdentity;
  const origDownload = backendClient.fetchDocumentDownloadResponse;

  try {
    User.findById = () => ({
      lean: async () => ({ _id: "mongo-u1", email: "alice@test.local" }),
    });
    backendClient.syncIdentity = async () => ({ userId: "pg-uuid-1", subjectId: null });
    backendClient.fetchDocumentDownloadResponse = async (pgUserId, docId) => {
      assert.equal(pgUserId, "pg-uuid-1");
      assert.equal(docId, "doc-pdf-1");
      const bytes = Buffer.from("%PDF-1.4 sample paper bytes");
      return {
        ok: true,
        status: 200,
        headers: new Map([
          ["content-type", "application/pdf"],
          ["content-disposition", 'inline; filename="research_paper.pdf"'],
        ]),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      };
    };

    const req = {
      session: { userId: "mongo-u1" },
      params: { documentId: "doc-pdf-1" },
      query: {},
    };
    const res = mockRes();
    await researchController.proxyDocumentDownload(req, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["Content-Type"], "application/pdf");
    assert.equal(res.headers["Content-Disposition"], 'inline; filename="research_paper.pdf"');
    assert.equal(Buffer.isBuffer(res.body), true);
    assert.equal(res.body.toString().startsWith("%PDF-1.4"), true);
  } finally {
    User.findById = origFindById;
    backendClient.syncIdentity = origSync;
    backendClient.fetchDocumentDownloadResponse = origDownload;
  }
});

test("10. renderQAMessages renders Mermaid flowcharts with Zoom inspector and inline [EV-n] citation pills", async () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");

  const visualCode = fs.readFileSync(path.join(__dirname, "../public/js/visualComponents.js"), "utf8");
  const researchCode = fs.readFileSync(path.join(__dirname, "../public/js/research.js"), "utf8");
  const noop = () => {};

  const mermaidTargets = [];
  const qaBox = {
    _innerHTML: "",
    scrollTop: 0,
    scrollHeight: 250,
    set innerHTML(val) {
      this._innerHTML = val;
      mermaidTargets.length = 0;
      const matches = String(val).matchAll(/data-mermaid-code="([^"]+)"/g);
      for (const m of matches) {
        const attrs = new Map([["data-mermaid-code", m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')]]);
        const classes = new Set();
        mermaidTargets.push({
          innerHTML: "",
          innerText: "",
          getAttribute: (k) => attrs.get(k) || null,
          setAttribute: (k, v) => attrs.set(k, v),
          classList: { add: (c) => classes.add(c), contains: (c) => classes.has(c) },
          contains: () => false,
          querySelector: () => ({ style: {} }),
        });
      }
    },
    get innerHTML() {
      return this._innerHTML;
    },
  };

  let renderedMermaidInput = null;
  const sandbox = {
    window: { innerWidth: 1280, addEventListener: noop },
    document: {
      body: { dataset: {}, style: {}, appendChild: noop, removeChild: noop },
      getElementById: (id) => (id === "research-qa-messages" ? qaBox : null),
      addEventListener: noop,
      querySelectorAll: (sel) => (sel.includes("#research-qa-messages") ? mermaidTargets : []),
    },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    marked: { parse: (s) => `<p>${s}</p>` },
    mermaid: {
      parse: async () => true,
      render: async (cid, code) => {
        renderedMermaidInput = code;
        return { svg: `<svg id="${cid}"><g><text>External Services</text></g></svg>` };
      },
    },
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
    Promise,
    setImmediate,
    setTimeout: (fn) => fn(),
    console,
  };
  sandbox.window.global = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(visualCode, sandbox);
  sandbox.AskMyNotesVisuals = sandbox.window.AskMyNotesVisuals;
  vm.runInContext(researchCode, sandbox);

  vm.runInContext(`
    qaMessages = [
      {
        role: "assistant",
        provider: "gemini",
        confidence: "High",
        answer: 'Requests flow through the gateway [EV-1].\\r\\n\\r\\n\`\`\`mermaid\\r\\nflowchart TD\\r\\n  A["User"] --> C["Gateway"]\\r\\n  C -->|"AI/NLU"| D["External Services"]\\r\\n\`\`\`',
        citations: [
          {
            evidence_id: "ev-qa-10",
            filename: "arch.pdf",
            page_number: 2,
            excerpt: "Gateway routes AI/NLU traffic to External Services.",
            citation_tag: "EV-1"
          }
        ],
        visual_assets: []
      }
    ];
    renderQAMessages();
  `, sandbox);

  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(qaBox.innerHTML.includes("mermaid-diagram-card"), true);
  assert.equal(qaBox.innerHTML.includes('data-action="zoom-diagram"'), true);
  assert.equal(qaBox.innerHTML.includes("mermaid-raw-source hidden"), true);
  assert.equal(qaBox.innerHTML.includes("AskMyNotesVisuals.openByKey("), true);
  assert.equal(qaBox.innerHTML.includes("<pre><code"), false);
  assert.ok(renderedMermaidInput && renderedMermaidInput.includes('C -->|"AI/NLU"| D["External Services"]'));
  assert.equal(mermaidTargets.length, 1);
  assert.equal(mermaidTargets[0].innerHTML.includes("<svg"), true);
});

test("11. loadPersistedQaHistory & Node Q&A controllers isolate paper/version threads and rewrite asset URLs", async () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");

  // 1. Controller proxy tests
  const origFindById = User.findById;
  const origSync = backendClient.syncIdentity;
  const origGetQa = backendClient.getResearchQaHistory;
  const origPostQa = backendClient.postResearchQaTurn;
  const origDelQa = backendClient.clearResearchQaHistory;

  try {
    User.findById = () => ({
      lean: async () => ({ _id: "mongo-u1", email: "alice@test.local" }),
    });
    backendClient.syncIdentity = async () => ({ userId: "pg-uuid-1", subjectId: null });
    backendClient.getResearchQaHistory = async (pgUserId, docId, verId) => {
      assert.equal(pgUserId, "pg-uuid-1");
      assert.equal(docId, "doc-a");
      assert.equal(verId, "ver-1");
      return [
        {
          id: "m1",
          role: "user",
          content: "Explain Figure 1",
          citations_json: [],
          visuals_json: [],
        },
        {
          id: "m2",
          role: "assistant",
          content: "Figure 1 shows the encoder [EV-1].",
          citations_json: [{ evidence_id: "e1", visual_asset_url: "/api/v1/assets/a1", citation_tag: "EV-1" }],
          visuals_json: [{ id: "a1", url: "/api/v1/assets/a1" }],
          confidence: "High",
          is_fallback: false,
        },
      ];
    };

    const reqGet = { session: { userId: "mongo-u1" }, params: { documentId: "doc-a" }, query: { version_id: "ver-1" } };
    const resGet = mockRes();
    await researchController.getPaperQaHistory(reqGet, resGet);
    assert.equal(resGet.statusCode, 200);
    assert.equal(resGet.body.messages.length, 2);
    assert.equal(resGet.body.messages[1].citations_json[0].visual_asset_url, "/api/assets/a1");
    assert.equal(resGet.body.messages[1].visuals_json[0].url, "/api/assets/a1");
  } finally {
    User.findById = origFindById;
    backendClient.syncIdentity = origSync;
    backendClient.getResearchQaHistory = origGetQa;
    backendClient.postResearchQaTurn = origPostQa;
    backendClient.clearResearchQaHistory = origDelQa;
  }

  // 2. Frontend loadPersistedQaHistory isolation across paper/version switches
  const visualCode = fs.readFileSync(path.join(__dirname, "../public/js/visualComponents.js"), "utf8");
  const researchCode = fs.readFileSync(path.join(__dirname, "../public/js/research.js"), "utf8");
  const noop = () => {};
  const qaBox = { innerHTML: "", scrollTop: 0, scrollHeight: 0 };

  const sandbox = {
    window: { innerWidth: 1280, addEventListener: noop },
    document: {
      body: { dataset: {}, style: {}, appendChild: noop, removeChild: noop },
      getElementById: (id) => (id === "research-qa-messages" ? qaBox : null),
      addEventListener: noop,
      querySelectorAll: () => [],
    },
    axios: {
      get: async (url) => {
        if (url.includes("ver-v1")) {
          return { data: { messages: [{ id: "1", role: "user", content: "V1 question", citations_json: [], visuals_json: [] }] } };
        }
        return { data: { messages: [] } };
      },
    },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: { clipboard: { writeText: async () => {} } },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL: noop },
    Blob: class { constructor(parts, opts) { this.parts = parts; this.opts = opts; } },
    Set, Map, Array, JSON, Math, Date, RegExp, Error, Number, String, Boolean, Promise,
    setTimeout: noop,
    console,
  };
  sandbox.window.global = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(visualCode, sandbox);
  sandbox.AskMyNotesVisuals = sandbox.window.AskMyNotesVisuals;
  vm.runInContext(researchCode, sandbox);

  await sandbox.loadPersistedQaHistory("doc-a", "ver-v1");
  assert.equal(qaBox.innerHTML.includes("V1 question"), true);

  await sandbox.loadPersistedQaHistory("doc-a", "ver-v2");
  assert.equal(qaBox.innerHTML.includes("V1 question"), false);
  assert.equal(qaBox.innerHTML.includes("Ask specific questions about the paper"), true);
});

test("12. KaTeX assets & math tokens survive Markdown parsing intact while preserving currency amounts", async () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");

  const headerHtml = fs.readFileSync(path.join(__dirname, "../views/partials/header.ejs"), "utf8");
  assert.equal(headerHtml.includes("katex.min.css"), true);
  assert.equal(headerHtml.includes("katex.min.js"), true);
  assert.equal(headerHtml.includes("auto-render.min.js"), true);

  const visualCode = fs.readFileSync(path.join(__dirname, "../public/js/visualComponents.js"), "utf8");
  const researchCode = fs.readFileSync(path.join(__dirname, "../public/js/research.js"), "utf8");
  const chatCode = fs.readFileSync(path.join(__dirname, "../public/js/chat.js"), "utf8");
  const noop = () => {};

  // Simulated CommonMark parser that converts _..._ -> <em>...</em> and strips backslash escapes
  const mockMarked = {
    setOptions: noop,
    parse: (src) => {
      const html = String(src)
        .replace(/_([^_]+)_/g, "<em>$1</em>")
        .replace(/\\([\\*_[\]()])/g, "$1");
      return `<p>${html}</p>`;
    },
  };

  let researchMathCalls = 0;
  const outEl = { innerHTML: "" };
  const qaBox = { innerHTML: "", scrollTop: 0, scrollHeight: 0 };
  const sandbox = {
    window: { innerWidth: 1280, addEventListener: noop },
    document: {
      body: { dataset: {}, style: {}, appendChild: noop, removeChild: noop },
      getElementById: (id) => (id === "research-analysis-output" ? outEl : id === "research-qa-messages" ? qaBox : null),
      addEventListener: noop,
      querySelectorAll: () => [],
      querySelector: () => null,
    },
    renderMathInElement: (el, opts) => {
      researchMathCalls += 1;
      assert.ok(el);
      assert.equal(Array.isArray(opts.delimiters), true);
    },
    marked: mockMarked,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: { clipboard: { writeText: async () => {} } },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL: noop },
    Blob: class { constructor(parts, opts) { this.parts = parts; this.opts = opts; } },
    Set, Map, Array, JSON, Math, Date, RegExp, Error, Number, String, Boolean, Promise,
    setTimeout: noop,
    console,
  };
  sandbox.window.global = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(visualCode, sandbox);
  sandbox.AskMyNotesVisuals = sandbox.window.AskMyNotesVisuals;
  vm.runInContext(researchCode, sandbox);

  const sampleMd = String.raw`### 1. Formulation
Wave: $\sin(\frac{2\pi \times Month}{12}) + x_1 + x_2$ and display: $$E = mc^2$$ plus budget $500 or $10 to $20.`;
  const parsedResearch = sandbox.renderMd(sampleMd);
  assert.equal(parsedResearch.includes(String.raw`$\sin(\frac{2\pi \times Month}{12}) + x_1 + x_2$`), true);
  assert.equal(parsedResearch.includes("$$E = mc^2$$"), true);
  assert.equal(parsedResearch.includes("<em>"), false);
  assert.equal(parsedResearch.includes("$500 or $10 to $20"), true);

  vm.runInContext(`
    activePaperDetail = { document: { id: "d1", display_name: "MathPaper" } };
    renderAnalysisResult({
      analysis_mode: "breakdown",
      revision_number: 1,
      was_cached: false,
      content: ${JSON.stringify(sampleMd)},
      citations: [],
      visual_assets: []
    });
    qaMessages = [{ role: "assistant", provider: "gemini", confidence: "High", answer: ${JSON.stringify(sampleMd)}, citations: [], visual_assets: [] }];
    renderQAMessages();
  `, sandbox);
  assert.equal(researchMathCalls, 2);

  // Also verify Subject Chat (chat.js) preserves LaTeX without regex-stripping \frac or underscores
  let chatMathCalls = 0;
  const chatBox = { innerHTML: "", dataset: {}, addEventListener: noop };
  const chatSandbox = {
    window: { innerWidth: 1280, addEventListener: noop, scrollTo: noop, speechSynthesis: null },
    document: {
      body: { dataset: {}, style: {}, appendChild: noop, removeChild: noop },
      documentElement: { scrollHeight: 100 },
      getElementById: (id) => (id === "chat-box" ? chatBox : null),
      addEventListener: noop,
      querySelectorAll: () => [],
    },
    renderMathInElement: () => { chatMathCalls += 1; },
    marked: mockMarked,
    subjectId: "subj-math",
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    Set, Map, Array, JSON, Math, Date, RegExp, Error, Number, String, Boolean, Promise,
    setTimeout: noop,
    console,
  };
  vm.createContext(chatSandbox);
  vm.runInContext(chatCode, chatSandbox);
  const chatHtml = chatSandbox.renderMarkdown(sampleMd);
  assert.equal(chatHtml.includes(String.raw`$\sin(\frac{2\pi \times Month}{12}) + x_1 + x_2$`), true);
  assert.equal(chatHtml.includes("$$E = mc^2$$"), true);
  assert.equal(chatHtml.includes("<em>"), false);
  assert.equal(chatHtml.includes("$500 or $10 to $20"), true);
  vm.runInContext(`messages = [{ role: "assistant", answer: ${JSON.stringify(sampleMd)} }]; renderMessages();`, chatSandbox);
  assert.equal(chatMathCalls, 1);
});

test("13. Section 9 Architecture Pipeline Diagram renders unescaped card and splits collapsed single-line Mermaid edges", async () => {
  const fs = require("fs");
  const path = require("path");
  const vm = require("vm");

  const visualCode = fs.readFileSync(path.join(__dirname, "../public/js/visualComponents.js"), "utf8");
  const researchCode = fs.readFileSync(path.join(__dirname, "../public/js/research.js"), "utf8");
  const noop = () => {};
  const mermaidTargets = [];
  const outEl = {
    _innerHTML: "",
    set innerHTML(val) {
      this._innerHTML = val;
      mermaidTargets.length = 0;
      const matches = String(val).matchAll(/data-mermaid-code="([^"]+)"/g);
      for (const m of matches) {
        const attrs = new Map([["data-mermaid-code", m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")]]);
        const classes = new Set();
        mermaidTargets.push({
          innerHTML: "",
          innerText: "",
          getAttribute: (k) => attrs.get(k) || null,
          setAttribute: (k, v) => attrs.set(k, v),
          classList: { add: (c) => classes.add(c), contains: (c) => classes.has(c) },
          contains: () => false,
          querySelector: () => ({ style: {} }),
        });
      }
    },
    get innerHTML() {
      return this._innerHTML;
    },
  };

  let capturedCode = "";
  const sandbox = {
    window: { innerWidth: 1280, addEventListener: noop },
    document: {
      body: { dataset: {}, style: {}, appendChild: noop, removeChild: noop },
      getElementById: (id) => (id === "research-analysis-output" ? outEl : null),
      addEventListener: noop,
      querySelectorAll: (sel) => (sel.includes("#research-analysis-output") ? mermaidTargets : []),
      querySelector: () => null,
    },
    // CommonMark-like parser that wraps indented lines (>=4 spaces) in <pre><code> and HTML-escapes them
    marked: {
      parse: (src) =>
        String(src)
          .split(/\n{2,}/)
          .map((blk) =>
            /^ {4,}/m.test(blk)
              ? `<pre><code>${blk.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</code></pre>`
              : `<p>${blk}</p>`
          )
          .join("\n"),
    },
    mermaid: {
      parse: async () => true,
      render: async (cid, code) => {
        capturedCode = code;
        return { svg: `<svg id="${cid}"><g><text>Pipeline</text></g></svg>` };
      },
    },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: { clipboard: { writeText: async () => {} } },
    URL: { createObjectURL: () => "blob:test", revokeObjectURL: noop },
    Blob: class { constructor(parts, opts) { this.parts = parts; this.opts = opts; } },
    Set, Map, Array, JSON, Math, Date, RegExp, Error, Number, String, Boolean, Promise,
    setTimeout: (fn) => fn(),
    console,
  };
  sandbox.window.global = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(visualCode, sandbox);
  sandbox.AskMyNotesVisuals = sandbox.window.AskMyNotesVisuals;
  vm.runInContext(researchCode, sandbox);

  const collapsedContent = [
    "### 9. Architecture Pipeline Diagram",
    '```mermaid',
    'flowchart TD A["Input Paper"] --> B["OCR Parser"] B["OCR Parser"] -->|"chunks"| C["Vector Store"] C --> D["Synthesis"]',
    "```",
  ].join("\n");

  vm.runInContext(`
    activePaperDetail = { document: { id: "d9", display_name: "ArchPaper" } };
    renderAnalysisResult({
      analysis_mode: "breakdown",
      revision_number: 1,
      was_cached: false,
      content: ${JSON.stringify(collapsedContent)},
      citations: [],
      visual_assets: []
    });
  `, sandbox);

  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(outEl.innerHTML.includes('<div class="mermaid-diagram-card'), true);
  assert.equal(outEl.innerHTML.includes("&lt;div class=&quot;mermaid-diagram-card"), false);
  assert.equal(outEl.innerHTML.includes("<pre><code>"), false);
  assert.equal(mermaidTargets.length, 1);
  assert.equal(mermaidTargets[0].innerHTML.includes("<svg"), true);
  assert.deepEqual(capturedCode.split("\n"), [
    "flowchart TD",
    'A["Input Paper"] --> B["OCR Parser"]',
    'B["OCR Parser"] -->|"chunks"| C["Vector Store"]',
    'C --> D["Synthesis"]',
  ]);
});






