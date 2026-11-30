# JalSetu — Product Requirements Document

**Product:** JalSetu ("water bridge")
**Tagline:** One industry. One channel. One deployment per supplier.
**Document owner:** Ojaswi
**Status:** Draft v0.1
**Last updated:** 30 November 2026

---

## Table of contents

1. Summary
2. Problem statement
3. Goals and non-goals
4. Strict product constraints
5. Target users and personas
6. Market context (India)
7. Product scope: MVP
8. Customer experience (WhatsApp flows)
9. Supplier experience (WhatsApp admin flows)
10. Slot booking engine
11. Configuration and customization model
12. Functional requirements (detailed)
13. Notifications and message templates
14. Data model
15. System architecture
16. Technical requirements
17. Security, privacy and compliance
18. Deployment and operations model
19. Non-functional requirements
20. Success metrics
21. Business model and pricing
22. Phased roadmap (post-MVP)
23. Risks and mitigations
24. Open questions
25. Glossary

---

## 1. Summary

JalSetu is a WhatsApp-native booking and operations system built only for water tanker suppliers and water delivery businesses in India. Customers book tanker deliveries by chatting with the supplier's WhatsApp number. Suppliers manage slots, capacity, pricing, orders and reports from the same WhatsApp channel. There is no app, no web dashboard and no portal: WhatsApp is the only interface for everyone.

Each supplier gets its own independent deployment: its own WhatsApp Business number, its own backend instance, and its own database. A shared, reusable core codebase is configured per client, so a new supplier can be onboarded quickly without rewriting the product.

---

## 2. Problem statement

Water tanker suppliers in Indian cities and towns run their business on phone calls and personal WhatsApp chats. Typical pain points:

- **Repetitive communication.** The owner or a staff member answers the same questions all day: "Is a tanker available today?", "What is the rate for 10,000 litres?", "When will it come?"
- **Scheduling conflicts and overbooking.** Bookings are tracked in notebooks, memory or scattered chats. Two customers get promised the same tanker and time.
- **Missed orders.** Messages arriving at night, during deliveries or in busy summer months go unanswered and customers call a competitor.
- **No capacity view.** The supplier cannot easily see how many trips are booked per tanker, per day.
- **No records.** There are no reliable daily or monthly figures for trips, litres delivered, revenue or repeat customers.
- **Peak-season chaos.** In summer, demand can multiply while supply (tankers, drivers, borewell or source water) is fixed.

Customers, in turn, face slow replies, uncertain delivery times and no status updates.

---

## 3. Goals and non-goals

### 3.1 Goals

| # | Goal |
|---|------|
| G1 | Let customers book a tanker delivery end-to-end on WhatsApp in under 2 minutes without talking to a human. |
| G2 | Eliminate double bookings and overbooking through a capacity-aware, concurrency-safe slot engine. |
| G3 | Let suppliers run day-to-day operations (slots, orders, statuses, pricing, reports) entirely from WhatsApp. |
| G4 | Make each client deployment configuration-driven so a new supplier can go live in days, not weeks. |
| G5 | Keep every client fully isolated: separate number, backend, database, backups. |
| G6 | Build a profitable B2B business on setup fees plus recurring monthly revenue. |

### 3.2 Non-goals

- A generic booking platform for salons, clinics, cabs or other industries.
- A web dashboard, mobile app or desktop admin panel.
- A multi-tenant SaaS with shared databases.
- A marketplace that connects customers to multiple suppliers.
- Bottled water / 20-litre can e-commerce with carts and catalogues in the MVP (may be considered later only as a water-industry extension).
- Online payments in the MVP (planned in Phase 2).

---

## 4. Strict product constraints

These are hard rules. Any feature that violates them is out of scope.

1. **Water industry only.** JalSetu serves water suppliers and water tanker delivery businesses. Terminology, flows and defaults (litres, tankers, trips, sumps, overhead tanks, societies, construction sites) are water-specific by design.
2. **WhatsApp only.** WhatsApp is the only user-facing interface for both customers and suppliers. Bookings, configuration, administration and reports all happen in WhatsApp.
3. **No multi-tenancy.** Every client receives an independent deployment.
4. **No shared application database.** Each client has a dedicated database. No customer or operational data crosses client boundaries.
5. **Official API only.** Integration uses the official WhatsApp Business Cloud API (Meta). No unofficial WhatsApp Web automation libraries.
6. **Configuration over code.** Client differences are expressed in configuration wherever possible, not in forks of the core code.

Internal tooling used only by the JalSetu team (deployment scripts, monitoring) is not user-facing and does not breach constraint 2.

---

## 5. Target users and personas

### 5.1 Supplier Owner — "Ramesh, tanker business owner"
- Runs 3–15 tankers (typical capacities 5,000 / 10,000 / 12,000 / 20,000 litres) in a city suburb or tier-2 town.
- Comfortable with WhatsApp, not with apps or dashboards. Often prefers Hindi or a regional language.
- Wants fewer calls, no missed orders, and to know how much business was done this month.

### 5.2 Supplier Staff / Manager — "Suresh, booking manager"
- Handles daily order intake and dispatch.
- Needs to see today's bookings, accept or cancel orders, and update delivery statuses quickly.

### 5.3 Residential Customer — "Priya, independent house owner"
- Orders a tanker every 1–3 weeks, more often in summer.
- Wants a quick rate, a confirmed time, and a reminder.

### 5.4 Bulk Customer — "Housing society secretary / construction site supervisor"
- Orders frequently and in larger quantities.
- Cares about reliability, recurring schedules and monthly billing (recurring orders and credit tracking are in the roadmap).

