const express = require('express');
const router = express.Router();
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const db = require('../config/db');
const { verifyToken } = require('../middleware/authMiddleware');
const rateLimit = require('../middleware/rateLimit');
const googleOAuth = require('../config/google-oauth');

router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

function createAuthToken(user) {
    return jwt.sign(
        { id: user.id, username: user.username, role: user.role },
        process.env.JWT_SECRET,
        { expiresIn: '1h', algorithm: 'HS256' }
    );
}

function normalizeDisplayName(value) {
    if (typeof value !== 'string') return null;
    const normalizedValue = value.normalize('NFKC');
    if (/[\p{Cc}]/u.test(normalizedValue)) return null;
    const displayName = normalizedValue.replace(/\s+/gu, ' ').trim();
    if (!displayName || displayName.length > 50) return null;
    return displayName;
}

function getDisplayName(user) {
    return normalizeDisplayName(user.display_name) || user.username;
}

async function ensureGoogleDisplayName(user, profileName) {
    if (normalizeDisplayName(user.display_name)) return user;
    const displayName = normalizeDisplayName(profileName);
    if (!displayName) return user;

    await db.query(
        'UPDATE users SET display_name = ? WHERE id = ? AND display_name IS NULL',
        [displayName, user.id]
    );
    return { ...user, display_name: displayName };
}

async function findOrCreateGoogleUser(profile) {
    const [existingUsers] = await db.query(
        'SELECT id, username, display_name, role FROM users WHERE google_id = ?',
        [profile.googleId]
    );
    if (existingUsers.length) {
        return ensureGoogleDisplayName(existingUsers[0], profile.name);
    }

    const [emailUsers] = await db.query('SELECT id FROM users WHERE email = ?', [profile.email]);
    if (emailUsers.length) {
        const error = new Error('Google email is already connected to another account');
        error.code = 'GOOGLE_ACCOUNT_CONFLICT';
        throw error;
    }

    const baseUsername = (profile.name || profile.email.split('@')[0])
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}_-]+/gu, '_')
        .replace(/^[_-]+|[_-]+$/g, '')
        .slice(0, 220) || 'google_user';
    const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 12);

    for (let attempt = 0; attempt < 5; attempt++) {
        const username = attempt === 0
            ? baseUsername
            : `${baseUsername.slice(0, 210)}_${crypto.randomBytes(4).toString('hex')}`;
        try {
            await db.query(
                'INSERT INTO users (username, display_name, password_hash, email, google_id) VALUES (?, ?, ?, ?, ?)',
                [username, normalizeDisplayName(profile.name), passwordHash, profile.email, profile.googleId]
            );
            const [createdUsers] = await db.query(
                'SELECT id, username, display_name, role FROM users WHERE google_id = ?',
                [profile.googleId]
            );
            if (!createdUsers.length) {
                throw new Error('New Google account could not be loaded');
            }
            return createdUsers[0];
        } catch (error) {
            if (error.code !== 'ER_DUP_ENTRY') {
                throw error;
            }

            const [racedUsers] = await db.query(
                'SELECT id, username, display_name, role FROM users WHERE google_id = ?',
                [profile.googleId]
            );
            if (racedUsers.length) {
                return ensureGoogleDisplayName(racedUsers[0], profile.name);
            }

            const [racedEmails] = await db.query('SELECT id FROM users WHERE email = ?', [profile.email]);
            if (racedEmails.length) {
                const conflict = new Error('Google email is already connected to another account');
                conflict.code = 'GOOGLE_ACCOUNT_CONFLICT';
                throw conflict;
            }

            if (attempt === 4) {
                throw error;
            }
        }
    }
}

