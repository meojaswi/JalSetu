# JalSetu: Design Decisions

Source: [PRD.md](PRD.md) · Related: [plan.md](plan.md), [flow.md](flow.md)

## How to use this file

| Status | Meaning |
|---|---|
| **Fixed** | Hard constraint from the PRD |
| **Proposed** | Recommended; to be confirmed before the related milestone |
| **Open** | Needs supplier input or research; has a working default |
| **Accepted** | Confirmed by the owner (add the date) |
| **Superseded** | Replaced (link the new ID) |

Do not delete or rewrite an accepted decision. Add a new one that supersedes it.

## Index

| ID | Decision | Status | Needed by |
|---|---|---|---|
| D-001 | Water industry only | Fixed | — |
| D-002 | WhatsApp is the only user interface | Fixed | — |
| D-003 | Single-tenant, separate database per client | Fixed | — |
| D-004 | Official Cloud API only | Fixed | — |
| D-005 | Configuration over code, no forks | Fixed | — |
| D-010 | TypeScript on Node.js | Proposed | 1.1 |
| D-011 | PostgreSQL | Proposed | 1.1 |
| D-012 | Database-backed queue, no Redis | Proposed | 1.1 |
| D-013 | Fastify, pg, Zod, Vitest | Proposed | 1.1 |
| D-014 | One app and database per client on a shared server | Proposed | 1.1 |
| D-015 | Monitoring and secrets | Proposed | 1.1 |
| D-016 | Modular monolith | Proposed | 1.1 |
| D-017 | Persist first, then acknowledge | Proposed | 1.2 |
| D-018 | Serial processing per user | Proposed | 1.2 |
| D-019 | Transactional outbox | Proposed | 1.2 |
| D-020 | Conditional atomic update for capacity | Proposed | 1.3 |
| D-021 | Drafts live in conversation context | Proposed | 1.3 |
| D-022 | Code-defined conversation state machine | Proposed | 1.4 |
| D-023 | Interactive message limits and pagination | Proposed | 1.2 |
| D-024 | Complete template set | Proposed | 1.6 |
| D-025 | Reschedule updates the same booking | Proposed | 1.3 |
| D-026 | Prices are whole rupees, snapshotted | Proposed | 1.3 |
| D-027 | Reschedule in manual mode needs re-approval | Proposed | 1.3 |
| D-028 | Admin test bookings use real capacity, flagged | Proposed | 1.5 |
| D-029 | Data deletion by anonymisation | Proposed | 1.4 |
| D-030 | YAML config with schema validation | Proposed | 1.1 |
| D-031 | Seed once; database wins for supplier-editable values | Proposed | 1.1 |
| D-032 | Time storage | Proposed | 1.1 |
| D-033 | All copy in message catalogues | Proposed | 1.1 |
| D-034 | Slot templates edited by operator only | Proposed | 1.5 |
| D-035 | No WhatsApp Flows in MVP | Proposed | 1.4 |
| D-036 | No AI or NLU in MVP | Proposed | 1.4 |
| D-040 | Dedicated new number | Open | 0 |
| D-041 | Cloud API directly, no BSP | Open | 0 |
| D-042 | Auto-confirm by default | Open | 0 |
| D-043 | Manual approval expiry rule | Proposed | 1.3 |
| D-044 | Capacity measured in trips | Open | 0 |
| D-045 | Hindi as first Indian language | Open | 0 |
| D-046 | Booking on behalf of callers | Open | 0 |
| D-047 | WhatsApp charges billed at cost | Open | 1.8 |
| D-048 | Cash or UPI on delivery only | Open | 0 |

---

## A. Product constraints (Fixed)

| ID | Decision | Consequence |
|---|---|---|
| D-001 | Serve water suppliers only | Domain terms (litres, tankers, trips) are used directly; no generic abstractions |
| D-002 | WhatsApp for customers and suppliers | No dashboard. Internal operator scripts are allowed |
| D-003 | Independent deployment and database per client | No `tenant_id` anywhere. Ops cost grows per client, so automate |
| D-004 | Official WhatsApp Business Cloud API | Subject to Meta verification, templates, limits and pricing |
| D-005 | Differences expressed in config; optional plug-ins if unavoidable | One core codebase, versioned releases |

---

## B. Technology

### D-010: TypeScript on Node.js
**Status:** Proposed
**Context:** PRD 15.3 allows TypeScript or Python; one must be chosen for all clients.
**Decision:** TypeScript (strict) on the current Node.js LTS.
**Why:** The service is mostly webhook I/O and JSON. Types help with message payloads and state machines. Small memory footprint per client.
**Alternative:** Python with FastAPI. Choose it instead if the developer is clearly stronger in Python, or if Phase 4 voice and forecasting work should share the codebase.

