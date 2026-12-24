const express = require('express');
const cors = require('cors');
require('dotenv').config();

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret || Buffer.byteLength(jwtSecret) < 32 || /^replace_/i.test(jwtSecret)) {
    throw new Error('JWT_SECRET must be a private random value of at least 32 bytes');
}

const app = express();
const PORT = process.env.PORT || 3000;
const allowedOrigins = new Set(
    (process.env.CORS_ALLOWED_ORIGINS || '')
        .split(',')
        .map(origin => origin.trim())
        .filter(Boolean)
);

const authRoutes = require('./routes/auth');
const listRoutes = require('./routes/list');
const adminRoutes = require('./routes/admin');
const sessionRoutes = require('./routes/sessions');
const initializeDatabase = require('./config/init-db');

app.disable('x-powered-by');
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.tailwindcss.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://commons.wikimedia.org https://upload.wikimedia.org https://thumb.wikimedia.org; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    );
    if (process.env.NODE_ENV === 'production') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    next();
});
app.use(cors({
    origin(origin, callback) {
        callback(null, !origin || allowedOrigins.has(origin));
    }
}));
app.use(express.json({ limit: '10kb' }));
app.use(express.static('public'));

app.use('/api/auth', authRoutes);
app.use('/api/list', listRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/sessions', sessionRoutes);

app.get('/', (req, res) => {
    res.sendFile(__dirname + '/public/index.html');
});

// Initialize database and start server
async function startServer() {
    try {
        // Initialize database tables (safe to run multiple times)
        await initializeDatabase();
        
        app.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`);
        });
    } catch (error) {
        console.error('Error starting server:', error);
        process.exit(1);
    }
}

startServer();
