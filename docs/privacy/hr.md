# Barrels HR: data protection statement

**Status:** Draft for owner approval (#1318)
**Owner:** Barrels Grenada engineering (GAA/GMS own the data they put in it)
**Last updated:** 2026-12-19

Common parts (processing place, other companies, never collected, how to ask): [README.md](README.md). Code: `apps/api/fastapi/src/hr/` (`models.py`, `AGENTS.md`, `register.py`, `retention.py`).

**Who is responsible.** Barrels HR is a Barrels product (ADR-0079). For GAA and GMS staff, GAA (with GMS) owns and controls the data and Barrels processes it under agreement (ADR-0033 amendment, item 1). Another organisation using HR controls its own staff data. HR never reads safety reports (`NEVER_IMPORTS` rule, ADR-0079 decision 9).

| Data | Why | Kept |
| --- | --- | --- |
| Name, email, contact phone (from the account) | To identify staff and notify them | While the account exists; cleared on deletion |
| HR profile: phone, date of birth, nationality, gender, emergency contact name, phone and relationship (`user_profile`) | Staff record and emergency contact | Phone, nationality, gender and emergency contact are cleared on account deletion. Date of birth: see address |
| Home address (`user_address`) | Staff record, statutory pay records | Deleted on account deletion unless the person has an employment record; then 6 years after employment ends (provisional, pending GAA's confirmation; daily job `hr/retention.py`) |
| Employment records: department, grade, status, start and end dates | Roles, roster, pay | Not yet set: never deleted; account deletion anonymises the person and keeps the record |
| Leave requests and balances, roster, attendance and clock punches, timesheets | Leave, rostering, hours | Not yet set: kept, pointing at the anonymous account. Account deletion clears the phone typed on a leave request, the phone on a parking permit and the roster name, and replaces their copies in the audit trail with `[redacted]`; dates, reasons, plate and signed documents stay. The name of who collected a decal goes only when it is the holder's own. Notices that approvers and colleagues got about the person's requests keep their link and lose their words. A file the employer uploaded, such as a roster list, keeps what was in it. The address typed for a leave follows the home address: kept with the employment record, removed by the six-year job with its audit copies |
| Pay inputs, gross pay, deductions, payslips (`hr/payroll`) | Pay input for GAA's payroll of record | Not yet set; financial records follow the law. No NIS number or bank account is stored |
| Terminal punches: device user id and time | Attendance import | Not yet set; never biometric data |
| Documents, signed forms, training records | Staff file, signed forms | Not yet set. Signed forms keep their own copy of the signature picture (`signed_document`) |
| Lessons (`hr.training_level_entry`): how far a person came in a lesson, the date, who taught and who recorded it, and the reason when it was withdrawn; the lesson paths a person is on (`hr.training_path_member`); how many check questions of a lesson they had right, when and how often they tried, which version of the questions it was, never which answers (`hr.training_check_result`) | So the department knows who can do a task and who may teach it | Not yet set: the same as training records. After account deletion the rows point at the anonymous account |
| Saved signature (`saved_signature`) | So the person can sign again | Deleted on account deletion (the person can also delete it at any time); signed forms stay and still verify, with everything written in them (a leave or permit form keeps its phone number and address) |
| Read and sign: when a person opened a document, and their name, account, department and the time of confirming | Proof that staff were told | Not yet set: kept with the document after a person leaves, also after the account is anonymised |
| Change history of these records (`audit_entry`) | Accountability | Not yet set: 7 years (owner decision) against 10 years minimum (data-architecture.md). Values of deleted fields are replaced with `[redacted]` |

**Who can see it.** Each person sees their own record. Access to others is by key, scoped to the person's organisation and department (`docs/hr/organisation-boundary.md`, which says it is not a complete multi-tenant isolation guarantee): for example `hr.employment.manage` (employment), `roster.view`, `timesheet.read.department`, `leave.request.action`, `hr.payroll.read.self`, `hr.payroll.read.department` and `hr.payroll.read.amounts` (pay), `hr.training.read.department`, `hr.training.manage`, `hr.training_levels.record` and `hr.training_levels.withdraw` (lesson levels, check results and how often somebody tried; the first two also all training and a person's lesson record to print), `hr.read_sign.read` (who confirmed a document), `hr.document.read.department` (documents), `audit.view_sensitive` (old values in the change history). The key `hr.document.read.restricted` exists but is not checked today: restricted documents (medical, disciplinary, appraisal) cannot be read through the API by anyone (`hr/documents/access.py`). Without a key, somebody who can teach a lesson sees the name, the level in that lesson, the day and who taught it, and the newest result of its check questions, of the colleagues in their own department who need it. Special duties are appointed separately (`docs/hr/department-authority.md`).

**Other companies.** Resend (leave, roster and timesheet emails). Payroll runs in GAA's own system (HrPlus), which receives pay inputs by the organisation's own export, not from a Barrels vendor. No HR data goes to analytics or Sentry.

**Asking for deletion.** A person cannot delete their account while an employment record is live (403 until HR ends the employment). After that, **Delete my account** anonymises it as above. A copy or correction of staff data: ask the organisation's HR team, which decides; Barrels carries it out for the organisation.

**Not yet set:** retention for employment, leave, attendance, pay, documents and training records, and the audit period. These are for GAA to confirm, and for the owner to approve here.
