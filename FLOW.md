# App Flow

How a visit moves through the system, from arriving at the gate to anonymization a year later. Feature IDs (FR-xx) point to [FEATURES.md](FEATURES.md). Terms follow [CONTEXT.md](CONTEXT.md).

## Lifecycle of a visit

```mermaid
flowchart TD
    A[Arrives at the main entrance] --> B{Has a phone?}
    B -- Yes --> C[Scans the posted entrance code]
    C --> D[Fills in the form on their phone]
    B -- "No, or a child" --> E[Guard registers them on the dashboard]
    D --> F[Server records the entry time]
    E --> F
    F --> G[Active visit: listed as inside]
    G --> H{How does it end?}
    H -- Visitor scans the exit code --> I[Checked out]
    H -- Guard checks them out --> I
    H -- Still active at closing time --> J[Auto-closed at closing time]
    I --> K[Past visit in the logbook]
    J --> K
    K -- After 1 year --> L[Anonymized: counts kept]
```

A child's visit ends together with their guardian's visit (FR-13).

## 1. Check-in by QR (visitor)

1. **Scan:** the visitor scans the entrance code posted at the gate. It opens the form in the phone's browser, and the link carries the current entrance code (FR-01, FR-08).
2. **Already inside:** if this browser already remembers an active visit, the form shows it first ("Already checked in since 9:12 AM"). The visitor can check that visit out and register again, or register a different person (FR-07).
3. **Fill in:**
   - Full name and contact number.
   - Purpose: Document request, Payment, Enrollment, Appointment, Delivery, or Other.
   - One or more destinations. Choosing Other for the purpose or a destination needs a short description.
   - Person visited, if any.
   - (FR-02)
4. **Submit:** the server checks the entrance code and every field (FR-03, FR-08), records the entry time from its own clock (FR-04), and creates the visit with a secret check-out token.
5. **Confirmation:** the visitor sees their name, destinations and time in. The browser stores the check-out token, so this phone can check them out later (FR-05). One phone can register several people and keeps a token for each (FR-06).

```mermaid
sequenceDiagram
    actor V as Visitor's phone
    participant W as Worker (Hono)
    participant DB as Turso (libSQL)
    V->>W: Open form (entrance code in link)
    W->>DB: Is this the current entrance code?
    W-->>V: Form with purposes and destinations
    V->>W: Submit form + entrance code
    W->>DB: Insert visit (server time, new check-out token)
    W-->>V: Confirmation + check-out token
    Note over V: Browser stores the token
```

## 2. Manual check-in (guard)

1. **Start:** the guard opens manual registration on the dashboard and fills in the same fields (FR-09).
2. **Child:** for a child, the guard picks the guardian's active visit from a list. The child's visit is linked to it and uses the guardian's contact number (FR-10).
3. **Record:** the visit is saved as a manual entry, along with the guard who entered it (FR-11).

## 3. Check-out

**By the visitor**

1. The visitor scans the exit code posted at the gate.
2. The browser sends the exit code and the check-out tokens it remembers.
3. The page lists the active visits on this phone, all ticked. The visitor confirms (FR-12).
4. The server checks out the ticked visits and every child linked to them (FR-13).
5. If the browser remembers no active visit, the page says to see the guard (FR-14). There is no search by name.

**By a guard**

- The guard checks out any visit from the active visitor list (FR-15).
- This is also the fallback for visitors who cleared their browser or switched phones.

**Rules for both** (FR-16)

- A visit can't be checked out twice.
- The exit time can't be earlier than the entry time.

Why check-out works this way: [ADR 0001](docs/adr/0001-checkout-via-posted-exit-code.md).

```mermaid
sequenceDiagram
    actor V as Visitor's phone
    participant W as Worker (Hono)
    participant DB as Turso (libSQL)
    V->>W: Scan exit code: send exit code + stored tokens
    W->>DB: Valid exit code? Which tokens are still active?
    W-->>V: List of active visits, all ticked
    V->>W: Confirm
    W->>DB: Set exit time on the visits and their linked children
    W-->>V: Checked out
    Note over V: Browser forgets those tokens
```

## 4. Staff (guard and admin)

1. **Sign in:** with a username and password. A session cookie keeps them signed in, and every staff page needs it (FR-23).
2. **Dashboard:** today's visit count, active visitors, recent visits, and visits per destination and per purpose (FR-21).
3. **Active list:** a live list of who is inside, with the guardian shown for children. Guards check people out from here (FR-18, FR-15).
4. **Logbook:** search by name and filter by date, purpose, destination, person visited, or auto-closed. Opening a visit shows all its details and any linked children (FR-19, FR-20).

**Admin only**

- **Reports:** a report for a date range and filters, exported as CSV or PDF (FR-22).
- **Accounts:** create, deactivate, change role (FR-24).
- **Destinations:** add, rename, deactivate (FR-25).
- **Closing time:** set it (FR-26).
- **Visit records:** edit or delete visits. Each change is written to the audit log (FR-27).
- **Gate codes:** regenerate and print the entrance and exit codes. The old codes stop working at once (FR-28).

## 5. Scheduled jobs (no one involved)

| When | What happens |
| --- | --- |
| Daily at closing time | Every visit still active is checked out with the closing time as its exit time, and marked auto-closed (FR-17). |
| Daily | Visits older than one year lose their name, contact number and person visited. They still count in reports (FR-29). |
