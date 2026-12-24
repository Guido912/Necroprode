const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');

const environmentKeys = ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'DB_PORT', 'DB_ALLOW_PUBLIC_KEY_RETRIEVAL'];
const originalEnvironment = Object.fromEntries(
    environmentKeys.map(key => [key, process.env[key]])
);
Object.assign(process.env, {
    DB_HOST: '127.0.0.1',
    DB_USER: 'retry_test',
    DB_PASSWORD: 'retry_test_password',
    DB_NAME: 'retry_test',
    DB_PORT: '3306',
    DB_ALLOW_PUBLIC_KEY_RETRIEVAL: 'true'
});

const originalCreatePool = mysql.createPool;
let initialPoolPending = true;
let initialPoolConfiguration;
let replacementPools = [];
mysql.createPool = configuration => {
    if (initialPoolPending) {
        initialPoolPending = false;
        initialPoolConfiguration = configuration;
        return createPool();
    }

    const nextPool = replacementPools.shift();
    if (!nextPool) {
        throw new Error('Unexpected pool recreation');
    }
    return nextPool;
};

const db = require('../src/config/db');

after(() => {
    mysql.createPool = originalCreatePool;
    for (const [key, value] of Object.entries(originalEnvironment)) {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
    }
});

function createPool(overrides = {}) {
    return {
        query: async () => {
            throw new Error('Unexpected query');
        },
        getConnection: async () => {
            throw new Error('Unexpected connection request');
        },
        end: async () => {},
        ...overrides
    };
}

test('enables public key retrieval only when explicitly configured', () => {
    assert.equal(initialPoolConfiguration.allowPublicKeyRetrieval, true);
});

async function withImmediateTimers(callback) {
    const originalSetTimeout = global.setTimeout;
    global.setTimeout = (handler) => {
        queueMicrotask(handler);
        return 0;
    };
    try {
        await callback();
    } finally {
        global.setTimeout = originalSetTimeout;
    }
}

test('query retries connection failures and recreates the pool on the second retry', async () => {
    let firstPoolAttempts = 0;
    const firstPool = db.getPool();
    firstPool.query = async () => {
        firstPoolAttempts += 1;
        const error = new Error('connect ECONNREFUSED');
        error.code = 'ECONNREFUSED';
        throw error;
    };
    const expectedResult = [{ affectedRows: 1 }, []];
    let replacementAttempts = 0;
    replacementPools = [createPool({
        query: async () => {
            replacementAttempts += 1;
            return expectedResult;
        }
    })];

    await withImmediateTimers(async () => {
        assert.equal(await db.query('UPDATE test SET value = ?', [1]), expectedResult);
    });

    assert.equal(firstPoolAttempts, 2);
    assert.equal(replacementAttempts, 1);
});

test('getConnection retries connection failures and recreates the pool on the second retry', async () => {
    let firstPoolAttempts = 0;
    const firstPool = db.getPool();
    firstPool.getConnection = async () => {
        firstPoolAttempts += 1;
        const error = new Error('Connection refused');
        error.code = 'ECONNRESET';
        throw error;
    };
    const expectedConnection = { release() {} };
    let replacementAttempts = 0;
    replacementPools = [createPool({
        getConnection: async () => {
            replacementAttempts += 1;
            return expectedConnection;
        }
    })];

    await withImmediateTimers(async () => {
        assert.equal(await db.getConnection(), expectedConnection);
    });

    assert.equal(firstPoolAttempts, 2);
    assert.equal(replacementAttempts, 1);
});

test('query does not retry non-connection errors', async () => {
    let attempts = 0;
    db.getPool().query = async () => {
        attempts += 1;
        const error = new Error('Invalid SQL');
        error.code = 'ER_PARSE_ERROR';
        throw error;
    };
    replacementPools = [];

    await assert.rejects(db.query('INVALID SQL'), /Invalid SQL/);
    assert.equal(attempts, 1);
});
