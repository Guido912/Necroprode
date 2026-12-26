const express = require('express');
const router = express.Router();
const db = require('../config/db');
const { verifyToken } = require('../middleware/authMiddleware');
const rateLimit = require('../middleware/rateLimit');
const gameRules = require('../services/gameRules');
const { prepareSessionCreation, SessionCreationError } = require('../services/sessionCreation');
const { makeLeaderboard } = require('../services/leaderboard');
const { getSessionMembership } = require('../services/sessionAccess');
const wikidata = require('../services/wikidata');

router.use(verifyToken);

function rejectAdmins(req, res) {
    if (req.user.role !== 'admin') return false;
    res.status(403).json({ message: 'Los administradores no participan en partidas.' });
    return true;
}

function parseSessionId(value) {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const sessionId = Number(value);
    return Number.isSafeInteger(sessionId) && sessionId > 0 ? sessionId : null;
}

function sessionDeadline(session) {
    return session.deadline_at instanceof Date
        ? session.deadline_at
        : gameRules.parseDatabaseDateTime(session.deadline_at);
}

function toPublicSession(session, currentUserId) {
    const isOwner = String(session.owner_id) === String(currentUserId);
    const deadlineAt = sessionDeadline(session);
    const seasonYear = Number(session.season_year);
    const isClosed = gameRules.hasDeadlinePassed(deadlineAt);
    return {
        id: session.id,
        name: session.name,
        visibility: session.visibility,
        listMode: session.list_mode,
        seasonYear,
        deadlineDate: gameRules.databaseDateOnly(session.deadline_date),
        deadline: deadlineAt.toISOString(),
        isClosed,
        canEdit: session.list_mode === 'custom' &&
            session.member_status === 'active' &&
            gameRules.isEditingOpen(seasonYear, deadlineAt),
        isOwner,
        isRetired: session.member_status === 'retired',
        participantCount: Number(session.participant_count || 0)
    };
}

router.get('/', async (req, res) => {
    if (rejectAdmins(req, res)) return;
    try {
        const [mySessions] = await db.query(`
            SELECT s.id, s.name, s.visibility, s.list_mode, s.season_year,
                s.deadline_date, s.deadline_at, s.owner_id, s.invite_code, sm.status AS member_status,
                COUNT(all_members.user_id) AS participant_count
            FROM sessions s
            JOIN session_members sm ON sm.session_id = s.id AND sm.user_id = ?
            LEFT JOIN session_members all_members ON all_members.session_id = s.id
            GROUP BY s.id, s.name, s.visibility, s.list_mode, s.season_year,
                s.deadline_date, s.deadline_at, s.owner_id, s.invite_code, sm.status
            ORDER BY s.created_at DESC, s.id DESC
        `, [req.user.id]);
        const [publicSessions] = await db.query(`
            SELECT s.id, s.name, s.visibility, s.list_mode, s.season_year,
                s.deadline_date, s.deadline_at,
                COUNT(all_members.user_id) AS participant_count
            FROM sessions s
            LEFT JOIN session_members all_members ON all_members.session_id = s.id
            WHERE s.visibility = 'public'
                AND s.deadline_at > ?
                AND NOT EXISTS (
                    SELECT 1 FROM session_members mine
                    WHERE mine.session_id = s.id AND mine.user_id = ?
                )
            GROUP BY s.id, s.name, s.visibility, s.list_mode, s.season_year,
                s.deadline_date, s.deadline_at, s.created_at
            ORDER BY s.created_at DESC, s.id DESC
        `, [gameRules.databaseDateTime(new Date(Date.now())), req.user.id]);

        res.json({
            mySessions: mySessions.map(session => {
                const publicSession = toPublicSession(session, req.user.id);
                return {
                    ...publicSession,
                    inviteCode: publicSession.isOwner && session.visibility === 'private'
                        ? session.invite_code
                        : null
                };
            }),
            publicSessions: publicSessions.map(session => ({
                ...toPublicSession(session, req.user.id),
                isOwner: false,
                isRetired: false
            }))
        });
    } catch (error) {
        console.error('Error listing sessions:', error);
        res.status(500).json({ message: 'Server error' });
    }
});

