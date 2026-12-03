const User = require('../models/User');

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeUsernameBase(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '');
  return cleaned || 'scholar';
}

async function generateUniqueUsername(hint, UserModel = User) {
  const base = sanitizeUsernameBase(hint).slice(0, 24) || 'scholar';
  let candidate = base;
  let counter = 1;

  while (counter <= 25) {
    const conflict = await UserModel.findOne({
      $or: [
        { username: candidate },
        { name: candidate },
        { email: candidate }
      ]
    });
    if (!conflict) return candidate;
    counter += 1;
    candidate = `${base}_${counter}`;
  }

  return `${base}_${Date.now().toString(36).slice(-5)}`;
}

async function issueUserSession(req, user) {
  if (!req || !req.session || !user) return;
  req.session.userId = user._id;
  if (typeof req.session.save === 'function') {
    await new Promise((resolve, reject) => {
      req.session.save((err) => (err ? reject(err) : resolve()));
    });
  }
}

/**
 * Safely link or create a user from an OAuth provider profile without
 * breaking or overwriting existing local users, passwords, or _ids.
 */
async function linkOrCreateOAuthUser(profileInput, UserModel = User) {
  const {
    provider,
    providerId,
    email,
    emailVerified = true,
    displayName,
    usernameHint,
    avatarUrl
  } = profileInput || {};

  if (!provider || !providerId) {
    throw new Error('OAuth provider and providerId are required.');
  }
  const providerIdField = provider === 'google' ? 'googleId' : provider === 'github' ? 'githubId' : '';
  if (!providerIdField) {
    throw new Error(`Unsupported OAuth provider: ${provider}`);
  }

  const normalizedId = String(providerId).trim();
  const normalizedEmail = email ? String(email).trim().toLowerCase() : '';

  // 1. Direct lookup by provider ID
  let user = await UserModel.findOne({ [providerIdField]: normalizedId });
  if (user) {
    let changed = false;
    const providers = Array.isArray(user.authProviders) ? [...user.authProviders] : (user.password ? ['local'] : []);
    if (!providers.includes(provider)) {
      providers.push(provider);
      user.authProviders = providers;
      changed = true;
    }
    if (avatarUrl && !user.avatarUrl) {
      user.avatarUrl = avatarUrl;
      changed = true;
    }
    if (changed && typeof user.save === 'function') {
      await user.save();
    }
    return user;
  }

  // 2. Link to existing account with matching verified email (preserving _id, username, password)
  if (normalizedEmail && emailVerified !== false) {
    user = await UserModel.findOne({
      email: new RegExp(`^${escapeRegex(normalizedEmail)}$`, 'i')
    });
    if (user) {
      user[providerIdField] = normalizedId;
      const existingProviders = Array.isArray(user.authProviders)
        ? [...user.authProviders]
        : (user.password ? ['local'] : []);
      if (!existingProviders.includes(provider)) {
        existingProviders.push(provider);
      }
      user.authProviders = existingProviders;
      if (avatarUrl && !user.avatarUrl) {
        user.avatarUrl = avatarUrl;
      }
      await user.save();
      return user;
    }
  }

  // 3. Create new OAuth-only user with collision-safe username
  const emailPrefix = normalizedEmail ? normalizedEmail.split('@')[0] : '';
  const uniqueUsername = await generateUniqueUsername(usernameHint || displayName || emailPrefix, UserModel);
  const finalEmail = normalizedEmail || `${provider}_${normalizedId}@oauth.local`;

  user = await UserModel.create({
    name: (displayName && String(displayName).trim()) || uniqueUsername,
    username: uniqueUsername,
    email: finalEmail,
    [providerIdField]: normalizedId,
    avatarUrl: avatarUrl || '',
    authProviders: [provider]
  });

  return user;
}

exports.showAuth = (req, res) => res.render('auth');
exports.showRegister = (req, res) => res.render('auth');
exports.showLogin = (req, res) => res.render('auth');

exports.register = async (req, res) => {
  try {
    const { username, password } = req.body;
    const cleanUsername = String(username || '').trim();
    if (!cleanUsername || !password) {
      return res.status(400).json({ message: 'Username and password are required' });
    }

    const exists = await User.findOne({
      $or: [
        { email: cleanUsername },
        { email: cleanUsername.toLowerCase() },
        { name: cleanUsername }
      ]
    });

    if (exists) {
      if (!exists.password) {
        exists.password = password;
        if (!exists.name) exists.name = cleanUsername;
        const providers = Array.isArray(exists.authProviders) ? [...exists.authProviders] : [];
        if (!providers.includes('local')) providers.push('local');
        exists.authProviders = providers;
        await exists.save();
        await issueUserSession(req, exists);
        return res.json({ message: 'Registration successful' });
      }
      return res.status(400).json({ message: 'User already exists' });
    }

    const user = await User.create({
      name: cleanUsername,
      email: cleanUsername,
      password,
      authProviders: ['local']
    });
    await issueUserSession(req, user);
    res.json({ message: 'Registration successful' });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ message: error.message || 'Registration failed' });
  }
};

exports.login = async (req, res) => {
  try {
    const { username, password } = req.body;
    const cleanUsername = String(username || '').trim();
    if (!cleanUsername || !password) {
      return res.status(400).json({ message: 'Username and password are required' });
    }

    const user = await User.findOne({
      $or: [
        { email: cleanUsername },
        { email: cleanUsername.toLowerCase() },
        { name: cleanUsername }
      ]
    });

    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    // If an existing OAuth/migrated account has no password set, initialize it
    if (!user.password) {
      if (!user.name) {
        user.name = user.username || user.get?.('username') || (user.email ? user.email.split('@')[0] : cleanUsername);
      }
      user.password = password;
      const providers = Array.isArray(user.authProviders) ? [...user.authProviders] : [];
      if (!providers.includes('local')) providers.push('local');
      user.authProviders = providers;
      await user.save();
      await issueUserSession(req, user);
      return res.json({ message: 'Login successful' });
    }

    if (!(await user.comparePassword(password))) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    await issueUserSession(req, user);
    res.json({ message: 'Login successful' });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: error.message || 'Login failed' });
  }
};

exports.logout = (req, res) => {
  req.session.destroy(() => res.redirect('/'));
};

exports.oauthCallbackSuccess = async (req, res) => {
  try {
    if (!req.user) {
      return res.redirect('/auth?error=' + encodeURIComponent('Authentication failed. Please try again.'));
    }
    await issueUserSession(req, req.user);
    return res.redirect('/dashboard');
  } catch (error) {
    console.error('OAuth callback session error:', error);
    return res.redirect('/auth?error=' + encodeURIComponent('Failed to initialize user session.'));
  }
};

exports.linkOrCreateOAuthUser = linkOrCreateOAuthUser;
exports.issueUserSession = issueUserSession;
exports.generateUniqueUsername = generateUniqueUsername;
