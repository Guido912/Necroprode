const crypto = require('crypto');

const GOOGLE_KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const OAUTH_COOKIE = 'necroprode_google_oauth';
const LOGIN_COOKIE = 'necroprode_google_login';

let signingKeysCache = null;

function getGoogleOAuthConfig() {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const callbackUrl = process.env.GOOGLE_CALLBACK_URL;

    if (!clientId && !clientSecret && !callbackUrl) {
        return null;
    }

    if (!clientId || !clientSecret || !callbackUrl) {
        throw new Error('Google OAuth requires GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_CALLBACK_URL');
    }

    const parsedCallbackUrl = new URL(callbackUrl);
    const isLocalHttp = parsedCallbackUrl.protocol === 'http:' &&
        (parsedCallbackUrl.hostname === 'localhost' || parsedCallbackUrl.hostname === '127.0.0.1');
    if (
        (parsedCallbackUrl.protocol !== 'https:' && !isLocalHttp) ||
        parsedCallbackUrl.pathname !== '/api/auth/google/callback' ||
        parsedCallbackUrl.username ||
        parsedCallbackUrl.password ||
        parsedCallbackUrl.search ||
        parsedCallbackUrl.hash
    ) {
        throw new Error('GOOGLE_CALLBACK_URL must be the app callback URL and use HTTPS outside localhost');
    }

    return {
        clientId,
        clientSecret,
        callbackUrl,
        secureCookie: parsedCallbackUrl.protocol === 'https:'
    };
}

function createRandomValue(bytes = 32) {
    return crypto.randomBytes(bytes).toString('base64url');
}

function signOAuthState(state, nonce, verifier, clientSecret) {
    return crypto.createHmac('sha256', clientSecret)
        .update(`${state}.${nonce}.${verifier}`)
        .digest('base64url');
}

function createAuthorizationRequest(config) {
    const state = createRandomValue();
    const nonce = createRandomValue();
    const verifier = createRandomValue(48);
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const signature = signOAuthState(state, nonce, verifier, config.clientSecret);
    const authorizationUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');

    authorizationUrl.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.callbackUrl,
        response_type: 'code',
        scope: 'openid email profile',
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        prompt: 'select_account'
    }).toString();

    return {
        authorizationUrl: authorizationUrl.toString(),
        cookieValue: `${state}.${nonce}.${verifier}.${signature}`
    };
}

function constantTimeEqual(left, right) {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function readCookie(req, name) {
    const cookies = (req.headers.cookie || '').split(';');
    const cookie = cookies.map(value => value.trim()).find(value => value.startsWith(`${name}=`));
    if (!cookie) {
        return null;
    }

    try {
        return decodeURIComponent(cookie.slice(name.length + 1));
    } catch {
        return null;
    }
}

function setCookie(res, name, value, maxAge, secure) {
    res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}

function clearCookie(res, name, secure) {
    setCookie(res, name, '', 0, secure);
}

function verifyOAuthState(req, state, config) {
    const cookie = readCookie(req, OAUTH_COOKIE);
    const parts = cookie && cookie.split('.');
    if (typeof state !== 'string' || !parts || parts.length !== 4) {
        return null;
    }

    const [cookieState, nonce, verifier, signature] = parts;
    const expectedSignature = signOAuthState(cookieState, nonce, verifier, config.clientSecret);
    if (!constantTimeEqual(state, cookieState) || !constantTimeEqual(signature, expectedSignature)) {
        return null;
    }

    return { nonce, verifier };
}

async function fetchJson(url, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
        const response = await fetch(url, { ...options, signal: controller.signal });
        const data = await response.json();
        if (!response.ok) {
            throw new Error(`Google OAuth request failed (${response.status}): ${data.error_description || data.error || 'unknown error'}`);
        }
        return { response, data };
    } finally {
        clearTimeout(timeout);
    }
}

async function exchangeAuthorizationCode(code, verifier, config) {
    const body = new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: config.callbackUrl
    });

    const { data } = await fetchJson(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body
    });

    if (typeof data.id_token !== 'string') {
        throw new Error('Google OAuth response did not include an ID token');
    }
    return data.id_token;
}

