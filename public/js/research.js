/**
 * AskMyNotes Global Research Studio Client Controller
 */
let researchPapers = [];
let activePaperDetail = null;
let activeAnalysisMode = "breakdown";
let qaMessages = [];
let activeQaDocId = null;
let activeQaVersionId = null;
let pollTimer = null;
let isUploadingPaper = false;
let isUploadingVersion = false;
let activeAnalysisExport = null;

function setAnalysisToolbarState(exportState) {
    activeAnalysisExport = exportState;
    const copyBtn = document.getElementById("analysis-copy-btn");
    const mdBtn = document.getElementById("analysis-download-md-btn");
    const bibBtn = document.getElementById("analysis-download-bib-btn");
    const regenBtn = document.getElementById("analysis-regenerate-btn");

    const hasContent = Boolean(exportState && exportState.rawContent);
    if (copyBtn) copyBtn.disabled = !hasContent;
    if (mdBtn) mdBtn.disabled = !hasContent;
    if (bibBtn) {
        if (exportState && exportState.extractedBibtex) {
            bibBtn.classList.remove("hidden");
        } else {
            bibBtn.classList.add("hidden");
        }
    }
    if (regenBtn) {
        if (exportState && exportState.isFallback) {
            regenBtn.className = "px-3 py-1.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-semibold flex items-center gap-1.5 shadow-md shadow-indigo-500/20 transition-all";
        } else {
            regenBtn.className = "px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-all";
        }
    }
}

function copyActiveAnalysis() {
    if (!activeAnalysisExport?.rawContent) return;
    navigator.clipboard.writeText(activeAnalysisExport.rawContent)
        .then(() => showToast("Full analysis copied to clipboard!", "success"))
        .catch(() => showToast("Failed to copy analysis", "error"));
}

function downloadActiveAnalysisMd() {
    if (!activeAnalysisExport?.rawContent) return;
    downloadFileBlob(
        activeAnalysisExport.rawContent,
        `${activeAnalysisExport.safeFileBase}_${activeAnalysisExport.mode}.md`,
        "text/markdown;charset=utf-8"
    );
}

function downloadActiveBibtex() {
    if (!activeAnalysisExport?.extractedBibtex) return;
    downloadFileBlob(
        activeAnalysisExport.extractedBibtex,
        `${activeAnalysisExport.safeFileBase}.bib`,
        "application/x-bibtex"
    );
}

function cleanFallbackBanner(text) {
    if (!text) return "";
    return String(text)
        .replace(/^\s*>\s*/gm, "")
        .replace(/\[!(?:NOTE|WARNING|TIP|IMPORTANT|CAUTION)\]\s*/gi, "")
        .trim();
}

