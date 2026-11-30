# JalSetu

WhatsApp-native booking and operations system for water tanker suppliers in India. Each supplier gets an independent deployment.

**Status:** customer flows, supplier admin, notifications, and reports are implemented and tested with PostgreSQL and a fake WhatsApp transport. Live WhatsApp and supplier pilot validation are pending.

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

Supplier alerts sent outside an open chat use approved templates. Set `whatsapp.template_languages` to the languages you have approved. The sample uses English templates while the chat supports English and Hindi.

With `TEST_DATABASE_URL` set, run `npm test -- tests/channel.test.ts tests/conversation.test.ts` to exercise the signed webhook, booking engine, and reply queue without a Meta account.

## WhatsApp supplier operations

Owners, managers, and staff use the same business number as customers. Send `admin` for the supplier menu or `help` for the commands available to your role. Send `customer` to book as a test customer, then `admin` to return. Test bookings use real slot capacity, appear as `TEST` in order lists, and are excluded from reports.

The supplier menu covers orders and approvals, slot management, pricing, service areas, business hours and holidays, bot messages, and staff. Owners and managers can also run `report today` or `report month` and relay a hand-off reply by booking code or phone.

With `TEST_DATABASE_URL` set, run `npm test -- tests/admin.test.ts` to verify the role matrix and simulate a supplier day through the signed webhook.

## Notifications and reports

Set `notifications.reminders_minutes_before` to the lead times in minutes, or use an empty list to turn reminders off. Set `notifications.daily_summary_time` to the supplier's local time, or omit it to turn the daily summary off. Owners and managers receive the scheduled summary and the supplier alerts. Approval warnings are queued up to five minutes before expiry.

The scheduled summary and the reports in chat share the same totals and exclude test bookings. Reminders use the current confirmed slot. Queued reminders expire when the booking changes or a later configured reminder becomes due.

Prepare the templates for your WhatsApp Business Account using the names and positional parameters in the [English template drafts](config/whatsapp-templates.en.json). Template submission and approval are pending. [Meta template creation reference](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates/)

With `TEST_DATABASE_URL` set, run `npm test -- tests/notifications.test.ts` to verify reminder scheduling, failed-message alerts, and the seeded report totals.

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
| `src/admin` | Supplier menus, orders, slots, catalogue, staff and on-demand reports |
| `src/notifications` | Booking notifications, scheduled jobs, templates and report totals |
| `config` | Sample client config |
| `deploy` | Server scripts |
| `scripts` | Test runner wrapper |
