import { API_BASE_URL } from '../config/env';

export interface DatabaseHealth {
  status: string;
  latency_ms?: number;
  pgvector_installed?: boolean;
  pgvector_version?: string | null;
  database?: string;
  error?: string;
}

export interface HealthResponse {
  status: 'healthy' | 'degraded' | string;
  timestamp: string;
  environment: string;
  version: string;
  services: {
    api: {
      status: string;
    };
    database: DatabaseHealth;
  };
}

export interface DocumentVersionInfo {
  id: string;
  document_id: string;
  version_number: number;
  storage_key: string;
  file_size_bytes: number;
  processing_status: string;
  processing_error?: string | null;
  page_count?: number | null;
  created_at: string;
}

export interface DocumentInfo {
  id: string;
  user_id: string;
  subject_id?: string | null;
  document_scope: string;
  original_filename: string;
  display_name: string;
  file_type: string;
  mime_type: string;
  file_size_bytes: number;
  active_version_number: number;
  processing_status: string;
  processing_error?: string | null;
  last_analyzed_at?: string | null;
  created_at: string;
  updated_at: string;
  versions: DocumentVersionInfo[];
}

export interface VisualAsset {
  id: string;
  document_id: string;
  document_version_id: string;
  document_filename?: string | null;
  asset_type: string;
  page_number?: number | null;
  slide_number?: number | null;
  width?: number | null;
  height?: number | null;
  bounding_box?: Record<string, unknown> | null;
  caption?: string | null;
  ocr_text?: string | null;
  mime_type: string;
  url: string;
}

export interface ValidatedCitation {
  evidence_id: string;
  document_id: string;
  document_version_id: string;
  filename: string;
  page_number?: number | null;
  slide_number?: number | null;
  element_id?: string | null;
  element_type: string;
  source_origin: string;
  bounding_box?: Record<string, unknown> | null;
  excerpt: string;
  score: number;
  visual_asset_id?: string | null;
  visual_asset_url?: string | null;
  citation_tag: string;
  validation_status: string;
}

export interface ResearchAnalysis {
  id: string;
  user_id: string;
  document_id: string;
  document_version_id: string;
  resource_id: string;
  analysis_mode: string;
  revision_number: number;
  status: string;
  content?: string | null;
  model_provider?: string | null;
  model_name?: string | null;
  error_message?: string | null;
  created_at: string;
  completed_at?: string | null;
  was_cached: boolean;
  citations: ValidatedCitation[];
  visual_assets: VisualAsset[];
}

export interface ResearchPaperSummary {
  document: DocumentInfo;
  version_count: number;
  analysis_count: number;
}

export interface ResearchPaperDetail {
  document: DocumentInfo;
  evidence_count: number;
  visual_assets: VisualAsset[];
  analyses: ResearchAnalysis[];
}

export interface RAGQueryResponse {
  answer: string;
  confidence: string;
  insufficient_evidence: boolean;
  citations: ValidatedCitation[];
  visual_assets: VisualAsset[];
  rejected_citations: string[];
  provider?: string | null;
  model?: string | null;
  is_visual_query: boolean;
}

/**
 * Fetches the health status of the backend API and its database.
 */
export async function fetchHealth(): Promise<HealthResponse> {
  const response = await fetch(`${API_BASE_URL}/api/v1/health`, {
    headers: {
      Accept: 'application/json',
    },
  });

  if (!response.ok && response.status !== 503) {
    throw new Error(`API health check failed with status: ${response.status}`);
  }

  return response.json();
}

export async function listResearchPapers(): Promise<ResearchPaperSummary[]> {
  const response = await fetch(`${API_BASE_URL}/api/v1/research/papers`);
  if (!response.ok) throw new Error(`Failed to fetch research papers (${response.status})`);
  return response.json();
}

export async function uploadResearchPaper(file: File): Promise<DocumentInfo> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('display_name', file.name);
  const response = await fetch(`${API_BASE_URL}/api/v1/research/papers/upload`, {
    method: 'POST',
    body: formData,
  });
  if (!response.ok) throw new Error(`Paper upload failed (${response.status})`);
  return response.json();
}

export async function getResearchPaperDetail(paperId: string): Promise<ResearchPaperDetail> {
  const response = await fetch(`${API_BASE_URL}/api/v1/research/papers/${paperId}`);
  if (!response.ok) throw new Error(`Failed to load paper (${response.status})`);
  return response.json();
}

export async function uploadResearchPaperVersion(paperId: string, file: File): Promise<DocumentInfo> {
  const formData = new FormData();
  formData.append('file', file);
  const response = await fetch(`${API_BASE_URL}/api/v1/research/papers/${paperId}/versions`, {
    method: 'POST',
    body: formData,
  });
  if (!response.ok) throw new Error(`Version upload failed (${response.status})`);
  return response.json();
}

export async function retryResearchPaper(paperId: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/v1/research/papers/${paperId}/retry?async_mode=false`, {
    method: 'POST',
  });
  if (!response.ok) throw new Error(`Retry failed (${response.status})`);
}

export async function deleteResearchPaper(paperId: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/api/v1/research/papers/${paperId}`, {
    method: 'DELETE',
  });
  if (!response.ok) throw new Error(`Delete failed (${response.status})`);
}

export async function runOrReopenResearchAnalysis(
  paperId: string,
  analysisMode: string,
  forceRegenerate = false
): Promise<ResearchAnalysis> {
  const response = await fetch(`${API_BASE_URL}/api/v1/research/papers/${paperId}/analyses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ analysis_mode: analysisMode, force_regenerate: forceRegenerate }),
  });
  if (!response.ok) throw new Error(`Analysis failed (${response.status})`);
  return response.json();
}

export async function queryPaperRag(
  paperId: string,
  query: string,
  conversation: Array<{ role: string; text: string }> = []
): Promise<RAGQueryResponse> {
  const response = await fetch(`${API_BASE_URL}/api/v1/rag/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, document_id: paperId, conversation }),
  });
  if (!response.ok) throw new Error(`RAG query failed (${response.status})`);
  return response.json();
}
