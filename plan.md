# JalSetu: Phase-wise Development Plan

Source: [PRD.md](PRD.md) (Draft v0.1) · Related: [flow.md](flow.md), [decisions.md](decisions.md)
Created: 30 November 2026

---

## 1. How to read this plan

- Phase numbers match the PRD roadmap (section 22). The MVP (Phase 1) is split into milestones 1.1 to 1.8.
- A milestone is complete only when its **exit criteria** pass.
- Requirement IDs (`C-`, `S-`, `T-`) come from PRD sections 12 and 16.
- Decision IDs (`D-`) point to [decisions.md](decisions.md).

### Planning assumptions

| Assumption | If it changes |
|---|---|
| One full-time developer, who also does supplier interviews | With two developers, run 1.4 and 1.5 in parallel and save about 3 weeks |
| Week 1 starts 30 November 2026 | Shift all dates |
| Stack as proposed in D-010 to D-015 | Re-estimate 1.1 |
| Meta Business verification can be started in week 1 | It blocks real-number testing and the pilot |

All durations are estimates. Revisit them at the end of each milestone.

---

## 2. Timeline overview

| Milestone | Name | Weeks | Dates | Main output |
|---|---|---|---|---|
| 0 | Validation and setup | 1–2 | 30 Nov – 13 Dec 2026 | Confirmed scope, demo bot, Meta onboarding started |
| 1.1 | Foundations | 2–3 | 7 Dec – 20 Dec | Repo, database, config, CI, basic deploy |
| 1.2 | WhatsApp channel | 3–4 | 14 Dec – 27 Dec | Reliable receive and send |
| 1.3 | Booking engine | 5–6 | 28 Dec – 10 Jan 2027 | Concurrency-safe slots and bookings |
| 1.4 | Customer flows | 7–8 | 11 Jan – 24 Jan | End-to-end booking on WhatsApp |
| 1.5 | Supplier admin flows | 9–10 | 25 Jan – 7 Feb | Daily operations from WhatsApp |
| 1.6 | Notifications and reports | 11–12 | 8 Feb – 21 Feb | Templates, reminders, reports |
| 1.7 | Hardening and early pilot | 13–14 | 22 Feb – 7 Mar | Production-ready, first supplier live |
| 1.8 | Pilot rollout | 15–18 | 8 Mar – 4 Apr | 3 paying pilots |
| 2 | Payments, operations, trust | after pilot | from Apr 2027 | Premium add-ons |
| 3 | Bulk customers and capacity | after 2 | — | Recurring orders, fleet |
| 4 | Language, voice, intelligence | after 3 | — | Voice, free-text booking |
| 5 | Scale the business | ongoing | — | Onboarding automation |

**Tight start:** weeks 2–4 are compressed. Milestone 0, 1.1 and 1.2 overlap, which is hard for one person. If 1.2 is not finished by 27 December, everything after it moves.

**Seasonal risk:** tanker demand peaks from about March to June. The first supplier must be live by week 13 (22 February). If the schedule slips, cut P1 items (section 6) and keep the date.

```mermaid
gantt
    title JalSetu MVP
    dateFormat YYYY-MM-DD
    section Validation
    0 Validation and setup       :m0, 2026-11-30, 14d
    section Build
    1.1 Foundations              :m1, 2026-12-07, 14d
    1.2 WhatsApp channel         :m2, 2026-12-14, 14d
    1.3 Booking engine           :m3, 2026-12-28, 14d
    1.4 Customer flows           :m4, 2027-01-11, 14d
    1.5 Supplier admin           :m5, 2027-01-25, 14d
    1.6 Notifications, reports   :m6, 2027-02-08, 14d
    section Launch
    1.7 Hardening, early pilot   :m7, 2027-02-22, 14d
    1.8 Pilot rollout            :m8, 2027-03-08, 28d
```

---

## 3. Phase 0: Validation and setup (weeks 1–2)

**Goal:** confirm that suppliers want this, and start every slow external dependency.

