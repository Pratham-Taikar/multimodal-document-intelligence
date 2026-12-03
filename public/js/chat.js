// ========================================================
// AskMyNotes - Modern AI Academic Studio Client Script
// ========================================================

const subjectId = document.body.dataset.subjectId;
const chatBox = document.getElementById("chat-box");
const chatInput = document.getElementById("chat-input");
const chatForm = document.getElementById("chat-form");
const sendBtn = document.getElementById("sendBtn");

let messages = JSON.parse(localStorage.getItem("AskMyNotes_chat_" + subjectId)) || [];
let isProcessing = false;
let speakingMessageIdx = null;
let ttsGeneration = 0;
const pendingFeedbackIdx = new Set();

// Voice Recognition & Synthesis
let isRecording = false;
let recognition = null;
let currentUtterance = null;

if ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window) {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    recognition = new SpeechRecognition();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = 'en-US';

    recognition.onresult = (event) => {
        const transcript = event.results[0][0].transcript;
        if (chatInput) {
            chatInput.value = transcript;
            showToast("Voice captured: " + transcript, "info");
            setTimeout(() => {
                if (chatInput.value.trim()) {
                    chatForm.dispatchEvent(new Event('submit'));
                }
            }, 400);
        }
    };

    recognition.onerror = () => {
        showToast("Could not recognize voice clearly. Please try again.", "error");
        stopVoiceRecording();
    };

    recognition.onend = () => {
        stopVoiceRecording();
    };
}

function startVoiceRecording() {
    if (!recognition) {
        showToast("Voice input is not supported in this browser. Please use Chrome.", "error");
        return;
    }
    if (isRecording) {
        stopVoiceRecording();
        return;
    }
    try {
        recognition.start();
        isRecording = true;
        const btn = document.getElementById("voiceBtn");
        if (btn) {
            btn.innerHTML = `<i class="fa-solid fa-stop text-red-400"></i>`;
            btn.classList.add("recording-pulse", "bg-red-950/60");
        }
        showToast("Listening... Speak your question now", "info");
    } catch (e) {
        showToast("Voice input initialization failed", "error");
    }
}

function stopVoiceRecording() {
    if (recognition && isRecording) {
        try { recognition.stop(); } catch (e) {}
    }
    isRecording = false;
    const btn = document.getElementById("voiceBtn");
    if (btn) {
        btn.innerHTML = `<i class="fa-solid fa-microphone text-sm"></i>`;
        btn.classList.remove("recording-pulse", "bg-red-950/60");
    }
}

function prepareSpeechText(text) {
    if (!text) return '';
    return String(text)
        .replace(/```mermaid[\s\S]*?```/gi, ' Diagram omitted from audio. ')
        .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
        .replace(/\[EV-\d+\]/gi, '')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/[#*_`~|>]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function updateAudioButtonsUI() {
    document.querySelectorAll('[data-action="toggle-audio"]').forEach(btn => {
        const idx = Number(btn.getAttribute('data-idx'));
        const active = speakingMessageIdx === idx;
        btn.title = active ? 'Stop Reading' : 'Read Aloud';
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        btn.innerHTML = `<i class="fa-solid ${active ? 'fa-circle-stop text-rose-400' : 'fa-volume-high'}"></i>`;
        btn.classList.toggle('bg-rose-500/15', active);
        btn.classList.toggle('text-rose-300', active);
    });
}

function speakAnswer(text, idx) {
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
        speakingMessageIdx = null;
        updateAudioButtonsUI();
        showToast("Text-to-speech is not supported in this browser.", "error");
        return;
    }
    const cleanText = prepareSpeechText(text);
    if (!cleanText) {
        speakingMessageIdx = null;
        updateAudioButtonsUI();
        showToast("Nothing readable in this answer.", "info");
        return;
    }

    try {
        const myGen = ++ttsGeneration;
        window.speechSynthesis.cancel();

        const utter = new SpeechSynthesisUtterance(cleanText);
        utter.rate = 1.05;
        currentUtterance = utter;

        utter.onend = () => {
            if (myGen !== ttsGeneration) return;
            speakingMessageIdx = null;
            currentUtterance = null;
            updateAudioButtonsUI();
        };
        utter.onerror = (evt) => {
            if (myGen !== ttsGeneration) return;
            if (evt && (evt.error === 'interrupted' || evt.error === 'canceled')) return;
            speakingMessageIdx = null;
            currentUtterance = null;
            updateAudioButtonsUI();
            showToast("Unable to play audio for this answer.", "error");
        };

        speakingMessageIdx = idx;
        updateAudioButtonsUI();
        window.speechSynthesis.speak(utter);
    } catch (e) {
        console.warn("TTS failed:", e);
        speakingMessageIdx = null;
        currentUtterance = null;
        updateAudioButtonsUI();
        showToast("Unable to start text-to-speech.", "error");
    }
}

function stopSpeaking(silent = false) {
    const wasSpeaking = speakingMessageIdx !== null;
    ttsGeneration++;
    if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
    }
    speakingMessageIdx = null;
    currentUtterance = null;
    updateAudioButtonsUI();
    if (wasSpeaking && !silent) {
        showToast("Audio stopped", "info");
    }
}

// ---------------- Toast Notifications (Modern Dark Theme) ----------------
function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    const bg = type === 'success' ? 'bg-slate-900 border border-emerald-500/40 text-emerald-300' : 
               type === 'error' ? 'bg-slate-900 border border-red-500/40 text-red-300' : 
               'bg-slate-900 border border-indigo-500/40 text-indigo-300';
    const icon = type === 'success' ? 'fa-circle-check text-emerald-400' : 
                 type === 'error' ? 'fa-triangle-exclamation text-red-400' : 
                 'fa-circle-info text-indigo-400';
                 
    toast.className = `${bg} px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-3 text-xs font-semibold backdrop-blur-md animate-in slide-in-from-bottom duration-200 z-50`;
    toast.innerHTML = `<i class="fa-solid ${icon} text-sm"></i><span>${message}</span>`;
    container.appendChild(toast);
    setTimeout(() => {
        toast.classList.add('opacity-0', 'transition-opacity', 'duration-300');
        setTimeout(() => toast.remove(), 300);
    }, 3200);
}

// ---------------- Universal Studio Module Caching ----------------
const studioCache = {
    get(module, key) {
        try {
            const raw = localStorage.getItem(`AskMyNotes_${module}_${subjectId}`);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return key ? parsed[key] : parsed;
        } catch (e) {
            return null;
        }
    },
    set(module, key, value) {
        try {
            const raw = localStorage.getItem(`AskMyNotes_${module}_${subjectId}`);
            const parsed = raw ? JSON.parse(raw) : {};
            if (key) {
                parsed[key] = value;
            } else {
                Object.assign(parsed, value);
            }
            localStorage.setItem(`AskMyNotes_${module}_${subjectId}`, JSON.stringify(parsed));
        } catch (e) {}
    },
    clear(module) {
        try {
            if (module) {
                localStorage.removeItem(`AskMyNotes_${module}_${subjectId}`);
            } else {
                ['summary', 'research', 'flashcards', 'quiz', 'short_answers'].forEach(m => {
                    localStorage.removeItem(`AskMyNotes_${m}_${subjectId}`);
                });
            }
        } catch (e) {}
    }
};

// ---------------- Studio Tab Switching (Modern Dark Tech Theme) ----------------
function switchTab(tabName) {
    const tabs = ['chat', 'summary', 'flashcards', 'quiz', 'questions', 'research'];
    tabs.forEach(t => {
        const btn = document.getElementById(`tab-btn-${t}`);
        const content = document.getElementById(`tab-content-${t}`);
        if (btn && content) {
            if (t === tabName) {
                btn.className = 'studio-tab-btn active px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 bg-gradient-to-r from-indigo-500 to-violet-600 text-white shadow-md shadow-indigo-500/20';
                content.classList.remove('hidden');
            } else {
                btn.className = 'studio-tab-btn px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white hover:bg-slate-800/60 transition-all flex items-center gap-1.5';
                content.classList.add('hidden');
            }
        }
    });

    if (tabName === 'chat' && chatInput) {
        setTimeout(() => chatInput.focus(), 50);
    }
    if (tabName === 'summary') {
        restoreSummaryTab();
    }
    if (tabName === 'flashcards') {
        restoreFlashcardsTab();
    }
    if (tabName === 'quiz') {
        restoreQuizTab();
    }
    if (tabName === 'questions') {
        restoreQuestionsTab();
    }
    if (tabName === 'research') {
        loadResearchPaperInfo();
        restoreResearchTab();
    }
}

function toggleDocSidebar(forceState) {
    const sidebar = document.getElementById("doc-sidebar-pane");
    const backdrop = document.getElementById("sidebar-backdrop");
    const toggleIcon = document.getElementById("sidebar-toggle-icon");
    if (!sidebar) return;

    const isDesktop = window.innerWidth >= 1024;

    if (isDesktop) {
        // Desktop collapse toggle
        if (typeof forceState === 'boolean') {
            if (forceState) {
                sidebar.classList.remove("desktop-collapsed");
            } else {
                sidebar.classList.add("desktop-collapsed");
            }
        } else {
            sidebar.classList.toggle("desktop-collapsed");
        }
        const isCollapsed = sidebar.classList.contains("desktop-collapsed");
        try {
            localStorage.setItem("AskMyNotes_sidebar_collapsed", isCollapsed ? "true" : "false");
        } catch (e) {}

        if (toggleIcon) {
            toggleIcon.className = isCollapsed 
                ? "fa-solid fa-angles-right text-indigo-400 group-hover:text-indigo-300 transition-transform" 
                : "fa-solid fa-table-columns text-indigo-400 group-hover:text-indigo-300 transition-transform";
        }
    } else {
        // Mobile off-canvas drawer toggle
        const shouldOpen = typeof forceState === 'boolean' ? forceState : !sidebar.classList.contains("mobile-open");
        if (shouldOpen) {
            sidebar.classList.add("mobile-open");
            if (backdrop) {
                backdrop.classList.remove("hidden-backdrop");
                backdrop.classList.add("visible-backdrop");
            }
            document.body.style.overflow = "hidden";
        } else {
            sidebar.classList.remove("mobile-open");
            if (backdrop) {
                backdrop.classList.remove("visible-backdrop");
                backdrop.classList.add("hidden-backdrop");
            }
            document.body.style.overflow = "";
        }
    }
}

// ---------------- Document Management ----------------
async function loadDocuments() {
    const list = document.getElementById("sidebar-doc-list");
    const counter = document.getElementById("doc-counter");
    const headerCount = document.getElementById("sidebar-header-count");
    if (!list) return;

    try {
        const res = await axios.get(`/documents/list/${subjectId}`);
        const files = res.data.files || [];
        if (counter) counter.innerText = `${files.length} document(s) uploaded`;
        if (headerCount) headerCount.innerText = `${files.length} File${files.length === 1 ? '' : 's'} Active`;

        syncSummaryDocumentSelector(files);

        if (files.length === 0) {
            list.innerHTML = `
                <div class="text-center py-6 text-slate-500 text-xs italic">
                    No notes uploaded yet.<br>Upload PDF, DOCX, or PPTX above.
                </div>
            `;
            return;
        }

        list.innerHTML = files.map(file => {
            const ext = (file.name || '').split('.').pop().toLowerCase();
            let icon = 'fa-file-lines text-slate-400';
            if (ext === 'pdf') icon = 'fa-file-pdf text-rose-500';
            else if (ext === 'docx' || ext === 'doc') icon = 'fa-file-word text-blue-500';
            else if (ext === 'pptx' || ext === 'ppt') icon = 'fa-file-powerpoint text-amber-500';
            else if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) icon = 'fa-file-image text-emerald-400';

            const dateStr = file.uploadedAt ? new Date(file.uploadedAt).toLocaleDateString() : 'Active';

            return `
                <div class="p-2.5 bg-[#0b0f19]/80 hover:bg-slate-800/80 border border-slate-800 rounded-xl flex items-center justify-between gap-2 group transition-colors">
                    <div class="flex items-center gap-2.5 min-w-0">
                        <i class="fa-solid ${icon} text-base flex-shrink-0"></i>
                        <div class="min-w-0">
                            <p class="text-xs font-semibold text-slate-200 truncate" title="${file.name}">${file.name}</p>
                            <p class="text-[10px] text-slate-500">${dateStr}</p>
                        </div>
                    </div>
                    <button onclick="deleteDoc('${file.filename || file.name}')" class="text-slate-500 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity p-1" title="Delete">
                        <i class="fa-solid fa-trash-can text-xs"></i>
                    </button>
                </div>
            `;
        }).join('');
    } catch (e) {
        console.error("Failed to load documents:", e);
    }
}

async function deleteDoc(filename) {
    if (!confirm("Are you sure you want to delete this document?")) return;
    try {
        await axios.delete(`/documents/delete/${subjectId}/${encodeURIComponent(filename)}`);
        showToast("Document deleted", "success");
        studioCache.clear('summary');
        studioCache.clear('flashcards');
        studioCache.clear('quiz');
        studioCache.clear('short_answers');
        loadDocuments();
    } catch (e) {
        showToast("Failed to delete document", "error");
    }
}

async function uploadFileList(files) {
    if (!files || !files.length) return;
    const formData = new FormData();
    for (let f of files) formData.append("documents", f);

    try {
        showToast("Processing notes...", "info");
        await axios.post(`/documents/upload/${subjectId}`, formData, {
            headers: { "Content-Type": "multipart/form-data" }
        });
        showToast("Documents uploaded successfully!", "success");
        studioCache.clear('summary');
        studioCache.clear('flashcards');
        studioCache.clear('quiz');
        studioCache.clear('short_answers');
        studioCache.clear('research');
        loadDocuments();
    } catch (err) {
        showToast(err.response?.data?.message || "Upload failed. Please upload PDF, DOCX, or PPTX.", "error");
    }
}

