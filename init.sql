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
);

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
);

CREATE TABLE IF NOT EXISTS people (
    id INT AUTO_INCREMENT PRIMARY KEY,
    wikidata_id VARCHAR(32) NOT NULL UNIQUE,
    canonical_name VARCHAR(255) NOT NULL,
    description VARCHAR(512) NULL,
    status ENUM('alive', 'deceased', 'unknown') DEFAULT 'unknown',
    date_of_death DATE NULL,
    last_verified_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS person_aliases (
    id INT AUTO_INCREMENT PRIMARY KEY,
    person_id INT NOT NULL,
    alias VARCHAR(255) NOT NULL,
    alias_normalized VARCHAR(255) NOT NULL,
    source ENUM('wikidata', 'user', 'admin') DEFAULT 'user',
    UNIQUE KEY uq_person_alias_normalized (person_id, alias_normalized),
    FOREIGN KEY (person_id) REFERENCES people(id) ON DELETE CASCADE
);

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
);

CREATE TABLE IF NOT EXISTS config (
    id INT AUTO_INCREMENT PRIMARY KEY,
    config_key VARCHAR(255) NOT NULL UNIQUE,
    config_value TEXT,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

-- Insert default deadline (will be set via the admin panel)
-- Default to end of 2025 if not set via admin panel
INSERT IGNORE INTO config (config_key, config_value) 
VALUES ('deadline_date', '2025-12-31T23:59:59');
