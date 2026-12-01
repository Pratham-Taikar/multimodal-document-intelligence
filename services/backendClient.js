/**
 * HTTP bridge client communicating with the canonical FastAPI + PostgreSQL backend.
 * Uses Node.js native fetch, FormData, and Blob.
 */

const FASTAPI_BASE_URL = (process.env.FASTAPI_BASE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
const INTERNAL_SERVICE_SECRET = process.env.INTERNAL_SERVICE_SECRET || '';

// Short-lived in-memory cache mapping mongoUserId[:mongoSubjectId] -> { userId, subjectId, ts }
const identityCache = new Map();
const CACHE_TTL_MS = 60_000;

function buildHeaders(pgUserId, userDoc = null, extra = {}) {
  const headers = { ...extra };
  if (pgUserId) headers['X-User-Id'] = String(pgUserId);
  if (INTERNAL_SERVICE_SECRET) headers['X-Service-Secret'] = INTERNAL_SERVICE_SECRET;
  if (userDoc?.customApiKey) headers['X-Gemini-Key'] = userDoc.customApiKey;
  if (userDoc?.customGroqApiKey) headers['X-Groq-Key'] = userDoc.customGroqApiKey;
  return headers;
}

function mapConnectivityError(err) {
  if (err && typeof err.status === 'number') return err;
  const code = err?.cause?.code || err?.code || '';
  const name = err?.name || '';
  const isConnErr =
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    name === 'TypeError' ||
    ['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'UND_ERR_CONNECT_TIMEOUT'].includes(code);
  const mapped = new Error(
    isConnErr
      ? 'Document intelligence service is temporarily unavailable. Please ensure the backend service is running and try again.'
      : (err?.message || 'Backend request failed')
  );
  mapped.status = isConnErr ? 503 : 502;
  mapped.code = code || 'BACKEND_UNAVAILABLE';
  return mapped;
}

async function fetchWithServiceGuard(url, options = {}) {
  try {
    return await fetch(url, options);
  } catch (err) {
    throw mapConnectivityError(err);
  }
}

async function parseJsonOrThrow(res) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { detail: text };
  }
  if (!res.ok) {
    const msg =
      data?.error?.message ||
      data?.detail ||
      data?.message ||
      `Backend request failed with HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

async function syncIdentity(userDoc, subjectDoc = null) {
  const mongoUserId = String(userDoc?._id || userDoc?.id || userDoc);
  const mongoSubjectId = subjectDoc ? String(subjectDoc._id || subjectDoc.id || '') : '';
  const cacheKey = `${mongoUserId}:${mongoSubjectId}`;
  const cached = identityCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached;
  }

  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/auth/sync`, {
    method: 'POST',
    headers: buildHeaders(null, null, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      mongo_user_id: mongoUserId,
      email: userDoc?.email || null,
      name: userDoc?.name || null,
      mongo_subject_id: mongoSubjectId || null,
      subject_name: subjectDoc?.name || null,
    }),
    signal: AbortSignal.timeout(8000),
  });

  const data = await parseJsonOrThrow(res);
  const entry = {
    userId: data.user_id,
    subjectId: data.subject_id || null,
    ts: Date.now(),
  };
  identityCache.set(cacheKey, entry);
  return entry;
}

async function uploadSubjectDocument(pgUserId, pgSubjectId, file, userDoc = null) {
  const form = new FormData();
  const blob = new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' });
  form.append('file', blob, file.originalname);
  form.append('display_name', file.originalname);

  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/documents/${pgSubjectId}/upload`, {
    method: 'POST',
    headers: buildHeaders(pgUserId, userDoc),
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  return parseJsonOrThrow(res);
}

async function queryGroundedRag(pgUserId, payload, userDoc = null) {
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/rag/query`, {
    method: 'POST',
    headers: buildHeaders(pgUserId, userDoc, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(65_000),
  });
  return parseJsonOrThrow(res);
}