function cleanQaSnippet(text) {
    if (!text) return "";
    return String(text)
        .replace(/\x00/g, "")
        .replace(/Embedded Visual\s*#\d+\s+in\s+[^:\n]+:\s*/gi, "")
        .replace(/\[OCR_PAGE_\d+\]/gi, " ")
        .replace(/\*{3,}|={3,}|_{3,}|-{3,}/g, " ")
        .replace(/\[EV-\d+\]/gi, "")
        .replace(/([A-Za-z]{2,})-\s*\n\s*([a-z]{2,})/g, "$1$2")
        .replace(/([a-z])\.([A-Z])/g, "$1. $2")
        .replace(/,([A-Za-z])/g, ", $1")
        .replace(/\s+/g, " ")
        .trim();
}

function truncateAtBoundary(text, maxLen = 260) {
    const s = String(text || "").trim();
    if (!s || s.length <= maxLen) return s;
    const head = s.slice(0, maxLen);
    const minBreak = Math.floor(maxLen * 0.45);
    const lastPeriod = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
    if (lastPeriod >= minBreak) {
        return head.slice(0, lastPeriod + 1).trim();
    }
    const lastSpace = head.lastIndexOf(" ");
    if (lastSpace > 0) {
        return head.slice(0, lastSpace).replace(/[\s,;:\-]+$/, "") + "…";
    }
    return head + "…";
}

function syncLibraryItemFromDetail(detail) {
    if (!detail || !detail.document) return;
    const idx = researchPapers.findIndex((p) => p.document.id === detail.document.id);
    if (idx === -1) return;
    const completedCount = (detail.analyses || []).filter((a) => a.status === "completed").length;
    researchPapers[idx] = {
        ...researchPapers[idx],
        document: detail.document,
        version_count: (detail.document.versions || []).length || researchPapers[idx].version_count,
        analysis_count: completedCount,
    };
}

function esc(val) {
    return typeof AskMyNotesVisuals !== "undefined" ? AskMyNotesVisuals.escapeHtml(val) : String(val || "");
}

function isLikelyCurrencySpan(inner) {
    if (!inner || /^\s|\s$/.test(inner)) return true;
    // Reject monetary literals such as "$10 to $20", "$100 and $200", or "$50k - $100k"
    if (/^\d[\d,.kKmMbB%\s]*(?:\b(?:to|and|or|per|vs|for|from|in|of)\b|[–-])\s*$/i.test(inner)) return true;
    if (/^\d/.test(inner) && /\s+[A-Za-z]{2,}/.test(inner) && !/[\\^_{}=+*\/<>()\[\]|]/.test(inner)) return true;
    return false;
}

function protectMathExpressions(mdText) {
    const codeTokens = [];
    const mathTokens = [];
    let masked = String(mdText || "");

    // Temporarily mask fenced and inline code spans so math inside code blocks stays literal
    masked = masked.replace(/```[\s\S]*?```|`[^`\n]+`/g, (match) => {
        const token = `XAMNCODECAP${codeTokens.length}X`;
        codeTokens.push({ token, raw: match });
        return token;
    });

    const stashMath = (raw) => {
        const token = `XAMNMATHCAP${mathTokens.length}X`;
        mathTokens.push({ token, raw });
        return token;
    };

    masked = masked.replace(/\$\$([\s\S]+?)\$\$/g, (m) => stashMath(m));
    masked = masked.replace(/\\\[([\s\S]+?)\\\]/g, (m) => stashMath(m));
    masked = masked.replace(/\\\(([\s\S]+?)\\\)/g, (m) => stashMath(m));
    masked = masked.replace(/(?<!\\)\$([^\$\n]+?)(?<!\\)\$/g, (m, inner) => {
        if (isLikelyCurrencySpan(inner)) return m;
        return stashMath(m);
    });

    codeTokens.forEach(({ token, raw }) => {
        masked = masked.replace(token, raw);
    });

    return { protectedText: masked, mathTokens };
}

function restoreMathTokens(html, mathTokens) {
    if (!mathTokens || mathTokens.length === 0) return html;
    let out = String(html || "");
    const escapeHtmlChars = (s) =>
        String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    mathTokens.forEach(({ token, raw }) => {
        out = out.split(token).join(escapeHtmlChars(raw));
    });
    return out;
}

function renderMathInContainer(targetOrSelector) {
    if (typeof document === "undefined") return;
    const root = typeof targetOrSelector === "string"
        ? document.querySelector(targetOrSelector)
        : targetOrSelector;
    if (!root) return;
    const fn = typeof renderMathInElement === "function"
        ? renderMathInElement
        : (typeof window !== "undefined" && typeof window.renderMathInElement === "function" ? window.renderMathInElement : null);
    if (!fn) return;
    try {
        fn(root, {
            delimiters: [
                { left: "$$", right: "$$", display: true },
                { left: "\\[", right: "\\]", display: true },
                { left: "$", right: "$", display: false },
                { left: "\\(", right: "\\)", display: false },
            ],
            throwOnError: false,
            ignoredTags: ["script", "noscript", "style", "textarea", "pre", "code"],
        });
    } catch (err) {
        console.warn("KaTeX auto-render warning:", err);
    }
}

function renderMd(mdText) {
    if (!mdText) return "";
    if (typeof marked !== "undefined" && typeof marked.parse === "function") {
        const { protectedText, mathTokens } = protectMathExpressions(String(mdText));
        const parsed = marked.parse(protectedText);
        return restoreMathTokens(parsed, mathTokens);
    }
    return `<pre class="whitespace-pre-wrap text-xs">${esc(mdText)}</pre>`;
}

function formatDateShort(iso) {
    if (!iso) return "—";
    try {
        return new Date(iso).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "2-digit",
            minute: "2-digit",
        });
    } catch {
        return iso;
    }
}

function statusPillHtml(status) {
    const map = {
        completed: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30",
        processing: "bg-indigo-500/10 text-indigo-300 border-indigo-500/30 animate-pulse",
        queued: "bg-amber-500/10 text-amber-300 border-amber-500/30",
        failed: "bg-rose-500/10 text-rose-400 border-rose-500/30",
        uploaded: "bg-slate-800 text-slate-300 border-slate-700",
    };
    const cls = map[status] || map.uploaded;
    return `<span class="text-[9px] font-mono uppercase font-bold px-2 py-0.5 rounded-full border ${cls}">${esc(status)}</span>`;
}

async function loadResearchLibrary(selectId = null) {
    const listEl = document.getElementById("research-paper-list");
    const countBadge = document.getElementById("library-count-badge");
    if (!listEl) return;

    listEl.innerHTML = `<div class="text-xs text-slate-400 text-center py-8"><i class="fa-solid fa-spinner animate-spin mr-1.5 text-indigo-400"></i>Loading research library...</div>`;

    try {
        const res = await axios.get("/api/research/papers");
        researchPapers = res.data.papers || [];
        if (countBadge) countBadge.innerText = String(researchPapers.length);

        if (researchPapers.length === 0) {
            listEl.innerHTML = `<div class="text-xs text-slate-500 text-center py-8">No research papers uploaded yet.</div>`;
            document.getElementById("research-empty-state")?.classList.remove("hidden");
            document.getElementById("research-active-workspace")?.classList.add("hidden");
            return;
        }

        renderLibraryList();

        const targetId =
            selectId ||
            (activePaperDetail?.document?.id &&
                researchPapers.some((p) => p.document.id === activePaperDetail.document.id)
                ? activePaperDetail.document.id
                : researchPapers[0].document.id);
        await selectResearchPaper(targetId);
    } catch (err) {
        const errMsg = err.response?.data?.message || err.message || "Failed to connect to Research Studio backend.";
        listEl.innerHTML = `
            <div class="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 space-y-2">
                <div class="font-semibold flex items-center gap-1.5"><i class="fa-solid fa-triangle-exclamation text-rose-400"></i> Research Library Unavailable</div>
                <p class="text-[11px] text-rose-300/90">${esc(errMsg)}</p>
                <button type="button" onclick="loadResearchLibrary()" class="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 text-[11px] font-semibold transition-colors">
                    <i class="fa-solid fa-rotate-right mr-1"></i>Retry
                </button>
            </div>
        `;
    }
}

function renderLibraryList() {
    const listEl = document.getElementById("research-paper-list");
    if (!listEl) return;

    const activeId = activePaperDetail?.document?.id;
    listEl.innerHTML = researchPapers
        .map((item) => {
            const d = item.document;
            const isSelected = d.id === activeId;
            return `
                <div onclick="selectResearchPaper('${d.id}')"
                    class="p-3 rounded-xl border cursor-pointer transition-all ${isSelected
                    ? "bg-indigo-950/50 border-indigo-500/60 shadow-lg shadow-indigo-500/10"
                    : "bg-[#0b0f19]/80 border-slate-800 hover:border-slate-700"
                }">
                    <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0 flex-1">
                            <p class="text-xs font-bold text-white truncate" title="${esc(d.display_name)}">${esc(d.display_name)}</p>
                            <div class="flex items-center gap-1.5 mt-1 flex-wrap">
                                ${statusPillHtml(d.processing_status)}
                                <span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">v${d.active_version_number || 1}</span>
                                <span class="text-[10px] font-mono text-slate-400">${item.analysis_count} ${item.analysis_count === 1 ? "analysis" : "analyses"}</span>
                            </div>
                            <p class="text-[10px] text-slate-500 mt-1 font-mono">Uploaded ${formatDateShort(d.created_at)}</p>
                        </div>
                        <button type="button" onclick="event.stopPropagation(); deleteResearchPaper('${d.id}')"
                            class="text-slate-500 hover:text-rose-400 p-1 rounded transition-colors" title="Delete Paper">
                            <i class="fa-solid fa-trash-can text-[11px]"></i>
                        </button>
                    </div>
                </div>
            `;
        })
        .join("");
}

async function selectResearchPaper(paperId) {
    if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
    }

    try {
        const res = await axios.get(`/api/research/papers/${paperId}`);
        activePaperDetail = res.data;
        syncLibraryItemFromDetail(activePaperDetail);
        setAnalysisToolbarState(null);
        renderLibraryList();
        renderActivePaperWorkspace();

        const status = activePaperDetail.document.processing_status;
        if (status === "queued" || status === "processing") {
            pollTimer = setTimeout(() => selectResearchPaper(paperId), 2500);
        }
    } catch (err) {
        showToast(err.response?.data?.message || "Failed to load research paper", "error");
    }
}

function getActivePaperVersionId(detail = activePaperDetail) {
    const doc = detail?.document;
    if (!doc || !Array.isArray(doc.versions) || doc.versions.length === 0) return null;
    const match = doc.versions.find((v) => v.version_number === doc.active_version_number);
    return (match || doc.versions[0]).id || null;
}

async function loadPersistedQaHistory(paperId, versionId = null) {
    if (!paperId) return;
    activeQaDocId = paperId;
    activeQaVersionId = versionId;
    try {
        const qs = versionId ? `?version_id=${encodeURIComponent(versionId)}` : "";
        const res = await axios.get(`/api/research/${paperId}/qa${qs}`);
        if (activeQaDocId !== paperId || activeQaVersionId !== versionId) return;
        const rows = Array.isArray(res.data?.messages) ? res.data.messages : [];
        qaMessages = rows.map((m) => ({
            id: m.id,
            role: m.role,
            text: m.role === "user" ? m.content : "",
            answer: m.role === "assistant" ? m.content : "",
            confidence: m.confidence || "Low",
            provider: m.is_fallback ? "evidence_fallback" : "persisted",
            citations: Array.isArray(m.citations_json) ? m.citations_json : [],
            visual_assets: Array.isArray(m.visuals_json) ? m.visuals_json : [],
            created_at: m.created_at,
        }));
        renderQAMessages();
    } catch (err) {
        if (activeQaDocId !== paperId || activeQaVersionId !== versionId) return;
        qaMessages = [];
        renderQAMessages();
    }
}

async function clearActiveQaThread() {
    if (!activePaperDetail?.document?.id) return;
    const docId = activePaperDetail.document.id;
    const versionId = getActivePaperVersionId(activePaperDetail);
    try {
        const qs = versionId ? `?version_id=${encodeURIComponent(versionId)}` : "";
        await axios.delete(`/api/research/${docId}/qa${qs}`);
        qaMessages = [];
        renderQAMessages();
        showToast("Q&A thread cleared for this paper version", "success");
    } catch (err) {
        showToast(err.response?.data?.message || "Failed to clear Q&A thread", "error");
    }
}

function renderActivePaperWorkspace() {
    if (!activePaperDetail) return;
    const doc = activePaperDetail.document;

    document.getElementById("research-empty-state")?.classList.add("hidden");
    document.getElementById("research-active-workspace")?.classList.remove("hidden");

    document.getElementById("active-paper-title").innerText = doc.display_name;
    const statusEl = document.getElementById("active-paper-status");
    if (statusEl) statusEl.outerHTML = `<span id="active-paper-status">${statusPillHtml(doc.processing_status)}</span>`;

    document.getElementById("active-paper-version-badge").innerText = `v${doc.active_version_number || 1} (${(doc.versions || []).length} total)`;
    document.getElementById("active-paper-uploaded").innerText = `Uploaded: ${formatDateShort(doc.created_at)}`;
    document.getElementById("active-paper-analyzed").innerText = `Last Analyzed: ${doc.last_analyzed_at ? formatDateShort(doc.last_analyzed_at) : "Never"}`;
    document.getElementById("active-paper-evidence-count").innerText = `${activePaperDetail.evidence_count || 0} evidence chunks`;
    document.getElementById("active-paper-visual-count").innerText = `${(activePaperDetail.visual_assets || []).length} visuals`;

    const downloadLink = document.getElementById("active-paper-download");
    if (downloadLink) downloadLink.href = `/api/documents/${doc.id}/download`;

    const retryBtn = document.getElementById("btn-retry-paper");
    if (retryBtn) {
        if (doc.processing_status === "failed") retryBtn.classList.remove("hidden");
        else retryBtn.classList.add("hidden");
    }

    populateAnalysisHistoryDropdown(activePaperDetail.analyses || []);
    renderExtractedVisualsGallery(activePaperDetail.visual_assets || []);

    // Load persisted analysis for active mode if completed, else show status message
    if (doc.processing_status === "completed") {
        const existingForMode = (activePaperDetail.analyses || []).find(
            (a) => a.analysis_mode === activeAnalysisMode && a.status === "completed"
        );
        if (existingForMode) {
            reopenSelectedRevision(existingForMode.id);
        } else {
            document.getElementById("research-analysis-output").innerHTML = `
                <div class="text-center py-12 text-slate-400">
                    <p class="text-xs mb-4">No persisted <strong>${esc(activeAnalysisMode)}</strong> analysis for v${doc.active_version_number || 1} yet.</p>
                    <button type="button" onclick="openAnalysisMode('${activeAnalysisMode}', false)"
                        class="px-4 py-2 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-600 text-white text-xs font-semibold shadow-md">
                        Generate ${esc(activeAnalysisMode.toUpperCase())} Analysis
                    </button>
                </div>
            `;
        }
    } else if (doc.processing_status === "failed") {
        document.getElementById("research-analysis-output").innerHTML = `
            <div class="p-5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
                <strong>Processing Failed:</strong> ${esc(doc.processing_error || "Unknown error")}. Click <strong>Retry</strong> above to reprocess.
            </div>
        `;
    } else {
        document.getElementById("research-analysis-output").innerHTML = `
            <div class="text-center py-12 text-slate-400 text-xs">
                <i class="fa-solid fa-spinner animate-spin text-indigo-400 text-xl mb-2"></i>
                <p>Processing paper (extracting text, OCR, and visual assets)...</p>
            </div>
        `;
    }

    const activeVerId = getActivePaperVersionId(activePaperDetail);
    qaMessages = [];
    renderQAMessages();
    if (doc.processing_status === "completed") {
        loadPersistedQaHistory(doc.id, activeVerId);
    }
}

function populateAnalysisHistoryDropdown(analyses) {
    const sel = document.getElementById("analysis-history-select");
    if (!sel) return;
    if (!analyses.length) {
        sel.innerHTML = `<option value="">No saved revisions</option>`;
        return;
    }
    sel.innerHTML = `<option value="">Reopen Revision (${analyses.length})</option>` +
        analyses.map((a) => {
            const label = `${a.analysis_mode.toUpperCase()} rev#${a.revision_number} (${formatDateShort(a.created_at)})`;
            return `<option value="${a.id}">${esc(label)}</option>`;
        }).join("");
}

