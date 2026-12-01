const express = require('express');
const router = express.Router();
const upload = require('../config/multer');
const researchController = require('../controllers/researchController');

router.get('/papers', researchController.listPapers);
router.post('/papers/upload', upload.handleUpload(upload.single('researchPaper')), researchController.uploadPaper);
router.get('/papers/:paperId', researchController.getPaper);
router.post('/papers/:paperId/versions', upload.handleUpload(upload.single('researchPaper')), researchController.uploadNewVersion);
router.post('/papers/:paperId/retry', researchController.retryPaper);
router.delete('/papers/:paperId', researchController.deletePaper);
router.post('/papers/:paperId/analyses', researchController.runOrReopenAnalysis);
router.post('/papers/:paperId/ask', researchController.askPaperQuestion);
router.get('/analyses/:analysisId', researchController.reopenAnalysisById);
router.get('/:documentId/qa', researchController.getPaperQaHistory);
router.post('/:documentId/qa', researchController.postPaperQaTurn);
router.delete('/:documentId/qa', researchController.clearPaperQaHistory);

module.exports = router;

