# JalSetu

WhatsApp-native booking and operations system for water tanker suppliers in India. Each supplier gets an independent deployment.

**Status:** milestone 1.1 (foundations). It does not talk to WhatsApp yet.

Documents: [PRD](PRD.md) · [Plan](plan.md) · [Flows](flow.md) · [Decisions](decisions.md) · [Deployment](deploy/README.md)

## Local setup

Needs Node.js 24 or later and PostgreSQL.

1. `npm install`
2. Copy `.env.example` to `.env` and set the database password.
3. Create an empty database named `jalsetu` (`createdb -U postgres jalsetu`, or use pgAdmin).
4. `npm run dev`, then open <http://127.0.0.1:3000/health>

Migrations and the first seed run at startup.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start with reload |
| `npm run check` | Format, lint, types, tests and build (what CI runs) |
| `npm test` | Tests. Database tests are skipped without `TEST_DATABASE_URL` |
| `npm run config:validate -- <file>` | Check a client config |
| `npm run db:migrate` | Apply migrations |
| `npm run db:seed -- --force` | Overwrite database values with config, **discarding supplier changes** |

## Layout

| Path | Contents |
|---|---|
| `src/config` | Environment and client config validation |
| `src/db`, `migrations` | Database access, schema and seed |
| `src/i18n` | Message catalogues and Indian formatting |
| `src/http`, `src/logging` | Health endpoint and logs |
| `src/channel`, `conversation`, `booking`, `admin`, `scheduler`, `notifications` | Placeholders for later milestones |
| `config` | Sample client config |
| `deploy` | Server scripts |
| `scripts` | Test runner wrapper |
