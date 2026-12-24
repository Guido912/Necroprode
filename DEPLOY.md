# Deployment Guide

This project is designed to be deployed using Docker and Docker Compose.

## Prerequisites
- Docker Engine
- Docker Compose

## Configuration
1. Copy `.env.example` to `.env`.
2. Replace every `REPLACE_...` value with a unique secret. Generate `JWT_SECRET` with at least 32 random bytes, and use an admin password of 12–72 bytes.
3. Keep `.env` private; never commit or publish it.
4. Update the variables as needed:
    ```env
    DB_ROOT_PASSWORD=a_unique_random_root_password
    DB_USER=necro_user
    DB_PASSWORD=a_different_unique_database_password
    DB_NAME=necroprode
    JWT_SECRET=a_private_random_secret_of_at_least_32_bytes
    ADMIN_USERNAME=your_admin_username
    ADMIN_PASSWORD=a_private_password_of_12_to_72_bytes
    GOOGLE_CLIENT_ID=
    GOOGLE_CLIENT_SECRET=
    GOOGLE_CALLBACK_URL=
    ```

Google sign-in and registration are optional. Create a Google OAuth 2.0 Web application client, register the exact callback URL as an authorized redirect URI, and set all three `GOOGLE_...` variables. Use HTTPS in production; leave the values empty to disable Google sign-in and registration.

## Development
To start the application in development mode:

```bash
docker-compose up --build
```

The application will be available at `http://localhost:3000`.
The database port is bound to `127.0.0.1` and is not exposed to the public network.
Cross-origin browser access is disabled by default; set `CORS_ALLOWED_ORIGINS` to a comma-separated list only if a separate trusted frontend needs it.
The Compose app enables MySQL public-key retrieval for its private container network. Do not enable `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` when connecting to an untrusted or public database; use TLS there instead.
Season and match deadlines use `America/Argentina/Buenos_Aires`; the global January 20 cutoff is fixed and is not configured through an environment variable.

## Database Persistence
Database data is stored in the `mysql-data` Docker volume. This ensures data persists even if the containers are removed.

## Database Initialization
**Las tablas y el usuario admin se crean automáticamente** cuando la aplicación inicia. El sistema incluye:

1. **Script de inicialización automática**: La aplicación verifica y crea todas las tablas necesarias (`users`, `lists`, `config`) al iniciar, incluso si el `init.sql` no se ejecutó.

2. **Doble protección**:
   - `init.sql`: Se ejecuta cuando MySQL se inicia por primera vez (base de datos vacía)
   - `src/config/init-db.js`: Se ejecuta cada vez que la aplicación inicia, asegurando que las tablas y el usuario admin existan

3. **Usuario admin inicial**: Se crea con `ADMIN_USERNAME` y `ADMIN_PASSWORD` desde `.env`. No hay credenciales predeterminadas.

4. **Seguro para producción**: El script usa `CREATE TABLE IF NOT EXISTS` e `INSERT IGNORE`, por lo que es seguro ejecutarlo múltiples veces sin afectar datos existentes.

## Cloud Deployment
Para despliegue en la nube (AWS, Azure, GCP, DigitalOcean, etc.):

1. **Primera vez**: Las tablas se crearán automáticamente cuando la aplicación inicie
2. **Reinicios**: Las tablas existentes no se modificarán, solo se verificarán
3. **Migraciones**: Si necesitas agregar nuevas tablas en el futuro, actualiza `src/config/init-db.js`

### Pasos para deploy:
```bash
# 1. Configurar variables de entorno en tu plataforma
# 2. Construir y desplegar con docker-compose o tu servicio de contenedores
docker-compose up -d --build
```

**Nota**: La aplicación exige configurar `ADMIN_USERNAME` y `ADMIN_PASSWORD` antes de iniciar por primera vez.

Si alguna credencial ya fue publicada, revócala y reemplázala en el servicio correspondiente. Quitar `.env` del repositorio no elimina copias de su historial ni de clones existentes.

## Troubleshooting
- **Database Connection Error**: Ensure the `db` service is healthy before the `app` tries to connect. The app is configured to wait/retry, but initial startup might take a few seconds for MySQL to initialize.
- **Missing Tables**: Si las tablas no existen, la aplicación las creará automáticamente al iniciar. Revisa los logs para confirmar la inicialización.
