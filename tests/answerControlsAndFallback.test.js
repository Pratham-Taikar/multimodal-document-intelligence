const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const multer = require("multer");

const { isAuthenticated } = require("../middleware/auth");
const upload = require("../config/multer");
const backendClient = require("../services/backendClient");
const Subject = require("../models/Subject");
const ChatFeedback = require("../models/ChatFeedback");
const chatController = require("../controllers/chatController");
const { calculateSimilarity, resolveScopedChunks } = require("../services/ragService");

function mockRes() {
  return {
    statusCode: 200,
    redirectTarget: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    redirect(target) {
      this.redirectTarget = target;
      this.statusCode = 302;
      return this;
    },
    json(data) {
      this.body = data;
      return this;
    },
  };
}

test("1. isAuthenticated returns 401 JSON for /api/* and redirects HTML views", () => {
  const apiReq = { originalUrl: "/api/research/papers", headers: { accept: "application/json" } };
  const apiRes = mockRes();
  let called = false;
  isAuthenticated(apiReq, apiRes, () => { called = true; });
  assert.equal(called, false);
  assert.equal(apiRes.statusCode, 401);
  assert.match(apiRes.body.message, /Authentication required/i);

  const pageReq = { originalUrl: "/research", headers: { accept: "text/html" } };
  const pageRes = mockRes();
  isAuthenticated(pageReq, pageRes, () => { called = true; });
  assert.equal(pageRes.redirectTarget, "/login");
});

test("2. upload.handleUpload maps Multer LIMIT_FILE_SIZE -> 413 and unsupported files -> 400 JSON", () => {
  const mwSize = upload.handleUpload((_req, _res, cb) => cb(new multer.MulterError("LIMIT_FILE_SIZE")));
  const res413 = mockRes();
  mwSize({}, res413, () => { });
  assert.equal(res413.statusCode, 413);
  assert.match(res413.body.message, /25MB/i);

  const mwBadExt = upload.handleUpload((_req, _res, cb) => cb(new Error("Only PDF, TXT, DOCX, PPTX, and Image files are allowed")));
  const res400 = mockRes();
  mwBadExt({}, res400, () => { });
  assert.equal(res400.statusCode, 400);
  assert.match(res400.body.message, /Only PDF/i);
});

test("3. backendClient maps ECONNREFUSED to HTTP 503 without leaking internal URLs or secrets", async () => {
  const origFetch = global.fetch;
  try {
    global.fetch = async () => {
      const err = new TypeError("fetch failed");
      err.cause = { code: "ECONNREFUSED" };
      throw err;
    };

    await assert.rejects(
      () => backendClient.listResearchPapers("user-uuid-1"),
      (err) => {
        assert.equal(err.status, 503);
        assert.match(err.message, /temporarily unavailable/i);
        assert.doesNotMatch(err.message, /127\.0\.0\.1|secret/i);
        return true;
      }
    );
  } finally {
    global.fetch = origFetch;
  }
});

test("4. submitFeedback persists valid votes, prevents duplicate submissions, and enforces ownership", async () => {
  const origSubjectFindOne = Subject.findOne;
  const origFeedbackFindOne = ChatFeedback.findOne;
  const origFindOneAndUpdate = ChatFeedback.findOneAndUpdate;

  try {
    // Missing params -> 400
    const badRes = mockRes();
    await chatController.submitFeedback({ session: { userId: "u1" }, body: { vote: "up" } }, badRes);
    assert.equal(badRes.statusCode, 400);

    // Non-owned subject -> 404
    Subject.findOne = () => ({ lean: async () => null });
    const notFoundRes = mockRes();
    await chatController.submitFeedback(
      { session: { userId: "u1" }, body: { subjectId: "s1", messageKey: "k1", vote: "up" } },
      notFoundRes
    );
    assert.equal(notFoundRes.statusCode, 404);

    // New vote -> 201 recorded
    Subject.findOne = () => ({ lean: async () => ({ _id: "s1", userId: "u1" }) });
    ChatFeedback.findOne = () => ({ lean: async () => null });
    ChatFeedback.findOneAndUpdate = async () => ({ _id: "fb1", vote: "up" });

    const createRes = mockRes();
    await chatController.submitFeedback(
      { session: { userId: "u1" }, body: { subjectId: "s1", messageKey: "k1", vote: "up", questionText: "Q", answerPreview: "A" } },
      createRes
    );
    assert.equal(createRes.statusCode, 201);
    assert.equal(createRes.body.status, "recorded");
    assert.equal(createRes.body.vote, "up");

    // Repeated identical click -> 200 already_recorded
    ChatFeedback.findOne = () => ({ lean: async () => ({ _id: "fb1", vote: "up" }) });
    const dupRes = mockRes();
    await chatController.submitFeedback(
      { session: { userId: "u1" }, body: { subjectId: "s1", messageKey: "k1", vote: "up" } },
      dupRes
    );
    assert.equal(dupRes.statusCode, 200);
    assert.equal(dupRes.body.status, "already_recorded");
  } finally {
    Subject.findOne = origSubjectFindOne;
    ChatFeedback.findOne = origFeedbackFindOne;
    ChatFeedback.findOneAndUpdate = origFindOneAndUpdate;
  }
});

