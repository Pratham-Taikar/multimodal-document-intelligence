const User = require('../models/User');
const backendClient = require('../services/backendClient');

function rewriteAssetUrls(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  if (Array.isArray(payload)) {
    return payload.map((item) => rewriteAssetUrls(item));
  }
  const rewriteUrl = (u) => (typeof u === 'string' ? u.replace(/^\/api\/v1\/assets\//, '/api/assets/') : u);

  if (Array.isArray(payload.citations)) {
    payload.citations = payload.citations.map((c) => ({
      ...c,
      visual_asset_url: rewriteUrl(c.visual_asset_url),
    }));
  }
  if (Array.isArray(payload.visual_assets)) {
    payload.visual_assets = payload.visual_assets.map((v) => ({
      ...v,
      url: rewriteUrl(v.url),
    }));
  }
  if (Array.isArray(payload.citations_json)) {
    payload.citations_json = payload.citations_json.map((c) => ({
      ...c,
      visual_asset_url: rewriteUrl(c.visual_asset_url),
    }));
  }
  if (Array.isArray(payload.visuals_json)) {
    payload.visuals_json = payload.visuals_json.map((v) => ({
      ...v,
      url: rewriteUrl(v.url),
    }));
  }
  if (payload.assistant_message) {
    rewriteAssetUrls(payload.assistant_message);
  }
  if (payload.rag_result) {
    rewriteAssetUrls(payload.rag_result);
  }
  return payload;
}

function handleControllerError(res, err, fallbackMessage = 'Request failed') {
  const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 600
    ? err.status
    : 500;
  const message = status >= 500 && !err?.status
    ? fallbackMessage
    : (err?.message || fallbackMessage);
  if (status >= 500) {
    console.error('[ResearchController]', status, err?.message || err);
  }
  return res.status(status).json({ message });
}

async function resolveSessionIdentity(req) {
  if (!req.session || !req.session.userId) {
    const err = new Error('Authentication required. Please log in again.');
    err.status = 401;
    throw err;
  }
  const userDoc = await User.findById(req.session.userId).lean();
  if (!userDoc) {
    const err = new Error('Authenticated user not found');
    err.status = 401;
    throw err;
  }
  const identity = await backendClient.syncIdentity(userDoc);
  return { userDoc, pgUserId: identity.userId };
}

exports.renderResearchStudio = async (req, res) => {
  try {
    const user = await User.findById(req.session.userId).lean();
    res.render('research', { user });
  } catch (err) {
    console.error('Error rendering Global Research Studio:', err);
    res.status(500).send('Error loading Research Studio');
  }
};

exports.listPapers = async (req, res) => {
  try {
    const { pgUserId } = await resolveSessionIdentity(req);
    const papers = await backendClient.listResearchPapers(pgUserId);
    res.json({ papers });
  } catch (err) {
    handleControllerError(res, err, 'Failed to load research paper library.');
  }
};

exports.uploadPaper = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'Please select a research paper file to upload.' });
    }
    const { userDoc, pgUserId } = await resolveSessionIdentity(req);
    const asyncMode = req.query.async === 'true' ? true : req.query.async === 'false' ? false : null;
    const doc = await backendClient.uploadResearchPaper(
      pgUserId,
      req.file,
      req.body?.display_name || req.file.originalname,
      asyncMode,
      userDoc
    );
    res.status(201).json({ document: doc });
  } catch (err) {
    handleControllerError(res, err, 'Failed to upload research paper.');
  }
};

exports.getPaper = async (req, res) => {
  try {
    const { pgUserId } = await resolveSessionIdentity(req);
    const detail = await backendClient.getResearchPaper(pgUserId, req.params.paperId);
    rewriteAssetUrls(detail);
    if (Array.isArray(detail.analyses)) {
      detail.analyses.forEach(rewriteAssetUrls);
    }
    res.json(detail);
  } catch (err) {
    handleControllerError(res, err, 'Failed to retrieve research paper details.');
  }
};

exports.uploadNewVersion = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'Please select a file for the new paper version.' });
    }
    const { userDoc, pgUserId } = await resolveSessionIdentity(req);
    const doc = await backendClient.uploadResearchPaperVersion(
      pgUserId,
      req.params.paperId,
      req.file,
      userDoc
    );
    res.status(201).json({ document: doc });
  } catch (err) {
    handleControllerError(res, err, 'Failed to upload new paper version.');
  }
};

exports.retryPaper = async (req, res) => {
  try {
    const { userDoc, pgUserId } = await resolveSessionIdentity(req);
    const statusData = await backendClient.retryResearchPaper(pgUserId, req.params.paperId, userDoc);
    res.json(statusData);
  } catch (err) {
    handleControllerError(res, err, 'Failed to retry paper processing.');
  }
};

exports.deletePaper = async (req, res) => {
  try {
    const { pgUserId } = await resolveSessionIdentity(req);
    await backendClient.deleteResearchPaper(pgUserId, req.params.paperId);
    res.status(204).send();
  } catch (err) {
    handleControllerError(res, err, 'Failed to delete research paper.');
  }
};

