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
const wikidata = require('../src/services/wikidata');
const originalQuery = db.query;
const originalGetConnection = db.getConnection;
const originalGetLivingPerson = wikidata.getLivingPerson;
const originalDateNow = Date.now;
const currentYear = require('../src/services/gameRules').getSeasonYear();
let queryCount;
let connectionCount;

db.query = async (sql) => {
    queryCount += 1;
    const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (statement.includes('from person_aliases pa')) {
        return [[{
            person_id: 42,
            canonical_name: 'Persona Canónica',
            wikidata_id: 'Q99'
        }], []];
    }
    if (statement.startsWith('insert into people')) return [{ insertId: 42 }, []];
    if (statement.startsWith('select id from people')) return [[{ id: 42 }], []];
    if (statement.startsWith('insert ignore into person_aliases')) return [{ affectedRows: 1 }, []];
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
wikidata.getLivingPerson = async (wikidataId, fallbackName) => ({
    wikidataId,
    name: fallbackName || 'Persona Canónica',
    dateOfBirth: '1980-01-01',
    description: null
});

before(() => {
    Date.now = () => Date.UTC(currentYear, 0, 10, 12);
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
    wikidata.getLivingPerson = originalGetLivingPerson;
    Date.now = originalDateNow;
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
        body: JSON.stringify({ names, captainIndex: 0 })
    });
}

test('rejects repeated Wikidata IDs before querying or writing', async () => {
    const names = Array.from({ length: 10 }, (_, index) => ({
        name: `Persona ${index}`,
        wikidataId: index < 2 ? 'Q99' : `Q${index + 100}`
    }));
    const response = await saveList(names);

    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /personas distintas/);
    assert.equal(queryCount, 0);
    assert.equal(connectionCount, 0);
});

test('rejects duplicate names after case and accent normalization', async () => {
    const response = await saveList([
        'Ángel Di María',
        'angel di maria',
        ...Array.from({ length: 8 }, (_, index) => `Persona ${index}`)
    ]);

    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /personas distintas/);
    assert.equal(queryCount, 0);
    assert.equal(connectionCount, 0);
});

test('rejects different aliases that resolve to the same canonical person', async () => {
    const response = await saveList(Array.from({ length: 10 }, (_, index) => `Persona ${index}`));

    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /personas distintas/);
    assert.equal(queryCount, 50);
    assert.equal(connectionCount, 0);
});
