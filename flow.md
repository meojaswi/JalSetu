# JalSetu: Software Flows

Source: [PRD.md](PRD.md) · Related: [plan.md](plan.md), [decisions.md](decisions.md)

This file describes how the software behaves. Where the PRD is silent or ambiguous, the behaviour here follows a decision marked `D-xxx`.

## Contents

1. System overview
2. Inbound message pipeline
3. Message routing
4. Customer flows
5. Booking transaction
6. Booking and slot states
7. Supplier flows
8. Human hand-off
9. Outbound notifications
10. Scheduled jobs
11. Failure handling
12. Onboarding and release

---

## 1. System overview

One copy of this stack per supplier. Nothing in the request path is shared.

```mermaid
flowchart LR
    C["Customer WhatsApp"] <--> M["Meta Cloud API"]
    S["Supplier WhatsApp"] <--> M
    M -->|webhook| W["Webhook receiver"]
    subgraph Client["Client X deployment"]
        W --> Q[("Job queue")]
        Q --> R["Router"]
        R --> CE["Conversation engine"]
        R --> AH["Admin handler"]
        CE --> BE["Booking engine"]
        AH --> BE
        BE --> DB[("PostgreSQL")]
        BE --> OB[("Outbox")]
        CE --> OB
        AH --> OB
        SCH["Scheduler"] --> BE
        SCH --> OB
        OB --> OS["Outbound sender"]
        CFG["Config and i18n"] -.-> CE
        CFG -.-> AH
        CFG -.-> BE
    end
    OS --> M
    DB --> BK["Encrypted off-site backups"]
```

The queue and outbox are tables in the same PostgreSQL database (D-012).

---

## 2. Inbound message pipeline

```mermaid
sequenceDiagram
    participant M as Meta
    participant W as Webhook receiver
    participant DB as Database
    participant J as Worker
    participant O as Outbound sender

    M->>W: POST webhook
    W->>W: Verify X-Hub-Signature-256
    alt Signature invalid
        W-->>M: 401
    else Signature valid
        W->>DB: Insert message ID and job in one transaction
        alt Duplicate message ID
            W-->>M: 200, ignore
        else New message
            W-->>M: 200 within 1 s
            J->>DB: Take job and lock the user
            J->>DB: Load user, role, conversation
            J->>J: Route and handle
            J->>DB: Save state, booking changes, outbox rows
            J->>DB: Mark message processed
            O->>DB: Read outbox
            O->>M: Send reply
        end
    end
```

Rules:
- If the database write fails, return an error so that Meta retries.
- One message per user is processed at a time, in arrival order (D-018).
- Status webhooks (sent, delivered, read, failed) update `outbound_messages` and skip routing.

---

## 3. Message routing

```mermaid
flowchart TD
    A["Inbound message"] --> B{"Rate limit exceeded?"}
    B -->|yes| X["Drop and log"]
    B -->|no| C{"User blocked?"}
    C -->|yes| X
    C -->|no| D["Update last_inbound_at"]
    D --> E{"STOP or delete my data?"}
    E -->|yes| P["Privacy flow"]
    E -->|no| F{"Admin number?"}
    F -->|yes| G{"Admin mode?"}
    G -->|"admin (default)"| ADM["Admin handler"]
    G -->|customer test| CUS
    F -->|no| H{"Hand-off active?"}
    H -->|yes| HF["Forward to supplier, no bot reply"]
    H -->|no| CUS["Customer conversation engine"]
```

### Customer input resolution order

1. **Button or list reply.** The payload ID carries flow ID, step and value. If the flow ID is old, reply "That option has expired" and show the current step (D-022).
2. **Global keyword** (`hi`, `menu`, `book`, `cancel`, `status`, `help`, and Hindi equivalents).
3. **Expected free text** for the current step (name, address, cancel reason).
4. **Unsupported media** (voice, image, location): acknowledge and repeat the current step.
5. **Anything else:** gentle nudge with the main menu. If a flow is active, repeat the current step.

`cancel` during a booking draft abandons the draft. `cancel` outside a flow opens the list of cancellable bookings.

Admins type `customer` to enter test mode and `admin` to return. Test bookings are flagged and excluded from reports (D-028).

---

## 4. Customer flows

### 4.1 First contact and main menu

