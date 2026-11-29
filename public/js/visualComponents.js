/**
 * Reusable Evidence-First Citation & Visual Answer Components
 * Shared across Subject Chat Q&A and Global Research Studio.
 */
(function (global) {
    let currentCitation = null;
    const registry = new Map();

    function escapeHtml(text) {
        if (text === null || text === undefined) return "";
        return String(text)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function registerCitation(cit) {
        const key = `${cit.evidence_id || cit.citation_tag || cit.filename}_${Math.random().toString(36).slice(2, 8)}`;
        registry.set(key, cit);
        return key;
    }

    function formatLocator(cit) {
        if (cit.page_number !== null && cit.page_number !== undefined) {
            return `Page ${cit.page_number}`;
        }
        if (cit.slide_number !== null && cit.slide_number !== undefined) {
            return `Slide ${cit.slide_number}`;
        }
        if (cit.chunkIndex) {
            return `Section ${cit.chunkIndex}`;
        }
        return "Not available";
    }

    function formatBoundingBox(bbox) {
        if (!bbox || typeof bbox !== "object") return "Not available";
        if (bbox.x0 !== undefined && bbox.y0 !== undefined && bbox.x1 !== undefined && bbox.y1 !== undefined) {
            return `[${Number(bbox.x0).toFixed(2)}, ${Number(bbox.y0).toFixed(2)}, ${Number(bbox.x1).toFixed(2)}, ${Number(bbox.y1).toFixed(2)}]`;
        }
        return "Not available";
    }

    function renderCitationPills(citations) {
        if (!Array.isArray(citations) || citations.length === 0) return "";
        const pills = citations.map((c) => {
            const key = registerCitation(c);
            const filename = c.filename || c.source || "Document";
            const locator = formatLocator(c);
            const tag = c.citation_tag ? `[${c.citation_tag}] ` : "";
            const origin = c.source_origin ? c.source_origin.toUpperCase() : "";
            const hasVisual = Boolean(c.visual_asset_url);

            return `
                <button type="button"
                    onclick="AskMyNotesVisuals.openByKey('${key}')"
                    class="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-lg bg-[#0b0f19] hover:bg-slate-800 text-slate-200 border border-slate-700/80 hover:border-indigo-500/60 transition-colors group cursor-pointer"
                    title="Inspect grounded evidence excerpt & visual source">
                    <i class="fa-solid ${hasVisual ? 'fa-image text-violet-400' : 'fa-shield-halved text-emerald-400'} text-[10px]"></i>
                    <span class="font-mono text-indigo-300 font-semibold">${escapeHtml(tag)}</span>
                    <span class="truncate max-w-[165px]">${escapeHtml(filename)}</span>
                    <span class="text-slate-400 font-mono text-[10px]">${escapeHtml(locator)}</span>
                    ${origin && origin !== "NATIVE" ? `<span class="text-[9px] px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-mono">${escapeHtml(origin)}</span>` : ""}
                </button>
            `;
        }).join("");

        return `
            <div class="mt-3 pt-3 border-t border-slate-800/80">
                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
                    <i class="fa-solid fa-link text-indigo-400"></i>
                    <span>Evidence-Backed Citations (${citations.length})</span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                    ${pills}
                </div>
            </div>
        `;
    }

    function renderVisualAnswerGallery(visualAssets, citations = []) {
        if (!Array.isArray(visualAssets) || visualAssets.length === 0) return "";

        const cards = visualAssets.map((va) => {
            const linkedCitation = (citations || []).find((c) => c.visual_asset_id === va.id);
            const key = registerCitation(
                linkedCitation || {
                    evidence_id: va.id,
                    document_id: va.document_id,
                    document_version_id: va.document_version_id,
                    filename: va.document_filename || "Document Visual",
                    page_number: va.page_number,
                    slide_number: va.slide_number,
                    element_type: va.asset_type,
                    source_origin: va.ocr_text ? "ocr" : "native",
                    bounding_box: va.bounding_box,
                    excerpt: va.ocr_text || va.caption || `Original ${va.asset_type} extracted from document.`,
                    score: typeof va.score === "number" ? va.score : null,
                    visual_asset_id: va.id,
                    visual_asset_url: va.url,
                    citation_tag: va.asset_type.toUpperCase(),
                }
            );
            const loc = va.page_number
                ? `Page ${va.page_number}`
                : va.slide_number
                    ? `Slide ${va.slide_number}`
                    : "Visual";

            return `
                <div class="bg-[#080c14] border border-slate-800 hover:border-violet-500/50 rounded-xl overflow-hidden shadow-lg transition-all group">
                    <div class="relative bg-slate-950 flex items-center justify-center h-44 overflow-hidden cursor-pointer" onclick="AskMyNotesVisuals.openByKey('${key}')">
                        <img src="${escapeHtml(va.url)}" alt="${escapeHtml(va.caption || va.asset_type)}" loading="lazy" class="max-h-full max-w-full object-contain group-hover:scale-[1.02] transition-transform duration-200" />
                        <span class="absolute top-2 left-2 text-[9px] font-mono uppercase font-bold px-2 py-0.5 rounded-full bg-slate-900/90 text-violet-300 border border-violet-500/40">
                            ${escapeHtml(va.asset_type.replace("_", " "))}
                        </span>
                        <span class="absolute top-2 right-2 text-[10px] font-mono px-2 py-0.5 rounded-full bg-slate-900/90 text-slate-300 border border-slate-700">
                            ${escapeHtml(loc)}
                        </span>
                    </div>
                    <div class="p-2.5 flex items-center justify-between gap-2 border-t border-slate-800/80">
                        <div class="min-w-0">
                            <p class="text-[11px] font-semibold text-slate-200 truncate">${escapeHtml(va.caption || va.document_filename || "Document Figure")}</p>
                            <p class="text-[10px] text-slate-400 truncate">${escapeHtml(va.document_filename || "")}</p>
                        </div>
                        <button type="button" onclick="AskMyNotesVisuals.openByKey('${key}')" class="px-2.5 py-1 rounded-lg bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white text-[10px] font-semibold transition-colors flex-shrink-0">
                            Inspect
                        </button>
                    </div>
                </div>
            `;
        }).join("");

        return `
            <div class="mt-3 p-3 rounded-xl bg-slate-900/60 border border-violet-500/25">
                <div class="flex items-center justify-between mb-2">
                    <span class="text-[10px] font-bold uppercase tracking-wider text-violet-300 font-mono flex items-center gap-1.5">
                        <i class="fa-solid fa-images"></i>
                        <span>Retrieved Document Visuals (${visualAssets.length})</span>
                    </span>
                    <span class="text-[10px] text-slate-400">Original uploaded source visual(s)</span>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    ${cards}
                </div>
            </div>
        `;
    }

    function openInspector(cit) {
        const modal = document.getElementById("citationInspectorModal");
        if (!modal || !cit) return;

        currentCitation = cit;
        const filename = cit.filename || cit.source || "Document";
        const locator = formatLocator(cit);
        const excerpt = cit.excerpt || cit.text || "No excerpt available.";
        const origin = (cit.source_origin || "").trim();
        const originUpper = origin ? origin.toUpperCase() : "";
        const elType = (cit.element_type || "").trim();
        const elOriginLabel = elType
            ? (origin ? `${elType} (${origin.toLowerCase()})` : elType)
            : (origin ? origin.toLowerCase() : "Not available");
        const scoreVal = typeof cit.score === "number" && Number.isFinite(cit.score)
            ? `Rank ${cit.score.toFixed(2)}`
            : "Not available";

        const setEl = (id, text) => {
            const el = document.getElementById(id);
            if (el) el.innerText = text;
        };

        setEl("inspector-doc-title", filename);
        setEl("inspector-chunk-badge", cit.citation_tag || (cit.chunkIndex ? `#${cit.chunkIndex}` : "EV"));
        setEl("inspector-origin-badge", originUpper || "N/A");
        setEl("inspector-page-num", locator);
        setEl("inspector-coords", formatBoundingBox(cit.bounding_box));
        setEl("inspector-rank", elOriginLabel);
        setEl("inspector-score", scoreVal);
        setEl("inspector-quote-text", excerpt);

        const matchBadge = document.getElementById("inspector-match-badge");
        if (matchBadge) {
            matchBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span> ${escapeHtml(cit.validation_status === "verified" ? "Verified Evidence" : "Evidence Grounded")}`;
        }

        const visualSection = document.getElementById("inspector-visual-section");
        const noVisualNote = document.getElementById("inspector-no-visual-note");
        const imgEl = document.getElementById("inspector-visual-img");
        const bboxEl = document.getElementById("inspector-bbox-overlay");
        const openOrigLink = document.getElementById("inspector-open-original-link");
        const noVisDownload = document.getElementById("inspector-no-visual-download");

        const downloadHref = cit.document_id ? `/api/documents/${cit.document_id}/download` : null;

        if (cit.visual_asset_url && imgEl && visualSection) {
            visualSection.classList.remove("hidden");
            if (noVisualNote) noVisualNote.classList.add("hidden");
            imgEl.src = cit.visual_asset_url;

            if (openOrigLink && downloadHref) {
                openOrigLink.href = downloadHref;
                openOrigLink.classList.remove("hidden");
                openOrigLink.classList.add("inline-flex");
            } else if (openOrigLink) {
                openOrigLink.classList.add("hidden");
            }

            if (bboxEl) {
                const b = cit.bounding_box;
                if (b && b.normalized && b.x0 !== undefined && b.y0 !== undefined && b.x1 !== undefined && b.y1 !== undefined) {
                    const leftPct = Math.max(0, Math.min(100, Number(b.x0) * 100));
                    const topPct = Math.max(0, Math.min(100, Number(b.y0) * 100));
                    const widthPct = Math.max(2, Math.min(100 - leftPct, (Number(b.x1) - Number(b.x0)) * 100));
                    const heightPct = Math.max(2, Math.min(100 - topPct, (Number(b.y1) - Number(b.y0)) * 100));
                    // Only draw highlight overlay when box is a sub-region rather than full-page [0,0,1,1]
                    if (widthPct < 98 || heightPct < 98) {
                        bboxEl.style.left = `${leftPct}%`;
                        bboxEl.style.top = `${topPct}%`;
                        bboxEl.style.width = `${widthPct}%`;
                        bboxEl.style.height = `${heightPct}%`;
                        bboxEl.classList.remove("hidden");
                    } else {
                        bboxEl.classList.add("hidden");
                    }
                } else {
                    bboxEl.classList.add("hidden");
                }
            }
        } else {
            if (visualSection) visualSection.classList.add("hidden");
            if (noVisualNote) noVisualNote.classList.remove("hidden");
            if (noVisDownload && downloadHref) {
                noVisDownload.href = downloadHref;
                noVisDownload.classList.remove("hidden");
            } else if (noVisDownload) {
                noVisDownload.classList.add("hidden");
            }
        }

        modal.classList.remove("hidden");
    }

    function openByKey(key) {
        const cit = registry.get(key);
        if (cit) openInspector(cit);
    }

    function closeInspector() {
        const modal = document.getElementById("citationInspectorModal");
        if (modal) modal.classList.add("hidden");
    }

    function copyExcerpt() {
        if (!currentCitation) return;
        const txt = currentCitation.excerpt || currentCitation.text || "";
        if (txt) {
            navigator.clipboard.writeText(txt).then(() => {
                if (typeof global.showToast === "function") {
                    global.showToast("Evidence excerpt copied to clipboard", "success");
                }
            });
        }
    }

    function copyReference() {
        if (!currentCitation) return;
        const ref = `[${currentCitation.filename || currentCitation.source}, ${formatLocator(currentCitation)}]`;
        navigator.clipboard.writeText(ref).then(() => {
            if (typeof global.showToast === "function") {
                global.showToast(`Reference ${ref} copied`, "success");
            }
        });
    }

    function renderExplainableCitationBlock(xaiData, citations) {
        const cits = Array.isArray(citations) ? citations : [];
        if (!xaiData && cits.length === 0) return "";

        const data = xaiData || {
            total_documents: new Set(cits.map(c => c.filename || c.source || "Document")).size,
            total_passages: cits.length,
            confidence_level: "Medium",
            summary_text: `Your answer is supported by ${cits.length} relevant passage${cits.length === 1 ? '' : 's'}.`,
            explanation: "Grounded evidence extracted from your documents substantiates the response.",
            coverage_indicators: [{ topic: "Core Subject Claims", status: "supported" }],
            sources: [],
        };

        const isInsufficient = data.total_documents === 0 || data.total_passages === 0;

        const coveragePills = (data.coverage_indicators || []).map(ind => {
            let badgeCls = "bg-emerald-500/10 text-emerald-400 border-emerald-500/30";
            let icon = "fa-check";
            if (ind.status === "partial") {
                badgeCls = "bg-amber-500/10 text-amber-300 border-amber-500/30";
                icon = "fa-circle-half-stroke";
            } else if (ind.status === "unstated") {
                badgeCls = "bg-rose-500/10 text-rose-300 border-rose-500/30";
                icon = "fa-circle-xmark";
            }
            return `
                <span class="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full border ${badgeCls}">
                    <i class="fa-solid ${icon} text-[9px]"></i>
                    <span>${escapeHtml(ind.topic)}: ${escapeHtml((ind.status || '').toUpperCase())}</span>
                </span>
            `;
        }).join("");

        const sourcesHtml = (data.sources || []).map(src => {
            const statusCls = src.coverage_status === 'supported'
                ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                : 'bg-amber-500/15 text-amber-300 border border-amber-500/30';
            return `
                <div class="flex items-center justify-between p-2 rounded-lg bg-[#080c14] border border-slate-800 text-xs">
                    <div class="flex items-center gap-2 min-w-0">
                        <i class="fa-solid fa-file-lines text-indigo-400 text-xs flex-shrink-0"></i>
                        <span class="font-bold text-slate-200 truncate max-w-[220px]" title="${escapeHtml(src.filename)}">${escapeHtml(src.filename)}</span>
                        <span class="text-slate-400 font-mono text-[11px]">${escapeHtml(src.page_range)}</span>
                    </div>
                    <div class="flex items-center gap-2 flex-shrink-0 font-mono text-[10px]">
                        <span class="text-slate-400">${src.passage_count} passage${src.passage_count === 1 ? '' : 's'}</span>
                        <span class="px-1.5 py-0.2 rounded ${statusCls}">
                            ${escapeHtml(src.coverage_status)}
                        </span>
                    </div>
                </div>
            `;
        }).join("");

        const pillsHtml = renderCitationPills(cits);
        const uniqueId = 'xai-' + Math.random().toString(36).substring(2, 9);

        return `
            <div class="explainable-citation-block my-3 p-3.5 rounded-xl bg-slate-950/90 border border-indigo-500/30 shadow-md space-y-2.5 text-xs text-left">
                <!-- Header Bar -->
                <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                    <div class="flex items-center gap-2">
                        <span class="w-2 h-2 rounded-full ${isInsufficient ? 'bg-rose-400' : 'bg-emerald-400'}"></span>
                        <span class="font-bold text-indigo-300 flex items-center gap-1.5">
                            <i class="fa-solid fa-shield-halved text-[11px]"></i>
                            Evidence & Provenance Summary
                        </span>
                    </div>
                    <div class="flex items-center gap-1.5 flex-wrap">
                        ${coveragePills}
                    </div>
                </div>

                <!-- Summary & Explanation -->
                <div class="space-y-1">
                    <p class="font-semibold text-slate-200">${escapeHtml(data.summary_text)}</p>
                    <p class="text-[11px] text-slate-400 leading-relaxed">${escapeHtml(data.explanation)}</p>
                </div>

                <!-- Grouped Sources -->
                ${sourcesHtml ? `<div class="space-y-1.5 pt-1">${sourcesHtml}</div>` : ""}

                <!-- Detailed Passages Toggle & Inspector Link -->
                ${pillsHtml ? `
                    <div class="pt-2 border-t border-slate-800/80">
                        <button type="button" onclick="document.getElementById('${uniqueId}-details')?.classList.toggle('hidden'); this.querySelector('i')?.classList.toggle('fa-rotate-180')"
                            class="text-[11px] font-semibold text-indigo-400 hover:text-indigo-300 flex items-center gap-1 transition-colors">
                            <i class="fa-solid fa-chevron-down text-[10px] transition-transform"></i>
                            <span>View Supporting Evidence & Citations (${cits.length})</span>
                        </button>
                        <div id="${uniqueId}-details" class="hidden mt-2.5 flex flex-wrap gap-2 pt-1">
                            ${pillsHtml}
                        </div>
                    </div>
                ` : ""}
            </div>
        `;
    }

    function openDiagramInspector(sourceElOrSvg) {
        if (!sourceElOrSvg) return;
        let svg = null;
        let rawCode = "";

        if (sourceElOrSvg.tagName && sourceElOrSvg.tagName.toLowerCase() === "svg") {
            svg = sourceElOrSvg;
            const parentTarget = svg.closest(".mermaid-target") || svg.closest(".mermaid-diagram-card");
            rawCode = parentTarget?.getAttribute("data-mermaid-code") || "";
        } else if (sourceElOrSvg instanceof HTMLElement) {
            svg = sourceElOrSvg.querySelector("svg");
            rawCode = sourceElOrSvg.getAttribute("data-mermaid-code") ||
                sourceElOrSvg.querySelector(".mermaid-target")?.getAttribute("data-mermaid-code") ||
                sourceElOrSvg.querySelector(".mermaid-raw-source")?.textContent ||
                "";
        }

        if (!svg) {
            if (typeof global.showToast === "function") global.showToast("Diagram graphic is not ready to inspect.", "info");
            return;
        }

        const modal = ensureDiagramInspectorModal();
        const canvas = document.getElementById("dia-canvas");
        if (!canvas) return;

        canvas.innerHTML = "";
        const clone = svg.cloneNode(true);
        clone.removeAttribute("style");
        clone.style.display = "block";
        clone.style.pointerEvents = "auto";
        canvas.appendChild(clone);

        diaSvgEl = clone;
        diaRawCode = rawCode;

        modal.classList.remove("hidden");
        // Center and fit nicely initially
        setTimeout(() => {
            diaFitToScreen();
        }, 30);
    }

    function closeDiagramInspector() {
        const modal = document.getElementById("diagramInspectorModal");
        if (modal) modal.classList.add("hidden");
    }

    global.AskMyNotesVisuals = {
        escapeHtml,
        registerCitation,
        renderCitationPills,
        renderExplainableCitationBlock,
        renderVisualAnswerGallery,
        openInspector,
        openByKey,
        closeInspector,
        copyExcerpt,
        copyReference,
        formatLocator,
        openDiagramInspector,
        closeDiagramInspector,
        diaResetZoom,
        diaFitToScreen,
    };
})(window);

