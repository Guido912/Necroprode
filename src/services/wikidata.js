const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const { argentinaDateOnly } = require('./gameRules');
const searchCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;
let rateLimitedUntil = 0;

function createRateLimitError(retryAfter) {
    const error = new Error('Wikidata rate limit reached');
    error.code = 'WIKIDATA_RATE_LIMITED';
    error.retryAfter = retryAfter;
    return error;
}

function parseDate(value) {
    if (typeof value !== 'string') return null;
    const match = value.match(/^\+?(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return null;
    const [, year, month, day] = match;
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    if (
        date.getUTCFullYear() !== Number(year) ||
        date.getUTCMonth() + 1 !== Number(month) ||
        date.getUTCDate() !== Number(day)
    ) return null;
    return { year: Number(year), month: Number(month), day: Number(day) };
}

function calculateAgeAtDate(birthDate, referenceDate) {
    if (!birthDate) return null;
    const birth = parseDate(birthDate);
    const reference = parseDate(referenceDate);
    if (!birth || !reference) return null;
    let age = reference.year - birth.year;
    if (
        reference.month < birth.month ||
        (reference.month === birth.month && reference.day < birth.day)
    ) age -= 1;
    return age >= 0 ? age : null;
}

function calculateExactAgeAtDate(birthDate, referenceDate) {
    if (!parseDate(birthDate) || !parseDate(referenceDate)) return null;
    const [birthYear, birthMonth, birthDay] = birthDate.split('-').map(Number);
    const [referenceYear, referenceMonth, referenceDay] = referenceDate.split('-').map(Number);
    const elapsedDays = (
        Date.UTC(referenceYear, referenceMonth - 1, referenceDay) -
        Date.UTC(birthYear, birthMonth - 1, birthDay)
    ) / 86400000;
    return elapsedDays >= 0 ? Number((elapsedDays / 365.2425).toFixed(8)) : null;
}

function calculateAge(birthDate, referenceInstant = Date.now()) {
    return calculateAgeAtDate(birthDate, argentinaDateOnly(referenceInstant));
}

function normalizeName(value) {
    return String(value || '')
        .normalize('NFKD')
        .toLowerCase()
        .replace(/\p{M}/gu, '')
        .replace(/[^\p{L}\p{N}\s.-]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function getClaimValues(entity, property) {
    const claims = (entity.claims?.[property] || [])
        .filter(claim => claim.rank !== 'deprecated')
        .sort((left, right) => {
            const rankOrder = { preferred: 0, normal: 1 };
            return (rankOrder[left.rank] ?? 2) - (rankOrder[right.rank] ?? 2);
        });

    return claims.flatMap(claim => {
        if (claim.mainsnak?.snaktype && claim.mainsnak.snaktype !== 'value') return [];
        const value = claim.mainsnak?.datavalue?.value;
        return value === undefined || value === null ? [] : [value];
    });
}

function getDateClaim(entity, property) {
    const claims = (entity.claims?.[property] || [])
        .filter(claim => claim.rank !== 'deprecated')
        .sort((left, right) => {
            const rankOrder = { preferred: 0, normal: 1 };
            return (rankOrder[left.rank] ?? 2) - (rankOrder[right.rank] ?? 2);
        });
    const claim = claims.find(candidate =>
        typeof candidate.mainsnak?.datavalue?.value?.time === 'string'
    );
    if (!claim) return { date: null, precision: null };
    return {
        date: claim.mainsnak.datavalue.value.time.replace(/^\+/, '').slice(0, 10),
        precision: Number.isInteger(claim.mainsnak.datavalue.value.precision)
            ? claim.mainsnak.datavalue.value.precision
            : null
    };
}

function getCommonsImageUrl(filename) {
    if (typeof filename !== 'string' || !filename.trim()) return null;
    const normalizedFilename = filename.trim().replace(/^File:/i, '');
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(normalizedFilename)}?width=96`;
}

async function fetchJson(url) {
    if (Date.now() < rateLimitedUntil) {
        throw createRateLimitError(Math.ceil((rateLimitedUntil - Date.now()) / 1000));
    }

    const response = await fetch(url, {
        headers: {
            'accept': 'application/json',
            'user-agent': 'Necroprode/1.0 (https://github.com/Guido912/Necroprode)'
        },
        signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) {
        const error = new Error(`Wikidata returned HTTP ${response.status}`);
        if (response.status === 429) {
            const retryAfterHeader = response.headers.get('retry-after');
            const retryAfterSeconds = retryAfterHeader ? Number(retryAfterHeader) : NaN;
            const retryAfterDate = Date.parse(retryAfterHeader || '');
            const retryAfter = Number.isFinite(retryAfterSeconds)
                ? retryAfterSeconds
                : Number.isFinite(retryAfterDate)
                    ? Math.ceil((retryAfterDate - Date.now()) / 1000)
                    : 10;
            const safeRetryAfter = Math.max(1, Math.min(Math.ceil(retryAfter), 60));
            rateLimitedUntil = Date.now() + safeRetryAfter * 1000;
            throw createRateLimitError(safeRetryAfter);
        }
        throw error;
    }
    return response.json();
}

async function searchPeople(query, limit = 8) {
    const normalizedQuery = normalizeName(query);
    if (normalizedQuery.length < 2) return [];

    const cacheKey = `${normalizedQuery}:${limit}`;
    const cached = searchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.results;

    const searchUrl = new URL(WIKIDATA_API);
    searchUrl.search = new URLSearchParams({
        action: 'wbsearchentities',
        search: normalizedQuery,
        language: 'es',
        uselang: 'es',
        type: 'item',
        limit: String(limit),
        format: 'json'
    });
    const search = await fetchJson(searchUrl);
    const searchResults = search.search || [];
    const searchById = new Map(searchResults.map(item => [item.id, item]));
    const ids = searchResults.map(item => item.id).filter(Boolean).slice(0, limit);
    if (!ids.length) return [];

    const details = await getEntities(ids);
    const results = ids
        .map(id => ({ id, ...details[id] }))
        .filter(person => person.isHuman)
        .map(person => {
            const searchResult = searchById.get(person.id);
            const searchLabel = searchResult?.label || searchResult?.display?.label?.value;
            const name = person.label === person.id ? searchLabel : person.label;
            return {
                wikidataId: person.id,
                name,
                description: person.description || searchResult?.description || null,
                imageUrl: person.imageUrl,
                age: person.age,
                status: person.status,
                dateOfDeath: person.dateOfDeath
            };
        })
        .filter(person => person.status === 'alive' && person.name);

    searchCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, results });
    return results;
}

async function getEntities(ids) {
    const url = new URL(WIKIDATA_API);
    url.search = new URLSearchParams({
        action: 'wbgetentities',
        ids: ids.join('|'),
        props: 'labels|descriptions|claims',
        languages: 'es|en',
        format: 'json'
    });
    const data = await fetchJson(url);

    return Object.fromEntries(ids.map(id => {
        const entity = data.entities?.[id];
        if (!entity || entity.missing !== undefined) return [id, null];

        const labels = entity.labels || {};
        const descriptions = entity.descriptions || {};
        const claimValues = getClaimValues(entity, 'P31')
            .flatMap(value => value?.id ? [value.id] : []);
        const deathClaim = getDateClaim(entity, 'P570');
        const birthClaim = getDateClaim(entity, 'P569');
        const dateOfDeath = deathClaim.date;
        const birthDate = birthClaim.date;
        const imageFile = getClaimValues(entity, 'P18')
            .find(value => typeof value === 'string' && value.trim());
        const imageUrl = getCommonsImageUrl(imageFile);

        return [id, {
            isHuman: claimValues.includes('Q5'),
            label: labels.es?.value || labels.en?.value || entity.title || id,
            description: descriptions.es?.value || descriptions.en?.value || null,
            imageUrl,
            age: calculateAge(birthDate),
            dateOfBirth: birthDate,
            birthDatePrecision: birthClaim.precision,
            status: dateOfDeath ? 'deceased' : 'alive',
            dateOfDeath,
            deathDatePrecision: deathClaim.precision
        }];
    }).filter(([, value]) => value));
}

async function getLivingPerson(wikidataId, fallbackName) {
    if (!/^Q\d+$/.test(wikidataId)) return null;
    const details = await getEntities([wikidataId]);
    const person = details[wikidataId];
    if (!person?.isHuman || person.status !== 'alive') return null;
    const name = person.label === wikidataId &&
        typeof fallbackName === 'string' &&
        fallbackName.trim() &&
        fallbackName.trim().length <= 255 &&
        !/^Q\d+$/.test(fallbackName.trim())
        ? fallbackName.trim()
        : person.label;
    return { wikidataId, ...person, name };
}

async function getPerson(wikidataId) {
    if (!/^Q\d+$/.test(wikidataId)) return null;
    const details = await getEntities([wikidataId]);
    const person = details[wikidataId];
    return person?.isHuman ? { wikidataId, ...person } : null;
}

module.exports = {
    calculateAge,
    calculateAgeAtDate,
    calculateExactAgeAtDate,
    getCommonsImageUrl,
    getPerson,
    normalizeName,
    searchPeople,
    getLivingPerson
};
