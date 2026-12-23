const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

Object.assign(process.env, {
    DB_HOST: '127.0.0.1',
    DB_USER: 'duplicate_test',
    DB_PASSWORD: 'duplicate_test_password',
    DB_NAME: 'duplicate_test',
    JWT_SECRET: 'duplicate-list-test-secret-at-least-32-bytes'
});

const db = require('../src/config/db');
const listRoutes = require('../src/routes/list');
const originalQuery = db.query;
const originalGetConnection = db.getConnection;
let queryCount;
let connectionCount;

db.query = async (sql) => {
    queryCount += 1;
    const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (statement.includes('from config where config_key = ?')) {
        return [[{ config_value: '2099-12-31T23:59:59Z' }], []];
    }
    if (statement.includes('from person_aliases pa')) {
        return [[{
            person_id: 42,
            canonical_name: 'Persona Canónica',
            wikidata_id: 'Q99'
        }], []];
    }
    throw new Error(`Unexpected database query: ${statement}`);
};

db.getConnection = async () => {
    connectionCount += 1;
    throw new Error('Duplicate lists must be rejected before opening a transaction');
};

const app = express();
app.use(express.json());
app.use('/api/list', listRoutes);
const server = app.listen(0, '127.0.0.1');
const baseUrl = new Promise(resolve => {
    server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}`));
});
const token = jwt.sign(
    { id: 1, username: 'duplicate-test', role: 'user' },
    process.env.JWT_SECRET,
    { expiresIn: '1h', algorithm: 'HS256' }
);

before(() => {
    queryCount = 0;
    connectionCount = 0;
});

afterEach(() => {
    queryCount = 0;
    connectionCount = 0;
});

after(async () => {
    db.query = originalQuery;
    db.getConnection = originalGetConnection;
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
});

async function saveList(names) {
    return fetch(`${await baseUrl}/api/list`, {
        method: 'POST',
        headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json'
        },
        body: JSON.stringify({ names })
    });
}

test('rejects repeated Wikidata IDs before querying or writing', async () => {
    const response = await saveList([
        { name: 'Persona Canónica', wikidataId: 'Q99' },
        { name: 'Otra etiqueta', wikidataId: 'Q99' }
    ]);

    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /personas distintas/);
    assert.equal(queryCount, 0);
    assert.equal(connectionCount, 0);
});

test('rejects duplicate names after case and accent normalization', async () => {
    const response = await saveList(['Ángel Di María', 'angel di maria']);

    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /personas distintas/);
    assert.equal(queryCount, 0);
    assert.equal(connectionCount, 0);
});

test('rejects different aliases that resolve to the same canonical person', async () => {
    const response = await saveList(['Persona A', 'Persona B']);

    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /personas distintas/);
    assert.equal(queryCount, 3);
    assert.equal(connectionCount, 0);
});