async function getGoogleSigningKey(keyId, forceRefresh = false) {
    if (!forceRefresh && signingKeysCache && signingKeysCache.expiresAt > Date.now()) {
        const cachedKey = signingKeysCache.keys.find(key => key.kid === keyId);
        if (cachedKey) {
            return cachedKey;
        }
        forceRefresh = true;
    }

    const { response, data } = await fetchJson(GOOGLE_KEYS_URL, {});
    if (!Array.isArray(data.keys)) {
        throw new Error('Google OAuth signing keys response is invalid');
    }

    const cacheControl = response.headers.get('cache-control') || '';
    const maxAge = Number((cacheControl.match(/max-age=(\d+)/i) || [])[1]);
    const cacheDuration = Number.isFinite(maxAge) ? Math.min(maxAge * 1000, 60 * 60 * 1000) : 5 * 60 * 1000;
    signingKeysCache = { keys: data.keys, expiresAt: Date.now() + cacheDuration };

    const key = signingKeysCache.keys.find(candidate => candidate.kid === keyId);
    if (!key) {
        throw new Error('Google OAuth signing key was not found');
    }
    return key;
}

function decodeJwtPart(value) {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

function verifySigningKeySignature(signingKey, content, signature) {
    if (signingKey.kty !== 'RSA' || (signingKey.use && signingKey.use !== 'sig') ||
        (signingKey.alg && signingKey.alg !== 'RS256')) {
        throw new Error('Google OAuth signing key is invalid');
    }

    const publicKey = crypto.createPublicKey({ key: signingKey, format: 'jwk' });
    return crypto.verify(
        'RSA-SHA256',
        Buffer.from(content),
        publicKey,
        Buffer.from(signature, 'base64url')
    );
}

async function verifyGoogleIdToken(idToken, expectedNonce, config) {
    if (typeof idToken !== 'string') {
        throw new Error('Google returned an invalid ID token');
    }
    const parts = idToken.split('.');
    if (parts.length !== 3 || parts.some(part => !part)) {
        throw new Error('Google returned an invalid ID token');
    }

    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const header = decodeJwtPart(encodedHeader);
    const claims = decodeJwtPart(encodedPayload);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
        throw new Error('Google ID token uses an unsupported signing algorithm');
    }

    let signingKey = await getGoogleSigningKey(header.kid);
    const signedContent = `${encodedHeader}.${encodedPayload}`;
    let validSignature = verifySigningKeySignature(signingKey, signedContent, encodedSignature);

    if (!validSignature) {
        signingKey = await getGoogleSigningKey(header.kid, true);
        validSignature = verifySigningKeySignature(signingKey, signedContent, encodedSignature);
    }

    const now = Math.floor(Date.now() / 1000);
    const audienceMatches = claims.aud === config.clientId ||
        (Array.isArray(claims.aud) && claims.aud.includes(config.clientId));
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
    if (
        !validSignature ||
        !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) ||
        !audienceMatches ||
        ((Array.isArray(claims.aud) && claims.aud.length > 1) && claims.azp !== config.clientId) ||
        (claims.azp && claims.azp !== config.clientId) ||
        typeof claims.exp !== 'number' ||
        claims.exp <= now ||
        typeof claims.iat !== 'number' ||
        claims.iat > now + 60 ||
        (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > now + 60)) ||
        claims.nonce !== expectedNonce ||
        claims.email_verified !== true ||
        typeof claims.sub !== 'string' ||
        !claims.sub ||
        !/^[^@\s]+@[^@\s]+$/.test(email)
    ) {
        throw new Error('Google ID token validation failed');
    }

    return {
        googleId: claims.sub,
        email,
        name: typeof claims.name === 'string' ? claims.name : ''
    };
}

module.exports = {
    OAUTH_COOKIE,
    LOGIN_COOKIE,
    getGoogleOAuthConfig,
    createAuthorizationRequest,
    setCookie,
    clearCookie,
    verifyOAuthState,
    exchangeAuthorizationCode,
    verifyGoogleIdToken,
    readCookie
};