### D-011: PostgreSQL
**Status:** Proposed
**Decision:** PostgreSQL for every client, including pilots.
**Why:** Row locks and reliable transactions are central to the product.
**Alternative:** SQLite for tiny pilots. Rejected: two database behaviours to test.

### D-012: Database-backed queue
**Status:** Proposed
**Decision:** Use `pg-boss` for jobs and schedules. No Redis.
**Why:** One less service per client, and jobs can be written in the same transaction as data.
**Revisit when:** a client exceeds PRD capacity targets by a wide margin.

### D-013: Libraries
**Status:** Proposed
**Decision:** Fastify (HTTP, with its built-in pino logger), `pg` with plain SQL, `node-pg-migrate` (migrations), Zod (validation), Vitest (tests against a local PostgreSQL).
**Why:** Few dependencies, and the locking SQL stays visible.
**Alternatives:** Kysely or Prisma. Not needed for a schema this small. Testcontainers: a local database is enough.

### D-014: Hosting
**Status:** Proposed (answers PRD open question 7)
**Decision:** One server in an Indian region runs Caddy and one PostgreSQL service. Each client gets its own app process (a systemd service), its own database and database login, its own config, secrets and backups. A login can connect only to its own database. No Docker.
**Why:** Fewest moving parts, at a cost that fits a ₹1,000–3,000 monthly plan.
**Alternative:** A separate app and PostgreSQL container per client. Stronger isolation, but more to run.
**Trade-off:** Clients share the server and the database service, so a failure or compromise there can affect all of them. A client who needs more gets a dedicated server as a paid option.
**Check:** The client contract must permit shared hardware and a shared database service. This reading of "independent deployment" should be confirmed.

### D-015: Monitoring and secrets
**Status:** Proposed
**Decision:** Free external uptime monitor on each health endpoint; structured logs with personal data left out; the app messages the operator on repeated errors and dead-lettered jobs. Secrets are encrypted per client with `systemd-creds` and never stored in git.
**Why:** Meets the PRD need for alerting and encrypted secrets without extra services.
**Revisit when:** reading logs is no longer enough to find faults. Then add an error tracking service.

---

## C. Architecture

### D-016: Modular monolith
**Status:** Proposed
**Decision:** One process containing webhook, workers and scheduler. Modules talk through defined interfaces. The booking module has no WhatsApp dependency. Only the channel module calls Meta.
**Why:** Simple to deploy many times; keeps the channel replaceable (BSP, API changes) and the engine testable.

### D-017: Persist first, then acknowledge
**Status:** Proposed
**Decision:** Verify the signature, save the message and job in one transaction, return 200, process asynchronously.
**Why:** Fast acknowledgement without risk of losing messages.

### D-018: Serial processing per user
**Status:** Proposed
**Decision:** A worker takes a per-user lock and handles that user's messages in arrival order.
**Why:** Fast double taps would otherwise corrupt conversation state.

### D-019: Transactional outbox
**Status:** Proposed
**Decision:** Never call Meta inside a business transaction. Write an outbox row with a unique dedupe key; a sender delivers it. The key includes booking ID, event type, recipient, and an event sequence so a second reschedule still notifies.
**Why:** Bookings and notifications cannot diverge.
**Limit:** A crash between Meta accepting a message and the row being marked sent can cause one repeat. Accepted risk.

---

## D. Booking and conversation design

### D-020: Capacity control
**Status:** Proposed
**Decision:** Conditional atomic `UPDATE` on the slot row (see flow.md section 5), plus the database constraint `0 <= booked_count <= capacity`. Per-customer limits are enforced after locking the customer row. Reschedule locks slots in ID order.
**Alternative:** `SELECT ... FOR UPDATE` then update; or optimistic `version` retries. The single statement is shortest and safe.

### D-021: Drafts
**Status:** Proposed
**Decision:** `DRAFT` data stays in the conversation context. A booking row is created at `HELD` (or at confirm when holds are off). Holds are on by default, 5 minutes. A held row counts toward the active booking limit. A customer has at most one hold.
**Why:** No junk booking rows. Booking codes are assigned only at confirmation.

### D-022: Conversation engine
**Status:** Proposed
**Decision:** Explicit state machine in code. State, context and a flow ID are stored in the database. Button payload IDs include the flow ID.
**Why:** Predictable, testable, survives restarts, rejects stale buttons.
**Alternative:** Configurable flow builder. Rejected as too much for one industry.

### D-023: Message limits
**Status:** Proposed
**Decision:** Buttons only for up to 3 choices. Lists for more, with 9 items plus "More" when there are over 10. Menus with many actions (order detail) are lists. Catalogue length limits are checked in CI for every language.

### D-024: Templates
**Status:** Proposed
**Context:** PRD 13.2 omits templates for some messages that may be sent outside the 24-hour window, including all supplier alerts other than new booking.
**Decision:** Add `delivery_failed`, `supplier_booking_cancelled`, `supplier_booking_rescheduled`, `supplier_handoff_request`, `supplier_approval_expiring`, `supplier_slot_alert`. Submit all as Utility.
**Risk:** Meta decides the category. Check cost and approval for the alert templates early.

