const crypto = require('crypto');
const gameRules = require('./gameRules');

class SessionCreationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'SessionCreationError';
    }
}

function prepareSessionCreation(body) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const visibility = body.visibility;
    const listMode = body.listMode;
    const seasonYear = Number(body.seasonYear);
    const currentYear = gameRules.getSeasonYear();

    if (!name || name.length > 80) {
        throw new SessionCreationError('El nombre debe tener entre 1 y 80 caracteres.');
    }
    if (visibility !== 'public' && visibility !== 'private') {
        throw new SessionCreationError('La visibilidad debe ser pública o privada.');
    }
    if (listMode !== 'mirror' && listMode !== 'custom') {
        throw new SessionCreationError('Elegí un modo de juego válido.');
    }
    if (!Number.isInteger(seasonYear) || seasonYear < currentYear || seasonYear > currentYear + 1) {
        throw new SessionCreationError('La temporada debe ser la actual o la siguiente.');
    }

    let deadlineDate;
    let deadlineAt;
    if (listMode === 'mirror') {
        const season = gameRules.getGlobalSeason(seasonYear);
        deadlineDate = season.deadlineDate;
        deadlineAt = season.deadlineAt;
        if (gameRules.hasDeadlinePassed(deadlineAt)) {
            throw new SessionCreationError('El cierre fijo de Mi Lista para esa temporada ya pasó.');
        }
    } else {
        const customDeadline = gameRules.getCustomDeadline(body.deadlineDate);
        if (
            !customDeadline ||
            !customDeadline.deadlineDate.startsWith(`${seasonYear}-`) ||
            customDeadline.deadlineDate > `${seasonYear}-12-31` ||
            customDeadline.deadlineAt.getTime() <= Date.now()
        ) {
            throw new SessionCreationError(
                'La fecha límite debe ser futura y no superar el 31 de diciembre de la temporada.'
            );
        }
        deadlineDate = customDeadline.deadlineDate;
        deadlineAt = customDeadline.deadlineAt;
    }

    return {
        name,
        visibility,
        listMode,
        seasonYear,
        deadlineDate,
        deadlineAt,
        deadline: deadlineAt.toISOString(),
        deadlineAtDatabase: gameRules.databaseDateTime(deadlineAt),
        inviteCode: visibility === 'private' ? crypto.randomBytes(6).toString('hex').toUpperCase() : null
    };
}

module.exports = { prepareSessionCreation, SessionCreationError };
