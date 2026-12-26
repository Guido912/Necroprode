const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

Object.assign(process.env, {
    DB_HOST: '127.0.0.1',
    DB_USER: 'sessions_test',
    DB_PASSWORD: 'sessions_test_password',
    DB_NAME: 'sessions_test',
    JWT_SECRET: 'sessions-routes-test-secret-at-least-32-bytes'
});

const db = require('../src/config/db');
const wikidata = require('../src/services/wikidata');
const rules = require('../src/services/gameRules');
const sessionsRoutes = require('../src/routes/sessions');
const listRoutes = require('../src/routes/list');
const originalQuery = db.query;
const originalGetConnection = db.getConnection;
const originalGetLivingPerson = wikidata.getLivingPerson;
const currentYear = rules.getSeasonYear();
const openDeadline = new Date(Date.now() + 60 * 60 * 1000);
const sessions = new Map([
    [1, {
        id: 1, name: 'Privada', visibility: 'private', invite_code: 'ABCDEF123456',
        list_mode: 'custom', season_year: currentYear, deadline_date: `${currentYear}-12-31`,
        deadline_at: openDeadline, owner_id: 90, members: [7]
    }],
    [2, {
        id: 2, name: 'Cerrada', visibility: 'public', invite_code: null,
        list_mode: 'custom', season_year: currentYear, deadline_date: '2020-12-31',
        deadline_at: new Date(Date.now() - 1000), owner_id: 90, members: [7]
    }],
    [3, {
        id: 3, name: 'Importación', visibility: 'public', invite_code: null,
        list_mode: 'custom', season_year: currentYear, deadline_date: `${currentYear}-12-31`,
        deadline_at: openDeadline, owner_id: 90, members: [7]
    }],
    [4, {
        id: 4, name: 'Espejo', visibility: 'public', invite_code: null,
        list_mode: 'mirror', season_year: 2020, deadline_date: '2020-01-20',
        deadline_at: new Date('2020-01-21T03:00:00.000Z'), owner_id: 90, members: [7, 8]
    }],
    [5, {
        id: 5, name: 'Pública', visibility: 'public', invite_code: null,
        list_mode: 'custom', season_year: currentYear, deadline_date: `${currentYear}-12-31`,
        deadline_at: openDeadline, owner_id: 90, members: []
    }],
    [6, {
        id: 6, name: 'Lista propia', visibility: 'public', invite_code: null,
        list_mode: 'custom', season_year: 2020, deadline_date: '2020-06-15',
        deadline_at: new Date('2020-06-16T03:00:00.000Z'), owner_id: 90, members: [7, 8]
    }],
    [7, {
        id: 7, name: 'Creada por participante', visibility: 'private', invite_code: 'FEDCBA654321',
        list_mode: 'custom', season_year: currentYear, deadline_date: `${currentYear}-12-31`,
        deadline_at: openDeadline, owner_id: 7, members: [7]
    }]
]);
const joinedUsers = [];
const importedRows = [];
const createdSessionRows = [];
const createdSessionMembers = [];