### 5.5 Driver (roadmap)
- Updates trip status and captures proof of delivery. Not a role in the MVP; status is updated by staff in the MVP.

### 5.6 JalSetu Operator (internal)
- The JalSetu team member who deploys and maintains a client instance. Uses internal scripts, not a user-facing UI.

---

## 6. Market context (India)

- Tanker water is a large, fragmented, largely informal market in Indian metros (Bengaluru, Chennai, Hyderabad, Delhi NCR, Pune, Mumbai suburbs) and fast-growing tier-2 cities, driven by unreliable piped supply, new layouts and construction.
- Demand is strongly seasonal, peaking in summer (roughly March to June) and during municipal supply disruptions.
- WhatsApp is the default business communication channel for both suppliers and customers.
- Suppliers are price-sensitive and value simplicity, local language and personal support over feature depth.
- **Validation step before build:** demo the bot to 5–10 local suppliers, capture objections and willingness to pay, and confirm MVP scope.

---

## 7. Product scope: MVP

### 7.1 In scope (MVP)

**Customer**
- Greet and show a main menu.
- Book a delivery: quantity, address, service area, date, slot.
- See price before confirming.
- Receive booking confirmation.
- View upcoming and past bookings.
- Cancel or reschedule a booking (within policy).
- Check delivery status.
- Receive delivery reminders and status updates.
- Talk to a human (hand-off to supplier).

**Supplier (owner and staff)**
- Create, edit, disable and bulk-generate delivery slots.
- Set maximum capacity per slot.
- Configure water pricing per quantity (and optionally per area).
- Manage operating hours, holidays and service areas.
- View today's, upcoming and completed bookings.
- Accept or reject/cancel orders.
- Update delivery status (Confirmed, Dispatched, Delivered, Failed).
- Get daily and monthly reports in chat.
- Edit selected bot responses (greeting, closed message, policy text).
- Manage staff numbers (owner only).
- Receive real-time new-booking and cancellation alerts.

**Platform**
- WhatsApp Business Cloud API with buttons, lists and approved templates.
- Webhook-driven, idempotent message processing.
- Persistent conversation state.
- Role-based authorization by phone number.
- Concurrency-safe booking transactions.
- Per-client config, deployment, database and backups.
- Logging, error handling, alerting and retries.
- English plus one configurable Indian language at launch (Hindi recommended first).

### 7.2 Out of scope for MVP (see roadmap)
UPI payments and invoices, recurring orders, location-pin geofencing, driver role and proof of delivery, ratings, fleet management, peak pricing, credit tracking, additional regional languages, voice notes, PDF/Excel reports, demand forecasting, water quality certificates, and automated onboarding scripts beyond the basic deploy script.

---

## 8. Customer experience (WhatsApp flows)

### 8.1 Entry and main menu

Any inbound message from an unknown or known customer opens the main menu (unless the customer is mid-flow).

```
🙏 Welcome to Shree Ganesh Water Suppliers!
How can we help you today?

[Book Tanker]  [My Bookings]  [More ▾]
```
"More" is a list message: Check Status, Prices, Service Areas, Talk to Us, Change Language.

First-time customers are asked for their name once and the language preference (if more than one is enabled).

### 8.2 Booking flow (happy path)

| Step | Bot action | Input type |
|------|-----------|-----------|
| 1 | Ask quantity | List: configured quantities, e.g. 5,000 L / 10,000 L / 12,000 L / 20,000 L, each with price |
| 2 | Ask address | Saved addresses as list + "New address"; new address is free text |
| 3 | Ask area | List of configured service areas (or "Other / not listed" → polite decline or hand-off) |
| 4 | Ask date | Buttons: Today / Tomorrow / Pick date (list of next N days within booking window) |
| 5 | Show available slots | List of slots for that date with remaining availability, e.g. "8–10 AM (2 left)" |
| 6 | Show summary | Quantity, address, area, date, slot, price, payment mode (cash/UPI on delivery) |
| 7 | Confirm | Buttons: Confirm / Change / Cancel |
| 8 | Reserve and book | Backend validates and atomically reserves capacity |
| 9 | Confirmation | Booking ID, details, cancellation policy; supplier notified |

If the slot fills between step 5 and step 8, the bot says so and offers the next available slots without restarting the flow.

If the supplier is configured for **manual acceptance**, step 9 shows "Request received, awaiting supplier confirmation" and the booking enters `PENDING` until the supplier accepts (with an auto-expiry timer).

### 8.3 My bookings
- List of upcoming bookings (tap to open) and "Past bookings" (last 10).
- Each booking shows status and actions: Reschedule, Cancel, Contact supplier.

### 8.4 Cancel
- Allowed only within the configured cancellation window (e.g. up to 2 hours before slot start).
- Asks for a reason (list: Not needed, Wrong details, Found another supplier, Other).
- Releases slot capacity immediately; supplier notified.

### 8.5 Reschedule
- Allowed within the configured reschedule window and maximum reschedule count.
- Runs date and slot selection again; new slot reserved and old slot released in one transaction.

### 8.6 Status and updates
Customer receives automatic messages on: Confirmed, Accepted (manual mode), Reminder (configurable, e.g. 1 hour before and/or evening before), Dispatched / On the way, Delivered, Cancelled by supplier (with reason), Failed delivery.

