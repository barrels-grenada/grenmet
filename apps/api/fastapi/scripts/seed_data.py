"""
Seed database with test data for development.

Custom Users:
    Edit the CUSTOM_USERS list at the top of this file to define your custom users.
    Only users defined in CUSTOM_USERS will be created (no automatic generic users).

Usage:
    python scripts/seed_data.py           # Create all custom users
    python scripts/seed_data.py --count 2 # Create first 2 custom users
    python scripts/seed_data.py --reset   # Clear existing seed data first
"""

import argparse
import contextlib
import logging
import sys

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.schemas import UserCreate
from src.auth.service import create_user_sync
from src.config import settings
from src.database import engine

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)

# Custom users to create - edit this list to add your own users.
# Only users defined here will be created (no automatic generic users).
#
# Every seeded user gets the baseline `staff` role. Functional roles (cap-*, hr-*),
# departments, and job positions are intentionally NOT seeded here — the super admin
# manages those at runtime via the admin API (users, roles, role-assignments,
# hr/employment endpoints).
CUSTOM_USERS = [
    {
        # Super admin — full control of users, roles, positions at runtime.
        "email": "ewhint@example.com",
        "username": "ewhint",
        "password": "changethis",
        "first_name": "Eugine",
        "middle_name": None,
        "last_name": "Whint",
        "is_active": True,
        "is_superuser": True,
    },
    {
        "email": "acharles@example.com",
        "username": "acharles",
        "password": "changethis",
        "first_name": "Andre",
        "middle_name": None,
        "last_name": "Charles",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "ffrank@example.com",
        "username": "ffrank",
        "password": "changethis",
        "first_name": "Fimber",
        "middle_name": None,
        "last_name": "Frank",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "kjohnson@example.com",
        "username": "kjohnson",
        "password": "changethis",
        "first_name": "Kassia",
        "middle_name": None,
        "last_name": "Johnson",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "tmiller@example.com",
        "username": "tmiller",
        "password": "changethis",
        "first_name": "Trisha",
        "middle_name": None,
        "last_name": "Miller",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "jpryce@example.com",
        "username": "jpryce",
        "password": "changethis",
        "first_name": "Johnathan",
        "middle_name": None,
        "last_name": "Pryce",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "vcyrus@example.com",
        "username": "vcyrus",
        "password": "changethis",
        "first_name": "Vondi",
        "middle_name": None,
        "last_name": "Cyrus",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "tmitchell@example.com",
        "username": "tmitchell",
        "password": "changethis",
        "first_name": "Tevaugn",
        "middle_name": None,
        "last_name": "Mitchell",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "dbedeau@example.com",
        "username": "dbedeau",
        "password": "changethis",
        "first_name": "Dieonne",
        "middle_name": None,
        "last_name": "Bedeau",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "kclarke@example.com",
        "username": "kclarke",
        "password": "changethis",
        "first_name": "Kendra",
        "middle_name": None,
        "last_name": "Clarke",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "njones@example.com",
        "username": "njones",
        "password": "changethis",
        "first_name": "Nicole",
        "middle_name": None,
        "last_name": "Jones",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "scummings@example.com",
        "username": "scummings",
        "password": "changethis",
        "first_name": "Swayne",
        "middle_name": None,
        "last_name": "Cummings",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "jfleming@example.com",
        "username": "jfleming",
        "password": "changethis",
        "first_name": "Jeriann",
        "middle_name": None,
        "last_name": "Fleming",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "spaterson@example.com",
        "username": "spaterson",
        "password": "changethis",
        "first_name": "Shaunte",
        "middle_name": None,
        "last_name": "Paterson",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "zbarry@example.com",
        "username": "zbarry",
        "password": "changethis",
        "first_name": "Zadie",
        "middle_name": None,
        "last_name": "Barry",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "gcharles@example.com",
        "username": "gcharles",
        "password": "changethis",
        "first_name": "Gennel",
        "middle_name": None,
        "last_name": "Charles",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "tteka@example.com",
        "username": "tteka",
        "password": "changethis",
        "first_name": "Theron",
        "middle_name": None,
        "last_name": "Teka",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "jmcleod@example.com",
        "username": "jmcleod",
        "password": "changethis",
        "first_name": "Jordan",
        "middle_name": None,
        "last_name": "McLeod",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "gtamar@example.com",
        "username": "gtamar",
        "password": "changethis",
        "first_name": "Gerard",
        "middle_name": None,
        "last_name": "Tamar",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "tclovey@example.com",
        "username": "tclovey",
        "password": "changethis",
        "first_name": "Tafon",
        "middle_name": None,
        "last_name": "Clovey",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "dwilliams@example.com",
        "username": "dwilliams",
        "password": "changethis",
        "first_name": "Dieonne",
        "middle_name": None,
        "last_name": "Williams",
        "is_active": True,
        "is_superuser": False,
    },
]


