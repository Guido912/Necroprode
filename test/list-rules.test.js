const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

Object.assign(process.env, {
    DB_HOST: '127.0.0.1',
    DB_USER: 'list_rules_test',
    DB_PASSWORD: 'list_rules_test_password',
    DB_NAME: 'list_rules_test',
    JWT_SECRET: 'list-rules-test-secret-at-least-32-bytes'
});

const db = require('../src/config/db');
const wikidata = require('../src/services/wikidata');
const rules = require('../src/services/gameRules');
const listRoutes = require('../src/routes/list');
const originalQuery = db.query;
const originalGetConnection = db.getConnection;
const originalGetLivingPerson = wikidata.getLivingPerson;
const originalDateNow = Date.now;
const currentYear = rules.getSeasonYear();
let capturedRows = [];
let personStatus = 'alive';
let queries = 0;

db.query = async (sql, params = []) => {
    queries += 1;
    const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (statement.startsWith('insert into people')) return [{ affectedRows: 1 }, []];
    if (statement.startsWith('select id from people')) {
        return [[{ id: Number(params[0].slice(1)) }], []];
    }
    if (statement.startsWith('insert ignore into person_aliases')) return [{ affectedRows: 1 }, []];
    throw new Error(`Unexpected database query: ${statement}`);
};

db.getConnection = async () => ({
    beginTransaction: async () => {},
    query: async (sql, params) => {
        if (sql.includes('INSERT INTO lists')) capturedRows = params[0];
        return [{ affectedRows: 10 }, []];
    },
    commit: async () => {},
    rollback: async () => {},
    release: () => {}
});

wikidata.getLivingPerson = async (wikidataId, name) => personStatus === 'alive'
    ? { wikidataId, name, dateOfBirth: '1980-01-01', description: null }
    : null;

const app = express();
app.use(express.json());
app.use('/api/list', listRoutes);
const server = app.listen(0, '127.0.0.1');
const baseUrl = new Promise(resolve => {
    server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}`));
});
const token = jwt.sign(
    { id: 12, username: 'list-rules-test', role: 'user' },
    process.env.JWT_SECRET,
    { algorithm: 'HS256' }
);

after(async () => {
    Date.now = originalDateNow;
    db.query = originalQuery;
    db.getConnection = originalGetConnection;
    wikidata.getLivingPerson = originalGetLivingPerson;
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
});

async function save(payload) {
    return fetch(`${await baseUrl}/api/list`, {
        method: 'POST',
        headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json'
        },
        body: JSON.stringify(payload)
    });
}

test('captain must be one of the submitted ten picks and is persisted on that pick', async () => {
    const names = Array.from({ length: 10 }, (_, index) => ({
        name: `Persona ${index}`,
        wikidataId: `Q${100 + index}`
    }));
    const invalidCaptain = await save({ names, captainIndex: 10 });
    assert.equal(invalidCaptain.status, 400);
    assert.equal(queries, 0);

    Date.now = () => Date.UTC(currentYear, 0, 10, 12);
    capturedRows = [];
    const validResponse = await save({ names, captainIndex: 4 });
    assert.equal(validResponse.status, 200);
    assert.equal(capturedRows.length, 10);
    assert.deepEqual(capturedRows.map(row => row[8]), [
        false, false, false, false, true, false, false, false, false, false
    ]);
});

test('rejects deceased people before inserting a prediction list', async () => {
    Date.now = () => Date.UTC(currentYear, 0, 10, 12);
    personStatus = 'deceased';
    capturedRows = [];
    const names = Array.from({ length: 10 }, (_, index) => ({
        name: `Persona ${index}`,
        wikidataId: `Q${200 + index}`
    }));

    const response = await save({ names, captainIndex: 0 });
    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /persona viva/i);
    assert.deepEqual(capturedRows, []);
    personStatus = 'alive';
});