### 8.7 Talk to a human
- Customer can request a human at any time. The bot pauses automation for that chat for a configurable period and alerts the supplier, who replies from their own WhatsApp via a relay command (see 9.8), or the conversation is flagged for a call-back.

### 8.8 Edge cases
- Message outside operating hours: show closed message and allow booking for future dates.
- No slots on chosen date: offer the next 3 dates that have availability.
- Unrecognized free text: gentle nudge back to menu; keywords like "hi", "menu", "book", "cancel", "status" (and local-language equivalents) are recognized.
- Media / voice note / location sent unexpectedly: acknowledge and redirect (voice notes supported in roadmap).
- Customer inactivity mid-flow: session expires after a configurable timeout (default 30 minutes) and any soft reservation is released.
- 24-hour customer service window closed: only approved templates are used for outbound messages.

---

## 9. Supplier experience (WhatsApp admin flows)

Suppliers use the **same business WhatsApp number** as customers. The bot recognises admin phone numbers and shows an admin menu instead of the customer menu. Admins can type `customer` to test the customer flow and `admin` to return.

### 9.1 Admin main menu
```
🛠 JalSetu Admin — Shree Ganesh Water
[Today's Orders]  [Slots]  [More ▾]
```
"More" list: Pending Approvals, Update Status, Pricing, Areas & Hours, Reports, Bot Messages, Staff, Settings, Broadcast (roadmap).

### 9.2 Orders
- **Today's orders:** grouped by slot, showing booking ID, customer name, quantity, area, status.
- **Upcoming:** next 7 days summary with counts per day.
- **Completed:** last N delivered orders.
- **Order detail:** full details plus actions: Accept, Cancel (with reason sent to customer), Mark Dispatched, Mark Delivered, Mark Failed, Call customer (shows phone number).
- **Search:** by booking ID or customer phone.

### 9.3 Slots
- **View slots** for a date with booked / capacity / status.
- **Create slot:** date, start, end, capacity.
- **Generate slots:** apply the weekly template (from config) for the next N days.
- **Edit capacity:** cannot reduce below current confirmed bookings (warn and block).
- **Disable / enable slot or whole day:** e.g. tanker breakdown, holiday. If bookings exist, the supplier chooses to keep them or cancel and notify customers.

### 9.4 Pricing
- View and update price per quantity option.
- Optional per-area surcharge.
- Changes apply to new bookings only; existing bookings keep their booked price.

### 9.5 Areas and hours
- Add / remove / rename service areas.
- Set operating hours per weekday and add holidays.

### 9.6 Reports (in-chat text)
- **Daily:** bookings, delivered, cancelled, failed, litres delivered, revenue (expected vs delivered), top areas.
- **Monthly:** same totals plus daily trend summary, repeat customer count, new customers.
- **Scheduled report:** optional daily summary sent automatically at a configured time (e.g. 9 PM).
- PDF/Excel export is in the roadmap.

### 9.7 Bot messages
- Edit configurable texts: greeting, closed-hours message, cancellation policy, booking confirmation note, holiday message.
- Preview before saving. Templates requiring Meta approval are not editable from chat.

### 9.8 Staff and roles
- Owner can add/remove staff numbers and assign role (Manager / Staff).
- **Human relay:** an admin can reply to a customer who asked for a human using `reply <bookingID or phone> <message>`; the bot forwards it from the business number.

### 9.9 Quick commands
Text shortcuts for speed, in addition to buttons: `today`, `tomorrow`, `slots 05-12`, `order JS-1042`, `deliver JS-1042`, `cancel JS-1042 <reason>`, `report today`, `report month`, `close today`, `help`.

### 9.10 Alerts to supplier
- New booking (or new request in manual mode).
- Customer cancellation or reschedule.
- Human hand-off request.
- Slot nearly full / day fully booked.
- Pending approval about to expire.

---

## 10. Slot booking engine

The booking engine is the core of JalSetu.

### 10.1 Slot definition
| Field | Description |
|-------|-------------|
| `id` | Unique ID |
| `date` | Delivery date |
| `start_time`, `end_time` | Time window, e.g. 08:00–10:00 |
| `capacity` | Maximum bookings (trips) allowed |
| `booked_count` | Confirmed + held bookings |
| `remaining` | Derived: `capacity - booked_count` |
| `status` | `OPEN`, `FULL`, `DISABLED`, `CLOSED` (past) |
| `version` | Optimistic lock counter |

Capacity in the MVP is measured in **trips** (bookings). Capacity by litres or by individual tanker is a roadmap item (fleet management).

### 10.2 Slot generation
- Weekly template in config, e.g. Mon–Sat: 06–08, 08–10, 10–12, 14–16, 16–18 with capacity 3 each; Sunday: morning only.
- A scheduled job generates slots for a rolling booking window (default 7 days ahead).
- Supplier overrides (disable, capacity changes, extra slots) are stored and never overwritten by regeneration.
- Cut-off: a slot stops accepting bookings a configurable number of minutes before start (default 60).

### 10.3 Booking state machine

```
            ┌───────────── expire ─────────────┐
            ▼                                  │
DRAFT ──► HELD ──► CONFIRMED ──► DISPATCHED ──► DELIVERED
            │          │   ▲          │
            │          │   └ PENDING ─┤ (manual acceptance mode: HELD → PENDING → CONFIRMED / REJECTED)
            │          ▼              ▼
            └──► EXPIRED   CANCELLED      FAILED
```