def clear_seed_data(session: Session) -> int:
    """Clear existing seed data (test users)."""
    logger.info("Clearing existing seed data...")

    # Find all test users
    all_users = session.scalars(select(User)).all()
    test_users = [
        u
        for u in all_users
        if u.email.startswith("testuser") and u.email.endswith("@example.com")
    ]

    user_count = len(test_users)
    if test_users:
        for user in test_users:
            session.delete(user)
        session.commit()
        logger.info("Cleared %d users", user_count)
    else:
        logger.info("No seed data found to clear")

    return user_count


def _ensure_staff_role(session: Session, user: User) -> None:
    """Give a seeded user the baseline 'staff' role (membership + SELF assignment).

    Idempotent: skips the role link and the assignment if they already exist.
    Relies on the 'staff' role having been seeded by initial_data.py beforehand.
    """
    role = session.scalars(select(Role).where(Role.name == "staff")).first()
    if role is None:
        logger.warning(
            "'staff' role not found; skipping role assignment for %s", user.email
        )
        return

    if role.id not in {assigned.id for assigned in user.roles}:
        user.roles.append(role)
        session.add(user)

    existing_assignment = session.scalars(
        select(UserRoleAssignment).where(
            UserRoleAssignment.user_id == user.id,
            UserRoleAssignment.role_id == role.id,
            UserRoleAssignment.organisation_id == "gaa",
            UserRoleAssignment.scope == RoleAssignmentScope.SELF,
        )
    ).first()
    if existing_assignment is None:
        session.add(
            UserRoleAssignment(
                organisation_id="gaa",
                user_id=user.id,
                role_id=role.id,
                scope=RoleAssignmentScope.SELF,
            )
        )


def _create_user_from_data(
    session: Session, user_data: dict, users: list[User]
) -> tuple[int, int]:
    """Helper function to create a single user from user_data dict."""
    created_count = 0
    existing_count = 0

    # Set defaults for optional fields
    user_in = UserCreate(
        email=user_data["email"],
        username=user_data["username"],
        password=user_data["password"],
        first_name=user_data["first_name"],
        middle_name=user_data.get("middle_name"),
        last_name=user_data["last_name"],
        is_active=user_data.get("is_active", True),
        is_superuser=user_data.get("is_superuser", False),
    )

    # Check if user already exists
    existing_user = session.scalars(
        select(User).where(User.email == user_in.email)
    ).first()

    resolved_user: User | None = None
    if existing_user:
        resolved_user = existing_user
        existing_count += 1
        logger.debug("User already exists: %s", user_in.email)
        # Keep account-control flags authoritative from the seed so re-seeding
        # promotes/demotes the super admin even when the user row already exists.
        if (
            resolved_user.is_superuser != user_in.is_superuser
            or resolved_user.is_active != user_in.is_active
        ):
            resolved_user.is_superuser = user_in.is_superuser
            resolved_user.is_active = user_in.is_active
            session.add(resolved_user)
            logger.info("Synced account flags for %s", resolved_user.email)
    else:
        try:
            resolved_user = create_user_sync(session=session, user_create=user_in)
            created_count += 1
            logger.info("Created user: %s", resolved_user.email)
        except IntegrityError as e:
            logger.warning("Failed to create user %s: %s", user_in.email, e)
            # Try to get the user that might have been created concurrently
            resolved_user = session.scalars(
                select(User).where(User.email == user_in.email)
            ).first()
            if resolved_user:
                existing_count += 1

    if resolved_user is not None:
        users.append(resolved_user)
        # Baseline role so every seeded user has self-service access.
        # Functional roles (cap-*, hr-*) are assigned per person later.
        _ensure_staff_role(session, resolved_user)

    return created_count, existing_count