test("5. legacy ragService stops substring leaks and isolates syllabus documents from assignments", () => {
  // "Tell" must not substring-match "intelligent" or "theorem"
  assert.equal(calculateSimilarity("Tell me details", "Theorem of intelligent systems"), 0);

  const chunks = [
    { originalName: "AI_ASSIGNMENT_1.docx", chunkIndex: 0, content: "Assignment 1: Implement BFS search." },
    { originalName: "AI_ASSIGNMENT_2.docx", chunkIndex: 0, content: "Assignment 2: Implement A* algorithm." },
    { originalName: "CS401_syllabus.pdf", chunkIndex: 0, content: "Module 1: Intelligent Agents. Module 2: Search." },
  ];
  const scoped = resolveScopedChunks(chunks, "Tell me the syllabus in detail");
  assert.equal(scoped.syllabusNotFound, false);
  assert.equal(scoped.chunks.length, 1);
  assert.equal(scoped.chunks[0].originalName, "CS401_syllabus.pdf");

  const noSyl = resolveScopedChunks(chunks.slice(0, 2), "Tell me the syllabus in detail");
  assert.equal(noSyl.syllabusNotFound, true);
  assert.deepEqual(noSyl.availableFiles, ["AI_ASSIGNMENT_1.docx", "AI_ASSIGNMENT_2.docx"]);
});

