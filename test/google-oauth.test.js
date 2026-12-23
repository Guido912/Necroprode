const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const googleOAuth = require('../src/config/google-oauth');

const configVariables = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_CALLBACK_URL'];

function setOAuthConfig(t, values) {
    const originalValues = Object.fromEntries(
        configVariables.map(name => [name, process.env[name]])
    );
    t.after(() => {
        for (const [name, value] of Object.entries(originalValues)) {
            if (value === undefined) {
                delete process.env[name];
            } else {
                process.env[name] = value;
            }
        }
    });

    for (const [name, value] of Object.entries(values)) {
        process.env[name] = value;
    }
}

function createSignedIdToken(privateKey, claims, header = {}) {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const encodedHeader = encode({ alg: 'RS256', kid: 'test-google-key', ...header });
    const encodedClaims = encode(claims);
    const signedContent = `${encodedHeader}.${encodedClaims}`;
    const signature = crypto.sign('RSA-SHA256', Buffer.from(signedContent), privateKey).toString('base64url');
    return `${signedContent}.${signature}`;
}

test('Google OAuth stays disabled when no credentials are configured', (t) => {
    setOAuthConfig(t, {
        GOOGLE_CLIENT_ID: '',
        GOOGLE_CLIENT_SECRET: '',
        GOOGLE_CALLBACK_URL: ''
    });

    assert.equal(googleOAuth.getGoogleOAuthConfig(), null);
});

test('Google OAuth rejects partial credentials and non-HTTPS production callbacks', (t) => {
    setOAuthConfig(t, {
        GOOGLE_CLIENT_ID: 'client-id',
        GOOGLE_CLIENT_SECRET: '',
        GOOGLE_CALLBACK_URL: ''
    });
    assert.throws(() => googleOAuth.getGoogleOAuthConfig(), /requires GOOGLE_CLIENT_ID/);

    process.env.GOOGLE_CLIENT_SECRET = 'client-secret';
    process.env.GOOGLE_CALLBACK_URL = 'http://example.com/api/auth/google/callback';
    assert.throws(() => googleOAuth.getGoogleOAuthConfig(), /must be the app callback URL/);

    process.env.GOOGLE_CALLBACK_URL = 'https://necroprode.example.com/api/auth/google/callback';
    assert.equal(googleOAuth.getGoogleOAuthConfig().secureCookie, true);
});

test('Google authorization requests bind state and PKCE to the browser cookie', (t) => {
    setOAuthConfig(t, {
        GOOGLE_CLIENT_ID: 'client-id',
        GOOGLE_CLIENT_SECRET: 'client-secret',
        GOOGLE_CALLBACK_URL: 'http://localhost:3000/api/auth/google/callback'
    });

    const config = googleOAuth.getGoogleOAuthConfig();
    const request = googleOAuth.createAuthorizationRequest(config);
    const url = new URL(request.authorizationUrl);
    const [state, nonce, verifier] = request.cookieValue.split('.');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const req = {
        headers: { cookie: `${googleOAuth.OAUTH_COOKIE}=${request.cookieValue}` }
    };

    assert.equal(url.searchParams.get('state'), state);
    assert.equal(url.searchParams.get('nonce'), nonce);
    assert.equal(url.searchParams.get('code_challenge'), challenge);
    assert.deepEqual(googleOAuth.verifyOAuthState(req, state, config), { nonce, verifier });
    assert.equal(googleOAuth.verifyOAuthState(req, `${state}tampered`, config), null);

    const tamperedCookie = {
        headers: {
            cookie: `${googleOAuth.OAUTH_COOKIE}=${state}.${nonce}.${verifier}.invalid-signature`
        }
    };
    assert.equal(googleOAuth.verifyOAuthState(tamperedCookie, state, config), null);
});

