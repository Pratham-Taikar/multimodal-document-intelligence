import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import App from '../App';
import { EvidenceCitationPills } from '../components/EvidenceCitationInspector';
import { VisualAnswerGallery } from '../components/VisualAnswerGallery';

describe('App Scaffolding Render Test', () => {
  beforeEach(() => {
    // Mock global fetch for health check
    globalThis.fetch = vi.fn().mockImplementation(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 'healthy',
            timestamp: new Date().toISOString(),
            environment: 'development',
            version: '0.1.0',
            services: {
              api: { status: 'healthy' },
              database: {
                status: 'connected',
                latency_ms: 1.25,
                pgvector_installed: true,
                pgvector_version: '0.7.0',
                database: 'mdi_db',
              },
            },
          }),
      }),
    );
  });

  it('renders the application shell with title and scaffolding header', async () => {
    render(<App />);

    // Check title in navigation bar
    expect(screen.getByText('Multimodal Document Intelligence')).toBeInTheDocument();

    // Check version pill
    expect(screen.getByText('v0.1.0-scaffolding')).toBeInTheDocument();

    // Check main dashboard heading
    expect(screen.getByText('System Scaffolding Status')).toBeInTheDocument();

    // Check database card
    expect(screen.getByText('PostgreSQL 16 + pgvector')).toBeInTheDocument();

    // Check footer
    expect(
      screen.getByText('Evidence-First Multimodal Document Intelligence Platform'),
    ).toBeInTheDocument();

    // Wait for the simulated fetch health call to resolve and update UI
    await waitFor(() => {
      expect(screen.getByText('Online')).toBeInTheDocument();
      expect(screen.getAllByText('Connected').length).toBeGreaterThanOrEqual(1);
    });
  });

  it('renders evidence-backed citation pills and opens inspector modal with visual preview', () => {
    render(
      <EvidenceCitationPills
        citations={[
          {
            evidence_id: 'ev-1',
            document_id: 'doc-1',
            document_version_id: 'ver-1',
            filename: 'architecture.pdf',
            page_number: 3,
            element_type: 'diagram',
            source_origin: 'ocr',
            bounding_box: { x0: 0.1, y0: 0.1, x1: 0.8, y1: 0.6, normalized: true },
            excerpt: 'Gateway routes requests to the PostgreSQL vector store.',
            score: 0.92,
            visual_asset_id: 'asset-1',
            visual_asset_url: '/api/v1/assets/asset-1',
            citation_tag: 'EV-1',
            validation_status: 'verified',
          },
        ]}
      />
    );

    const pill = screen.getByText('architecture.pdf');
    expect(pill).toBeInTheDocument();
    fireEvent.click(pill);
    expect(screen.getByText('Gateway routes requests to the PostgreSQL vector store.')).toBeInTheDocument();
    expect(screen.getByAltText('architecture.pdf')).toBeInTheDocument();
  });

  it('renders VisualAnswerGallery with original document visual assets', () => {
    render(
      <VisualAnswerGallery
        assets={[
          {
            id: 'va-1',
            document_id: 'doc-1',
            document_version_id: 'ver-1',
            document_filename: 'paper.pdf',
            asset_type: 'diagram',
            page_number: 2,
            caption: 'Figure 1: System Diagram',
            mime_type: 'image/png',
            url: '/api/v1/assets/va-1',
          },
        ]}
      />
    );

    expect(screen.getByText('Retrieved Document Visuals (1)')).toBeInTheDocument();
    expect(screen.getByText('Figure 1: System Diagram')).toBeInTheDocument();
    expect(screen.getByText('Page 2')).toBeInTheDocument();
  });
});
