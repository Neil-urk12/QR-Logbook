# Features

Every feature the system must have, taken from the functional requirements (FR-01 to FR-29) in the [proposal](https://claude.ai/artifact/NrgCzBUT1uLRSCNgRcKe6y). Tick a box when the feature is built and tested. Terms follow [CONTEXT.md](CONTEXT.md). For how the features connect, see [FLOW.md](FLOW.md).

## Who can do what

| Action | Visitor | Guard | Admin |
| --- | --- | --- | --- |
| Open the form by scanning the entrance code | Yes | Yes | Yes |
| Submit a registration | Yes | Yes (manual entry and children) | Yes |
| Check out | Own visits, by scanning the exit code | Any visit | Any visit |
| View active visitors | No | Yes | Yes |
| Search and filter the logbook | No | Yes | Yes |
| View the dashboard and statistics | No | Yes | Yes |
| Generate and export reports | No | No | Yes |
| Edit or delete visit records | No | No | Yes |
| Manage accounts and destinations | No | No | Yes |
| Set the closing time | No | No | Yes |
| Regenerate the entrance and exit codes | No | No | Yes |

## Visitor registration

- [x] **FR-01:** Scanning the entrance code opens the registration form in the phone's browser. No app to install.
- [x] **FR-02:** The form asks for full name, contact number, purpose, one or more destinations, and an optional person visited. Purpose and destinations come from lists. Choosing Other for either needs a short description.
- [x] **FR-03:** Submissions with missing required fields or a bad contact number are rejected, and the visitor is told what to fix.
- [x] **FR-04:** The entry time comes from the server clock, not the phone.
- [x] **FR-05:** After submitting, the visitor sees their name, destinations and time in. The browser remembers the visit for check-out.
- [x] **FR-06:** One phone can register several people. The browser remembers each visit.
- [x] **FR-07:** If the browser already remembers an active visit, the form shows it first ("Already checked in since 9:12 AM"), with a button to check it out and register again. Someone else can still register on the same phone.
- [x] **FR-08:** The form only accepts submissions that carry the current entrance code, so regenerating the code disables old printed copies.

## Manual registration

- [x] **FR-09:** Guards can register a visitor from the dashboard with the same fields.
- [x] **FR-10:** To register a child, the guard picks the guardian's active visit from a list. The child's visit is linked to it and uses the guardian's contact number.
- [x] **FR-11:** Each visit records whether it came from the QR form or manual entry, and which guard entered it.

## Check-out

- [x] **FR-12:** Scanning the exit code lists the active visits this browser remembers, all ticked. The visitor confirms to check them out.
- [x] **FR-13:** Checking out a visit also checks out every child visit linked to it.
- [x] **FR-14:** If the browser remembers no active visit, the page tells the visitor to see the guard. Public pages never search visits by name.
- [x] **FR-15:** Guards can check out any active visit from the active visitor list.
- [x] **FR-16:** A visit can't be checked out twice, and the exit time can't be earlier than the entry time.
- [ ] **FR-17:** At closing time, every visit still active is checked out with the closing time as its exit time, and marked auto-closed.

## Monitoring and logbook

- [x] **FR-18:** Guards see a live list of active visits: name, purpose, destinations, time in and, for a child, the guardian.
- [x] **FR-19:** Guards can search the logbook by name and filter by date range, purpose, destination, person visited, and whether the visit was auto-closed.
- [x] **FR-20:** Guards can open a visit to see all its details, including who registered it, who checked it out, and any linked children.

## Dashboard and reports

- [x] **FR-21:** The dashboard shows today's visit count, current active visitors, recent visits, and visits per destination and per purpose.
- [x] **FR-22:** Admins can generate a report for a date range and filters, view it on screen, and export it as CSV or PDF.

## Administration

- [x] **FR-23:** Guards and admins sign in with their own username and password. Every guard and admin page needs a signed-in account.
- [x] **FR-24:** Admins can create accounts, deactivate them and change their role.
- [x] **FR-25:** Admins can add, rename and deactivate destinations.
- [x] **FR-26:** Admins can set the closing time.
- [x] **FR-27:** Admins can edit or delete visits. Every change goes into the audit log.
- [x] **FR-28:** Admins can regenerate and print the entrance and exit codes. Old codes stop working at once.
- [ ] **FR-29:** Visits older than one year are anonymized: name, contact number and person visited are removed, and the visit still counts in reports.

## Quality requirements

- [ ] **Usability:** a first-time visitor finishes registration on a phone in under a minute. Small screens, large tap targets, no account or app.
- [ ] **Performance:** the form and dashboard load quickly on mobile data. The active list shows a new check-in or check-out within a few seconds.
- [ ] **Security:**
  - Passwords are stored as salted hashes, and staff sessions expire after inactivity.
  - All traffic uses HTTPS. Inputs are validated on the server, and queries are parameterized.
  - Public submissions are rate-limited.
  - Staff login is rate-limited and accounts lock after repeated failures.
- [ ] **Privacy:** the form shows a short privacy notice. Only signed-in staff see visitor details, and only admins can export. The design supports compliance with the Data Privacy Act of 2012 (RA 10173).
- [ ] **Reliability:** times come from the server clock. The database is backed up on a schedule. A failed submission tells the visitor to retry or see the guard.
- [ ] **Availability:** hosted on Cloudflare Workers. A paper logbook stays at the entrance for outages.
- [ ] **Compatibility:** the form works in current Chrome, Safari and Firefox on Android and iOS. The dashboard works on desktop browsers and tablets.
- [ ] **Maintainability:** the code is in version control, with automated tests for check-in, check-out and access control.

## Not included

- Students and employees aren't logged. Only visitors from outside the school are.
- Only the school main entrance is covered in the pilot.
- No email field, and no public search of visits by name.
- No personal exit QR and no check-out button on the confirmation page (see [ADR 0001](docs/adr/0001-checkout-via-posted-exit-code.md)).
