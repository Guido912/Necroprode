const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

Object.assign(process.env, {
    DB_HOST: '127.0.0.1',
    DB_USER: 'leaderboard_profile_test',
    DB_PASSWORD: 'leaderboard_profile_test_password',
    DB_NAME: 'leaderboard_profile_test',
    JWT_SECRET: 'leaderboard-profile-test-secret-at-least-32-bytes'
});

const db = require('../src/config/db');
const originalQuery = db.query;
const listRoutes = require('../src/routes/list');

db.query = async (sql, params = []) => {
    const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (statement.includes('from config where config_key = ?')) {
        return [[{ config_value: '2000-01-01T00:00:00Z' }], []];
    }
    if (statement.startsWith('select id, coalesce(nullif(display_name')) {
        return [[
            { id: 17, username: 'Nombre Público', total_score: 25 },
            { id: 29, username: 'legacy_username', total_score: 10 }
        ], []];
    }
    if (statement.startsWith('select name, is_dead, age, calculated_points, bonus_points from lists')) {
        return [[], []];
    }
    throw new Error(`Unexpected database query: ${statement}; params=${JSON.stringify(params)}`);
};

const app = express();
app.use(express.json());
app.use('/api/list', listRoutes);
const server = app.listen(0, '127.0.0.1');
const baseUrl = new Promise(resolve => {
    server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}`));
});
const token = jwt.sign(
    { id: 17, username: 'private_login_name', role: 'user' },
    process.env.JWT_SECRET,
    { algorithm: 'HS256' }
);

after(async () => {
    db.query = originalQuery;
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
});

test('leaderboard shows display names, falls back to usernames, and marks the current user privately', async () => {
    const response = await fetch(`${await baseUrl}/api/list/leaderboard`, {
        headers: { 'Authorization': `Bearer ${token}` }
    });

    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.available, true);
    assert.deepEqual(data.leaderboard.map(({ username, isCurrentUser }) => ({ username, isCurrentUser })), [
        { username: 'Nombre Público', isCurrentUser: true },
        { username: 'legacy_username', isCurrentUser: false }
    ]);
    assert.equal(Object.hasOwn(data.leaderboard[0], 'id'), false);
});
