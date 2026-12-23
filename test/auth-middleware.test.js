const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { verifyToken } = require('../src/middleware/authMiddleware');

process.env.JWT_SECRET = 'auth-middleware-test-secret-at-least-32-bytes';

const app = express();
app.get('/protected', verifyToken, (req, res) => res.json({ userId: req.user.id }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = new Promise(resolve => {
    server.once('listening', () => resolve(`http://127.0.0.1:${server.address().port}`));
});

after(async () => {
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
});

test('expired JWT returns 401 so the client can request a new login', async () => {
    const token = jwt.sign(
        { id: 1, username: 'test-user', role: 'user' },
        process.env.JWT_SECRET,
        { expiresIn: -1, algorithm: 'HS256' }
    );
    const response = await fetch(`${await baseUrl}/protected`, {
        headers: { authorization: `Bearer ${token}` }
    });

    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { message: 'Invalid token.' });
});
