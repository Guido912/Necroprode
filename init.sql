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
    date_of_birth DATE NULL,
    description VARCHAR(512) NULL,
    status ENUM('alive', 'deceased', 'unknown') DEFAULT 'unknown',
    date_of_death DATE NULL,
    last_verified_at TIMESTAMP NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    owner_id INT NOT NULL,
    name VARCHAR(80) NOT NULL,
    visibility ENUM('public', 'private') NOT NULL,
    list_mode ENUM('mirror', 'custom') NOT NULL,
    season_year SMALLINT NOT NULL,
    deadline_date DATE NOT NULL,
    deadline_at DATETIME(3) NOT NULL,
    invite_code CHAR(12) NULL UNIQUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS session_members (
    session_id INT NOT NULL,
    user_id INT NOT NULL,
    joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    status ENUM('active', 'retired') NOT NULL DEFAULT 'active',
    left_at DATETIME(3) NULL,
    PRIMARY KEY (session_id, user_id),
    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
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
    session_id INT NULL,
    season_year SMALLINT NOT NULL,
    deadline_date DATE NOT NULL,
    deadline_at DATETIME(3) NOT NULL,
    confirmed_at DATETIME(3) NOT NULL,
    is_captain BOOLEAN NOT NULL DEFAULT FALSE,
    death_date DATE NULL,
    age_exact DECIMAL(10, 8) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (person_id) REFERENCES people(id),
    CONSTRAINT fk_lists_session FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
    INDEX idx_lists_session_user (session_id, user_id),
    INDEX idx_lists_season_user (session_id, season_year, user_id)
);

CREATE TABLE IF NOT EXISTS config (
    id INT AUTO_INCREMENT PRIMARY KEY,
    config_key VARCHAR(255) NOT NULL UNIQUE,
    config_value TEXT,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
