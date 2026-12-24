const ARGENTINA_TIME_ZONE = 'America/Argentina/Buenos_Aires';

function argentinaParts(instant = Date.now()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: ARGENTINA_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(new Date(instant));
    return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function localToUtc(year, month, day, hour = 0, minute = 0, second = 0, millisecond = 0) {
    const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
    let guess = targetAsUtc;
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const parts = argentinaParts(guess);
        const argentinaAsUtc = Date.UTC(
            Number(parts.year),
            Number(parts.month) - 1,
            Number(parts.day),
            Number(parts.hour),
            Number(parts.minute),
            Number(parts.second),
            new Date(guess).getUTCMilliseconds()
        );
        const offset = argentinaAsUtc - guess;
        const adjusted = targetAsUtc - offset;
        if (adjusted === guess) break;
        guess = adjusted;
    }
    return new Date(guess);
}

function dateOnlyParts(value) {
    if (typeof value !== 'string' || !/^(\d{4})-(\d{2})-(\d{2})$/.test(value)) return null;
    const [, year, month, day] = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    if (
        date.getUTCFullYear() !== Number(year) ||
        date.getUTCMonth() + 1 !== Number(month) ||
        date.getUTCDate() !== Number(day)
    ) return null;
    return { year: Number(year), month: Number(month), day: Number(day) };
}

function argentinaDateOnly(instant = Date.now()) {
    const parts = argentinaParts(instant);
    return `${parts.year}-${parts.month}-${parts.day}`;
}

function getSeasonYear(instant = Date.now()) {
    return Number(argentinaParts(instant).year);
}

function getGlobalSeason(year) {
    return {
        year,
        startAt: localToUtc(year, 1, 1),
        deadlineDate: `${year}-01-20`,
        deadlineAt: localToUtc(year, 1, 21),
        scoringStartAt: localToUtc(year, 1, 21),
        endAt: localToUtc(year + 1, 1, 1)
    };
}

function getLeaderboardSeasonYear(instant = Date.now()) {
    const parts = argentinaParts(instant);
    const year = Number(parts.year);
    return Number(parts.month) === 1 && Number(parts.day) <= 20 ? year - 1 : year;
}

function getCustomDeadline(dateString) {
    const parts = dateOnlyParts(dateString);
    if (!parts) return null;
    const nextDay = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
    const deadlineAt = localToUtc(
        nextDay.getUTCFullYear(),
        nextDay.getUTCMonth() + 1,
        nextDay.getUTCDate()
    );
    return { deadlineDate: dateString, deadlineAt };
}

function databaseDateTime(instant) {
    return instant.toISOString().slice(0, 23).replace('T', ' ');
}

function databaseDateOnly(value) {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
        return value.slice(0, 10);
    }
    return '';
}

function parseDatabaseDateTime(value) {
    if (value instanceof Date) return new Date(value.getTime());
    if (typeof value !== 'string') return new Date(NaN);
    const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? `${value}T00:00:00.000Z`
        : `${value.replace(' ', 'T').replace(/Z$/, '')}Z`;
    return new Date(normalized);
}

function isEditingOpen(year, deadlineAt, instant = Date.now()) {
    const startAt = getGlobalSeason(year).startAt.getTime();
    const cutoff = deadlineAt instanceof Date
        ? deadlineAt.getTime()
        : parseDatabaseDateTime(deadlineAt).getTime();
    return Number.isFinite(cutoff) && instant >= startAt && instant < cutoff;
}

function hasDeadlinePassed(deadlineAt, instant = Date.now()) {
    const cutoff = deadlineAt instanceof Date
        ? deadlineAt.getTime()
        : parseDatabaseDateTime(deadlineAt).getTime();
    return !Number.isFinite(cutoff) || instant >= cutoff;
}

function isDeathInScoringPeriod(deathDate, year, deadlineDate) {
    if (!dateOnlyParts(deathDate) || !dateOnlyParts(deadlineDate)) return false;
    return deathDate > deadlineDate && deathDate <= `${year}-12-31` &&
        deathDate.startsWith(`${year}-`);
}

function pointsForAge(age) {
    if (!Number.isInteger(age) || age < 0) return 0;
    if (age <= 20) return 100;
    if (age <= 40) return 70;
    if (age <= 60) return 40;
    if (age <= 80) return 20;
    return 10;
}

function rankPlayers(players) {
    const sorted = [...players].sort((left, right) => {
        if (right.totalScore !== left.totalScore) return right.totalScore - left.totalScore;
        if (right.hitCount !== left.hitCount) return right.hitCount - left.hitCount;
        if (left.averageExactAge === null && right.averageExactAge !== null) return 1;
        if (left.averageExactAge !== null && right.averageExactAge === null) return -1;
        if (
            left.averageExactAge !== null &&
            right.averageExactAge !== null &&
            left.averageExactAge !== right.averageExactAge
        ) return left.averageExactAge - right.averageExactAge;

        const leftConfirmedAt = left.confirmedAt
            ? parseDatabaseDateTime(left.confirmedAt).getTime()
            : Infinity;
        const rightConfirmedAt = right.confirmedAt
            ? parseDatabaseDateTime(right.confirmedAt).getTime()
            : Infinity;
        if (leftConfirmedAt !== rightConfirmedAt) return leftConfirmedAt - rightConfirmedAt;
        return String(left.username).localeCompare(String(right.username));
    });
    return sorted.map((player, index) => ({ ...player, rank: index + 1 }));
}

module.exports = {
    ARGENTINA_TIME_ZONE,
    argentinaDateOnly,
    argentinaParts,
    databaseDateOnly,
    databaseDateTime,
    getCustomDeadline,
    getGlobalSeason,
    getLeaderboardSeasonYear,
    getSeasonYear,
    hasDeadlinePassed,
    isDeathInScoringPeriod,
    isEditingOpen,
    localToUtc,
    parseDatabaseDateTime,
    pointsForAge,
    rankPlayers
};
