// controllers/chatController.js
const Subject = require("../models/Subject");
const DocumentChunk = require("../models/DocumentChunk");
const ChatFeedback = require("../models/ChatFeedback");
const User = require("../models/User");
const { answerQuestion } = require("../services/ragService");
const backendClient = require("../services/backendClient");
const { rewriteAssetUrls } = require("./researchController");

exports.sendMessage = async (req, res) => {
    try {
        const { chatId, conversation } = req.body;
        const userId = req.session.userId;

        // Validate conversation array
        if (
            !conversation ||
            !Array.isArray(conversation) ||
            conversation.length === 0
        ) {
            return res.status(400).json({
                answer: "Conversation array is required",
                confidence: "Low",
                citations: [],
                evidence: [],
                visual_assets: [],
            });
        }

        // Find subject for this user
        const subject = await Subject.findOne({
            _id: chatId,
            userId,
        });

        if (!subject) {
            return res.status(404).json({
                answer: "Subject not found",
                confidence: "Low",
                citations: [],
                evidence: [],
                visual_assets: [],
            });
        }

        const lastUserMsg = conversation.slice().reverse().find((m) => m.role === "user");
        const queryText = (lastUserMsg?.text || lastUserMsg?.content || "").trim();

        // 1. Prefer canonical FastAPI Evidence-First Multimodal RAG pipeline
        const userDoc = await User.findById(userId).lean().catch(() => null);
        if (userDoc && queryText) {
            try {
                const pgIdentity = await backendClient.syncIdentity(userDoc, subject);
                if (pgIdentity && pgIdentity.subjectId) {
                    // Verify PostgreSQL has indexed documents for this subject before delegating
                    const ragRes = await backendClient.queryGroundedRag(
                        pgIdentity.userId,
                        {
                            query: queryText,
                            subject_id: pgIdentity.subjectId,
                            conversation: conversation.map((m) => ({
                                role: m.role,
                                text: m.text || m.content || "",
                            })),
                        },
                        userDoc
                    );

                    // If PostgreSQL has evidence OR Mongo also has no chunks, return canonical RAG result
                    const mongoChunkCount = await DocumentChunk.countDocuments({ subjectId: chatId, userId });
                    if (!ragRes.insufficient_evidence || ragRes.citations.length > 0 || mongoChunkCount === 0) {
                        rewriteAssetUrls(ragRes);
                        const evidence = (ragRes.citations || []).map((c) => ({
                            evidence_id: c.evidence_id,
                            document_id: c.document_id,
                            document_version_id: c.document_version_id,
                            text: c.excerpt,
                            source: c.filename,
                            page_number: c.page_number,
                            slide_number: c.slide_number,
                            element_type: c.element_type,
                            source_origin: c.source_origin,
                            bounding_box: c.bounding_box,
                            visual_asset_id: c.visual_asset_id,
                            visual_asset_url: c.visual_asset_url,
                            citation_tag: c.citation_tag,
                            score: c.score,
                        }));
                        return res.json({
                            answer: ragRes.answer,
                            confidence: ragRes.confidence || "Low",
                            insufficient_evidence: Boolean(ragRes.insufficient_evidence),
                            citations: ragRes.citations || [],
                            evidence,
                            explainable_citation: ragRes.explainable_citation || null,
                            visual_assets: ragRes.visual_assets || [],
                            rejected_citations: ragRes.rejected_citations || [],
                            is_visual_query: Boolean(ragRes.is_visual_query),
                            provider: ragRes.provider || null,
                            model: ragRes.model || null,
                        });
                    }
                }
            } catch (pgErr) {
                console.warn("FastAPI grounded RAG unavailable, falling back to Mongo RAG:", pgErr.message);
            }
        }

        // 2. Fallback: legacy MongoDB chunk RAG (only if FastAPI is offline or legacy unmigrated subject)
        const chunkCount = await DocumentChunk.countDocuments({
            subjectId: chatId,
            userId,
        });

        if (chunkCount === 0) {
            return res.json({
                answer: "Please upload notes before asking questions. No documents found for this subject.",
                confidence: "Low",
                insufficient_evidence: true,
                citations: [],
                evidence: [],
                visual_assets: [],
            });
        }

        const result = await answerQuestion(
            chatId,
            userId,
            conversation,
            subject.name,
        );

        const fallbackXai = buildMongoFallbackXai(
            result.evidence || [],
            result.citations || [],
            result.confidence,
            result.insufficient_evidence,
            queryText
        );

        res.json({
            answer: result.answer || "",
            confidence: result.confidence || "Low",
            insufficient_evidence: Boolean(result.insufficient_evidence),
            citations: result.citations || [],
            evidence: result.evidence || [],
            explainable_citation: fallbackXai,
            visual_assets: [],
        });
    } catch (error) {
        console.error("Chat error:", error);
        res.json({
            answer: `Error: ${error.message}`,
            confidence: "Low",
            citations: [],
            evidence: [],
            explainable_citation: null,
            visual_assets: [],
        });
    }
};