**Business tasks**
- [ ] List 15–20 tanker suppliers in the pilot city and meet 5–10 of them
- [ ] Record current process, call volume, quantities, slot pattern, policies and willingness to pay
- [ ] Answer the open decisions (D-040 to D-048)
- [ ] Draft the pilot agreement, including the data processing agreement and privacy notice
- [ ] Create the onboarding sheet (business details, prices, areas, hours, slots, policies)

**Meta and WhatsApp tasks (start on day 1)**
- [ ] Create the JalSetu Meta developer app and a test WhatsApp Business Account
- [ ] Start Business verification
- [ ] Obtain a dedicated phone number and submit the display name
- [ ] Check current Cloud API pricing, messaging limits and template rules

**Product tasks**
- [ ] Clickable demo bot with fixed sample data (menu, booking, confirmation, one admin screen)
- [ ] First draft of English and Hindi message copy

The demo bot is throwaway code. Do not grow it into the product.

**Exit criteria**
- At least 5 supplier demos completed and notes recorded
- At least 2 suppliers agree to pilot
- Pilot language, number strategy, confirmation mode and capacity unit decided
- Business verification submitted

---

## 4. Phase 1: MVP

### 1.1 Foundations (weeks 2–3)

**Goal:** a deployable empty service with a database and validated config.

- [x] Repository, TypeScript project, lint, format, test runner (D-010)
- [x] Module layout: `channel`, `conversation`, `booking`, `admin`, `scheduler`, `notifications`, `config`, `i18n`, `db` (D-016)
- [x] PostgreSQL schema and versioned migrations for all PRD section 14 entities
- [x] Config schema, loader and validator; sample client config (D-030, D-031)
- [x] Seed step: config to database, without overwriting supplier edits (D-031)
- [x] Message catalogue with `en` and `hi`, plus Indian number formatting
- [x] Structured logging with correlation IDs; health endpoint
- [x] CI running tests
- [ ] Server with Caddy (TLS) and PostgreSQL; a staging instance; a basic deploy script (D-014) — scripts written in `deploy/`, not yet run on a server

Covers: T-08, T-11, T-12, T-16, and the start of T-10 and T-13.

**Exit criteria**
- One command deploys the stack to staging with migrations applied
- Invalid config stops startup with a readable error

### 1.2 WhatsApp channel (weeks 3–4)

**Goal:** no inbound message is lost or processed twice, and every outbound message is tracked.

- [ ] Webhook verification challenge and `X-Hub-Signature-256` check
- [ ] Store inbound message and enqueue job in one transaction, then return 200 (D-017)
- [ ] Deduplication on WhatsApp message ID
- [ ] Per-user serial processing (D-018)
- [ ] Outbound queue (outbox) with retries, backoff, dead-letter and dedupe key (D-019)
- [ ] Channel adapter: text, reply buttons, list messages, templates
- [ ] Length and row limit checks; list pagination helper (D-023)
- [ ] 24-hour window detection and template fallback
- [ ] Delivery status webhooks stored
- [ ] Per-user inbound rate limit
- [ ] Fake channel adapter for local and automated tests

Covers: T-01, T-02, T-03, T-07 (inbound), T-09, T-15.

**Exit criteria**
- Replaying the same webhook 10 times produces one reply
- Killing the process mid-job loses no message
- Echo bot replies on a real test number in under 3 seconds

### 1.3 Booking engine (weeks 5–6)

**Goal:** a pure domain service that can never overbook. No WhatsApp code in this module.

- [x] Slot generation from the weekly template; holidays skipped; overrides preserved
- [x] Atomic reserve and release (D-020)
- [x] State machine with allowed transitions and `booking_events` (see flow.md section 6)
- [x] Hold, confirm, pending, accept, reject, expire
- [x] Cancel and reschedule with policy checks
- [x] Booking rules: active limit, per-slot limit, window, cut-off, same-day
- [x] Price calculation (product price plus area surcharge) and snapshot
- [x] Booking codes with client prefix
- [x] Idempotency key on confirmation
- [x] Hold expiry, approval expiry and reconciliation jobs
- [x] Unit tests for every transition; concurrency tests against real PostgreSQL