function switchResearchSubTab(tab) {
    ["analysis", "qa", "visuals"].forEach((t) => {
        const panel = document.getElementById(`rsub-panel-${t}`);
        const btn = document.getElementById(`rsub-btn-${t}`);
        if (panel) panel.classList.toggle("hidden", t !== tab);
        if (btn) {
            btn.className =
                t === tab
                    ? "rsub-btn px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-gradient-to-r from-indigo-500 to-violet-600 text-white shadow-md flex items-center gap-1.5"
                    : "rsub-btn px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white hover:bg-slate-800 flex items-center gap-1.5";
        }
    });
}

function downloadFileBlob(content, filename, mimeType = "text/plain;charset=utf-8") {
    try {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(`Downloaded ${filename}`, "success");
    } catch (e) {
        showToast("Download failed: " + e.message, "error");
    }
}

function parseAnalysisSections(markdownText) {
    if (!markdownText) {
        const empty = [];
        empty.preamble = "";
        return empty;
    }
    const text = String(markdownText).trim();

    const headingRe = /^#{2,3}\s+(.+)$/gm;
    const matches = [...text.matchAll(headingRe)];

    if (matches.length === 0) {
        const fallbackList = [{
            id: 'section-1',
            title: 'Research Analysis',
            icon: 'fa-book-open text-indigo-400',
            customBorder: '',
            content: text,
        }];
        fallbackList.preamble = "";
        return fallbackList;
    }

    const preamble = matches[0].index > 0 ? text.substring(0, matches[0].index).trim() : "";
    const sections = [];
    for (let i = 0; i < matches.length; i++) {
        const curMatch = matches[i];
        const rawTitle = curMatch[1].trim();
        const startIdx = curMatch.index + curMatch[0].length;
        const endIdx = (i + 1 < matches.length) ? matches[i + 1].index : text.length;
        const body = text.substring(startIdx, endIdx).trim();

        const low = rawTitle.toLowerCase();
        let icon = 'fa-bookmark text-slate-400';
        let customBorder = '';
        if (low.includes('overview') || low.includes('metadata')) icon = 'fa-book-open text-indigo-400';
        else if (low.includes('system architecture') || low.includes('architecture') || low.includes('pipeline')) icon = 'fa-diagram-project text-indigo-400';
        else if (low.includes('abstract') || low.includes('goal') || low.includes('objective')) icon = 'fa-bullseye text-violet-400';
        else if (low.includes('problem') || low.includes('motivation') || low.includes('challenge')) icon = 'fa-circle-question text-rose-400';
        else if (low.includes('solution') || low.includes('proposed')) icon = 'fa-lightbulb text-amber-400';
        else if (low.includes('contribution') || low.includes('novelty')) icon = 'fa-award text-amber-400';
        else if (low.includes('method') || low.includes('workflow') || low.includes('approach') || low.includes('design')) icon = 'fa-layer-group text-blue-400';
        else if (low.includes('dataset') || low.includes('source')) icon = 'fa-database text-cyan-400';
        else if (low.includes('preprocessing') || low.includes('feature')) icon = 'fa-filter text-teal-400';
        else if (low.includes('algorithm') || low.includes('formulation') || low.includes('model')) icon = 'fa-code text-cyan-400';
        else if (low.includes('training') || low.includes('procedure') || low.includes('implementation')) icon = 'fa-gear text-purple-400';
        else if (low.includes('evaluation') || low.includes('benchmark') || low.includes('metrics')) icon = 'fa-flask text-emerald-400';
        else if (low.includes('result') || low.includes('finding') || low.includes('empirical')) icon = 'fa-chart-line text-emerald-400';
        else if (low.includes('limitation') || low.includes('weakness') || low.includes('flaw')) {
            icon = 'fa-triangle-exclamation text-amber-400';
            customBorder = 'border-amber-500/40 bg-amber-950/15 shadow-amber-950/20';
        } else if (low.includes('strength') || low.includes('soundness')) {
            icon = 'fa-thumbs-up text-emerald-400';
            customBorder = 'border-emerald-500/40 bg-emerald-950/15 shadow-emerald-950/20';
        } else if (low.includes('critical evaluation') || low.includes('concern')) {
            icon = 'fa-microscope text-violet-400';
            customBorder = 'border-violet-500/30 bg-violet-950/15';
        } else if (low.includes('suggestion') || low.includes('improvement')) {
            icon = 'fa-arrow-trend-up text-blue-400';
        } else if (low.includes('verdict') || low.includes('recommendation') || low.includes('rationale')) {
            icon = 'fa-gavel text-amber-400';
            customBorder = 'border-indigo-500/50 bg-indigo-950/25 shadow-indigo-950/30';
        } else if (low.includes('takeaway') || low.includes('conclusion')) icon = 'fa-key text-cyan-400';
        else if (low.includes('bibtex') || low.includes('citation')) icon = 'fa-quote-left text-indigo-400';

        sections.push({
            id: `section-${i + 1}`,
            title: rawTitle,
            icon,
            customBorder,
            content: body,
        });
    }

    sections.preamble = preamble;
    return sections;
}

let activeRenderedSections = [];

function copySectionByIndex(idx) {
    const sec = activeRenderedSections[idx];
    if (!sec) return;
    const textToCopy = `### ${sec.title}\n\n${sec.content}`;
    navigator.clipboard.writeText(textToCopy)
        .then(() => showToast(`Copied section: ${sec.title}`, "success"))
        .catch(() => showToast("Failed to copy section text", "error"));
}

function toggleSectionCollapse(idx) {
    const bodyEl = document.getElementById(`section-body-${idx}`);
    const iconEl = document.getElementById(`section-icon-${idx}`);
    if (!bodyEl) return;
    const isHidden = bodyEl.classList.toggle("hidden");
    if (iconEl) {
        iconEl.className = `fa-solid ${isHidden ? 'fa-chevron-right' : 'fa-chevron-down'} text-slate-400 text-xs transition-transform`;
    }
}