```mermaid
flowchart TD
    A["First message"] --> B{"More than one language?"}
    B -->|yes| L["Choose language"]
    B -->|no| N
    L --> N["Privacy notice link, ask name"]
    N --> MM["Main menu: Book Tanker, My Bookings, More"]
    MM --> BK["Booking flow"]
    MM --> MB["My bookings"]
    MM --> MORE["More list"]
    MORE --> ST["Check status"]
    MORE --> PR["Prices"]
    MORE --> AR["Service areas"]
    MORE --> HU["Talk to us"]
    MORE --> LG["Change language"]
```

Outside operating hours, the menu is preceded by the closed message. Booking for future dates stays available.

### 4.2 Booking flow

```mermaid
flowchart TD
    S["Book Tanker"] --> LIM{"Active booking limit reached?"}
    LIM -->|yes| LIMM["Explain and show My Bookings"]
    LIM -->|no| Q["1. Quantity list with prices"]
    Q --> AD["2. Saved address or New address"]
    AD -->|saved| DT
    AD -->|new| ADT["Type address"] --> AR["3. Choose area"]
    AR -->|"Other / not listed"| DEC["Polite decline or hand-off"]
    AR --> DT["4. Today, Tomorrow, Pick date"]
    DT --> SL{"Slots available?"}
    SL -->|no| NX["Offer next 3 dates with availability"] --> DT
    SL -->|yes| SLL["5. Slot list with remaining count"]
    SLL --> H["Place hold"]
    H -->|slot full| SLL
    H --> SUM["6. Summary and price"]
    SUM --> CF{"7. Confirm, Change, Cancel"}
    CF -->|Change| REL["Release hold"] --> CH["Pick field to change"]
    CH --> Q
    CH --> AD
    CH --> DT
    CF -->|Cancel| REL2["Release hold, show menu"]
    CF -->|Confirm| V["8. Validate and book"]
    V -->|"capacity lost"| SLL
    V -->|auto mode| OK["9. CONFIRMED: send booking ID, alert supplier"]
    V -->|manual mode| PD["9. PENDING: request received, alert supplier"]
```

Notes:
- A saved address already has an area, so step 3 is skipped (the area is re-checked as active).
- Areas and past bookings can exceed the 10-row list limit. Show 9 rows plus "More" (D-023).
- With holds turned off, no capacity is taken until step 8.
- If the hold expired before "Confirm", try to reserve again. If that fails, show other slots.
- If the price changed after the summary, show a new summary before booking (D-026).
- After 30 minutes of inactivity the session expires and any hold is released.

### 4.3 My bookings

```mermaid
flowchart TD
    MB["My Bookings"] --> L["Upcoming list and Past bookings"]
    L --> D["Booking detail with status"]
    D --> A{"Allowed actions"}
    A --> RS["Reschedule"]
    A --> CN["Cancel"]
    A --> CT["Contact supplier"]
```

Only actions that are valid now are shown. If a policy window has closed, offer "Contact supplier".

### 4.4 Cancel

```mermaid
flowchart TD
    A["Cancel"] --> B{"Status and time window allow it?"}
    B -->|no| N["Explain policy, offer Contact supplier"]
    B -->|yes| R["Choose reason"]
    R --> C["Confirm"]
    C --> T["Transaction: CANCELLED, release capacity, log event, queue messages"]
    T --> D["Tell customer and alert supplier"]
```

The window is re-checked inside the transaction.

### 4.5 Reschedule

```mermaid
flowchart TD
    A["Reschedule"] --> B{"Within window and under max count?"}
    B -->|no| N["Explain policy"]
    B -->|yes| D["Choose date and slot"]
    D --> S["Show old and new, confirm"]
    S --> T{"Transaction: reserve new, release old"}
    T -->|"new slot full"| F["Old booking unchanged, offer other slots"] --> D
    T -->|success| M{"Confirmation mode"}
    M -->|auto| OK["Stays CONFIRMED"]
    M -->|manual| P["Becomes PENDING again"]
    OK --> NT["Notify customer and supplier"]
    P --> NT
```

The booking keeps its code and booked price (D-025, D-027).

### 4.6 Privacy requests

- `STOP`: no further non-essential messages. Updates for already active bookings continue until they close.
- `delete my data`: confirm, then anonymise personal fields and delete addresses and chat payloads. Booking figures are kept for business records. If active bookings exist, they must be cancelled or completed first (D-029).

The worker commits each customer turn with its conversation state, booking changes, and queued replies in one database transaction. After erasure, it sends the final acknowledgement from memory so the erased number stays out of the queue.

---

## 5. Booking transaction

