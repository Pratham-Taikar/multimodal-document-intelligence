const Subject = require('../models/Subject');
const DocumentChunk = require('../models/DocumentChunk');
const path = require('path');
const { 
  extractTextFromPDF, 
  extractTextFromTXT,
  extractTextFromDOCX,
  extractTextFromPPTX,
  extractTextFromImage,
  chunkText 
} = require('../services/documentProcessor');
const User = require('../models/User');
const backendClient = require('../services/backendClient');

exports.uploadDocuments = async (req, res) => {
  try {
    const { subjectId } = req.params;
    const files = req.files;

    if (!files || files.length === 0) {
      return res.status(400).json({ message: 'No files uploaded' });
    }

    const subject = await Subject.findOne({ 
      _id: subjectId, 
      userId: req.session.userId 
    });

    if (!subject) {
      return res.status(404).json({ message: 'Subject not found' });
    }

    const newFiles = files.map(file => ({
      filename: Date.now() + '-' + file.originalname,
      originalName: file.originalname
    }));

    const startIdx = subject.notes.length;
    subject.notes.push(...newFiles);
    await subject.save();
    const savedNotes = subject.notes.slice(startIdx);

    const userDoc = await User.findById(req.session.userId).lean().catch(() => null);
    let pgIdentity = null;
    if (userDoc) {
      try {
        pgIdentity = await backendClient.syncIdentity(userDoc, subject);
      } catch (syncErr) {
        console.warn('FastAPI identity sync skipped (using local fallback):', syncErr.message);
      }
    }

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const savedNote = savedNotes[i];
      const noteId = savedNote && savedNote._id ? String(savedNote._id) : '';
      // 1. Index into canonical PostgreSQL + PyMuPDF + RapidOCR + VisualAsset pipeline
      if (pgIdentity && pgIdentity.subjectId) {
        try {
          await backendClient.uploadSubjectDocument(
            pgIdentity.userId,
            pgIdentity.subjectId,
            file,
            userDoc
          );
          console.log(`Indexed in FastAPI multimodal pipeline: ${file.originalname}`);
        } catch (pgErr) {
          console.warn(`FastAPI document upload failed for ${file.originalname}:`, pgErr.message);
        }
      }

      // 2. Preserve legacy MongoDB chunk indexing for fallback/study generation compatibility
      try {
        await processDocument(
          file.buffer,
          file.originalname,
          subjectId,
          req.session.userId,
          noteId
        );
        console.log(`Successfully processed: ${file.originalname}`);
      } catch (error) {
        console.error(`Error processing ${file.originalname}:`, error.message);
      }
    }

    res.json({ 
      message: 'Files uploaded and processed', 
      files: subject.notes 
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ message: error.message });
  }
};

async function processDocument(buffer, originalName, subjectId, userId, documentId = '') {
  const ext = path.extname(originalName).toLowerCase();
  const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
  
  let text;

  if (ext === '.pdf') {
    text = await extractTextFromPDF(buffer);
  } else if (ext === '.txt') {
    text = extractTextFromTXT(buffer);
  } else if (ext === '.docx' || ext === '.doc') {
    text = await extractTextFromDOCX(buffer);
  } else if (ext === '.pptx' || ext === '.ppt') {
    text = await extractTextFromPPTX(buffer);
  } else if (isImage) {
    const user = await User.findById(userId).lean().catch(() => null);
    text = await extractTextFromImage(buffer, originalName, {
      apiKey: user?.customApiKey,
      groqApiKey: user?.customGroqApiKey
    });
  } else {
    throw new Error('Unsupported file type. Please upload PDF, TXT, DOCX, PPTX, or Image (PNG, JPG, WEBP).');
  }

  if (!text || text.trim().length === 0) {
    throw new Error('No text content found in file');
  }

  const chunks = chunkText(text);

  for (const chunk of chunks) {
    if (chunk.content?.trim()) {
      await DocumentChunk.create({
        subjectId,
        userId,
        documentId: documentId ? String(documentId) : '',
        filename: originalName,
        originalName,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        isDiagram: isImage
      });
    }
  }
}

exports.getDocuments = async (req, res) => {
  try {
    const { subjectId } = req.params;

    const subject = await Subject.findOne({ 
      _id: subjectId, 
      userId: req.session.userId 
    });

    if (!subject) {
      return res.status(404).json({ message: 'Subject not found' });
    }

    const files = subject.notes.map(note => ({
      id: note._id ? String(note._id) : note.filename,
      documentId: note._id ? String(note._id) : note.filename,
      name: note.originalName,
      filename: note.filename,
      uploadedAt: note.uploadedAt
    }));

    res.json({ files });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

exports.deleteDocument = async (req, res) => {
  try {
    const { subjectId, filename } = req.params;
    
    const subject = await Subject.findOne({ 
      _id: subjectId, 
      userId: req.session.userId 
    });

    if (!subject) {
      return res.status(404).json({ message: 'Subject not found' });
    }

    const docIndex = subject.notes.findIndex(
      note => note.filename === filename || note.originalName === filename
    );

    if (docIndex === -1) {
      return res.status(404).json({ message: 'Document not found' });
    }

    const doc = subject.notes[docIndex];

    await DocumentChunk.deleteMany({
      subjectId,
      userId: req.session.userId,
      $or: [
        ...(doc._id ? [{ documentId: String(doc._id) }] : []),
        { filename: doc.filename },
        { filename: doc.originalName },
        { originalName: doc.originalName }
      ]
    });

    subject.notes.splice(docIndex, 1);
    await subject.save();

    res.json({ message: 'Document deleted' });
  } catch (error) {
    console.error('Delete error:', error);
    res.status(500).json({ message: error.message });
  }
};
