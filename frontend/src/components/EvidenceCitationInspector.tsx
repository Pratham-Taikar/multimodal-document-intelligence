import React, { useState } from 'react';
import { ShieldCheck, X, FileText, Image as ImageIcon } from 'lucide-react';
import { API_BASE_URL } from '../config/env';
import { ValidatedCitation } from '../services/api';

interface CitationPillsProps {
  citations: ValidatedCitation[];
}

export const EvidenceCitationPills: React.FC<CitationPillsProps> = ({ citations }) => {
  const [selected, setSelected] = useState<ValidatedCitation | null>(null);

  if (!citations || citations.length === 0) return null;

  const formatLoc = (c: ValidatedCitation) => {
    if (c.page_number) return `Page ${c.page_number}`;
    if (c.slide_number) return `Slide ${c.slide_number}`;
    return 'Not available';
  };

  const renderBboxOverlay = (bbox?: Record<string, unknown> | null) => {
    if (!bbox || !bbox.normalized) return null;
    const x0 = Number(bbox.x0 ?? 0) * 100;
    const y0 = Number(bbox.y0 ?? 0) * 100;
    const x1 = Number(bbox.x1 ?? 1) * 100;
    const y1 = Number(bbox.y1 ?? 1) * 100;
    const w = Math.max(2, x1 - x0);
    const h = Math.max(2, y1 - y0);
    if (w >= 98 && h >= 98) return null;
    return (
      <div
        style={{
          position: 'absolute',
          left: `${x0}%`,
          top: `${y0}%`,
          width: `${w}%`,
          height: `${h}%`,
          border: '2px solid #f59e0b',
          backgroundColor: 'rgba(245, 158, 11, 0.16)',
          borderRadius: '3px',
          pointerEvents: 'none',
        }}
      />
    );
  };

  return (
    <div style={{ marginTop: '0.75rem', paddingTop: '0.65rem', borderTop: '1px solid #1e293b' }}>
      <div style={{ fontSize: '0.7rem', color: '#94a3b8', fontWeight: 600, marginBottom: '0.4rem' }}>
        Evidence-Backed Citations ({citations.length})
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
        {citations.map((c) => (
          <button
            key={c.evidence_id}
            type="button"
            onClick={() => setSelected(c)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.35rem',
              padding: '0.25rem 0.55rem',
              borderRadius: '6px',
              backgroundColor: '#090d16',
              border: '1px solid #334155',
              color: '#e2e8f0',
              fontSize: '0.72rem',
              cursor: 'pointer',
            }}
          >
            {c.visual_asset_url ? (
              <ImageIcon size={12} color="#a78bfa" />
            ) : (
              <FileText size={12} color="#38bdf8" />
            )}
            <span style={{ color: '#818cf8', fontFamily: 'monospace', fontWeight: 600 }}>
              [{c.citation_tag}]
            </span>
            <span>{c.filename}</span>
            <span style={{ color: '#94a3b8', fontFamily: 'monospace' }}>{formatLoc(c)}</span>
          </button>
        ))}
      </div>

      {selected && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.78)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
            zIndex: 100,
          }}
          onClick={() => setSelected(null)}
        >
          <div
            style={{
              maxWidth: '720px',
              width: '100%',
              backgroundColor: '#0f172a',
              border: '1px solid #1e293b',
              borderRadius: '10px',
              padding: '1.25rem',
              maxHeight: '90vh',
              overflowY: 'auto',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: '0.75rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <ShieldCheck size={18} color="#22c55e" />
                <span style={{ fontWeight: 600, color: '#f8fafc', fontSize: '0.95rem' }}>
                  {selected.filename} ({formatLoc(selected)})
                </span>
                <span
                  style={{
                    fontSize: '0.7rem',
                    padding: '0.15rem 0.4rem',
                    borderRadius: '4px',
                    backgroundColor: '#1e293b',
                    color: '#a5b4fc',
                    fontFamily: 'monospace',
                  }}
                >
                  {selected.source_origin.toUpperCase()}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#94a3b8',
                  cursor: 'pointer',
                }}
              >
                <X size={18} />
              </button>
            </div>

            {selected.visual_asset_url && (
              <div
                style={{
                  backgroundColor: '#020617',
                  border: '1px solid #1e293b',
                  borderRadius: '8px',
                  padding: '0.75rem',
                  display: 'flex',
                  justifyContent: 'center',
                  marginBottom: '0.85rem',
                }}
              >
                <div style={{ position: 'relative', display: 'inline-block' }}>
                  <img
                    src={`${API_BASE_URL}${selected.visual_asset_url}`}
                    alt={selected.filename}
                    style={{ maxHeight: '300px', maxWidth: '100%', objectFit: 'contain', display: 'block' }}
                  />
                  {renderBboxOverlay(selected.bounding_box)}
                </div>
              </div>
            )}

            <div
              style={{
                backgroundColor: '#090d16',
                border: '1px solid #1e293b',
                borderRadius: '6px',
                padding: '0.85rem',
                fontSize: '0.82rem',
                color: '#cbd5e1',
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
              }}
            >
              {selected.excerpt}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

