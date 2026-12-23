const MAX_TRACKED_ADDRESSES = 10000;
const CLEANUP_INTERVAL_MS = 60000;

function rateLimit({ windowMs, max }) {
    const buckets = new Map();
    let nextCleanupAt = 0;

    return (req, res, next) => {
        const now = Date.now();
        if (now >= nextCleanupAt) {
            for (const [address, bucket] of buckets) {
                if (now >= bucket.resetAt) {
                    buckets.delete(address);
                }
            }
            nextCleanupAt = now + CLEANUP_INTERVAL_MS;
        }

        const address = req.ip || req.socket.remoteAddress || 'unknown';
        let bucket = buckets.get(address);
        if (!bucket || now >= bucket.resetAt) {
            if (!bucket && buckets.size >= MAX_TRACKED_ADDRESSES) {
                return res.status(429).json({ message: 'Too many requests. Try again later.' });
            }
            bucket = { count: 0, resetAt: now + windowMs };
            buckets.set(address, bucket);
        }

        bucket.count += 1;
        if (bucket.count > max) {
            res.setHeader('Retry-After', Math.ceil((bucket.resetAt - now) / 1000));
            return res.status(429).json({ message: 'Too many requests. Try again later.' });
        }

        next();
    };
}

module.exports = rateLimit;
