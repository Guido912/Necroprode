const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');

Object.assign(process.env, {
    DB_HOST: '127.0.0.1',
    DB_USER: 'oauth_test',
    DB_PASSWORD: 'oauth_test_password',
    DB_NAME: 'oauth_test',
    JWT_SECRET: 'oauth-route-test-secret-with-at-least-32-bytes',
    GOOGLE_CLIENT_ID: 'oauth-route-test-client',
    GOOGLE_CLIENT_SECRET: 'oauth-route-test-secret',
    GOOGLE_CALLBACK_URL: 'http://localhost:3000/api/auth/google/callback'
});

const db = require('../src/config/db');
const googleOAuth = require('../src/config/google-oauth');
const authRoutes = require('../src/routes/auth');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const realFetch = global.fetch.bind(globalThis);
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const signingKey = {
    ...publicKey.export({ format: 'jwk' }),
    kid: 'oauth-route-test-key',
    alg: 'RS256',
    use: 'sig'
};
const users = [];
let nextUserId = 1;

function mockQuery(sql, params = []) {
    const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (statement.includes('from users where google_id = ?')) {
        const rows = users
            .filter(user => user.google_id === params[0])
            .map(({ id, username, display_name, role }) => ({ id, username, display_name, role }));
        return Promise.resolve([rows, []]);
    }
    if (statement.includes('from users where email = ?')) {
        const rows = users
            .filter(user => user.email === params[0])
            .map(({ id }) => ({ id }));
        return Promise.resolve([rows, []]);
    }
    if (statement.startsWith('insert into users')) {
        const [username, displayName, passwordHash, email, googleId] = params;
        if (users.some(user =>
            user.username.toLowerCase() === username.toLowerCase() ||
            user.email === email ||
            user.google_id === googleId
        )) {
            const error = new Error('Duplicate user');
            error.code = 'ER_DUP_ENTRY';
            return Promise.reject(error);
        }
        users.push({
            id: nextUserId++,
            username,
            display_name: displayName,
            password_hash: passwordHash,
            email,
            google_id: googleId,
            role: 'user'
        });
        return Promise.resolve([{ insertId: users[users.length - 1].id }, []]);
    }
    if (statement.startsWith('update users set display_name = ?')) {
        const user = users.find(item => item.id === params[1]);
        if (user && user.display_name === null) user.display_name = params[0];
        return Promise.resolve([{ affectedRows: user ? 1 : 0 }, []]);
    }
    if (statement.includes('from users where id = ?')) {
        const rows = users
            .filter(user => user.id === params[0])
            .map(({ id, username, display_name, role }) => ({ id, username, display_name, role }));
        return Promise.resolve([rows, []]);
    }
    return Promise.reject(new Error(`Unexpected database query: ${statement}`));
}

db.query = mockQuery;

const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);
const server = app.listen(0, '127.0.0.1');
const baseUrl = new Promise(resolve => {
    server.once('listening', () => {
        resolve(`http://127.0.0.1:${server.address().port}`);
    });
});

function signedIdToken(nonce, profile = {}) {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: signingKey.kid })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
        iss: 'https://accounts.google.com',
        aud: process.env.GOOGLE_CLIENT_ID,
        exp: now + 300,
        iat: now,
        nonce,
        email_verified: true,
        sub: 'google-route-user',
        email: 'google@example.com',
        name: 'Google Route User',
        ...profile
    })).toString('base64url');
    const signedContent = `${header}.${payload}`;
    const signature = crypto.sign('RSA-SHA256', Buffer.from(signedContent), privateKey).toString('base64url');
    return `${signedContent}.${signature}`;
}

function mockGoogleProvider(idTokenFactory, expectedVerifier) {
    let tokenExchanges = 0;
    let keyRequests = 0;
    global.fetch = async (input, options = {}) => {
        const url = String(input);
        if (url === TOKEN_URL) {
            tokenExchanges += 1;
            const form = new URLSearchParams(options.body);
            assert.equal(form.get('grant_type'), 'authorization_code');
            assert.equal(form.get('redirect_uri'), process.env.GOOGLE_CALLBACK_URL);
            assert.equal(form.get('code_verifier'), expectedVerifier);
            assert.equal(form.get('code'), 'test-authorization-code');
            return new Response(JSON.stringify({ id_token: idTokenFactory() }), {
                status: 200,
                headers: { 'content-type': 'application/json' }
            });
        }
        if (url === KEYS_URL) {
            keyRequests += 1;
            return new Response(JSON.stringify({ keys: [signingKey] }), {
                status: 200,
                headers: {
                    'content-type': 'application/json',
                    'cache-control': 'public, max-age=300'
                }
            });
        }
        return realFetch(input, options);
    };
    return () => ({ tokenExchanges, keyRequests });
}