Implemented in `src/booking/` with jobs in `src/scheduler/`. Not yet done: the admin warning before a request expires (needs notifications, 1.6).

Covers: T-06, T-07 (booking), T-17.

**Exit criteria**
- 500 parallel attempts on a capacity-3 slot produce exactly 3 bookings
- Randomised book/cancel/reschedule runs leave zero reconciliation drift
- A repeated confirm creates exactly one booking

### 1.4 Customer flows (weeks 7–8)

**Goal:** a customer books end to end without a human.

- [ ] Conversation state machine with persisted context and session timeout
- [ ] First-time onboarding: language, privacy notice, name
- [ ] Main menu and More menu
- [ ] Booking flow: quantity, address, area, date, slot, summary, confirm
- [ ] "Slot just filled" recovery without restarting
- [ ] My bookings, status, cancel, reschedule
- [ ] Prices, service areas, change language
- [ ] Human hand-off request and bot pause
- [ ] Keywords in English and Hindi; stale button handling; unsupported media reply
- [ ] Closed-hours and no-availability messages
- [ ] "STOP" and "delete my data"

Covers: C-01 to C-13, C-15 to C-18, T-04.

**Exit criteria**
- New customer books in under 2 minutes; returning customer in 8 taps or fewer
- Restarting the service mid-flow does not lose the conversation
- 5 non-technical testers complete a booking without help

### 1.5 Supplier admin flows (weeks 9–10)

**Goal:** the supplier runs a full day from WhatsApp.

- [ ] Role resolution and permission checks on every admin action
- [ ] Admin menu; `customer` and `admin` mode switching
- [ ] Orders: today, upcoming, completed, detail, search
- [ ] Accept, reject, cancel with reason; dispatched, delivered, failed
- [ ] Slots: view, create, edit capacity, enable, disable, generate
- [ ] Disable whole day: keep bookings, or cancel and notify
- [ ] Pricing, areas, hours, holidays
- [ ] Bot copy editing with preview
- [ ] Staff management (owner only)
- [ ] Human relay `reply` command
- [ ] Quick commands and `help`
- [ ] Audit log for every admin write

Covers: S-01 to S-09, S-12 to S-16, S-18, T-05.

**Exit criteria**
- Every cell of the PRD role permission table (12.3) has an automated test
- A supplier completes a simulated day using only WhatsApp

### 1.6 Notifications and reports (weeks 11–12)

**Goal:** customers and suppliers are informed at the right time, inside or outside the 24-hour window.

- [ ] Submit templates in `en` and `hi` (do this at the **start** of week 11, or earlier)
- [ ] Event-to-notification mapping (flow.md section 9)
- [ ] Customer reminders; skipped for cancelled or moved bookings
- [ ] Supplier alerts: new booking, cancellation, reschedule, hand-off, slot full, approval expiring
- [ ] Daily and monthly reports in chat
- [ ] Scheduled daily summary
- [ ] Alert to supplier when a booking-critical message fails permanently

**Template gap in the PRD.** Section 13.2 lists no template for several messages that can fall outside the window. Add these (D-024):
`delivery_failed`, `supplier_booking_cancelled`, `supplier_booking_rescheduled`, `supplier_handoff_request`, `supplier_approval_expiring`, `supplier_slot_alert`.

Covers: C-14, S-10, S-11, S-17.

**Exit criteria**
- All templates approved
- Every status change notifies the right people exactly once
- Report totals match database queries on a seeded dataset

### 1.7 Hardening and early pilot (weeks 13–14)

**Goal:** safe to run a real business, with one friendly supplier live.

