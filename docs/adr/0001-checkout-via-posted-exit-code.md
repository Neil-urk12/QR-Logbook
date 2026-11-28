# Check-out via a posted exit code and the browser's remembered visits

Visitors check out by scanning an exit code posted at the gate. Their browser sends the check-out tokens of the visits it registered, and the guard's active list is the fallback. We chose this because it mirrors check-in, needs no scanner device or per-person stop at the gate, and requires the visitor to be physically at the gate. A "Check out" button on the confirmation page would let people check out while still inside.

## Considered Options

- **Personal exit QR scanned by the guard:** rejected because it needs a guard device and slows the exit line.
- **Check-out button on the confirmation page:** rejected because it makes the active visitor list unreliable.

## Consequences

- Check-out tokens must be unguessable, and the exit code is a regenerable token like the entrance code. Otherwise anyone could check out from outside, or check out other people's visits.
- A visitor who clears their browser or switches browsers has to be checked out by a guard. The public pages never look visits up by name.
- A child registered by a guard is checked out through the guardian's visit (`accompanied_by_visit_id`), not their own browser.
