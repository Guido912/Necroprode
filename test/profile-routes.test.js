const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

Object.assign(process.env, {
    DB_HOST: '127.0.0.1',
    DB_USER: 'profile_test',
    DB_PASSWORD: 'profile_test_password',
    DB_NAME: 'profile_test',
    JWT_SECRET: 'profile-route-test-secret-with-at-least-32-bytes'
});

const db = require('../src/config/db');
const originalQuery = db.query;
const authRoutes = require('../src/routes/auth');
const user = {
    id: 17,
    username: 'google_generated_name',
    display_name: null,
    role: 'user',
    total_score: 25,
    email: 'private@example.com'
};
let updateCount = 0;

db.query = async (sql, params = []) => {
    const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (statement.startsWith('select id, username, display_name, role, total_score, email from users where id = ?')) {
        return [[user], []];
    }
    if (statement.startsWith('update users set display_name = ?, email = ? where id = ?')) {
        assert.equal(params[2], user.id);
        user.display_name = params[0];
        user.email = params[1];
        updateCount += 1;
        return [{ affectedRows: 1 }, []];
    }
    if (statement.startsWith('update users set display_name = ? where id = ?')) {
        assert.equal(params[1], user.id);
        user.display_name = params[0];
        updateCount += 1;
        return [{ affectedRows: 1 }, []];
    }
    if (statement.startsWith('select id from users where id = ?')) {
        return [params[0] === user.id ? [{ id: user.id }] : [], []];
    }
    throw new Error(`Unexpected database query: ${statement}`);
};

const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);
const server = app.listen(0, '127.0.0.1');
const baseUrl = new Promise(resolve => {
    server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}`));
});
const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role },
    process.env.JWT_SECRET,
    { algorithm: 'HS256' }
);
const authHeader = { 'Authorization': `Bearer ${token}` };

after(async () => {
    db.query = originalQuery;
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
});

test('GET /me falls back to the login username and returns the private recovery email', async () => {
    user.display_name = null;
    const response = await fetch(`${await baseUrl}/api/auth/me`, { headers: authHeader });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        id: user.id,
        username: user.username,
        displayName: user.username,
        role: user.role,
        total_score: user.total_score,
        email: 'private@example.com'
    });
});

test('PUT /me normalizes and saves an editable public display name', async () => {
    const response = await fetch(`${await baseUrl}/api/auth/me`, {
        method: 'PUT',
        headers: { ...authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: '  Nombre   Público  ' })
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { displayName: 'Nombre Público', email: null });
    assert.equal(user.display_name, 'Nombre Público');
    assert.equal(user.username, 'google_generated_name');
    assert.equal(updateCount, 1);
});

test('PUT /me rejects empty, oversized, and non-string display names without writing', async () => {
    for (const displayName of ['', '   ', 'a'.repeat(51), 'Invalid\nName', { name: 'Invalid' }]) {
        const response = await fetch(`${await baseUrl}/api/auth/me`, {
            method: 'PUT',
            headers: { ...authHeader, 'Content-Type': 'application/json' },
            body: JSON.stringify({ displayName })
        });
        assert.equal(response.status, 400);
    }
    assert.equal(updateCount, 1);
});
