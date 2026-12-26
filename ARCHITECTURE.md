# Arquitectura de Necroprode

Actualizado: 26 de diciembre de 2026.

Este documento describe **lo que está implementado actualmente**. Las funciones planeadas se identifican como tales; las partidas y sesiones ya están implementadas, mientras que todavía no existe un proceso automático diario para registrar fallecimientos. Para el plan de evolución, ver [ROADMAP.md](./ROADMAP.md). Para configuración y despliegue, ver [DEPLOY.md](./DEPLOY.md).

## 1. Resumen

Necroprode es una aplicación web monolítica:

- **Frontend:** páginas HTML estáticas en `public/`, con JavaScript incluido en cada página, una hoja de estilos compartida y utilidades de Tailwind cargadas desde CDN.
- **Backend:** API HTTP con Express y Node.js.
- **Persistencia:** MySQL mediante `mysql2/promise` y un pool compartido por el proceso.
- **Autenticación:** JWT para las solicitudes de la aplicación; registro e inicio de sesión con contraseña y Google OAuth opcional.
- **Catálogo de personas:** búsquedas en Wikidata para seleccionar personas vivas y guardar una identidad canónica.
- **Ejecución local/contenerizada:** Docker Compose con un contenedor de aplicación y otro de MySQL.

```mermaid
flowchart LR
    U[Usuario en navegador]
    P[Páginas HTML en public/]
    E[Express / Node.js]
    R[Rutas y middleware]
    D[(MySQL 8)]
    W[Wikidata API]
    C[Wikimedia Commons]
    G[Google OAuth]
    T[Tailwind CDN]

    U --> P
    P -->|HTTP mismo origen| E
    E --> R
    R -->|mysql2 / pool| D
    R -->|búsqueda de personas| W
    P -->|imágenes| C
    P -->|estilos| T
    R <-->|OAuth opcional| G
```

El navegador normalmente se comunica con la API en el mismo origen. Las llamadas a Wikidata y Google las realiza el servidor; las imágenes de personas se descargan desde Wikimedia Commons directamente en el navegador.

## 2. Estructura del repositorio

| Ruta | Responsabilidad actual |
| --- | --- |
| [`src/server.js`](./src/server.js) | Crea Express, aplica middleware y cabeceras, monta rutas, inicializa la base y abre el puerto HTTP. |
| [`src/routes/auth.js`](./src/routes/auth.js) | Registro, login, perfil actual y endpoints del flujo Google OAuth. |
| [`src/routes/list.js`](./src/routes/list.js) | Listas del usuario, búsqueda de personas, deadline y leaderboard. |
| [`src/routes/admin.js`](./src/routes/admin.js) | Administración de usuarios/listas, puntuaciones y deadline global. |
| [`src/middleware/authMiddleware.js`](./src/middleware/authMiddleware.js) | Verifica JWT y restringe acciones administrativas por rol. |
| [`src/middleware/rateLimit.js`](./src/middleware/rateLimit.js) | Limitador por dirección IP en memoria para algunas rutas. |
| [`src/config/db.js`](./src/config/db.js) | Configura el pool MySQL y reintenta ciertos errores de conexión. |
| [`src/config/init-db.js`](./src/config/init-db.js) | Crea tablas que falten, aplica algunas alteraciones y asegura el administrador inicial. |
| [`src/config/google-oauth.js`](./src/config/google-oauth.js) | Construye y valida el flujo OAuth/OIDC de Google. |
| [`src/services/wikidata.js`](./src/services/wikidata.js) | Consulta y normaliza resultados de Wikidata, determina humanidad/estado y genera URLs de Commons. |
| [`public/`](./public/) | Páginas HTML estáticas, la hoja compartida [`styles.css`](./public/styles.css) y los assets del frontend. |
| [`test/`](./test/) | Pruebas con el runner integrado de Node (`node:test`). |
| [`init.sql`](./init.sql) | Esquema inicial que MySQL ejecuta al crear por primera vez el volumen. |
| [`docker-compose.yml`](./docker-compose.yml) | Servicios locales `app` y `db`, red, puertos, healthcheck y volumen persistente. |
| [`Dockerfile`](./Dockerfile) | Construcción en dos etapas de la imagen Node 22 Alpine. |

Las páginas no tienen un framework ni un proceso de compilación frontend: cada HTML contiene su propio JavaScript y hace `fetch` a la API. Las páginas comparten tokens y estilos base desde `public/styles.css`; Tailwind todavía se carga desde CDN.

## 3. Arranque y despliegue local