test("6. chat.js escapes attributes cleanly, decodes &quot; in Mermaid cards, and sanitizes speech text", () => {
  const code = fs.readFileSync(path.join(__dirname, "../public/js/chat.js"), "utf8");
  const noop = () => { };
  const sandbox = {
    window: { innerWidth: 1280, addEventListener: noop },
    document: {
      body: { dataset: { subjectId: "subj1" }, style: {}, appendChild: noop, removeChild: noop },
      getElementById: () => null,
      addEventListener: noop,
      querySelectorAll: () => [],
    },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {},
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

  // Attribute escaping prevents data-mermaid-code truncation on quotes
  const rawMermaid = 'flowchart TD\nA["Start (Node 0)"] --> B{"Safe?"}';
  const cardHtml = sandbox.buildMermaidCardHtml(
    "flowchart TD\nA[&quot;Start (Node 0)&quot;] --&gt; B{&quot;Safe?&quot;}"
  );
  assert.match(cardHtml, /data-mermaid-code="flowchart TD/);
  assert.match(cardHtml, /&quot;Start \(Node 0\)&quot;/);
  assert.match(cardHtml, /data-action="zoom-diagram"/);
  assert.match(cardHtml, /data-action="copy-diagram"/);

  // Speech sanitizer strips mermaid blocks and [EV-k] markers
  const speech = sandbox.prepareSpeechText(
    "Hello **world** [EV-1].\n```mermaid\nflowchart TD\nA-->B\n```\nDone."
  );
  assert.equal(speech, "Hello world . Diagram omitted from audio. Done.");

  // Mermaid sanitizer repairs single-quoted bracket labels, strips markdown headings, and does not mangle arrows
  const rawBrokenMermaid = `### Diagram Overview
flowchart TD
Category['Search Techniques and Approaches'] --> N1['Uninformed Search']
N1 -> N2['Breadth-First Search (BFS)']
subgraph Strategies
N2 --> Finish['End']`;
  const sanitizedMermaid = sandbox.sanitizeMermaidCode(rawBrokenMermaid);
  assert.ok(!sanitizedMermaid.includes("### Diagram Overview"));
  assert.ok(sanitizedMermaid.includes('Category["Search Techniques and Approaches"]'));
  assert.ok(sanitizedMermaid.includes('N1["Uninformed Search"]'));
  assert.ok(sanitizedMermaid.includes('N2["Breadth-First Search (BFS)"]'));
  assert.ok(!sanitizedMermaid.includes('- -->'));
  assert.ok(sanitizedMermaid.endsWith('end'));
});

test("7. visualComponents.js renders Explainable AI citation block with grouped sources and coverage badges", () => {
  const code = fs.readFileSync(path.join(__dirname, "../public/js/visualComponents.js"), "utf8");
  const noop = () => {};
  const sandbox = {
    window: {},
    document: {
      body: { appendChild: noop, removeChild: noop },
      getElementById: () => null,
      addEventListener: noop,
    },
    Set,
    Array,
    JSON,
    Math,
    String,
    Boolean,
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);

  const xaiPayload = {
    total_documents: 1,
    total_passages: 2,
    confidence_level: "High",
    summary_text: "Your answer is supported by 1 document and 2 relevant passages.",
    explanation: "Direct evidence from Syllabus.pdf substantiates the answer.",
    coverage_indicators: [{ topic: "Core Subject Claims", status: "supported" }],
    sources: [
      {
        document_id: "doc-1",
        filename: "Syllabus.pdf",
        page_range: "Pages 1–3",
        passage_count: 2,
        coverage_status: "supported",
        citation_tags: ["EV-1", "EV-2"],
        excerpts: ["Excerpt 1", "Excerpt 2"],
      },
    ],
    has_unstated_aspects: false,
  };

  const citations = [
    { evidence_id: "ev1", filename: "Syllabus.pdf", page_number: 1, excerpt: "Excerpt 1", citation_tag: "EV-1" },
    { evidence_id: "ev2", filename: "Syllabus.pdf", page_number: 3, excerpt: "Excerpt 2", citation_tag: "EV-2" },
  ];

  const html = sandbox.AskMyNotesVisuals.renderExplainableCitationBlock(xaiPayload, citations);
  assert.ok(html.includes("Evidence & Provenance Summary"));
  assert.ok(html.includes("Your answer is supported by 1 document and 2 relevant passages."));
  assert.ok(html.includes("Syllabus.pdf"));
  assert.ok(html.includes("Pages 1–3"));
  assert.ok(html.includes("SUPPORTED"));
  assert.ok(html.includes("View Supporting Evidence & Citations (2)"));
});

test('8. ragService classifies diagram intent and generates deterministic fallback diagrams', () => {
  const { classifyDiagramIntent, generateDeterministicFallbackDiagram } = require('../services/ragService');

  // Classification query
  const res1 = classifyDiagramIntent('Tell me about the types of medium');
  assert.strictEqual(res1.requiresDiagram, true);
  assert.strictEqual(res1.diagramKind, 'classification');

  // Pure definition query (negative)
  const res2 = classifyDiagramIntent('What is the definition of BFS?');
  assert.strictEqual(res2.requiresDiagram, false);

  // Pure summary query (negative)
  const res3 = classifyDiagramIntent('Give me a short summary of this chapter');
  assert.strictEqual(res3.requiresDiagram, false);

  // Explicit algorithm query
  const res4 = classifyDiagramIntent('Explain the working of BFS with a flowchart');
  assert.strictEqual(res4.requiresDiagram, true);

  // Deterministic fallback diagram generation
  const answer = `
Physical transmission media are generally categorized into:

1. **Copper Media**: Includes twisted pair and coaxial cables.
2. **Optical Fiber Media**: Transmits light pulses through glass strands.
3. **Wireless Media**: Uses electromagnetic frequencies like radio waves.
  `;
  const diag = generateDeterministicFallbackDiagram('Tell me about the types of medium', answer, 'classification');
  assert.ok(diag.includes('flowchart TD'));
  assert.ok(diag.includes('Root["Transmission Media"]') || diag.includes('Root["Medium"]'));
  assert.ok(diag.includes('C1["Copper Media"]'));
  assert.ok(diag.includes('C2["Optical Fiber Media"]'));
  assert.ok(diag.includes('C3["Wireless Media"]'));
});

test('9. ragService formatCleanAnswer repairs unquoted nodes with spaces in Mermaid blocks', () => {
  const { answerQuestion } = require('../services/ragService');
  // Require formatCleanAnswer via test evaluation or internal export
  const rawWithUnquoted = `
Here is the classification:

\`\`\`mermaid
flowchart TD
  Transmission Media --> Guided Media
  Transmission Media --> Unguided Media
\`\`\`
  `;
  const fs = require('fs');
  const ragCode = fs.readFileSync(path.join(__dirname, '../services/ragService.js'), 'utf8');
  // Evaluate formatCleanAnswer
  const m = ragCode.match(/function formatCleanAnswer[\s\S]*?\n\}/);
  assert.ok(m);
  const evalFn = new Function('text', m[0] + '\nreturn formatCleanAnswer(text);');
  const formatted = evalFn(rawWithUnquoted);
  assert.ok(formatted.includes('Transmission_Media["Transmission Media"]'));
  assert.ok(formatted.includes('Guided_Media["Guided Media"]'));
  assert.ok(formatted.includes('Unguided_Media["Unguided Media"]'));
});

test('10. chat.js and ragService normalize malformed - --> connectors and unmatched parens in node labels', () => {
  const fs = require('fs');
  const path = require('path');
  const vm = require('vm');

  const chatSource = fs.readFileSync(path.join(__dirname, '../public/js/chat.js'), 'utf8');
  const sandbox = {
    window: { innerWidth: 1280, addEventListener: () => {} },
    document: { body: { dataset: {} }, getElementById: () => null, addEventListener: () => {}, querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: {},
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
  vm.runInContext(chatSource, sandbox);

  // 1. Repair malformed - --> connectors and unmatched parens while preserving valid brackets, Unicode, and enumeration parens
  const broken1 = `flowchart TD
  A["Physical Media [Layer 1]"] - --> B["Copper Media {UTP}"]
  B - -> C["Variable Length)"]
  C --> D["IPv4 (32-bit)"]
  D --> E["Option A) Wireless"]
  E --> F["Port: 8080"]
  F --> G["café: 100% 🚀"]`;
  const sanitized1 = sandbox.sanitizeMermaidCode(broken1);
  assert.ok(!sanitized1.includes('- -->'), 'Should not contain - -->');
  assert.ok(!sanitized1.includes('- ->'), 'Should not contain - ->');
  assert.ok(sanitized1.includes('-->'), 'Should contain standard -->');
  assert.ok(sanitized1.includes('A["Physical Media [Layer 1]"]'), 'Preserves brackets inside label');
  assert.ok(sanitized1.includes('B["Copper Media {UTP}"]'), 'Preserves braces inside label');
  assert.ok(sanitized1.includes('C["Variable Length"]'), 'Cleans orphan unmatched paren');
  assert.ok(sanitized1.includes('D["IPv4 (32-bit)"]'), 'Preserves balanced parens');
  assert.ok(sanitized1.includes('E["Option A) Wireless"]'), 'Preserves enumeration marker paren');
  assert.ok(sanitized1.includes('F["Port: 8080"]'), 'Preserves colon inside label');
  assert.ok(sanitized1.includes('G["café: 100% 🚀"]'), 'Preserves Unicode and emojis');

  // 2. attemptClientMermaidRepair must never introduce - -->
  const validFlow = `flowchart TD\n  Root["Start"] --> Next["End"]`;
  const repaired = sandbox.attemptClientMermaidRepair(validFlow);
  assert.ok(!repaired.includes('- -->'), 'Repair should never turn --> into - -->');
  assert.ok(repaired.includes('-->'), 'Repair preserves standard -->');

  // 3. Fallback diagram is always valid and does not reuse broken connectors
  const fallback = sandbox.generateClientDeterministicFallbackDiagram(
    'Explanation of transmission media and copper vs wireless',
    broken1
  );
  assert.ok(fallback.startsWith('flowchart TD'));
  assert.ok(!fallback.includes('- -->'));
  assert.ok(fallback.includes('Root["'));

  // 4. ragService formatCleanAnswer preserves brackets, braces, colons, Unicode
  const rawRagMermaid = `\`\`\`mermaid
flowchart TD
  A["Layer [L1]"] - --> B["Media {UTP}"]
  B --> C["Option A) Guided"]
\`\`\``;
  const ragSource = fs.readFileSync(path.join(__dirname, '../services/ragService.js'), 'utf8');
  const ragMatch = ragSource.match(/function formatCleanAnswer[\s\S]*?\n\}/);
  assert.ok(ragMatch);
  const ragFn = new Function('text', ragMatch[0] + '\nreturn formatCleanAnswer(text);');
  const ragFormatted = ragFn(rawRagMermaid);
  assert.ok(!ragFormatted.includes('- -->'));
  assert.ok(ragFormatted.includes('A["Layer [L1]"]'));
  assert.ok(ragFormatted.includes('B["Media {UTP}"]'));
  assert.ok(ragFormatted.includes('C["Option A) Guided"]'));
});

test('11. isMermaidErrorSvg correctly detects error SVGs and preserves valid diagram SVGs containing style rules', () => {
  const fs = require('fs');
  const path = require('path');
  const vm = require('vm');

  const chatSource = fs.readFileSync(path.join(__dirname, '../public/js/chat.js'), 'utf8');
  const sandbox = {
    window: { innerWidth: 1280, addEventListener: () => {} },
    document: { body: { dataset: {} }, getElementById: () => null, addEventListener: () => {}, querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: {},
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
  vm.runInContext(chatSource, sandbox);

  const isMermaidErrorSvg = sandbox.window.isMermaidErrorSvg;
  assert.equal(typeof isMermaidErrorSvg, 'function');

  // 1. Rejects invalid / error SVGs
  assert.equal(isMermaidErrorSvg(''), true);
  assert.equal(isMermaidErrorSvg(null), true);
  assert.equal(isMermaidErrorSvg('<div>not an svg</div>'), true);
  assert.equal(isMermaidErrorSvg('<svg aria-roledescription="error"><path class="error-icon"/></svg>'), true);
  assert.equal(isMermaidErrorSvg('<svg><text class="error-text">Syntax error in text</text></svg>'), true);
  assert.equal(isMermaidErrorSvg('<svg><path class="error-icon" d="M0,0"/></svg>'), true);

  // 2. Accepts valid SVGs containing .error-icon inside <style>
  const validSvgWithStyle = `<svg id="mermaid-chart-123" width="100%" aria-roledescription="flowchart-v2">
    <style>#mermaid-chart-123 .error-icon{fill:#a44141;} #mermaid-chart-123 .error-text{fill:#ddd;}</style>
    <g class="nodes"><g class="node"><rect width="100" height="40"/><text>Transmission Media</text></g></g>
  </svg>`;
  assert.equal(isMermaidErrorSvg(validSvgWithStyle), false, 'Must accept valid SVG even though it has .error-icon in <style>');
});

test('12. header.ejs does not hide Mermaid layout containers via [id^="dmermaid"] and chat.js uses collision-free chart IDs', () => {
  const fs = require('fs');
  const path = require('path');

  const headerContent = fs.readFileSync(path.join(__dirname, '../views/partials/header.ejs'), 'utf8');
  assert.equal(headerContent.includes('[id^="dmermaid"]'), false, 'header.ejs must not contain [id^="dmermaid"] selector which breaks Mermaid layout measurements');

  const chatSource = fs.readFileSync(path.join(__dirname, '../public/js/chat.js'), 'utf8');
  assert.equal(chatSource.includes("'chat-diagram-'"), true, 'chat.js must use collision-free chart ID prefix');
});