// Drag & Drop
const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("sidebar-doc-upload");

if (dropzone && fileInput) {
    dropzone.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
        uploadFileList(fileInput.files);
        fileInput.value = "";
    });

    ['dragenter', 'dragover'].forEach(name => {
        dropzone.addEventListener(name, (e) => {
            e.preventDefault();
            dropzone.classList.add("border-indigo-500", "bg-indigo-500/10");
        });
    });

    ['dragleave', 'drop'].forEach(name => {
        dropzone.addEventListener(name, (e) => {
            e.preventDefault();
            dropzone.classList.remove("border-indigo-500", "bg-indigo-500/10");
        });
    });

    dropzone.addEventListener("drop", (e) => {
        uploadFileList(e.dataTransfer.files);
    });
}

// ---------------- Chat Rendering (Modern Dark Tech Theme) ----------------
function renderMessages() {
    if (!chatBox) return;

    if (messages.length === 0) {
        chatBox.innerHTML = `
            <div class="max-w-2xl mx-auto my-6 bg-slate-900/80 border border-slate-800 rounded-2xl p-6 sm:p-8 shadow-xl text-center backdrop-blur-md">
                <div class="w-14 h-14 rounded-2xl bg-gradient-to-tr from-indigo-500 to-violet-600 text-white flex items-center justify-center text-2xl mx-auto mb-4 shadow-lg shadow-indigo-500/30">
                    <i class="fa-solid fa-graduation-cap"></i>
                </div>
                <div class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 text-xs font-semibold border border-emerald-500/20 mb-3">
                    <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                    <span>Strict Grounded Intelligence</span>
                </div>
                <h3 class="text-xl sm:text-2xl font-extrabold text-white tracking-tight">Ask Anything From Your Notes</h3>
                <p class="text-xs sm:text-sm text-slate-400 max-w-md mx-auto mt-2 mb-6 leading-relaxed">
                    Ask questions, clarify difficult concepts, or generate revision summaries. Every response is verified and cited directly against your uploaded files.
                </p>

                <!-- 4 Quick Starter Prompt Cards -->
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-left">
                    <div onclick="quickPrompt('Summarize the primary concepts across these notes in bullet points')" class="group p-3.5 rounded-xl border border-slate-800 hover:border-indigo-500/50 bg-[#0b0f19]/70 hover:bg-slate-800/80 cursor-pointer transition-all">
                        <div class="flex items-center gap-2 mb-1">
                            <span class="w-6 h-6 rounded-md bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-xs group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                                <i class="fa-solid fa-wand-magic-sparkles"></i>
                            </span>
                            <h4 class="text-xs font-bold text-white group-hover:text-indigo-300 transition-colors">Summarize Main Concepts</h4>
                        </div>
                        <p class="text-[11px] text-slate-400 line-clamp-2">Get high-yield bullet points summarizing the core themes and principles.</p>
                    </div>

                    <div onclick="quickPrompt('What are the key terms, definitions, and formulas discussed?')" class="group p-3.5 rounded-xl border border-slate-800 hover:border-indigo-500/50 bg-[#0b0f19]/70 hover:bg-slate-800/80 cursor-pointer transition-all">
                        <div class="flex items-center gap-2 mb-1">
                            <span class="w-6 h-6 rounded-md bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-xs group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                                <i class="fa-solid fa-book-bookmark"></i>
                            </span>
                            <h4 class="text-xs font-bold text-white group-hover:text-indigo-300 transition-colors">Key Definitions & Formulas</h4>
                        </div>
                        <p class="text-[11px] text-slate-400 line-clamp-2">Extract critical definitions, mathematical rules, and nomenclature.</p>
                    </div>

                    <div onclick="quickPrompt('Explain the core mechanisms step-by-step with practical examples')" class="group p-3.5 rounded-xl border border-slate-800 hover:border-indigo-500/50 bg-[#0b0f19]/70 hover:bg-slate-800/80 cursor-pointer transition-all">
                        <div class="flex items-center gap-2 mb-1">
                            <span class="w-6 h-6 rounded-md bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-xs group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                                <i class="fa-solid fa-gears"></i>
                            </span>
                            <h4 class="text-xs font-bold text-white group-hover:text-indigo-300 transition-colors">Explain Mechanisms</h4>
                        </div>
                        <p class="text-[11px] text-slate-400 line-clamp-2">Break down complex processes into simple, intuitive sequential steps.</p>
                    </div>

                    <div onclick="quickPrompt('Generate 3 exam-style conceptual practice questions with hints')" class="group p-3.5 rounded-xl border border-slate-800 hover:border-indigo-500/50 bg-[#0b0f19]/70 hover:bg-slate-800/80 cursor-pointer transition-all">
                        <div class="flex items-center gap-2 mb-1">
                            <span class="w-6 h-6 rounded-md bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-xs group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                                <i class="fa-solid fa-circle-question"></i>
                            </span>
                            <h4 class="text-xs font-bold text-white group-hover:text-indigo-300 transition-colors">Self-Test Drill</h4>
                        </div>
                        <p class="text-[11px] text-slate-400 line-clamp-2">Challenge your understanding with grounded exam-style test questions.</p>
                    </div>
                </div>
            </div>
        `;
        return;
    }

    chatBox.innerHTML = messages.map((msg, idx) => {
        // User Message
        if (msg.role === 'user') {
            const timeStr = msg.timestamp ? formatTime(msg.timestamp) : '';
            return `
                <div class="flex justify-end gap-3 items-end mb-4 group">
                    <div class="max-w-2xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white rounded-2xl rounded-tr-xs px-4 sm:px-5 py-3 text-sm shadow-lg shadow-indigo-500/15 border border-indigo-500/30">
                        <p class="leading-relaxed whitespace-pre-wrap">${escapeHtml(msg.text)}</p>
                        ${timeStr ? `<div class="text-[10px] text-indigo-200 text-right mt-1 font-mono">${timeStr}</div>` : ''}
                    </div>
                    <div class="w-8 h-8 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 flex items-center justify-center text-xs font-bold flex-shrink-0 shadow-sm" title="You">
                        <i class="fa-solid fa-user text-xs"></i>
                    </div>
                </div>
            `;
        }

        // Assistant Thinking / Streaming State
        if (msg.thinking) {
            return `
                <div class="flex items-start gap-3 mb-4">
                    <div class="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-500 to-violet-600 text-white flex items-center justify-center text-xs font-bold flex-shrink-0 shadow-md shadow-indigo-500/20 animate-pulse">
                        <i class="fa-solid fa-brain"></i>
                    </div>
                    <div class="flex-1 bg-slate-900/90 border border-slate-800 rounded-2xl rounded-tl-xs p-5 shadow-xl max-w-2xl backdrop-blur-md">
                        <div class="flex items-center gap-2 mb-2">
                            <span class="text-xs font-bold text-white">AskMyNotes AI</span>
                            <span class="text-[10px] font-semibold text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded-full border border-indigo-500/20 font-mono">
                                Synthesizing...
                            </span>
                        </div>
                        <div class="flex items-center gap-2 py-2">
                            <span class="w-2 h-2 rounded-full bg-indigo-400 chat-dot-1"></span>
                            <span class="w-2 h-2 rounded-full bg-indigo-400 chat-dot-2"></span>
                            <span class="w-2 h-2 rounded-full bg-indigo-400 chat-dot-3"></span>
                            <span class="text-xs text-slate-400 ml-2 font-medium" id="thinking-status-text">
                                Cross-referencing source notes & formulating answer...
                            </span>
                        </div>
                    </div>
                </div>
            `;
        }

        // Standard Assistant Message in Dark Tech Theme
        const confidence = msg.confidence || 'Medium';
        let confBadge = 'bg-indigo-500/10 text-indigo-400 border-indigo-500/20';
        if (confidence === 'High') confBadge = 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20';
        if (confidence === 'Low') confBadge = 'bg-rose-500/10 text-rose-400 border-rose-500/20';

        const isSpeaking = speakingMessageIdx === idx;

        const visualGalleryHtml = (typeof AskMyNotesVisuals !== 'undefined' && msg.visual_assets && msg.visual_assets.length > 0)
            ? AskMyNotesVisuals.renderVisualAnswerGallery(msg.visual_assets, msg.citations || [])
            : '';

        const xaiHtml = (typeof AskMyNotesVisuals !== 'undefined' && typeof AskMyNotesVisuals.renderExplainableCitationBlock === 'function')
            ? AskMyNotesVisuals.renderExplainableCitationBlock(msg.explainable_citation, msg.citations || [])
            : '';

        const citationsHtml = (typeof AskMyNotesVisuals !== 'undefined' && msg.citations && msg.citations.length > 0)
            ? AskMyNotesVisuals.renderCitationPills(msg.citations)
            : '';

        const evidenceHtml = (msg.evidence && msg.evidence.length > 0) ? `
            <div class="mt-3">
                <button onclick="toggleEvidence(${idx})" class="text-[11px] font-semibold text-indigo-400 hover:text-indigo-300 hover:underline flex items-center gap-1.5 transition-colors">
                    <i class="fa-solid fa-chevron-down text-[10px] transition-transform duration-200" id="ev-icon-${idx}"></i>
                    <span>View Grounded Excerpts (${msg.evidence.length} source item${msg.evidence.length === 1 ? '' : 's'})</span>
                </button>
                <div id="ev-box-${idx}" class="hidden mt-2.5 space-y-2">
                    ${msg.evidence.map((ev, i) => {
                        const loc = ev.page_number ? `Page ${ev.page_number}` : (ev.slide_number ? `Slide ${ev.slide_number}` : (ev.chunk ? `Section ${ev.chunk}` : 'Document'));
                        const originBadge = ev.source_origin ? `<span class="text-[9px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 border border-slate-700">${escapeHtml(ev.source_origin)}</span>` : '';
                        return `
                        <div class="bg-[#0b0f19]/90 border-l-2 border-indigo-500 p-3 rounded-r-xl text-xs text-slate-300 leading-relaxed shadow-sm hover:bg-slate-900 transition-colors cursor-pointer group" onclick="openEvidenceItem(${idx}, ${i})">
                            <div class="flex items-center justify-between font-bold text-[10px] uppercase text-indigo-400 mb-1 font-mono gap-2">
                                <span class="flex items-center gap-1.5 truncate">
                                    <i class="fa-solid fa-crosshairs text-[10px] text-slate-500 group-hover:text-indigo-400"></i>
                                    <span class="truncate">${escapeHtml(ev.source || ev.filename || 'Document')}</span>
                                    ${originBadge}
                                </span>
                                <span class="text-slate-400 group-hover:text-indigo-300 font-mono text-[10px] flex-shrink-0">${escapeHtml(loc)} &bull; Inspect &rarr;</span>
                            </div>
                            <blockquote class="italic text-slate-400 group-hover:text-slate-300">"${escapeHtml(ev.text || ev.excerpt || '')}"</blockquote>
                        </div>`;
                    }).join('')}
                </div>
            </div>
        ` : '';

        return `
            <div class="flex items-start gap-3 mb-5">
                <div class="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-500 to-violet-600 text-white flex items-center justify-center text-xs font-bold flex-shrink-0 shadow-md shadow-indigo-500/20">
                    <i class="fa-solid fa-brain"></i>
                </div>
                <div class="flex-1 bg-slate-900/90 border border-slate-800/80 hover:border-slate-700/80 rounded-2xl rounded-tl-xs p-5 sm:p-6 shadow-xl max-w-3xl backdrop-blur-md transition-all">
                    <!-- Message Header Bar -->
                    <div class="flex items-center justify-between pb-2 mb-3 border-b border-slate-800">
                        <div class="flex items-center gap-2">
                            <span class="text-xs font-bold text-white">AskMyNotes AI</span>
                            <span class="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border ${confBadge} font-mono">
                                <span>Confidence: ${confidence}</span>
                            </span>
                            ${msg.insufficient_evidence ? `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/30">Insufficient Evidence</span>` : ''}
                        </div>

                        <!-- Action Toolbar -->
                        <div class="flex items-center gap-1">
                            <button type="button" data-action="toggle-audio" data-idx="${idx}" id="audio-btn-${idx}" class="text-slate-400 hover:text-white hover:bg-slate-800 p-1.5 rounded-lg text-xs transition-colors ${isSpeaking ? 'bg-rose-500/15 text-rose-300' : ''}" title="${isSpeaking ? 'Stop Reading' : 'Read Aloud'}" aria-pressed="${isSpeaking ? 'true' : 'false'}">
                                <i class="fa-solid ${isSpeaking ? 'fa-circle-stop text-rose-400' : 'fa-volume-high'}"></i>
                            </button>
                            <button type="button" data-action="copy-answer" data-idx="${idx}" class="text-slate-400 hover:text-white hover:bg-slate-800 p-1.5 rounded-lg text-xs transition-colors" title="Copy Answer">
                                <i class="fa-regular fa-copy"></i>
                            </button>
                            <button type="button" data-action="vote-feedback" data-idx="${idx}" data-vote="up" id="feedback-up-${idx}" class="p-1.5 rounded-lg text-xs transition-colors ${msg.feedbackVote === 'up' ? 'text-emerald-400 bg-emerald-500/15' : 'text-slate-400 hover:text-white hover:bg-slate-800'}" title="Helpful Answer" aria-pressed="${msg.feedbackVote === 'up' ? 'true' : 'false'}">
                                <i class="${msg.feedbackVote === 'up' ? 'fa-solid' : 'fa-regular'} fa-thumbs-up"></i>
                            </button>
                            <button type="button" data-action="vote-feedback" data-idx="${idx}" data-vote="down" id="feedback-down-${idx}" class="p-1.5 rounded-lg text-xs transition-colors ${msg.feedbackVote === 'down' ? 'text-rose-400 bg-rose-500/15' : 'text-slate-400 hover:text-white hover:bg-slate-800'}" title="Needs Improvement" aria-pressed="${msg.feedbackVote === 'down' ? 'true' : 'false'}">
                                <i class="${msg.feedbackVote === 'down' ? 'fa-solid' : 'fa-regular'} fa-thumbs-down"></i>
                            </button>
                        </div>
                    </div>

                    <!-- Answer Markdown Content -->
                    <div class="prose-dark text-sm leading-relaxed">
                        ${renderMarkdown(msg.answer)}
                    </div>

                    ${visualGalleryHtml}
                    ${xaiHtml ? xaiHtml : (citationsHtml + evidenceHtml)}
                </div>
            </div>
        `;
    }).join('');

    renderChatMathInContainer(typeof chatBox !== 'undefined' ? chatBox : document.getElementById('chat-box'));
    setTimeout(() => {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
        triggerMermaid();
    }, 40);
}

function decodeHtml(html) {
    if (!html) return '';
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
        try {
            const txt = document.createElement("textarea");
            txt.innerHTML = html;
            return txt.value;
        } catch (_) { }
    }
    return String(html)
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&#x27;/gi, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

function sanitizeMermaidCode(raw) {
    if (!raw) return 'flowchart TD\n  Start["Start"] --> Finish["End"]';
    let code = decodeHtml(raw).trim();

    // Strip markdown code fences if wrapped
    code = code.replace(/^```(?:mermaid)?\s*/i, '').replace(/```\s*$/i, '').trim();

    const cleanLabelContent = (txt) => {
        let s = (txt || '').trim();
        if ((s.startsWith("'") && s.endsWith("'") && s.length >= 2) || (s.startsWith('"') && s.endsWith('"') && s.length >= 2)) {
            s = s.slice(1, -1).trim();
        }
        s = s.replace(/"/g, "'");
        s = s.replace(/[\r\n]+/g, ' ');
        // Balance unmatched parentheses inside node labels (e.g. "Variable Length)" -> "Variable Length")
        // Preserve enumeration markers like "Option A)", "1)", "Step 2)"
        const openP = (s.match(/\(/g) || []).length;
        const closeP = (s.match(/\)/g) || []).length;
        const isEnumeration = /^(?:(?:Option|Step|Item|Case)\s+)?[A-Za-z0-9]\)\s*/i.test(s);
        if (closeP > openP && !isEnumeration) {
            let diff = closeP - openP;
            s = s.replace(/\)/g, (m) => (diff-- > 0 ? '' : m));
        } else if (openP > closeP) {
            let diff = openP - closeP;
            s = s.replace(/\(/g, (m) => (diff-- > 0 ? '' : m));
        }
        return s.trim();
    };

    const cleanNodeId = (rawId) => {
        let cleaned = (rawId || '').trim().replace(/[^a-zA-Z0-9_]/g, '_');
        if (cleaned && /^[0-9]/.test(cleaned)) {
            cleaned = 'N_' + cleaned;
        }
        return cleaned || 'Node';
    };

    // Check if a valid directive exists anywhere in the snippet and discard chatter prior to it
    const directivePattern = /(?:^|\n)\s*(flowchart\s+(?:TD|TB|BT|RL|LR)|flowchart|graph\s+(?:TD|TB|BT|RL|LR)|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|gitGraph|mindmap)\b/i;
    const match = code.match(directivePattern);
    if (match) {
        const idx = code.search(directivePattern);
        if (idx >= 0) {
            code = code.substring(idx).trim();
        }
    } else {
        const rawLines = code.split('\n');
        const filtered = rawLines.filter(ln => !ln.trim().startsWith('#') && !/^here is/i.test(ln.trim()));
        code = 'flowchart TD\n' + filtered.join('\n');
    }

    const lines = code.split('\n');
    const firstNonEmpty = lines.find(ln => ln.trim().length > 0) || '';
    const isFlowchart = /^(flowchart|graph)\b/i.test(firstNonEmpty.trim());

    const sanitizedLines = [];
    const validDirectives = /^(flowchart\s+(?:TD|TB|BT|RL|LR)|flowchart|graph\s+(?:TD|TB|BT|RL|LR)|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|gitGraph|mindmap)\b/i;
    let subgraphDepth = 0;

    for (let line of lines) {
        let l = line.trim();
        if (!l) continue;

        if (validDirectives.test(l)) {
            if (/^flowchart\s*$/i.test(l)) l = 'flowchart TD';
            if (/^graph\s*$/i.test(l)) l = 'graph TD';
            sanitizedLines.push(l);
            continue;
        }

        if (l.startsWith('//')) {
            sanitizedLines.push('%% ' + l.substring(2).trim());
            continue;
        }

        if (l.startsWith('%%')) {
            sanitizedLines.push(l);
            continue;
        }

        if (!isFlowchart) {
            sanitizedLines.push(l);
            continue;
        }

        // Subgraphs: ensure clean syntax and quotes for names with spaces
        if (/^subgraph\b/i.test(l)) {
            subgraphDepth++;
            l = l.replace(/^subgraph\s+([^"\[\n\r]+)$/i, (m, title) => {
                const clean = title.trim();
                if (clean.includes('__QSLOT_') || clean.includes('[')) return m;
                return clean.includes(' ') ? `subgraph "${clean}"` : `subgraph ${clean}`;
            });
            sanitizedLines.push(l);
            continue;
        }

        if (l.toLowerCase() === 'end') {
            subgraphDepth = Math.max(0, subgraphDepth - 1);
            sanitizedLines.push('end');
            continue;
        }

        // 0. Convert single-quoted bracket labels into double quotes (e.g. A['txt'] -> A["txt"], A(['txt']) -> A(["txt"]))
        const pairMap = { '[': ']', '(': ')', '{': '}', '([': '])', '((': '))' };
        l = l.replace(/\b([a-zA-Z0-9_\-]+)\s*(\(\[|\(\(|\[|\{|\()\'([^\'\n\r]+)\'(\]\)|\)\)|\]|\}|\))/g, (m, id, ob, text, cb) => {
            const expectedCb = pairMap[ob] || cb;
            return `${cleanNodeId(id)}${ob}"${cleanLabelContent(text)}"${expectedCb}`;
        });

        // 1. Convert edge labels with single quotes: -->|'label'| or -->|label| -> -->|"label"|
        l = l.replace(/(-->|--|==>|-\.->)\s*\|\'?([^\'|\n\r]+)\'?\|\s*/g, (m, arrow, label) => {
            return `${arrow}|"${cleanLabelContent(label)}"| `;
        });

        // 2. Mask already-quoted substrings so inner brackets like color[v] aren't re-quoted, while cleaning internal labels
        const qSlots = [];
        l = l.replace(/"([^"\n\r]*)"/g, (qm, inner) => {
            qSlots.push(`"${cleanLabelContent(inner)}"`);
            return `__QSLOT_${qSlots.length - 1}__`;
        });

        // Normalize unicode and malformed multi-dash arrows without mangling -->, ==>, -.->
        l = l.replace(/\s*→\s*/g, ' --> ');
        // Normalize broken/spaced connectors like - -->, - ->, -- >, --->, ----> into standard -->
        l = l.replace(/-\s*-(?:\s*-)*>/g, ' --> ');
        l = l.replace(/-\s*-->/g, ' --> ');
        l = l.replace(/--+>/g, ' --> ');
        l = l.replace(/(?<![-=.])->(?![->])/g, ' --> ');
        l = l.replace(/;\s*$/, '');

        // 3. Sanitize unquoted bracket nodes:
        // Stadium nodes: Node([text]) -> Node(["text"])
        l = l.replace(/\b([a-zA-Z0-9_\-]+)\s*\(\[([^\]\n\r]+)\]\)/g, (m, id, text) => {
            if (text.includes('__QSLOT_')) return m;
            return `${cleanNodeId(id)}(["${cleanLabelContent(text)}"])`;
        });

        // Circle nodes: Node((text)) -> Node(("text"))
        l = l.replace(/\b([a-zA-Z0-9_\-]+)\s*\(\(([^\)\n\r]+)\)\)/g, (m, id, text) => {
            if (text.includes('__QSLOT_')) return m;
            return `${cleanNodeId(id)}(("${cleanLabelContent(text)}"))`;
        });

        // Square bracket nodes: Node[text] -> Node["text"]
        l = l.replace(/\b([a-zA-Z0-9_\-]+)\s*\[([^\[\]\n\r]+)\]/g, (m, id, text) => {
            if (text.includes('__QSLOT_')) return m;
            return `${cleanNodeId(id)}["${cleanLabelContent(text)}"]`;
        });

        // Curly decision nodes: Node{text} -> Node{"text"}
        l = l.replace(/\b([a-zA-Z0-9_\-]+)\s*\{([^\{\}\n\r]+)\}/g, (m, id, text) => {
            if (text.includes('__QSLOT_')) return m;
            return `${cleanNodeId(id)}{"${cleanLabelContent(text)}"}`;
        });

        // 4. Handle bare endpoints around arrows (e.g. Transmission Media --> Guided Media)
        const edgeSplitRe = /(\s*(?:-->|==>|-\.->|---)(?:\s*\|[^|\n]*\|\s*)?\s*)/;
        const parts = l.split(edgeSplitRe);
        if (parts.length > 1) {
            const repairedParts = [];
            for (let pi = 0; pi < parts.length; pi++) {
                if (pi % 2 === 1) {
                    repairedParts.push(parts[pi]);
                } else {
                    const repairSub = (ep) => {
                        const t = ep.trim();
                        if (!t || t.includes('__QSLOT_') || /^[a-zA-Z0-9_\-]+\s*(?:\[|\(|\{)/.test(t)) return t;
                        if (t.includes(' ') || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(t)) {
                            const nid = cleanNodeId(t);
                            const lbl = cleanLabelContent(t);
                            return `${nid}["${lbl}"]`;
                        }
                        return t;
                    };
                    if (parts[pi].includes(' & ')) {
                        repairedParts.push(parts[pi].split(' & ').map(repairSub).join(' & '));
                    } else {
                        repairedParts.push(repairSub(parts[pi]));
                    }
                }
            }
            l = repairedParts.join('');
        }

        l = l.replace(/__QSLOT_(\d+)__/g, (_, i) => qSlots[Number(i)]);
        sanitizedLines.push(l);
    }

    while (subgraphDepth > 0) {
        sanitizedLines.push('end');
        subgraphDepth--;
    }

    return sanitizedLines.join('\n');
}

function renderMermaidFallbackState(code, reason) {
    return `
        <div class="mermaid-diagram-fallback w-full text-left p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 text-xs space-y-2">
            <div class="flex items-center justify-between gap-2">
                <span class="font-medium text-slate-300 flex items-center gap-1.5">
                    <i class="fa-solid fa-circle-info text-indigo-400"></i>
                    An accurate diagram could not be generated for this explanation. You can still view the written answer.
                </span>
                <div class="flex items-center gap-1.5">
                    <button type="button" data-action="retry-mermaid" class="px-2.5 py-0.5 rounded bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 hover:text-white text-[11px] font-sans transition-colors flex items-center gap-1">
                        <i class="fa-solid fa-rotate-right text-[10px]"></i>
                        <span>Retry</span>
                    </button>
                    <button type="button" data-action="toggle-mermaid-source" class="px-2.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-[11px] font-sans transition-colors">
                        Source
                    </button>
                </div>
            </div>
            <pre class="mermaid-raw-source hidden p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-400 overflow-x-auto whitespace-pre">${escapeHtml(code)}</pre>
        </div>
    `;
}

function renderMermaidErrorState(code, errorMsg) {
    return renderMermaidFallbackState(code, errorMsg);
}

function attemptClientMermaidRepair(code) {
    if (!code) return null;
    let repaired = code.trim();

    if (!/^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|pie|gitGraph|mindmap)\b/i.test(repaired)) {
        repaired = 'flowchart TD\n' + repaired;
    }

    const lines = repaired.split('\n');
    const flattenedLines = [];
    let hasSubgraphs = false;
    for (const line of lines) {
        const trimmed = line.trim();
        if (/^subgraph\b/i.test(trimmed)) {
            hasSubgraphs = true;
            continue;
        }
        if (hasSubgraphs && trimmed.toLowerCase() === 'end') {
            continue;
        }
        // Normalize broken/spaced connectors cleanly without ever generating - -->
        let l = trimmed
            .replace(/==>\s*\|/g, '-->|')
            .replace(/-\.->\s*\|/g, '-->|')
            .replace(/-\s*-(?:\s*-)*>/g, '-->')
            .replace(/-\s*-->/g, '-->')
            .replace(/--+>/g, '-->')
            .replace(/(?<![-=.])->(?![->])/g, '-->');
        if (l) flattenedLines.push(l);
    }

    return flattenedLines.join('\n');
}

function generateClientDeterministicFallbackDiagram(contextText, rawCode) {
    const text = (contextText || '') + '\n' + (rawCode || '');
    if (!text.trim()) {
        return 'flowchart TD\n  Root["Overview"] --> Concepts["Key Concepts"]\n  Root --> Details["Detailed Analysis"]';
    }

    const cleanLabel = (str) => {
        let s = String(str || '').trim().replace(/[*_"`]/g, '');
        s = s.replace(/[\[\]{}()]/g, '').trim();
        return s.slice(0, 45);
    };

    const categoryMatches = [];
    const lines = text.split('\n');
    for (const ln of lines) {
        const trimmed = ln.trim();
        const m = trimmed.match(/^(?:[0-9]+\.|\*|-)\s+\*?\*?([A-Za-z0-9][A-Za-z0-9\s\-_/]{2,40})(?:\*?\*?[:\-\u2013\u2014]|\s*\()/);
        if (m) {
            const label = cleanLabel(m[1]);
            if (label.length >= 3 && !categoryMatches.includes(label)) {
                categoryMatches.push(label);
            }
        }
    }

    if (categoryMatches.length < 2 && rawCode) {
        const labelMatches = rawCode.match(/\["([^"\n\r]{2,40})"\]|\[([^\[\]\n\r]{2,40})\]/g);
        if (labelMatches) {
            for (const lm of labelMatches) {
                const clean = cleanLabel(lm);
                if (clean.length >= 3 && !categoryMatches.includes(clean)) {
                    categoryMatches.push(clean);
                }
            }
        }
    }

    if (categoryMatches.length >= 2) {
        const rootLabel = "Classification Overview";
        const diagLines = ['flowchart TD', `  Root["${rootLabel}"]`];
        categoryMatches.slice(0, 5).forEach((cat, idx) => {
            const cid = `Cat_${idx + 1}`;
            diagLines.push(`  Root --> ${cid}["${cat}"]`);
        });
        return diagLines.join('\n');
    }

    // Step-based sequence fallback if sequential steps are found
    const stepMatches = [];
    for (const ln of lines) {
        const sm = ln.trim().match(/^(?:Step\s*)?([0-9]+)\.?\s*[:\-]?\s*\*\*?([A-Za-z0-9][A-Za-z0-9\s\-_/]{2,40})\*\*?/i);
        if (sm) {
            const st = cleanLabel(sm[2]);
            if (st.length >= 3 && !stepMatches.includes(st)) {
                stepMatches.push(st);
            }
        }
    }
    if (stepMatches.length >= 2) {
        const diagLines = ['flowchart TD'];
        stepMatches.slice(0, 5).forEach((st, idx) => {
            const sid = `Step_${idx + 1}`;
            diagLines.push(`  ${sid}["${st}"]`);
            if (idx > 0) {
                diagLines.push(`  Step_${idx} --> ${sid}`);
            }
        });
        return diagLines.join('\n');
    }

    return 'flowchart TD\n  Root["Overview"] --> Concepts["Key Concepts"]\n  Root --> Details["Detailed Analysis"]';
}

