const mongoose = require('mongoose');

const chatFeedbackSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', required: true, index: true },
  messageKey: { type: String, required: true },
  vote: { type: String, enum: ['up', 'down'], required: true },
  questionText: { type: String, default: '' },
  answerPreview: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now },
});

chatFeedbackSchema.index({ userId: 1, subjectId: 1, messageKey: 1 }, { unique: true });

module.exports = mongoose.model('ChatFeedback', chatFeedbackSchema);

