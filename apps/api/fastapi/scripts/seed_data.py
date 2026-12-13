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
        "first_name": "Example",
        "middle_name": None,
        "last_name": "Admin",
        "is_active": True,
        "is_superuser": True,
    },
    {
        "email": "aexample01@example.com",
        "username": "aexample01",
        "password": "changethis",
        "first_name": "Alder",
        "middle_name": None,
        "last_name": "Example01",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "bexample02@example.com",
        "username": "bexample02",
        "password": "changethis",
        "first_name": "Briar",
        "middle_name": None,
        "last_name": "Example02",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "cexample03@example.com",
        "username": "cexample03",
        "password": "changethis",
        "first_name": "Cedar",
        "middle_name": None,
        "last_name": "Example03",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "dexample04@example.com",
        "username": "dexample04",
        "password": "changethis",
        "first_name": "Dune",
        "middle_name": None,
        "last_name": "Example04",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "eexample05@example.com",
        "username": "eexample05",
        "password": "changethis",
        "first_name": "Ember",
        "middle_name": None,
        "last_name": "Example05",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "fexample06@example.com",
        "username": "fexample06",
        "password": "changethis",
        "first_name": "Fern",
        "middle_name": None,
        "last_name": "Example06",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "gexample07@example.com",
        "username": "gexample07",
        "password": "changethis",
        "first_name": "Grove",
        "middle_name": None,
        "last_name": "Example07",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "hexample08@example.com",
        "username": "hexample08",
        "password": "changethis",
        "first_name": "Heath",
        "middle_name": None,
        "last_name": "Example08",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "iexample09@example.com",
        "username": "iexample09",
        "password": "changethis",
        "first_name": "Iris",
        "middle_name": None,
        "last_name": "Example09",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "jexample10@example.com",
        "username": "jexample10",
        "password": "changethis",
        "first_name": "Juniper",
        "middle_name": None,
        "last_name": "Example10",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "kexample11@example.com",
        "username": "kexample11",
        "password": "changethis",
        "first_name": "Kestrel",
        "middle_name": None,
        "last_name": "Example11",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "lexample12@example.com",
        "username": "lexample12",
        "password": "changethis",
        "first_name": "Linden",
        "middle_name": None,
        "last_name": "Example12",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "mexample13@example.com",
        "username": "mexample13",
        "password": "changethis",
        "first_name": "Maple",
        "middle_name": None,
        "last_name": "Example13",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "nexample14@example.com",
        "username": "nexample14",
        "password": "changethis",
        "first_name": "Nettle",
        "middle_name": None,
        "last_name": "Example14",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "oexample15@example.com",
        "username": "oexample15",
        "password": "changethis",
        "first_name": "Olive",
        "middle_name": None,
        "last_name": "Example15",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "pexample16@example.com",
        "username": "pexample16",
        "password": "changethis",
        "first_name": "Pine",
        "middle_name": None,
        "last_name": "Example16",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "qexample17@example.com",
        "username": "qexample17",
        "password": "changethis",
        "first_name": "Quill",
        "middle_name": None,
        "last_name": "Example17",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "rexample18@example.com",
        "username": "rexample18",
        "password": "changethis",
        "first_name": "Rowan",
        "middle_name": None,
        "last_name": "Example18",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "sexample19@example.com",
        "username": "sexample19",
        "password": "changethis",
        "first_name": "Sage",
        "middle_name": None,
        "last_name": "Example19",
        "is_active": True,
        "is_superuser": False,
    },
    {
        "email": "texample20@example.com",
        "username": "texample20",
        "password": "changethis",
        "first_name": "Thorn",
        "middle_name": None,
        "last_name": "Example20",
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
