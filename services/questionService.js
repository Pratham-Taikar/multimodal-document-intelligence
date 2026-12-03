const DocumentChunk = require("../models/DocumentChunk");
const { generateText } = require("./aiService");

const MCQ_REQUESTED_COUNT_DEFAULT = 5;
const MCQ_MAX_ATTEMPTS_DEFAULT = 3;
const MCQ_VALID_CORRECT_VALUES = new Set(["A", "B", "C", "D"]);

function extractJsonPayload(raw) {
  if (typeof raw !== "string") throw new Error("Response is not a string");
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw new Error("Response is empty");

  // 1. Direct parse
  try {
    return JSON.parse(trimmed);
  } catch (_) {}

  // 2. Strip markdown code fences if present
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fencedMatch && fencedMatch[1]) {
    candidates.push(fencedMatch[1].trim());
  }
  const fenceStripped = trimmed
    .replace(/```json/gi, "")
    .replace(/```/g, "")
    .trim();
  if (fenceStripped && !candidates.includes(fenceStripped)) {
    candidates.push(fenceStripped);
  }

  for (const cand of candidates) {
    try {
      return JSON.parse(cand);
    } catch (_) {}
  }

  // 3. Extract outermost balanced {...} or [...] JSON block from prose
  const source = fenceStripped || trimmed;
  for (let start = 0; start < source.length; start += 1) {
    const openChar = source[start];
    if (openChar !== "{" && openChar !== "[") continue;
    const closeChar = openChar === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < source.length; i += 1) {
      const ch = source[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === openChar) {
        depth += 1;
      } else if (ch === closeChar) {
        depth -= 1;
        if (depth === 0) {
          const slice = source.slice(start, i + 1);
          try {
            return JSON.parse(slice);
          } catch (_) {
            break;
          }
        }
      }
    }
  }

  throw new Error("Could not extract valid JSON payload");
}

function cleanMCQText(raw) {
  if (typeof raw !== "string") throw new Error("MCQ response is not a string");
  let cleanText = raw.trim();
  if (cleanText.length === 0) throw new Error("MCQ response is empty");
  cleanText = cleanText.replace(/```json/gi, "");
  cleanText = cleanText.replace(/```/g, "");
  return cleanText.trim();
}

function normalizeMCQItem(rawItem, defaultCitation = "notes.pdf") {
  if (!rawItem || typeof rawItem !== "object") return rawItem;
  const item = { ...rawItem };

  if (typeof item.question !== "string" || !item.question.trim()) {
    const altQ = item.prompt ?? item.stem ?? item.title;
    if (typeof altQ === "string") item.question = altQ;
  }

  if (!Array.isArray(item.options)) {
    if (Array.isArray(item.choices)) {
      item.options = item.choices;
    } else if (item.options && typeof item.options === "object") {
      item.options = ["A", "B", "C", "D"]
        .filter((k) => item.options[k] !== undefined)
        .map((k) => `${k}) ${String(item.options[k]).trim()}`);
    }
  }

  if (item.correct === undefined || item.correct === null || item.correct === "") {
    const alias =
      item.correctAnswer ??
      item.correct_answer ??
      item.answer ??
      item.correctOption ??
      item.correct_option;
    if (alias !== undefined && alias !== null) {
      if (typeof alias === "string") {
        const trimmedAlias = alias.trim();
        const letterMatch =
          trimmedAlias.match(/^(?:option\s*)?([A-D])(?:\s*[\).:\-]|$)/i) ||
          trimmedAlias.match(/^([A-D])$/i);
        if (letterMatch) {
          item.correct = letterMatch[1].toUpperCase();
        } else if (Array.isArray(item.options)) {
          const matchedIdx = item.options.findIndex((opt) => {
            const cleanedOpt = String(opt || "")
              .replace(/^[A-D]\s*[\).:\-]\s*/i, "")
              .trim()
              .toLowerCase();
            return cleanedOpt === trimmedAlias.toLowerCase();
          });
          item.correct =
            matchedIdx >= 0 && matchedIdx < 4
              ? ["A", "B", "C", "D"][matchedIdx]
              : trimmedAlias;
        } else {
          item.correct = trimmedAlias;
        }
      } else {
        item.correct = alias;
      }
    }
  }

  if (typeof item.explanation !== "string" || !item.explanation.trim()) {
    const altExp = item.rationale ?? item.reason;
    if (typeof altExp === "string" && altExp.trim()) {
      item.explanation = altExp.trim();
    }
  }

  if (typeof item.citation !== "string" || !item.citation.trim()) {
    const altCite = item.source ?? item.reference;
    item.citation =
      typeof altCite === "string" && altCite.trim()
        ? altCite.trim()
        : defaultCitation;
  }

  return item;
}

