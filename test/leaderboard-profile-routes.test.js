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
const gameRules = require('../src/services/gameRules');
const originalQuery = db.query;
const listRoutes = require('../src/routes/list');

db.query = async (sql, params = []) => {
    const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (statement.startsWith('select id, coalesce(nullif(display_name')) {
        return [[
            { id: 17, username: 'Nombre Público', total_score: 25 },
            { id: 29, username: 'legacy_username', total_score: 10 }
        ], []];
    }
    if (statement.includes('from lists where session_id is null and season_year = ?')) {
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
    assert.deepEqual(
        data.leaderboard
            .map(({ username, isCurrentUser }) => ({ username, isCurrentUser }))
            .sort((left, right) => left.username.localeCompare(right.username)),
        [
            { username: 'legacy_username', isCurrentUser: false },
            { username: 'Nombre Público', isCurrentUser: true }
        ]
    );
    assert.equal(Object.hasOwn(data.leaderboard[0], 'id'), false);
});

test('global leaderboard does not expose lists before the editing deadline', async () => {
    const originalHasDeadlinePassed = gameRules.hasDeadlinePassed;
    gameRules.hasDeadlinePassed = () => false;
    const originalQueryForTest = db.query;
    db.query = async () => {
        throw new Error('Database should not be queried while the leaderboard is locked.');
    };

    try {
        const response = await fetch(`${await baseUrl}/api/list/leaderboard`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        assert.equal(response.status, 403);
        assert.deepEqual(await response.json(), {
            message: 'El leaderboard estará disponible después del cierre de la ventana de edición.',
            available: false,
            seasonYear: gameRules.getLeaderboardSeasonYear(),
            deadlineDate: `${gameRules.getLeaderboardSeasonYear()}-01-20`
        });
    } finally {
        gameRules.hasDeadlinePassed = originalHasDeadlinePassed;
        db.query = originalQueryForTest;
    }
});
