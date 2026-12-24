const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const wikidata = require('../src/services/wikidata');

const realFetch = global.fetch.bind(globalThis);

afterEach(() => {
    global.fetch = realFetch;
});

test('normalizes names for person aliases', () => {
    assert.equal(wikidata.normalizeName('  Lionel   Messi  '), 'lionel messi');
    assert.equal(wikidata.normalizeName('Ángel DI María'), 'angel di maria');
});

test('calculates age from a Wikidata birth date', () => {
    assert.equal(
        wikidata.calculateAge(`${new Date().getUTCFullYear() - 20}-01-01`),
        20
    );
    assert.equal(wikidata.calculateAge(null), null);
});

test('builds a safe Wikimedia file URL and handles missing photos', () => {
    assert.equal(
        wikidata.getCommonsImageUrl('File:Persona de prueba.jpg'),
        'https://commons.wikimedia.org/wiki/Special:FilePath/Persona%20de%20prueba.jpg?width=96'
    );
    assert.equal(wikidata.getCommonsImageUrl('  '), null);
    assert.equal(wikidata.getCommonsImageUrl(null), null);
});

test('searchPeople filters Wikidata results to living humans', async () => {
    global.fetch = async (input) => {
        const url = new URL(String(input));
        if (url.searchParams.get('action') === 'wbsearchentities') {
            return new Response(JSON.stringify({
                search: [
                    { id: 'Q100', label: 'Persona Viva' },
                    { id: 'Q200', label: 'Persona Fallecida' },
                    { id: 'Q300', label: 'Persona sin foto' }
                ]
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (url.searchParams.get('action') === 'wbgetentities') {
            return new Response(JSON.stringify({
                entities: {
                    Q100: {
                        descriptions: { es: { value: 'jugadora' } },
                        claims: {
                            P31: [{ mainsnak: { datavalue: { value: { id: 'Q5' } } } }],
                            P569: [
                                { rank: 'deprecated', mainsnak: { datavalue: { value: { time: '+1900-01-01T00:00:00Z' } } } },
                                { rank: 'normal', mainsnak: { datavalue: { value: { time: '+2000-01-01T00:00:00Z' } } } }
                            ],
                            P18: [
                                { rank: 'deprecated', mainsnak: { datavalue: { value: 'Imagen obsoleta.jpg' } } },
                                { rank: 'normal', mainsnak: { datavalue: { value: 'File:Persona de prueba.jpg' } } }
                            ]
                        }
                    },
                    Q200: {
                        labels: { es: { value: 'Persona Fallecida' } },
                        claims: {
                            P31: [{ mainsnak: { datavalue: { value: { id: 'Q5' } } } }],
                            P570: [
                                { rank: 'deprecated', mainsnak: { datavalue: { value: { time: '+2020-01-01T00:00:00Z' } } } },
                                { rank: 'normal', mainsnak: { datavalue: { value: { time: '+2021-01-01T00:00:00Z' } } } }
                            ]
                        }
                    },
                    Q300: {
                        claims: {
                            P31: [{ mainsnak: { datavalue: { value: { id: 'Q5' } } } }]
                        }
                    }
                }
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    const results = await wikidata.searchPeople('persona');
    assert.deepEqual(results, [
        {
            wikidataId: 'Q100',
            name: 'Persona Viva',
            description: 'jugadora',
            imageUrl: 'https://commons.wikimedia.org/wiki/Special:FilePath/Persona%20de%20prueba.jpg?width=96',
            age: new Date().getUTCFullYear() - 2000,
            status: 'alive',
            dateOfDeath: null
        },
        {
            wikidataId: 'Q300',
            name: 'Persona sin foto',
            description: null,
            imageUrl: null,
            age: null,
            status: 'alive',
            dateOfDeath: null
        }
    ]);

    const selectedPerson = await wikidata.getLivingPerson('Q100', 'Persona Viva');
    assert.equal(selectedPerson.name, 'Persona Viva');
    assert.equal(selectedPerson.age, new Date().getUTCFullYear() - 2000);
});

test('getPerson preserves Wikidata date precision for score verification', async () => {
    global.fetch = async () => new Response(JSON.stringify({
        entities: {
            Q500: {
                labels: { es: { value: 'Persona fallecida' } },
                claims: {
                    P31: [{ mainsnak: { datavalue: { value: { id: 'Q5' } } } }],
                    P569: [{
                        mainsnak: {
                            datavalue: {
                                value: { time: '+1960-05-10T00:00:00Z', precision: 11 }
                            }
                        }
                    }],
                    P570: [{
                        mainsnak: {
                            datavalue: {
                                value: { time: '+2026-03-15T00:00:00Z', precision: 11 }
                            }
                        }
                    }]
                }
            }
        }
    }), { status: 200, headers: { 'content-type': 'application/json' } });

    const person = await wikidata.getPerson('Q500');
    assert.equal(person.dateOfBirth, '1960-05-10');
    assert.equal(person.dateOfDeath, '2026-03-15');
    assert.equal(person.birthDatePrecision, 11);
    assert.equal(person.deathDatePrecision, 11);
});

test('exposes Wikidata rate limits with a retry delay', async () => {
    let requestCount = 0;
    global.fetch = async () => {
        requestCount += 1;
        return new Response('', {
            status: 429,
            headers: { 'retry-after': '4' }
        });
    };

    await assert.rejects(
        wikidata.searchPeople('messi'),
        error => error.code === 'WIKIDATA_RATE_LIMITED' && error.retryAfter === 4
    );
    await assert.rejects(
        wikidata.searchPeople('ronaldo'),
        error => error.code === 'WIKIDATA_RATE_LIMITED'
    );
    assert.equal(requestCount, 1);
});