```mermaid
sequenceDiagram
    participant CE as Conversation engine
    participant BE as Booking engine
    participant DB as PostgreSQL

    CE->>BE: confirm(draft, idempotency key)
    BE->>DB: BEGIN
    BE->>DB: Lock customer row
    BE->>DB: Find booking by idempotency key
    alt Already confirmed
        DB-->>BE: Existing booking
        BE->>DB: COMMIT
        BE-->>CE: Same booking
    else Hold exists
        BE->>BE: Check rules
        BE->>DB: HELD to CONFIRMED or PENDING
    else No hold
        BE->>BE: Check rules
        BE->>DB: UPDATE slot if OPEN, below capacity, before cut-off
        alt 0 rows updated
            BE->>DB: ROLLBACK
            BE-->>CE: Slot unavailable
        else 1 row updated
            BE->>DB: Insert booking
        end
    end
    BE->>DB: Insert booking_event and outbox rows
    BE->>DB: COMMIT
    BE-->>CE: Success
```

Core statement (D-020):

```sql
UPDATE slots
SET booked_count = booked_count + 1,
    status = CASE WHEN booked_count + 1 >= capacity THEN 'FULL' ELSE status END,
    version = version + 1
WHERE id = :slot_id
  AND status = 'OPEN'
  AND booked_count < capacity
  AND starts_at - make_interval(mins => :cutoff) > now();
```

Reschedule locks both slot rows in ID order to avoid deadlocks.

Engine details (milestone 1.3):
- Lock order is always customer row, then booking, then slots in ID order. Deadlocks are retried.
- A hold row gets an internal key. The Confirm button's idempotency key is written to the booking at confirmation, so a repeated Confirm finds it.
- If the hold timed out or no longer matches the draft, it becomes `EXPIRED` and confirm tries a fresh reservation. That creates a new booking row.
- The booking window is today plus `booking_window_days - 1` days, in the client time zone.
- A customer can cancel a `PENDING` request at any time. The cancellation window applies to `CONFIRMED` bookings only. Admins can cancel `PENDING`, `CONFIRMED` and `DISPATCHED` at any time.
- Admin reschedules skip the customer window and count limits and do not need re-approval.
- A reschedule that keeps the state still writes a `booking_events` row (`CONFIRMED` to `CONFIRMED`, reason `rescheduled`, old and new slot in `metadata`).
- The engine records each transition. The caller queues notifications in the same transaction, including the approval expiry job.

---

## 6. Booking and slot states

### 6.1 Booking state machine

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> HELD: summary shown
    DRAFT --> CONFIRMED: holds off, auto
    DRAFT --> PENDING: holds off, manual
    HELD --> CONFIRMED: confirm, auto
    HELD --> PENDING: confirm, manual
    HELD --> EXPIRED: timeout or abandoned
    PENDING --> CONFIRMED: supplier accepts
    PENDING --> REJECTED: supplier rejects
    PENDING --> EXPIRED: approval timeout
    PENDING --> CANCELLED: cancelled
    CONFIRMED --> PENDING: reschedule, manual
    CONFIRMED --> DISPATCHED
    CONFIRMED --> DELIVERED: dispatch step skipped
    CONFIRMED --> FAILED
    CONFIRMED --> CANCELLED
    DISPATCHED --> DELIVERED
    DISPATCHED --> FAILED
    DISPATCHED --> CANCELLED: supplier only
    DELIVERED --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
    REJECTED --> [*]
    EXPIRED --> [*]
```

`DRAFT` lives only in the conversation context and has no booking row (D-021).

| State | Uses capacity |
|---|---|
| HELD, PENDING, CONFIRMED, DISPATCHED, DELIVERED, FAILED | Yes |
| DRAFT, CANCELLED, REJECTED, EXPIRED | No |

Any transition not shown is refused. Every transition writes a `booking_events` row.

### 6.2 Slot states

```mermaid
stateDiagram-v2
    [*] --> OPEN
    OPEN --> FULL: count reaches capacity
    FULL --> OPEN: booking released or capacity raised
    OPEN --> DISABLED: supplier disables
    FULL --> DISABLED: supplier disables
    DISABLED --> OPEN: enabled with space
    DISABLED --> FULL: enabled with no space
    OPEN --> CLOSED: slot is past
    FULL --> CLOSED: slot is past
    DISABLED --> CLOSED: slot is past