function isMermaidErrorSvg(svgString) {
    if (!svgString || typeof svgString !== 'string') return true;
    const str = svgString.trim();
    if (!str.startsWith('<svg') && !str.includes('<svg')) return true;

    // Detect actual Mermaid syntax error graphics rendered as DOM elements
    // Note: Do NOT match '.error-icon' inside <style> tags, which is present in every valid Mermaid SVG
    if (
        str.includes('aria-roledescription="error"') ||
        str.includes("aria-roledescription='error'") ||
        str.includes('class="error-icon"') ||
        str.includes("class='error-icon'") ||
        str.includes('class="error-text"') ||
        str.includes("class='error-text'") ||
        /<text[^>]*class=["'][^"']*error-text[^"']*["'][^>]*>/i.test(str) ||
        /<text[^>]*>\s*Syntax error/i.test(str)
    ) {
        return true;
    }

    return false;
}
if (typeof window !== 'undefined') {
    window.isMermaidErrorSvg = isMermaidErrorSvg;
}

async function triggerMermaid() {
    if (typeof mermaid === 'undefined') return;
    const targets = document.querySelectorAll('.mermaid-target:not([data-rendered="true"])');
    let idCounter = 0;

    for (const el of targets) {
        el.setAttribute('data-rendered', 'true');
        const rawCode = el.getAttribute('data-mermaid-code') || el.innerText;
        let codeToRender = sanitizeMermaidCode(rawCode);
        let chartId = 'chat-diagram-' + Date.now() + '-' + (idCounter++);

        const cleanupMermaidArtifacts = (id) => {
            document.querySelectorAll(`[id*="${id}"], .error-icon, [id^="dchat-"], [id^="dmermaid"], .mermaid-syntax-error`).forEach(node => {
                if (!el.contains(node)) {
                    try { node.remove(); } catch (_) {}
                }
            });
        };

        const attemptRender = async (code, cid, label = 'Diagram') => {
            console.log(`[Mermaid] Attempting render for ${label} (${cid}):\n`, code);
            if (typeof mermaid.parse === 'function') {
                await mermaid.parse(code);
            }
            const result = await mermaid.render(cid, code);
            console.log("Mermaid result:", result);
            console.log("SVG length:", result?.svg?.length);
            console.log("SVG starts with:", result?.svg?.slice(0, 200));
            console.log("Container:", document.getElementById(cid));
            if (typeof window !== 'undefined' && Array.isArray(window.__mermaid_debug)) {
                window.__mermaid_debug.push({
                    cid,
                    hasResult: !!result,
                    svgLength: result?.svg?.length,
                    svgStartsWith: result?.svg?.slice(0, 100),
                    containerFound: !!document.getElementById(cid)
                });
            }
            const renderedSvg = result && result.svg ? result.svg : '';
            if (!renderedSvg || isMermaidErrorSvg(renderedSvg)) {
                console.warn(`[Mermaid] Render for ${label} returned an invalid or error SVG:\n`, renderedSvg ? renderedSvg.substring(0, 300) : '<empty>');
                throw new Error("Mermaid rendered syntax error graphic");
            }
            return renderedSvg;
        };

        let rendered = false;

        const getActiveTarget = () => {
            if (el.isConnected) return el;
            const matches = document.querySelectorAll('.mermaid-target');
            for (const candidate of matches) {
                if (candidate.getAttribute('data-mermaid-code') === rawCode) {
                    return candidate;
                }
            }
            return el;
        };

        // Attempt 1: primary sanitized render
        try {
            console.log("[Mermaid] Primary source to render:\n", codeToRender);
            const svg = await attemptRender(codeToRender, chartId, 'Primary');
            cleanupMermaidArtifacts(chartId);
            const targetEl = getActiveTarget();
            targetEl.innerHTML = svg;
            targetEl.setAttribute('data-rendered', 'true');
            targetEl.classList.add('mermaid-success');
            const svgEl = targetEl.querySelector('svg');
            if (svgEl) {
                svgEl.style.maxWidth = '100%';
                svgEl.style.height = 'auto';
            }
            rendered = true;
        } catch (firstErr) {
            console.warn("[Mermaid] Primary render failed for source:\n" + codeToRender + "\nError: " + firstErr.message);
            cleanupMermaidArtifacts(chartId);
        }

        // Attempt 2: controlled client repair
        if (!rendered) {
            const repairedCode = attemptClientMermaidRepair(codeToRender);
            if (repairedCode && repairedCode !== codeToRender) {
                chartId = 'chat-repair-' + Date.now() + '-' + (idCounter++);
                try {
                    console.log("[Mermaid] Repaired source to render:\n", repairedCode);
                    const svg = await attemptRender(repairedCode, chartId, 'Repair');
                    cleanupMermaidArtifacts(chartId);
                    const targetEl = getActiveTarget();
                    targetEl.innerHTML = svg;
                    targetEl.setAttribute('data-rendered', 'true');
                    targetEl.classList.add('mermaid-success');
                    const svgEl = targetEl.querySelector('svg');
                    if (svgEl) {
                        svgEl.style.maxWidth = '100%';
                        svgEl.style.height = 'auto';
                    }
                    rendered = true;
                } catch (repairErr) {
                    console.warn("[Mermaid] Repair attempt failed for source:\n" + repairedCode + "\nError: " + repairErr.message);
                    cleanupMermaidArtifacts(chartId);
                }
            }
        }

        // Attempt 3: deterministic fallback diagram from context
        if (!rendered) {
            const messageEl = el.closest('.prose-dark')?.parentElement || el.closest('.message-card') || el.closest('.group') || el.parentElement;
            const contextText = messageEl ? messageEl.innerText : '';
            const fallbackCode = generateClientDeterministicFallbackDiagram(contextText, rawCode);
            if (fallbackCode) {
                chartId = 'chat-fallback-' + Date.now() + '-' + (idCounter++);
                try {
                    console.log("[Mermaid] Deterministic fallback source to render:\n", fallbackCode);
                    const svg = await attemptRender(fallbackCode, chartId, 'Fallback');
                    cleanupMermaidArtifacts(chartId);
                    const targetEl = getActiveTarget();
                    targetEl.innerHTML = svg;
                    targetEl.setAttribute('data-rendered', 'true');
                    targetEl.classList.add('mermaid-success');
                    targetEl.setAttribute('data-mermaid-code', fallbackCode);
                    const cardEl = targetEl.closest('.mermaid-diagram-card');
                    if (cardEl) {
                        const copyBtn = cardEl.querySelector('[data-action="copy-diagram"]');
                        if (copyBtn) copyBtn.setAttribute('data-code', fallbackCode);
                        const pre = cardEl.querySelector('.mermaid-raw-source');
                        if (pre) pre.textContent = fallbackCode;
                    }
                    const svgEl = targetEl.querySelector('svg');
                    if (svgEl) {
                        svgEl.style.maxWidth = '100%';
                        svgEl.style.height = 'auto';
                    }
                    rendered = true;
                } catch (fallbackErr) {
                    console.warn("[Mermaid] Deterministic fallback failed for source:\n" + fallbackCode + "\nError: " + fallbackErr.message);
                    cleanupMermaidArtifacts(chartId);
                }
            }
        }

        // Final graceful fallback: never show Mermaid's error SVG or large red panel
        if (!rendered) {
            cleanupMermaidArtifacts(chartId);
            const targetEl = getActiveTarget();
            targetEl.innerHTML = renderMermaidFallbackState(codeToRender, "Diagram synthesis could not be validated.");
        }
    }
}

function openDiagramZoomModal(cardEl) {
    if (!cardEl) return;
    if (typeof AskMyNotesVisuals !== 'undefined' && typeof AskMyNotesVisuals.openDiagramInspector === 'function') {
        AskMyNotesVisuals.openDiagramInspector(cardEl);
        return;
    }
    const svg = cardEl.querySelector('.mermaid-target svg');
    if (!svg) {
        showToast("Diagram graphic is not ready to zoom.", "info");
        return;
    }
    let modal = document.getElementById('diagram-zoom-modal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'diagram-zoom-modal';
        modal.className = 'hidden fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4';
        modal.innerHTML = `
            <div class="w-full max-w-5xl max-h-[90vh] bg-[#0b0f19] border border-slate-700 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
                <div class="px-5 py-3 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
                    <span class="text-xs font-mono font-bold text-indigo-300 flex items-center gap-2"><i class="fa-solid fa-diagram-project"></i> Diagram Inspector</span>
                    <button type="button" id="diagram-zoom-close" class="w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div id="diagram-zoom-body" class="p-6 overflow-auto flex items-center justify-center bg-[#080c14]"></div>
            </div>
        `;
        document.body.appendChild(modal);
        modal.addEventListener('click', (e) => {
            if (e.target === modal || e.target.closest('#diagram-zoom-close')) {
                modal.classList.add('hidden');
            }
        });
    }
    const body = document.getElementById('diagram-zoom-body');
    if (body) {
        body.innerHTML = '';
        const clone = svg.cloneNode(true);
        clone.style.maxWidth = '100%';
        clone.style.minWidth = '60%';
        clone.style.height = 'auto';
        body.appendChild(clone);
    }
    modal.classList.remove('hidden');
}

function formatTime(isoString) {
    try {
        const d = new Date(isoString);
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
        return '';
    }
}

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function decodeMarkdownCodeEntities(str) {
    return String(str || '')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&#x27;/gi, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

function buildMermaidCardHtml(rawCode) {
    const cleanCode = decodeMarkdownCodeEntities(rawCode).trim();
    const safeAttr = escapeHtml(cleanCode);
    return `
        <div class="mermaid-diagram-card my-4 p-4 bg-[#080c14] border border-indigo-500/30 rounded-2xl shadow-xl overflow-x-auto text-center">
            <div class="flex items-center justify-between pb-2 mb-3 border-b border-slate-800 text-xs text-indigo-400 font-mono gap-2">
                <span class="flex items-center gap-1.5 font-bold"><i class="fa-solid fa-diagram-project"></i> Interactive Flowchart / Architecture Diagram</span>
                <div class="flex items-center gap-1.5">
                    <button type="button" data-action="zoom-diagram" class="text-slate-400 hover:text-white text-[11px] font-sans flex items-center gap-1 px-2 py-0.5 rounded hover:bg-slate-800 transition-colors" title="Expand diagram">
                        <i class="fa-solid fa-expand"></i>
                        <span>Zoom</span>
                    </button>
                    <button type="button" data-action="copy-diagram" data-code="${safeAttr}" class="text-slate-400 hover:text-white text-[11px] font-sans flex items-center gap-1 px-2 py-0.5 rounded hover:bg-slate-800 transition-colors" title="Copy Mermaid code">
                        <i class="fa-regular fa-copy"></i>
                        <span>Copy Code</span>
                    </button>
                    <button type="button" data-action="toggle-mermaid-source" class="text-slate-400 hover:text-white text-[11px] font-sans flex items-center gap-1 px-2 py-0.5 rounded hover:bg-slate-800 transition-colors" title="Toggle Mermaid source">
                        <i class="fa-solid fa-code"></i>
                        <span>Source</span>
                    </button>
                </div>
            </div>
            <div class="mermaid-target text-xs text-slate-200 min-h-[60px] flex items-center justify-center" data-mermaid-code="${safeAttr}">
                <div class="flex items-center gap-2 text-indigo-400/70 text-xs font-mono"><i class="fa-solid fa-circle-notch fa-spin"></i> Synthesizing interactive diagram...</div>
            </div>
            <pre class="mermaid-raw-source hidden mt-3 p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 text-left overflow-x-auto whitespace-pre">${safeAttr}</pre>
        </div>
    `;
}

function escapeJs(str) {
    if (!str) return '';
    return String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;').replace(/\r?\n/g, '\\n');
}

function isChatCurrencySpan(inner) {
    if (!inner || /^\s|\s$/.test(inner)) return true;
    if (/^\d[\d,.kKmMbB%\s]*(?:\b(?:to|and|or|per|vs|for|from|in|of)\b|[–-])\s*$/i.test(inner)) return true;
    if (/^\d/.test(inner) && /\s+[A-Za-z]{2,}/.test(inner) && !/[\\^_{}=+*\/<>()\[\]|]/.test(inner)) return true;
    return false;
}

function protectChatMathExpressions(mdText) {
    const codeTokens = [];
    const mathTokens = [];
    let masked = String(mdText || '');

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
        if (isChatCurrencySpan(inner)) return m;
        return stashMath(m);
    });

    codeTokens.forEach(({ token, raw }) => {
        masked = masked.replace(token, raw);
    });

    return { protectedText: masked, mathTokens };
}

