# Staff onboarding without an email inbox

Owner: Barrels platform. Client acceptance: GAA/GMS.
**Status:** Active reference  
**Last updated:** 2026-12-27

## Create and activate an account

1. Sign in to GMS Admin as a superuser. Open **Users → New account without email**.
2. Enter the person's work identity. Use a separate work account rather than their personal account. The work email is a login identifier; its inbox need not work yet.
3. Set **CMS access** to Writer or Publisher if needed. Writers prepare their own drafts; publishers manage and publish content. A grant alone does not activate an account.
4. Confirm the person's identity through a trusted direct interaction. Tick the confirmation box and select **Create activation link**.
5. Copy the private link and deliver it directly to that person. Treat it like a temporary credential; do not put it in tickets, group chats or logs. It expires in 30 minutes.
6. They open the complete link, choose their own password, and sign in normally. They can then open CMS when its access status is ready.

For an existing account, open **Users → row menu → Manage roles & access**. Account setup explains missing steps. Superusers and established verified accounts use existing sign-in/recovery rather than activation. Existing active, approved staff exempt from email verification can already use their explicit CMS grant without an activation link.

Closing the panel hides the link. **Replace activation link** invalidates the old one; **Revoke activation link** cancels it. No emails are sent by this flow. Email remains unverified until an actual verification flow succeeds; that is shown to administrators but never blocks access or approval. Activation keeps any configured MFA and replaces the password, signs out sessions, and invalidates outstanding challenges.

## Help somebody sign in who cannot receive email codes

Use this when a person cannot get sign-in codes by email: their work mailbox is not live yet, or the address on their account is wrong. A manager can set this up only after the person's email has been verified (they sign in once with the emailed code, which verifies it); for an address nobody has verified, only a superuser can. Otherwise the refusal reads "This person hasn't confirmed their email yet." Sign-in is passwordless by default, so they need a password for this route.

