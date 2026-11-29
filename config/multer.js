const multer = require('multer');
const path = require('path');

const storage = multer.memoryStorage();

const ALLOWED_EXTS = new Set(['.pdf', '.txt', '.docx', '.doc', '.pptx', '.ppt', '.png', '.jpg', '.jpeg', '.webp']);

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (ALLOWED_EXTS.has(ext)) {
    cb(null, true);
  } else {
    cb(new Error('Only PDF, TXT, DOCX, PPTX, and Image files (PNG, JPG, WEBP) are allowed'));
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 26214400 } // 25MB
});

upload.handleUpload = (multerMiddleware) => (req, res, next) => {
  multerMiddleware(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ message: 'Uploaded file exceeds the 25MB maximum size limit.' });
      }
      return res.status(400).json({ message: err.message || 'Invalid file upload request.' });
    }
    return res.status(err.status || 400).json({ message: err.message || 'Unsupported file type.' });
  });
};

module.exports = upload;