```mermaid
sequenceDiagram
    participant Compose as Docker Compose
    participant DB as MySQL
    participant App as Node / Express
    participant Browser as Navegador

    Compose->>DB: Inicia MySQL 8
    DB-->>Compose: Healthcheck saludable
    Compose->>App: Inicia contenedor app
    App->>App: Carga .env y valida JWT_SECRET
    App->>DB: Inicializa tablas y administrador
    DB-->>App: Inicialización completada
    App->>App: Escucha en PORT (3000 por defecto)
    Browser->>App: Solicita páginas estáticas y API
```

Detalles:

1. Compose espera a que MySQL pase su healthcheck antes de iniciar la aplicación.
2. La aplicación valida que `JWT_SECRET` exista, tenga al menos 32 bytes y no conserve el prefijo de reemplazo de ejemplo.
3. `src/config/init-db.js` se ejecuta antes de `app.listen`. Si la conexión inicial a MySQL falla, hay reintentos; si la inicialización falla definitivamente, el proceso termina.
4. En un volumen MySQL nuevo, `init.sql` crea el esquema inicial. El volumen `mysql-data` persiste los datos entre reinicios.
5. La app escucha en el puerto 3000 por defecto. En Compose, MySQL se publica solo en `127.0.0.1:3306`; la aplicación se publica en el puerto 3000 del host.

Las variables están enumeradas en [`.env.example`](./.env.example). Las credenciales reales se mantienen fuera del repositorio. La guía de despliegue está en [`DEPLOY.md`](./DEPLOY.md).

## 4. Solicitudes y autorización

```mermaid
flowchart TD
    B[Navegador] --> S[Express]
    S --> H[Cabeceras de seguridad]
    H --> C[CORS]
    C --> J[Parser JSON: límite 10 KB]
    J --> F[Archivos estáticos public/]
    J --> A["/api/auth"]
    J --> L["/api/list"]
    J --> M["/api/admin"]
    J --> P["/api/sessions"]
    A --> V[verifyToken cuando la ruta lo requiere]
    L --> V
    P --> V
    M --> VA[verifyAdmin]
    V --> RH[Handler de ruta]
    VA --> RH
    RH --> DB[(MySQL)]
    RH --> EXT[Servicios externos]
```

El orden concreto de middleware y rutas está definido en `src/server.js`. Las rutas protegidas reciben `Authorization: Bearer <JWT>`. El middleware verifica tokens HS256 y adjunta el usuario decodificado a `req.user`; los tokens de aplicación duran una hora. Las rutas administrativas requieren además `role === 'admin'`.

El frontend guarda `token`, `role`, `username` y `displayName` en `localStorage`. `username` se conserva como identificador de acceso; `displayName` es el nombre público editable. Si una API responde 401, las páginas protegidas limpian la sesión local y redirigen al login. La autorización real se vuelve a verificar en el servidor; ocultar una página o un botón en el frontend no concede permisos.

### Endpoints implementados

| Método | Ruta | Acceso | Uso |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | Público, limitado por IP | Crea cuenta con usuario, email único y contraseña hasheada con bcrypt. |
| `POST` | `/api/auth/login` | Público, limitado por IP | Valida credenciales y devuelve JWT. |
| `GET` | `/api/auth/me` | JWT | Devuelve identidad, email privado, nombre visible y puntaje del usuario autenticado. |
| `PUT` | `/api/auth/me` | JWT | Actualiza el nombre visible y el email privado del usuario autenticado. |
| `GET` | `/api/auth/google/status` | Público | Indica si Google OAuth está configurado. |
| `GET` | `/api/auth/google` | Público | Inicia el flujo de Google. |
| `GET` | `/api/auth/google/callback` | Callback de Google | Valida el resultado y crea una sesión de login breve. |
| `POST` | `/api/auth/google/session` | Cookie de login OAuth | Intercambia la cookie breve por el JWT de la aplicación. |
| `GET` | `/api/list` | JWT | Obtiene la lista actual del usuario. |
| `POST` | `/api/list` | JWT de usuario | Valida y reemplaza su lista, con un máximo de diez entradas. |
| `GET` | `/api/list/people/search?q=...` | JWT, limitado por IP | Busca personas vivas en Wikidata. |
| `GET` | `/api/list/deadline` | JWT | Lee la fecha límite global. |
| `GET` | `/api/list/leaderboard` | JWT, después del deadline | Devuelve posiciones y predicciones puntuadas. |
| `GET` / `POST` | `/api/sessions` | JWT de usuario | Lista partidas propias y públicas disponibles; cualquier usuario autenticado puede crear una partida y queda como participante. |
| `POST` | `/api/sessions/join` | JWT de usuario | Ingresa a una partida privada con su código de invitación. |
| `POST` | `/api/sessions/:id/join` | JWT de usuario | Ingresa a una partida pública. |
| `GET` | `/api/sessions/:id` | Miembro | Devuelve los datos de una partida; el código privado solo se muestra a su creador. |
| `GET` | `/api/sessions/:id/leaderboard` | Miembro, después del deadline | Devuelve la clasificación y las predicciones puntuadas de esa partida. |
| `GET` / `POST` | `/api/list?sessionId=:id` | Miembro | Lee o reemplaza la lista independiente del usuario en una partida. Sin `sessionId`, usa la lista general. |
| `GET` | `/api/admin/users` | Admin | Devuelve usuarios y sus entradas de lista. |
| `POST` | `/api/admin/score` | Admin | Actualiza estado de fallecimiento, edad y puntos de una entrada. |
| `GET` / `POST` | `/api/admin/deadline` | Admin | Lee o cambia la fecha límite global. |