```

- Releasing a booking never reopens a `DISABLED` or `CLOSED` slot.
- Cut-off is checked at read and reserve time. It does not depend on a job changing the status.

---

## 7. Supplier flows

### 7.1 Admin menu

```mermaid
flowchart TD
    M["Admin menu"] --> T["Today's Orders"]
    M --> S["Slots"]
    M --> MORE["More"]
    MORE --> PA["Pending Approvals"]
    MORE --> US["Update Status"]
    MORE --> PR["Pricing"]
    MORE --> AH["Areas and Hours"]
    MORE --> RP["Reports"]
    MORE --> BM["Bot Messages"]
    MORE --> ST["Staff"]
    MORE --> SE["Settings"]
```

Menu rows are filtered by role, and the permission is checked again when the action runs.

Admin previews expire and are tied to the supplier session. Confirming a preview rechecks the role and current record. In customer test mode, the supplier uses a separate test profile tied to their account.

### 7.2 Orders and status

```mermaid
flowchart TD
    O["Orders: today, upcoming, completed, search"] --> D["Order detail"]
    D --> A{"Valid actions for state and role"}
    A -->|PENDING| AC["Accept or Reject with reason"]
    A -->|CONFIRMED| DI["Dispatched, Delivered, Failed, Cancel"]
    A -->|DISPATCHED| DL["Delivered, Failed, Cancel"]
    A --> CALL["Show customer phone"]
    AC --> TX["Transition, log, notify customer"]
    DI --> TX
    DL --> TX
```

Order detail uses a list message because there can be more than three actions. If two admins act on the same order, the second sees the current status.

### 7.3 Manual acceptance

```mermaid
sequenceDiagram
    participant C as Customer
    participant J as JalSetu
    participant A as Admin

    C->>J: Confirm
    J-->>C: Request received
    J->>A: New request, Accept or Reject
    alt Accepted
        A->>J: Accept
        J-->>C: booking_accepted
    else Rejected
        A->>J: Reject with reason
        J-->>C: booking_rejected, capacity released
    else No answer
        J->>A: Approval about to expire
        J-->>C: Request expired, offer to rebook
    end
```

Expiry is the earlier of the manual expiry time and the slot start (D-043).

### 7.4 Slot management

```mermaid
flowchart TD
    S["Slots"] --> V["View date"]
    S --> C["Create slot"]
    S --> G["Generate from template"]
    V --> E["Edit capacity"]
    V --> T["Enable or disable"]
    E --> CHK{"New capacity at least booked count?"}
    CHK -->|no| BL["Block and warn"]
    CHK -->|yes| SV["Save and recalculate status"]
    S --> DD["Disable whole day"]
    DD --> HAS{"Active bookings?"}
    HAS -->|no| DIS["Disable slots"]
    HAS -->|yes| CH{"Keep or cancel?"}
    CH -->|keep| DIS
    CH -->|cancel| CF["Ask reason and confirm count"] --> CAN["Disable, cancel, notify each customer"]
```

Generation never changes an existing slot, and skips holidays.

Closing a day prevents new bookings and template generation for that date. Reopening the day preserves any individual slot disables. The cancel option checks the affected order count again before cancelling and queuing customer updates.

### 7.5 Pricing, areas, hours, copy, staff

All follow the same pattern: **choose item → enter new value → validate → preview → confirm → save and audit**.

- Price changes affect new bookings only.
- Removing an area deactivates it. Existing bookings are unaffected.
- Adding a holiday on a date with bookings leads into the keep-or-cancel step.
- Only the owner manages staff. The last owner cannot be removed. Revocation is immediate.

### 7.6 Quick commands

| Command | Action |
|---|---|
| `today`, `tomorrow` | Orders for that day |
| `slots 05-12` | Slots for 5 December (DD-MM) |
| `order SG-1042` | Order detail |
| `deliver SG-1042` | Mark delivered |
| `cancel SG-1042 <reason>` | Cancel after confirmation |
| `reply <booking ID or phone> <message>` | Relay to customer |
| `report today`, `report month` | Reports |
| `close today` | Disable the day |
| `help` | Command list |

The prefix is the client's booking code.

---

## 8. Human hand-off

```mermaid
sequenceDiagram
    participant C as Customer
    participant J as JalSetu
    participant A as Admin

    C->>J: Talk to us
    J-->>C: Team notified, bot paused
    J->>A: Hand-off request
    C->>J: Free text
    J->>A: Forwarded message
    A->>J: reply 98xxxxxx21 We can come at 4 PM
    alt Customer window open
        J-->>C: Message from business number
    else Window closed
        J-->>A: Cannot send, please call the customer
    end
    Note over J: Ends on timeout, admin done command, or customer typing menu
