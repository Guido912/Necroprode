const express = require('express');
const router = express.Router();
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const db = require('../config/db');
const { verifyToken } = require('../middleware/authMiddleware');
const rateLimit = require('../middleware/rateLimit');
const googleOAuth = require('../config/google-oauth');
const nodemailer = require('nodemailer');

router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
});

function createAuthToken(user, rememberMe = false) {
    return jwt.sign(
        { id: user.id, username: user.username, role: user.role },
        process.env.JWT_SECRET,
        { expiresIn: rememberMe ? '30d' : '1h', algorithm: 'HS256' }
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

function normalizeEmail(value) {
    if (typeof value !== 'string') return null;
    const email = value.normalize('NFKC').trim().toLowerCase();
    if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    return email;
}

function hashPasswordInput(password) {
    return crypto.createHash('sha256').update(password, 'utf8').digest('hex');
}

function hashPassword(password) {
    return bcrypt.hash(hashPasswordInput(password), 12);
}

async function comparePassword(password, passwordHash) {
    if (
        Buffer.byteLength(password, 'utf8') <= 72
        && await bcrypt.compare(password, passwordHash)
    ) {
        return true;
    }
    return bcrypt.compare(hashPasswordInput(password), passwordHash);
}

function getSmtpConfig() {
    const host = process.env.SMTP_HOST?.trim();
    const port = Number(process.env.SMTP_PORT || 587);
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS;
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !pass) {
        return null;
    }
    return {
        host,
        port,
        secure: process.env.SMTP_SECURE === 'true',
        auth: { user, pass },
        from: process.env.SMTP_FROM?.trim() || user
    };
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
    const passwordHash = await hashPassword(crypto.randomBytes(32).toString('base64url'));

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
    const { username, password, email: emailValue } = req.body || {};
    const email = normalizeEmail(emailValue);
    if (typeof emailValue !== 'string' || !emailValue.trim()) {
        return res.status(400).json({ message: 'Ingresá un email para crear tu cuenta.' });
    }
    if (!email) {
        return res.status(400).json({ message: 'El email no tiene un formato válido.' });
    }

    if (typeof username !== 'string' || !username.trim()) {
        return res.status(400).json({ message: 'Ingresá un nombre de usuario.' });
    }
    if (username.length > 255) {
        return res.status(400).json({ message: 'El nombre de usuario no puede superar los 255 caracteres.' });
    }
    if (typeof password !== 'string' || !password) {
        return res.status(400).json({ message: 'Ingresá una contraseña.' });
    }

    try {
        // Check if user exists
        const [existing] = await db.query('SELECT id FROM users WHERE username = ?', [username.trim()]);
        if (existing.length > 0) {
            return res.status(409).json({ message: 'Ese nombre de usuario ya está en uso. Probá con otro.' });
        }
        const [existingEmails] = await db.query('SELECT id FROM users WHERE email = ?', [email]);
        if (existingEmails.length > 0) {
            return res.status(409).json({ message: 'Ese email ya está asociado a otra cuenta.' });
        }

        const hash = await hashPassword(password);

        // Insert user
        await db.query(
            'INSERT INTO users (username, password_hash, email) VALUES (?, ?, ?)',
            [username.trim(), hash, email]
        );

        res.status(201).json({ message: 'Tu cuenta se creó correctamente.' });
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({
                message: 'Ya existe una cuenta con ese nombre de usuario o email.'
            });
        }
        console.error(error);
        res.status(500).json({ message: 'No se pudo crear la cuenta. Intentá de nuevo en unos minutos.' });
    }
});