function renderLoadingSkeleton(mode, forceRegenerate) {
    const titles = {
        breakdown: "9-Section Academic Breakdown",
        methodology: "Methodology & Architecture Deep-Dive",
        critique: "Area Chair Peer Review Critique",
        citations: "Verified Citations & BibTeX Export",
    };
    const targetTitle = titles[mode] || "Academic Analysis";
    return `
        <div class="space-y-4 py-4 animate-pulse">
            <div class="flex items-center justify-between pb-3 border-b border-slate-800">
                <div class="flex items-center gap-2">
                    <span class="w-2.5 h-2.5 rounded-full bg-violet-400 animate-ping"></span>
                    <span class="text-xs font-mono font-bold text-violet-300">Synthesizing ${esc(targetTitle)}...</span>
                </div>
                <span class="text-[11px] font-mono text-slate-500">FastAPI &bull; Verified Provenance</span>
            </div>

            <!-- Pipeline Step Indicators -->
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 my-2">
                <div class="p-3 rounded-xl bg-[#0b0f19] border border-violet-500/30 flex items-center gap-2 text-xs text-violet-200">
                    <i class="fa-solid fa-check text-emerald-400"></i>
                    <span>1. Retrieving OCR & Chunks</span>
                </div>
                <div class="p-3 rounded-xl bg-[#0b0f19] border border-indigo-500/40 flex items-center gap-2 text-xs text-indigo-300 animate-pulse">
                    <i class="fa-solid fa-circle-notch fa-spin text-indigo-400"></i>
                    <span>2. Grounded Generation</span>
                </div>
                <div class="p-3 rounded-xl bg-[#0b0f19] border border-slate-800 flex items-center gap-2 text-xs text-slate-500">
                    <i class="fa-solid fa-hourglass text-slate-500"></i>
                    <span>3. Citation & Diagram Check</span>
                </div>
            </div>

            <!-- Skeleton cards -->
            <div class="space-y-3 pt-2">
                <div class="p-4 rounded-xl bg-slate-900/60 border border-slate-800 space-y-2">
                    <div class="h-4 bg-slate-800 rounded w-1/4"></div>
                    <div class="h-3 bg-slate-800/60 rounded w-full"></div>
                    <div class="h-3 bg-slate-800/60 rounded w-5/6"></div>
                </div>
                <div class="p-4 rounded-xl bg-slate-900/60 border border-slate-800 space-y-2">
                    <div class="h-4 bg-slate-800 rounded w-1/3"></div>
                    <div class="h-3 bg-slate-800/60 rounded w-full"></div>
                    <div class="h-3 bg-slate-800/60 rounded w-4/6"></div>
                </div>
                <div class="p-4 rounded-xl bg-slate-900/60 border border-slate-800 space-y-2">
                    <div class="h-4 bg-slate-800 rounded w-2/5"></div>
                    <div class="h-3 bg-slate-800/60 rounded w-full"></div>
                </div>
            </div>
        </div>
    `;
}

function splitCollapsedMermaidStatements(raw) {
    let text = String(raw || "");
    text = text.replace(
        /^(\s*(?:flowchart(?:\s+(?:TD|TB|BT|RL|LR))?|graph(?:\s+(?:TD|TB|BT|RL|LR))?))\s+(?=\S)/im,
        "$1\n"
    );
    const lines = text.split(/\r?\n/);
    const outLines = [];
    const nodePat = "(?:[A-Za-z_][A-Za-z0-9_]*(?:\\s*(?:\\(\\[[^\\]]*\\]\\)|\\(\\([^)]*\\)\\)|\\[[^\\]]*\\]|\\{[^}]*\\}|\\([^)]*\\)))?)";
    const arrowPat = "(?:-->|==>|-.->|---|->|→)";
    const splitRe = new RegExp(
        `(${arrowPat}(?:\\s*\\|[^|\\n]*\\|)?\\s*${nodePat})\\s+(?=(?:subgraph\\b|end\\b|${nodePat}\\s*${arrowPat}))`,
        "g"
    );

    for (const rawLine of lines) {
        const qSlots = [];
        const masked = rawLine.replace(/"(?:\\.|[^"\\])*"/g, (m) => {
            const tok = `QSLOT${qSlots.length}END`;
            qSlots.push(m);
            return tok;
        });
        const semiParts = masked.split(/\s*;\s*/).filter((p) => p.trim().length > 0);
        for (let seg of semiParts) {
            let prev;
            do {
                prev = seg;
                seg = seg.replace(splitRe, "$1\n");
            } while (seg !== prev);
            for (const sub of seg.split("\n")) {
                const restored = sub.replace(/QSLOT(\d+)END/g, (_, idx) => qSlots[Number(idx)] ?? "");
                if (restored.trim()) outLines.push(restored.trimEnd());
            }
        }
    }
    return outLines.join("\n");
}

function buildResearchMermaidCardHtml(rawCode, title = "Architecture Pipeline Diagram") {
    const cleanCode = splitCollapsedMermaidStatements(String(rawCode || "").trim());
    const safeAttr = esc(cleanCode);
    return [
        `<div class="mermaid-diagram-card my-4 p-4 bg-[#080c14] border border-indigo-500/30 rounded-2xl shadow-xl text-center">`,
        `<div class="flex items-center justify-between pb-2 mb-3 border-b border-slate-800 text-xs text-indigo-400 font-mono gap-2">`,
        `<span class="flex items-center gap-1.5 font-bold"><i class="fa-solid fa-diagram-project"></i> ${esc(title)}</span>`,
        `<div class="flex items-center gap-1.5">`,
        `<button type="button" data-action="zoom-diagram" onclick="AskMyNotesVisuals.openDiagramInspector(this.closest('.mermaid-diagram-card'))" class="text-slate-400 hover:text-white text-[11px] font-sans flex items-center gap-1 px-2 py-0.5 rounded hover:bg-slate-800 transition-colors" title="Zoom & Pan Diagram Inspector">`,
        `<i class="fa-solid fa-expand"></i><span>Zoom</span></button>`,
        `<button type="button" onclick="navigator.clipboard.writeText(decodeURIComponent('${encodeURIComponent(cleanCode)}')); showToast('Mermaid code copied', 'success')" class="text-slate-400 hover:text-white text-[11px] font-sans flex items-center gap-1 px-2 py-0.5 rounded hover:bg-slate-800 transition-colors" title="Copy Mermaid Code">`,
        `<i class="fa-regular fa-copy"></i><span>Copy Code</span></button>`,
        `<button type="button" onclick="this.closest('.mermaid-diagram-card').querySelector('.mermaid-raw-source')?.classList.toggle('hidden')" class="text-slate-400 hover:text-white text-[11px] font-sans flex items-center gap-1 px-2 py-0.5 rounded hover:bg-slate-800 transition-colors" title="Toggle Mermaid Source">`,
        `<i class="fa-solid fa-code"></i><span>Source</span></button>`,
        `</div></div>`,
        `<div class="mermaid-target text-xs text-slate-200 min-h-[60px] flex items-center justify-center" data-mermaid-code="${safeAttr}">`,
        `<div class="flex items-center gap-2 text-indigo-400/70 text-xs font-mono"><i class="fa-solid fa-circle-notch fa-spin"></i> Synthesizing interactive diagram...</div>`,
        `</div>`,
        `<pre class="mermaid-raw-source hidden mt-3 p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 text-left overflow-x-auto whitespace-pre">${safeAttr}</pre>`,
        `</div>`,
    ].join("");
}