El registro está limitado a 5 intentos por hora, el login a 10 por 15 minutos y la búsqueda de personas a 30 por minuto. Estos contadores residen en memoria del proceso.

## 5. Autenticación

### Contraseña

1. El registro exige usuario, email válido y contraseña no vacíos. Guarda el email para recuperación futura; Google almacena el email verificado que entrega OAuth.
2. Las contraseñas se preprocesan antes de aplicar bcrypt para no imponer límites de longitud y mantener compatibilidad con hashes anteriores.
3. bcrypt con factor de costo 12 guarda únicamente el hash.
4. El login compara la contraseña con bcrypt y firma un JWT HS256 de una hora con ID, username y rol.
5. El navegador envía el JWT en cada petición protegida.

### Google OAuth opcional

El flujo se implementa en `src/config/google-oauth.js` y `src/routes/auth.js`:

1. El servidor crea `state`, `nonce` y un verificador PKCE; firma el estado con HMAC.
2. Guarda los valores temporales en una cookie `HttpOnly`, `SameSite=Lax` y `Secure` cuando se usa HTTPS.
3. En el callback valida el estado, intercambia el código y verifica firma RS256, emisor, audiencia, expiración, nonce y email verificado.
4. Encuentra o crea el usuario Google. No vincula automáticamente una dirección de email que ya pertenezca a otra cuenta.
5. Emite una cookie de login de corta duración; el frontend la intercambia por el JWT normal de la app.

Google permanece deshabilitado cuando las tres variables `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` y `GOOGLE_CALLBACK_URL` están vacías. Si se configura una, deben configurarse las tres. El callback debe usar HTTPS salvo en localhost.

## 6. Modelo de datos

```mermaid
erDiagram
    USERS ||--o{ LISTS : predicts
    USERS ||--o{ SESSIONS : owns
    USERS ||--o{ SESSION_MEMBERS : joins
    SESSIONS ||--o{ SESSION_MEMBERS : includes
    SESSIONS ||--o{ LISTS : contains
    PEOPLE ||--o{ LISTS : identifies
    PEOPLE ||--o{ PERSON_ALIASES : has
    CONFIG {
        int id PK
        string config_key UK
        text config_value
        timestamp updated_at
    }
    USERS {
        int id PK
        string username UK
        string display_name
        string password_hash
        string email UK
        string google_id UK
        enum role
        int total_score
    }
    PEOPLE {
        int id PK
        string wikidata_id UK
        string canonical_name
        string description
        enum status
        date date_of_death
        timestamp last_verified_at
    }
    PERSON_ALIASES {
        int id PK
        int person_id FK
        string alias
        string alias_normalized
        enum source
    }
    LISTS {
        int id PK
        int user_id FK
        int person_id FK
        int session_id FK
        string name
        int age
        boolean is_dead
        int calculated_points
        int bonus_points
    }
    SESSIONS {
        int id PK
        int owner_id FK
        string name
        enum visibility
        string invite_code UK
    }
    SESSION_MEMBERS {
        int session_id PK, FK
        int user_id PK, FK
        timestamp joined_at
    }
```

