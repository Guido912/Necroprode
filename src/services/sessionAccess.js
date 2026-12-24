const db = require('../config/db');

async function getSessionMembership(sessionId, userId) {
    const [rows] = await db.query(`
        SELECT s.id, s.owner_id, s.name, s.visibility, s.invite_code,
            s.list_mode, s.season_year, s.deadline_date, s.deadline_at,
            sm.status AS member_status, sm.left_at
        FROM sessions s
        JOIN session_members sm ON sm.session_id = s.id
        WHERE s.id = ? AND sm.user_id = ?
        LIMIT 1
    `, [sessionId, userId]);
    return rows[0] || null;
}

module.exports = { getSessionMembership };
