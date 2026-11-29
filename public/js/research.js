/**
 * AskMyNotes Global Research Studio Client Controller
 */
let researchPapers = [];
let activePaperDetail = null;
let activeAnalysisMode = "breakdown";
let qaMessages = [];
let pollTimer = null;
let isUploadingPaper = false;
let isUploadingVersion = false;

function esc(val) {
    return typeof AskMyNotesVisuals !== "undefined" ? AskMyNotesVisuals.escapeHtml(val) : String(val || "");
}

function renderMd(mdText) {
    if (!mdText) return "";
    if (typeof marked !== "undefined" && typeof marked.parse === "function") {
        return marked.parse(String(mdText));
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
                                <span class="text-[10px] font-mono text-slate-400">${item.analysis_count} analyses</span>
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

    qaMessages = [];
    renderQAMessages();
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
    if (!markdownText) return [];
    const text = String(markdownText).trim();

    const headingRe = /^#{2,3}\s+(.+)$/gm;
    const matches = [...text.matchAll(headingRe)];

    if (matches.length === 0) {
        return [{
            id: 'section-1',
            title: 'Research Analysis',
            icon: 'fa-book-open text-indigo-400',
            content: text,
        }];
    }

    const sections = [];
    for (let i = 0; i < matches.length; i++) {
        const curMatch = matches[i];
        const rawTitle = curMatch[1].trim();
        const startIdx = curMatch.index + curMatch[0].length;
        const endIdx = (i + 1 < matches.length) ? matches[i + 1].index : text.length;
        const body = text.substring(startIdx, endIdx).trim();

        const low = rawTitle.toLowerCase();
        let icon = 'fa-bookmark text-slate-400';
        if (low.includes('overview')) icon = 'fa-book-open text-indigo-400';
        else if (low.includes('system architecture') || low.includes('architecture') || low.includes('pipeline')) icon = 'fa-diagram-project text-indigo-400';
        else if (low.includes('metadata') || low.includes('title')) icon = 'fa-file-lines text-blue-400';
        else if (low.includes('abstract') || low.includes('executive summary') || low.includes('summary') || low.includes('goal') || low.includes('objective')) icon = 'fa-bullseye text-violet-400';
        else if (low.includes('problem') || low.includes('gap')) icon = 'fa-circle-question text-rose-400';
        else if (low.includes('contribution') || low.includes('novelty')) icon = 'fa-award text-amber-400';
        else if (low.includes('method') || low.includes('workflow') || low.includes('formulation')) icon = 'fa-layer-group text-blue-400';
        else if (low.includes('algorithm') || low.includes('procedure') || low.includes('pseudocode')) icon = 'fa-code text-cyan-400';
        else if (low.includes('experiment') || low.includes('setup') || low.includes('benchmark') || low.includes('training')) icon = 'fa-flask text-purple-400';
        else if (low.includes('result') || low.includes('finding') || low.includes('empirical')) icon = 'fa-chart-line text-emerald-400';
        else if (low.includes('limitation') || low.includes('edge case') || low.includes('failure') || low.includes('vulnerabilit') || low.includes('flaw')) icon = 'fa-triangle-exclamation text-amber-400';
        else if (low.includes('takeaway') || low.includes('recommendation')) icon = 'fa-key text-cyan-400';
        else if (low.includes('bibtex') || low.includes('citation')) icon = 'fa-quote-left text-indigo-400';
        else if (low.includes('strength') || low.includes('soundness')) icon = 'fa-thumbs-up text-emerald-400';
        else if (low.includes('concern') || low.includes('weakness') || low.includes('claim')) icon = 'fa-circle-exclamation text-rose-400';
        else if (low.includes('reproducibility') || low.includes('open science')) icon = 'fa-code-branch text-blue-400';
        else if (low.includes('verdict') || low.includes('chair') || low.includes('decision')) icon = 'fa-gavel text-violet-400';

        sections.push({
            id: `section-${i + 1}`,
            title: rawTitle,
            icon,
            content: body,
        });
    }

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

async function triggerResearchMermaid() {
    if (typeof mermaid === 'undefined') return;
    const targets = document.querySelectorAll('#research-analysis-output .mermaid-target:not([data-rendered="true"])');
    let idCounter = 0;
    for (const el of targets) {
        el.setAttribute('data-rendered', 'true');
        const rawCode = el.getAttribute('data-mermaid-code') || el.innerText;
        let sanitized = typeof sanitizeMermaidCode === 'function' ? sanitizeMermaidCode(rawCode) : rawCode;
        let chartId = 'research-mermaid-' + Date.now() + '-' + (idCounter++);

        const cleanupMermaidArtifacts = (id) => {
            document.querySelectorAll(`[id*="${id}"], .error-icon, [id^="dmermaid"], .mermaid-syntax-error`).forEach(node => {
                if (!el.contains(node)) {
                    try { node.remove(); } catch (_) {}
                }
            });
        };

        const attemptRender = async (code, cid) => {
            if (typeof mermaid.parse === 'function') {
                await mermaid.parse(code);
            }
            const result = await mermaid.render(cid, code);
            const renderedSvg = result && result.svg ? result.svg : '';
            if (!renderedSvg || renderedSvg.includes('Syntax error') || renderedSvg.includes('error-icon')) {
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

    try {
        const res = await axios.post(`/api/research/papers/${activePaperDetail.document.id}/analyses`, {
            analysis_mode: mode,
            force_regenerate: forceRegenerate,
        });
        renderAnalysisResult(res.data);
        // Refresh paper detail silently to update revision dropdown & last_analyzed_at without losing selection
        const refreshed = await axios.get(`/api/research/papers/${activePaperDetail.document.id}`);
        activePaperDetail = refreshed.data;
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

    const isFallback = (data.model_provider === 'evidence_fallback' || data.provider === 'evidence_fallback' || data.model_name === 'evidence_preserving_extraction');

    const badge = isFallback
        ? `<span class="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/30 flex items-center gap-1.5 shadow-sm"><i class="fa-solid fa-triangle-exclamation text-amber-400"></i> Evidence-Preserving Fallback</span>`
        : (data.was_cached
            ? `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">Persisted Revision #${data.revision_number}</span>`
            : `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">Newly Generated Revision #${data.revision_number}</span>`);

    const rawContent = String(data.content || "No content generated.");

    // Extract BibTeX block if present for special actions
    const bibtexMatch = rawContent.match(/```bibtex\s*([\s\S]*?)```/i) || rawContent.match(/(@article\{[\s\S]*?\n\})/i);
    const extractedBibtex = bibtexMatch ? bibtexMatch[1].trim() : "";

    // Parse sections into structured cards
    activeRenderedSections = parseAnalysisSections(rawContent);

    // Render individual section cards
    const sectionsHtml = activeRenderedSections.map((sec, idx) => {
        // Transform any mermaid blocks inside section body
        let bodyContent = sec.content;
        const hasMermaid = /```mermaid[\s\S]*?```/i.test(bodyContent);
        if (hasMermaid) {
            bodyContent = bodyContent.replace(/```mermaid\s*\n([\s\S]+?)\n```/gi, (_, code) => {
                const cleanCode = code.trim();
                const safeAttr = esc(cleanCode);
                return `
                    <div class="mermaid-diagram-card my-3 p-4 bg-[#080c14] border border-indigo-500/30 rounded-xl shadow-lg text-center">
                        <div class="flex items-center justify-between pb-2 mb-2 border-b border-slate-800 text-xs text-indigo-400 font-mono">
                            <span class="flex items-center gap-1.5 font-bold"><i class="fa-solid fa-diagram-project"></i> Architecture Pipeline</span>
                            <button type="button" onclick="navigator.clipboard.writeText(decodeURIComponent('${encodeURIComponent(cleanCode)}')); showToast('Mermaid code copied', 'success')"
                                class="text-slate-400 hover:text-white text-[11px] px-2 py-0.5 rounded hover:bg-slate-800">
                                <i class="fa-regular fa-copy mr-1"></i>Copy Code
                            </button>
                        </div>
                        <div class="mermaid-target text-xs text-slate-200 min-h-[60px] flex items-center justify-center" data-mermaid-code="${safeAttr}">
                            <div class="text-indigo-400/70 text-xs font-mono"><i class="fa-solid fa-circle-notch fa-spin mr-1"></i>Rendering diagram...</div>
                        </div>
                    </div>
                `;
            });
        }

        // Dedicated BibTeX export box if section contains bibtex
        let extraBibtexBox = "";
        if (sec.title.toLowerCase().includes("bibtex") && extractedBibtex) {
            extraBibtexBox = `
                <div class="mt-3 p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-2">
                    <span class="text-xs font-mono text-indigo-300 flex items-center gap-1.5">
                        <i class="fa-solid fa-file-code"></i> Standard BibTeX Entry
                    </span>
                    <div class="flex items-center gap-2">
                        <button type="button" onclick="navigator.clipboard.writeText(decodeURIComponent('${encodeURIComponent(extractedBibtex)}')); showToast('BibTeX copied to clipboard!', 'success')"
                            class="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold flex items-center gap-1 transition-colors">
                            <i class="fa-regular fa-copy"></i> Copy BibTeX
                        </button>
                        <button type="button" onclick="downloadFileBlob(decodeURIComponent('${encodeURIComponent(extractedBibtex)}'), '${safeFileBase}.bib', 'application/x-bibtex')"
                            class="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-semibold flex items-center gap-1 transition-colors">
                            <i class="fa-solid fa-download"></i> Download .bib
                        </button>
                    </div>
                </div>
            `;
        }

        return `
            <div class="bg-[#0b0f19]/90 border border-slate-800 hover:border-slate-700/80 rounded-2xl p-4 sm:p-5 shadow-lg transition-all space-y-3">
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
                    ${renderMd(bodyContent)}
                    ${extraBibtexBox}
                </div>
            </div>
        `;
    }).join("");

    const visualsHtml = typeof AskMyNotesVisuals !== "undefined"
        ? AskMyNotesVisuals.renderVisualAnswerGallery(data.visual_assets || [], data.citations || [])
        : "";
    const citationsHtml = typeof AskMyNotesVisuals !== "undefined"
        ? AskMyNotesVisuals.renderCitationPills(data.citations || [])
        : "";

    // Download buttons
    const downloadBibtexBtn = extractedBibtex
        ? `<button type="button" onclick="downloadFileBlob(decodeURIComponent('${encodeURIComponent(extractedBibtex)}'), '${safeFileBase}.bib', 'application/x-bibtex')"
            class="text-xs px-3 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white border border-indigo-500/30 flex items-center gap-1.5 transition-colors">
            <i class="fa-solid fa-download text-[11px]"></i>
            <span>Download .bib</span>
           </button>`
        : "";

    outEl.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-3 pb-3 mb-4 border-b border-slate-800/80">
            <div class="flex items-center gap-2 flex-wrap">
                ${badge}
                <span class="text-[11px] font-mono text-slate-400">${esc(data.model_provider || "")} ${data.model_name ? `(${esc(data.model_name)})` : ""}</span>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
                <button type="button" onclick="openAnalysisMode(activeAnalysisMode, true)"
                    class="text-xs px-3 py-1.5 rounded-lg ${isFallback ? 'bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold shadow-md shadow-indigo-500/20' : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'} flex items-center gap-1.5 transition-all" title="Force AI regeneration bypassing cache">
                    <i class="fa-solid fa-rotate-right text-[11px]"></i>
                    <span>Regenerate AI Analysis</span>
                </button>
                <button type="button" onclick="navigator.clipboard.writeText(decodeURIComponent('${encodeURIComponent(rawContent)}')); showToast('Full analysis copied to clipboard!', 'success')"
                    class="text-xs px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 transition-colors">
                    <i class="fa-regular fa-copy text-[11px]"></i>
                    <span>Copy Full Analysis</span>
                </button>
                <button type="button" onclick="downloadFileBlob(decodeURIComponent('${encodeURIComponent(rawContent)}'), '${safeFileBase}_${esc(activeAnalysisMode)}.md', 'text/markdown;charset=utf-8')"
                    class="text-xs px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1.5 transition-colors">
                    <i class="fa-solid fa-download text-[11px]"></i>
                    <span>Download Markdown (.md)</span>
                </button>
                ${downloadBibtexBtn}
            </div>
        </div>
        <div id="analysis-sections-container" class="space-y-4">
            ${sectionsHtml}
        </div>
        ${visualsHtml}
        ${citationsHtml}
    `;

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
        const citationsHtml = AskMyNotesVisuals.renderCitationPills(m.citations || []);
        return `
            <div class="bg-[#0b0f19] border border-slate-800 rounded-2xl p-4 space-y-2">
                <div class="flex items-center justify-between text-[11px] font-mono text-slate-400 border-b border-slate-800/80 pb-2">
                    <span class="text-indigo-300 font-bold">Evidence-Grounded Answer</span>
                    <span>Confidence: ${esc(m.confidence || "Low")}</span>
                </div>
                <div class="prose-dark text-xs sm:text-sm leading-relaxed text-slate-200">${renderMd(m.answer)}</div>
                ${visualsHtml}
                ${citationsHtml}
            </div>
        `;
    }).join("");
    box.scrollTop = box.scrollHeight;
}

document.getElementById("research-qa-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!activePaperDetail) return;
    const input = document.getElementById("research-qa-input");
    const submitBtn = document.getElementById("research-qa-submit");
    const query = (input?.value || "").trim();
    if (!query) return;

    qaMessages.push({ role: "user", text: query });
    input.value = "";
    renderQAMessages();
    if (submitBtn) submitBtn.disabled = true;

    try {
        const res = await axios.post(`/api/research/papers/${activePaperDetail.document.id}/ask`, {
            query,
            conversation: qaMessages.slice(0, -1).map((m) => ({
                role: m.role,
                text: m.text || m.answer || "",
            })),
        });
        qaMessages.push({
            role: "assistant",
            answer: res.data.answer,
            confidence: res.data.confidence,
            citations: res.data.citations || [],
            visual_assets: res.data.visual_assets || [],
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