db.query = async (sql, params = []) => {
    const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (statement.includes('from sessions s join session_members sm') &&
        statement.includes('count(all_members.user_id)')) {
        const userId = Number(params[0]);
        return [[...sessions.values()]
            .filter(session => session.members.includes(userId))
            .map(session => ({
                id: session.id,
                owner_id: session.owner_id,
                name: session.name,
                visibility: session.visibility,
                invite_code: session.invite_code,
                list_mode: session.list_mode,
                season_year: session.season_year,
                deadline_date: session.deadline_date,
                deadline_at: session.deadline_at,
                member_status: 'active',
                participant_count: session.members.length
            })), []];
    }
    if (statement.includes('from sessions s join session_members sm')) {
        const session = sessions.get(Number(params[0]));
        if (!session || !session.members.includes(Number(params[1]))) return [[], []];
        return [[{
            id: session.id,
            owner_id: session.owner_id,
            name: session.name,
            visibility: session.visibility,
            invite_code: session.invite_code,
            list_mode: session.list_mode,
            season_year: session.season_year,
            deadline_date: session.deadline_date,
            deadline_at: session.deadline_at,
            member_status: 'active',
            left_at: null
        }], []];
    }
    if (statement.includes("where s.visibility = 'public'")) return [[], []];
    if (statement.startsWith('select id, visibility, invite_code, deadline_at from sessions')) {
        const session = sessions.get(Number(params[0]));
        return [session ? [{
            id: session.id,
            visibility: session.visibility,
            invite_code: session.invite_code,
            deadline_at: session.deadline_at
        }] : [], []];
    }
    if (statement.startsWith('select id from sessions where visibility =')) {
        const session = Array.from(sessions.values()).find(item =>
            item.visibility === 'private' && item.invite_code === params[0]
        );
        return [session ? [{ id: session.id }] : [], []];
    }
    if (statement.startsWith('insert ignore into session_members')) {
        joinedUsers.push(params);
        const session = sessions.get(Number(params[0]));
        if (session && !session.members.includes(Number(params[1]))) session.members.push(Number(params[1]));
        return [{ affectedRows: 1 }, []];
    }
    if (statement.startsWith('select count(*) as participant_count from session_members')) {
        return [[{ participant_count: 2 }], []];
    }
    if (statement.startsWith('select u.id, coalesce(nullif(u.display_name')) {
        return [[
            { id: 7, username: 'Participante' },
            { id: 8, username: 'Invitado' }
        ], []];
    }
    if (statement.includes('from lists l join people p')) {
        return [Array.from({ length: 10 }, (_, index) => ({
            name: `Persona ${index}`,
            person_id: index + 1,
            wikidata_id: `Q${index + 100}`,
            is_captain: index === 4 ? 1 : 0
        })), []];
    }
    if (statement.includes('from lists') && statement.includes('session_id is null')) {
        return [[
            {
                user_id: 7, name: 'Acertado capitán', is_dead: 1, age: 40,
                age_exact: '40.25', calculated_points: 140, is_captain: 1,
                death_date: '2020-01-21', deadline_date: '2020-01-20',
                confirmed_at: '2020-01-10 12:00:00'
            },
            {
                user_id: 8, name: 'Acertado', is_dead: 1, age: 81,
                age_exact: '81.50', calculated_points: 10, is_captain: 0,
                death_date: '2020-01-21', deadline_date: '2020-01-20',
                confirmed_at: '2020-01-10 13:00:00'
            }
        ], []];
    }
    if (statement.startsWith('select user_id, name, is_dead, age, age_exact')) {
        return [[{
            user_id: 7, name: 'Predicción propia', is_dead: 1, age: 40,
            age_exact: '40.25', calculated_points: 70, is_captain: 0,
            death_date: '2020-06-16', deadline_date: '2020-06-15',
            confirmed_at: '2020-01-10 12:00:00'
        }], []];
    }
    if (statement.startsWith('select l.*, p.wikidata_id')) {
        return [[{ id: 40, name: 'Mi predicción', wikidata_id: 'Q40', is_captain: 1 }], []];
    }
    if (statement.startsWith('select user_id, name, is_dead, age, age_exact')) {
        throw new Error('The mirror leaderboard must use global lists, not session lists.');
    }
    throw new Error(`Unexpected database query: ${statement}; params=${JSON.stringify(params)}`);
};

db.getConnection = async () => ({
    beginTransaction: async () => {},
    query: async (sql, params) => {
        const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
        if (statement.startsWith('insert into sessions')) {
            createdSessionRows.push(params);
            return [{ insertId: 100 + createdSessionRows.length }, []];
        }
        if (statement.startsWith('insert into session_members')) {
            createdSessionMembers.push(params);
            return [{ affectedRows: 1 }, []];
        }
        if (statement.includes('insert into lists')) importedRows.push(...params[0]);
        return [{ affectedRows: 10 }, []];
    },
    commit: async () => {},
    rollback: async () => {},
    release: () => {}
});

wikidata.getLivingPerson = async (wikidataId, name) => ({
    wikidataId,
    name,
    dateOfBirth: '1980-01-01'
});

const app = express();
app.use(express.json());
app.use('/api/sessions', sessionsRoutes);
app.use('/api/list', listRoutes);
const server = app.listen(0, '127.0.0.1');
const baseUrl = new Promise(resolve => {
    server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}`));
});
const token = jwt.sign(
    { id: 7, username: 'session-test', role: 'user' },
    process.env.JWT_SECRET,
    { algorithm: 'HS256' }
);

after(async () => {
    db.query = originalQuery;
    db.getConnection = originalGetConnection;
    wikidata.getLivingPerson = originalGetLivingPerson;
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
});

test('authenticated users create a session and join it as its owner', async () => {
    createdSessionRows.length = 0;
    createdSessionMembers.length = 0;
    const response = await fetch(`${await baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
            name: 'Sala privada',
            visibility: 'private',
            listMode: 'custom',
            seasonYear: currentYear,
            deadlineDate: `${currentYear}-12-31`
        })
    });

    assert.equal(response.status, 201);
    const data = await response.json();
    assert.equal(data.name, 'Sala privada');
    assert.match(data.inviteCode, /^[A-F0-9]{12}$/);
    assert.equal(createdSessionRows.length, 1);
    assert.equal(createdSessionRows[0][0], 7);
    assert.equal(createdSessionRows[0][1], 'Sala privada');
    assert.deepEqual(createdSessionMembers, [[101, 7, 'active']]);
});

