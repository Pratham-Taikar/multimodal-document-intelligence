const Subject = require('../models/Subject');
const DocumentChunk = require('../models/DocumentChunk');
const path = require('path');
const fs = require('fs');

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Create Subject
exports.createSubject = async (req, res) => {
  try {
    const cleanName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';

    if (!cleanName) {
      return res.status(400).json({ message: 'Subject name required' });
    }

    const existing = await Subject.findOne({
      userId: req.session.userId,
      name: new RegExp(`^${escapeRegex(cleanName)}$`, 'i')
    });

    if (existing) {
      return res.status(400).json({ message: 'Subject already exists' });
    }

    const subject = await Subject.create({
      name: cleanName,
      userId: req.session.userId
    });

    res.json({ message: 'Subject created', subject });

  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// List Subjects
exports.listSubjects = async (req, res) => {
  try {
    const subjects = await Subject.find({
      userId: req.session.userId
    });

    res.json({ subjects });

  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Delete Subject
exports.deleteSubject = async (req, res) => {
  try {
    const subject = await Subject.findOne({
      _id: req.params.id,
      userId: req.session.userId
    });

    if (!subject) {
      return res.status(404).json({ message: 'Subject not found' });
    }

    // Delete associated files
    subject.notes.forEach(note => {
      const filePath = path.join(__dirname, '..', note.path);

      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    });

    // Delete related document chunks
    await DocumentChunk.deleteMany({
      subjectId: req.params.id,
      userId: req.session.userId
    });

    await Subject.findByIdAndDelete(req.params.id);

    res.json({ message: 'Subject deleted' });

  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};