function sanitizeResearchMermaidCode(raw) {
    if (typeof sanitizeMermaidCode === 'function') return sanitizeMermaidCode(raw);
    let code = String(raw || '')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .trim()
        .replace(/^```(?:mermaid)?\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();
    code = splitCollapsedMermaidStatements(code);
    const directiveRe = /(?:^|\n)\s*(flowchart\s+(?:TD|TB|BT|RL|LR)|flowchart|graph\s+(?:TD|TB|BT|RL|LR)|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|gitGraph|mindmap)\b/i;
    const match = code.match(directiveRe);
    if (match) {
        const idx = code.search(directiveRe);
        if (idx > 0) code = code.substring(idx).trim();
    } else {
        code = 'flowchart TD\n' + code;
    }
    code = code.replace(/-\s+-(?:\s*-)*>/g, '-->');
    code = code.replace(/-\s*-->/g, '-->');
    code = code.replace(/---+>/g, '-->');
    code = code.replace(/\s*→\s*/g, ' --> ');
    code = code.replace(/(?<![-=.])->(?![->])/g, ' --> ');
    return code;
}

async function triggerResearchMermaid(containerSelector = '#research-analysis-output') {
    if (typeof mermaid === 'undefined') return;
    const targets = document.querySelectorAll(`${containerSelector} .mermaid-target:not([data-rendered="true"])`);
    let idCounter = 0;
    for (const el of targets) {
        el.setAttribute('data-rendered', 'true');
        const rawCode = el.getAttribute('data-mermaid-code') || el.innerText;
        let sanitized = sanitizeResearchMermaidCode(rawCode);
        let chartId = 'research-mermaid-' + Date.now() + '-' + (idCounter++);

        const cleanupMermaidArtifacts = (id) => {
            document.querySelectorAll(`[id*="${id}"], .error-icon, [id^="dmermaid"], .mermaid-syntax-error`).forEach(node => {
                if (!el.contains(node)) {
                    try { node.remove(); } catch (_) {}
                }
            });
        };

        const attemptRender = async (code, cid, label = 'Research Diagram') => {
            console.log(`[Mermaid] Attempting render for ${label} (${cid}):\n`, code);
            if (typeof mermaid.parse === 'function') {
                await mermaid.parse(code);
            }
            const result = await mermaid.render(cid, code);
            const renderedSvg = result && result.svg ? result.svg : '';
            const isError = typeof isMermaidErrorSvg === 'function'
                ? isMermaidErrorSvg(renderedSvg)
                : (!renderedSvg || renderedSvg.includes('aria-roledescription="error"') || renderedSvg.includes('class="error-icon"') || /<text[^>]*>\s*Syntax error/i.test(renderedSvg));
            if (!renderedSvg || isError) {
                console.warn(`[Mermaid] Render for ${label} produced an invalid or error SVG:\n`, renderedSvg ? renderedSvg.substring(0, 300) : '<empty>');
                throw new Error("Mermaid syntax error graphic");
            }
            return renderedSvg;
        };

        let rendered = false;
        try {
            const svg = await attemptRender(sanitized, chartId);
            cleanupMermaidArtifacts(chartId);
            el.innerHTML = svg;
            el.classList.add('mermaid-success');
            const svgEl = el.querySelector('svg');
            if (svgEl) {
                svgEl.style.maxWidth = '100%';
                svgEl.style.height = 'auto';
            }
            rendered = true;
        } catch (err) {
            console.warn("Research Studio Mermaid render error:", err.message);
            cleanupMermaidArtifacts(chartId);
        }

        if (!rendered && typeof attemptClientMermaidRepair === 'function') {
            const repaired = attemptClientMermaidRepair(sanitized);
            if (repaired && repaired !== sanitized) {
                chartId = 'research-repair-' + Date.now() + '-' + (idCounter++);
                try {
                    const svg = await attemptRender(repaired, chartId);
                    cleanupMermaidArtifacts(chartId);
                    el.innerHTML = svg;
                    el.classList.add('mermaid-success');
                    const svgEl = el.querySelector('svg');
                    if (svgEl) {
                        svgEl.style.maxWidth = '100%';
                        svgEl.style.height = 'auto';
                    }
                    rendered = true;
                } catch (repErr) {
                    console.warn("Research Studio Mermaid repair failed:", repErr.message);
                    cleanupMermaidArtifacts(chartId);
                }
            }
        }

        if (!rendered) {
            cleanupMermaidArtifacts(chartId);
            el.innerHTML = `
                <div class="mermaid-diagram-fallback w-full text-left p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-2">
                    <div class="flex items-center justify-between gap-2">
                        <span class="font-medium text-slate-300 flex items-center gap-1.5">
                            <i class="fa-solid fa-circle-info text-indigo-400"></i>
                            An accurate architecture diagram could not be generated for this section. You can still view the written description.
                        </span>
                        <button type="button" onclick="this.closest('.mermaid-target').querySelector('.mermaid-raw-source')?.classList.toggle('hidden')"
                            class="px-2.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-[11px] font-sans transition-colors">
                            Source
                        </button>
                    </div>
                    <pre class="mermaid-raw-source hidden p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-400 overflow-x-auto whitespace-pre">${esc(sanitized)}</pre>
                </div>
            `;
        }
    }
}

async function openAnalysisMode(mode, forceRegenerate = false) {
    if (!activePaperDetail) return;
    activeAnalysisMode = mode;

    ["breakdown", "methodology", "critique", "citations"].forEach((m) => {
        const btn = document.getElementById(`rmode-${m}`);
        if (btn) {
            btn.className =
                m === mode
                    ? "rmode-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white shadow"
                    : "rmode-btn px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white";
        }
    });

    const outEl = document.getElementById("research-analysis-output");
    if (outEl) {
        outEl.innerHTML = renderLoadingSkeleton(mode, forceRegenerate);
    }
    setAnalysisToolbarState(null);

    try {
        const res = await axios.post(`/api/research/papers/${activePaperDetail.document.id}/analyses`, {
            analysis_mode: mode,
            force_regenerate: forceRegenerate,
        });
        renderAnalysisResult(res.data);
        // Refresh paper detail silently to update revision dropdown, sidebar count & last_analyzed_at
        const refreshed = await axios.get(`/api/research/papers/${activePaperDetail.document.id}`);
        activePaperDetail = refreshed.data;
        syncLibraryItemFromDetail(activePaperDetail);
        populateAnalysisHistoryDropdown(activePaperDetail.analyses || []);
        document.getElementById("active-paper-analyzed").innerText = `Last Analyzed: ${formatDateShort(activePaperDetail.document.last_analyzed_at)}`;
        renderLibraryList();
    } catch (err) {
        if (outEl) {
            outEl.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">${esc(err.response?.data?.message || err.message)}</div>`;
        }
    }
}

async function reopenSelectedRevision(analysisId) {
    if (!analysisId) return;
    const outEl = document.getElementById("research-analysis-output");
    if (outEl) {
        outEl.innerHTML = renderLoadingSkeleton(activeAnalysisMode, false);
    }
    try {
        const res = await axios.get(`/api/research/analyses/${analysisId}`);
        activeAnalysisMode = res.data.analysis_mode;
        ["breakdown", "methodology", "critique", "citations"].forEach((m) => {
            const btn = document.getElementById(`rmode-${m}`);
            if (btn) {
                btn.className =
                    m === activeAnalysisMode
                        ? "rmode-btn px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white shadow"
                        : "rmode-btn px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white";
            }
        });
        renderAnalysisResult(res.data);
    } catch (err) {
        if (outEl) {
            outEl.innerHTML = `<div class="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">${esc(err.response?.data?.message || err.message)}</div>`;
        }
    }
}