function restoreChatMathTokens(html, mathTokens) {
    if (!mathTokens || mathTokens.length === 0) return html;
    let out = String(html || '');
    const escapeMathHtml = (s) =>
        String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    mathTokens.forEach(({ token, raw }) => {
        out = out.split(token).join(escapeMathHtml(raw));
    });
    return out;
}

function renderChatMathInContainer(targetOrSelector) {
    if (typeof document === 'undefined') return;
    const root = typeof targetOrSelector === 'string'
        ? document.querySelector(targetOrSelector)
        : targetOrSelector;
    if (!root) return;
    const fn = typeof renderMathInElement === 'function'
        ? renderMathInElement
        : (typeof window !== 'undefined' && typeof window.renderMathInElement === 'function' ? window.renderMathInElement : null);
    if (!fn) return;
    try {
        fn(root, {
            delimiters: [
                { left: '$$', right: '$$', display: true },
                { left: '\\[', right: '\\]', display: true },
                { left: '$', right: '$', display: false },
                { left: '\\(', right: '\\)', display: false },
            ],
            throwOnError: false,
            ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code'],
        });
    } catch (err) {
        console.warn('KaTeX auto-render warning:', err);
    }
}

function renderMarkdown(text) {
    if (!text) return '';

    let cleaned = String(text);

    // 0. Remove trailing conversational filler & meta-talk
    cleaned = cleaned.replace(/(?:---\s*)?(?:Would you like to|Let me know if you would like|Feel free to ask if you want|Do you want me to|I hope this helps)[\s\S]*$/i, '').trim();

    // 1. Protect LaTeX/KaTeX math expressions BEFORE Markdown normalization & parsing
    const { protectedText, mathTokens } = protectChatMathExpressions(cleaned);
    cleaned = protectedText;

    // 2. Normalize squashed separators and headings
    cleaned = cleaned.replace(/---\s*(#{1,6}\s+)/g, '\n\n---\n\n$1');
    cleaned = cleaned.replace(/([^\n])\s*(#{1,6}\s+)/g, '$1\n\n$2');

    // 3. Ensure newlines before numbered list items or bullets if squashed inline
    cleaned = cleaned.replace(/([.!?])\s+([0-9]+\.\s+[A-Z])/g, '$1\n\n$2');
    cleaned = cleaned.replace(/([.!?])\s+([*•-]\s+[A-Z])/g, '$1\n\n$2');

    // 4. Clean raw redundant hashtags
    cleaned = cleaned.replace(/#{4,}/g, '###');

    let html = '';
    if (typeof marked !== 'undefined') {
        try {
            marked.setOptions({
                breaks: true,
                gfm: true
            });
            html = marked.parse(cleaned);
        } catch (e) {
            html = escapeHtml(cleaned).replace(/\n/g, '<br>');
        }
    } else {
        html = escapeHtml(cleaned).replace(/\n/g, '<br>');
    }

    // 5. Restore protected LaTeX math spans verbatim (HTML-escaped) for KaTeX auto-render
    html = restoreChatMathTokens(html, mathTokens);

    // 6. Enhance Diagram callouts into modern dark cards ONLY if they contain real diagrams (filter out disclaimers)
    const isDisclaimer = (txt) => /no visual images|no diagrams? (?:were|are)? (?:embedded|present|found)|not embedded|not shown|while specific diagrams/i.test(txt);

    html = html.replace(/<p><strong>📊 Diagram Reference:<\/strong>([\s\S]*?)<\/p>/gi, function(match, content) {
        if (isDisclaimer(content)) return '';
        return `<div class="diagram-callout"><div class="diagram-callout-header"><i class="fa-solid fa-diagram-project text-indigo-400"></i> Grounded Diagram Citation</div><div class="text-xs text-indigo-200 font-semibold">${content}</div></div>`;
    });
    html = html.replace(/<p><strong>📊 Diagram Analysis &amp; Explanation:<\/strong>([\s\S]*?)<\/p>/gi, function(match, content) {
        if (isDisclaimer(content)) return '';
        return `<div class="diagram-callout"><div class="diagram-callout-header"><i class="fa-solid fa-chart-pie text-violet-400"></i> Diagram Visual Structure &amp; Breakdown</div><div class="text-xs text-slate-300 leading-relaxed">${content}</div></div>`;
    });

    // 7. Interactive Mermaid Flowchart & Process Diagram Transformation
    html = html.replace(/<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/gi, function(match, code) {
        return buildMermaidCardHtml(code);
    });

    html = html.replace(/```mermaid\s*\n([\s\S]+?)\n```/gi, function(match, code) {
        return buildMermaidCardHtml(code);
    });

    return html;
}

async function copyToClipboard(text, successMsg = "Copied to clipboard!") {
    const val = String(text ?? '');
    if (!val) {
        showToast("Nothing to copy.", "info");
        return false;
    }
    try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(val);
            showToast(successMsg, "success");
            return true;
        }
    } catch (clipErr) {
        console.warn("navigator.clipboard.writeText failed, using textarea fallback:", clipErr);
    }

    try {
        const ta = document.createElement('textarea');
        ta.value = val;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) {
            showToast(successMsg, "success");
            return true;
        }
    } catch (fallbackErr) {
        console.warn("Clipboard fallback failed:", fallbackErr);
    }

    showToast("Could not copy automatically. Please select text and copy manually.", "error");
    return false;
}

function copyAnswerByIdx(idx) {
    const msg = messages[idx];
    if (!msg || !msg.answer) {
        showToast("No answer text found to copy.", "info");
        return;
    }
    copyToClipboard(msg.answer, "Answer copied to clipboard!");
}

function toggleEvidence(idx) {
    const box = document.getElementById(`ev-box-${idx}`);
    const icon = document.getElementById(`ev-icon-${idx}`);
    if (box) {
        box.classList.toggle('hidden');
        if (icon) icon.classList.toggle('rotate-180');
    }
}

function toggleAudio(idx) {
    if (speakingMessageIdx === idx) {
        stopSpeaking(false);
        return;
    }
    const msg = messages[idx];
    if (msg && msg.answer) {
        speakAnswer(msg.answer, idx);
    }
}

function updateFeedbackButtonsUI(idx, vote) {
    const upBtn = document.getElementById(`feedback-up-${idx}`);
    const downBtn = document.getElementById(`feedback-down-${idx}`);
    if (upBtn) {
        const upActive = vote === 'up';
        upBtn.setAttribute('aria-pressed', upActive ? 'true' : 'false');
        upBtn.className = `p-1.5 rounded-lg text-xs transition-colors ${upActive ? 'text-emerald-400 bg-emerald-500/15' : 'text-slate-400 hover:text-white hover:bg-slate-800'}`;
        upBtn.innerHTML = `<i class="${upActive ? 'fa-solid' : 'fa-regular'} fa-thumbs-up"></i>`;
    }
    if (downBtn) {
        const downActive = vote === 'down';
        downBtn.setAttribute('aria-pressed', downActive ? 'true' : 'false');
        downBtn.className = `p-1.5 rounded-lg text-xs transition-colors ${downActive ? 'text-rose-400 bg-rose-500/15' : 'text-slate-400 hover:text-white hover:bg-slate-800'}`;
        downBtn.innerHTML = `<i class="${downActive ? 'fa-solid' : 'fa-regular'} fa-thumbs-down"></i>`;
    }
}

async function voteFeedback(idx, type = 'up') {
    const msg = messages[idx];
    if (!msg || !msg.answer) return;
    if (msg.feedbackVote === type) {
        showToast("Feedback already recorded for this answer.", "info");
        return;
    }
    if (pendingFeedbackIdx.has(idx)) return;
    pendingFeedbackIdx.add(idx);

    const messageKey = msg.messageKey || msg.timestamp || `msg_${idx}`;
    msg.messageKey = messageKey;
    const prevQuestion = messages.slice(0, idx).reverse().find(m => m.role === 'user')?.text || '';

    try {
        const res = await axios.post('/api/chat/feedback', {
            subjectId,
            messageKey,
            vote: type,
            questionText: prevQuestion.slice(0, 300),
            answerPreview: String(msg.answer || '').slice(0, 300),
        });
        msg.feedbackVote = res.data?.vote || type;
        try {
            localStorage.setItem("AskMyNotes_chat_" + subjectId, JSON.stringify(messages));
        } catch (storageErr) {}
        updateFeedbackButtonsUI(idx, msg.feedbackVote);
        showToast(res.data?.message || "Feedback recorded — thank you!", "success");
    } catch (err) {
        showToast(err.response?.data?.message || "Could not save feedback right now.", "error");
    } finally {
        pendingFeedbackIdx.delete(idx);
    }
}

// Single delegated listener on #chat-box so dynamically rendered & restored answers work reliably
if (chatBox && !chatBox.dataset.actionsBound) {
    chatBox.dataset.actionsBound = "true";
    chatBox.addEventListener('click', (event) => {
        const btn = event.target.closest('[data-action]');
        if (!btn || !chatBox.contains(btn)) return;

        const action = btn.getAttribute('data-action');
        const idxAttr = btn.getAttribute('data-idx');
        const idx = idxAttr !== null ? Number(idxAttr) : -1;

        if (action === 'toggle-audio') {
            toggleAudio(idx);
        } else if (action === 'copy-answer') {
            copyAnswerByIdx(idx);
        } else if (action === 'vote-feedback') {
            voteFeedback(idx, btn.getAttribute('data-vote') || 'up');
        } else if (action === 'copy-diagram') {
            copyToClipboard(btn.getAttribute('data-code') || '', 'Mermaid code copied!');
        } else if (action === 'zoom-diagram') {
            openDiagramZoomModal(btn.closest('.mermaid-diagram-card'));
        } else if (action === 'toggle-mermaid-source') {
            const pre = btn.closest('.mermaid-diagram-card')?.querySelector('.mermaid-raw-source')
                     || btn.closest('.mermaid-diagram-fallback')?.querySelector('.mermaid-raw-source')
                     || btn.closest('.mermaid-target')?.querySelector('.mermaid-raw-source');
            if (pre) pre.classList.toggle('hidden');
        } else if (action === 'retry-mermaid') {
            const target = btn.closest('.mermaid-target')
                        || btn.closest('.mermaid-diagram-fallback')?.closest('.mermaid-target')
                        || btn.closest('.mermaid-diagram-card')?.querySelector('.mermaid-target');
            if (target) {
                target.removeAttribute('data-rendered');
                target.innerHTML = `<div class="flex items-center gap-2 text-indigo-400/70 text-xs font-mono"><i class="fa-solid fa-circle-notch fa-spin"></i> Re-rendering diagram...</div>`;
                triggerMermaid();
            }
        }
    });
}

function quickPrompt(text) {
    if (chatInput) {
        chatInput.value = text;
        chatForm.dispatchEvent(new Event('submit'));
    }
}

function clearChat() {
    if (!confirm("Clear this conversation history?")) return;
    messages = [];
    localStorage.removeItem("AskMyNotes_chat_" + subjectId);
    stopSpeaking();
    renderMessages();
    showToast("Chat cleared", "info");
}

// Auto-resizing textarea & Enter key support
if (chatInput) {
    chatInput.addEventListener("input", () => {
        chatInput.style.height = "auto";
        chatInput.style.height = Math.min(chatInput.scrollHeight, 128) + "px";
    });

    chatInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (chatInput.value.trim() && !isProcessing) {
                chatForm.dispatchEvent(new Event("submit"));
            }
        }
    });
}