exports.runOrReopenAnalysis = async (req, res) => {
  try {
    const { userDoc, pgUserId } = await resolveSessionIdentity(req);
    const analysis = await backendClient.runOrReopenResearchAnalysis(
      pgUserId,
      req.params.paperId,
      {
        analysis_mode: req.body?.analysis_mode || 'breakdown',
        force_regenerate: Boolean(req.body?.force_regenerate),
        document_version_id: req.body?.document_version_id || null,
      },
      userDoc
    );
    res.json(rewriteAssetUrls(analysis));
  } catch (err) {
    handleControllerError(res, err, 'Failed to run research analysis.');
  }
};

exports.reopenAnalysisById = async (req, res) => {
  try {
    const { pgUserId } = await resolveSessionIdentity(req);
    const analysis = await backendClient.getResearchAnalysisById(pgUserId, req.params.analysisId);
    res.json(rewriteAssetUrls(analysis));
  } catch (err) {
    handleControllerError(res, err, 'Failed to reopen research analysis.');
  }
};

exports.askPaperQuestion = async (req, res) => {
  try {
    const { userDoc, pgUserId } = await resolveSessionIdentity(req);
    const query = String(req.body?.query || '').trim();
    if (!query) {
      return res.status(400).json({ message: 'Question is required' });
    }
    const result = await backendClient.queryGroundedRag(
      pgUserId,
      {
        query,
        document_id: req.params.paperId,
        document_version_id: req.body?.document_version_id || null,
        conversation: Array.isArray(req.body?.conversation) ? req.body.conversation : [],
      },
      userDoc
    );
    res.json(rewriteAssetUrls(result));
  } catch (err) {
    handleControllerError(res, err, 'Failed to query research paper.');
  }
};

exports.getPaperQaHistory = async (req, res) => {
  try {
    const { pgUserId } = await resolveSessionIdentity(req);
    const messages = await backendClient.getResearchQaHistory(
      pgUserId,
      req.params.documentId,
      req.query?.version_id || null
    );
    res.json({ messages: rewriteAssetUrls(messages) });
  } catch (err) {
    handleControllerError(res, err, 'Failed to load Q&A history.');
  }
};

exports.postPaperQaTurn = async (req, res) => {
  try {
    const { userDoc, pgUserId } = await resolveSessionIdentity(req);
    const query = String(req.body?.query || '').trim();
    if (!query) {
      return res.status(400).json({ message: 'Question is required' });
    }
    const result = await backendClient.postResearchQaTurn(
      pgUserId,
      req.params.documentId,
      {
        query,
        document_version_id: req.body?.document_version_id || null,
        conversation: Array.isArray(req.body?.conversation) ? req.body.conversation : [],
      },
      userDoc
    );
    res.json(rewriteAssetUrls(result));
  } catch (err) {
    handleControllerError(res, err, 'Failed to query and save research paper Q&A.');
  }
};

exports.clearPaperQaHistory = async (req, res) => {
  try {
    const { pgUserId } = await resolveSessionIdentity(req);
    const out = await backendClient.clearResearchQaHistory(
      pgUserId,
      req.params.documentId,
      req.query?.version_id || null
    );
    res.json(out);
  } catch (err) {
    handleControllerError(res, err, 'Failed to clear Q&A history.');
  }
};

exports.proxyVisualAsset = async (req, res) => {
  try {
    const { pgUserId } = await resolveSessionIdentity(req);
    const upstream = await backendClient.fetchVisualAssetResponse(pgUserId, req.params.assetId);
    if (!upstream.ok) {
      return res.status(upstream.status).json({ message: 'Visual asset not found or access denied' });
    }
    const arrayBuf = await upstream.arrayBuffer();
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/png');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(Buffer.from(arrayBuf));
  } catch (err) {
    handleControllerError(res, err, 'Failed to fetch visual asset.');
  }
};

exports.proxyDocumentDownload = async (req, res) => {
  try {
    const { pgUserId } = await resolveSessionIdentity(req);
    const upstream = await backendClient.fetchDocumentDownloadResponse(
      pgUserId,
      req.params.documentId,
      req.query.version_number || null
    );
    if (!upstream.ok) {
      let msg = 'Document not found or access denied';
      try {
        const errBody = await upstream.json();
        msg = errBody?.error?.message || errBody?.detail || errBody?.message || msg;
      } catch (_) {}
      return res.status(upstream.status).json({ message: msg });
    }
    const arrayBuf = await upstream.arrayBuffer();
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/octet-stream');
    const disp = upstream.headers.get('content-disposition');
    if (disp) res.setHeader('Content-Disposition', disp);
    res.send(Buffer.from(arrayBuf));
  } catch (err) {
    handleControllerError(res, err, 'Failed to download document.');
  }
};

exports.rewriteAssetUrls = rewriteAssetUrls;