1. Open **Users**, select **Manage** on the person's row, and select **Help this person sign in**. You need the `user.sign_in_setup.issue` permission over them (their department or organisation; split from `user.manage`, #3424, and held by every role that holds `user.manage`) and an authenticator on your account, verified at sign-in. Owners can be set up only by a superuser. A superuser who has not entered an authenticator code in the last few minutes is asked for one before the code is shown. You cannot set up your own account.
2. Do this only with the person beside you, never for somebody who calls or sends a message. Tick the box that says you know them, enter a reason (kept in the audit trail; required unless the person's email is unverified or their password setup is pending; at least 10 characters when the email is verified), and select **Show the code to scan**.
3. They scan the code with the camera of their own phone. It works once, for 24 hours. Without a camera, open the private link under the code on their own device; do not put it in tickets, chats or logs. **Make a new code** replaces it; **Cancel this code** ends it.
4. The person chooses their own password (at least 15 characters) and signs in with their email address and that password. You never see the password, and nothing in the record shows it.

The link does not verify their email address, does not grant roles, departments or app access, and does not change staff approval or CMS access. Those steps stay as described above. The email address on the account is still the sign-in identifier, so get it right first.

Issuance is limited to 20 links per administrator and 5 per person in an hour. Every issue, revoke and completion is written to the account's audit history with ids, the expiry and the reason. The address on the account receives a courtesy email when a link is issued and when the password is set; it never contains the link. Privileged accounts (anyone with a privileged permission, `user.manage` or a key split from it, or a department-manager-or-above role) and anyone holding a permission you lack can be set up only by a superuser, and so can privileged accounts without an authenticator. Owners can be set up only by a superuser. Links are refused for ended employment and inactive accounts; if a person's employment has ended, reinstate or correct their employment record first. Completing the link signs out their existing sessions. It also revokes the API keys the person created, including organisation-wide integration keys, and their Google sign-in links and remembered devices; their authenticator and recovery codes stay. After a link is completed, an administrator should re-issue any organisation-wide API keys the person created, and update the systems that used them. For a person who should not have any access, disable the account rather than issuing a link.

## Add staff in one step

Use this for a person who works for an organisation. Open **Users → Add staff**, or approve a self-registered pending person under **HR → Setup → Staff**: both use the same form and the same action (`POST /api/v1/hr/org/staff`).

1. Enter the person's email (pending people already have one), choose their department and grade, and tick any roles.
2. Select **Add staff** (or **Approve staff access**). One request finds or creates the account by email, saves the department and grade, approves staff access (the manager adding the person is the approval), grants the ordinary staff role and the ticked roles, writes an audit entry and sends a new person an invitation by email. If anything is refused, nothing is saved.
3. The success line says what was done. The invitation works for 7 days and only explains: who added them, as what, and what the organisation will see. They sign in with an emailed code, choose a quick way back in if they want one (this device or a password), and see where they work, whom to ask and what they can do. After 7 days they can still sign in with the same address.

You need `hr.employment.manage`, `user.accounts.create`, `user.roles.assign`, `hr.setup.manage` and `hr.staff.approve_registration` for the organisation (the last one approves the person's staff access; the HR administrator role holds all five; the two `user.*` keys were split from `user.manage`, #3424), and you must be allowed to grant each role you tick (an ordinary manager can grant the staff role only; other roles are a superuser's). A person who already has a Barrels account but is not placed in any organisation can be placed only by a superuser: an organisation administrator gets a refusal and should ask a superuser to add them. Platform and inactive accounts are refused for everyone.

With the `job-roles` switch on, a superuser sees the roles of the chosen job ticked under **Suggested for this job**. High-risk roles are under **Decide separately** and are never ticked. Untick or tick before saving. A role other than the ordinary staff one needs a verified email address, so for a new address add the person without roles first, then confirm the roles under **HR → Setup → Staff** after their first sign-in. The lists are under **HR → Setup → Job roles** ([ADR-0055](../adr/0055-department-grades-suggest-roles.md)). When someone gets another job in the same department, their roles stay until a superuser confirms the change there: roles that came with the old job are ticked under **Take away**, also when the new job gives the same role less widely. Roles given by hand are only named under **Given separately**. A department needs its jobs first: **Jobs from the airport structure** on the same page shows what is missing and adds only what you tick. Do that before you use a ready-made list, because a job that is not there cannot be included by the level above it.

Keep the switch off during an API rollout until all instances check review
revisions. To roll back after saving a job list or grant, turn off the switch
and roll the API back with the expanded schema in place. The downgrade
refuses to drop stored lists or grant history.

Running it again for the same person updates the department and grade, keeps the existing supervisor (it is cleared when the person moves department or the supervisor is no longer an active employee there), grants any role the person does not hold right now, and sends an email only when something changed (a new department or grade, access or a role). It never duplicates a role, and only a move to another department removes roles (see below). Ordinary roles are granted on the person's own records and every other role in the chosen department. Only a role whose permissions a department cannot limit is granted organisation-wide. Moving a person to another department ends their live role assignments in the organisation other than the baseline staff role, because the move re-assigns everything (an older console role that is linked to the account itself stays); a move on the Users page (Manage, Department & employment) also clears the grade, so open HR Setup and choose the grade in the new department; run Add staff again with the roles they need at the new department (an ended role is granted again, not reported as already held). An existing account that is not waiting for approval is also given the ordinary staff role. Roles other than staff need the person's email verified, or an activation that an administrator has finished and recorded; an issued activation link is not enough until the person completes it. For a brand-new person, add them first, let them sign in once with their emailed code, then add the role. A role can also be given on its own, in **Users → Manage roles & access**.

## Staff workflows and current limits

CMS access does not require employment details. For HR workflows, department, employment, staff credentials, approval and relevant balances may still be needed. The access panel explains GMS Admin admission, not every workflow's readiness. HR Setup also offers **New account without email** and refreshes its staff list when the work identity is created. HR Setup brings account activation, staff approval and personnel details into each staff panel. Expand the person, use Account setup to issue an activation link, then refresh onboarding status after they complete it. Save the department and grade, and approve staff access when needed. A page that is older than what is stored is refused with a message (somebody changed the person): the page reads again, what you typed stays, then save once more. Approval needs an active account; an address that is not confirmed is shown, not required. Approval grants only the ordinary staff role.

Record **Work email inbox provisioned** only when the inbox actually works. This operational fact is independent of account activity, email verification, passwords, sessions and permissions. Existing records default to unconfirmed mailbox readiness; account activity is not evidence of an inbox. HR saves preserve account security. Use Users for enabling/disabling accounts, roles and CMS grants. Offboarding a staff account does not affect a separate personal account.

Activation and staff-baseline controls are superuser-only. Explicit department manager and assistant-manager appointments have equal live authority within their department; ordinary staff delegation is bounded by that appointment. See [department authority](../hr/department-authority.md). Privileged MFA uses a disabled-by-default rollout with dedicated encrypted storage; see [the operator guide](privileged-mfa.md) before provisioning keys or enabling enforcement. Existing role grants remain authoritative. No shared temporary passwords, fake mailbox verification, automatic manager privileges, or production SQL edits are needed for this new flow.

## Release acceptance

On staging, create a disposable work account without email, grant Writer, issue a link and activate it. Confirm password sign-in and CMS draft access; publishing must remain denied. Revoke or replace a second link and confirm it fails. Confirm an unrelated department's existing permissions remain unchanged and a public unverified account still cannot enter CMS. Delete only the disposable test account after evidence is recorded. Promote dev → staging → main through the release runbook after checks pass.

## Identify the employer in HR Setup

Choose the employer organisation before configuring departments and staff. With
multiple organisations, HR Setup requires a choice. A superuser can register an
organisation's permanent ID, unique code and display name, or rename its display
name. Registering an identity alone creates no staff membership or app access.

Use the selected organisation's department when saving a person's HR details.
Accounts awaiting employer assignment are shown separately. Saving their first
department establishes that HR context; an email address does not. Existing
employment cannot be transferred between organisations through this setup flow.
Shared shift definitions are explicitly labelled; they do not establish roster
access. Department-only roster authority can read these references but cannot
create, edit or deactivate shared shifts or public holidays. Shared catalogue
edits require a superuser or preserved unscoped legacy authority; organisation-wide
grants cannot change references shared by other employers. The UI fails closed
when the global-access projection is unavailable. Configure actual employer structures rather than copying GAA defaults
into every organisation.

This milestone supplies HR setup context. It does not create Events promoter
membership, a site registry, or a claim that every module is ready for unrestricted
multi-organisation production use. App-specific memberships stay separate from
employment. Validate each module's object and history boundaries before rollout.