if (chatForm) {
    chatForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (isProcessing) return;

        const userMsg = chatInput.value.trim();
        if (!userMsg) return;

        isProcessing = true;
        messages.push({ 
            role: "user", 
            text: userMsg, 
            timestamp: new Date().toISOString() 
        });
        chatInput.value = "";
        chatInput.style.height = "auto";
        if (sendBtn) {
            sendBtn.disabled = true;
            sendBtn.innerHTML = `<i class="fa-solid fa-spinner animate-spin"></i>`;
        }

        messages.push({
            role: "assistant",
            thinking: true,
            answer: "",
            confidence: null,
            citations: [],
            evidence: []
        });
        renderMessages();

        try {
            const res = await axios.post("/api/chat/message", {
                chatId: subjectId,
                conversation: messages.slice(0, -1).map(m => ({ role: m.role, text: m.text || m.answer }))
            });

            const data = res.data;
            messages[messages.length - 1] = {
                role: "assistant",
                thinking: false,
                answer: data.answer || data.message || "No answer generated.",
                confidence: data.confidence || "Low",
                insufficient_evidence: Boolean(data.insufficient_evidence),
                citations: data.citations || [],
                evidence: data.evidence || [],
                visual_assets: data.visual_assets || [],
                rejected_citations: data.rejected_citations || [],
                timestamp: new Date().toISOString()
            };

        } catch (error) {
            messages[messages.length - 1] = {
                role: "assistant",
                thinking: false,
                answer: "I encountered an error retrieving or reasoning over your notes. Please make sure notes are uploaded and try again.",
                confidence: "Low",
                citations: [],
                evidence: [],
                timestamp: new Date().toISOString()
            };
        } finally {
            localStorage.setItem("AskMyNotes_chat_" + subjectId, JSON.stringify(messages.filter(m => !m.thinking)));
            renderMessages();
            if (sendBtn) {
                sendBtn.disabled = false;
                sendBtn.innerHTML = `<i class="fa-solid fa-paper-plane text-sm"></i>`;
            }
            isProcessing = false;
        }
    });
}

