const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

Object.assign(process.env, {
    DB_HOST: '127.0.0.1',
    DB_USER: 'admin_sessions_test',
    DB_PASSWORD: 'admin_sessions_test_password',
    DB_NAME: 'admin_sessions_test',
    JWT_SECRET: 'admin-sessions-test-secret-at-least-32-bytes'
});

const db = require('../src/config/db');
const rules = require('../src/services/gameRules');
const adminRoutes = require('../src/routes/admin');
const originalQuery = db.query;
const currentYear = rules.getSeasonYear();
const insertedSessions = [];

db.query = async (sql, params = []) => {
    if (sql.includes('INSERT INTO sessions')) {
        insertedSessions.push(params);
        return [{ insertId: insertedSessions.length }, []];
    }
    throw new Error(`Unexpected database query: ${sql}`);
};

const app = express();
app.use(express.json());
app.use('/api/admin', adminRoutes);
const server = app.listen(0, '127.0.0.1');
const baseUrl = new Promise(resolve => {
    server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}`));
});
const adminToken = jwt.sign(
    { id: 99, username: 'admin-session-test', role: 'admin' },
    process.env.JWT_SECRET,
    { algorithm: 'HS256' }
);

after(async () => {
    db.query = originalQuery;
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
});

async function createSession(body) {
    return fetch(`${await baseUrl}/api/admin/sessions`, {
        method: 'POST',
        headers: {
            authorization: `Bearer ${adminToken}`,
            'content-type': 'application/json'
        },
        body: JSON.stringify(body)
    });
}

test('mirror sessions inherit the fixed global closing date', async () => {
    const seasonYear = currentYear + 1;
    const response = await createSession({
        name: 'Espejo futuro',
        visibility: 'public',
        listMode: 'mirror',
        seasonYear,
        deadlineDate: '2099-12-31'
    });

    assert.equal(response.status, 201);
    const data = await response.json();
    assert.equal(data.deadlineDate, `${seasonYear}-01-20`);
    assert.equal(data.deadline, `${seasonYear}-01-21T03:00:00.000Z`);
    assert.equal(insertedSessions[0][5], `${seasonYear}-01-20`);
});

test('custom sessions accept a future seasonal deadline and reject another season', async () => {
    const accepted = await createSession({
        name: 'Lista propia',
        visibility: 'private',
        listMode: 'custom',
        seasonYear: currentYear,
        deadlineDate: `${currentYear}-12-31`
    });
    assert.equal(accepted.status, 201);
    const acceptedData = await accepted.json();
    assert.match(acceptedData.inviteCode, /^[A-F0-9]{12}$/);
    assert.equal(acceptedData.deadlineDate, `${currentYear}-12-31`);

    const rejected = await createSession({
        name: 'Fecha fuera de temporada',
        visibility: 'public',
        listMode: 'custom',
        seasonYear: currentYear,
        deadlineDate: `${currentYear + 1}-01-01`
    });
    assert.equal(rejected.status, 400);
    assert.equal(insertedSessions.length, 2);
});
