# Visitor Logbook

Records who enters and leaves the school's main entrance, replacing the handwritten guard logbook.

## Language

### People

**Visitor**:
One person from outside the school (a parent, applicant, alumnus or supplier) entering through the main entrance. Students and employees are not visitors. Every person registers on their own, including children and members of a group.
_Avoid_: Guest, client, walk-in

**Guard**:
Security staff at the main entrance who registers visitors manually and checks them out. Each guard has their own account.
_Avoid_: Security, staff (when the role matters), gate account

### Visits

**Visit**:
One continuous stay on campus by one visitor, from check-in to check-out. Leaving and coming back starts a new visit.
_Avoid_: Entry, log, record

**Destination**:
An office a visitor goes to during a visit, such as the Registrar or the Cashier. One visit can have several destinations.
_Avoid_: Department visited, host

**Purpose**:
Why the visitor came, chosen from a fixed list (Document request, Payment, Enrollment/Admission, Meeting/Appointment, Delivery) or written in under Other.
_Avoid_: Reason, transaction type

**Person visited**:
The name of someone the visitor came to see, if any. Plain text, not a staff account.
_Avoid_: Host, contact person

**Check-in**:
The moment a visit starts: a submitted registration, timed by the server.
_Avoid_: Time in, entry

**Check-out**:
The moment a visit ends: the visitor scans the exit code, or a guard checks them out.
_Avoid_: Time out, exit

**Accompanied by**:
The guardian's active visit that a child's visit is linked to, chosen by the guard. The child's visit uses the guardian's contact number and checks out when the guardian's visit does.
_Avoid_: Companion, parent field

### Codes

**Entrance code**:
The QR code posted at the main entrance that opens the registration form. It changes only when an administrator regenerates it.
_Avoid_: Registration QR, gate QR

**Exit code**:
A second QR code posted at the gate. Scanning it on the way out checks out the visit the visitor's browser remembers.
_Avoid_: Exit QR, personal QR, exit pass

**Active visit**:
A visit that has checked in but not checked out.
_Avoid_: Open visit, inside

**Auto-closed visit**:
A visit the system ended at closing time because nobody checked it out. Its exit time is the closing time, not when the visitor actually left.
_Avoid_: Forced checkout, expired visit

**Closing time**:
The one daily time, set by an administrator, when the main entrance stops admitting visitors and active visits are auto-closed.
_Avoid_: Cutoff, end of day

**Anonymized visit**:
A visit older than one year whose name and contact number have been removed. It still counts in reports.
_Avoid_: Archived visit, deleted visit