function getCookiePair(response, name) {
    const cookie = response.headers.getSetCookie().find(value => value.startsWith(`${name}=`));
    assert.ok(cookie, `Expected ${name} cookie`);
    return cookie.split(';', 1)[0];
}

async function beginGoogleLogin() {
    const url = await baseUrl;
    const response = await realFetch(`${url}/api/auth/google`, { redirect: 'manual' });
    assert.equal(response.status, 302);

    const authorizationUrl = new URL(response.headers.get('location'));
    const cookiePair = getCookiePair(response, googleOAuth.OAUTH_COOKIE);
    const cookieValue = decodeURIComponent(cookiePair.slice(googleOAuth.OAUTH_COOKIE.length + 1));
    const [state, nonce, verifier] = cookieValue.split('.');
    assert.equal(authorizationUrl.searchParams.get('state'), state);
    assert.equal(authorizationUrl.searchParams.get('nonce'), nonce);
    return { authorizationUrl, cookiePair, state, nonce, verifier };
}

async function completeGoogleLogin(flow, state = flow.state) {
    const url = await baseUrl;
    const callbackUrl = new URL('/api/auth/google/callback', url);
    callbackUrl.searchParams.set('state', state);
    callbackUrl.searchParams.set('code', 'test-authorization-code');
    return realFetch(callbackUrl, {
        headers: { cookie: flow.cookiePair },
        redirect: 'manual'
    });
}

beforeEach(() => {
    users.length = 0;
    nextUserId = 1;
    global.fetch = realFetch;
});

after(async () => {
    global.fetch = realFetch;
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
});

test('Google callback creates a user and exchanges its short-lived cookie for an app JWT', async () => {
    const url = await baseUrl;
    const status = await realFetch(`${url}/api/auth/google/status`);
    assert.deepEqual(await status.json(), { enabled: true });

    const flow = await beginGoogleLogin();
    const stats = mockGoogleProvider(() => signedIdToken(flow.nonce), flow.verifier);
    const callback = await completeGoogleLogin(flow);

    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get('location'), '/login.html?google_login=1');
    assert.equal(users.length, 1);
    assert.equal(users[0].email, 'google@example.com');
    assert.equal(users[0].google_id, 'google-route-user');
    assert.equal(users[0].display_name, 'Google Route User');
    assert.equal(stats().tokenExchanges, 1);
    assert.equal(stats().keyRequests, 1);
    assert.ok(callback.headers.getSetCookie().some(cookie =>
        cookie.startsWith(`${googleOAuth.OAUTH_COOKIE}=`) && cookie.includes('Max-Age=0')
    ));

    const loginCookie = getCookiePair(callback, googleOAuth.LOGIN_COOKIE);
    const session = await realFetch(`${url}/api/auth/google/session`, {
        method: 'POST',
        headers: { cookie: loginCookie }
    });
    assert.equal(session.status, 200);
    const sessionData = await session.json();
    assert.equal(sessionData.username, 'Google_Route_User');
    assert.equal(sessionData.displayName, 'Google Route User');
    assert.equal(sessionData.role, 'user');
    assert.equal(jwt.verify(sessionData.token, process.env.JWT_SECRET).id, users[0].id);
    assert.ok(session.headers.getSetCookie().some(cookie =>
        cookie.startsWith(`${googleOAuth.LOGIN_COOKIE}=`) && cookie.includes('Max-Age=0')
    ));
});

test('Google callback rejects mismatched state before exchanging the code', async () => {
    const flow = await beginGoogleLogin();
    let exchangeCount = 0;
    global.fetch = async () => {
        exchangeCount += 1;
        throw new Error('Provider should not be called for invalid state');
    };

    const callback = await completeGoogleLogin(flow, `${flow.state}tampered`);
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get('location'), '/login.html?error=google_login_failed');
    assert.equal(exchangeCount, 0);
    assert.equal(users.length, 0);
});

test('Google callback does not link an email already attached to another account', async () => {
    users.push({
        id: nextUserId++,
        username: 'existing_user',
        email: 'google@example.com',
        google_id: 'different-google-account',
        role: 'user'
    });
    const flow = await beginGoogleLogin();
    mockGoogleProvider(
        () => signedIdToken(flow.nonce, { sub: 'new-google-account' }),
        flow.verifier
    );

    const callback = await completeGoogleLogin(flow);
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get('location'), '/login.html?error=google_account_conflict');
    assert.equal(users.length, 1);
});

test('Google session exchange rejects missing login cookies', async () => {
    const url = await baseUrl;
    const response = await realFetch(`${url}/api/auth/google/session`, { method: 'POST' });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).message, 'Google login session expired');
});
