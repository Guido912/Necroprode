const db = require('./db');
const bcrypt = require('bcrypt');

const LEGACY_ADMIN_HASH = '$2b$10$xXAEOZaExVioqdcgmrUqdOpo6LAy2TNssh8UHykv.AqEG1M3IbCES';

async function ensureAdminAccount() {
    const [admins] = await db.query("SELECT id, password_hash FROM users WHERE role = 'admin'");
    const legacyAdmin = admins.find(admin => admin.password_hash === LEGACY_ADMIN_HASH);
    const username = process.env.ADMIN_USERNAME;
    const password = process.env.ADMIN_PASSWORD;

    if (legacyAdmin && (!username || !password)) {
        throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD to replace the insecure default admin credentials');
    }

    if (!admins.length && (!username || !password)) {
        throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD to create the initial admin account');
    }

    if (username || password) {
        if (
            typeof username !== 'string' ||
            !username.trim() ||
            username.length > 255 ||
            typeof password !== 'string' ||
            Buffer.byteLength(password, 'utf8') < 12 ||
            Buffer.byteLength(password, 'utf8') > 72 ||
            /^replace_/i.test(password)
        ) {
            throw new Error('ADMIN_USERNAME or ADMIN_PASSWORD is invalid');
        }
    }

    if (legacyAdmin) {
        const hash = await bcrypt.hash(password, 12);
        await db.query('UPDATE users SET username = ?, password_hash = ? WHERE id = ?', [
            username.trim(),
            hash,
            legacyAdmin.id
        ]);
    } else if (!admins.length) {
        const hash = await bcrypt.hash(password, 12);
        await db.query(
            "INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')",
            [username.trim(), hash]
        );
    }
}

/**
 * Initialize database tables if they don't exist
 * This ensures tables are created even if init.sql wasn't executed
 * Safe to run multiple times - uses IF NOT EXISTS
 */
async function initializeDatabase(retries = 5, delay = 2000) {
    for (let i = 0; i < retries; i++) {
        try {
            console.log('Verificando estructura de la base de datos...');

            // Create users table
            await db.query(`
                CREATE TABLE IF NOT EXISTS users (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    username VARCHAR(255) NOT NULL UNIQUE,
                    display_name VARCHAR(50) NULL,
                    password_hash VARCHAR(255) NOT NULL,
                    email VARCHAR(255) NULL UNIQUE,
                    google_id VARCHAR(255) NULL UNIQUE,
                    role ENUM('admin', 'user') DEFAULT 'user',
                    total_score INT DEFAULT 0,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            `);

            const [emailColumn] = await db.query("SHOW COLUMNS FROM users LIKE 'email'");
            if (!emailColumn.length) {
                await db.query('ALTER TABLE users ADD COLUMN email VARCHAR(255) NULL UNIQUE');
            }
            const [googleIdColumn] = await db.query("SHOW COLUMNS FROM users LIKE 'google_id'");
            if (!googleIdColumn.length) {
                await db.query('ALTER TABLE users ADD COLUMN google_id VARCHAR(255) NULL UNIQUE');
            }
            const [displayNameColumn] = await db.query("SHOW COLUMNS FROM users LIKE 'display_name'");
            if (!displayNameColumn.length) {
                await db.query('ALTER TABLE users ADD COLUMN display_name VARCHAR(50) NULL');
            }

            await db.query(`
                CREATE TABLE IF NOT EXISTS password_reset_tokens (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    user_id INT NOT NULL,
                    token_hash CHAR(64) NOT NULL UNIQUE,
                    expires_at DATETIME NOT NULL,
                    used_at DATETIME NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    INDEX idx_password_reset_user (user_id),
                    INDEX idx_password_reset_expiry (expires_at)
                )
            `);

            await db.query(`
                CREATE TABLE IF NOT EXISTS people (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    wikidata_id VARCHAR(32) NOT NULL UNIQUE,
                    canonical_name VARCHAR(255) NOT NULL,
                    description VARCHAR(512) NULL,
                    status ENUM('alive', 'deceased', 'unknown') DEFAULT 'unknown',
                    date_of_death DATE NULL,
                    last_verified_at TIMESTAMP NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            `);

            // Create lists table
            await db.query(`
                CREATE TABLE IF NOT EXISTS lists (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    user_id INT NOT NULL,
                    name VARCHAR(255) NOT NULL,
                    person_id INT DEFAULT NULL,
                    age INT DEFAULT NULL,
                    is_dead BOOLEAN DEFAULT FALSE,
                    calculated_points INT DEFAULT 0,
                    bonus_points INT DEFAULT 0,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                    FOREIGN KEY (person_id) REFERENCES people(id)
                )
            `);

            await db.query(`
                CREATE TABLE IF NOT EXISTS person_aliases (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    person_id INT NOT NULL,
                    alias VARCHAR(255) NOT NULL,
                    alias_normalized VARCHAR(255) NOT NULL,
                    source ENUM('wikidata', 'user', 'admin') DEFAULT 'user',
                    UNIQUE KEY uq_person_alias_normalized (person_id, alias_normalized),
                    FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
                )
            `);

            // Agregar columna bonus_points si no existe (para bases de datos existentes)
            try {
                await db.query(`ALTER TABLE lists ADD COLUMN bonus_points INT DEFAULT 0`);
                console.log('✅ Columna bonus_points agregada');
            } catch (e) {
                // La columna ya existe, ignorar error
            }

            try {
                await db.query('ALTER TABLE lists ADD COLUMN person_id INT DEFAULT NULL');
            } catch (e) {
                // La columna ya existe
            }
            try {
                await db.query('ALTER TABLE lists ADD CONSTRAINT fk_lists_person FOREIGN KEY (person_id) REFERENCES people(id)');
            } catch (e) {
                // La clave ya existe
            }

            // Create config table
            await db.query(`
                CREATE TABLE IF NOT EXISTS config (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    config_key VARCHAR(255) NOT NULL UNIQUE,
                    config_value TEXT,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                )
            `);

            // Insert default deadline if it doesn't exist
            await db.query(`
                INSERT IGNORE INTO config (config_key, config_value) 
                VALUES ('deadline_date', ?)
            `, [process.env.DEADLINE_DATE || '2025-12-31T23:59:59']);

            await ensureAdminAccount();

            console.log('✅ Base de datos inicializada correctamente');
            return;
        } catch (error) {
            if (error.code === 'ECONNREFUSED' || error.code === 'ETIMEDOUT') {
                // Database not ready yet, retry
                if (i < retries - 1) {
                    console.log(`⏳ Base de datos no disponible, reintentando en ${delay/1000}s... (${i + 1}/${retries})`);
                    await new Promise(resolve => setTimeout(resolve, delay));
                    continue;
                }
            }
            console.error('❌ Error al inicializar la base de datos:', error.message);
            
            // Provide helpful error message on connection refused
            if (error.code === 'ECONNREFUSED' && i === retries - 1) {
                console.error('');
                console.error('🔍 DIAGNÓSTICO:');
                console.error('   El error ECONNREFUSED significa que no se puede conectar al host de la base de datos.');
                console.error('   Verifica que:');
                console.error('   1. DB_HOST tenga el hostname correcto del servicio MySQL (NO "localhost")');
                console.error('   2. El servicio MySQL esté corriendo en Railway');
                console.error('   3. Las variables DB_USER, DB_PASSWORD, DB_NAME estén correctas');
                console.error('');
            }
            
            // On last retry, throw error to prevent server from starting
            if (i === retries - 1) {
                throw new Error(`No se pudo conectar a la base de datos después de ${retries} intentos`);
            }
        }
    }
}

module.exports = initializeDatabase;