- `users` representa cuentas de jugador y administradores; `total_score` contiene el total usado para ordenar el leaderboard.
- `username` identifica la cuenta y no cambia al editar el perfil. `display_name` es opcional, puede repetirse y se muestra públicamente; si falta, se usa `username` como fallback. El email se guarda para recuperación futura y no se publica en el leaderboard; cuentas existentes pueden no tenerlo.
- `people` identifica a una persona mediante su ID Wikidata, nombre canónico y estado. `status` puede ser `alive`, `deceased` o `unknown`.
- `person_aliases` conserva variantes normalizadas para resolver nombres equivalentes.
- `lists` contiene las predicciones actuales de cada usuario. `session_id` nulo identifica la lista general; un valor identifica una lista propia de partida. `is_captain`, `deadline_at`, `confirmed_at`, `death_date` y `age_exact` respaldan las reglas de puntuación. El vínculo con `people` puede ser nulo para compatibilidad con datos anteriores.
- `sessions` registra partidas públicas o privadas, el modo inmutable (`mirror` o `custom`), la temporada y su cierre. Las privadas tienen un código aleatorio que solo puede consultar la persona creadora.
- `session_members` controla el acceso y conserva como retirado a quien deja una partida después del cierre.
- `age`, `is_dead` y `calculated_points` se guardan en cada predicción; `bonus_points` queda solo por compatibilidad y no se suma al puntaje.
- `config` permanece por compatibilidad con instalaciones anteriores; la aplicación ya no la consulta para calcular cierres.

Todos los cierres se calculan con `America/Argentina/Buenos_Aires`. Mi Lista abre del 1 al 20 de enero y el puntaje anual corre desde el 21 de enero hasta el 31 de diciembre. Las partidas espejo heredan el cierre global; las partidas de lista propia definen su fecha de cierre al crearse.

No hay eventos de fallecimiento, historial de listas ni ejecución de trabajos programados. La lista del usuario se reemplaza al guardarla; no se conserva un historial de versiones.

## 7. Flujos principales del producto

### Guardar una lista de personas

```mermaid
sequenceDiagram
    participant UI as dashboard.html
    participant API as GET/POST /api/list
    participant WD as Wikidata service
    participant DB as MySQL

    UI->>API: GET /people/search?q=...
    API->>WD: wbsearchentities
    WD-->>API: IDs candidatos
    API->>WD: wbgetentities en lote
    WD-->>API: labels, claims, imágenes
    API-->>UI: humanos vivos con nombre e ID canónico
    UI->>API: POST /api/list con nombres e IDs
    API->>WD: Revalida cada identidad y que no tenga P570
    WD-->>API: Datos actuales de cada persona
    API->>DB: Guarda/actualiza people y aliases
    API->>DB: Transacción: reemplaza entradas de lists
    DB-->>API: Commit
    API-->>UI: Lista guardada
```

La búsqueda usa `P31` para identificar humanos, `P570` para excluir fallecidos y `P569` para calcular la edad mostrada. La propiedad `P18` se convierte en una URL de Wikimedia Commons. Si no existe una etiqueta en los detalles, el backend usa el resultado de búsqueda como fallback.

La UI mantiene sugerencias recientes en memoria por cinco minutos, hasta cien personas, compartidas entre sus diez campos. A la vez consulta al backend y sustituye los resultados locales por la respuesta reciente. El backend también guarda resultados de búsquedas exactas durante cinco minutos. Una búsqueda fallida puede conservar y mostrar sugerencias recientes, pero el servidor revalida las identidades al guardar.

La validación de duplicados se realiza en el cliente y en el servidor: por nombre normalizado, por ID Wikidata y, después de resolver alias, por ID canónico de persona. El servidor rechaza una lista con más de diez entradas y rechaza identidades repetidas.

### Administración de puntuaciones y leaderboard

El panel admin actualiza manualmente si una entrada falleció, la edad al morir y los puntos extra. La puntuación base se calcula por rangos:

| Edad al morir | Puntos base |
| --- | ---: |
| 0–20 | 100 |
| 21–40 | 70 |
| 41–60 | 40 |
| 61–80 | 20 |
| 81 o más | 10 |

Los puntos extra se limitan a 0–20. El backend actualiza la entrada, suma los puntos de las listas del usuario y guarda el total en `users.total_score` dentro de una transacción. El leaderboard queda disponible después de la fecha límite global.

**El registro automático diario de fallecimientos todavía no está implementado.** Actualmente el cambio de estado y la asignación de edad/puntaje pasan por el panel admin. La integración automática está detallada en [ROADMAP.md](./ROADMAP.md).

## 8. Integraciones, cachés y límites

### Wikidata y Wikimedia Commons

- El backend usa `wbsearchentities` para encontrar candidatos y `wbgetentities` para cargar sus detalles en lote.
- La consulta de búsqueda limita los resultados a ocho personas y a humanos vivos.
- El servicio del servidor cachea consultas exactas durante cinco minutos.
- El navegador mantiene una caché pequeña de sugerencias recientes para dar respuesta inmediata mientras consulta al servidor.
- El backend tiene timeout de ocho segundos y respeta `Retry-After` cuando Wikidata devuelve 429.
- El rate limit local de búsqueda responde con un límite por IP.
- Las imágenes se sirven desde Commons y sus hosts de imágenes permitidos por la CSP.

