const mongoose = require('mongoose');

const documentChunkSchema = new mongoose.Schema({
  subjectId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'Subject', 
    required: true 
  },
  userId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true 
  },
  documentId: { type: String, default: '' },
  filename: { type: String, required: true },
  originalName: { type: String, required: true },
  chunkIndex: { type: Number, required: true },
  content: { type: String, required: true },
  isResearchPaper: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('DocumentChunk', documentChunkSchema);
