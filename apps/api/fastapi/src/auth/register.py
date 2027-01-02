"""What the auth module adds to the app (ADR-0031 manifest).

Routers, permission keys and the account analytics source. Its models
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, EventDef, Mount, PermissionDef

DOMAIN = Domain(
    name="auth",
    registrations=("src.auth.analytics_source",),
    personal_data="src.auth.personal_account:about",
    mounts=(
        Mount("auth.login", "src.auth.routers.login:router"),
        Mount("auth.users", "src.auth.routers.users:router"),
        Mount("auth.twofa", "src.auth.routers.twofa:router"),
        Mount("auth.roles", "src.auth.routers.roles:router"),
        Mount("auth.permissions", "src.auth.routers.permissions:router"),
        Mount("auth.org_roles", "src.auth.routers.org_roles:router"),
        Mount("auth.role_assignments", "src.auth.routers.role_assignments:router"),
        Mount("auth.admin", "src.auth.routers.admin:router"),
        Mount("auth.browser", "src.auth.browser:router"),
        Mount("auth.onboarding", "src.auth.onboarding_router:router"),
        Mount("auth.modern", "src.auth.modern:router"),
        Mount("auth.session_lock", "src.auth.routers.session_lock:router"),
        Mount("auth.closed_accounts", "src.auth.routers.closed_accounts:router"),
        Mount("auth.passkeys", "src.auth.passkeys.router:router"),
        Mount("auth.app", "src.auth.app_router:router"),
        Mount("auth.account_apps", "src.auth.app_router:account_router"),
        Mount("auth.role_configuration", "src.auth.routers.governance:roles_router"),
        Mount("auth.governance", "src.auth.routers.governance:router"),
    ),
    # Published through the outbox by ``profile_completed.py`` (#3796).
    events=(
        EventDef(
            "auth.profile_completed", "src.auth.profile_completed:ProfileCompleted"
        ),
    ),
    permissions=(
        # Accounts — delegated administration (superuser-only actions are enforced
        # in routes: granting superuser, editing role/permission definitions)
        PermissionDef(
            "user.manage",
            "Manage staff profiles in scope and delegate bounded ordinary roles; global account security requires a superuser",
            risk="privileged",
        ),
        # One key per account-administration action, split from user.manage (#3424,
        # D2). Each copies its risk, so two-step sign-in never drops; migration
        # usermanagesplits20261212 copies them to every role holding user.manage.
        PermissionDef(
            "user.accounts.create",
            "Create an account for a person (with Add staff, in the organisation you administer); global account creation stays superuser-only",
            risk="privileged",
        ),
        PermissionDef(
            "user.accounts.deactivate",
            "Deactivate an account; still superuser-only until an organisation route uses it",
            risk="privileged",
        ),
        PermissionDef(
            "user.roles.assign",
            "Grant and revoke ordinary staff roles in your scope, never above your own access",
            risk="privileged",
        ),
        PermissionDef(
            "user.sign_in_setup.issue",
            "Issue or cancel a one-use sign-in setup link for an account in your scope (needs a two-step session)",
            risk="privileged",
        ),
        # Account onboarding (#3424 slice 2): were superuser-only. A superuser holds every
        # global key; no default role holds these. A holder who is not a superuser needs an
        # MFA session. Issuing an activation link and vouching stay superuser-only.
        PermissionDef(
            "user.onboarding_accounts.create",
            "Create an account for a person to activate, without choosing their password (needs two-step sign-in)",
            risk="elevated",
        ),
        PermissionDef(
            "user.onboarding.read",
            "See whether an account is activated and what blocks its staff and content access (needs two-step sign-in)",
            risk="elevated",
        ),
        PermissionDef(
            "user.activation.revoke",
            "Revoke an account's outstanding activation links (needs two-step sign-in)",
            risk="elevated",
        ),
        PermissionDef(
            "user.verification.resend",
            "Send an account its verification email again (audited with a reason; needs two-step sign-in)",
            risk="elevated",
        ),
        PermissionDef(
            "cms.access.assign",
            "Choose an account's content (CMS) access: writer, publisher or none (needs two-step sign-in and a fresh step-up)",
            risk="elevated",
        ),
        PermissionDef(
            "user.username.change",
            "Change another person's username after their self-service window (audited, needs a fresh step-up sign-in)",
        ),
        # Roles an organisation administrator may assign (#3424, B3). Global key held
        # per organisation; the list is capped by the caller's own delegation ceiling.
        PermissionDef(
            "auth.roles.read",
            "List the roles you may assign in the organisation you administer (never roles above your own access)",
        ),
        # Role definitions (#3424 B3): were superuser-only with step-up. A superuser holds
        # every global key; granted to nobody by default.
        PermissionDef(
            "auth.roles.create",
            "Create a role definition in the admin console (needs two-step sign-in and a fresh step-up)",
            risk="elevated",
        ),
        PermissionDef(
            "auth.roles.update",
            "Rename or re-describe a role definition in the admin console (needs two-step sign-in and a fresh step-up)",
            risk="elevated",
        ),
        PermissionDef(
            "auth.roles.delete",
            "Delete an unused role definition in the admin console (needs two-step sign-in and a fresh step-up)",
            risk="elevated",
        ),
        PermissionDef(
            "auth.access_reviews.decide",
            "Retain or revoke a staff role assignment in an access review (needs two-step sign-in; revoking also needs a fresh step-up)",
            risk="elevated",
        ),
        PermissionDef(
            "auth.permissions.create",
            "Define a new permission key in the admin console (needs two-step sign-in and a fresh step-up)",
            risk="elevated",
        ),
        # Access governance reads (#3424 slice 3): were superuser-only. A superuser holds
        # every global key; granted to nobody by default. ``auth.roles.read`` above is the
        # organisation list of assignable roles and hr-admin holds it, so role definitions
        # have their own key.
        PermissionDef(
            "auth.access_reviews.read",
            "Read the access review list: every person's roles and permissions in every organisation, the superusers, and past decisions with the reasons reviewers wrote (audited; needs two-step sign-in)",
            risk="elevated",
        ),
        PermissionDef(
            "auth.role_definitions.read",
            "Read every role definition with its permission keys and number of holders (needs two-step sign-in)",
            risk="elevated",
        ),
        PermissionDef(
            "auth.role_holders.read",
            "List the people who hold a role, with their email, in every organisation (audited; needs two-step sign-in)",
            risk="elevated",
        ),
        PermissionDef(
            "auth.role_assignments.read",
            "List one person's role assignments in every organisation (audited; needs two-step sign-in)",
            risk="elevated",
        ),
        PermissionDef(
            "auth.permissions.read",
            "Read the catalogue of permission keys (needs two-step sign-in)",
            risk="elevated",
        ),
        # Date of birth (ADR-0085 s5, #3425): global keys, one action each.
        PermissionDef(
            "user.date_of_birth.read",
            "View a person's date of birth (each view is audited, without the date; needs a fresh step-up sign-in)",
            risk="privileged",
        ),
        PermissionDef(
            "user.date_of_birth.override",
            "Set an earlier date of birth, or add one again after removal, for a person (audited, without the date)",
            risk="privileged",
        ),
        # Admin console (ADR-0070). Held through the console-* roles; superusers pass
        # everywhere. The new admin-zone people route honours user.read.all only while
        # the admin-console-roles flag is on. The existing keys the console roles also
        # carry (feature_flags.manage, audit.entries.read, billing.manage) are honoured
        # by their legacy routes whatever the flag says.
        PermissionDef(
            "app.barrels-admin.access",
            "Open the Barrels admin console (admin.barrels.gd); each action still needs its own key",
            risk="privileged",
        ),
        PermissionDef(
            "platform.health.read",
            "Read platform health in the admin console: service status and queue depth",
        ),
        PermissionDef(
            "platform.logs.read",
            "Read platform logs in the admin console",
        ),
        PermissionDef(
            "organisations.api_keys.read",
            "See the API keys of any organisation in the admin console (names, scopes and last use; never the secret)",
            risk="elevated",
        ),
        PermissionDef(
            "organisations.api_keys.revoke",
            "Revoke an organisation's API key in the admin console; needs two-step sign-in",
            risk="elevated",
        ),
        # On-site push agents (#1314): one key per action, held by superusers only
        # until a console role is chosen.
        PermissionDef(
            "organisations.push_agents.pair",
            "Make a one-time pairing code that connects an on-site push agent to an organisation; needs two-step sign-in and a fresh step-up",
            risk="elevated",
        ),
        PermissionDef(
            "organisations.push_agents.read",
            "See every organisation's paired on-site push agents and their last heartbeat (never the device token)",
            risk="elevated",
        ),
        PermissionDef(
            "organisations.push_agents.revoke",
            "Revoke an on-site push agent so its device token stops working at once; needs two-step sign-in and a fresh step-up",
            risk="elevated",
        ),
        PermissionDef(
            "organisations.join_requests.decide",
            "Answer any person's request to join an organisation in the admin console; needs two-step sign-in and a fresh step-up",
            risk="elevated",
        ),
        PermissionDef(
            "organisations.platform.read",
            "See every organisation, its members and apps in the admin console",
            risk="elevated",
        ),
        PermissionDef(
            "organisations.people_report.read",
            "Read the people report: per organisation counts and account ids of memberships, employment, contacts and legacy role assignments (never names or emails)",
            risk="elevated",
        ),
        PermissionDef(
            "organisations.sites.manage",
            "Create and edit public sites, including their Turnstile secrets, in the admin console",
            risk="elevated",
        ),
        PermissionDef(
            "organisations.platform.manage",
            "Manage organisations across the platform in the admin console: status, apps and verification",
            risk="elevated",
        ),
        PermissionDef(
            "moderation.organisers.read",
            "Read organiser moderation requests in the admin console",
        ),
        PermissionDef(
            "moderation.organisers.decide",
            "Approve, reject or unverify organisers in the admin console",
        ),
        PermissionDef(
            "user.read.all",
            "List people across every organisation in the admin console (name, email, organisations, roles and status; every read is logged)",
        ),
        PermissionDef(
            "user.support.manage",
            "Resend invitations and issue sign-in setup links in the admin console, within the existing privilege ceiling; never impersonation",
        ),
        PermissionDef(
            "billing.invoice.read",
            "Read Barrels invoices and receivables in the admin console",
        ),
        # CMS editorial publishing
        PermissionDef("cms.article.create", "Create CMS articles"),
        PermissionDef("cms.article.edit.own", "Edit own CMS article drafts"),
        PermissionDef("cms.article.edit.all", "Edit all CMS articles"),
        PermissionDef("cms.article.submit", "Submit CMS articles for review"),
        PermissionDef("cms.publish.desk-updates", "Publish From the Desk updates"),
        PermissionDef("cms.publish.stories", "Publish Stories"),
        PermissionDef("cms.publish.questions", "Publish Questions about the weather"),
        PermissionDef(
            "cms.publish.discover", "Publish Sky, history and a little fun entries"
        ),
        PermissionDef("cms.publish.report-notes", "Publish Latest reports write-ups"),
        PermissionDef("cms.publish.live-posts", "Publish Weather now live posts"),
        PermissionDef(
            "cms.weather-now.note",
            "Post the Weather now forecaster's note (published immediately)",
        ),
        PermissionDef(
            "cms.homepage.manage",
            "Choose featured and hidden homepage sections and card pictures",
        ),
        PermissionDef("cms.article.unpublish", "Unpublish CMS articles"),
        PermissionDef("cms.article.social.manage", "Manage CMS social publishing"),
        PermissionDef("cms.article.manage", "Manage CMS editorial settings"),
        PermissionDef(
            "gaanews.team.manage",
            "Manage GAA news roles as an owner with two-step sign-in",
            binding="organisation",
            entitlement="gaanews",
        ),
        PermissionDef(
            "gaanews.articles.write",
            "Write GAA news in the CMS",
            binding="organisation",
            entitlement="gaanews",
            grant_only=True,
        ),
        PermissionDef(
            "gaanews.articles.publish",
            "Publish and take down GAA news",
            binding="organisation",
            entitlement="gaanews",
            grant_only=True,
        ),
        PermissionDef("cms.signal.write", "Write Grenada Signal content in the CMS"),
        PermissionDef(
            "cms.signal.publish", "Publish and take down Grenada Signal content"
        ),
        # Public sites with "Sign in" (ADR-0017); joined automatically on first visit
        PermissionDef(
            "app.weather.access",
            "Sign in to the Grenada Meteorological Service website",
        ),
        PermissionDef(
            "app.mbia.access", "Sign in to the Grenada Airports Authority website"
        ),
        PermissionDef("app.signal.access", "Sign in to Grenada Signal"),
        PermissionDef("app.docs.access", "Sign in to GMS Documentation"),
        PermissionDef("app.gmsdash.access", "Sign in to GMS Pro"),
        PermissionDef("app.account.access", "Sign in to your Barrels account"),
    ),
)
