"""What the contacts domain adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="contacts",
    personal_data="src.contacts.personal_data:about",
    mounts=(Mount("contacts.contacts", "src.contacts.router:router"),),
    schemas=("org",),
    model_modules=("src.contacts.models",),
    registrations=("src.contacts.audit",),
    permissions=(
        # Organisation API-key scopes (ADR-0029): the key is the scope.
        PermissionDef(
            "contacts.read",
            "API key: read Barrels Contacts data",
            binding="organisation",
            entitlement="contacts",
        ),
        PermissionDef(
            "contacts.write",
            "API key: change Barrels Contacts data",
            binding="organisation",
            entitlement="contacts",
        ),
        # One key per organisation write action (#3424). Owners and admins hold them
        # through the role rule; distinct from the contacts.read / contacts.write
        # API-key scopes. Reads have their own keys (#4346), held by members through the default bundle ``contacts-member``.
        PermissionDef(
            "contacts.contacts.read",
            "Read the organisation's contact book (list and one contact)",
            binding="organisation",
            entitlement="contacts",
        ),
        PermissionDef(
            "contacts.consents.read",
            "Read a contact's consent decisions and history",
            binding="organisation",
            entitlement="contacts",
        ),
        PermissionDef(
            "contacts.contacts.create",
            "Add a contact to the organisation's contact book",
            binding="organisation",
            entitlement="contacts",
        ),
        PermissionDef(
            "contacts.contacts.update",
            "Edit a contact's name and phone",
            binding="organisation",
            entitlement="contacts",
        ),
        PermissionDef(
            "contacts.consents.write",
            "Record a contact's consent decision",
            binding="organisation",
            entitlement="contacts",
        ),
        PermissionDef(
            "contacts.contacts.merge",
            "Merge two contact records into one",
            binding="organisation",
            entitlement="contacts",
        ),
        PermissionDef(
            "contacts.contacts.erase",
            "Erase a contact's personal data (irreversible)",
            binding="organisation",
            entitlement="contacts",
        ),
        PermissionDef(
            "contacts.team.manage",
            "Give and remove Contacts roles for other members (needed to grant any contacts key)",
            binding="organisation",
            entitlement="contacts",
        ),
        # Platform-wide (global) key (#3424): was superuser-only. A superuser holds every
        # global key; elevated, so a holder who is not a superuser needs an MFA session.
        PermissionDef(
            "contacts.admin.read",
            "List contacts across all organisations",
            risk="elevated",
        ),
    ),
)