// Login
router.post('/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 10 }), async (req, res) => {
    const { username, password, rememberMe } = req.body || {};

    if (
        typeof username !== 'string' ||
        !username.trim() ||
        username.length > 255 ||
        typeof password !== 'string' ||
        !password
    ) {
        return res.status(401).json({ message: 'El usuario o la contraseña no son correctos.' });
    }

    try {
        const [users] = await db.query(
            'SELECT id, username, display_name, role, password_hash FROM users WHERE username = ?',
            [username.trim()]
        );
        if (users.length === 0) {
            return res.status(401).json({ message: 'El usuario o la contraseña no son correctos.' });
        }

        const user = users[0];
        const isMatch = await comparePassword(password, user.password_hash);

        if (!isMatch) {
            return res.status(401).json({ message: 'El usuario o la contraseña no son correctos.' });
        }

        const token = createAuthToken(user, rememberMe === true);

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

router.post('/forgot-password', rateLimit({ windowMs: 15 * 60 * 1000, max: 5 }), async (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const email = normalizeEmail(req.body?.email);

    if (!username || username.length > 255 || !email) {
        return res.status(400).json({ message: 'Ingresá tu usuario y un email válido.' });
    }

    try {
        const smtp = getSmtpConfig();
        if (!smtp) {
            console.warn('Password reset requested but SMTP is not configured');
            return res.status(503).json({
                message: 'La recuperación por email todavía no está configurada. Si podés iniciar sesión, cambiá la contraseña desde Mi perfil; si no, contactá al administrador.'
            });
        }

        const [users] = await db.query(
            'SELECT id, email FROM users WHERE username = ? AND email = ?',
            [username, email]
        );

        if (users.length) {
            const rawToken = crypto.randomBytes(32).toString('base64url');
            const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
            await db.query(
                'UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL',
                [users[0].id]
            );
            await db.query(
                'INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 30 MINUTE))',
                [users[0].id, tokenHash]
            );

            const appUrl = (process.env.PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/$/, '');
            const resetUrl = `${appUrl}/forgot-password.html?reset=${encodeURIComponent(rawToken)}`;
            const transporter = nodemailer.createTransport({
                host: smtp.host,
                port: smtp.port,
                secure: smtp.secure,
                auth: smtp.auth
            });
            await transporter.sendMail({
                from: smtp.from,
                to: email,
                subject: 'Recuperación de contraseña - Necroprode',
                text: `Usá este enlace para crear una contraseña nueva. Vence en 30 minutos:\n\n${resetUrl}\n\nSi no solicitaste este cambio, ignorá este mensaje.`,
                html: `<p>Usá este enlace para crear una contraseña nueva. Vence en 30 minutos:</p><p><a href="${resetUrl}">Restablecer contraseña</a></p><p>Si no solicitaste este cambio, ignorá este mensaje.</p>`
            });
        }

        res.json({ message: 'Si los datos coinciden con una cuenta, recibirás un email con las instrucciones.' });
    } catch (error) {
        console.error('Password reset request failed:', error);
        res.status(500).json({ message: 'No se pudo procesar la solicitud.' });
    }
});

router.post('/reset-password', rateLimit({ windowMs: 15 * 60 * 1000, max: 10 }), async (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    const password = req.body?.password;
    if (!token || typeof password !== 'string' || !password) {
        return res.status(400).json({ message: 'Ingresá una contraseña nueva.' });
    }

    try {
        const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        const [tokens] = await db.query(
            'SELECT id, user_id FROM password_reset_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > NOW()',
            [tokenHash]
        );
        if (!tokens.length) {
            return res.status(400).json({ message: 'El enlace de recuperación no es válido o venció.' });
        }

        const hash = await hashPassword(password);
        await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, tokens[0].user_id]);
        await db.query(
            'UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL',
            [tokens[0].user_id]
        );
        res.json({ message: 'La contraseña se restableció correctamente.' });
    } catch (error) {
        console.error('Password reset failed:', error);
        res.status(500).json({ message: 'No se pudo restablecer la contraseña.' });
    }
});

// Get current user info (including score)
router.get('/me', verifyToken, async (req, res) => {
    try {
        const [users] = await db.query(
            'SELECT id, username, display_name, role, total_score, email FROM users WHERE id = ?',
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
            total_score: user.total_score,
            email: user.email || null
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

router.put('/me', verifyToken, async (req, res) => {
    const displayName = normalizeDisplayName(req.body?.displayName);
    const hasEmail = Object.prototype.hasOwnProperty.call(req.body || {}, 'email');
    const email = req.body?.email === null || req.body?.email === ''
        ? null
        : normalizeEmail(req.body?.email);
    if (hasEmail && req.body?.email && !email) {
        return res.status(400).json({ message: 'El email no tiene un formato válido.' });
    }
    if (!displayName) {
        return res.status(400).json({
            message: 'El nombre visible debe tener entre 1 y 50 caracteres y no incluir controles.'
        });
    }

    try {
        let result;
        if (hasEmail) {
            [result] = await db.query(
                'UPDATE users SET display_name = ?, email = ? WHERE id = ?',
                [displayName, email, req.user.id]
            );
        } else {
            [result] = await db.query(
                'UPDATE users SET display_name = ? WHERE id = ?',
                [displayName, req.user.id]
            );
        }
        if (result.affectedRows === 0) {
            const [users] = await db.query('SELECT id FROM users WHERE id = ?', [req.user.id]);
            if (!users.length) return res.status(404).json({ message: 'User not found' });
        }
        res.json({ displayName, email: hasEmail ? email : null });
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ message: 'Ese email ya está asociado a otra cuenta.' });
        }
        console.error('Error updating profile display name:', error);
        res.status(500).json({ message: 'Server error' });
    }
});

router.put('/password', verifyToken, async (req, res) => {
    const currentPassword = req.body?.currentPassword;
    const newPassword = req.body?.newPassword;
    if (
        typeof currentPassword !== 'string'
        || !currentPassword
        || typeof newPassword !== 'string'
        || !newPassword
    ) {
        return res.status(400).json({ message: 'Ingresá tu contraseña actual y una contraseña nueva.' });
    }

    try {
        const [users] = await db.query(
            'SELECT password_hash FROM users WHERE id = ?',
            [req.user.id]
        );
        if (!users.length || !await comparePassword(currentPassword, users[0].password_hash)) {
            return res.status(401).json({ message: 'La contraseña actual no es correcta.' });
        }

        const hash = await hashPassword(newPassword);
        await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, req.user.id]);
        await db.query(
            'UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL',
            [req.user.id]
        );
        res.json({ message: 'Contraseña actualizada correctamente.' });
    } catch (error) {
        console.error('Error changing password:', error);
        res.status(500).json({ message: 'No se pudo cambiar la contraseña.' });
    }
});

module.exports = router;
