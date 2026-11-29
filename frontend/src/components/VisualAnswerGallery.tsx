import React from 'react';
import { Image as ImageIcon, ExternalLink } from 'lucide-react';
import { API_BASE_URL } from '../config/env';
import { VisualAsset } from '../services/api';

interface VisualAnswerGalleryProps {
  assets: VisualAsset[];
  onSelectAsset?: (asset: VisualAsset) => void;
}

export const VisualAnswerGallery: React.FC<VisualAnswerGalleryProps> = ({ assets, onSelectAsset }) => {
  if (!assets || assets.length === 0) return null;

  return (
    <div
      style={{
        marginTop: '0.75rem',
        padding: '0.75rem',
        borderRadius: '8px',
        backgroundColor: '#0f172a',
        border: '1px solid #312e81',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '0.5rem',
          fontSize: '0.75rem',
          color: '#c4b5fd',
          fontWeight: 600,
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <ImageIcon size={14} />
          Retrieved Document Visuals ({assets.length})
        </span>
        <span style={{ color: '#94a3b8', fontSize: '0.7rem' }}>Original uploaded document assets</span>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: '0.75rem',
        }}
      >
        {assets.map((asset) => {
          const locator = asset.page_number
            ? `Page ${asset.page_number}`
            : asset.slide_number
              ? `Slide ${asset.slide_number}`
              : 'Visual';
          const imgUrl = `${API_BASE_URL}${asset.url}`;
          return (
            <div
              key={asset.id}
              onClick={() => onSelectAsset?.(asset)}
              style={{
                backgroundColor: '#090d16',
                border: '1px solid #1e293b',
                borderRadius: '6px',
                overflow: 'hidden',
                cursor: onSelectAsset ? 'pointer' : 'default',
              }}
            >
              <div
                style={{
                  height: '160px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  position: 'relative',
                  backgroundColor: '#020617',
                }}
              >
                <img
                  src={imgUrl}
                  alt={asset.caption || asset.asset_type}
                  style={{ maxHeight: '100%', maxWidth: '100%', objectFit: 'contain' }}
                />
                <span
                  style={{
                    position: 'absolute',
                    top: '6px',
                    left: '6px',
                    fontSize: '0.65rem',
                    padding: '0.15rem 0.45rem',
                    borderRadius: '999px',
                    backgroundColor: 'rgba(15, 23, 42, 0.9)',
                    color: '#c4b5fd',
                    border: '1px solid #4c1d95',
                  }}
                >
                  {asset.asset_type}
                </span>
                <span
                  style={{
                    position: 'absolute',
                    top: '6px',
                    right: '6px',
                    fontSize: '0.65rem',
                    padding: '0.15rem 0.45rem',
                    borderRadius: '999px',
                    backgroundColor: 'rgba(15, 23, 42, 0.9)',
                    color: '#cbd5e1',
                    border: '1px solid #334155',
                  }}
                >
                  {locator}
                </span>
              </div>
              <div
                style={{
                  padding: '0.5rem 0.65rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.5rem',
                  borderTop: '1px solid #1e293b',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      color: '#f1f5f9',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {asset.caption || asset.document_filename || locator}
                  </div>
                </div>
                <a
                  href={`${API_BASE_URL}/api/v1/documents/${asset.document_id}/download`}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  style={{ color: '#38bdf8', display: 'inline-flex', alignItems: 'center' }}
                  title="Open original document"
                >
                  <ExternalLink size={13} />
                </a>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