// Register
router.post('/register', rateLimit({ windowMs: 60 * 60 * 1000, max: 5 }), async (req, res) => {
    const { username, password } = req.body || {};

    if (
        typeof username !== 'string' ||
        !username.trim() ||
        username.length > 255 ||
        typeof password !== 'string' ||
        Buffer.byteLength(password, 'utf8') < 12 ||
        Buffer.byteLength(password, 'utf8') > 72
    ) {
        return res.status(400).json({ message: 'Username is required and password must contain 12 to 72 UTF-8 bytes' });
    }

    try {
        // Check if user exists
        const [existing] = await db.query('SELECT id FROM users WHERE username = ?', [username.trim()]);
        if (existing.length > 0) {
            return res.status(409).json({ message: 'Username already exists' });
        }

        const hash = await bcrypt.hash(password, 12);

        // Insert user
        await db.query('INSERT INTO users (username, password_hash) VALUES (?, ?)', [username.trim(), hash]);

        res.status(201).json({ message: 'User registered successfully' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

// Login
router.post('/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 10 }), async (req, res) => {
    const { username, password } = req.body || {};

    if (
        typeof username !== 'string' ||
        !username.trim() ||
        username.length > 255 ||
        typeof password !== 'string' ||
        !password ||
        Buffer.byteLength(password, 'utf8') > 72
    ) {
        return res.status(401).json({ message: 'Invalid credentials' });
    }

    try {
        const [users] = await db.query(
            'SELECT id, username, display_name, role, password_hash FROM users WHERE username = ?',
            [username.trim()]
        );
        if (users.length === 0) {
            return res.status(401).json({ message: 'Invalid credentials' });
        }

        const user = users[0];
        const isMatch = await bcrypt.compare(password, user.password_hash);

        if (!isMatch) {
            return res.status(401).json({ message: 'Invalid credentials' });
        }

        const token = createAuthToken(user);

        res.json({
            token,
            role: user.role,
            username: user.username,
            displayName: getDisplayName(user)
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

router.get('/google/status', (req, res) => {
    try {
        res.json({ enabled: Boolean(googleOAuth.getGoogleOAuthConfig()) });
    } catch (error) {
        console.error('Google OAuth configuration is invalid:', error);
        res.status(500).json({ message: 'Google login configuration is invalid' });
    }
});

router.get('/google', (req, res) => {
    let config;
    try {
        config = googleOAuth.getGoogleOAuthConfig();
    } catch (error) {
        console.error('Google OAuth configuration is invalid:', error);
        return res.redirect('/login.html?error=google_configuration_error');
    }
    if (!config) {
        return res.redirect('/login.html?error=google_not_configured');
    }

    const { authorizationUrl, cookieValue } = googleOAuth.createAuthorizationRequest(config);
    googleOAuth.setCookie(res, googleOAuth.OAUTH_COOKIE, cookieValue, 600, config.secureCookie);
    res.redirect(authorizationUrl);
});

router.get('/google/callback', async (req, res) => {
    let config;
    try {
        config = googleOAuth.getGoogleOAuthConfig();
    } catch (error) {
        console.error('Google OAuth configuration is invalid:', error);
        return res.redirect('/login.html?error=google_configuration_error');
    }
    if (!config) {
        return res.redirect('/login.html?error=google_not_configured');
    }

    googleOAuth.clearCookie(res, googleOAuth.OAUTH_COOKIE, config.secureCookie);
    const state = googleOAuth.verifyOAuthState(req, req.query.state, config);
    if (!state || typeof req.query.code !== 'string' || req.query.error) {
        return res.redirect('/login.html?error=google_login_failed');
    }

    try {
        const idToken = await googleOAuth.exchangeAuthorizationCode(req.query.code, state.verifier, config);
        const profile = await googleOAuth.verifyGoogleIdToken(idToken, state.nonce, config);
        const user = await findOrCreateGoogleUser(profile);
        const loginToken = jwt.sign(
            { id: user.id, purpose: 'google_login' },
            process.env.JWT_SECRET,
            { expiresIn: '60s', algorithm: 'HS256' }
        );
        googleOAuth.setCookie(res, googleOAuth.LOGIN_COOKIE, loginToken, 60, config.secureCookie);
        res.redirect('/login.html?google_login=1');
    } catch (error) {
        if (error.code === 'GOOGLE_ACCOUNT_CONFLICT') {
            return res.redirect('/login.html?error=google_account_conflict');
        }
        console.error('Google login failed:', error);
        res.redirect('/login.html?error=google_login_failed');
    }
});

router.post('/google/session', async (req, res) => {
    let config;
    try {
        config = googleOAuth.getGoogleOAuthConfig();
    } catch (error) {
        console.error('Google OAuth configuration is invalid:', error);
        return res.status(500).json({ message: 'Google login configuration is invalid' });
    }
    if (!config) {
        return res.status(503).json({ message: 'Google login is not configured' });
    }

    const loginToken = googleOAuth.readCookie(req, googleOAuth.LOGIN_COOKIE);
    googleOAuth.clearCookie(res, googleOAuth.LOGIN_COOKIE, config.secureCookie);
    if (!loginToken) {
        return res.status(401).json({ message: 'Google login session expired' });
    }

    try {
        const decoded = jwt.verify(loginToken, process.env.JWT_SECRET, { algorithms: ['HS256'] });
        if (decoded.purpose !== 'google_login' || !decoded.id) {
            return res.status(401).json({ message: 'Google login session is invalid' });
        }

        const [users] = await db.query(
            'SELECT id, username, display_name, role FROM users WHERE id = ?',
            [decoded.id]
        );
        if (!users.length) {
            return res.status(401).json({ message: 'Google login session is invalid' });
        }

        const user = users[0];
        res.json({
            token: createAuthToken(user),
            role: user.role,
            username: user.username,
            displayName: getDisplayName(user)
        });
    } catch (error) {
        if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
            return res.status(401).json({ message: 'Google login session expired' });
        }
        console.error('Google login session failed:', error);
        res.status(500).json({ message: 'Server error' });
    }
});

// Get current user info (including score)
router.get('/me', verifyToken, async (req, res) => {
    try {
        const [users] = await db.query(
            'SELECT id, username, display_name, role, total_score FROM users WHERE id = ?',
            [req.user.id]
        );
        if (users.length === 0) {
            return res.status(404).json({ message: 'User not found' });
        }
        const user = users[0];
        res.json({
            id: user.id,
            username: user.username,
            displayName: getDisplayName(user),
            role: user.role,
            total_score: user.total_score
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

router.put('/me', verifyToken, async (req, res) => {
    const displayName = normalizeDisplayName(req.body?.displayName);
    if (!displayName) {
        return res.status(400).json({
            message: 'El nombre visible debe tener entre 1 y 50 caracteres y no incluir controles.'
        });
    }

    try {
        const [result] = await db.query(
            'UPDATE users SET display_name = ? WHERE id = ?',
            [displayName, req.user.id]
        );
        if (result.affectedRows === 0) {
            const [users] = await db.query('SELECT id FROM users WHERE id = ?', [req.user.id]);
            if (!users.length) return res.status(404).json({ message: 'User not found' });
        }
        res.json({ displayName });
    } catch (error) {
        console.error('Error updating profile display name:', error);
        res.status(500).json({ message: 'Server error' });
    }
});

module.exports = router;