- `DRAFT`: being collected in conversation, no capacity used.
- `HELD`: optional short hold (default 5 minutes) when the customer views the summary, to avoid losing the slot while confirming. Configurable; can be turned off.
- `PENDING`: manual-acceptance mode; capacity is held until the supplier accepts, rejects or the request expires.
- `CONFIRMED`: capacity consumed.
- `CANCELLED`, `REJECTED`, `EXPIRED`: capacity released.
- `DISPATCHED`, `DELIVERED`, `FAILED`: fulfilment states.

### 10.4 Concurrency and correctness
- All capacity changes happen inside a single database transaction using a **conditional atomic update**, e.g. `UPDATE slots SET booked_count = booked_count + 1 WHERE id = ? AND status = 'OPEN' AND booked_count < capacity` and checking the affected row count, or row-level locking (`SELECT ... FOR UPDATE`).
- A booking row and the slot counter update are committed together or not at all.
- When `booked_count` reaches `capacity`, status becomes `FULL` in the same transaction; it reopens to `OPEN` if a booking is released.
- Reschedule = release old + reserve new in one transaction; if the new slot fails, the old booking is untouched.
- **Invariant:** for every slot, `booked_count` equals the number of bookings in `HELD`, `PENDING`, `CONFIRMED`, `DISPATCHED`, `DELIVERED` or `FAILED` states for that slot, and is never greater than `capacity`. A nightly reconciliation job verifies this and alerts on drift.
- Hold expiry is processed by a scheduled worker that releases capacity atomically.

### 10.5 Idempotency
- Every inbound WhatsApp message ID is stored; duplicates (Meta retries) are acknowledged and ignored.
- Booking confirmation uses an idempotency key derived from the conversation + draft ID, so a double-tapped "Confirm" button creates exactly one booking.
- Outbound notifications carry a dedupe key (booking ID + event type) so retries do not spam customers.

### 10.6 Booking rules (configurable)
- Max active bookings per customer (default 3).
- Max bookings per customer per slot (default 1).
- Booking window (days ahead).
- Same-day booking allowed or not; same-day cut-off time.
- Auto-confirm vs manual acceptance; manual acceptance expiry (default 30 minutes).
- Cancellation window and reschedule window; max reschedules (default 2).
- Minimum quantity per area (optional).

---

## 11. Configuration and customization model

Each client has a single versioned configuration file (YAML or JSON) plus a small set of values editable at runtime by the supplier via WhatsApp (stored in the client DB, overriding defaults).

### 11.1 Configuration categories
| Category | Examples | Set by |
|---------|----------|--------|
| Business identity | Business name, short code for booking IDs (e.g. `SG`), contact phone, address, logo for templates | Operator |
| WhatsApp | Phone number ID, WABA ID, access token (secret store), verify token, app secret (secret store), approved template names | Operator |
| Roles | Owner number(s), staff numbers | Operator, then owner via chat |
| Products | Quantity options (litres), labels, prices, area surcharges | Operator, then supplier via chat |
| Service areas | Area names, pincodes, aliases | Operator, then supplier via chat |
| Operating hours | Per weekday hours, holidays | Operator, then supplier via chat |
| Slots | Slot template, duration, capacity, booking window, cut-off | Operator, then supplier via chat |
| Booking rules | Auto/manual confirm, cancellation and reschedule policies, limits | Operator |
| Language | Enabled languages, default language, message catalogue overrides | Operator, partially supplier |
| Bot copy | Greeting, closed message, policies | Supplier via chat |
| Notifications | Reminder timings, daily summary time, alert recipients | Operator / supplier |
| Payment modes | Cash on delivery, UPI on delivery (UPI collection in roadmap) | Operator |
| Feature flags | Premium add-ons on/off | Operator |

### 11.2 Example configuration (abridged)
```yaml
business:
  name: "Shree Ganesh Water Suppliers"
  code: "SG"
  timezone: "Asia/Kolkata"
  currency: "INR"
languages:
  default: "en"
  enabled: ["en", "hi"]
products:
  - id: q5k
    litres: 5000
    price: 900
  - id: q10k
    litres: 10000
    price: 1500
areas:
  - name: "Whitefield"
    pincodes: ["560066"]
    surcharge: 0
  - name: "Varthur"
    pincodes: ["560087"]
    surcharge: 200
hours:
  mon-sat: "06:00-19:00"
  sun: "06:00-12:00"
slots:
  template:
    mon-sat: [["06:00","08:00",3],["08:00","10:00",3],["10:00","12:00",3],["14:00","16:00",2],["16:00","18:00",2]]
    sun: [["06:00","08:00",2],["08:00","10:00",2]]
  booking_window_days: 7
  cutoff_minutes: 60
  hold_minutes: 5
booking:
  confirmation_mode: auto   # auto | manual
  manual_expiry_minutes: 30
  cancel_before_minutes: 120
  reschedule_before_minutes: 120
  max_reschedules: 2
  max_active_per_customer: 3
notifications:
  reminders_minutes_before: [60]
  daily_summary_time: "21:00"
payments:
  modes: ["cash", "upi_on_delivery"]
features:
  human_handoff: true
```

### 11.3 Rules
- Config is validated against a schema at startup and at deploy time; invalid config blocks deployment.
- Config changes are tracked in git (per-client config repo or folder); runtime edits are audit-logged in the DB.
- All user-facing strings live in a message catalogue (per language) so copy and translations never require code changes.
- Client-specific code customizations, if ever unavoidable, are implemented as optional plug-ins/hooks in the core, never as forks.

---

## 12. Functional requirements (detailed)

Priority: **P0** = MVP must-have, **P1** = MVP should-have, **P2** = later.

