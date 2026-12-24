const { test } = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/services/gameRules');
const { scorePrediction } = require('../src/services/leaderboard');

test('global editing closes at midnight ART after January 20', () => {
    const season = rules.getGlobalSeason(2026);

    assert.equal(season.deadlineAt.toISOString(), '2026-01-21T03:00:00.000Z');
    assert.equal(
        rules.isEditingOpen(2026, season.deadlineAt, Date.parse('2026-01-21T02:59:59.999Z')),
        true
    );
    assert.equal(
        rules.isEditingOpen(2026, season.deadlineAt, Date.parse('2026-01-21T03:00:00.000Z')),
        false
    );
});

test('custom deadlines end at 23:59:59 ART on the selected date', () => {
    const deadline = rules.getCustomDeadline('2026-06-15');

    assert.equal(deadline.deadlineAt.toISOString(), '2026-06-16T03:00:00.000Z');
    assert.equal(rules.getCustomDeadline('2026-02-30'), null);
});

test('age tiers and captain multiplier determine exact points only for valid deaths', () => {
    const expected = new Map([
        [20, 100],
        [21, 70],
        [40, 70],
        [41, 40],
        [60, 40],
        [61, 20],
        [80, 20],
        [81, 10]
    ]);
    for (const [age, points] of expected) {
        assert.equal(rules.pointsForAge(age), points);
    }

    const prediction = {
        is_dead: true,
        is_captain: true,
        age: 40,
        deadline_date: '2026-01-20',
        death_date: '2026-01-21'
    };
    assert.deepEqual(scorePrediction(prediction, 2026), {
        isValidHit: true,
        calculatedPoints: 140
    });
    assert.equal(scorePrediction({ ...prediction, death_date: '2026-01-20' }, 2026).isValidHit, false);
    assert.equal(scorePrediction({ ...prediction, death_date: '2026-12-31' }, 2026).isValidHit, true);
    assert.equal(scorePrediction({ ...prediction, death_date: '2027-01-01' }, 2026).calculatedPoints, 0);
});

test('ranking applies score, hits, exact average age, then earliest confirmation', () => {
    const ranked = rules.rankPlayers([
        { username: 'fewer-hits', totalScore: 80, hitCount: 1, averageExactAge: 20, confirmedAt: '2026-01-21 12:00:00' },
        { username: 'later-confirmation', totalScore: 70, hitCount: 2, averageExactAge: 30, confirmedAt: '2026-01-21 12:00:00' },
        { username: 'older-average', totalScore: 70, hitCount: 2, averageExactAge: 40, confirmedAt: '2026-01-21 10:00:00' },
        { username: 'more-hits', totalScore: 70, hitCount: 3, averageExactAge: 60, confirmedAt: '2026-01-21 12:00:00' },
        { username: 'younger-average', totalScore: 70, hitCount: 2, averageExactAge: 30, confirmedAt: '2026-01-21 13:00:00' },
        { username: 'earlier-confirmation', totalScore: 70, hitCount: 2, averageExactAge: 30, confirmedAt: '2026-01-21 11:00:00' }
    ]);

    assert.deepEqual(ranked.map(player => player.username), [
        'fewer-hits',
        'more-hits',
        'earlier-confirmation',
        'later-confirmation',
        'younger-average',
        'older-average'
    ]);
});