- [ ] Onboarding and deploy script for a new client (T-13)
- [ ] Daily encrypted off-site backups; one full restore drill
- [ ] Uptime monitoring, operator error alerts, outbound failure alerts (D-015)
- [ ] Load test: 50 concurrent conversations, 500 bookings per day, then 10× burst
- [ ] Security review: secrets, signatures, authorization, rate limits, logs free of tokens
- [ ] Data retention job and deletion handling
- [ ] Runbooks: deploy, rollback, restore, token rotation, WhatsApp outage
- [ ] Onboard the first supplier, train the owner, start 7 days of hypercare

Covers: T-10, T-13, T-14 and PRD sections 17 to 19.

**Go-live checklist**
- [ ] All P0 requirements pass
- [ ] Webhook acknowledgement under 1 s and reply under 3 s (p95)
- [ ] Restore drill succeeded within 4 hours
- [ ] Smoke test on the supplier's number: book, cancel, admin flows
- [ ] Supplier knows how to fall back to phone booking if the bot is down

### 1.8 Pilot rollout (weeks 15–18)

**Goal:** prove the success metrics and charge for the product.

- [ ] Onboard 2–4 more suppliers
- [ ] Weekly review of completion rate, time to book, failures and supplier feedback
- [ ] Fix pilot bugs; improve copy and translations
- [ ] Turn pilots into paid plans; settle pricing
- [ ] Rank Phase 2 features by supplier demand

**Exit criteria (MVP complete)**
- 3 paying pilots
- Booking completion rate at least 70%, median time under 2 minutes
- Zero overbooking incidents
- New client onboarding in 5 working days or less

---

## 5. Later phases

Order inside each phase is a first guess. Re-rank using pilot feedback.

### Phase 2: Payments, operations and trust (about 8–10 weeks)

| Order | Feature | Depends on |
|---|---|---|
| 1 | Ratings and feedback | — |
| 2 | PDF/Excel reports | — |
| 3 | Driver role | — |
| 4 | Proof of delivery | Driver role, media storage |
| 5 | UPI payments | Payment gateway account per supplier |
| 6 | Invoices / receipts | Supplier GST details |
| 7 | Location-pin service-area check | Area polygons or radius |

Move UPI to the top if D-048 shows that pilots need prepayment.

**Exit:** at least one premium add-on sold to a paying client.

### Phase 3: Bulk customers and capacity (about 8–10 weeks)

Fleet management → recurring orders → credit tracking → peak pricing → broadcasts.

Fleet management changes how capacity is calculated, so do it first.

### Phase 4: Language, voice and intelligence

More regional languages → free-text booking → voice notes → quality certificates → demand forecasting (needs several months of data, ideally including one summer).

### Phase 5: Scale the business (ongoing)

One-command provisioning → fleet-wide release tooling → self-onboarding over WhatsApp → reseller program. Start provisioning automation as soon as there are 5 or more clients.

---

## 6. Scope cuts if the schedule slips

Cut in this order. All are P1.

1. S-13 bot copy editing (operator changes it in config)
2. S-18 order search
3. S-12 areas and hours editing from chat
4. S-14 staff management from chat
5. C-16 language switching (single language per client)
6. S-17 scheduled summary

Never cut: concurrency safety, idempotency, signature verification, backups.

---

## 7. Definition of done (every task)

- Code reviewed (self-review checklist if solo) and tests passing in CI
- No hard-coded client values or user-facing strings
- Strings exist in all enabled languages
- Errors logged with correlation IDs
- Admin writes appear in the audit log
- `flow.md` and `decisions.md` updated if behaviour or design changed

---

## 8. Test strategy

| Level | What | When |
|---|---|---|
| Unit | State machines, policies, pricing, formatting, config validation | Every commit |
| Integration | Booking engine and queue against real PostgreSQL | Every commit |
| Concurrency | Parallel reserve, cancel, reschedule | Every commit from 1.3 |
| Conversation | Scripted chats through the fake channel adapter | Every commit from 1.4 |
| End to end | Real test number smoke script | Before each release |
| Load | 50 conversations and 10× burst | 1.7, then before summer |
| Restore | Restore a backup to a clean host | 1.7, then quarterly |
