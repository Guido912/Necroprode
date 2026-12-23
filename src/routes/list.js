const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { verifyToken } = require('../middleware/authMiddleware');
const rateLimit = require('../middleware/rateLimit');
const wikidata = require('../services/wikidata');
const DUPLICATE_PERSON_MESSAGE = 'La lista debe contener 10 personas distintas; no puedes repetir nombres.';

// Get My List
router.get('/', verifyToken, async (req, res) => {
    try {
        const [list] = await db.query(`
            SELECT l.*, p.wikidata_id
            FROM lists l
            LEFT JOIN people p ON p.id = l.person_id
            WHERE l.user_id = ?
        `, [req.user.id]);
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
        const deadlineString = await getDeadline();
        res.json({ deadline: deadlineString });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

// Get Leaderboard (available after deadline passes)
router.get('/leaderboard', verifyToken, async (req, res) => {
    try {
        const deadlineString = await getDeadline();
        const deadline = new Date(deadlineString);
        const now = new Date();

        // Solo permitir ver el leaderboard después del deadline
        if (now <= deadline) {
            return res.status(403).json({ 
                message: 'El leaderboard estará disponible después de la fecha límite',
                available: false 
            });
        }

        // Obtener todos los usuarios excepto admin, ordenados por puntuación
        const [users] = await db.query(`
            SELECT id, COALESCE(NULLIF(display_name, ''), username) AS username, total_score
            FROM users 
            WHERE role != 'admin' 
            ORDER BY total_score DESC, username ASC, id ASC
        `);

        // Para cada usuario, obtener su lista de predicciones
        const leaderboard = await Promise.all(users.map(async (user, index) => {
            const [list] = await db.query(`
                SELECT name, is_dead, age, calculated_points, bonus_points 
                FROM lists 
                WHERE user_id = ? 
                ORDER BY calculated_points DESC, name ASC
            `, [user.id]);

            return {
                rank: index + 1,
                username: user.username,
                isCurrentUser: String(user.id) === String(req.user.id),
                total_score: user.total_score || 0,
                predictions: list
            };
        }));

        res.json({ 
            available: true,
            deadline: deadlineString,
            leaderboard 
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
});

// Helper function to get deadline from database
async function getDeadline() {
    try {
        const [rows] = await db.query('SELECT config_value FROM config WHERE config_key = ?', ['deadline_date']);
        
        if (rows.length === 0) {
            // Fallback to environment variable or default
            return process.env.DEADLINE_DATE || '2025-12-31T23:59:59';
        }
        
        return rows[0].config_value;
    } catch (error) {
        console.error('Error getting deadline:', error);
        // Fallback to environment variable or default
        return process.env.DEADLINE_DATE || '2025-12-31T23:59:59';
    }
}

async function upsertLivingPerson(person, enteredName) {
    await db.query(`
        INSERT INTO people (
            wikidata_id, canonical_name, description, status, date_of_death, last_verified_at
        ) VALUES (?, ?, ?, 'alive', NULL, CURRENT_TIMESTAMP)
        ON DUPLICATE KEY UPDATE
            canonical_name = VALUES(canonical_name),
            description = VALUES(description),
            status = 'alive',
            date_of_death = NULL,
            last_verified_at = CURRENT_TIMESTAMP
    `, [person.wikidataId, person.name, person.description || null]);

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

    return { personId, canonicalName: person.name };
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
        return { personId: aliases[0].person_id, canonicalName: aliases[0].canonical_name };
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

    const { names } = req.body;

    if (!Array.isArray(names) || names.length > 10) {
        return res.status(400).json({ message: 'List must be an array of up to 10 names.' });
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

    // Check Deadline
    const deadlineString = await getDeadline();
    const deadline = new Date(deadlineString);
    const now = new Date();

    if (isNaN(deadline.getTime())) {
        console.error('Invalid deadline date:', deadlineString);
        return res.status(500).json({ message: 'Server configuration error' });
    }

    if (now > deadline) {
        return res.status(403).json({ message: 'Que pasó kukardo, se te acabó el tiempo?' });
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

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();

        // Clear existing list (Simple replacement strategy)
        // IMPORTANT: In a real app, might want to preserve IDs if they are referenced elsewhere, 
        // but here we just want the current set of names.
        await connection.query('DELETE FROM lists WHERE user_id = ?', [req.user.id]);

        if (standardizedNames.length > 0) {
            const values = standardizedNames.map(person => [
                req.user.id,
                person.canonicalName,
                person.personId
            ]);
            await connection.query(
                'INSERT INTO lists (user_id, name, person_id) VALUES ?',
                [values]
            );
        }

        await connection.commit();
        res.json({ message: 'List saved successfully' });
    } catch (error) {
        await connection.rollback();
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    } finally {
        connection.release();
    }
});

module.exports = router;