test('session creation rejects invalid modes before opening a transaction', async () => {
    createdSessionRows.length = 0;
    const response = await fetch(`${await baseUrl}/api/sessions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
            name: 'Sala inválida',
            visibility: 'public',
            listMode: 'invalid',
            seasonYear: currentYear
        })
    });

    assert.equal(response.status, 400);
    assert.equal(createdSessionRows.length, 0);
});

test('private invite codes are visible only to the session owner', async () => {
    const headers = { authorization: `Bearer ${token}` };
    const listing = await fetch(`${await baseUrl}/api/sessions`, { headers });
    assert.equal(listing.status, 200);
    const mySessions = (await listing.json()).mySessions;
    assert.equal(mySessions.find(session => session.id === 7).inviteCode, 'FEDCBA654321');
    assert.equal(mySessions.find(session => session.id === 1).inviteCode, null);

    const owner = await fetch(`${await baseUrl}/api/sessions/7`, { headers });
    assert.equal(owner.status, 200);
    assert.equal((await owner.json()).inviteCode, 'FEDCBA654321');

    const participant = await fetch(`${await baseUrl}/api/sessions/1`, { headers });
    assert.equal(participant.status, 200);
    assert.equal((await participant.json()).inviteCode, null);
});

test('private invite codes and public joins admit participants before the deadline only', async () => {
    const privateResponse = await fetch(`${await baseUrl}/api/sessions/join`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ inviteCode: 'abcdef123456' })
    });
    assert.equal(privateResponse.status, 200);

    const publicResponse = await fetch(`${await baseUrl}/api/sessions/5/join`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(publicResponse.status, 200);

    const closedResponse = await fetch(`${await baseUrl}/api/sessions/2/join`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(closedResponse.status, 403);
    assert.deepEqual(joinedUsers, [[1, 7, 'active'], [5, 7, 'active']]);
});

test('session detail and leaderboard hide every prediction before its deadline', async () => {
    const headers = { authorization: `Bearer ${token}` };
    const detail = await fetch(`${await baseUrl}/api/sessions/1`, { headers });
    assert.equal(detail.status, 200);
    const detailData = await detail.json();
    assert.equal(Object.hasOwn(detailData, 'predictions'), false);
    assert.equal(Object.hasOwn(detailData, 'members'), false);

    const leaderboard = await fetch(`${await baseUrl}/api/sessions/1/leaderboard`, { headers });
    assert.equal(leaderboard.status, 403);
    assert.equal((await leaderboard.json()).available, false);
});

test('mirror leaderboard scores the participants global lists with captain x2', async () => {
    const response = await fetch(`${await baseUrl}/api/sessions/4/leaderboard`, {
        headers: { authorization: `Bearer ${token}` }
    });

    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.session.listMode, 'mirror');
    assert.deepEqual(data.leaderboard.map(player => player.total_score), [140, 10]);
    assert.equal(data.leaderboard[0].predictions[0].is_captain, true);
});

test('custom leaderboard scores only the predictions owned by that session', async () => {
    const response = await fetch(`${await baseUrl}/api/sessions/6/leaderboard`, {
        headers: { authorization: `Bearer ${token}` }
    });

    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.session.listMode, 'custom');
    assert.equal(data.leaderboard[0].total_score, 70);
    assert.equal(data.leaderboard[0].predictions[0].name, 'Predicción propia');
});

test('custom import copies all ten picks and the captain from the global list', async () => {
    importedRows.length = 0;
    const response = await fetch(`${await baseUrl}/api/sessions/3/import-list`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({})
    });

    assert.equal(response.status, 200);
    assert.equal(importedRows.length, 10);
    assert.equal(importedRows.filter(row => row[8] === 1).length, 1);
    assert.equal(importedRows[4][8], 1);
    assert.ok(importedRows.every(row => row[3] === 3));
});

test('participants can read only their own list in a joined session', async () => {
    const response = await fetch(`${await baseUrl}/api/list?sessionId=1`, {
        headers: { authorization: `Bearer ${token}` }
    });
    assert.equal(response.status, 200);
    const predictions = await response.json();
    assert.deepEqual(predictions.map(item => item.name), ['Mi predicción']);
});