function renderAnalysisResult(data) {
    const outEl = document.getElementById("research-analysis-output");
    if (!outEl) return;

    const paperName = activePaperDetail?.document?.display_name || "Research_Paper";
    const safeFileBase = paperName.replace(/[^a-zA-Z0-9_\-]/g, "_");
    const mode = data.analysis_mode || activeAnalysisMode || "breakdown";

    const isFallback = (data.model_provider === 'evidence_fallback' || data.provider === 'evidence_fallback' || data.model_name === 'evidence_preserving_extraction');

    const badge = isFallback
        ? `<span class="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/30 flex items-center gap-1.5 shadow-sm"><i class="fa-solid fa-triangle-exclamation text-amber-400"></i> Evidence-Preserving Fallback</span>`
        : (data.was_cached
            ? `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">Persisted Revision #${data.revision_number}</span>`
            : `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">Newly Generated Revision #${data.revision_number}</span>`);

    const rawContent = String(data.content || "No content generated.");

    // Extract BibTeX block if present for special actions
    const bibtexMatch = rawContent.match(/```bibtex\s*([\s\S]*?)```/i) || rawContent.match(/(@(?:article|inproceedings|techreport|misc)\{[\s\S]*?\n\})/i);
    const extractedBibtex = bibtexMatch ? bibtexMatch[1].trim() : "";

    // Parse sections into structured cards
    activeRenderedSections = parseAnalysisSections(rawContent);
    const preamble = cleanFallbackBanner(activeRenderedSections.preamble || "");

    // Feature-specific top hero banners
    let featureHero = "";
    if (mode === "breakdown") {
        featureHero = `
            <div class="p-3.5 rounded-xl bg-gradient-to-r from-indigo-950/40 via-purple-950/30 to-slate-950 border border-indigo-500/30 mb-4 flex items-center justify-between gap-3">
                <div class="flex items-center gap-3">
                    <div class="w-8 h-8 rounded-lg bg-indigo-500/20 border border-indigo-500/40 flex items-center justify-center text-indigo-300 flex-shrink-0">
                        <i class="fa-solid fa-book-open"></i>
                    </div>
                    <div>
                        <div class="flex items-center gap-2">
                            <h4 class="text-xs font-bold text-white tracking-wide uppercase font-mono">Paper Breakdown & Architecture Overview</h4>
                            <span class="text-[9px] font-mono px-2 py-0.2 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">7 Core Academic Sections</span>
                        </div>
                        <p class="text-[11px] text-slate-400 mt-0.5">Comprehensive decomposition covering problem motivation, objectives, proposed system, key techniques, experimental contributions, and takeaways.</p>
                    </div>
                </div>
            </div>
        `;
    } else if (mode === "methodology") {
        featureHero = `
            <div class="p-3.5 rounded-xl bg-gradient-to-r from-blue-950/40 via-cyan-950/30 to-slate-950 border border-blue-500/30 mb-4 flex items-center justify-between gap-3">
                <div class="flex items-center gap-3">
                    <div class="w-8 h-8 rounded-lg bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-300 flex-shrink-0">
                        <i class="fa-solid fa-layer-group"></i>
                    </div>
                    <div>
                        <div class="flex items-center gap-2">
                            <h4 class="text-xs font-bold text-white tracking-wide uppercase font-mono">Methodology & Systems Architecture</h4>
                            <span class="text-[9px] font-mono px-2 py-0.2 rounded-full bg-blue-500/20 text-blue-300 border border-blue-500/30">9 Execution Stages</span>
                        </div>
                        <p class="text-[11px] text-slate-400 mt-0.5">Step-by-step experimental approach, dataset pipelines, mathematical formulations, algorithmic procedures, system architecture, and training details.</p>
                    </div>
                </div>
            </div>
        `;
    } else if (mode === "critique") {
        featureHero = `
            <div class="p-3.5 rounded-xl bg-gradient-to-r from-purple-950/40 via-pink-950/30 to-slate-950 border border-purple-500/30 mb-4 flex items-center justify-between gap-3">
                <div class="flex items-center gap-3">
                    <div class="w-8 h-8 rounded-lg bg-purple-500/20 border border-purple-500/40 flex items-center justify-center text-purple-300 flex-shrink-0">
                        <i class="fa-solid fa-microscope"></i>
                    </div>
                    <div>
                        <div class="flex items-center gap-2">
                            <h4 class="text-xs font-bold text-white tracking-wide uppercase font-mono">Peer Critique & Academic Review</h4>
                            <span class="text-[9px] font-mono px-2 py-0.2 rounded-full bg-purple-500/20 text-purple-300 border border-purple-500/30">Area Chair Assessment</span>
                        </div>
                        <p class="text-[11px] text-slate-400 mt-0.5">Critical evaluation distinguishing author-acknowledged limits from potential methodological weaknesses, evidence sufficiency, reproducibility, and reviewer recommendation.</p>
                    </div>
                </div>
            </div>
        `;
    } else if (mode === "citations") {
        featureHero = `
            <div class="p-3.5 rounded-xl bg-gradient-to-r from-emerald-950/40 via-teal-950/30 to-slate-950 border border-emerald-500/30 mb-4 flex items-center justify-between gap-3">
                <div class="flex items-center gap-3">
                    <div class="w-8 h-8 rounded-lg bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-300 flex-shrink-0">
                        <i class="fa-solid fa-quote-left"></i>
                    </div>
                    <div>
                        <div class="flex items-center gap-2">
                            <h4 class="text-xs font-bold text-white tracking-wide uppercase font-mono">Citations & BibTeX Export</h4>
                            <span class="text-[9px] font-mono px-2 py-0.2 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">Verified Academic Provenance</span>
                        </div>
                        <p class="text-[11px] text-slate-400 mt-0.5">Multi-style formatted citations (IEEE default, APA, MLA), validated BibTeX code block, and verified vs missing field provenance checklist.</p>
                    </div>
                </div>
            </div>
        `;
    }

    // Render individual section cards
    const sectionsHtml = activeRenderedSections.map((sec, idx) => {
        // Replace mermaid fences with Markdown-safe placeholders BEFORE marked.parse(), then restore raw card HTML
        const mermaidCards = [];
        const bodyWithPlaceholders = String(sec.content || "").replace(
            /```mermaid(?:\s*\r?\n|\s+)([\s\S]+?)\r?\n?```/gi,
            (_, code) => {
                const token = `XAMNMERMAIDCARD${mermaidCards.length}X`;
                mermaidCards.push({
                    token,
                    html: buildResearchMermaidCardHtml(code, "Architecture Pipeline Diagram"),
                });
                return `\n\n${token}\n\n`;
            }
        );

        let bodyContent = bodyWithPlaceholders;

        // Dedicated BibTeX export box if section contains bibtex
        let extraBibtexBox = "";
        if (sec.title.toLowerCase().includes("bibtex") && extractedBibtex) {
            extraBibtexBox = `
                <div class="mt-3 p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-3 flex-wrap">
                    <span class="text-xs font-mono text-indigo-300 flex items-center gap-2">
                        <i class="fa-solid fa-file-code text-indigo-400"></i>
                        <span>Standard Verified BibTeX Entry</span>
                    </span>
                    <div class="flex items-center gap-2">
                        <button type="button" onclick="navigator.clipboard.writeText(decodeURIComponent('${encodeURIComponent(extractedBibtex)}')); showToast('BibTeX copied to clipboard!', 'success')"
                            class="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold flex items-center gap-1 transition-colors">
                            <i class="fa-regular fa-copy"></i> Copy BibTeX
                        </button>
                        <button type="button" onclick="downloadFileBlob(decodeURIComponent('${encodeURIComponent(extractedBibtex)}'), '${safeFileBase}.bib', 'application/x-bibtex')"
                            class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold flex items-center gap-1 transition-colors">
                            <i class="fa-solid fa-download"></i> Download .bib
                        </button>
                    </div>
                </div>
            `;
        }

        // Dedicated IEEE Citation quick-copy helper if section contains formatted citations
        let extraCitationHelper = "";
        if (sec.title.toLowerCase().includes("citation") && !sec.title.toLowerCase().includes("bibtex")) {
            const ieeeMatch = bodyContent.match(/IEEE Style[^\n:]*:\*?\*?\s*([^\n]+)/i);
            if (ieeeMatch) {
                const ieeeText = ieeeMatch[1].replace(/^[ "']+|[ "']+$/g, "").trim();
                extraCitationHelper = `
                    <div class="mt-3 p-3 rounded-xl bg-slate-950/80 border border-indigo-500/25 flex items-center justify-between gap-2.5">
                        <div class="min-w-0 flex items-center gap-2 text-xs">
                            <span class="text-[10px] font-mono uppercase font-bold px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">IEEE</span>
                            <span class="text-slate-300 font-serif italic truncate" title="${esc(ieeeText)}">${esc(ieeeText)}</span>
                        </div>
                        <button type="button" onclick="navigator.clipboard.writeText(decodeURIComponent('${encodeURIComponent(ieeeText)}')); showToast('IEEE citation copied!', 'success')"
                            class="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-indigo-600 text-slate-300 hover:text-white text-[11px] font-semibold flex items-center gap-1 flex-shrink-0 transition-colors">
                            <i class="fa-regular fa-copy text-[10px]"></i> Copy IEEE
                        </button>
                    </div>
                `;
            }
        }

        let renderedBodyHtml = renderMd(bodyContent);
        mermaidCards.forEach(({ token, html }) => {
            renderedBodyHtml = renderedBodyHtml
                .replace(new RegExp(`<p>\\s*${token}\\s*</p>`, "g"), html)
                .replace(token, html);
        });

        const cardBorderCls = sec.customBorder || "bg-[#0b0f19]/90 border border-slate-800 hover:border-slate-700/80";

        return `
            <div class="${cardBorderCls} rounded-2xl p-4 sm:p-5 shadow-lg transition-all space-y-3">
                <div class="flex items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
                    <div class="flex items-center gap-2.5 min-w-0 cursor-pointer" onclick="toggleSectionCollapse(${idx})">
                        <div class="w-7 h-7 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center text-xs flex-shrink-0">
                            <i class="fa-solid ${sec.icon}"></i>
                        </div>
                        <h3 class="text-sm font-bold text-white tracking-tight truncate">${esc(sec.title)}</h3>
                    </div>
                    <div class="flex items-center gap-1.5 flex-shrink-0">
                        <button type="button" onclick="copySectionByIndex(${idx})"
                            class="text-xs px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 flex items-center gap-1 transition-colors"
                            title="Copy this section">
                            <i class="fa-regular fa-copy text-[10px]"></i>
                            <span class="text-[11px]">Copy Section</span>
                        </button>
                        <button type="button" onclick="toggleSectionCollapse(${idx})"
                            class="w-7 h-7 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center transition-colors"
                            title="Collapse / Expand">
                            <i id="section-icon-${idx}" class="fa-solid fa-chevron-down text-slate-400 text-xs transition-transform"></i>
                        </button>
                    </div>
                </div>
                <div id="section-body-${idx}" class="prose-dark text-xs sm:text-sm leading-relaxed text-slate-200 overflow-x-auto">
                    ${extraCitationHelper}
                    ${renderedBodyHtml}
                    ${extraBibtexBox}
                </div>
            </div>
        `;
    }).join("");

    const visualsHtml = typeof AskMyNotesVisuals !== "undefined"
        ? AskMyNotesVisuals.renderVisualAnswerGallery(data.visual_assets || [], data.citations || [])
        : "";
    const rawCitationsHtml = typeof AskMyNotesVisuals !== "undefined"
        ? AskMyNotesVisuals.renderCitationPills(data.citations || [])
        : "";
    const evidenceUid = "res-ev-" + Math.random().toString(36).slice(2, 9);
    const citationsHtml = rawCitationsHtml
        ? `
            <div class="mt-4 p-3.5 rounded-xl bg-slate-950/80 border border-slate-800/90">
                <button type="button" onclick="document.getElementById('${evidenceUid}')?.classList.toggle('hidden'); this.querySelector('i.fa-chevron-down')?.classList.toggle('fa-rotate-180')"
                    class="w-full flex items-center justify-between text-xs font-semibold text-indigo-300 hover:text-indigo-200 transition-colors">
                    <span class="flex items-center gap-2">
                        <i class="fa-solid fa-shield-halved text-emerald-400"></i>
                        <span>Grounded Evidence &amp; Extracted Passages (${(data.citations || []).length})</span>
                    </span>
                    <i class="fa-solid fa-chevron-down text-[11px] text-slate-400 transition-transform"></i>
                </button>
                <div id="${evidenceUid}" class="hidden mt-2">
                    ${rawCitationsHtml}
                </div>
            </div>
        `
        : "";

    setAnalysisToolbarState({
        rawContent,
        safeFileBase,
        mode: activeAnalysisMode || mode,
        extractedBibtex,
        isFallback,
    });

    const providerLabel = !isFallback && data.model_provider && data.model_provider !== "evidence_fallback"
        ? `<span class="text-[11px] font-mono text-slate-400">${esc(data.model_provider)}</span>`
        : "";

    outEl.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2 pb-3 mb-4 border-b border-slate-800/80">
            <div class="flex items-center gap-2 flex-wrap">
                ${badge}
                ${providerLabel}
            </div>
        </div>
        ${featureHero}
        ${preamble ? `
            <div class="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 mb-4 flex items-start gap-2.5">
                <i class="fa-solid fa-circle-info text-amber-400 text-sm mt-0.5 flex-shrink-0"></i>
                <div class="leading-relaxed">${esc(preamble.replace(/\*\*/g, ""))}</div>
            </div>
        ` : ""}
        <div id="analysis-sections-container" class="space-y-4">
            ${sectionsHtml}
        </div>
        ${visualsHtml}
        ${citationsHtml}
    `;

    renderMathInContainer(outEl);
    setTimeout(() => {
        triggerResearchMermaid();
    }, 40);
}

function renderExtractedVisualsGallery(visualAssets) {
    const grid = document.getElementById("research-visuals-grid");
    if (!grid) return;
    if (!visualAssets || visualAssets.length === 0) {
        grid.innerHTML = `<div class="col-span-full text-xs text-slate-500 text-center py-10">No visual assets extracted for this paper version.</div>`;
        return;
    }

    grid.innerHTML = visualAssets.map((va) => {
        const key = AskMyNotesVisuals.registerCitation({
            evidence_id: va.id,
            document_id: va.document_id,
            document_version_id: va.document_version_id,
            filename: va.document_filename || activePaperDetail?.document?.original_filename || "Paper",
            page_number: va.page_number,
            slide_number: va.slide_number,
            element_type: va.asset_type,
            source_origin: va.ocr_text ? "ocr" : "native",
            bounding_box: va.bounding_box,
            excerpt: va.ocr_text || va.caption || `Extracted ${va.asset_type}`,
            score: 1.0,
            visual_asset_id: va.id,
            visual_asset_url: va.url,
            citation_tag: va.asset_type.toUpperCase(),
        });
        const loc = va.page_number ? `Page ${va.page_number}` : (va.slide_number ? `Slide ${va.slide_number}` : "Visual");
        return `
            <div onclick="AskMyNotesVisuals.openByKey('${key}')" class="bg-[#0b0f19] border border-slate-800 hover:border-indigo-500/50 rounded-xl overflow-hidden cursor-pointer transition-all group">
                <div class="h-44 bg-slate-950 flex items-center justify-center relative overflow-hidden">
                    <img src="${esc(va.url)}" alt="${esc(va.asset_type)}" loading="lazy" class="max-h-full max-w-full object-contain group-hover:scale-105 transition-transform">
                    <span class="absolute top-2 left-2 text-[9px] font-mono uppercase px-2 py-0.5 rounded-full bg-slate-900/90 text-indigo-300 border border-indigo-500/30">${esc(va.asset_type)}</span>
                    <span class="absolute top-2 right-2 text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-900/90 text-slate-300 border border-slate-700">${esc(loc)}</span>
                </div>
                <div class="p-3 border-t border-slate-800/80">
                    <p class="text-xs font-semibold text-slate-200 truncate">${esc(va.caption || loc)}</p>
                    <p class="text-[11px] text-slate-400 truncate mt-0.5">${esc(va.ocr_text || "Click to inspect image & OCR metadata")}</p>
                </div>
            </div>
        `;
    }).join("");
}

function formatInlineCitationsHtml(html, citations) {
    if (!html || !Array.isArray(citations) || citations.length === 0 || typeof AskMyNotesVisuals === "undefined") {
        return html;
    }
    const tagToKey = new Map();
    citations.forEach((cit, idx) => {
        const key = AskMyNotesVisuals.registerCitation(cit);
        const tag = String(cit.citation_tag || `EV-${idx + 1}`).toUpperCase();
        if (!tagToKey.has(tag)) tagToKey.set(tag, key);
    });
    return String(html).replace(/\[EV-(\d+)\]/gi, (full, num) => {
        const tag = `EV-${num}`;
        const key = tagToKey.get(tag);
        if (!key) return full;
        return `<button type="button" onclick="AskMyNotesVisuals.openByKey('${key}')" class="inline-flex items-center px-1.5 py-0.5 mx-0.5 rounded bg-indigo-500/20 hover:bg-indigo-500/35 text-indigo-300 border border-indigo-500/35 font-mono text-[10px] font-semibold align-baseline cursor-pointer transition-colors" title="Inspect grounded citation [${tag}]">[${tag}]</button>`;
    });
}

function renderQaMarkdownWithMermaid(rawAnswer, citations) {
    const cards = [];
    const textWithPlaceholders = String(rawAnswer || "").replace(
        /```mermaid(?:\s*\r?\n|\s+)([\s\S]+?)\r?\n?```/gi,
        (_, code) => {
            const idx = cards.length;
            cards.push(buildResearchMermaidCardHtml(code, "Interactive Flowchart / Diagram"));
            return `\n\nXAMNQAMERMAID${idx}X\n\n`;
        }
    );
    let html = renderMd(textWithPlaceholders);
    cards.forEach((cardHtml, idx) => {
        const token = `XAMNQAMERMAID${idx}X`;
        html = html.replace(new RegExp(`<p>\\s*${token}\\s*</p>`, "g"), cardHtml).replace(token, cardHtml);
    });
    return formatInlineCitationsHtml(html, citations);
}

function renderQAMessages() {
    const box = document.getElementById("research-qa-messages");
    if (!box) return;
    if (qaMessages.length === 0) {
        box.innerHTML = `<div class="text-xs text-slate-400 text-center py-8">Ask specific questions about the paper's text, tables, scanned pages, or architecture diagrams.</div>`;
        return;
    }

    box.innerHTML = qaMessages.map((m) => {
        if (m.role === "user") {
            return `<div class="flex justify-end"><div class="max-w-xl bg-gradient-to-r from-indigo-500 to-violet-600 text-white px-4 py-2.5 rounded-2xl text-xs sm:text-sm shadow-md">${esc(m.text)}</div></div>`;
        }
        const visualsHtml = AskMyNotesVisuals.renderVisualAnswerGallery(m.visual_assets || [], m.citations || []);
        const citations = Array.isArray(m.citations) ? m.citations : [];
        const isFallbackQa = m.provider === "evidence_fallback" || String(m.answer || "").includes("AI synthesis is currently unavailable");

        let bodyHtml = "";
        if (isFallbackQa && citations.length > 0) {
            const snippetCards = citations.slice(0, 4).map((cit) => {
                const key = AskMyNotesVisuals.registerCitation(cit);
                const loc = AskMyNotesVisuals.formatLocator(cit);
                const cleanedExcerpt = truncateAtBoundary(cleanQaSnippet(cit.excerpt || cit.text || ""), 260);
                return `
                    <div class="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 hover:border-indigo-500/40 transition-colors space-y-2">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-semibold">${esc(loc)}</span>
                            <button type="button" onclick="AskMyNotesVisuals.openByKey('${key}')"
                                class="text-[11px] font-semibold text-indigo-400 hover:text-indigo-300 flex items-center gap-1 transition-colors">
                                <i class="fa-solid fa-magnifying-glass text-[10px]"></i>
                                <span>Inspect</span>
                            </button>
                        </div>
                        <p class="text-xs sm:text-sm text-slate-200 leading-relaxed">${esc(cleanedExcerpt || "Visual or non-text evidence item.")}</p>
                    </div>
                `;
            }).join("");

            bodyHtml = `
                <div class="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-center gap-2">
                    <i class="fa-solid fa-circle-info text-amber-400 flex-shrink-0"></i>
                    <span>AI synthesis is temporarily unavailable — showing grounded excerpts from your paper.</span>
                </div>
                <div class="space-y-2.5">${snippetCards}</div>
            `;
        } else {
            const citationsHtml = AskMyNotesVisuals.renderCitationPills(citations);
            const renderedAnswerHtml = renderQaMarkdownWithMermaid(m.answer, citations);
            bodyHtml = `
                <div class="prose-dark text-xs sm:text-sm leading-relaxed text-slate-200">${renderedAnswerHtml}</div>
                ${citationsHtml}
            `;
        }

        return `
            <div class="bg-[#0b0f19] border border-slate-800 rounded-2xl p-4 space-y-3">
                <div class="flex items-center justify-between text-[11px] font-mono text-slate-400 border-b border-slate-800/80 pb-2">
                    <span class="text-indigo-300 font-bold">Evidence-Grounded Answer</span>
                    <span>Confidence: ${esc(m.confidence || "Low")}</span>
                </div>
                ${bodyHtml}
                ${visualsHtml}
            </div>
        `;
    }).join("");
    box.scrollTop = box.scrollHeight;
    renderMathInContainer(box);
    setTimeout(() => {
        triggerResearchMermaid("#research-qa-messages");
    }, 30);
}

document.getElementById("research-qa-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activePaperDetail) return;
    const input = document.getElementById("research-qa-input");
    const submitBtn = document.getElementById("research-qa-submit");
    const query = (input?.value || "").trim();
    if (!query) return;

    const docId = activePaperDetail.document.id;
    const versionId = getActivePaperVersionId(activePaperDetail);
    const historyPayload = qaMessages.slice(-6).map((m) => ({
        role: m.role,
        text: m.text || m.answer || "",
    }));

    qaMessages.push({ role: "user", text: query });
    input.value = "";
    renderQAMessages();
    if (submitBtn) submitBtn.disabled = true;

    try {
        const res = await axios.post(`/api/research/${docId}/qa`, {
            query,
            document_version_id: versionId,
            conversation: historyPayload,
        });
        const ragData = res.data.rag_result || res.data;
        const assistantMsg = res.data.assistant_message || {};
        qaMessages.push({
            id: assistantMsg.id || null,
            role: "assistant",
            answer: assistantMsg.content || ragData.answer,
            confidence: assistantMsg.confidence || ragData.confidence,
            provider: assistantMsg.is_fallback ? "evidence_fallback" : (ragData.provider || "persisted"),
            citations: assistantMsg.citations_json || ragData.citations || [],
            visual_assets: assistantMsg.visuals_json || ragData.visual_assets || [],
        });
        renderQAMessages();
    } catch (err) {
        qaMessages.push({
            role: "assistant",
            answer: err.response?.data?.message || "Failed to query paper.",
            confidence: "Low",
            citations: [],
            visual_assets: [],
        });
        renderQAMessages();
    } finally {
        if (submitBtn) submitBtn.disabled = false;
    }
});