### D-025: Reschedule model
**Status:** Proposed
**Decision:** The same booking row moves to the new slot; the code stays; `reschedule_count` increases; the old slot is recorded in `booking_events` (add a metadata column).

### D-026: Money
**Status:** Proposed
**Decision:** Store whole rupees as integers. Price = product price + area surcharge, snapshotted on the booking. If the price changes between summary and confirm, show the summary again.

### D-027: Reschedule in manual mode
**Status:** Proposed
**Context:** The PRD does not say.
**Decision:** The booking returns to `PENDING` and needs acceptance. If rejected or expired, it is released; the old slot is not restored. The customer is told this before confirming.
**Alternative:** Keep the old slot until approval. Rejected for MVP: one booking would occupy two slots.

### D-028: Admin test mode
**Status:** Proposed
**Decision:** Test bookings consume capacity like real ones, carry an `is_test` flag, are excluded from reports and are labelled in order lists.

### D-029: Deletion and retention
**Status:** Proposed
**Decision:** On request, anonymise name and phone, delete addresses and message payloads, and strip the address snapshot. Keep booking figures. Message payloads are purged after 90 days, bookings after 3 years. Audit entries must not copy personal data.
**Check:** Confirm with a legal adviser against the DPDP Act.

---

## E. Configuration and data

### D-030: Config format
**Status:** Proposed
**Decision:** One YAML file per client in a private config repository, validated by a Zod schema at deploy and startup. Include a `config_version`.

### D-031: Precedence
**Status:** Proposed
**Context:** Products, areas, hours and holidays come from config and are also edited from chat.
**Decision:** Config seeds the database on first deploy. After that the database is the truth for supplier-editable data, and redeploys do not overwrite it. Operator-only settings are always read from config. A separate explicit command forces a re-seed.
**Why:** A redeploy must never undo a supplier's price change.

### D-032: Time
**Status:** Proposed
**Decision:** Event timestamps in UTC. Slots store local `date`, `start_time`, `end_time` plus derived `starts_at` and `ends_at` in UTC. Unique key on date, start and end. Display in the client time zone.

### D-033: Localisation
**Status:** Proposed
**Decision:** Every user-facing string comes from a per-language catalogue. Supplier-edited copy is stored per language; if a translation is missing, the default catalogue text is used.

---

## F. MVP scope choices

### D-034: Slot templates
**Status:** Proposed
**Decision:** Suppliers create and edit individual slots in chat. The weekly template is changed by the operator.
**Context:** PRD 11.1 says the supplier can change slots via chat but 9.3 defines no template editor.

### D-035: WhatsApp Flows
**Status:** Proposed
**Decision:** Use buttons, lists and text only. Review Meta's WhatsApp Flows forms after the pilot.
**Why:** The PRD scope is buttons, lists and templates.

### D-036: No NLU
**Status:** Proposed
**Decision:** Keyword matching only. Free-text understanding is Phase 4.

---

## G. Open decisions (from PRD section 24)

Each has a working default so that development is not blocked.

| ID | Question | Working default | Why | What would change it |
|---|---|---|---|---|
| D-040 | New or existing number? | New dedicated number | Migrating removes the number from the WhatsApp Business app | Supplier insists customers keep using the old number |
| D-041 | Cloud API or BSP? | Direct, behind the channel adapter | Lower cost, fewer dependencies | Verification or billing proves too hard |
| D-042 | Auto or manual confirm? | Auto, configurable per client | Meets the under-2-minute goal | Most suppliers want to approve each order |
| D-044 | Trips or litres? | Trips | PRD assumption; simplest | Pilots mix tanker sizes within a slot |
| D-045 | First language? | Hindi, with English | PRD recommendation | Pilot city prefers a regional language |
| D-046 | Book for phone callers? | Not in MVP; schema includes `created_by` | Keeps scope small | Most orders still arrive by phone. Then add it to 1.5 (about 1 week) |
| D-047 | WhatsApp charges? | Billed at cost | Protects margin | Suppliers want a flat fee |
| D-048 | Is on-delivery payment enough? | Yes | Payments are Phase 2 | Many no-shows or refused payments |

### D-043: Approval expiry
**Status:** Proposed
**Decision:** A pending request expires after the configured time (default 30 minutes) or at slot start, whichever is first. Admins are warned beforehand.
**Note:** For night-time requests, 30 minutes may be too short. Ask pilots whether expiry should count operating hours only.

---

## Template for new decisions

```markdown
### D-0XX: Title
**Status:** Proposed | Open | Accepted (date)
**Context:** What forces the choice.
**Decision:** What we will do.
**Why:** Main reasons.
**Alternatives:** What was rejected and why.
**Consequences:** What this costs or constrains.
```