function normalizeShortAnswerItems(parsed, defaultCitation = "Subject Notes") {
  const rawList =
    parsed && Array.isArray(parsed.questions)
      ? parsed.questions
      : parsed && Array.isArray(parsed.shortAnswers)
        ? parsed.shortAnswers
        : parsed && Array.isArray(parsed.short_answers)
          ? parsed.short_answers
          : parsed && Array.isArray(parsed.items)
            ? parsed.items
            : Array.isArray(parsed)
              ? parsed
              : null;

  if (!Array.isArray(rawList)) return [];

  const normalized = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const question = String(
      item.question ?? item.prompt ?? item.stem ?? item.q ?? "",
    ).trim();

    let answer = String(
      item.answer ??
        item.expectedAnswer ??
        item.expected_answer ??
        item.sampleAnswer ??
        item.sample_answer ??
        item.modelAnswer ??
        item.model_answer ??
        "",
    ).trim();

    const rawKeyPoints = item.keyPoints ?? item.key_points;
    let keyPoints;
    if (Array.isArray(rawKeyPoints)) {
      keyPoints = rawKeyPoints.map((kp) => String(kp || "").trim()).filter(Boolean);
      if (!answer && keyPoints.length > 0) {
        answer = keyPoints.join("; ");
      }
    } else if (typeof rawKeyPoints === "string" && rawKeyPoints.trim()) {
      keyPoints = [rawKeyPoints.trim()];
      if (!answer) {
        answer = rawKeyPoints.trim();
      }
    }

    const citation = String(
      item.citation ?? item.source ?? item.reference ?? defaultCitation,
    ).trim() || defaultCitation;

    if (!question || !answer) continue;

    const entry = { question, answer, citation };
    if (keyPoints && keyPoints.length > 0) {
      entry.keyPoints = keyPoints;
    }
    normalized.push(entry);
  }

  return normalized;
}

function normalizeQuestionText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .trim();
}

function validateMCQQuestions(questions, requestedCount) {
  if (!Array.isArray(questions)) {
    return ["questions is not an array"];
  }
  if (questions.length !== requestedCount) {
    return [`expected ${requestedCount} questions but got ${questions.length}`];
  }

  const errors = [];
  const seenTexts = new Map();

  questions.forEach((q, idx) => {
    const label = `question[${idx}]`;
    if (!q || typeof q !== "object") {
      errors.push(`${label} is not an object`);
      return;
    }

    const questionText =
      typeof q.question === "string" ? q.question.trim() : "";
    if (!questionText) {
      errors.push(`${label}.question is missing or empty`);
    } else {
      const key = normalizeQuestionText(questionText);
      if (key.length === 0) {
        errors.push(`${label}.question is empty after normalization`);
      } else if (seenTexts.has(key)) {
        errors.push(
          `${label}.question duplicates question[${seenTexts.get(key)}]`,
        );
      } else {
        seenTexts.set(key, idx);
      }
    }

    if (!Array.isArray(q.options)) {
      errors.push(`${label}.options is not an array`);
    } else if (q.options.length !== 4) {
      errors.push(
        `${label}.options must have exactly 4 items (got ${q.options.length})`,
      );
    } else {
      q.options.forEach((opt, optIdx) => {
        if (typeof opt !== "string" || !opt.trim()) {
          errors.push(`${label}.options[${optIdx}] is missing or empty`);
        }
      });
    }

    if (!MCQ_VALID_CORRECT_VALUES.has(q.correct)) {
      if (typeof q.correct === 'string') {
        const match = q.correct.match(/[A-D]/i);
        if (match) {
          q.correct = match[0].toUpperCase();
        } else {
          errors.push(`${label}.correct must be A, B, C, or D (got ${JSON.stringify(q.correct)})`);
        }
      } else {
        errors.push(`${label}.correct must be A, B, C, or D (got ${JSON.stringify(q.correct)})`);
      }
    }

    const explanation =
      typeof q.explanation === "string" ? q.explanation.trim() : "";
    if (!explanation) {
      q.explanation = "Based on provided study notes.";
    }

    const citation = typeof q.citation === "string" ? q.citation.trim() : "";
    if (!citation) {
      q.citation = "notes.pdf";
    }
  });

  return errors;
}