### 12.1 Customer
| ID | Requirement | Priority |
|----|-------------|----------|
| C-01 | Bot replies to any inbound message within 3 seconds with the main menu or next step | P0 |
| C-02 | Customer can select quantity from configured options with prices shown | P0 |
| C-03 | Customer can enter a new address or pick a saved one (max 5 saved) | P0 |
| C-04 | Customer must select a service area; unlisted areas are declined politely or handed off | P0 |
| C-05 | Customer can choose a date within the booking window | P0 |
| C-06 | Customer sees only slots that are open, before cut-off, with remaining capacity | P0 |
| C-07 | Customer sees a summary with total price before confirming | P0 |
| C-08 | Booking is confirmed only after atomic capacity validation | P0 |
| C-09 | Customer receives a booking ID and confirmation message | P0 |
| C-10 | Customer can view upcoming and last 10 past bookings | P0 |
| C-11 | Customer can cancel within policy; capacity released | P0 |
| C-12 | Customer can reschedule within policy | P0 |
| C-13 | Customer can check status of a booking | P0 |
| C-14 | Customer receives reminders and status updates | P0 |
| C-15 | Customer can request a human | P1 |
| C-16 | Customer can switch language | P1 |
| C-17 | Customer can view prices and service areas without booking | P1 |
| C-18 | Customer can save a name and default address | P1 |

### 12.2 Supplier
| ID | Requirement | Priority |
|----|-------------|----------|
| S-01 | Admin numbers get the admin menu; others never see admin features | P0 |
| S-02 | View today's, upcoming and completed orders | P0 |
| S-03 | Accept / reject pending orders (manual mode) | P0 |
| S-04 | Cancel a confirmed order with a reason sent to the customer | P0 |
| S-05 | Update status: Dispatched, Delivered, Failed | P0 |
| S-06 | Create, edit capacity, disable and enable slots | P0 |
| S-07 | Generate slots from template for N days | P0 |
| S-08 | Disable a whole day with option to cancel and notify affected customers | P0 |
| S-09 | Update prices | P0 |
| S-10 | Get daily and monthly text reports | P0 |
| S-11 | Receive new booking / cancellation alerts | P0 |
| S-12 | Manage service areas and operating hours/holidays | P1 |
| S-13 | Edit bot copy (greeting, closed message, policy text) | P1 |
| S-14 | Owner can add/remove staff and set roles | P1 |
| S-15 | Quick text commands | P1 |
| S-16 | Human relay replies to customers | P1 |
| S-17 | Scheduled daily summary | P1 |
| S-18 | Search orders by ID or phone | P1 |

### 12.3 Role permissions
| Action | Owner | Manager | Staff | Customer |
|--------|:-----:|:-------:|:-----:|:--------:|
| Book / manage own bookings | ✓ (test mode) | ✓ (test mode) | ✓ (test mode) | ✓ |
| View all orders | ✓ | ✓ | ✓ | – |
| Update delivery status | ✓ | ✓ | ✓ | – |
| Accept / cancel orders | ✓ | ✓ | – | – |
| Manage slots | ✓ | ✓ | – | – |
| Pricing, areas, hours, bot copy | ✓ | ✓ | – | – |
| Reports | ✓ | ✓ | – | – |
| Manage staff, settings | ✓ | – | – | – |

---

## 13. Notifications and message templates

### 13.1 Session vs template messages
- Within 24 hours of the customer's last message, the bot can send free-form interactive messages.
- Outside that window, only **Meta-approved templates** can be sent. All reminders and status updates must have approved template equivalents.
- Template categories: mostly **Utility** (confirmations, reminders, status). Marketing templates (offers, broadcasts) are a premium roadmap feature and carry higher Meta charges.

### 13.2 MVP template set (per language)
| Template | Trigger | Variables |
|----------|---------|-----------|
| `booking_confirmed` | Booking confirmed | name, booking ID, qty, date, slot, price |
| `booking_accepted` | Manual acceptance | booking ID, date, slot |
| `booking_rejected` | Supplier rejects | booking ID, reason |
| `delivery_reminder` | X minutes before slot | booking ID, slot |
| `out_for_delivery` | Dispatched | booking ID, ETA window |
| `delivered` | Delivered | booking ID, qty, amount |
| `booking_cancelled_by_supplier` | Supplier cancels / day disabled | booking ID, reason |
| `reschedule_confirmed` | Reschedule | booking ID, new date, new slot |
| `supplier_new_booking` | To admins | booking ID, customer, qty, area, slot |
| `supplier_daily_summary` | Scheduled | date, totals |

### 13.3 Delivery and retries
- Outbound messages are sent through a queue with exponential backoff (e.g. 3 retries over 10 minutes) on transient errors (5xx, rate limits).
- Permanent errors (invalid number, template rejected, user blocked) are logged and not retried; supplier is alerted for booking-critical failures.
- Message status webhooks (sent, delivered, read, failed) are stored for audit.

---

## 14. Data model

Single database per client. Core entities:

| Entity | Key fields |
|--------|-----------|
| `users` | id, phone (E.164, unique), name, role (`customer`/`staff`/`manager`/`owner`), language, created_at, blocked |
| `addresses` | id, user_id, label, text, area_id, landmark, lat/lng (roadmap), is_default |
| `areas` | id, name, pincodes, aliases, surcharge, active |
| `products` | id, litres, label, price, active |
| `slots` | id, date, start_time, end_time, capacity, booked_count, status, version, source (`template`/`manual`) |
| `bookings` | id, code (e.g. SG-1042), user_id, slot_id, product_id, address snapshot, area_id, qty_litres, price snapshot, status, payment_mode, cancel_reason, reschedule_count, idempotency_key, timestamps per status |
| `booking_events` | id, booking_id, from_status, to_status, actor_user_id, reason, created_at (audit trail) |
| `conversations` | user_id, state, context JSON, last_inbound_at, expires_at, handoff_until |
| `inbound_messages` | wa_message_id (unique), user_id, type, payload, received_at, processed_at |
| `outbound_messages` | id, user_id, dedupe_key (unique), template/type, payload, status, attempts, last_error |
| `settings` | key, value, updated_by, updated_at (runtime overrides of config) |
| `holidays` | date, note |
| `audit_log` | actor, action, entity, before, after, created_at |

All timestamps stored in UTC; displayed in Asia/Kolkata (or configured timezone).

---

## 15. System architecture

### 15.1 Per-client deployment

```
Customer / Supplier WhatsApp
          │
          ▼
  Meta WhatsApp Cloud API  ──webhook──►  [Client X] JalSetu Core Service
                                              │  ├─ Webhook receiver (signature check, dedupe, enqueue)
                                              │  ├─ Conversation engine (state machine, i18n)
                                              │  ├─ Booking engine (transactions)
                                              │  ├─ Admin command handler
                                              │  ├─ Scheduler (slot gen, reminders, expiry, reports, reconciliation)
                                              │  └─ Outbound sender (queue, retries)
                                              ▼
                                      [Client X] Database  ──► [Client X] Backups
```

Every client has its own copy of this stack. Nothing in the request path is shared between clients.

### 15.2 Components
- **Webhook receiver:** verifies `X-Hub-Signature-256`, stores message ID for dedupe, returns HTTP 200 fast, enqueues processing.
- **Job queue:** durable queue for inbound processing and outbound sends (DB-backed queue is enough for MVP volumes; Redis optional).
- **Conversation engine:** finite-state machine per user; context stored in DB so restarts do not lose state.
- **Booking engine:** pure domain service with transactional capacity operations.
- **Scheduler:** cron-style jobs per instance.
- **Message catalogue / i18n:** all strings keyed and translated.

### 15.3 Suggested stack (non-binding, to be confirmed in the technical design)
- Runtime: Node.js (TypeScript) or Python (FastAPI). Choose one and keep it for all clients.
- Database: PostgreSQL (strong transactional guarantees; row locks). SQLite is acceptable only for very small pilots.
- Packaging: Docker image of the core + per-client config and secrets.
- Hosting: small VPS or container service per client (e.g. one small instance per client in an Indian region such as Mumbai), or isolated containers per client on a host with **separate databases** per client.
- Reverse proxy with TLS (Caddy / Nginx).
- Monitoring: uptime checks on the webhook endpoint, error tracking, structured logs.

---

## 16. Technical requirements

| ID | Requirement |
|----|-------------|
| T-01 | Integrate exclusively with the official WhatsApp Business Cloud API |
| T-02 | Webhook-driven architecture; verify webhook challenge and payload signatures |
| T-03 | Use interactive reply buttons (max 3), list messages (max 10 rows per list) and approved templates |
| T-04 | Persist conversation state in the database |
| T-05 | Role-based authorization by verified WhatsApp phone number |
| T-06 | Concurrency-safe booking transactions; no overbooking under parallel load |
| T-07 | Idempotent inbound processing (message ID dedupe) and booking creation (idempotency key) |
| T-08 | Dedicated database per client |
| T-09 | Outbound queue with retries, backoff and dead-letter handling |
| T-10 | Structured logging with correlation IDs (message ID, booking ID); error tracking and alerting |
| T-11 | Modular codebase: channel adapter, conversation, booking, admin, scheduler, notifications, config |
| T-12 | Configuration-driven customization with schema validation |
| T-13 | Repeatable, scripted deployment for a new client |
| T-14 | Automated daily backups per client with tested restore |
| T-15 | Respect WhatsApp limits: list/button text lengths, messaging tier limits, 24-hour window rules |
| T-16 | Database migrations versioned and applied automatically on deploy |
| T-17 | Automated tests for booking engine, including concurrency tests |

---

## 17. Security, privacy and compliance

- **Secrets:** WhatsApp tokens and app secrets stored in a secret store or encrypted env files, never in config repos.
- **Webhook security:** signature verification on every request; reject unsigned payloads.
- **Authorization:** admin actions allowed only for numbers in the client's staff table; every admin action audit-logged.
- **Data isolation:** separate DB, separate credentials, separate backups per client; no cross-client queries possible.
- **Encryption:** TLS in transit; encryption at rest for DB volumes and backups.
- **Data minimisation:** only name, phone, addresses and booking data are stored.
- **India's Digital Personal Data Protection Act, 2023 (DPDP):** the supplier is the data fiduciary, JalSetu acts as processor. Provide a privacy notice link in the first interaction, support data deletion requests via chat ("delete my data"), and define retention (e.g. bookings kept 3 years for business records, conversation logs 90 days). Have a data processing agreement in the client contract.
- **WhatsApp policy compliance:** opt-in via customer-initiated chat, Business Policy and Commerce Policy adherence, quality-rating monitoring, opt-out support ("STOP").
- **Rate limiting:** per-user inbound throttling to prevent abuse/spam loops.

---

## 18. Deployment and operations model