// ---------------- TAB 2: Executive Summarizer (Modern Dark Tech Theme) ----------------
function syncSummaryDocumentSelector(files) {
    const select = document.getElementById("summary-document-select");
    if (!select) return;
    const prevValue = select.value || studioCache.get('summary', 'activeDocumentId') || 'all';
    select.innerHTML = '';

    const allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = 'All Uploaded Documents';
    allOpt.className = 'bg-slate-900 text-slate-200';
    select.appendChild(allOpt);

    (Array.isArray(files) ? files : []).forEach(file => {
        const opt = document.createElement('option');
        opt.value = file.id || file.documentId || file.filename || file.name;
        opt.textContent = file.name || file.originalName || file.filename || 'Document';
        opt.className = 'bg-slate-900 text-slate-200';
        select.appendChild(opt);
    });

    const hasPrev = Array.from(select.options).some(o => o.value === prevValue);
    select.value = hasPrev ? prevValue : 'all';
    studioCache.set('summary', 'activeDocumentId', select.value);
}

function getSelectedSummaryDocumentId() {
    const select = document.getElementById("summary-document-select");
    return (select && select.value) ? select.value : (studioCache.get('summary', 'activeDocumentId') || 'all');
}

function onSummaryDocumentChange() {
    const docId = getSelectedSummaryDocumentId();
    studioCache.set('summary', 'activeDocumentId', docId);
    const activeType = studioCache.get('summary', 'activeType') || 'medium';
    const cachedData = studioCache.get('summary', `${docId}:${activeType}`);
    if (cachedData) {
        renderSummaryData(activeType, cachedData);
        return;
    }
    requestSummary(activeType);
}

function renderSummaryData(type, data) {
    const box = document.getElementById("summary-result-box");
    if (!box) return;

    const sourcesPills = (data.sources && data.sources.length > 0) ? `
        <div class="mb-4 flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
            <span class="font-bold text-[10px] uppercase text-indigo-400 font-mono">Sources:</span>
            ${data.sources.map(s => `<span class="px-2 py-0.5 bg-[#0b0f19] border border-slate-700/80 rounded font-medium text-slate-200">${escapeHtml(s)}</span>`).join('')}
        </div>
    ` : '';

    const typeTitle = type === 'short' ? 'Rapid (3-5 Bullets)' : (type === 'medium' ? 'Conceptual Breakdown' : 'Master Study Guide');
    const targetBadge = data.documentName && data.documentId && data.documentId !== 'all'
        ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-mono truncate max-w-[180px]" title="${escapeHtml(data.documentName)}">${escapeHtml(data.documentName)}</span>`
        : '';

    box.innerHTML = `
        <div>
            <div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-800 gap-2 flex-wrap">
                <div class="flex items-center gap-2 flex-wrap">
                    <span class="text-xs font-bold text-indigo-400 uppercase tracking-wider font-mono">${typeTitle}</span>
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-mono">Ready</span>
                    ${targetBadge}
                </div>
                <div class="flex items-center gap-2">
                    <button onclick="requestSummary('${type}', true)" title="Regenerate fresh summary from notes" class="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-indigo-300 px-2.5 py-1 rounded-lg hover:bg-slate-800 transition-colors">
                        <i class="fa-solid fa-arrows-rotate text-[11px]"></i>
                        <span>Regenerate</span>
                    </button>
                    <button onclick="copyToClipboard(document.getElementById('summary-text-content').innerText)" class="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-white px-2.5 py-1 rounded-lg hover:bg-slate-800 transition-colors">
                        <i class="fa-regular fa-copy text-[11px]"></i>
                        <span>Copy</span>
                    </button>
                </div>
            </div>
            ${sourcesPills}
            <div id="summary-text-content" class="prose-dark text-sm text-slate-200 leading-relaxed bg-[#0b0f19]/80 p-6 rounded-2xl border border-slate-800">
                ${renderMarkdown(data.summary)}
            </div>
        </div>
    `;

    renderChatMathInContainer(document.getElementById('summary-text-content'));
    triggerMermaid();
}

function restoreSummaryTab() {
    const cached = studioCache.get('summary');
    if (!cached) return;
    const select = document.getElementById("summary-document-select");
    const activeDocId = cached.activeDocumentId || getSelectedSummaryDocumentId();
    if (select && activeDocId && Array.from(select.options).some(o => o.value === activeDocId)) {
        select.value = activeDocId;
    }
    const resolvedDocId = getSelectedSummaryDocumentId();
    const activeType = cached.activeType || 'short';
    const cacheKey = `${resolvedDocId}:${activeType}`;
    const entry = cached[cacheKey] || (resolvedDocId === 'all' ? cached[activeType] : null);
    if (entry) {
        ['short', 'medium', 'detailed'].forEach(t => {
            const b = document.getElementById(`btn-sum-${t}`);
            if (b) {
                if (t === activeType) {
                    b.className = 'summary-type-btn active px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white shadow-sm';
                } else {
                    b.className = 'summary-type-btn px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white';
                }
            }
        });
        renderSummaryData(activeType, entry);
    }
}

async function requestSummary(type = 'medium', forceRegenerate = false) {
    const box = document.getElementById("summary-result-box");
    if (!box) return;

    ['short', 'medium', 'detailed'].forEach(t => {
        const b = document.getElementById(`btn-sum-${t}`);
        if (b) {
            if (t === type) {
                b.className = 'summary-type-btn active px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white shadow-sm';
            } else {
                b.className = 'summary-type-btn px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white';
            }
        }
    });

    const docId = getSelectedSummaryDocumentId();
    const cacheKey = `${docId}:${type}`;
    studioCache.set('summary', 'activeType', type);
    studioCache.set('summary', 'activeDocumentId', docId);

    // If already generated for (subjectId, documentId, mode) and not forced to regenerate, render from cache
    const cachedData = studioCache.get('summary', cacheKey);
    if (cachedData && !forceRegenerate) {
        renderSummaryData(type, cachedData);
        return;
    }

    const selectEl = document.getElementById("summary-document-select");
    const docLabel = docId === 'all'
        ? 'all uploaded documents'
        : (selectEl?.selectedOptions?.[0]?.textContent || 'selected document');

    box.innerHTML = `
        <div class="text-center py-16 text-slate-400">
            <div class="w-12 h-12 rounded-2xl bg-indigo-500/10 text-indigo-400 flex items-center justify-center text-xl mx-auto mb-4 animate-bounce border border-indigo-500/20">
                <i class="fa-solid fa-book-open"></i>
            </div>
            <h4 class="text-base font-bold text-white">Generating ${type.toUpperCase()} Summary...</h4>
            <p class="text-xs text-slate-400 mt-1">Grounding key facts from ${escapeHtml(docLabel)} and formulating revision points.</p>
        </div>
    `;

    try {
        const payload = { type };
        if (docId && docId !== 'all') {
            payload.documentId = docId;
        }
        const res = await axios.post(`/api/study/summary/${subjectId}`, payload);
        const data = res.data;

        // Persist in subject cache keyed by (documentId, mode)
        studioCache.set('summary', cacheKey, {
            summary: data.summary,
            sources: data.sources || [],
            documentId: data.documentId || docId,
            documentName: data.documentName || docLabel,
            generatedAt: new Date().toISOString()
        });

        renderSummaryData(type, data);
        showToast("Summary synthesized successfully", "success");
        awardGamificationXP('summary_generated');
    } catch (err) {
        box.innerHTML = `
            <div class="p-6 bg-red-500/10 border border-red-500/30 rounded-2xl text-center text-red-300 text-xs">
                ${err.response?.data?.message || "Failed to generate summary. Please ensure notes are uploaded."}
            </div>
        `;
    }
}

// ---------------- TAB 3: Interactive 3D Flashcards (Modern Dark Tech Theme) ----------------
let flashcardsDeck = [];
let currentCardIndex = 0;
let isFlipped = false;

async function generateFlashcardsDeck() {
    const stage = document.getElementById("flashcard-stage");
    const btn = document.getElementById("btn-gen-flashcards");
    if (!stage) return;

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner animate-spin"></i><span>Generating...</span>`;
    }

    stage.innerHTML = `
        <div class="text-center py-16 text-slate-400">
            <div class="w-12 h-12 rounded-2xl bg-indigo-500/10 text-indigo-400 flex items-center justify-center text-xl mx-auto mb-4 animate-spin border border-indigo-500/20">
                <i class="fa-solid fa-arrows-rotate"></i>
            </div>
            <h4 class="text-base font-bold text-white">Generating Study Flashcards...</h4>
            <p class="text-xs text-slate-400 mt-1">Extracting high-yield concepts & concise answers.</p>
        </div>
    `;

    try {
        const res = await axios.post(`/api/study/flashcards/${subjectId}`, { count: 8 });
        flashcardsDeck = res.data.flashcards || [];
        currentCardIndex = 0;
        isFlipped = false;

        if (flashcardsDeck.length === 0) {
            stage.innerHTML = `<div class="text-xs text-red-400">No flashcards could be generated from the notes.</div>`;
            return;
        }

        studioCache.set('flashcards', 'deck', flashcardsDeck);
        studioCache.set('flashcards', 'index', currentCardIndex);

        renderCurrentFlashcard();
        showToast(`Generated ${flashcardsDeck.length} flashcards!`, "success");
        awardGamificationXP('flashcards_reviewed');
    } catch (err) {
        stage.innerHTML = `
            <div class="p-6 bg-red-500/10 border border-red-500/30 rounded-2xl text-center text-red-300 text-xs">
                ${err.response?.data?.message || "Failed to generate flashcards. Please upload notes first."}
            </div>
        `;
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-arrows-rotate text-xs"></i><span>Generate Card Deck</span>`;
        }
    }
}

function restoreFlashcardsTab() {
    if (flashcardsDeck && flashcardsDeck.length > 0) {
        renderCurrentFlashcard();
        return;
    }
    const cached = studioCache.get('flashcards');
    if (cached && Array.isArray(cached.deck) && cached.deck.length > 0) {
        flashcardsDeck = cached.deck;
        currentCardIndex = cached.index || 0;
        renderCurrentFlashcard();
    }
}

function renderCurrentFlashcard() {
    const stage = document.getElementById("flashcard-stage");
    if (!stage || flashcardsDeck.length === 0) return;

    const card = flashcardsDeck[currentCardIndex];
    isFlipped = false;

    stage.innerHTML = `
        <div class="w-full max-w-xl flex flex-col items-center">
            
            <div class="w-full flex items-center justify-between text-xs text-slate-400 mb-3 px-2">
                <span class="font-bold text-white font-mono">Card ${currentCardIndex + 1} of ${flashcardsDeck.length}</span>
                <span class="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
                    ${card.category || 'High-Yield Concept'}
                </span>
            </div>

            <!-- 3D Perspective Card in Dark Tech Theme -->
            <div class="perspective-1000 w-full cursor-pointer" onclick="flipFlashcard()">
                <div id="flashcard-inner" class="transform-style-3d relative w-full min-h-[260px] rounded-2xl transition-transform duration-500 shadow-2xl border border-slate-800 bg-[#0b0f19]">
                    
                    <!-- Front -->
                    <div class="backface-hidden absolute inset-0 rounded-2xl p-8 flex flex-col justify-between bg-gradient-to-br from-[#0f172a] via-[#0b0f19] to-[#080c14] border border-slate-800">
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-bold uppercase tracking-wider text-indigo-400 flex items-center gap-1.5 font-mono">
                                <i class="fa-regular fa-circle-question"></i>
                                <span>Question / Concept</span>
                            </span>
                            <span class="text-[11px] text-slate-500 font-mono">Click to flip &bull; Space</span>
                        </div>
                        <div class="text-center my-auto py-4">
                            <h3 class="text-lg sm:text-xl font-bold text-white leading-snug">
                                ${escapeHtml(card.front)}
                            </h3>
                        </div>
                        <div class="text-center text-xs text-slate-400 font-medium">
                            <span>Source: ${card.citation || 'Subject Notes'}</span>
                        </div>
                    </div>

                    <!-- Back -->
                    <div class="backface-hidden rotate-y-180 absolute inset-0 rounded-2xl p-8 flex flex-col justify-between bg-gradient-to-br from-indigo-950/40 via-[#0b0f19] to-[#080c14] border border-indigo-500/40">
                        <div class="flex items-center justify-between">
                            <span class="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5 font-mono">
                                <i class="fa-solid fa-circle-check"></i>
                                <span>Explanation</span>
                            </span>
                            <span class="text-[11px] text-slate-500 font-mono">Click to flip back</span>
                        </div>
                        <div class="my-auto py-4">
                            <p class="text-sm sm:text-base font-medium text-slate-200 leading-relaxed text-center">
                                ${escapeHtml(card.back)}
                            </p>
                        </div>
                        <div class="text-center text-xs text-indigo-300 font-semibold font-mono">
                            <span>Citation: ${card.citation || 'Document'}</span>
                        </div>
                    </div>

                </div>
            </div>

            <!-- Flashcard Control Bar -->
            <div class="flex items-center gap-3 mt-6">
                <button onclick="prevFlashcard()" class="w-10 h-10 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 flex items-center justify-center transition-colors" ${currentCardIndex === 0 ? 'disabled opacity-40' : ''} title="Previous Card">
                    <i class="fa-solid fa-arrow-left"></i>
                </button>
                <button onclick="flipFlashcard()" class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-600 hover:from-indigo-600 hover:to-violet-700 text-white font-semibold text-xs transition-all shadow-md shadow-indigo-500/20 inline-flex items-center gap-2">
                    <i class="fa-solid fa-arrows-rotate text-xs"></i>
                    <span>Flip Card (Space)</span>
                </button>
                <button onclick="nextFlashcard()" class="w-10 h-10 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 flex items-center justify-center transition-colors" ${currentCardIndex === flashcardsDeck.length - 1 ? 'disabled opacity-40' : ''} title="Next Card">
                    <i class="fa-solid fa-arrow-right"></i>
                </button>
            </div>

        </div>
    `;
}

