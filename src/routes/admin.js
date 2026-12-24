const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const db = require('../config/db');
const { verifyAdmin } = require('../middleware/authMiddleware');
const gameRules = require('../services/gameRules');
const wikidata = require('../services/wikidata');
const { makeLeaderboard, scorePrediction } = require('../services/leaderboard');

// Get All Users and their Lists (for Admin Dashboard)
router.get('/users', verifyAdmin, async (req, res) => {
    try {
        const [users] = await db.query(
            "SELECT id, COALESCE(NULLIF(display_name, ''), username) AS username, total_score, role FROM users WHERE role != ?",
            ['admin']
        );

        // Get all lists
        const [lists] = await db.query(`
            SELECT l.*, s.name AS session_name, s.list_mode, s.season_year AS session_season_year,
                s.deadline_date AS session_deadline_date, s.deadline_at AS session_deadline_at,
                p.wikidata_id, p.date_of_birth
            FROM lists l
            LEFT JOIN sessions s ON s.id = l.session_id
            LEFT JOIN people p ON p.id = l.person_id
        `);

        // Combine data
        const data = users.map(user => {
            const userList = lists.filter(item => String(item.user_id) === String(user.id));
            return {
                ...user,
                list: userList
            };
        });

        res.json(data);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

router.get('/sessions', verifyAdmin, async (req, res) => {
    try {
        const [rows] = await db.query(`
            SELECT s.id, s.name, s.visibility, s.list_mode, s.season_year,
                s.deadline_date, s.deadline_at, s.invite_code,
                sm.user_id, sm.status AS member_status,
                COALESCE(NULLIF(u.display_name, ''), u.username) AS username
            FROM sessions s
            LEFT JOIN session_members sm ON sm.session_id = s.id
            LEFT JOIN users u ON u.id = sm.user_id
            ORDER BY s.created_at DESC, s.id DESC, username ASC
        `);
        const sessions = new Map();
        for (const row of rows) {
            let session = sessions.get(String(row.id));
            if (!session) {
                const deadline = row.deadline_at instanceof Date
                    ? row.deadline_at
                    : gameRules.parseDatabaseDateTime(row.deadline_at);
                session = {
                    id: row.id,
                    name: row.name,
                    visibility: row.visibility,
                    listMode: row.list_mode,
                    seasonYear: Number(row.season_year),
                    deadlineDate: gameRules.databaseDateOnly(row.deadline_date),
                    deadline: deadline.toISOString(),
                    isClosed: gameRules.hasDeadlinePassed(deadline),
                    inviteCode: row.invite_code,
                    members: []
                };
                sessions.set(String(row.id), session);
            }
            if (row.user_id !== null) {
                session.members.push({
                    userId: row.user_id,
                    username: row.username,
                    status: row.member_status
                });
            }
        }
        res.json(Array.from(sessions.values()));
    } catch (error) {
        console.error('Error listing admin sessions:', error);
        res.status(500).json({ message: 'Server error' });
    }
});

router.post('/sessions', verifyAdmin, async (req, res) => {
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const visibility = body.visibility;
    const listMode = body.listMode;
    const seasonYear = Number(body.seasonYear);
    const currentYear = gameRules.getSeasonYear();

    if (!name || name.length > 80) {
        return res.status(400).json({ message: 'El nombre debe tener entre 1 y 80 caracteres.' });
    }
    if (visibility !== 'public' && visibility !== 'private') {
        return res.status(400).json({ message: 'La visibilidad debe ser pública o privada.' });
    }
    if (listMode !== 'mirror' && listMode !== 'custom') {
        return res.status(400).json({ message: 'Elegí un modo de juego válido.' });
    }
    if (!Number.isInteger(seasonYear) || seasonYear < currentYear || seasonYear > currentYear + 1) {
        return res.status(400).json({ message: 'La temporada debe ser la actual o la siguiente.' });
    }

    let deadlineDate;
    let deadlineAt;
    if (listMode === 'mirror') {
        const season = gameRules.getGlobalSeason(seasonYear);
        deadlineDate = season.deadlineDate;
        deadlineAt = season.deadlineAt;
        if (gameRules.hasDeadlinePassed(deadlineAt)) {
            return res.status(400).json({ message: 'El cierre fijo de Mi Lista para esa temporada ya pasó.' });
        }
    } else {
        const customDeadline = gameRules.getCustomDeadline(body.deadlineDate);
        if (
            !customDeadline ||
            !customDeadline.deadlineDate.startsWith(`${seasonYear}-`) ||
            customDeadline.deadlineDate > `${seasonYear}-12-31` ||
            customDeadline.deadlineAt.getTime() <= Date.now()
        ) {
            return res.status(400).json({
                message: 'La fecha límite debe ser futura y no superar el 31 de diciembre de la temporada.'
            });
        }
        deadlineDate = customDeadline.deadlineDate;
        deadlineAt = customDeadline.deadlineAt;
    }

    const inviteCode = visibility === 'private'
        ? crypto.randomBytes(6).toString('hex').toUpperCase()
        : null;
    try {
        const [result] = await db.query(`
            INSERT INTO sessions (
                owner_id, name, visibility, list_mode, season_year,
                deadline_date, deadline_at, invite_code
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            req.user.id,
            name,
            visibility,
            listMode,
            seasonYear,
            deadlineDate,
            gameRules.databaseDateTime(deadlineAt),
            inviteCode
        ]);
        res.status(201).json({
            id: result.insertId,
            name,
            visibility,
            listMode,
            seasonYear,
            deadlineDate,
            deadline: deadlineAt.toISOString(),
            inviteCode
        });
    } catch (error) {
        console.error('Error creating admin session:', error);
        res.status(500).json({ message: 'No se pudo crear la partida.' });
    }
});

router.delete('/sessions/:sessionId/members/:userId', verifyAdmin, async (req, res) => {
    const sessionId = Number(req.params.sessionId);
    const userId = Number(req.params.userId);
    if (
        !Number.isSafeInteger(sessionId) || sessionId <= 0 ||
        !Number.isSafeInteger(userId) || userId <= 0
    ) return res.status(400).json({ message: 'Partida o participante inválido.' });

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [sessions] = await connection.query(
            'SELECT deadline_at, season_year FROM sessions WHERE id = ? FOR UPDATE',
            [sessionId]
        );
        if (!sessions.length) {
            await connection.rollback();
            return res.status(404).json({ message: 'No se encontró la partida.' });
        }
        const deadlineAt = sessions[0].deadline_at instanceof Date
            ? sessions[0].deadline_at
            : gameRules.parseDatabaseDateTime(sessions[0].deadline_at);
        if (gameRules.hasDeadlinePassed(deadlineAt)) {
            await connection.rollback();
            return res.status(403).json({ message: 'No se puede expulsar participantes después del cierre.' });
        }
        const [members] = await connection.query(
            'SELECT user_id FROM session_members WHERE session_id = ? AND user_id = ? FOR UPDATE',
            [sessionId, userId]
        );
        if (!members.length) {
            await connection.rollback();
            return res.status(404).json({ message: 'El usuario no participa de esta partida.' });
        }
        await connection.query(
            'DELETE FROM lists WHERE session_id = ? AND user_id = ? AND season_year = ?',
            [sessionId, userId, sessions[0].season_year]
        );
        await connection.query(
            'DELETE FROM session_members WHERE session_id = ? AND user_id = ?',
            [sessionId, userId]
        );
        await connection.commit();
        res.json({ message: 'Participante expulsado.' });
    } catch (error) {
        if (connection) await connection.rollback();
        console.error('Error removing session participant:', error);
        res.status(500).json({ message: 'No se pudo expulsar al participante.' });
    } finally {
        if (connection) connection.release();
    }
});

// Refresh death status from Wikidata and recalculate every matching prediction.
router.post('/score', verifyAdmin, async (req, res) => {
    const body = req.body || {};
    const { listId, isDead } = body;

    if (!Number.isSafeInteger(Number(listId)) || Number(listId) <= 0 || typeof isDead !== 'boolean') {
        return res.status(400).json({ message: 'Invalid data' });
    }

    const [selectedRows] = await db.query(`
        SELECT l.id, l.person_id, p.wikidata_id
        FROM lists l
        LEFT JOIN people p ON p.id = l.person_id
        WHERE l.id = ?
        LIMIT 1
    `, [Number(listId)]);
    if (!selectedRows.length) {
        return res.status(404).json({ message: 'No se encontró la predicción.' });
    }
    const selected = selectedRows[0];
    if (!selected.person_id || !selected.wikidata_id) {
        return res.status(400).json({ message: 'La predicción no está vinculada a una persona de Wikidata.' });
    }

    let person = null;
    let age = null;
    let ageExact = null;
    if (isDead) {
        try {
            person = await wikidata.getPerson(selected.wikidata_id);
        } catch (error) {
            console.error('Error retrieving death details from Wikidata:', error);
            if (error.code === 'WIKIDATA_RATE_LIMITED') {
                res.set('Retry-After', String(error.retryAfter));
                return res.status(503).json({
                    message: `Wikidata está limitando temporalmente las búsquedas. Intenta de nuevo en ${error.retryAfter} segundos.`
                });
            }
            return res.status(502).json({ message: 'No se pudo verificar el fallecimiento en Wikidata.' });
        }
        if (!person || !person.dateOfDeath) {
            return res.status(400).json({ message: 'Wikidata no confirma el fallecimiento de esta persona.' });
        }
        if (
            !Number.isInteger(person.birthDatePrecision) || person.birthDatePrecision < 11 ||
            !Number.isInteger(person.deathDatePrecision) || person.deathDatePrecision < 11
        ) {
            return res.status(400).json({
                message: 'Wikidata debe tener fechas de nacimiento y fallecimiento con precisión diaria para puntuar.'
            });
        }
        age = wikidata.calculateAgeAtDate(person.dateOfBirth, person.dateOfDeath);
        ageExact = wikidata.calculateExactAgeAtDate(person.dateOfBirth, person.dateOfDeath);
        if (age === null || ageExact === null) {
            return res.status(400).json({
                message: 'Wikidata debe tener fecha de nacimiento y fallecimiento con precisión diaria para puntuar.'
            });
        }
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        await connection.query(`
            UPDATE people
            SET date_of_birth = COALESCE(?, date_of_birth), date_of_death = ?,
                status = ?, last_verified_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `, [
            person?.dateOfBirth || null,
            person?.dateOfDeath || null,
            isDead ? 'deceased' : 'alive',
            selected.person_id
        ]);
        const [predictions] = await connection.query(`
            SELECT id, user_id, is_captain, season_year, deadline_date
            FROM lists
            WHERE person_id = ?
        `, [selected.person_id]);
        const userIds = new Set();
        let selectedScore = 0;
        for (const prediction of predictions) {
            const row = {
                ...prediction,
                is_dead: isDead,
                age,
                age_exact: ageExact,
                death_date: person?.dateOfDeath || null
            };
            const { calculatedPoints } = scorePrediction(row, Number(prediction.season_year));
            const points = isDead ? calculatedPoints : 0;
            await connection.query(`
                UPDATE lists
                SET is_dead = ?, age = ?, age_exact = ?, death_date = ?, calculated_points = ?
                WHERE id = ?
            `, [isDead, age, ageExact, person?.dateOfDeath || null, points, prediction.id]);
            userIds.add(String(prediction.user_id));
            if (prediction.id === Number(listId)) selectedScore = points;
        }

        const leaderboardYear = gameRules.getLeaderboardSeasonYear();
        for (const userId of userIds) {
            const [userPredictions] = await connection.query(`
                SELECT name, is_dead, age, age_exact, calculated_points,
                    is_captain, death_date, deadline_date, confirmed_at
                FROM lists
                WHERE user_id = ? AND session_id IS NULL AND season_year = ?
            `, [userId, leaderboardYear]);
            const scoredUser = makeLeaderboard(
                [{ id: userId, username: '' }],
                userPredictions.map(prediction => ({ ...prediction, user_id: userId })),
                leaderboardYear,
                userId
            )[0];
            await connection.query('UPDATE users SET total_score = ? WHERE id = ?', [
                scoredUser.total_score,
                userId
            ]);
        }

        await connection.commit();
        res.json({
            message: 'Puntuaciones recalculadas con los datos de Wikidata.',
            age,
            dateOfDeath: person?.dateOfDeath || null,
            totalPoints: selectedScore
        });
    } catch (error) {
        if (connection) await connection.rollback();
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    } finally {
        if (connection) connection.release();
    }
});

// Get Deadline Date
router.get('/deadline', verifyAdmin, async (req, res) => {
    const season = gameRules.getGlobalSeason(gameRules.getSeasonYear());
    res.json({
        seasonYear: season.year,
        deadlineDate: season.deadlineDate,
        deadline: season.deadlineAt.toISOString()
    });
});

router.post('/deadline', verifyAdmin, async (req, res) => {
    res.status(403).json({ message: 'El calendario global es fijo y no puede modificarse.' });
});

module.exports = router;
