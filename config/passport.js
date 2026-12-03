const GoogleStrategy = require('passport-google-oauth20').Strategy;
const GitHubStrategy = require('passport-github2').Strategy;
const { linkOrCreateOAuthUser } = require('../controllers/authController');

function isGoogleConfigured() {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_ID.trim() &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.GOOGLE_CLIENT_SECRET.trim()
  );
}

function isGitHubConfigured() {
  return Boolean(
    process.env.GITHUB_CLIENT_ID &&
    process.env.GITHUB_CLIENT_ID.trim() &&
    process.env.GITHUB_CLIENT_SECRET &&
    process.env.GITHUB_CLIENT_SECRET.trim()
  );
}

async function fetchGithubPrimaryEmail(accessToken) {
  if (!accessToken) return { email: '', verified: false };
  try {
    const resp = await fetch('https://api.github.com/user/emails', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'AskMyNotes'
      }
    });
    if (!resp.ok) return { email: '', verified: false };
    const list = await resp.json();
    if (!Array.isArray(list) || list.length === 0) return { email: '', verified: false };

    const primaryVerified = list.find(item => item.primary && item.verified && item.email);
    const anyVerified = list.find(item => item.verified && item.email);
    const fallback = list.find(item => item.email);
    const picked = primaryVerified || anyVerified || fallback;
    return {
      email: picked?.email || '',
      verified: Boolean(picked?.verified)
    };
  } catch (_) {
    return { email: '', verified: false };
  }
}

function configurePassport(passportInstance) {
  if (isGoogleConfigured()) {
    passportInstance.use(
      new GoogleStrategy(
        {
          clientID: process.env.GOOGLE_CLIENT_ID.trim(),
          clientSecret: process.env.GOOGLE_CLIENT_SECRET.trim(),
          callbackURL: process.env.GOOGLE_CALLBACK_URL || 'http://localhost:3000/auth/google/callback'
        },
        async (_accessToken, _refreshToken, profile, done) => {
          try {
            const primaryEmailObj = Array.isArray(profile.emails) && profile.emails[0];
            const email = primaryEmailObj?.value || '';
            const emailVerified = primaryEmailObj?.verified !== false;
            const avatarUrl = Array.isArray(profile.photos) && profile.photos[0]?.value ? profile.photos[0].value : '';
            const user = await linkOrCreateOAuthUser({
              provider: 'google',
              providerId: profile.id,
              email,
              emailVerified,
              displayName: profile.displayName || profile.name?.givenName || '',
              usernameHint: email ? email.split('@')[0] : profile.displayName,
              avatarUrl
            });
            return done(null, user);
          } catch (err) {
            return done(err);
          }
        }
      )
    );
  } else {
    console.info('[Auth] Google OAuth not configured (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET missing).');
  }

  if (isGitHubConfigured()) {
    passportInstance.use(
      new GitHubStrategy(
        {
          clientID: process.env.GITHUB_CLIENT_ID.trim(),
          clientSecret: process.env.GITHUB_CLIENT_SECRET.trim(),
          callbackURL: process.env.GITHUB_CALLBACK_URL || 'http://localhost:3000/auth/github/callback',
          scope: ['user:email']
        },
        async (accessToken, _refreshToken, profile, done) => {
          try {
            let email = '';
            let emailVerified = true;
            if (Array.isArray(profile.emails) && profile.emails.length > 0) {
              const picked = profile.emails.find(e => e.primary && e.value) || profile.emails.find(e => e.value);
              email = picked?.value || '';
            }
            if (!email) {
              const ghEmail = await fetchGithubPrimaryEmail(accessToken);
              email = ghEmail.email;
              emailVerified = ghEmail.verified;
            }
            const avatarUrl = Array.isArray(profile.photos) && profile.photos[0]?.value ? profile.photos[0].value : '';
            const user = await linkOrCreateOAuthUser({
              provider: 'github',
              providerId: profile.id,
              email,
              emailVerified,
              displayName: profile.displayName || profile.username || '',
              usernameHint: profile.username || (email ? email.split('@')[0] : profile.displayName),
              avatarUrl
            });
            return done(null, user);
          } catch (err) {
            return done(err);
          }
        }
      )
    );
  } else {
    console.info('[Auth] GitHub OAuth not configured (GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET missing).');
  }
}

module.exports = {
  configurePassport,
  isGoogleConfigured,
  isGitHubConfigured,
  fetchGithubPrimaryEmail
};

