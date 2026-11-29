import React, { useEffect, useState } from 'react';
import {
  Upload,
  RefreshCw,
  Trash2,
  FileText,
  Microscope,
  Send,
  GitBranch,
} from 'lucide-react';
import {
  listResearchPapers,
  uploadResearchPaper,
  getResearchPaperDetail,
  uploadResearchPaperVersion,
  retryResearchPaper,
  deleteResearchPaper,
  runOrReopenResearchAnalysis,
  queryPaperRag,
  ResearchPaperSummary,
  ResearchPaperDetail,
  ResearchAnalysis,
  RAGQueryResponse,
} from '../services/api';
import { EvidenceCitationPills } from '../components/EvidenceCitationInspector';
import { VisualAnswerGallery } from '../components/VisualAnswerGallery';

const MODES = [
  { id: 'breakdown', label: 'Paper Breakdown' },
  { id: 'methodology', label: 'Methodology' },
  { id: 'critique', label: 'Peer Critique' },
  { id: 'citations', label: 'BibTeX Citations' },
];

export const ResearchStudio: React.FC = () => {
  const [papers, setPapers] = useState<ResearchPaperSummary[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<ResearchPaperDetail | null>(null);
  const [activeMode, setActiveMode] = useState<string>('breakdown');
  const [activeAnalysis, setActiveAnalysis] = useState<ResearchAnalysis | null>(null);
  const [qaQuery, setQaQuery] = useState('');
  const [qaResult, setQaResult] = useState<RAGQueryResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPapers = async (focusId?: string) => {
    try {
      setError(null);
      const list = await listResearchPapers();
      setPapers(list);
      const targetId = focusId || selectedDetail?.document.id || list[0]?.document.id;
      if (targetId) {
        const detail = await getResearchPaperDetail(targetId);
        setSelectedDetail(detail);
        const existing = detail.analyses.find(
          (a) => a.analysis_mode === activeMode && a.status === 'completed'
        );
        setActiveAnalysis(existing || null);
      } else {
        setSelectedDetail(null);
        setActiveAnalysis(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load papers');
    }
  };

  useEffect(() => {
    loadPapers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const doc = await uploadResearchPaper(file);
      await loadPapers(doc.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleNewVersion = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedDetail) return;
    setBusy(true);
    try {
      await uploadResearchPaperVersion(selectedDetail.document.id, file);
      await loadPapers(selectedDetail.document.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Version upload failed');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleAnalyze = async (mode: string, forceRegenerate = false) => {
    if (!selectedDetail) return;
    setActiveMode(mode);
    setBusy(true);
    setError(null);
    try {
      const res = await runOrReopenResearchAnalysis(
        selectedDetail.document.id,
        mode,
        forceRegenerate
      );
      setActiveAnalysis(res);
      const refreshed = await getResearchPaperDetail(selectedDetail.document.id);
      setSelectedDetail(refreshed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDetail || !qaQuery.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await queryPaperRag(selectedDetail.document.id, qaQuery.trim());
      setQaResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'RAG query failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (paperId: string) => {
    setBusy(true);
    try {
      await deleteResearchPaper(paperId);
      await loadPapers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async (paperId: string) => {
    setBusy(true);
    try {
      await retryResearchPaper(paperId);
      await loadPapers(paperId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Retry failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div
        style={{
          backgroundColor: '#0f172a',
          border: '1px solid #1e293b',
          borderRadius: '8px',
          padding: '1.25rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <Microscope size={22} color="#a78bfa" />
          <div>
            <h1 style={{ margin: 0, fontSize: '1.15rem', color: '#f8fafc' }}>
              Global Research Studio
            </h1>
            <p style={{ margin: 0, fontSize: '0.8rem', color: '#94a3b8' }}>
              Subject-independent research paper library, OCR indexing, persisted analyses & visual Q&amp;A.
            </p>
          </div>
        </div>

        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.45rem',
            padding: '0.5rem 0.9rem',
            borderRadius: '6px',
            backgroundColor: '#4f46e5',
            color: '#fff',
            fontSize: '0.8rem',
            fontWeight: 600,
            cursor: busy ? 'not-allowed' : 'pointer',
          }}
        >
          <Upload size={14} />
          <span>{busy ? 'Working...' : 'Upload Research Paper'}</span>
          <input type="file" hidden onChange={handleUpload} disabled={busy} />
        </label>
      </div>

      {error && (
        <div
          style={{
            padding: '0.75rem 1rem',
            borderRadius: '6px',
            backgroundColor: '#450a0a',
            border: '1px solid #991b1b',
            color: '#fecaca',
            fontSize: '0.8rem',
          }}
        >
          {error}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '280px 1fr', gap: '1rem', alignItems: 'start' }}>
        {/* Left Library */}
        <div
          style={{
            backgroundColor: '#0f172a',
            border: '1px solid #1e293b',
            borderRadius: '8px',
            padding: '1rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.5rem',
          }}
        >
          <div style={{ fontSize: '0.8rem', fontWeight: 600, color: '#cbd5e1', marginBottom: '0.25rem' }}>
            Paper Library ({papers.length})
          </div>
          {papers.length === 0 ? (
            <div style={{ fontSize: '0.78rem', color: '#64748b', padding: '1rem 0' }}>
              No papers uploaded yet.
            </div>
          ) : (
            papers.map((item) => {
              const d = item.document;
              const selected = selectedDetail?.document.id === d.id;
              return (
                <div
                  key={d.id}
                  onClick={() => loadPapers(d.id)}
                  style={{
                    padding: '0.6rem',
                    borderRadius: '6px',
                    border: selected ? '1px solid #6366f1' : '1px solid #1e293b',
                    backgroundColor: selected ? '#1e1b4b' : '#090d16',
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: '0.4rem',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        color: '#f1f5f9',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {d.display_name}
                    </div>
                    <div style={{ fontSize: '0.68rem', color: '#94a3b8', fontFamily: 'monospace' }}>
                      v{d.active_version_number} &bull; {d.processing_status} &bull; {item.analysis_count} analyses
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(d.id);
                    }}
                    style={{ background: 'transparent', border: 'none', color: '#64748b', cursor: 'pointer' }}
                    title="Delete paper"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Right Workspace */}
        <div
          style={{
            backgroundColor: '#0f172a',
            border: '1px solid #1e293b',
            borderRadius: '8px',
            padding: '1.25rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '1rem',
          }}
        >
          {!selectedDetail ? (
            <div style={{ color: '#64748b', fontSize: '0.85rem', padding: '2rem', textAlign: 'center' }}>
              <FileText size={28} style={{ marginBottom: '0.5rem' }} />
              <div>Select or upload a research paper to view persisted analyses and visual evidence.</div>
            </div>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1rem', color: '#f8fafc' }}>
                    {selectedDetail.document.display_name}
                  </h2>
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', fontFamily: 'monospace' }}>
                    Status: {selectedDetail.document.processing_status} &bull; v{selectedDetail.document.active_version_number} &bull; {selectedDetail.evidence_count} evidence items &bull; {selectedDetail.visual_assets.length} visuals
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      padding: '0.35rem 0.65rem',
                      borderRadius: '5px',
                      backgroundColor: '#1e293b',
                      color: '#cbd5e1',
                      fontSize: '0.75rem',
                      cursor: 'pointer',
                    }}
                  >
                    <GitBranch size={13} />
                    New Version
                    <input type="file" hidden onChange={handleNewVersion} disabled={busy} />
                  </label>
                  {selectedDetail.document.processing_status === 'failed' && (
                    <button
                      type="button"
                      onClick={() => handleRetry(selectedDetail.document.id)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        padding: '0.35rem 0.65rem',
                        borderRadius: '5px',
                        backgroundColor: '#78350f',
                        color: '#fde68a',
                        border: 'none',
                        fontSize: '0.75rem',
                        cursor: 'pointer',
                      }}
                    >
                      <RefreshCw size={13} /> Retry
                    </button>
                  )}
                </div>
              </div>

              {/* Analysis Mode Buttons */}
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                {MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => handleAnalyze(m.id, false)}
                    disabled={busy}
                    style={{
                      padding: '0.4rem 0.75rem',
                      borderRadius: '6px',
                      border: '1px solid #334155',
                      backgroundColor: activeMode === m.id ? '#4f46e5' : '#090d16',
                      color: activeMode === m.id ? '#fff' : '#cbd5e1',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {m.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => handleAnalyze(activeMode, true)}
                  disabled={busy}
                  style={{
                    marginLeft: 'auto',
                    padding: '0.4rem 0.75rem',
                    borderRadius: '6px',
                    border: '1px solid #334155',
                    backgroundColor: '#1e293b',
                    color: '#e2e8f0',
                    fontSize: '0.75rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                  }}
                >
                  <RefreshCw size={12} /> Regenerate
                </button>
              </div>

              {activeAnalysis && (
                <div
                  style={{
                    backgroundColor: '#090d16',
                    border: '1px solid #1e293b',
                    borderRadius: '8px',
                    padding: '1rem',
                  }}
                >
                  <div style={{ fontSize: '0.7rem', color: '#94a3b8', fontFamily: 'monospace', marginBottom: '0.5rem' }}>
                    {activeAnalysis.was_cached ? 'Persisted' : 'Newly Generated'} &bull; Revision #{activeAnalysis.revision_number}
                  </div>
                  <div style={{ whiteSpace: 'pre-wrap', fontSize: '0.82rem', color: '#e2e8f0', lineHeight: 1.55 }}>
                    {activeAnalysis.content}
                  </div>
                  <VisualAnswerGallery assets={activeAnalysis.visual_assets} />
                  <EvidenceCitationPills citations={activeAnalysis.citations} />
                </div>
              )}

              {/* Multimodal Paper Q&A */}
              <form onSubmit={handleAsk} style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  type="text"
                  value={qaQuery}
                  onChange={(e) => setQaQuery(e.target.value)}
                  placeholder="Ask about a diagram, table, scanned page, or method in this paper..."
                  style={{
                    flex: 1,
                    backgroundColor: '#090d16',
                    border: '1px solid #334155',
                    borderRadius: '6px',
                    padding: '0.5rem 0.75rem',
                    color: '#f1f5f9',
                    fontSize: '0.8rem',
                  }}
                />
                <button
                  type="submit"
                  disabled={busy}
                  style={{
                    padding: '0.5rem 0.9rem',
                    borderRadius: '6px',
                    border: 'none',
                    backgroundColor: '#6366f1',
                    color: '#fff',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    cursor: 'pointer',
                  }}
                >
                  <Send size={13} /> Ask
                </button>
              </form>

              {qaResult && (
                <div
                  style={{
                    backgroundColor: '#090d16',
                    border: '1px solid #1e293b',
                    borderRadius: '8px',
                    padding: '1rem',
                  }}
                >
                  <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginBottom: '0.4rem' }}>
                    Confidence: {qaResult.confidence}
                  </div>
                  <div style={{ whiteSpace: 'pre-wrap', fontSize: '0.82rem', color: '#e2e8f0', lineHeight: 1.55 }}>
                    {qaResult.answer}
                  </div>
                  <VisualAnswerGallery assets={qaResult.visual_assets} />
                  <EvidenceCitationPills citations={qaResult.citations} />
                </div>
              )}

              {/* Paper Visual Assets */}
              {selectedDetail.visual_assets.length > 0 && (
                <VisualAnswerGallery assets={selectedDetail.visual_assets} />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

