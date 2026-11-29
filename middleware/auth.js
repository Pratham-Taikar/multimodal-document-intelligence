const isAuthenticated = (req, res, next) => {
  if (req.session && req.session.userId) return next();
  const wantsJson =
    (req.originalUrl && req.originalUrl.startsWith('/api/')) ||
    req.xhr ||
    (req.headers.accept && req.headers.accept.includes('application/json'));
  if (wantsJson) {
    return res.status(401).json({ message: 'Authentication required. Please log in again.' });
  }
  return res.redirect('/login');
};

const isGuest = (req, res, next) => {
  if (req.session && req.session.userId) return res.redirect('/dashboard');
  next();
};

module.exports = { isAuthenticated, isGuest };
