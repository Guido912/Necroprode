# Necroprode

**Necroprode** is a dark, minimalist death prediction game where users create lists of celebrities they predict might pass away within a given timeframe.

## Features
- **User Authentication**: Secure registration with a required private email, password login, and optional Google sign-in and registration.
- **List Management**: Create and edit a list of up to 10 names.
- **Partidas**: Create public games or private games with invitation codes, keep predictions separate, and compare match standings with the global leaderboard.
- **Deadlines**: Lists lock automatically after the global configured deadline, which also applies to partidas.
- **Admin Panel**: Manage users and assign ages to deceased celebrities to calculate scores.
- **Scoring System**: Automatic point calculation based on age at death (younger = more points).
- **Dark Mode UI**: Sleek, modern interface using Tailwind CSS.
- **Dockerized**: Fully containerized application with MySQL database.

## Quick Start
1. Clone the repository.
2. Copy `.env.example` to `.env` and replace all `REPLACE_...` values with unique credentials.
3. Run `docker-compose up --build`.
4. Access the app at `http://localhost:3000`.

### Google Sign-In (optional)

Create a Google OAuth 2.0 Web application client and add this exact callback URL to its authorized redirect URIs:

```text
http://localhost:3000/api/auth/google/callback
```

Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_CALLBACK_URL` in `.env`. For production, use the public HTTPS callback URL, for example `https://your-domain/api/auth/google/callback`. Leave these values empty to keep password login only.

### Recuperación de contraseña (opcional)

Los usuarios pueden cambiar su contraseña desde el perfil ingresando la contraseña actual. Para que el enlace de "¿Olvidaste tu contraseña?" pueda enviarse por email, configurá SMTP:

```text
PUBLIC_APP_URL=https://tu-dominio.com
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=usuario
SMTP_PASS=contraseña
SMTP_FROM=no-reply@tu-dominio.com
```

Cada enlace vence a los 30 minutos y solo puede utilizarse una vez. Sin SMTP configurado, la aplicación no revela si existe la cuenta y registra una advertencia en el servidor.

### Admin User

The initial admin account is created from `ADMIN_USERNAME` and `ADMIN_PASSWORD`. There are no default admin credentials.

Never commit `.env`. If a secret has already been published, rotate it at its source; removing the file does not remove it from Git history or existing clones.

See [DEPLOY.md](./DEPLOY.md) for detailed deployment instructions