function buildMCQPrompt(context, requestedCount) {
  return `You are creating practice questions from study notes.

Context:
${context}

Generate exactly ${requestedCount} multiple-choice questions based on the notes above.

Return ONLY valid JSON matching this exact schema (no markdown fences, no extra text):
{
  "questions": [
    {
      "question": "question text here",
      "options": ["A) first option", "B) second option", "C) third option", "D) fourth option"],
      "correct": "A",
      "explanation": "brief explanation here",
      "citation": "filename.pdf"
    }
  ]
}

Rules:
1. Base questions strictly on the provided notes
2. Include exactly 4 options (A, B, C, D)
3. Mark correct answer as A, B, C, or D
4. Keep explanations brief
5. Cite the source filename
6. Return exactly ${requestedCount} distinct questions. Fewer than ${requestedCount} is not acceptable.
7. Every question must have a unique question text.`;
}

async function generateMCQs(subjectId, userId, subjectName, options = {}) {
  try {
    console.log("=== MCQ Generation Started ===");

    const allChunks = Array.isArray(options?.chunks)
      ? options.chunks
      : await DocumentChunk.find({
          subjectId,
          userId,
        }).lean();

    if (allChunks.length === 0) {
      return { error: "No documents found for this subject" };
    }

    const user = userId
      ? await require("../models/User").findById(userId).lean().catch(() => null)
      : null;
    const userApiKey = user?.customApiKey;
    const userGroqApiKey = user?.customGroqApiKey;

    const relevantChunks = allChunks.slice(0, 10);
    const context = relevantChunks
      .map(
        (chunk, idx) =>
          `Source ${idx + 1} from ${chunk.originalName}:\n${chunk.content}`,
      )
      .join("\n\n");

    const requestedCountRaw = Number(
      process.env.MCQ_REQUESTED_COUNT || MCQ_REQUESTED_COUNT_DEFAULT,
    );
    const requestedCount = Math.max(
      1,
      Math.min(
        20,
        Number.isInteger(requestedCountRaw)
          ? requestedCountRaw
          : MCQ_REQUESTED_COUNT_DEFAULT,
      ),
    );
    const maxAttempts = Math.max(
      1,
      Math.min(
        5,
        Number(process.env.MCQ_MAX_ATTEMPTS) || MCQ_MAX_ATTEMPTS_DEFAULT,
      ),
    );

    let lastErrors = [];
    let lastRaw = "";

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      console.log(`MCQ generation attempt ${attempt + 1}/${maxAttempts}`);
      const prompt = buildMCQPrompt(context, requestedCount);

      let text;
      try {
        text = await generateText(prompt, {
          apiKey: userApiKey,
          groqApiKey: userGroqApiKey,
          jsonMode: true,
          models: process.env.GEMINI_MCQ_MODEL
            ? { gemini: process.env.GEMINI_MCQ_MODEL }
            : undefined,
          onMeta: options?.onMeta,
        });
      } catch (providerError) {
        lastErrors = [`AI provider error: ${providerError.message}`];
        if (attempt === maxAttempts - 1) break;
        continue;
      }

      try {
        lastRaw = text;
        const parsed = extractJsonPayload(text);
        const rawQuestions =
          parsed && Array.isArray(parsed.questions)
            ? parsed.questions
            : parsed && Array.isArray(parsed.mcqs)
              ? parsed.mcqs
              : parsed && Array.isArray(parsed.items)
                ? parsed.items
                : Array.isArray(parsed)
                  ? parsed
                  : null;
        const defaultCite = relevantChunks[0]?.originalName || "notes.pdf";
        const questions = Array.isArray(rawQuestions)
          ? rawQuestions.map((q) => normalizeMCQItem(q, defaultCite))
          : null;
        const validationErrors = validateMCQQuestions(
          questions,
          requestedCount,
        );
        if (validationErrors.length === 0) {
          console.log("=== MCQ Generation Success ===");
          return { questions };
        }
        lastErrors = validationErrors;
      } catch (parseError) {
        lastErrors = [`invalid JSON: ${parseError.message}`];
      }

      if (attempt < maxAttempts - 1) {
        const hint = lastErrors
          .slice(0, 3)
          .map((e, i) => `${i + 1}. ${e}`)
          .join("; ");
        console.warn(`MCQ attempt ${attempt + 1} rejected. Issues: ${hint}`);
      }
    }

    const summary = lastErrors.join("; ");
    const msg = `Unable to generate exactly ${requestedCount} valid MCQs after ${maxAttempts} attempts. Last issues: ${summary}`;
    console.error("Error in generateMCQs:", msg);
    return { error: msg };
  } catch (error) {
    console.error("Error in generateMCQs:", error);
    return {
      error: error.message,
    };
  }
}