### 18.1 Onboarding a new supplier (target: live within 3–5 working days)
1. Discovery call: collect business details, quantities, prices, areas, hours, slot pattern, policies, languages.
2. WhatsApp setup: Meta Business verification, WhatsApp Business Account, dedicated phone number, display name approval.
3. Template submission and approval for the supplier's languages.
4. Fill client config from the onboarding sheet; validate.
5. Run deployment script: provision instance + DB, apply migrations, load config and secrets, set webhook URL, generate slots.
6. Smoke test with the owner's number: book, cancel, admin flows.
7. Owner training (15–30 minutes on a call) and a WhatsApp "help" command.
8. Go live; hypercare for 7 days.

### 18.2 Updates
- Core releases are versioned (semver). Each client is pinned to a version and upgraded independently, starting with a canary client.
- Migrations are backward compatible; rollback procedure documented.

### 18.3 Backups and recovery
- Daily automated full backup plus point-in-time recovery where the platform supports it.
- Retention: 7 daily, 4 weekly, 3 monthly.
- Backups stored in a separate location, encrypted, per client.
- Quarterly restore drill per client. **RPO ≤ 24 hours (MVP), RTO ≤ 4 hours.**

### 18.4 Monitoring and support
- Uptime monitoring of each client's webhook endpoint; alert JalSetu team on failure.
- Error-rate and outbound-failure alerts.
- WhatsApp quality rating and messaging-tier checks.
- Support channel: a JalSetu support WhatsApp number for suppliers; response target within business hours.

---

## 19. Non-functional requirements

| Area | Requirement |
|------|-------------|
| Latency | Webhook acknowledged in < 1 s; bot reply delivered in < 3 s (p95) under normal load |
| Availability | 99.5% monthly per client instance (MVP) |
| Capacity | Handle at least 50 concurrent conversations and 500 bookings/day per client without degradation |
| Correctness | Zero overbookings; reconciliation job reports no drift |
| Durability | No confirmed booking lost; RPO ≤ 24 h |
| Usability | Booking in ≤ 8 taps for a returning customer; all text ≤ WhatsApp limits; works on low-end Android |
| Localization | All customer-facing text translatable; numbers in Indian format (₹1,500; 10,000 L) |
| Maintainability | Core shared across clients; no per-client forks |
| Cost | Infra cost per client small enough to keep healthy margin on ₹1k–3k/month plans |

---

## 20. Success metrics

**Customer side**
- Booking completion rate (started → confirmed): target ≥ 70%.
- Median time to book: target < 2 minutes.
- Share of bookings made via bot vs phone calls: target ≥ 60% within 2 months of go-live.

**Supplier side**
- Overbooking incidents: 0.
- Reduction in manual calls/messages reported by supplier: target ≥ 50%.
- Weekly active admin usage: supplier opens admin menu at least 5 days a week.
- Orders missed due to no response: near zero.

**Business**
- Pilot: 5–10 suppliers validated; 3 paying pilots.
- Time to onboard a new client: ≤ 5 working days.
- Monthly churn: < 5%.
- Gross margin per client after infra and WhatsApp costs: ≥ 60%.

---

## 21. Business model and pricing

JalSetu is a B2B product sold to individual water suppliers, each with an independent deployment.

### 21.1 Revenue streams
- **One-time setup and deployment fee:** WhatsApp onboarding, configuration, templates, training.
- **Customization charges:** client-specific flows or integrations beyond standard configuration.
- **Monthly maintenance fee:** support, updates, monitoring, backups.
- **Monthly hosting and infrastructure:** bundled or itemised.
- **WhatsApp API usage:** Meta conversation/message charges passed through (at cost or with a small margin).
- **Premium add-ons:** roadmap features sold as upgrades.

### 21.2 Indicative pricing (to validate with suppliers)
| Plan | Setup (one-time) | Monthly | Includes |
|------|------------------|---------|----------|
| Starter | ₹5,000 – ₹8,000 | ₹1,000 – ₹1,500 | MVP features, 1 language, up to ~3 tankers / small slot volume, standard support |
| Growth | ₹10,000 – ₹15,000 | ₹1,500 – ₹2,000 | 2 languages, staff roles, scheduled reports, priority support |
| Pro | ₹18,000 – ₹25,000 | ₹2,500 – ₹3,000 | Premium add-ons bundle (e.g. UPI payments, recurring orders, driver role), customization hours |

WhatsApp API usage is billed separately based on actual usage.

### 21.3 Unit economics notes
- Keep per-client infra cost low (small instance or isolated container plus managed or self-hosted Postgres) so the monthly fee covers infra, support time and margin.
- Utility templates within the customer service window are low-cost; marketing messages are priced higher by Meta and should be sold as a paid add-on.

---

## 22. Phased roadmap (post-MVP)

All roadmap items must still respect the strict constraints (water industry only, WhatsApp only, single-tenant).

### Phase 0 — Validation (before and during MVP build)
- Clickable WhatsApp demo bot with fixed sample data.
- Interviews and demos with 5–10 suppliers; record pricing feedback and must-have features.
- Finalize MVP scope and pricing.

### Phase 1 — MVP (this document, sections 7–19)
- Core booking, slot engine, supplier admin via WhatsApp, text reports, English + 1 Indian language, per-client deployment and backups.