function flipFlashcard() {
    const inner = document.getElementById("flashcard-inner");
    if (!inner) return;
    isFlipped = !isFlipped;
    if (isFlipped) {
        inner.classList.add("rotate-y-180");
    } else {
        inner.classList.remove("rotate-y-180");
    }
}

function nextFlashcard() {
    if (currentCardIndex < flashcardsDeck.length - 1) {
        currentCardIndex++;
        studioCache.set('flashcards', 'index', currentCardIndex);
        renderCurrentFlashcard();
    }
}

function prevFlashcard() {
    if (currentCardIndex > 0) {
        currentCardIndex--;
        studioCache.set('flashcards', 'index', currentCardIndex);
        renderCurrentFlashcard();
    }
}

window.addEventListener("keydown", (e) => {
    const flashcardStage = document.getElementById("tab-content-flashcards");
    if (flashcardStage && !flashcardStage.classList.contains("hidden")) {
        if (e.code === "Space") {
            e.preventDefault();
            flipFlashcard();
        } else if (e.code === "ArrowRight") {
            nextFlashcard();
        } else if (e.code === "ArrowLeft") {
            prevFlashcard();
        }
    }
});

// ---------------- TAB 4: Interactive Quiz Arena (Modern Dark Tech Theme) ----------------
let currentQuiz = [];
let quizIndex = 0;
let userScore = 0;
let answeredQuestions = new Set();

async function startInteractiveQuiz() {
    const arena = document.getElementById("quiz-arena");
    const btn = document.getElementById("btn-start-quiz");
    if (!arena) return;

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner animate-spin"></i><span>Generating Quiz...</span>`;
    }

    arena.innerHTML = `
        <div class="text-center py-16 text-slate-400">
            <div class="w-12 h-12 rounded-2xl bg-indigo-500/10 text-indigo-400 flex items-center justify-center text-xl mx-auto mb-4 animate-bounce border border-indigo-500/20">
                <i class="fa-solid fa-bullseye"></i>
            </div>
            <h4 class="text-base font-bold text-white">Generating 5 Practice Questions...</h4>
            <p class="text-xs text-slate-400 mt-1">Grounding questions and options directly in your notes.</p>
        </div>
    `;

    try {
        const res = await axios.post(`/api/questions/mcq/${subjectId}`);
        currentQuiz = res.data.questions || [];
        quizIndex = 0;
        userScore = 0;
        answeredQuestions = new Set();

        if (currentQuiz.length === 0) {
            arena.innerHTML = `<div class="text-xs text-red-400 text-center py-10">No questions generated. Please verify notes are uploaded.</div>`;
            return;
        }

        studioCache.set('quiz', 'data', { quiz: currentQuiz, index: quizIndex, score: userScore, answered: Array.from(answeredQuestions) });
        renderQuizQuestion();
        showToast("Practice Assessment Ready!", "success");
    } catch (err) {
        arena.innerHTML = `
            <div class="p-6 bg-red-500/10 border border-red-500/30 rounded-2xl text-center text-red-300 text-xs">
                ${err.response?.data?.message || "Failed to generate quiz. Please ensure notes are uploaded."}
            </div>
        `;
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-play text-xs"></i><span>Generate New Quiz (5 MCQs)</span>`;
        }
    }
}

function restoreQuizTab() {
    const arena = document.getElementById("quiz-arena");
    if (!arena) return;
    if (currentQuiz && currentQuiz.length > 0) {
        if (quizIndex >= currentQuiz.length) {
            renderQuizCompleted();
        } else {
            renderQuizQuestion();
        }
        return;
    }
    const cached = studioCache.get('quiz', 'data');
    if (cached && Array.isArray(cached.quiz) && cached.quiz.length > 0) {
        currentQuiz = cached.quiz;
        quizIndex = cached.index || 0;
        userScore = cached.score || 0;
        answeredQuestions = new Set(cached.answered || []);
        if (quizIndex >= currentQuiz.length) {
            renderQuizCompleted();
        } else {
            renderQuizQuestion();
        }
    }
}

function renderQuizQuestion() {
    const arena = document.getElementById("quiz-arena");
    if (!arena || currentQuiz.length === 0) return;

    if (quizIndex >= currentQuiz.length) {
        renderQuizCompleted();
        return;
    }

    const q = currentQuiz[quizIndex];
    const progressPercent = ((quizIndex + 1) / currentQuiz.length) * 100;

    arena.innerHTML = `
        <div class="max-w-2xl mx-auto">
            
            <div class="flex items-center justify-between text-xs text-slate-400 mb-2">
                <span class="font-bold text-white font-mono">Question ${quizIndex + 1} of ${currentQuiz.length}</span>
                <span class="font-semibold text-indigo-400 font-mono">Score: ${userScore}/${quizIndex}</span>
            </div>
            <div class="w-full bg-slate-800 rounded-full h-2 mb-6 overflow-hidden">
                <div class="bg-gradient-to-r from-indigo-500 to-violet-600 h-2 rounded-full transition-all duration-300" style="width: ${progressPercent}%"></div>
            </div>

            <!-- Question Card in Dark Tech Theme -->
            <div class="bg-[#0b0f19] border border-slate-800 rounded-2xl p-6 mb-5 shadow-xl">
                <div class="flex items-center justify-between text-xs text-slate-400 mb-2">
                    <span class="font-bold uppercase tracking-wider text-indigo-400 text-[10px] font-mono">MCQ Drill</span>
                    <span class="font-mono text-[11px]">Citation: ${q.citation || 'Notes'}</span>
                </div>
                <h3 class="text-base sm:text-lg font-bold text-white leading-snug">
                    ${escapeHtml(q.question)}
                </h3>
            </div>

            <!-- Options Grid -->
            <div class="space-y-3" id="quiz-options-container">
                ${['A', 'B', 'C', 'D'].map((letter, i) => {
                    const optText = q.options ? q.options[i] : '';
                    return `
                        <button onclick="handleOptionSelect('${letter}', ${i})" id="opt-btn-${letter}" class="quiz-option-btn w-full p-4 rounded-xl border border-slate-800 hover:border-indigo-500/60 bg-[#0b0f19] hover:bg-slate-800/60 text-left flex items-start gap-3 transition-all">
                            <span class="w-6 h-6 rounded-md bg-slate-800 text-indigo-400 flex items-center justify-center text-xs font-bold flex-shrink-0 font-mono">
                                ${letter}
                            </span>
                            <span class="text-sm font-medium text-slate-200 self-center">
                                ${escapeHtml(optText)}
                            </span>
                        </button>
                    `;
                }).join('')}
            </div>

            <div id="quiz-feedback-box" class="mt-6 hidden"></div>

        </div>
    `;
}

function handleOptionSelect(chosenLetter, optionIndex) {
    if (answeredQuestions.has(quizIndex)) return;
    answeredQuestions.add(quizIndex);

    const q = currentQuiz[quizIndex];
    const correctLetter = String(q.correct || '').toUpperCase().trim();
    const isCorrect = chosenLetter === correctLetter;

    if (isCorrect) {
        userScore++;
    }

    studioCache.set('quiz', 'data', { quiz: currentQuiz, index: quizIndex, score: userScore, answered: Array.from(answeredQuestions) });

    ['A', 'B', 'C', 'D'].forEach(letter => {
        const btn = document.getElementById(`opt-btn-${letter}`);
        if (btn) {
            btn.disabled = true;
            if (letter === correctLetter) {
                btn.className = 'w-full p-4 rounded-xl border-2 border-emerald-500 bg-emerald-500/10 text-left flex items-start gap-3 transition-all';
                btn.querySelector('span:first-child').className = 'w-6 h-6 rounded-md bg-emerald-600 text-white flex items-center justify-center text-xs font-bold flex-shrink-0';
            } else if (letter === chosenLetter && !isCorrect) {
                btn.className = 'w-full p-4 rounded-xl border-2 border-red-500 bg-red-500/10 text-left flex items-start gap-3 transition-all';
                btn.querySelector('span:first-child').className = 'w-6 h-6 rounded-md bg-red-600 text-white flex items-center justify-center text-xs font-bold flex-shrink-0';
            } else {
                btn.className = 'w-full p-4 rounded-xl border border-slate-800 bg-[#0b0f19] opacity-40 text-left flex items-start gap-3';
            }
        }
    });

    const feedbackBox = document.getElementById("quiz-feedback-box");
    if (feedbackBox) {
        feedbackBox.classList.remove('hidden');
        feedbackBox.innerHTML = `
            <div class="p-4 rounded-xl ${isCorrect ? 'bg-emerald-500/10 border border-emerald-500/30 text-emerald-200' : 'bg-red-500/10 border border-red-500/30 text-red-200'} mb-4">
                <div class="flex items-center gap-2 font-bold text-sm mb-1">
                    <i class="fa-solid ${isCorrect ? 'fa-circle-check text-emerald-400' : 'fa-circle-xmark text-red-400'}"></i>
                    <span>${isCorrect ? 'Correct!' : `Incorrect. Correct answer is option ${correctLetter}.`}</span>
                </div>
                <p class="text-xs text-slate-300 leading-relaxed">${escapeHtml(q.explanation || '')}</p>
            </div>
            <div class="flex justify-end">
                <button onclick="quizNext()" class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-600 hover:from-indigo-600 hover:to-violet-700 text-white font-semibold text-xs shadow-md shadow-indigo-500/20 transition-all inline-flex items-center gap-2">
                    <span>${quizIndex === currentQuiz.length - 1 ? 'View Final Results' : 'Next Question'}</span>
                    <i class="fa-solid fa-arrow-right text-xs"></i>
                </button>
            </div>
        `;
    }
}

function quizNext() {
    quizIndex++;
    studioCache.set('quiz', 'data', { quiz: currentQuiz, index: quizIndex, score: userScore, answered: Array.from(answeredQuestions) });
    renderQuizQuestion();
}

function renderQuizCompleted() {
    const arena = document.getElementById("quiz-arena");
    if (!arena) return;

    const percentage = Math.round((userScore / currentQuiz.length) * 100);
    awardGamificationXP('quiz_completed', percentage);

    if (typeof confetti === 'function' && percentage >= 60) {
        confetti({
            particleCount: 100,
            spread: 70,
            origin: { y: 0.6 }
        });
    }

    let badgeText = 'Mastery Achieved';
    let badgeColor = 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20';
    if (percentage < 60) {
        badgeText = 'Review Recommended';
        badgeColor = 'bg-amber-500/10 text-amber-400 border border-amber-500/20';
    }

    arena.innerHTML = `
        <div class="max-w-md mx-auto text-center py-8 bg-slate-900 border border-slate-800 rounded-2xl p-8 shadow-2xl">
            <div class="w-14 h-14 rounded-2xl ${percentage >= 60 ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 'bg-amber-500/10 text-amber-400 border border-amber-500/20'} flex items-center justify-center text-2xl mx-auto mb-3">
                <i class="fa-solid ${percentage >= 60 ? 'fa-trophy' : 'fa-graduation-cap'}"></i>
            </div>
            <span class="inline-block px-3 py-1 rounded-full text-xs font-semibold ${badgeColor} mb-2 font-mono">
                ${badgeText}
            </span>
            <h3 class="text-xl font-bold text-white">Quiz Completed!</h3>
            <div class="my-5">
                <div class="text-5xl font-extrabold text-white font-mono">${percentage}%</div>
                <div class="text-xs text-slate-400 mt-1">You answered ${userScore} out of ${currentQuiz.length} questions correctly.</div>
            </div>
            <div class="flex justify-center gap-3">
                <button onclick="startInteractiveQuiz()" class="px-4 py-2.5 rounded-xl bg-gradient-to-r from-indigo-500 to-violet-600 hover:from-indigo-600 hover:to-violet-700 text-white font-semibold text-xs shadow-md shadow-indigo-500/20 transition-all">
                    Try Another Quiz
                </button>
                <button onclick="switchTab('flashcards')" class="px-4 py-2.5 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-300 font-semibold text-xs transition-colors">
                    Review Flashcards
                </button>
            </div>
        </div>
    `;
}