async function listResearchPapers(pgUserId) {
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/papers`, {
    headers: buildHeaders(pgUserId),
    signal: AbortSignal.timeout(10_000),
  });
  return parseJsonOrThrow(res);
}

async function uploadResearchPaper(pgUserId, file, displayName = null, asyncMode = null, userDoc = null) {
  const form = new FormData();
  const blob = new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' });
  form.append('file', blob, file.originalname);
  if (displayName) form.append('display_name', displayName);

  const qs = asyncMode === null ? '' : `?async_mode=${asyncMode ? 'true' : 'false'}`;
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/papers/upload${qs}`, {
    method: 'POST',
    headers: buildHeaders(pgUserId, userDoc),
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  return parseJsonOrThrow(res);
}

async function getResearchPaper(pgUserId, paperId) {
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/papers/${paperId}`, {
    headers: buildHeaders(pgUserId),
    signal: AbortSignal.timeout(10_000),
  });
  return parseJsonOrThrow(res);
}

async function uploadResearchPaperVersion(pgUserId, paperId, file, userDoc = null) {
  const form = new FormData();
  const blob = new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' });
  form.append('file', blob, file.originalname);

  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/papers/${paperId}/versions`, {
    method: 'POST',
    headers: buildHeaders(pgUserId, userDoc),
    body: form,
    signal: AbortSignal.timeout(120_000),
  });
  return parseJsonOrThrow(res);
}

async function retryResearchPaper(pgUserId, paperId, userDoc = null) {
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/papers/${paperId}/retry?async_mode=false`, {
    method: 'POST',
    headers: buildHeaders(pgUserId, userDoc),
    signal: AbortSignal.timeout(120_000),
  });
  return parseJsonOrThrow(res);
}

async function deleteResearchPaper(pgUserId, paperId) {
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/papers/${paperId}`, {
    method: 'DELETE',
    headers: buildHeaders(pgUserId),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 204) return { deleted: true };
  return parseJsonOrThrow(res);
}

async function runOrReopenResearchAnalysis(pgUserId, paperId, payload, userDoc = null) {
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/papers/${paperId}/analyses`, {
    method: 'POST',
    headers: buildHeaders(pgUserId, userDoc, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(120_000),
  });
  return parseJsonOrThrow(res);
}

async function getResearchAnalysisById(pgUserId, analysisId) {
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/analyses/${analysisId}`, {
    headers: buildHeaders(pgUserId),
    signal: AbortSignal.timeout(10_000),
  });
  return parseJsonOrThrow(res);
}

async function fetchVisualAssetResponse(pgUserId, assetId) {
  return fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/assets/${assetId}`, {
    headers: buildHeaders(pgUserId),
    signal: AbortSignal.timeout(15_000),
  });
}

async function fetchDocumentDownloadResponse(pgUserId, documentId, versionNumber = null) {
  const qs = versionNumber ? `?version_number=${encodeURIComponent(versionNumber)}` : '';
  return fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/documents/${documentId}/download${qs}`, {
    headers: buildHeaders(pgUserId),
    signal: AbortSignal.timeout(20_000),
  });
}

async function getResearchQaHistory(pgUserId, documentId, versionId = null) {
  const qs = versionId ? `?version_id=${encodeURIComponent(versionId)}` : '';
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/papers/${documentId}/qa${qs}`, {
    headers: buildHeaders(pgUserId),
    signal: AbortSignal.timeout(10_000),
  });
  return parseJsonOrThrow(res);
}

async function postResearchQaTurn(pgUserId, documentId, payload, userDoc = null) {
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/papers/${documentId}/qa`, {
    method: 'POST',
    headers: buildHeaders(pgUserId, userDoc, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(90_000),
  });
  return parseJsonOrThrow(res);
}

async function clearResearchQaHistory(pgUserId, documentId, versionId = null) {
  const qs = versionId ? `?version_id=${encodeURIComponent(versionId)}` : '';
  const res = await fetchWithServiceGuard(`${FASTAPI_BASE_URL}/api/v1/research/papers/${documentId}/qa${qs}`, {
    method: 'DELETE',
    headers: buildHeaders(pgUserId),
    signal: AbortSignal.timeout(10_000),
  });
  return parseJsonOrThrow(res);
}

module.exports = {
  FASTAPI_BASE_URL,
  syncIdentity,
  uploadSubjectDocument,
  queryGroundedRag,
  listResearchPapers,
  uploadResearchPaper,
  getResearchPaper,
  uploadResearchPaperVersion,
  retryResearchPaper,
  deleteResearchPaper,
  runOrReopenResearchAnalysis,
  getResearchAnalysisById,
  fetchVisualAssetResponse,
  fetchDocumentDownloadResponse,
  getResearchQaHistory,
  postResearchQaTurn,
  clearResearchQaHistory,
};