router.post('/', rateLimit({ windowMs: 60 * 60 * 1000, max: 5 }), async (req, res) => {
    let session;
    try {
        session = prepareSessionCreation(req.body || {});
    } catch (error) {
        if (error instanceof SessionCreationError) {
            return res.status(400).json({ message: error.message });
        }
        throw error;
    }

    let connection;
    try {
        connection = await db.getConnection();
        await connection.beginTransaction();
        const [result] = await connection.query(`
            INSERT INTO sessions (
                owner_id, name, visibility, list_mode, season_year,
                deadline_date, deadline_at, invite_code
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            req.user.id,
            session.name,
            session.visibility,
            session.listMode,
            session.seasonYear,
            session.deadlineDate,
            session.deadlineAtDatabase,
            session.inviteCode
        ]);
        if (req.user.role !== 'admin') {
            await connection.query(
                'INSERT INTO session_members (session_id, user_id, status) VALUES (?, ?, ?)',
                [result.insertId, req.user.id, 'active']
            );
        }
        await connection.commit();
        res.status(201).json({
            id: result.insertId,
            name: session.name,
            visibility: session.visibility,
            listMode: session.listMode,
            seasonYear: session.seasonYear,
            deadlineDate: session.deadlineDate,
            deadline: session.deadline,
            inviteCode: session.inviteCode
        });
    } catch (error) {
        if (connection) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                console.error('Error rolling back session creation:', rollbackError);
            }
        }
        console.error('Error creating session:', error);
        res.status(500).json({ message: 'No se pudo crear la partida.' });
    } finally {
        if (connection) connection.release();
    }
});

async function joinSession(req, res, sessionId, inviteCode) {
    const [sessions] = await db.query(`
        SELECT id, visibility, invite_code, deadline_at
        FROM sessions
        WHERE id = ?
        LIMIT 1
    `, [sessionId]);
    if (!sessions.length) return res.status(404).json({ message: 'No se encontró la partida.' });
    const session = sessions[0];
    if (gameRules.hasDeadlinePassed(sessionDeadline(session))) {
        return res.status(403).json({ message: 'La partida ya cerró y no admite nuevos participantes.' });
    }
    if (session.visibility === 'private' && inviteCode !== session.invite_code) {
        return res.status(403).json({ message: 'El código de invitación no es válido.' });
    }

    await db.query(
        'INSERT IGNORE INTO session_members (session_id, user_id, status) VALUES (?, ?, ?)',
        [sessionId, req.user.id, 'active']
    );
    res.json({ message: 'Te uniste a la partida.', sessionId });
}

router.post('/join', rateLimit({ windowMs: 15 * 60 * 1000, max: 20 }), async (req, res) => {
    if (rejectAdmins(req, res)) return;
    const body = req.body || {};
    const inviteCode = typeof body.inviteCode === 'string'
        ? body.inviteCode.trim().toUpperCase()
        : '';
    if (!/^[A-F0-9]{12}$/.test(inviteCode)) {
        return res.status(400).json({ message: 'Ingresá un código de invitación válido.' });
    }

    try {
        const [sessions] = await db.query(
            "SELECT id FROM sessions WHERE visibility = 'private' AND invite_code = ? LIMIT 1",
            [inviteCode]
        );
        if (!sessions.length) {
            return res.status(404).json({ message: 'No se encontró una partida con ese código.' });
        }
        return await joinSession(req, res, sessions[0].id, inviteCode);
    } catch (error) {
        console.error('Error joining private session:', error);
        res.status(500).json({ message: 'No se pudo ingresar a la partida.' });
    }
});

router.post('/:id/join', async (req, res) => {
    if (rejectAdmins(req, res)) return;
    const sessionId = parseSessionId(req.params.id);
    if (!sessionId) return res.status(400).json({ message: 'Partida inválida.' });
    const body = req.body || {};
    const inviteCode = typeof body.inviteCode === 'string'
        ? body.inviteCode.trim().toUpperCase()
        : '';
    try {
        return await joinSession(req, res, sessionId, inviteCode);
    } catch (error) {
        console.error('Error joining session:', error);
        res.status(500).json({ message: 'No se pudo ingresar a la partida.' });
    }
});

router.get('/:id', async (req, res) => {
    if (rejectAdmins(req, res)) return;
    const sessionId = parseSessionId(req.params.id);
    if (!sessionId) return res.status(400).json({ message: 'Partida inválida.' });
    try {
        const session = await getSessionMembership(sessionId, req.user.id);
        if (!session) return res.status(404).json({ message: 'No se encontró la partida.' });
        const [counts] = await db.query(
            'SELECT COUNT(*) AS participant_count FROM session_members WHERE session_id = ?',
            [sessionId]
        );
        res.json({
            ...toPublicSession({
                ...session,
                member_status: session.member_status,
                participant_count: counts[0].participant_count
            }, req.user.id),
            inviteCode: String(session.owner_id) === String(req.user.id) && session.visibility === 'private'
                ? session.invite_code
                : null
        });
    } catch (error) {
        console.error('Error loading session:', error);
        res.status(500).json({ message: 'Server error' });
    }
});

router.post('/:id/import-list', async (req, res) => {
    if (rejectAdmins(req, res)) return;
    const sessionId = parseSessionId(req.params.id);
    if (!sessionId) return res.status(400).json({ message: 'Partida inválida.' });

    try {
        const session = await getSessionMembership(sessionId, req.user.id);
        if (!session) return res.status(404).json({ message: 'No se encontró la partida.' });
        if (session.list_mode !== 'custom') {
            return res.status(400).json({ message: 'Solo las partidas de lista propia admiten importación.' });
        }
        if (session.member_status === 'retired') {
            return res.status(403).json({ message: 'Te retiraste de esta partida.' });
        }
        if (!gameRules.isEditingOpen(Number(session.season_year), sessionDeadline(session))) {
            return res.status(403).json({ message: 'La ventana de edición de esta partida está cerrada.' });
        }

        const [globalList] = await db.query(`
            SELECT l.name, l.person_id, l.is_captain, p.wikidata_id
            FROM lists l
            JOIN people p ON p.id = l.person_id
            WHERE l.user_id = ? AND l.session_id IS NULL AND l.season_year = ?
            ORDER BY l.id ASC
        `, [req.user.id, session.season_year]);
        if (
            globalList.length !== 10 ||
            globalList.filter(person => person.is_captain === true || person.is_captain === 1).length !== 1
        ) {
            return res.status(400).json({
                message: 'Mi Lista debe tener 10 personas y un capitán antes de importarla.'
            });
        }

        let verifiedPeople;
        try {
            verifiedPeople = await Promise.all(globalList.map(person =>
                wikidata.getLivingPerson(person.wikidata_id, person.name)
            ));
        } catch (error) {
            console.error('Error validating imported predictions with Wikidata:', error);
            if (error.code === 'WIKIDATA_RATE_LIMITED') {
                res.set('Retry-After', String(error.retryAfter));
                return res.status(503).json({
                    message: `Wikidata está limitando temporalmente las búsquedas. Intenta de nuevo en ${error.retryAfter} segundos.`
                });
            }
            return res.status(502).json({ message: 'No se pudo validar Mi Lista con Wikipedia.' });
        }
        const deceasedPerson = verifiedPeople.findIndex(person => !person);
        if (deceasedPerson !== -1) {
            return res.status(400).json({
                message: `"${globalList[deceasedPerson].name}" ya no figura como una persona viva en Wikipedia.`
            });
        }

        const confirmedAt = new Date(Date.now());
        if (!gameRules.isEditingOpen(Number(session.season_year), sessionDeadline(session), confirmedAt.getTime())) {
            return res.status(403).json({ message: 'La ventana de edición de esta partida está cerrada.' });
        }
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            await connection.query(
                'DELETE FROM lists WHERE user_id = ? AND session_id = ? AND season_year = ?',
                [req.user.id, sessionId, session.season_year]
            );
            const deadlineAt = gameRules.databaseDateTime(sessionDeadline(session));
            const values = globalList.map(person => [
                req.user.id,
                person.name,
                person.person_id,
                sessionId,
                session.season_year,
                session.deadline_date,
                deadlineAt,
                gameRules.databaseDateTime(confirmedAt),
                person.is_captain
            ]);
            await connection.query(`
                INSERT INTO lists (
                    user_id, name, person_id, session_id, season_year,
                    deadline_date, deadline_at, confirmed_at, is_captain
                ) VALUES ?
            `, [values]);
            await connection.commit();
            res.json({ message: 'Mi Lista se importó con el capitán a esta partida.' });
        } catch (error) {
            await connection.rollback();
            console.error('Error importing list into session:', error);
            res.status(500).json({ message: 'No se pudo importar Mi Lista.' });
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Error importing list:', error);
        res.status(500).json({ message: 'Server error' });
    }
});

router.delete('/:id/leave', async (req, res) => {
    if (rejectAdmins(req, res)) return;
    const sessionId = parseSessionId(req.params.id);
    if (!sessionId) return res.status(400).json({ message: 'Partida inválida.' });
    try {
        const session = await getSessionMembership(sessionId, req.user.id);
        if (!session) return res.status(404).json({ message: 'No se encontró la partida.' });
        if (session.member_status === 'retired') {
            return res.status(409).json({ message: 'Ya figurás como retirado en esta partida.' });
        }

        if (gameRules.hasDeadlinePassed(sessionDeadline(session))) {
            await db.query(
                "UPDATE session_members SET status = 'retired', left_at = ? WHERE session_id = ? AND user_id = ?",
                [gameRules.databaseDateTime(new Date(Date.now())), sessionId, req.user.id]
            );
            return res.json({ message: 'Quedaste retirado; tus predicciones se conservan para el ranking.' });
        }

        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            await connection.query(
                'DELETE FROM lists WHERE user_id = ? AND session_id = ? AND season_year = ?',
                [req.user.id, sessionId, session.season_year]
            );
            await connection.query(
                'DELETE FROM session_members WHERE session_id = ? AND user_id = ?',
                [sessionId, req.user.id]
            );
            await connection.commit();
            res.json({ message: 'Saliste de la partida.' });
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
    } catch (error) {
        console.error('Error leaving session:', error);
        res.status(500).json({ message: 'No se pudo salir de la partida.' });
    }
});

router.get('/:id/leaderboard', async (req, res) => {
    if (rejectAdmins(req, res)) return;
    const sessionId = parseSessionId(req.params.id);
    if (!sessionId) return res.status(400).json({ message: 'Partida inválida.' });

    try {
        const session = await getSessionMembership(sessionId, req.user.id);
        if (!session) return res.status(404).json({ message: 'No se encontró la partida.' });
        if (!gameRules.hasDeadlinePassed(sessionDeadline(session))) {
            return res.status(403).json({
                message: 'El leaderboard estará disponible después del cierre de la partida.',
                available: false
            });
        }

        const seasonYear = Number(session.season_year);
        const [members] = await db.query(`
            SELECT u.id, COALESCE(NULLIF(u.display_name, ''), u.username) AS username
            FROM session_members sm
            JOIN users u ON u.id = sm.user_id
            WHERE sm.session_id = ? AND u.role != 'admin'
        `, [sessionId]);
        const predictionsQuery = session.list_mode === 'mirror'
            ? `SELECT user_id, name, is_dead, age, age_exact, calculated_points,
                    is_captain, death_date, deadline_date, confirmed_at
                FROM lists
                WHERE session_id IS NULL AND season_year = ?
                ORDER BY user_id ASC, name ASC`
            : `SELECT user_id, name, is_dead, age, age_exact, calculated_points,
                    is_captain, death_date, deadline_date, confirmed_at
                FROM lists
                WHERE session_id = ? AND season_year = ?
                ORDER BY user_id ASC, name ASC`;
        const predictionParams = session.list_mode === 'mirror'
            ? [seasonYear]
            : [sessionId, seasonYear];
        const [predictions] = await db.query(predictionsQuery, predictionParams);
        const leaderboard = makeLeaderboard(members, predictions, seasonYear, req.user.id);
        res.json({
            available: true,
            seasonYear,
            session: {
                id: session.id,
                name: session.name,
                listMode: session.list_mode,
                deadlineDate: gameRules.databaseDateOnly(session.deadline_date)
            },
            leaderboard
        });
    } catch (error) {
        console.error('Error loading session leaderboard:', error);
        res.status(500).json({ message: 'Server error' });
    }
});

module.exports = router;
