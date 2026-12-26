const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { verifyToken } = require('../middleware/authMiddleware');
const rateLimit = require('../middleware/rateLimit');
const wikidata = require('../services/wikidata');
const gameRules = require('../services/gameRules');
const { makeLeaderboard } = require('../services/leaderboard');
const { getSessionMembership } = require('../services/sessionAccess');
const DUPLICATE_PERSON_MESSAGE = 'La lista debe contener 10 personas distintas; no puedes repetir nombres.';

async function getListScope(sessionId, userId) {
    if (sessionId === null) {
        const season = gameRules.getGlobalSeason(gameRules.getSeasonYear());
        return {
            sessionId: null,
            listMode: 'global',
            seasonYear: season.year,
            deadlineDate: season.deadlineDate,
            deadlineAt: season.deadlineAt,
            memberStatus: 'active'
        };
    }

    const session = await getSessionMembership(sessionId, userId);
    return session ? {
        sessionId: session.id,
        listMode: session.list_mode,
        seasonYear: Number(session.season_year),
        deadlineDate: gameRules.databaseDateOnly(session.deadline_date),
        deadlineAt: session.deadline_at,
        memberStatus: session.member_status
    } : null;
}

// Get My List
router.get('/', verifyToken, async (req, res) => {
    const sessionId = req.query.sessionId === undefined ? null : Number(req.query.sessionId);
    if (sessionId !== null && (!Number.isSafeInteger(sessionId) || sessionId <= 0)) {
        return res.status(400).json({ message: 'Partida inválida.' });
    }
    try {
        const scope = await getListScope(sessionId, req.user.id);
        if (!scope) {
            return res.status(404).json({ message: 'No se encontró la partida.' });
        }
        if (scope.listMode === 'mirror') {
            scope.sessionId = null;
        }
        const listQuery = scope.sessionId === null
            ? `SELECT l.*, p.wikidata_id
                FROM lists l
                LEFT JOIN people p ON p.id = l.person_id
                WHERE l.user_id = ? AND l.session_id IS NULL AND l.season_year = ?
                ORDER BY l.id ASC`
            : `SELECT l.*, p.wikidata_id
                FROM lists l
                LEFT JOIN people p ON p.id = l.person_id
                WHERE l.user_id = ? AND l.session_id = ? AND l.season_year = ?
                ORDER BY l.id ASC`;
        const params = scope.sessionId === null
            ? [req.user.id, scope.seasonYear]
            : [req.user.id, scope.sessionId, scope.seasonYear];
        const [list] = await db.query(listQuery, params);
        res.json(list);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

router.get('/people/search', verifyToken, rateLimit({ windowMs: 60 * 1000, max: 30 }), async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (query.length < 2) return res.json([]);

    try {
        const people = await wikidata.searchPeople(query);
        res.json(people);
    } catch (error) {
        console.error('Wikipedia people search failed:', error);
        if (error.code === 'WIKIDATA_RATE_LIMITED') {
            res.set('Retry-After', String(error.retryAfter));
            return res.status(503).json({
                message: `Wikidata está limitando temporalmente las búsquedas. Intenta de nuevo en ${error.retryAfter} segundos.`
            });
        }
        res.status(502).json({ message: 'No se pudo consultar el catálogo de personas' });
    }
});

// Get Deadline Date (for regular users)
router.get('/deadline', verifyToken, async (req, res) => {
    try {
        const season = gameRules.getGlobalSeason(gameRules.getSeasonYear());
        res.json({
            seasonYear: season.year,
            opensAt: season.startAt.toISOString(),
            deadline: season.deadlineAt.toISOString(),
            deadlineDate: season.deadlineDate,
            canEdit: gameRules.isEditingOpen(season.year, season.deadlineAt)
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

// Get Leaderboard (available after deadline passes)
router.get('/leaderboard', verifyToken, async (req, res) => {
    try {
        const seasonYear = gameRules.getLeaderboardSeasonYear();
        const season = gameRules.getGlobalSeason(seasonYear);
        if (!gameRules.hasDeadlinePassed(season.deadlineAt)) {
            return res.status(403).json({
                message: 'El leaderboard estará disponible después del cierre de la ventana de edición.',
                available: false,
                seasonYear,
                deadlineDate: season.deadlineDate
            });
        }
        const [users] = await db.query(`
            SELECT id, COALESCE(NULLIF(display_name, ''), username) AS username
            FROM users
            WHERE role != 'admin'
        `);
        const [predictions] = await db.query(`
            SELECT user_id, name, is_dead, age, age_exact, calculated_points,
                is_captain, death_date, deadline_date, confirmed_at
            FROM lists
            WHERE session_id IS NULL AND season_year = ?
            ORDER BY user_id ASC, name ASC
        `, [seasonYear]);
        const leaderboard = makeLeaderboard(users, predictions, seasonYear, req.user.id);
        res.json({ 
            available: true,
            seasonYear,
            deadline: season.deadlineAt.toISOString(),
            leaderboard 
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

async function upsertLivingPerson(person, enteredName) {
    await db.query(`
        INSERT INTO people (
            wikidata_id, canonical_name, date_of_birth, description, status, date_of_death, last_verified_at
        ) VALUES (?, ?, ?, ?, 'alive', NULL, CURRENT_TIMESTAMP)
        ON DUPLICATE KEY UPDATE
            canonical_name = VALUES(canonical_name),
            date_of_birth = VALUES(date_of_birth),
            description = VALUES(description),
            status = 'alive',
            date_of_death = NULL,
            last_verified_at = CURRENT_TIMESTAMP
    `, [person.wikidataId, person.name, person.dateOfBirth || null, person.description || null]);

    const [rows] = await db.query(
        'SELECT id FROM people WHERE wikidata_id = ?',
        [person.wikidataId]
    );
    if (!rows.length) throw new Error('Canonical person could not be stored');

    const personId = rows[0].id;
    const aliases = [person.name, enteredName].filter(Boolean);
    for (const alias of aliases) {
        const normalizedAlias = wikidata.normalizeName(alias);
        if (!normalizedAlias) continue;
        await db.query(`
            INSERT IGNORE INTO person_aliases (
                person_id, alias, alias_normalized, source
            ) VALUES (?, ?, ?, ?)
        `, [
            personId,
            String(alias).trim().slice(0, 255),
            normalizedAlias.slice(0, 255),
            alias === enteredName ? 'user' : 'wikidata'
        ]);
    }

    return {
        personId,
        wikidataId: person.wikidataId,
        canonicalName: person.name
    };
}

async function resolveCanonicalPerson(entry) {
    if (typeof entry === 'string') {
        const normalized = wikidata.normalizeName(entry);
        const [aliases] = await db.query(`
            SELECT p.id AS person_id, p.canonical_name, p.wikidata_id
            FROM person_aliases pa
            JOIN people p ON p.id = pa.person_id
            WHERE pa.alias_normalized = ? AND p.status = 'alive'
            LIMIT 1
        `, [normalized]);
        if (!aliases.length) {
            const error = new Error(`"${entry}" no está confirmado como una persona viva seleccionada desde Wikipedia.`);
            error.code = 'PERSON_NOT_FOUND';
            throw error;
        }
        const person = await wikidata.getLivingPerson(
            aliases[0].wikidata_id,
            aliases[0].canonical_name
        );
        if (!person) {
            const error = new Error(`"${entry}" ya no figura como una persona viva en Wikipedia.`);
            error.code = 'PERSON_NOT_LIVING';
            throw error;
        }
        const storedPerson = await upsertLivingPerson(person, entry);
        return storedPerson;
    }

    if (!entry.wikidataId) {
        const error = new Error(`"${entry.name}" debe seleccionarse desde Wikipedia.`);
        error.code = 'PERSON_NOT_FOUND';
        throw error;
    }

    const person = await wikidata.getLivingPerson(entry.wikidataId, entry.name);
    if (!person) {
        const error = new Error(`"${entry.name}" no es una persona viva según Wikidata.`);
        error.code = 'PERSON_NOT_LIVING';
        throw error;
    }
    return upsertLivingPerson(person, entry.name);
}

// Update/Save List
router.post('/', verifyToken, async (req, res) => {
    // Prevent admins from saving lists
    if (req.user.role === 'admin') {
        return res.status(403).json({ message: 'Los administradores no pueden crear predicciones.' });
    }

    const body = req.body || {};
    const { names } = body;
    const sessionId = body.sessionId === undefined || body.sessionId === null
        ? null
        : Number(body.sessionId);
    if (sessionId !== null && (!Number.isSafeInteger(sessionId) || sessionId <= 0)) {
        return res.status(400).json({ message: 'Partida inválida.' });
    }

    if (!Array.isArray(names) || names.length !== 10) {
        return res.status(400).json({ message: 'La lista debe contener exactamente 10 personas.' });
    }
    const captainIndex = body.captainIndex;
    if (!Number.isInteger(captainIndex) || captainIndex < 0 || captainIndex >= 10) {
        return res.status(400).json({ message: 'Elegí un capitán entre las 10 personas.' });
    }

    let scope;
    try {
        scope = await getListScope(sessionId, req.user.id);
    } catch (error) {
        console.error('Error validating list scope:', error);
        return res.status(500).json({ message: 'Server error' });
    }
    if (!scope) return res.status(404).json({ message: 'No se encontró la partida.' });
    if (scope.listMode === 'mirror') {
        return res.status(400).json({ message: 'Esta partida usa Mi Lista; no tiene predicciones propias.' });
    }
    if (scope.memberStatus === 'retired') {
        return res.status(403).json({ message: 'Te retiraste de esta partida y la lista está congelada.' });
    }
    if (!gameRules.isEditingOpen(scope.seasonYear, scope.deadlineAt)) {
        return res.status(403).json({ message: 'La ventana de edición de esta lista está cerrada.' });
    }

    for (const entry of names) {
        if (
            (typeof entry !== 'string' && (
                typeof entry !== 'object' ||
                !entry ||
                typeof entry.name !== 'string'
            ))
        ) {
            return res.status(400).json({ message: 'Cada predicción debe tener un nombre válido.' });
        }
    }

    const requestedIdentities = new Set();
    for (const entry of names) {
        const name = typeof entry === 'string' ? entry : entry.name;
        const normalizedName = wikidata.normalizeName(name);
        const wikidataId = typeof entry === 'object' && /^Q\d+$/.test(entry.wikidataId || '')
            ? entry.wikidataId
            : null;
        const identityKeys = [
            normalizedName ? `name:${normalizedName}` : null,
            wikidataId ? `wikidata:${wikidataId}` : null
        ].filter(Boolean);

        if (identityKeys.some(key => requestedIdentities.has(key))) {
            return res.status(400).json({ message: DUPLICATE_PERSON_MESSAGE });
        }
        identityKeys.forEach(key => requestedIdentities.add(key));
    }

    let standardizedNames;
    try {
        standardizedNames = await Promise.all(names.map(entry => resolveCanonicalPerson(entry)));
    } catch (error) {
        if (error.code === 'PERSON_NOT_LIVING' || error.code === 'PERSON_NOT_FOUND') {
            return res.status(400).json({ message: error.message });
        }
        console.error('Error resolving person names:', error);
        return res.status(502).json({ message: 'No se pudo validar la lista con Wikipedia' });
    }

    const personIds = standardizedNames.map(person => person.personId);
    if (new Set(personIds).size !== personIds.length) {
        return res.status(400).json({ message: DUPLICATE_PERSON_MESSAGE });
    }
    if (!standardizedNames[captainIndex]?.personId) {
        return res.status(400).json({ message: 'El capitán debe pertenecer a las 10 personas elegidas.' });
    }

    const confirmedAt = new Date(Date.now());
    if (!gameRules.isEditingOpen(scope.seasonYear, scope.deadlineAt, confirmedAt.getTime())) {
        return res.status(403).json({ message: 'La ventana de edición de esta lista está cerrada.' });
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();

        // Clear existing list (Simple replacement strategy)
        // IMPORTANT: In a real app, might want to preserve IDs if they are referenced elsewhere, 
        // but here we just want the current set of names.
        if (sessionId === null) {
            await connection.query(
                'DELETE FROM lists WHERE user_id = ? AND session_id IS NULL AND season_year = ?',
                [req.user.id, scope.seasonYear]
            );
        } else {
            await connection.query(
                'DELETE FROM lists WHERE user_id = ? AND session_id = ? AND season_year = ?',
                [req.user.id, sessionId, scope.seasonYear]
            );
        }

        const values = standardizedNames.map((person, index) => [
            req.user.id,
            person.canonicalName,
            person.personId,
            sessionId,
            scope.seasonYear,
            scope.deadlineDate,
            gameRules.databaseDateTime(scope.deadlineAt instanceof Date
                ? scope.deadlineAt
                : gameRules.parseDatabaseDateTime(scope.deadlineAt)),
            gameRules.databaseDateTime(confirmedAt),
            index === captainIndex
        ]);
        await connection.query(`
            INSERT INTO lists (
                user_id, name, person_id, session_id, season_year,
                deadline_date, deadline_at, confirmed_at, is_captain
            ) VALUES ?
        `, [values]);

        await connection.commit();
        res.json({ message: 'List saved successfully' });
    } catch (error) {
        if (connection) await connection.rollback();
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    } finally {
        if (connection) connection.release();
    }
});

module.exports = router;