async function uploadGlobalPaper(file) {
    if (!file || isUploadingPaper) return;
    if (file.size > 26214400) {
        showToast("File exceeds the 25MB size limit.", "error");
        return;
    }
    isUploadingPaper = true;
    const btn = document.getElementById("btn-upload-global-paper");
    const origBtnHtml = btn ? btn.innerHTML : "";
    const formData = new FormData();
    formData.append("researchPaper", file);
    formData.append("display_name", file.name);

    try {
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<i class="fa-solid fa-spinner animate-spin mr-1"></i>Uploading...`;
        }
        showToast(`Uploading & indexing ${file.name}...`, "info");
        const res = await axios.post("/api/research/papers/upload", formData, {
            headers: { "Content-Type": "multipart/form-data" },
        });
        showToast("Research paper uploaded to Global Library!", "success");
        await loadResearchLibrary(res.data.document.id);
    } catch (err) {
        showToast(err.response?.data?.message || "Upload failed. Ensure the backend service is available.", "error");
    } finally {
        isUploadingPaper = false;
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = origBtnHtml;
        }
        const inp = document.getElementById("global-paper-upload-input");
        if (inp) inp.value = "";
    }
}

async function uploadNewPaperVersion(file) {
    if (!file || !activePaperDetail || isUploadingVersion) return;
    if (file.size > 26214400) {
        showToast("File exceeds the 25MB size limit.", "error");
        return;
    }
    isUploadingVersion = true;
    const formData = new FormData();
    formData.append("researchPaper", file);
    try {
        showToast(`Uploading new version of ${activePaperDetail.document.display_name}...`, "info");
        await axios.post(`/api/research/papers/${activePaperDetail.document.id}/versions`, formData, {
            headers: { "Content-Type": "multipart/form-data" },
        });
        showToast("New version uploaded! Historical analyses preserved.", "success");
        await loadResearchLibrary(activePaperDetail.document.id);
    } catch (err) {
        showToast(err.response?.data?.message || "Version upload failed", "error");
    } finally {
        isUploadingVersion = false;
        const inp = document.getElementById("version-paper-upload-input");
        if (inp) inp.value = "";
    }
}

async function retryActivePaper() {
    if (!activePaperDetail) return;
    try {
        showToast("Retrying document processing...", "info");
        await axios.post(`/api/research/papers/${activePaperDetail.document.id}/retry`);
        await selectResearchPaper(activePaperDetail.document.id);
    } catch (err) {
        showToast(err.response?.data?.message || "Retry failed", "error");
    }
}

async function deleteResearchPaper(paperId) {
    if (!confirm("Delete this research paper and its derived resources?")) return;
    try {
        await axios.delete(`/api/research/papers/${paperId}`);
        showToast("Research paper removed", "success");
        if (activePaperDetail?.document?.id === paperId) {
            activePaperDetail = null;
        }
        await loadResearchLibrary();
    } catch (err) {
        showToast(err.response?.data?.message || "Delete failed", "error");
    }
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => loadResearchLibrary());
} else {
    loadResearchLibrary();
}