test('Google ID tokens require a valid signature and trusted account claims', async (t) => {
    setOAuthConfig(t, {
        GOOGLE_CLIENT_ID: 'client-id',
        GOOGLE_CLIENT_SECRET: 'client-secret',
        GOOGLE_CALLBACK_URL: 'http://localhost:3000/api/auth/google/callback'
    });

    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = {
        ...publicKey.export({ format: 'jwk' }),
        kid: 'test-google-key',
        alg: 'RS256',
        use: 'sig'
    };
    const originalFetch = global.fetch;
    global.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }), {
        status: 200,
        headers: { 'cache-control': 'public, max-age=300' }
    });
    t.after(() => {
        global.fetch = originalFetch;
    });

    const now = Math.floor(Date.now() / 1000);
    const claims = {
        iss: 'https://accounts.google.com',
        aud: 'client-id',
        exp: now + 300,
        iat: now,
        nonce: 'expected-nonce',
        email_verified: true,
        sub: 'google-user-123',
        email: 'User@Example.com',
        name: 'Test User'
    };
    const validToken = createSignedIdToken(privateKey, claims);
    const profile = await googleOAuth.verifyGoogleIdToken(validToken, 'expected-nonce', {
        clientId: 'client-id'
    });

    assert.deepEqual(profile, {
        googleId: 'google-user-123',
        email: 'user@example.com',
        name: 'Test User'
    });

    const invalidClaims = [
        { aud: 'another-client' },
        { nonce: 'another-nonce' },
        { exp: now - 1 },
        { email_verified: false },
        { iss: 'https://attacker.example' }
    ];
    for (const changes of invalidClaims) {
        await assert.rejects(
            googleOAuth.verifyGoogleIdToken(createSignedIdToken(privateKey, { ...claims, ...changes }), 'expected-nonce', {
                clientId: 'client-id'
            }),
            /Google ID token validation failed/
        );
    }

    const [encodedHeader, , signature] = validToken.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ ...claims, email: 'attacker@example.com' })).toString('base64url');
    const forgedToken = `${encodedHeader}.${forgedPayload}.${signature}`;
    await assert.rejects(
        googleOAuth.verifyGoogleIdToken(forgedToken, 'expected-nonce', { clientId: 'client-id' }),
        /Google ID token validation failed/
    );
});

test('Google ID token verification refreshes signing keys after a signature mismatch', async (t) => {
    setOAuthConfig(t, {
        GOOGLE_CLIENT_ID: 'client-id',
        GOOGLE_CLIENT_SECRET: 'client-secret',
        GOOGLE_CALLBACK_URL: 'http://localhost:3000/api/auth/google/callback'
    });

    const stalePair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const currentPair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const keyId = 'refresh-test-key';
    const toJwk = (publicKey) => ({
        ...publicKey.export({ format: 'jwk' }),
        kid: keyId,
        alg: 'RS256',
        use: 'sig'
    });
    const responses = [toJwk(stalePair.publicKey), toJwk(currentPair.publicKey)];
    let keyRequests = 0;
    const originalFetch = global.fetch;
    global.fetch = async () => {
        const keys = responses[Math.min(keyRequests, responses.length - 1)];
        keyRequests += 1;
        return new Response(JSON.stringify({ keys: [keys] }), {
            status: 200,
            headers: { 'cache-control': 'public, max-age=300' }
        });
    };
    t.after(() => {
        global.fetch = originalFetch;
    });

    const now = Math.floor(Date.now() / 1000);
    const claims = {
        iss: 'https://accounts.google.com',
        aud: 'client-id',
        exp: now + 300,
        iat: now,
        nonce: 'expected-nonce',
        email_verified: true,
        sub: 'google-user-refresh',
        email: 'refresh@example.com',
        name: 'Refresh Test'
    };
    const token = createSignedIdToken(currentPair.privateKey, claims, { kid: keyId });

    const profile = await googleOAuth.verifyGoogleIdToken(token, 'expected-nonce', {
        clientId: 'client-id'
    });

    assert.equal(profile.googleId, 'google-user-refresh');
    assert.equal(keyRequests, 2);
});