// ---------------- TAB 5: Short Answer Drills (Modern Dark Tech Theme) ----------------
function renderShortAnswerQuestions(questions) {
    const container = document.getElementById("short-answer-container");
    if (!container) return;

    container.innerHTML = questions.map((q, idx) => `
        <div class="bg-[#0b0f19] border border-slate-800 rounded-2xl p-5 shadow-xl">
            <div class="flex items-center justify-between text-xs text-slate-400 mb-2">
                <span class="font-bold text-indigo-400 text-[10px] uppercase font-mono">Question ${idx + 1}</span>
                <span class="font-mono text-[11px]">Citation: ${q.citation || 'Subject Notes'}</span>
            </div>
            <h4 class="text-sm font-bold text-white mb-3">${escapeHtml(q.question)}</h4>
            
            <details class="group bg-slate-900 border border-slate-800 rounded-xl p-3.5">
                <summary class="cursor-pointer text-xs font-semibold text-indigo-400 hover:text-indigo-300 flex items-center justify-between transition-colors">
                    <span>Reveal Verified Model Answer</span>
                    <i class="fa-solid fa-chevron-down text-[10px] group-open:rotate-180 transition-transform"></i>
                </summary>
                <div class="mt-3 pt-3 border-t border-slate-800 text-xs text-slate-300 leading-relaxed">
                    ${escapeHtml(q.answer)}
                </div>
            </details>
        </div>
    `).join('');
}

function restoreQuestionsTab() {
    const container = document.getElementById("short-answer-container");
    if (!container) return;
    const cached = studioCache.get('short_answers', 'questions');
    if (Array.isArray(cached) && cached.length > 0) {
        renderShortAnswerQuestions(cached);
    }
}

async function generateShortAnswerDrill() {
    const container = document.getElementById("short-answer-container");
    const btn = document.getElementById("btn-gen-short");
    if (!container) return;

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner animate-spin"></i><span>Generating...</span>`;
    }

    container.innerHTML = `
        <div class="text-center py-16 text-slate-400">
            <div class="w-12 h-12 rounded-2xl bg-indigo-500/10 text-indigo-400 flex items-center justify-center text-xl mx-auto mb-4 animate-spin border border-indigo-500/20">
                <i class="fa-solid fa-arrows-rotate"></i>
            </div>
            <h4 class="text-base font-bold text-white">Generating Conceptual Questions...</h4>
            <p class="text-xs text-slate-400 mt-1">Formulating 3 comprehensive short-answer exam questions.</p>
        </div>
    `;

    try {
        const res = await axios.post(`/api/questions/short/${subjectId}`);
        const questions = res.data.questions || [];

        if (questions.length === 0) {
            container.innerHTML = `<div class="text-xs text-red-400 text-center py-8">No short-answer questions generated.</div>`;
            return;
        }

        studioCache.set('short_answers', 'questions', questions);
        renderShortAnswerQuestions(questions);
        showToast("Short answers generated", "success");
    } catch (err) {
        container.innerHTML = `
            <div class="p-6 bg-red-500/10 border border-red-500/30 rounded-2xl text-center text-red-300 text-xs">
                ${err.response?.data?.message || "Failed to generate short answers. Please ensure notes are uploaded."}
            </div>
        `;
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-arrows-rotate text-xs"></i><span>Generate Short Answers</span>`;
        }
    }
}

// ---------------- TAB 6: Research Paper Studio (Modern Dark Tech Theme) ----------------
function renderResearchData(mode, data) {
    const box = document.getElementById("research-result-box");
    if (!box) return;

    const modeLabels = {
        breakdown: 'Comprehensive Paper Breakdown',
        methodology: 'Methodology & Architecture Deep-Dive',
        critique: 'Critical Peer-Review Critique',
        citations: 'BibTeX, IEEE & APA Citations'
    };

    const filenamePill = data.filename ? `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0b0f19] border border-slate-800 text-xs text-slate-300">
            <i class="fa-solid fa-file-pdf text-red-400 text-xs"></i>
            <span class="font-mono text-[11px] truncate max-w-[260px]">${data.filename}</span>
        </span>
    ` : '';

    const copyBtn = `
        <div class="flex items-center gap-2">
            <button onclick="requestResearch('${mode}', true)" title="Regenerate research analysis" class="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-indigo-300 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors font-medium">
                <i class="fa-solid fa-arrows-rotate text-xs"></i>
                <span>Regenerate</span>
            </button>
            <button onclick="copyToClipboard(document.getElementById('research-markdown-content').innerText)" class="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors font-medium">
                <i class="fa-regular fa-copy"></i>
                <span>Copy Analysis</span>
            </button>
        </div>
    `;

    box.innerHTML = `
        <div class="space-y-4">
            <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between pb-3 border-b border-slate-800 gap-2">
                <div class="flex items-center gap-2">
                    <span class="text-xs font-bold text-indigo-400 uppercase tracking-wider font-mono">${modeLabels[mode] || mode}</span>
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-mono">Ready</span>
                    ${filenamePill}
                </div>
                <div>${copyBtn}</div>
            </div>
            
            <div id="research-markdown-content" class="prose-dark text-sm text-slate-200 leading-relaxed bg-[#0b0f19]/80 p-6 sm:p-8 rounded-2xl border border-slate-800 shadow-xl">
                ${renderMarkdown(data.result || data.message || 'No analysis available.')}
            </div>
        </div>
    `;

    renderChatMathInContainer(document.getElementById('research-markdown-content'));
    triggerMermaid();
}

function restoreResearchTab() {
    const cached = studioCache.get('research');
    if (!cached) return;
    const activeMode = cached.activeMode || 'breakdown';
    if (cached[activeMode]) {
        const modes = ['breakdown', 'methodology', 'critique', 'citations'];
        modes.forEach(m => {
            const b = document.getElementById(`btn-res-${m}`);
            if (b) {
                if (m === activeMode) {
                    b.className = 'research-mode-btn active px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 text-white shadow-sm flex items-center gap-1.5';
                } else {
                    b.className = 'research-mode-btn px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-white transition-colors flex items-center gap-1.5';
                }
            }
        });
        renderResearchData(activeMode, cached[activeMode]);
    }
}

async function requestResearch(mode = 'breakdown', forceRegenerate = false) {
    const box = document.getElementById("research-result-box");
    if (!box) return;

    const modes = ['breakdown', 'methodology', 'critique', 'citations'];
    modes.forEach(m => {
        const b = document.getElementById(`btn-res-${m}`);
        if (b) {
            if (m === mode) {
                b.className = 'research-mode-btn active px-3.5 py-2 rounded-lg text-xs font-semibold bg-gradient-to-r from-indigo-500 to-violet-600 text-white shadow-md shadow-indigo-500/20 flex items-center gap-1.5 whitespace-nowrap transition-all';
            } else {
                b.className = 'research-mode-btn px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-400 hover:text-white hover:bg-slate-800/60 transition-all flex items-center gap-1.5 whitespace-nowrap';
            }
        }
    });

    studioCache.set('research', 'activeMode', mode);

    const cachedData = studioCache.get('research', mode);
    if (cachedData && !forceRegenerate) {
        renderResearchData(mode, cachedData);
        return;
    }

    const modeLabels = {
        breakdown: 'Comprehensive Paper Breakdown',
        methodology: 'Methodology & Architecture Deep-Dive',
        critique: 'Critical Peer-Review Critique',
        citations: 'BibTeX, IEEE & APA Citations'
    };

    box.innerHTML = `
        <div class="text-center py-16 text-slate-400">
            <div class="w-12 h-12 rounded-2xl bg-indigo-500/10 text-indigo-400 flex items-center justify-center text-xl mx-auto mb-4 animate-spin border border-indigo-500/20">
                <i class="fa-solid fa-microscope"></i>
            </div>
            <h4 class="text-base font-bold text-white">Analyzing Research Paper (${modeLabels[mode] || mode})...</h4>
            <p class="text-xs text-slate-400 mt-1 max-w-sm mx-auto">Extracting citations, inspecting diagrams, synthesizing methodology, and evaluating rigor.</p>
        </div>
    `;

    try {
        const res = await axios.post(`/api/study/research/${subjectId}`, { mode });
        const data = res.data;

        studioCache.set('research', mode, {
            result: data.result || data.message || '',
            filename: data.filename || '',
            generatedAt: new Date().toISOString()
        });

        renderResearchData(mode, data);
        showToast("Research analysis completed successfully", "success");
        awardGamificationXP('research_analyzed');
    } catch (err) {
        box.innerHTML = `
            <div class="p-6 bg-red-500/10 border border-red-500/30 rounded-2xl text-center text-red-300 text-xs">
                ${err.response?.data?.message || "Failed to analyze research paper. Please upload a research paper above."}
            </div>
        `;
    }
}

// ---------------- Dedicated Research Paper Upload & Info ----------------
async function handleResearchPaperUpload(file) {
    if (!file) return;

    const btn = document.getElementById("btn-upload-research-paper");
    const btnText = document.getElementById("btn-upload-research-text");
    const nameEl = document.getElementById("research-paper-name");

    const formData = new FormData();
    formData.append("researchPaper", file);

    try {
        if (btn) btn.disabled = true;
        if (btnText) btnText.innerText = "Processing Paper...";
        showToast("Uploading dedicated research paper...", "info");

        const res = await axios.post(`/api/study/research/upload/${subjectId}`, formData, {
            headers: { "Content-Type": "multipart/form-data" }
        });

        showToast("Research paper uploaded successfully!", "success");
        studioCache.clear('research');
        if (nameEl) {
            nameEl.innerText = file.name;
            nameEl.className = "font-mono text-xs text-emerald-300 bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-800/60 truncate max-w-[260px] sm:max-w-md";
        }
        if (btnText) btnText.innerText = "Replace Dedicated Paper";

        // Trigger paper breakdown automatically after upload
        requestResearch('breakdown', true);
    } catch (err) {
        showToast(err.response?.data?.message || "Failed to upload research paper.", "error");
    } finally {
        if (btn) btn.disabled = false;
        const input = document.getElementById("research-paper-file-input");
        if (input) input.value = "";
    }
}

async function loadResearchPaperInfo() {
    const nameEl = document.getElementById("research-paper-name");
    const btnText = document.getElementById("btn-upload-research-text");
    if (!nameEl) return;

    try {
        const res = await axios.get(`/api/study/research/paper/${subjectId}`);
        const paper = res.data.paper;
        if (paper && paper.name) {
            nameEl.innerText = paper.name;
            nameEl.className = "font-mono text-xs text-emerald-300 bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-800/60 truncate max-w-[260px] sm:max-w-md";
            if (btnText) btnText.innerText = "Replace Dedicated Paper";
        } else {
            nameEl.innerText = "No separate paper uploaded";
            nameEl.className = "font-mono text-xs text-indigo-300 bg-indigo-950/60 px-2 py-0.5 rounded border border-indigo-800/60 truncate max-w-[260px] sm:max-w-md";
            if (btnText) btnText.innerText = "Upload Dedicated Paper";
        }
    } catch (e) {
        console.warn("Could not fetch research paper info:", e);
    }
}

// ---------------- Initialize Studio ----------------
function initStudio() {
    loadDocuments();
    renderMessages();
    restoreSummaryTab();
    restoreFlashcardsTab();
    restoreQuizTab();
    restoreQuestionsTab();
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initStudio);
} else {
    initStudio();
}

// ---------------- Evidence-First Citation & Visual Inspector ----------------
function openEvidenceItem(messageIdx, evidenceIdx) {
    const msg = messages[messageIdx];
    if (!msg || !msg.evidence || !msg.evidence[evidenceIdx]) return;
    const ev = msg.evidence[evidenceIdx];
    if (typeof AskMyNotesVisuals !== "undefined") {
        AskMyNotesVisuals.openInspector({
            evidence_id: ev.evidence_id || `ev-${evidenceIdx + 1}`,
            document_id: ev.document_id || null,
            filename: ev.source || ev.filename || "Document",
            page_number: ev.page_number || null,
            slide_number: ev.slide_number || null,
            element_type: ev.element_type || "text_block",
            source_origin: ev.source_origin || "native",
            bounding_box: ev.bounding_box || null,
            excerpt: ev.text || ev.excerpt || "",
            score: ev.score,
            visual_asset_id: ev.visual_asset_id || null,
            visual_asset_url: ev.visual_asset_url || null,
            citation_tag: ev.citation_tag || `EV-${evidenceIdx + 1}`,
            validation_status: "verified",
        });
    }
}

function closeCitationInspector() {
    if (typeof AskMyNotesVisuals !== "undefined") {
        AskMyNotesVisuals.closeInspector();
    }
}

// ---------------- Gamification Notifications Disabled ----------------
async function awardGamificationXP(action, score = 0) {
    // User requested removal of gamification popups and badges
    return;
}

// ---------------- Initialize Responsive Sidebar State ----------------
(function initSidebarState() {
    try {
        const savedCollapsed = localStorage.getItem("AskMyNotes_sidebar_collapsed");
        const sidebar = document.getElementById("doc-sidebar-pane");
        const toggleIcon = document.getElementById("sidebar-toggle-icon");
        if (window.innerWidth >= 1024 && savedCollapsed === "true" && sidebar) {
            sidebar.classList.add("desktop-collapsed");
            if (toggleIcon) {
                toggleIcon.className = "fa-solid fa-angles-right text-indigo-400 group-hover:text-indigo-300 transition-transform";
            }
        }
    } catch (e) {}

    // Press Escape to dismiss mobile drawer
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && window.innerWidth < 1024) {
            toggleDocSidebar(false);
        }
    });

    // Close mobile drawer on window resize to desktop
    window.addEventListener("resize", () => {
        if (window.innerWidth >= 1024) {
            const sidebar = document.getElementById("doc-sidebar-pane");
            const backdrop = document.getElementById("sidebar-backdrop");
            if (sidebar && sidebar.classList.contains("mobile-open")) {
                sidebar.classList.remove("mobile-open");
                if (backdrop) {
                    backdrop.classList.remove("visible-backdrop");
                    backdrop.classList.add("hidden-backdrop");
                }
                document.body.style.overflow = "";
            }
        }
    });
})();

