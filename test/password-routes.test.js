const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

Object.assign(process.env, {
    DB_HOST: '127.0.0.1',
    DB_USER: 'password_test',
    DB_PASSWORD: 'password_test_password',
    DB_NAME: 'password_test',
    JWT_SECRET: 'password-route-test-secret-with-at-least-32-bytes'
});

const db = require('../src/config/db');
const originalQuery = db.query;
const authRoutes = require('../src/routes/auth');
const users = [];
let nextUserId = 1;

db.query = async (sql, params = []) => {
    const statement = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (statement.startsWith('select id from users where username = ?')) {
        return [users.filter(user => user.username === params[0]).map(({ id }) => ({ id })), []];
    }
    if (statement.startsWith('select id from users where email = ?')) {
        return [users.filter(user => user.email === params[0]).map(({ id }) => ({ id })), []];
    }
    if (statement.startsWith('insert into users')) {
        const [username, passwordHash, email] = params;
        users.push({ id: nextUserId++, username, password_hash: passwordHash, email });
        return [{ insertId: nextUserId - 1 }, []];
    }
    if (statement.startsWith('select id, username, display_name, role, password_hash from users where username = ?')) {
        return [users
            .filter(user => user.username === params[0])
            .map(user => ({ ...user, display_name: null, role: 'user' })), []];
    }
    if (statement.startsWith('select id, user_id from password_reset_tokens')) {
        return [[{ id: 1, user_id: users[0].id }], []];
    }
    if (statement.startsWith('update users set password_hash = ? where id = ?')) {
        const user = users.find(item => item.id === params[1]);
        user.password_hash = params[0];
        return [{ affectedRows: user ? 1 : 0 }, []];
    }
    if (statement.startsWith('update password_reset_tokens set used_at = now()')) {
        return [{ affectedRows: 1 }, []];
    }
    throw new Error(`Unexpected database query: ${statement}`);
};

const app = express();
app.set('trust proxy', true);
app.use(express.json());
app.use('/api/auth', authRoutes);
const server = app.listen(0, '127.0.0.1');
const baseUrl = new Promise(resolve => {
    server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}`));
});
let registrationRequestId = 0;

async function register(body) {
    return fetch(`${await baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `192.0.2.${++registrationRequestId}`
        },
        body: JSON.stringify(body)
    });
}

after(async () => {
    db.query = originalQuery;
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
});

test('registration and login accept short and long non-empty passwords', async () => {
    for (const [index, password] of ['abc', 'contraseña'.repeat(20)].entries()) {
        const username = `user_${index}`;
        const email = `${username}@example.com`;
        const registerResponse = await register({ username, password, email });
        assert.equal(registerResponse.status, 201);
        assert.equal((await registerResponse.json()).message, 'Tu cuenta se creó correctamente.');

        const loginResponse = await fetch(`${await baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        assert.equal(loginResponse.status, 200);
        const loginData = await loginResponse.json();
        assert.ok(loginData.token);
        assert.equal(jwt.decode(loginData.token).exp - jwt.decode(loginData.token).iat, 60 * 60);

        if (index === 0) {
            const rememberedLoginResponse = await fetch(`${await baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password, rememberMe: true })
            });
            const rememberedLoginData = await rememberedLoginResponse.json();
            assert.equal(rememberedLoginResponse.status, 200);
            assert.equal(jwt.decode(rememberedLoginData.token).exp - jwt.decode(rememberedLoginData.token).iat, 30 * 24 * 60 * 60);
        }
    }
});

test('registration explains missing credentials and email issues in Spanish', async () => {
    const missingUsername = await register({ username: '  ', password: 'abc', email: 'x@example.com' });
    assert.equal(missingUsername.status, 400);
    assert.deepEqual(await missingUsername.json(), {
        message: 'Ingresá un nombre de usuario.'
    });

    const missingPassword = await register({ username: 'user_without_password', password: '', email: 'x@example.com' });
    assert.equal(missingPassword.status, 400);
    assert.deepEqual(await missingPassword.json(), { message: 'Ingresá una contraseña.' });

    const missingEmail = await register({ username: 'new_user', password: 'abc' });
    assert.equal(missingEmail.status, 400);
    assert.deepEqual(await missingEmail.json(), { message: 'Ingresá un email para crear tu cuenta.' });

    const invalidEmail = await register({ username: 'new_user', password: 'abc', email: 'invalid-email' });
    assert.equal(invalidEmail.status, 400);
    assert.deepEqual(await invalidEmail.json(), { message: 'El email no tiene un formato válido.' });

    const duplicateEmail = await register({
        username: 'another_user',
        password: 'abc',
        email: 'user_0@example.com'
    });
    assert.equal(duplicateEmail.status, 409);
    assert.deepEqual(await duplicateEmail.json(), { message: 'Ese email ya está asociado a otra cuenta.' });
});

test('password reset accepts a short password', async () => {
    const response = await fetch(`${await baseUrl}/api/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: 'single-use-token', password: 'nueva' })
    });
    assert.equal(response.status, 200);

    const loginResponse = await fetch(`${await baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'user_0', password: 'nueva' })
    });
    assert.equal(loginResponse.status, 200);
});
