const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const searchCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;
let rateLimitedUntil = 0;

function createRateLimitError(retryAfter) {
    const error = new Error('Wikidata rate limit reached');
    error.code = 'WIKIDATA_RATE_LIMITED';
    error.retryAfter = retryAfter;
    return error;
}

function calculateAge(birthDate) {
    if (!birthDate) return null;
    const [year, month, day] = birthDate.split('-').map(Number);
    if (!year || !month || !day || !Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;

    const today = new Date();
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    let age = today.getUTCFullYear() - year;
    const birthdayHasPassed =
        today.getUTCMonth() + 1 > month ||
        (today.getUTCMonth() + 1 === month && today.getUTCDate() >= day);
    if (!birthdayHasPassed) age -= 1;
    return age >= 0 ? age : null;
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
        const deathClaim = getClaimValues(entity, 'P570')
            .find(value => typeof value?.time === 'string')?.time;
        const dateOfDeath = deathClaim ? deathClaim.replace(/^\+/, '').slice(0, 10) : null;
        const birthClaim = getClaimValues(entity, 'P569')
            .find(value => typeof value?.time === 'string')?.time;
        const birthDate = birthClaim ? birthClaim.replace(/^\+/, '').slice(0, 10) : null;
        const imageFile = getClaimValues(entity, 'P18')
            .find(value => typeof value === 'string' && value.trim());
        const imageUrl = getCommonsImageUrl(imageFile);

        return [id, {
            isHuman: claimValues.includes('Q5'),
            label: labels.es?.value || labels.en?.value || entity.title || id,
            description: descriptions.es?.value || descriptions.en?.value || null,
            imageUrl,
            age: calculateAge(birthDate),
            status: dateOfDeath ? 'deceased' : 'alive',
            dateOfDeath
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

module.exports = {
    calculateAge,
    getCommonsImageUrl,
    normalizeName,
    searchPeople,
    getLivingPerson
};
