const express = require('express');
const passport = require('passport');
const router = express.Router();
const authController = require('../controllers/authController');
const { isGuest } = require('../middleware/auth');
const { isGoogleConfigured, isGitHubConfigured } = require('../config/passport');

router.get('/auth', isGuest, authController.showAuth);
router.get('/login', isGuest, authController.showLogin);
router.get('/register', isGuest, authController.showRegister);

router.post('/register', authController.register);
router.post('/login', authController.login);
router.post('/logout', authController.logout);

// Google OAuth
router.get('/auth/google', (req, res, next) => {
  if (!isGoogleConfigured()) {
    return res.redirect(
      '/auth?error=' +
      encodeURIComponent('Google sign-in is not configured yet. Please add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.')
    );
  }
  return passport.authenticate('google', {
    scope: ['profile', 'email'],
    session: false
  })(req, res, next);
});

router.get(
  '/auth/google/callback',
  (req, res, next) => {
    if (!isGoogleConfigured()) {
      return res.redirect('/auth?error=' + encodeURIComponent('Google sign-in is not configured.'));
    }
    return passport.authenticate('google', {
      session: false,
      failureRedirect: '/auth?error=' + encodeURIComponent('Google sign-in failed. Please try again.')
    })(req, res, next);
  },
  authController.oauthCallbackSuccess
);

// GitHub OAuth
router.get('/auth/github', (req, res, next) => {
  if (!isGitHubConfigured()) {
    return res.redirect(
      '/auth?error=' +
      encodeURIComponent('GitHub sign-in is not configured yet. Please add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.')
    );
  }
  return passport.authenticate('github', {
    scope: ['user:email'],
    session: false
  })(req, res, next);
});

router.get(
  '/auth/github/callback',
  (req, res, next) => {
    if (!isGitHubConfigured()) {
      return res.redirect('/auth?error=' + encodeURIComponent('GitHub sign-in is not configured.'));
    }
    return passport.authenticate('github', {
      session: false,
      failureRedirect: '/auth?error=' + encodeURIComponent('GitHub sign-in failed. Please try again.')
    })(req, res, next);
  },
  authController.oauthCallbackSuccess
);

module.exports = router;