```

Any held slot is released when a hand-off starts. Forwarding to admins also respects each admin's 24-hour window; if it is closed, only the alert template is sent.

---

## 9. Outbound notifications

```mermaid
flowchart TD
    E["Event"] --> O["Outbox row with dedupe key"]
    O --> W{"Recipient window open?"}
    W -->|yes| F["Free-form or interactive message"]
    W -->|no| T["Approved template"]
    F --> S["Send"]
    T --> S
    S --> R{"Result"}
    R -->|success| OK["Mark sent, track status webhooks"]
    R -->|transient error| RT["Backoff, 3 retries over 10 minutes"] --> S
    RT -->|exhausted| DLQ["Dead letter and alert"]
    R -->|permanent error| PE["Log, no retry, alert supplier if booking-critical"]
```

| Event | Customer | Admins | Template |
|---|:---:|:---:|---|
| Booking confirmed | ✓ | ✓ | `booking_confirmed`, `supplier_new_booking` |
| Request pending | ✓ | ✓ | `booking_pending`, `supplier_new_booking` |
| Accepted / rejected | ✓ | | `booking_accepted`, `booking_rejected` |
| Reminder | ✓ | | `delivery_reminder` |
| Dispatched | ✓ | | `out_for_delivery` |
| Delivered | ✓ | | `delivered` |
| Failed | ✓ | | `delivery_failed` |
| Cancelled by customer | ✓ | ✓ | `supplier_booking_cancelled` |
| Cancelled by supplier | ✓ | | `booking_cancelled_by_supplier` |
| Rescheduled | ✓ | ✓ | `reschedule_confirmed`, `supplier_booking_rescheduled` |
| Hand-off request | | ✓ | `supplier_handoff_request` |
| Approval expiring | | ✓ | `supplier_approval_expiring` |
| Approval expired | ✓ | | `booking_expired` |
| Slot nearly full / day full | | ✓ | `supplier_slot_alert` |
| Daily summary | | ✓ | `supplier_daily_summary` |
| Booking-critical message permanently failed | | ✓ | `supplier_delivery_failure` |

Reminder keys include the booking, reschedule count, and configured lead time. Before delivery, the worker rechecks the booking status and slot. Supplier failure alerts cover both terminal send errors and failed delivery webhooks. Alerts and summaries use a unique key per recipient. A provider acceptance followed by a local crash can still yield a duplicate on retry.

---

## 10. Scheduled jobs

| Job | Frequency | Action |
|---|---|---|
| Slot generation | Daily after midnight, and on startup | Fill the rolling booking window |
| Hold expiry | Every minute | `HELD` to `EXPIRED`, release capacity |
| Approval expiry | Every minute | Warn admins, then expire `PENDING` |
| Session expiry | Every 5 minutes | Reset idle conversations and hand-offs |
| Reminders | Every 5 minutes | Queue due reminders once |
| Slot closing | Every 15 minutes | Past slots to `CLOSED` |
| Daily summary | At configured time | Send to configured admins |
| Reconciliation | Nightly | Compare counters with bookings, alert on drift |
| Retention | Nightly | Purge old chat data |
| Backup | Daily | Encrypted off-site backup |

All jobs are safe to run twice. Times use the client time zone.

---

## 11. Failure handling

| Failure | Behaviour |
|---|---|
| Duplicate webhook | Ignored by message ID |
| Worker crash mid-job | Job retried; transaction and dedupe keys prevent repeats |
| Repeated job failure | Dead letter, alert, apology with "Talk to us" |
| Database down | Webhook returns error, Meta retries, uptime alert |
| Meta API down | Outbox retries; booking state is already saved |
| Double-tapped Confirm | One booking |
| Out-of-order or old button | "Expired option" and current step |
| Reconciliation drift | Alert operator; fix manually, no silent correction |
| Server down for long | Operator informs supplier, who falls back to phone |

---

## 12. Onboarding and release

```mermaid
flowchart LR
    A["Discovery"] --> B["WhatsApp setup and verification"]
    B --> C["Template approval"]
    C --> D["Client config and validation"]
    D --> E["Deploy script"]
    E --> F["Smoke test"]
    F --> G["Owner training"]
    G --> H["Go live, 7 days hypercare"]
```

Release: tag a version → CI runs tests → staging → canary client (back up first) → observe → upgrade other clients one at a time. Roll back by redeploying the previous tag; migrations stay backward compatible.
