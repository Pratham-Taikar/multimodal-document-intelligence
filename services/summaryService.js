const DocumentChunk = require('../models/DocumentChunk');
const Subject = require('../models/Subject');
const User = require('../models/User');
const { generateText } = require('./aiService');

function chunkMatchesDocument(chunk, targetDocId, matchedNote) {
  if (!chunk) return false;
  const normalizedTarget = String(targetDocId || '').trim();
  if (!normalizedTarget) return true;

  if (chunk.documentId && String(chunk.documentId) === normalizedTarget) {
    return true;
  }
  if (matchedNote) {
    if (matchedNote._id && chunk.documentId && String(chunk.documentId) === String(matchedNote._id)) {
      return true;
    }
    if (
      (matchedNote.originalName && chunk.originalName === matchedNote.originalName) ||
      (matchedNote.filename && chunk.filename === matchedNote.filename) ||
      (matchedNote.originalName && chunk.filename === matchedNote.originalName)
    ) {
      return true;
    }
  }
  return chunk.originalName === normalizedTarget || chunk.filename === normalizedTarget;
}

/**
 * Generate grounded summary for a subject (short, medium, or detailed),
 * optionally scoped to a single documentId.
 */
async function generateSummary(subjectId, userId, summaryType = 'medium', options = {}) {
  try {
    const rawDocId = typeof options === 'string' ? options : options?.documentId;
    const targetDocId = rawDocId && String(rawDocId).trim().toLowerCase() !== 'all'
      ? String(rawDocId).trim()
      : '';

    let matchedNote = typeof options === 'object' && options ? options.note : null;
    if (targetDocId && !matchedNote && typeof Subject.findOne === 'function') {
      const subject = await Subject.findOne({ _id: subjectId, userId }).lean().catch(() => null);
      if (subject && Array.isArray(subject.notes)) {
        matchedNote = subject.notes.find(
          (n) =>
            (n._id && String(n._id) === targetDocId) ||
            n.filename === targetDocId ||
            n.originalName === targetDocId
        ) || null;
      }
    }

    const chunkQuery = { subjectId, userId };
    if (targetDocId) {
      const orClauses = [
        { documentId: targetDocId },
        { originalName: targetDocId },
        { filename: targetDocId }
      ];
      if (matchedNote) {
        if (matchedNote._id) orClauses.push({ documentId: String(matchedNote._id) });
        if (matchedNote.originalName) {
          orClauses.push({ originalName: matchedNote.originalName });
          orClauses.push({ filename: matchedNote.originalName });
        }
        if (matchedNote.filename) orClauses.push({ filename: matchedNote.filename });
      }
      chunkQuery.$or = orClauses;
    }

    const fetchedChunks = await DocumentChunk.find(chunkQuery).lean();
    const allChunks = targetDocId
      ? (fetchedChunks || []).filter((c) => chunkMatchesDocument(c, targetDocId, matchedNote))
      : (fetchedChunks || []);

    if (!allChunks || allChunks.length === 0) {
      return {
        error: targetDocId
          ? 'No indexed content found for the selected document.'
          : 'No documents uploaded for this subject yet.'
      };
    }

    const user = await User.findById(userId).lean().catch(() => null);
    const userApiKey = user?.customApiKey;
    const userGroqApiKey = user?.customGroqApiKey;

    // Select representative chunks (up to 12 chunks)
    const chunks = allChunks.slice(0, 12);
    const context = chunks.map((c, i) => `[Source: ${c.originalName} - Section ${c.chunkIndex + 1}]\n${c.content}`).join('\n\n');

    let styleInstruction = '';
    if (summaryType === 'short') {
      styleInstruction = `Create an EXECUTIVE REVISION SUMMARY:
- 3 to 5 high-impact bullet points capturing core essentials
- 1 single-sentence "Core Takeaway"
- Keep it concise, rapid, and test-oriented.`;
    } else if (summaryType === 'detailed') {
      styleInstruction = `Create a COMPREHENSIVE STUDY MASTER GUIDE:
- Overview & Background
- Core Concepts & Detailed Explanations
- Critical Formulas, Rules, or Definitions (if applicable)
- Key Relationships & Practical Examples
- Exam Revision Checklist`;
    } else {
      styleInstruction = `Create a CONCEPTUAL STUDY SUMMARY:
- High-level Concept Overview
- Key Principles & Frameworks
- Crucial Definitions & Terminology
- Common Pitfalls or Exam Focus Points`;
    }

    const prompt = `You are an elite academic AI tutor grounding your response STRICTLY on the notes provided below.

STUDY CONTEXT:
${context}

TASK:
${styleInstruction}

FORMAT RULES:
1. Base all points directly on the provided context.
2. If certain facts are not present, do not invent them.
3. Use clean markdown formatting (headings, bullet points, bold key terms).
4. Include source citations in brackets (e.g. [Document.pdf]).`;

    const summary = await generateText(prompt, {
      apiKey: userApiKey,
      groqApiKey: userGroqApiKey,
      models: {
        gemini: process.env.GEMINI_SUMMARY_MODEL || process.env.GEMINI_MODEL,
        groq: process.env.GROQ_MODEL
      }
    });

    const sources = [...new Set(chunks.map(c => c.originalName || c.filename).filter(Boolean))];

    return {
      type: summaryType,
      documentId: targetDocId || 'all',
      documentName: targetDocId ? (matchedNote?.originalName || sources[0] || targetDocId) : 'All Uploaded Documents',
      summary,
      sources,
      generatedAt: new Date()
    };
  } catch (error) {
    console.error('Error generating summary:', error);
    return { error: error.message };
  }
}

module.exports = {
  generateSummary
};
