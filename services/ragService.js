const DocumentChunk = require('../models/DocumentChunk');
const { generateText } = require('./aiService');

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'when', 'where',
  'which', 'who', 'whom', 'whose', 'why', 'how', 'are', 'was', 'were', 'been',
  'being', 'have', 'has', 'had', 'does', 'did', 'can', 'could', 'will', 'would',
  'should', 'about', 'into', 'explain', 'describe', 'show', 'tell', 'give',
  'please', 'there', 'their', 'they', 'them', 'then', 'than', 'also', 'only',
  'detail', 'details', 'detailed', 'complete', 'entire', 'full', 'overview',
  'summary', 'summarize', 'outline', 'list', 'compare', 'comparison', 'notes',
]);

const SYLLABUS_QUERY_RE = /\b(?:syllabus|curriculum|course\s+outline|course\s+contents?|course\s+structure|module\s*-?\s*wise|unit\s*-?\s*wise)\b/i;
const SYLLABUS_FILENAME_HINTS = ['syllabus', 'curriculum', 'course_outline', 'course-outline', 'courseplan', 'course_plan'];
const ASSIGNMENT_FILENAME_HINTS = ['assignment', 'homework', 'hw_', 'hw-', 'quiz', 'exam', 'solution', 'submission', 'lab_report'];
const SYLLABUS_CONTENT_HINTS = ['syllabus', 'course objective', 'course outcome', 'prerequisites', 'textbook', 'reference book', 'evaluation scheme', 'credits'];
const EXPLICIT_ARTIFACT_RE = /\b(assignment|homework|hw|lab|lecture|notes?|experiment|quiz|tutorial)\s*[#_-]?\s*(\d+)\b/i;

function tokenizeMeaningful(text) {
  const matches = String(text || '').toLowerCase().match(/[a-z0-9]{2,}/g) || [];
  return matches.filter(w => !STOP_WORDS.has(w));
}

function calculateSimilarity(query, text) {
  const queryWords = tokenizeMeaningful(query);
  const textTokens = tokenizeMeaningful(text);
  if (queryWords.length === 0 || textTokens.length === 0) return 0;

  const textWordSet = new Set(textTokens);
  let matches = 0;
  for (const word of queryWords) {
    if (textWordSet.has(word)) {
      matches += 1;
    } else if (word.length >= 5 && textTokens.some(tw => tw.length >= 5 && (tw.startsWith(word) || word.startsWith(tw)))) {
      matches += 0.65;
    }
  }

  return Math.min(1, matches / queryWords.length);
}

function resolveScopedChunks(allChunks, query) {
  const docGroups = new Map();
  for (const c of allChunks) {
    const fname = c.originalName || 'Document';
    if (!docGroups.has(fname)) docGroups.set(fname, []);
    docGroups.get(fname).push(c);
  }
  const availableFiles = Array.from(docGroups.keys()).sort();

  // 1. Explicit numbered document reference (e.g., "Assignment 3")
  const artMatch = EXPLICIT_ARTIFACT_RE.exec(query || '');
  if (artMatch) {
    const kind = artMatch[1].toLowerCase();
    const num = artMatch[2];
    const matchedFiles = availableFiles.filter(fn => {
      const norm = fn.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
      return new RegExp(`\\b${kind}\\b`).test(norm) && new RegExp(`\\b${num}\\b`).test(norm);
    });
    if (matchedFiles.length > 0) {
      return {
        chunks: allChunks.filter(c => matchedFiles.includes(c.originalName)),
        syllabusNotFound: false,
        isSyllabusQuery: false,
        availableFiles,
      };
    }
  }

  // 2. Syllabus intent resolution
  const isSyllabusQuery = SYLLABUS_QUERY_RE.test(query || '');
  if (isSyllabusQuery) {
    const scoredFiles = [];
    for (const [fname, chunks] of docGroups.entries()) {
      const lower = fname.toLowerCase();
      const sorted = [...chunks].sort((a, b) => (a.chunkIndex || 0) - (b.chunkIndex || 0));
      const earlyText = sorted.slice(0, 6).map(c => c.content || '').join(' ').toLowerCase();

      let score = 0;
      const isSyllName = SYLLABUS_FILENAME_HINTS.some(h => lower.includes(h));
      const isAssignName = ASSIGNMENT_FILENAME_HINTS.some(h => lower.includes(h));
      if (isSyllName) score += 6;
      if (isAssignName && !isSyllName) score -= 5;
      for (const h of SYLLABUS_CONTENT_HINTS) {
        if (earlyText.includes(h)) score += 1.2;
      }
      const modMarkers = new Set(earlyText.match(/\b(?:module|unit)\s*(?:\d+|[ivx]{1,4})\b/g) || []);
      if (modMarkers.size >= 2) score += 2;
      if (score >= 2) scoredFiles.push({ fname, score });
    }

    if (scoredFiles.length === 0) {
      return { chunks: [], syllabusNotFound: true, isSyllabusQuery: true, availableFiles };
    }
    scoredFiles.sort((a, b) => b.score - a.score);
    const maxScore = scoredFiles[0].score;
    const allowed = new Set(scoredFiles.filter(f => f.score >= maxScore - 1.5).map(f => f.fname));
    const scoped = allChunks
      .filter(c => allowed.has(c.originalName))
      .sort((a, b) => (a.originalName || '').localeCompare(b.originalName || '') || (a.chunkIndex || 0) - (b.chunkIndex || 0));
    return {
      chunks: scoped.map(c => ({ ...c, score: Math.max(0.85, calculateSimilarity(query, c.content)) })),
      syllabusNotFound: false,
      isSyllabusQuery: true,
      availableFiles,
    };
  }

  return { chunks: allChunks, syllabusNotFound: false, isSyllabusQuery: false, availableFiles };
}

async function retrieveRelevantChunks(subjectId, userId, query, _metaOut = null) {
  const allChunks = await DocumentChunk.find({
    subjectId,
    userId
  }).lean();

  if (allChunks.length === 0) {
    return [];
  }

  const scope = resolveScopedChunks(allChunks, query);
  if (_metaOut && typeof _metaOut === 'object') {
    _metaOut.syllabusNotFound = scope.syllabusNotFound;
    _metaOut.isSyllabusQuery = scope.isSyllabusQuery;
    _metaOut.availableFiles = scope.availableFiles;
  }
  if (scope.syllabusNotFound) {
    return [];
  }
  if (scope.isSyllabusQuery) {
    return scope.chunks.slice(0, 10);
  }

  const chunksWithScore = scope.chunks.map(chunk => ({
    ...chunk,
    score: calculateSimilarity(query, chunk.content)
  }));

  chunksWithScore.sort((a, b) => b.score - a.score);
  const topScore = chunksWithScore[0]?.score || 0;
  const filtered = topScore >= 0.4
    ? chunksWithScore.filter(c => c.score >= Math.max(0.15, topScore * 0.45))
    : chunksWithScore;

  return filtered.slice(0, 5);
}

function getConfidence(chunks) {
  if (chunks.length === 0) return 'Low';
  
  const avgScore = chunks.reduce((sum, c) => sum + c.score, 0) / chunks.length;
  
  if (avgScore > 0.5) return 'High';
  if (avgScore > 0.3) return 'Medium';
  return 'Low';
}

function formatCleanAnswer(text) {
  if (!text) return '';

  let formatted = String(text).trim();

  // Strip conversational follow-ups and meta-filler at the end
  formatted = formatted.replace(/(?:---\s*)?(?:Would you like to|Let me know if|Feel free to|Hope this helps|Do you want to)[\s\S]*$/i, '').trim();

  // Strip diagram disclaimer blocks where model says no visual images exist
  formatted = formatted.replace(/\*\*📊 Diagram (?:Analysis & Explanation|Reference)[^\n]*\*\*[:\s]*\(?Note:?\s*(?:While specific diagrams|No visual images|No diagrams|No figures|Not embedded|Not shown)[\s\S]*?(?=\n\n\*\*|\n\n- |\n\n[0-9]+\. |$)/gi, '').trim();

  // Protect code fences (including mermaid diagrams) from being mangled
  const codeBlocks = [];
  formatted = formatted.replace(/(```[\s\S]*?```)/g, (match) => {
    codeBlocks.push(match);
    return `__CODE_BLOCK_${codeBlocks.length - 1}__`;
  });

  // If text has inline markdown headings without newlines (e.g., "word --- ### 2. Heading"), fix spacing
  formatted = formatted.replace(/---\s*(#{1,4}\s+)/g, '\n\n---\n\n$1');
  formatted = formatted.replace(/([^\n])\s*(#{1,4}\s+)/g, '$1\n\n$2');

  // Convert raw ### headings into clean bold headings with proper spacing
  formatted = formatted.replace(/^#{1,4}\s+(.+)$/gm, '\n**$1**\n');

  // Ensure bullet points have clean newlines
  formatted = formatted.replace(/([^\n])\s*([•\-])\s+/g, '$1\n\n- ');

  // Clean excessive multiple line breaks (normalize to double line breaks)
  formatted = formatted.replace(/\n{3,}/g, '\n\n').trim();

  // Sanitize mermaid code blocks to guarantee double-quoted node and edge labels
  const sanitizeMermaidBlock = (block) => {
    if (!block.startsWith('```mermaid')) return block;
    return block.replace(/(```mermaid\s*\n)([\s\S]*?)(\n```)/i, (m, open, body, close) => {
      const cleanLabel = (txt) => {
        let s = (txt || '').trim();
        if ((s.startsWith("'") && s.endsWith("'") && s.length >= 2) || (s.startsWith('"') && s.endsWith('"') && s.length >= 2)) {
          s = s.slice(1, -1).trim();
        }
        return s.replace(/"/g, "'");
      };
      const cleanId = (rawId) => {
        let cleaned = (rawId || '').trim().replace(/[^a-zA-Z0-9_]/g, '_');
        if (cleaned && /^[0-9]/.test(cleaned)) cleaned = 'N_' + cleaned;
        return cleaned || 'Node';
      };

      const rawLines = body.split('\n');
      const directivePattern = /^\s*(flowchart\s+(?:TD|TB|BT|RL|LR)|flowchart|graph\s+(?:TD|TB|BT|RL|LR)|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|gitGraph|mindmap)\b/i;
      const dirIdx = rawLines.findIndex(ln => directivePattern.test(ln.trim()));
      const lines = dirIdx >= 0 ? rawLines.slice(dirIdx) : ['flowchart TD', ...rawLines.filter(ln => !ln.trim().startsWith('#'))];

      let subgraphDepth = 0;
      const sanitized = [];

      for (let line of lines) {
        let l = line.trim();
        if (!l) continue;

        if (directivePattern.test(l)) {
          if (/^flowchart\s*$/i.test(l)) l = 'flowchart TD';
          if (/^graph\s*$/i.test(l)) l = 'graph TD';
          sanitized.push(l);
          continue;
        }

        if (l.startsWith('//')) {
          sanitized.push('%% ' + l.substring(2).trim());
          continue;
        }

        if (/^subgraph\b/i.test(l)) {
          subgraphDepth++;
          l = l.replace(/^subgraph\s+([^"\[\n\r]+)$/i, (sm, title) => {
            const clean = title.trim();
            if (clean.includes('"') || clean.includes('[')) return sm;
            return clean.includes(' ') ? `subgraph "${clean}"` : `subgraph ${clean}`;
          });
          sanitized.push(l);
          continue;
        }

        if (l.toLowerCase() === 'end') {
          subgraphDepth = Math.max(0, subgraphDepth - 1);
          sanitized.push('end');
          continue;
        }

        // Mask already double-quoted substrings
        const qSlots = [];
        l = l.replace(/"[^"\n\r]*"/g, (qm) => {
          qSlots.push(qm);
          return `__QSLOT_${qSlots.length - 1}__`;
        });

        // Normalize unicode arrows and lone arrows without mangling -->, ==>, -.->
        l = l.replace(/\s*→\s*/g, ' --> ');
        l = l.replace(/(?<![-=.])->(?![->])/g, ' --> ');
        l = l.replace(/;\s*$/, '');

        // Quote edge labels: -->|Label| or -->|'Label'| -> -->|"Label"|
        l = l.replace(/(-->|--|==>|-\.->)\s*\|([^|\n\r]+)\|\s*/g, (em, arrow, label) => {
          if (label.includes('__QSLOT_')) return `${arrow}|${label.trim()}| `;
          return `${arrow}|"${cleanLabel(label)}"| `;
        });

        // Quote stadium nodes: A(['Packet']) or A([Packet]) -> A(["Packet"])
        l = l.replace(/\b([a-zA-Z0-9_\-]+)\s*\(\[([^\]\n\r]+)\]\)/g, (sm, id, text) => {
          if (text.includes('__QSLOT_')) return sm;
          return `${cleanId(id)}(["${cleanLabel(text)}"])`;
        });

        // Quote circle nodes: A(('Packet')) or A((Packet)) -> A(("Packet"))
        l = l.replace(/\b([a-zA-Z0-9_\-]+)\s*\(\(([^\)\n\r]+)\)\)/g, (cm, id, text) => {
          if (text.includes('__QSLOT_')) return cm;
          return `${cleanId(id)}(("${cleanLabel(text)}"))`;
        });

        // Quote square bracket nodes: A['Packet'] or A[Packet] -> A["Packet"]
        l = l.replace(/\b([a-zA-Z0-9_\-]+)\s*\[([^\[\]\n\r]+)\]/g, (bm, id, text) => {
          if (text.includes('__QSLOT_')) return bm;
          return `${cleanId(id)}["${cleanLabel(text)}"]`;
        });

        // Quote curly decision nodes: A{'Is Valid?'} or A{Is Valid?} -> A{"Is Valid?"}
        l = l.replace(/\b([a-zA-Z0-9_\-]+)\s*\{([^\{\}\n\r]+)\}/g, (dm, id, text) => {
          if (text.includes('__QSLOT_')) return dm;
          return `${cleanId(id)}{"${cleanLabel(text)}"}`;
        });

        l = l.replace(/__QSLOT_(\d+)__/g, (_, idx) => qSlots[Number(idx)]);
        sanitized.push(l);
      }

      while (subgraphDepth > 0) {
        sanitized.push('end');
        subgraphDepth--;
      }

      return open + sanitized.join('\n') + close;
    });
  };

  // Restore protected code blocks with Mermaid sanitization applied
  formatted = formatted.replace(/__CODE_BLOCK_(\d+)__/g, (_, idx) => {
    const original = codeBlocks[Number(idx)] || '';
    return sanitizeMermaidBlock(original);
  });

  return formatted;
}

async function answerQuestion(subjectId, userId, conversation, subjectName) {
  try {
    // Get last user question for RAG search
    const lastUserMsg = conversation.slice().reverse().find(msg => msg.role === "user");
    const lastQuestion = lastUserMsg ? lastUserMsg.text : '';

    // Retrieve relevant chunks from notes with document/syllabus scope resolution
    const retrievalMeta = { syllabusNotFound: false, isSyllabusQuery: false, availableFiles: [] };
    const relevantChunks = await retrieveRelevantChunks(subjectId, userId, lastQuestion, retrievalMeta);

    if (retrievalMeta.syllabusNotFound) {
      const availStr = retrievalMeta.availableFiles.length ? retrievalMeta.availableFiles.join(', ') : 'None';
      return {
        answer: `No syllabus document appears to be uploaded in ${subjectName}.\n\n**Uploaded documents found:** ${availStr}\n\nPlease upload the course syllabus document to view module-wise syllabus details.`,
        confidence: 'Low',
        citations: [],
        evidence: []
      };
    }

    if (relevantChunks.length === 0 || (!retrievalMeta.isSyllabusQuery && relevantChunks[0].score < 0.15)) {
      return {
        answer: `Not found in your notes for ${subjectName}`,
        confidence: 'Low',
        citations: [],
        evidence: []
      };
    }

    const confidence = getConfidence(relevantChunks);

    // Build context string
    const context = relevantChunks.map((chunk, idx) =>
      `Source ${idx + 1} from ${chunk.originalName} section ${chunk.chunkIndex + 1}:\n${chunk.content}`
    ).join('\n\n');

    const extraStructureHint = retrievalMeta.isSyllabusQuery
      ? '\nSYLLABUS STRUCTURE RULE: Present the syllabus with a clear course title, followed by Module-wise / Unit-wise bold headings and bulleted topics strictly grounded in the syllabus notes.\n'
      : '';

    // Build conversation-aware prompt with clean formatting & diagram rules
    let prompt = `You are AskMyNotes, an elite AI tutor providing visually appealing, structured, and strictly grounded answers.

FORMATTING & VISUAL PRESENTATION RULES:
1. Base your answer STRICTLY on the provided context. Never invent facts.
2. Structure your response with clean visual appeal:
   - Use clean, distinct paragraphs with proper line spacing.
   - Use clean bullet points ("- ") for lists, mechanisms, and key takeaways.
   - Bold key technical terms when first introduced.
   - DO NOT output messy raw hashtag symbols (avoid raw inline "###", "##"). Use clean bold headings like "**1. Topic Title**".
   - Mathematical formulas: write formulas in natural, clean notation (e.g. \`Bit Duration = 1 / Data Rate\`) or standard math. Avoid excessive nested LaTeX clutter like \\text{...}.
${extraStructureHint}
VISUAL FLOWCHART & PROCESS DIAGRAM RULES:
- When the user asks for a flowchart, workflow, process diagram, pipeline, or architecture visual:
  * Synthesize a clean Mermaid flowchart block using \`\`\`mermaid ... \`\`\`
  * Start immediately with "flowchart TD" (top-down) or "flowchart LR" (left-to-right) on line 1 inside the fence.
  * NEVER include Markdown headings (#, ##, ###) or commentary inside the \`\`\`mermaid block.
  * Use simple alphanumeric node identifiers: A, B, C, N1, N2, Step1, Step2, Dec1.
  * CRITICAL: ALWAYS enclose node label text in double quotes inside brackets:
    Correct: A["Data Packet (Header + Payload)"] --> B["Router: Next Hop Lookup"]
    Wrong: Category['Search Techniques'] (NEVER use single quotes or dictionary indexing inside brackets)
  * Include decision diamonds \`D{"Condition?"}\` with explicit branches (\`-->|Yes|\`, \`-->|No|\`) and loop-back / backtracking edges when modeling iterative or backtracking algorithms. Connect all nodes with zero orphans.
  * Keep labels clean and concise.

DIAGRAM GROUNDING RULES (STRICT):
- ONLY include a diagram citation and analysis IF a concrete diagram, architecture diagram, flowchart, or figure is EXPLICITLY present and named in the provided document context.
- If NO diagram or figure is in the context:
  * DO NOT mention diagrams, visuals, or figures at all.
  * DO NOT create any "📊 Diagram Reference" or "📊 Diagram Analysis" section.
  * NEVER write disclaimers such as "no visual images were embedded", "no diagrams found", "diagrams were described but not shown", or similar notes.
  * Completely omit any diagram sections and explain the concepts directly.
- When a diagram IS explicitly present and named:
  1. Cite it: "**📊 Diagram Reference:** [Document Name, Figure/Diagram Name or Section Number]".
  2. Provide a separate breakdown:
     "**📊 Diagram Analysis & Explanation:**"
     - **Visual Structure & Components:** Describe the entities, blocks, and symbols shown.
     - **Step-by-Step Flow:** Explain how data, control, or packets move through the diagram.

STRICT NO-FILLER & NO-META-TALK RULE:
- Conclude your answer directly after explaining the concepts.
- NEVER include closing pleasantries, unsolicited follow-up offers, or conversational questions (e.g. NEVER write "Would you like to go over a specific example...?", "Let me know if you need more details", "I hope this helps").
- Do NOT output any conversational sign-off.

CONVERSATION HISTORY:\n`;

    conversation.forEach(msg => {
      if (msg.role === "user") prompt += `User: ${msg.text}\n`;
      else if (msg.role === "assistant") prompt += `Assistant: ${msg.text}\n`;
    });

    prompt += "\nCONTEXT NOTES:\n" + (context || "No notes available") + "\n\nAssistant (structured, visually clean, with diagram citations if relevant):";

    const user = await require('../models/User').findById(userId).lean().catch(() => null);
    const userApiKey = user?.customApiKey;
    const userGroqApiKey = user?.customGroqApiKey;

    const rawAnswer = await generateText(prompt, {
      apiKey: userApiKey,
      groqApiKey: userGroqApiKey,
      models: { gemini: process.env.GEMINI_MODEL || 'gemini-1.5-flash' }
    });
    const answer = formatCleanAnswer(rawAnswer);

    // Build citations and evidence
    const citations = relevantChunks.map(chunk => ({
      filename: chunk.originalName,
      chunkIndex: chunk.chunkIndex + 1,
      score: chunk.score.toFixed(3)
    }));

    const evidence = relevantChunks.slice(0, 3).map(chunk => ({
      text: chunk.content.substring(0, 200) + (chunk.content.length > 200 ? '...' : ''),
      source: chunk.originalName,
      chunk: chunk.chunkIndex + 1
    }));

    return {
      answer,
      confidence,
      citations,
      evidence
    };

  } catch (error) {
    console.error('Error in answerQuestion:', error);
    return {
      answer: `Error: ${error.message}`,
      confidence: 'Low',
      citations: [],
      evidence: []
    };
  }
}

module.exports = {
  answerQuestion,
  calculateSimilarity,
  retrieveRelevantChunks,
  resolveScopedChunks,
};