def create_test_users(session: Session, count: int = 5) -> list[User]:
    """Create custom users from CUSTOM_USERS list. Returns list of created or existing users.

    Only creates users defined in CUSTOM_USERS. If count > len(CUSTOM_USERS),
    only the available custom users will be created.
    """
    users = []
    created_count = 0
    existing_count = 0

    # Warn if count exceeds available custom users
    if count > len(CUSTOM_USERS):
        logger.warning(
            "Requested %d users but only %d custom users defined. "
            "Creating all available custom users.",
            count,
            len(CUSTOM_USERS),
        )
        count = len(CUSTOM_USERS)

    # Create custom users (up to the requested count)
    custom_users_to_create = CUSTOM_USERS[:count]
    for user_data in custom_users_to_create:
        created, existing = _create_user_from_data(session, user_data, users)
        created_count += created
        existing_count += existing

    session.commit()
    logger.info("Users: %d created, %d already existed", created_count, existing_count)
    return users


def main():
    """Main seeding function with command-line arguments."""
    parser = argparse.ArgumentParser(
        description="Seed database with test data for development"
    )
    parser.add_argument(
        "--count",
        type=int,
        default=None,
        help="Number of custom users to create from CUSTOM_USERS list (default: all custom users)",
    )
    parser.add_argument(
        "--reset",
        action="store_true",
        help="Clear existing seed data before creating new data",
    )
    parser.add_argument(
        "--verbose",
        "-v",
        action="store_true",
        help="Enable verbose logging",
    )

    args = parser.parse_args()
    if settings.ENVIRONMENT != "local":
        parser.error(
            "Development accounts are forbidden outside local; use seed_production.py"
        )

    # Set default count to all custom users if not specified
    if args.count is None:
        args.count = len(CUSTOM_USERS)

    # Validate input arguments
    if args.count < 0:
        parser.error("--count must be non-negative")
    if args.count > len(CUSTOM_USERS):
        logger.warning(
            "Requested %d users but only %d custom users available. "
            "Will create all %d custom users.",
            args.count,
            len(CUSTOM_USERS),
            len(CUSTOM_USERS),
        )
        args.count = len(CUSTOM_USERS)

    if args.verbose:
        logging.getLogger().setLevel(logging.DEBUG)

    logger.info("=" * 60)
    logger.info("Starting database seeding...")
    logger.info("Configuration: %d custom users", args.count)
    if args.reset:
        logger.info("Reset mode: Will clear existing seed data first")
    logger.info("=" * 60)

    session = Session(engine)
    try:
        # Clear existing data if requested
        if args.reset:
            cleared_users = clear_seed_data(session)
            logger.info("Cleared: %d users", cleared_users)

        # Create custom users
        logger.info("Creating custom users from CUSTOM_USERS list...")
        users = create_test_users(session, count=args.count)

        if not users:
            logger.error("No users created. Please add users to CUSTOM_USERS list.")
            session.rollback()
            sys.exit(1)

        # Summary
        logger.info("=" * 60)
        logger.info("Database seeding completed!")
        logger.info("Users: %d total (all from CUSTOM_USERS)", len(users))
        logger.info("=" * 60)
        if users:
            first_user = users[0]
            logger.info(
                "Sample credentials: %s / (see CUSTOM_USERS for password)",
                first_user.email,
            )

    except Exception as e:
        logger.error("Failed to seed database: %s", e, exc_info=True)
        # Explicitly rollback transaction on error
        # Session may already be closed or rolled back
        with contextlib.suppress(Exception):
            session.rollback()
        sys.exit(1)
    finally:
        session.close()


if __name__ == "__main__":
    main()