async function generateShortAnswer(subjectId, userId, subjectName, options = {}) {
  try {
    console.log("=== Short Answer Generation Started ===");

    let allChunks = [];
    if (Array.isArray(options?.chunks)) {
      allChunks = options.chunks;
    } else if (subjectId) {
      allChunks = await DocumentChunk.find({
        subjectId,
        userId,
      }).lean().catch(() => []);
    }

    const topicText = String(options?.topic || subjectName || "").trim();
    const customContext = String(options?.context || "").trim();

    if (allChunks.length === 0 && !topicText && !customContext) {
      return { error: "No documents or topic provided for short-answer generation" };
    }

    const user = userId
      ? await require("../models/User").findById(userId).lean().catch(() => null)
      : null;
    const userApiKey = user?.customApiKey;
    const userGroqApiKey = user?.customGroqApiKey;

    const relevantChunks = allChunks.slice(0, 10);
    const hasDocs = relevantChunks.length > 0;
    const defaultCitation = hasDocs
      ? (relevantChunks[0]?.originalName || "Subject Notes")
      : `${topicText || "Subject"} (Topic Prompt)`;

    const context = hasDocs
      ? relevantChunks
          .map(
            (chunk, idx) =>
              `Source ${idx + 1} from ${chunk.originalName || "notes.pdf"}:\n${chunk.content}`,
          )
          .join("\n\n")
      : (customContext || `Topic: ${topicText}`);

    const sourceRule = hasDocs
      ? "1. Base questions strictly on the provided notes\n2. Provide detailed answers (3-5 sentences)\n3. Cite the source filename"
      : `1. Base questions on core concepts of the topic "${topicText}"\n2. Provide detailed answers (3-5 sentences)\n3. Set citation to "${defaultCitation}"`;

    const prompt = `You are creating practice questions from study material.

Context:
${context}

Generate exactly 3 short-answer questions with detailed model answers based on the context above.

Return ONLY valid JSON matching this exact schema (no markdown fences, no extra text):
{
  "questions": [
    {
      "question": "question text here",
      "answer": "detailed model answer in 3-5 sentences",
      "citation": "${defaultCitation}"
    }
  ]
}

Rules:
${sourceRule}`;

    const maxAttempts = Math.max(
      1,
      Math.min(3, Number(process.env.SHORT_ANSWER_MAX_ATTEMPTS || 2)),
    );
    let lastErrorMessage = "Unable to parse valid short-answer JSON";

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      let text;
      try {
        text = await generateText(prompt, {
          apiKey: userApiKey,
          groqApiKey: userGroqApiKey,
          jsonMode: true,
          models: process.env.GEMINI_SHORT_ANSWER_MODEL
            ? { gemini: process.env.GEMINI_SHORT_ANSWER_MODEL }
            : undefined,
          onMeta: options?.onMeta,
        });
      } catch (providerErr) {
        lastErrorMessage = providerErr.message;
        continue;
      }

      try {
        const parsed = extractJsonPayload(text);
        const questions = normalizeShortAnswerItems(parsed, defaultCitation);
        if (questions.length > 0) {
          console.log("=== Short Answer Generation Success ===");
          return { questions };
        }
        lastErrorMessage = "No valid short-answer questions found in JSON payload";
      } catch (parseErr) {
        lastErrorMessage = parseErr.message;
      }
    }

    return { error: lastErrorMessage };
  } catch (error) {
    console.error("Error in generateShortAnswer:", error);
    return {
      error: error.message,
    };
  }
}

module.exports = {
  generateMCQs,
  generateShortAnswer,
  extractJsonPayload,
  normalizeMCQItem,
  normalizeShortAnswerItems,
};
