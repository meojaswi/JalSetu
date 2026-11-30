# JalSetu

WhatsApp-native booking and operations system for water tanker suppliers in India. Each supplier gets an independent deployment.

**Status:** customer flows are implemented and tested with PostgreSQL and a fake WhatsApp transport. Live WhatsApp and supplier pilot validation are pending.

Documents: [PRD](PRD.md) · [Plan](plan.md) · [Flows](flow.md) · [Decisions](decisions.md) · [Deployment](deploy/README.md)

## Local setup

Needs Node.js 24 or later and PostgreSQL.

1. `npm install`
2. Copy `.env.example` to `.env` and set the database password.
3. Create an empty database named `jalsetu` (`createdb -U postgres jalsetu`, or use pgAdmin).
4. `npm run dev`, then open <http://127.0.0.1:3000/health>

Migrations and the first seed run at startup.

## WhatsApp customer flows

Set the four `WHATSAPP_*` values in `.env.example` and configure `whatsapp.phone_number_id` for your Meta test number. Register `https://<host>/webhook` on the Meta app, use the configured verification token, and subscribe to the `messages` webhook field. The service starts without WhatsApp when all four values are omitted.

Supplier alerts sent outside an open chat use approved templates for each enabled language. Configure `supplier_new_booking`, `supplier_booking_cancelled`, and `supplier_booking_rescheduled` with positional body values for booking code, status, and delivery time. Configure `supplier_handoff_request` with the customer's phone as its body value. Owners and managers can use `reply <phone> <message>` or `done <phone>` during a handoff. [Meta WhatsApp documentation](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/)

With `TEST_DATABASE_URL` set, run `npm test -- tests/channel.test.ts tests/conversation.test.ts` to exercise the signed webhook, booking engine, and reply queue without a Meta account.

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
| `src/conversation` | Customer onboarding, bookings, privacy and handoff |
| `src/channel` | WhatsApp webhook, queue processing and delivery |
| `src/booking`, `src/scheduler` | Booking engine, slot capacity and scheduled jobs |
| `src/admin`, `src/notifications` | Supplier operations and notifications for later milestones |
| `config` | Sample client config |
| `deploy` | Server scripts |
| `scripts` | Test runner wrapper |
