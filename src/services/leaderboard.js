const {
    databaseDateOnly,
    isDeathInScoringPeriod,
    parseDatabaseDateTime,
    pointsForAge,
    rankPlayers
} = require('./gameRules');

function isTrue(value) {
    return value === true || value === 1 || value === '1';
}

function scorePrediction(prediction, seasonYear) {
    const deathDate = prediction.death_date
        ? databaseDateOnly(prediction.death_date)
        : null;
    const isValidHit = isTrue(prediction.is_dead) &&
        isDeathInScoringPeriod(
            deathDate,
            seasonYear,
            databaseDateOnly(prediction.deadline_date)
        );
    const age = Number(prediction.age);
    const basePoints = isValidHit ? pointsForAge(age) : 0;
    const captainMultiplier = isTrue(prediction.is_captain) ? 2 : 1;
    return {
        isValidHit,
        calculatedPoints: basePoints * captainMultiplier
    };
}

function makeLeaderboard(users, predictions, seasonYear, currentUserId) {
    const predictionsByUser = new Map();
    for (const prediction of predictions) {
        const userId = String(prediction.user_id);
        const userPredictions = predictionsByUser.get(userId) || [];
        userPredictions.push(prediction);
        predictionsByUser.set(userId, userPredictions);
    }

    const players = users.map(user => {
        const userPredictions = predictionsByUser.get(String(user.id)) || [];
        let totalScore = 0;
        let hitCount = 0;
        let exactAgeTotal = 0;
        let exactAgeCount = 0;
        let missingExactAge = false;
        let confirmedAt = null;
        const results = userPredictions.map(prediction => {
            if (prediction.confirmed_at) {
                const currentConfirmation = parseDatabaseDateTime(prediction.confirmed_at);
                const previousConfirmation = confirmedAt ? parseDatabaseDateTime(confirmedAt) : null;
                if (
                    Number.isFinite(currentConfirmation.getTime()) &&
                    (!previousConfirmation || currentConfirmation > previousConfirmation)
                ) confirmedAt = prediction.confirmed_at;
            }

            const { isValidHit, calculatedPoints } = scorePrediction(prediction, seasonYear);
            if (isValidHit) {
                totalScore += calculatedPoints;
                hitCount += 1;
                const exactAge = prediction.age_exact === null || prediction.age_exact === undefined
                    ? NaN
                    : Number(prediction.age_exact);
                if (Number.isFinite(exactAge)) {
                    exactAgeTotal += exactAge;
                    exactAgeCount += 1;
                } else missingExactAge = true;
            }
            return {
                ...prediction,
                is_dead: isTrue(prediction.is_dead),
                is_captain: isTrue(prediction.is_captain),
                calculated_points: calculatedPoints
            };
        });

        return {
            id: user.id,
            username: user.username,
            isCurrentUser: String(user.id) === String(currentUserId),
            total_score: totalScore,
            hitCount,
            averageExactAge: hitCount && !missingExactAge && exactAgeCount === hitCount
                ? exactAgeTotal / hitCount
                : null,
            confirmedAt,
            predictions: results
        };
    });

    return rankPlayers(players).map(({ id, confirmedAt, ...player }) => player);
}

module.exports = { makeLeaderboard, scorePrediction };
