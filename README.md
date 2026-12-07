# MediBook — Single-Clinic Appointment System

MediBook is a full-stack clinic appointment scheduling system operating in `Asia/Kolkata` with fixed 30-minute in-person slots.

## Architecture

- **`apps/web`**: React 19, TypeScript, Vite, Tailwind CSS, React Router, TanStack Query (`vercel.json` configured for SPA routing and `/api/v1/*` proxy)
- **`apps/api`**: Node.js 22 LTS, TypeScript, Express, Zod validation, `pg` (PostgreSQL with UTC sessions)
- **`apps/api/src/workers/emailWorker.ts`**: Separate email outbox worker process with lease recovery and exponential backoff
- **`db/migrations`**: Versioned SQL migrations (`001_initial_schema.sql`)
- **`db/seed`**: Repeatable development fixtures (`fixtures.json`)
- **`compose.yaml`**: Local PostgreSQL `16-alpine` and Mailpit `v1.21`

## Local Setup

1. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm ci
   ```
3. Start PostgreSQL and Mailpit:
   ```bash
   docker compose up -d
   ```
4. Run database migrations and development seed:
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
5. Start the API, email worker, and web frontend together:
   ```bash
   npm run dev
   ```
   - Web app: `http://localhost:5173`
   - API: `http://localhost:4000/api/v1`
   - Mailpit UI: `http://localhost:8025`

## Accessing All Three Roles (Development Only)

Development seed fixtures (`npm run db:seed` — disabled when `NODE_ENV=production`) are stored in `db/seed/fixtures.json`:

- **Admin**: `admin@medibook.local` (password configured in `db/seed/fixtures.json`)
- **Doctors**: `dr.mehta@medibook.local`, `dr.iyer@medibook.local` (passwords configured in `db/seed/fixtures.json`)
- **Patient**: Register via `/register`

### Provisioning a Production Database & First Admin

```bash
npm run db:migrate
npm run db:specialties
npm run admin:create -- --email admin@clinic.example --password "StrongPasswordHere123!" --name "Clinic Admin"
```

## Mailpit Verification

1. Book, reschedule, or cancel an appointment as a patient, or invite a doctor as an admin.
2. Open Mailpit at `http://localhost:8025` to inspect the delivered email (confirmation, reschedule, cancellation, or doctor invitation link).

## Quality & Build Commands

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

## Environment Variables

See `.env.example` for all required variables (`DATABASE_URL`, `JWT_ACCESS_SECRET`, `REFRESH_TOKEN_SECRET`, `APP_ORIGIN`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, `COOKIE_SECURE`). Production secrets must be injected by the hosting platform and never placed in `apps/web` build-time variables.

## Vercel Full-Stack Deployment (From Git)

Root `vercel.json` + `api/index.mjs` + `api/cron.mjs` configure both the React SPA (`apps/web/dist`) and Express API (`apps/api`) in one Vercel project:

1. Push the repository to GitHub/GitLab/Bitbucket (`.gitignore` excludes `.env*`, private keys, SSH keys, and `node_modules/`).
2. Import the repository into Vercel with **Root Directory** set to `./`.
3. Configure **Server Environment Variables** in Vercel Project Settings (never commit real secrets or put them in frontend vars):
   - `NODE_ENV=production`
   - `COOKIE_SECURE=true`
   - `DATABASE_URL` or `POSTGRES_URL` (PostgreSQL / Neon Postgres connection string, with TLS enabled)
   - `JWT_ACCESS_SECRET` and `REFRESH_TOKEN_SECRET` (two distinct random 32+ char strings)
   - `CRON_SECRET` (random 16+ char string so Vercel Cron can call `/api/cron`)
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
   - `APP_ORIGIN` / `API_BASE_URL` (optional if using Vercel default domain; required when using a custom domain)
4. Run database migrations, clinic specialties bootstrap, and first admin creation once against the production database:
   ```bash
   npm run db:migrate
   npm run db:specialties
   npm run admin:create -- --email admin@yourclinic.example --password "StrongPasswordHere123!" --name "Clinic Admin"
   ```
5. Click **Deploy** in Vercel. Confirmation emails drain immediately via `@vercel/functions` `waitUntil`, and the daily Vercel Cron refreshes rolling doctor slots and retries failed emails.

## Release Order & Rollback (Container / Split Hosting)

1. **Migrate database once** before starting the new API and worker containers:
   ```bash
   npm run db:migrate
   ```
   Migrations are additive/backward-compatible with the previous app version during rolling deploys.
2. **Deploy API & Email Worker** (`apps/api/Dockerfile`, running a second worker process with `node apps/api/dist/workers/emailWorker.js`).
3. **Deploy Web Frontend** (`apps/web` to Vercel with `apps/web/vercel.json` pointing `/api/v1/:path*` to the production API origin).
4. **Rollback path**: Redeploy the previous API/worker image and previous Vercel deployment; additive schema changes remain compatible with the prior version.

## Post-Deploy Smoke Checks

1. `GET /api/v1/health/live` returns `200 { "status": "ok" }`.
2. `GET /api/v1/health/ready` returns `200 { "status": "ready", "schemaVersion": "001_initial_schema.sql" }`.
3. Visit the deployed web URL, verify doctor directory loads via `/api/v1/doctors`, sign in, and confirm `/api/v1/auth/refresh` succeeds with `HttpOnly` cookie over HTTPS.