Las cachés y los contadores de rate limit están en memoria: se pierden al reiniciar y no se comparten entre varias instancias.

### Google y Tailwind

- Google OAuth es opcional y depende de credenciales configuradas por el operador.
- Tailwind se descarga desde `https://cdn.tailwindcss.com`; no hay bundle CSS local ni compilación de estilos.
- Las páginas cargan imágenes de Commons directamente desde el navegador.

## 9. Seguridad y configuración HTTP

`src/server.js` aplica cabeceras como `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy` y Content Security Policy. En producción también agrega HSTS. La CSP permite los scripts inline/eval usados por las páginas actuales y el CDN de Tailwind; el uso de inline scripts condiciona endurecer esa política sin modificar el frontend.

Otros controles actuales:

- `express.json` limita los cuerpos a 10 KB.
- CORS permite solicitudes sin `Origin` y los orígenes explícitos de `CORS_ALLOWED_ORIGINS`; por defecto no habilita otros orígenes de navegador.
- Las rutas usan consultas SQL parametrizadas para valores recibidos.
- La app no expone el usuario/contraseña de base de datos al navegador.
- El JWT de la aplicación se almacena en `localStorage`, no en una cookie HttpOnly.
- El rate limiter usa memoria local y no es compartido entre procesos.

Variables principales:

| Variable | Consumidor | Uso |
| --- | --- | --- |
| `JWT_SECRET` | App | Firma JWT; requerida, privada y de al menos 32 bytes. |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | App | Conexión al pool MySQL. `DB_PORT` tiene default 3306. |
| `DB_ROOT_PASSWORD` | MySQL en Compose | Contraseña root del contenedor de base de datos. |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | App | Crea el administrador inicial; contraseña de 12–72 bytes. |
| `America/Argentina/Buenos_Aires` | App | Zona horaria fija para temporadas, cierres y fechas límite. |
| `CORS_ALLOWED_ORIGINS` | App | Lista separada por comas de orígenes habilitados. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | App | Habilitan Google OAuth cuando están las tres. |
| `PORT` | App | Puerto HTTP; default 3000. |

## 10. Base de datos y evolución del esquema

El esquema está definido tanto en `init.sql` como parcialmente en `src/config/init-db.js`. El SQL de inicialización de MySQL solo se ejecuta al inicializar un volumen vacío; `init-db.js` también se ejecuta en cada arranque y usa `CREATE TABLE IF NOT EXISTS` junto con algunas instrucciones `ALTER TABLE`.

Esto permite bootstrap y compatibilidad con ciertas bases existentes, pero **no es todavía un sistema formal de migraciones versionadas**. Para cambios de esquema importantes se debe planificar la actualización, compatibilidad hacia atrás y recuperación antes del despliegue. La fase de escalabilidad del [roadmap](./ROADMAP.md) contempla migraciones explícitas.

## 11. Pruebas

Las pruebas se ejecutan con:

```bash
npm test
```

El proyecto usa `node:test` y `node:assert`. Hay cobertura para reintentos del pool, rutas de Google OAuth, expiración de JWT, rechazo de predicciones duplicadas y normalización/consulta de Wikidata. Las llamadas externas y acceso a la base suelen sustituirse por mocks en las pruebas.

No hay actualmente un framework de pruebas de navegador ni pruebas end-to-end de UI. Los criterios de la interfaz y la ejecución diaria automática aparecen en el roadmap y requieren pruebas adicionales cuando se implementen.

## 12. Límites actuales y dirección futura

La arquitectura actual es adecuada para una aplicación pequeña y un despliegue de una sola instancia, con responsabilidades aún concentradas en rutas y JavaScript inline. Antes de escalar horizontalmente o sumar procesos programados, considerar:

1. Migraciones formales de MySQL.
2. Observabilidad y endpoints de salud/readiness.
3. Un ejecutor de trabajos programados que evite ejecuciones simultáneas y permita reintentos/auditoría.
4. Caché y rate limiting compartidos si se ejecutan varias instancias.
5. Separar servicios y acceso a datos a medida que crezcan las reglas de negocio.
6. Modelo de sesiones para listas, deadlines y leaderboards independientes.
7. Registro automático, diario e idempotente de fallecimientos con fuente y mecanismo de corrección.
8. Frontend con componentes reutilizables, assets compilados y pruebas de navegador; `public/styles.css` es el primer nivel compartido de estilos, pero el JavaScript sigue inline por página.

Estas son evoluciones planeadas, no capacidades que el sistema ya ofrezca.