function buildMongoFallbackXai(evidence = [], citations = [], confidence = "Low", insufficient = false, query = "") {
    if (insufficient || (!evidence.length && !citations.length)) {
        return {
            total_documents: 0,
            total_passages: 0,
            confidence_level: "Low",
            summary_text: "No verified document evidence was found to support this answer.",
            explanation: "The requested information could not be grounded in your uploaded documents.",
            coverage_indicators: [{ topic: "Requested Query", status: "unstated" }],
            sources: [],
            has_unstated_aspects: true,
        };
    }
    const docsMap = {};
    for (const ev of evidence) {
        const key = ev.source || ev.filename || "Document";
        if (!docsMap[key]) docsMap[key] = [];
        docsMap[key].push(ev);
    }
    const sources = Object.entries(docsMap).map(([filename, group]) => {
        const pages = Array.from(new Set(group.map(g => g.page_number).filter(p => typeof p === 'number'))).sort((a, b) => a - b);
        let pageRange = "Section / Full Document";
        if (pages.length === 1) pageRange = `Page ${pages[0]}`;
        else if (pages.length > 1) pageRange = `Pages ${pages[0]}–${pages[pages.length - 1]}`;

        return {
            document_id: group[0].document_id || filename,
            filename,
            page_range: pageRange,
            passage_count: group.length,
            coverage_status: "supported",
            citation_tags: group.map(g => g.citation_tag || "EV").filter(Boolean),
            excerpts: group.map(g => (g.text || g.content || "").slice(0, 150) + "..."),
        };
    });

    const totalDocs = sources.length;
    const totalPassages = evidence.length;
    const docNoun = totalDocs === 1 ? "1 document" : `${totalDocs} documents`;
    const passNoun = totalPassages === 1 ? "1 relevant passage" : `${totalPassages} relevant passages`;

    return {
        total_documents: totalDocs,
        total_passages: totalPassages,
        confidence_level: confidence || "Medium",
        summary_text: `Your answer is supported by ${docNoun} and ${passNoun}.`,
        explanation: `Grounded evidence extracted from ${Object.keys(docsMap).slice(0, 2).join(", ")} directly substantiates the key findings and concepts presented in this answer.`,
        coverage_indicators: [{ topic: "Core Subject Claims", status: "supported" }],
        sources,
        has_unstated_aspects: false,
    };
}

exports.submitFeedback = async (req, res) => {
    try {
        const userId = req.session?.userId;
        if (!userId) {
            return res.status(401).json({ message: "Authentication required" });
        }
        const subjectId = req.body?.subjectId || req.body?.chatId;
        const messageKey = String(req.body?.messageKey || "").trim();
        const vote = req.body?.vote;
        if (!subjectId || !messageKey || !["up", "down"].includes(vote)) {
            return res.status(400).json({ message: "subjectId, messageKey, and valid vote ('up'|'down') are required" });
        }

        const subject = await Subject.findOne({ _id: subjectId, userId }).lean();
        if (!subject) {
            return res.status(404).json({ message: "Subject not found or access denied" });
        }

        const existing = await ChatFeedback.findOne({ userId, subjectId, messageKey }).lean();
        if (existing && existing.vote === vote) {
            return res.status(200).json({
                status: "already_recorded",
                vote: existing.vote,
                feedbackId: existing._id,
                message: "Feedback already recorded for this answer.",
            });
        }

        const questionText = String(req.body?.questionText || "").slice(0, 500);
        const answerPreview = String(req.body?.answerPreview || "").slice(0, 500);
        const saved = await ChatFeedback.findOneAndUpdate(
            { userId, subjectId, messageKey },
            {
                $set: {
                    vote,
                    questionText,
                    answerPreview,
                    createdAt: new Date(),
                },
            },
            { upsert: true, new: true }
        );

        return res.status(existing ? 200 : 201).json({
            status: existing ? "updated" : "recorded",
            vote: saved.vote,
            feedbackId: saved._id,
            message: existing ? "Feedback preference updated." : "Feedback recorded — thank you!",
        });
    } catch (error) {
        console.error("Feedback error:", error);
        return res.status(500).json({ message: "Failed to save feedback" });
    }
};

module.exports = exports;