### Phase 2 — Payments, operations and trust
| Feature | Description | Tier |
|---------|-------------|------|
| UPI payments | UPI payment links / QR via a payment gateway (e.g. Razorpay, Cashfree), advance or on-delivery, payment status in booking | Premium |
| Invoices / receipts | GST-ready invoice PDF sent on WhatsApp after delivery | Premium |
| Driver role | Driver numbers receive assigned trips; status buttons (Start, Reached, Delivered, Issue) | Premium |
| Proof of delivery | Driver sends photo / meter reading / customer OTP; stored with booking | Premium |
| Ratings and feedback | Post-delivery 1–5 rating and comment; summary in reports | Standard |
| Reports as PDF / Excel | Daily and monthly reports delivered as WhatsApp documents | Standard |
| Location-pin service-area check | Customer shares location pin; checked against area polygons/radius; saved to address | Standard |

### Phase 3 — Bulk customers and capacity
| Feature | Description | Tier |
|---------|-------------|------|
| Recurring orders | Daily/weekly/custom schedules for housing societies, apartments and construction sites with auto-booking into slots | Premium |
| Credit tracking | Customer-level credit limits, outstanding balance, monthly statements, payment reminders | Premium |
| Fleet management | Tankers as resources (capacity in litres, availability, maintenance); slot capacity derived from fleet and drivers | Premium |
| Peak / dynamic pricing | Seasonal and time-of-day pricing rules, surge in summer months, configured by supplier | Premium |
| Customer broadcasts | Opt-in announcements (offers, supply disruptions) via marketing templates | Premium |

### Phase 4 — Language, voice and intelligence
| Feature | Description | Tier |
|---------|-------------|------|
| More regional languages | Kannada, Tamil, Telugu, Marathi, Gujarati, Bengali, etc. | Standard per language |
| Voice notes | Speech-to-text for customer voice notes in Hindi/regional languages, mapped to booking intents | Premium |
| Natural-language understanding | Free-text booking ("kal subah 10000 litre chahiye") parsed into structured booking | Premium |
| Demand forecasting | Predict daily demand by area and season to suggest slot capacity | Premium |
| Water quality certificates | Supplier uploads TDS / lab test certificates; customers can request the latest certificate in chat; optional per-delivery TDS reading | Premium |

### Phase 5 — Scale the JalSetu business
| Feature | Description |
|---------|-------------|
| Fast onboarding scripts | One-command provisioning from a filled onboarding sheet: infra, DB, config, templates, webhook, smoke tests |
| Fleet-wide release tooling | Staged rollouts, version dashboard for internal team, automated backup verification |
| Supplier self-onboarding via WhatsApp | Guided WhatsApp questionnaire that produces the client config draft |
| Partner / reseller program | Local agents who sell and support JalSetu in their city |

---

## 23. Risks and mitigations

| Risk | Impact | Mitigation |
|------|--------|-----------|
| Meta Business verification or display-name approval delays | Slower onboarding | Start verification on day 1; keep a checklist; use a BSP if needed |
| Template rejection | Notifications blocked | Pre-approved, tested template set per language; utility category wording |
| WhatsApp policy changes or pricing changes | Cost or feature impact | Pass-through pricing; abstract channel adapter; monitor Meta announcements |
| Low digital comfort of suppliers | Low adoption | Simple buttons, local language, text shortcuts, training call, support line |
| Suppliers prefer phone calls with regulars | Partial adoption | Keep "Talk to us" hand-off; supplier can create bookings on behalf of callers (P1/P2) |
| Seasonal demand spikes | Load and capacity issues | Load test to 10× normal; slot cut-offs; queue-based processing |
| Per-client infra cost and ops overhead grow linearly | Margin squeeze | Automate deployments, monitoring and upgrades; lightweight footprint per client |
| Overbooking bug | Trust loss | Atomic DB operations, concurrency tests, nightly reconciliation |
| Data loss | Severe | Daily encrypted backups, restore drills |
| Phone number misuse (staff leaves) | Unauthorized access | Owner can revoke staff instantly; audit logs |

---

## 24. Open questions

1. Will each supplier use a new dedicated number, or migrate their existing business number to the Cloud API (which removes it from the WhatsApp Business app)?
2. Should JalSetu use Meta's Cloud API directly or go through a BSP for easier onboarding and billing in India?
3. Auto-confirm or manual acceptance as the default for most suppliers?
4. Is slot capacity better expressed in trips (MVP assumption) or litres for the pilot suppliers?
5. Which Indian language first for the pilot city?
6. Should suppliers be able to create bookings on behalf of phone-call customers in the MVP (P1 candidate)?
7. Hosting choice: one VPS per client vs isolated containers with separate DBs on shared hardware (both satisfy single-tenant data isolation; decide based on cost and the client's contract).
8. Should WhatsApp API charges be bundled into the monthly fee or billed at cost?
9. Is cash/UPI-on-delivery sufficient for the pilot, or is UPI prepayment needed earlier?

---

## 25. Glossary

| Term | Meaning |
|------|---------|
| Tanker | Truck-mounted water tank used for delivery, typically 5,000–20,000 litres |
| Trip | One tanker delivery to one address |
| Slot | A time window on a date with a fixed booking capacity |
| Capacity | Maximum number of trips that can be booked in a slot |
| Hold | Temporary capacity reservation while a customer confirms |
| WABA | WhatsApp Business Account |
| Cloud API | Meta's hosted WhatsApp Business Platform API |
| Template | Pre-approved message format required for messages outside the 24-hour window |
| 24-hour window | Period after a customer's last message during which free-form replies are allowed |
| BSP | Business Solution Provider for WhatsApp |
| Single-tenant | One deployment (app + database) serving exactly one supplier |
| DPDP Act | India's Digital Personal Data Protection Act, 2023 |
