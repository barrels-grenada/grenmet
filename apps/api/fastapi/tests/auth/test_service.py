import logging

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as crud
from src.auth.models import User
from src.auth.schemas import UserCreate, UserUpdate
from src.auth.utils import verify_password
from tests.utils.utils import random_email, random_lower_string


async def test_create_user(db_async: AsyncSession) -> None:
    """Test creating a new user."""
    email = random_email()
    password = random_lower_string()
    user_in = UserCreate(
        email=email,
        username="u" + random_lower_string()[:12],
        password=password,
        first_name="Test",
        last_name="User",
    )
    user = await crud.create_user(session=db_async, user_create=user_in)
    assert user.email == email
    assert verify_password(password, user.hashed_password)
    assert user.is_active is True
    assert user.is_superuser is False


async def test_creating_a_user_logs_the_id_and_no_personal_data(
    db_async: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    user_in = UserCreate(
        email=random_email(),
        username="u" + random_lower_string()[:12],
        password=random_lower_string(),
        first_name="Test",
        last_name="User",
    )
    with caplog.at_level(logging.INFO, logger="src.auth.service"):
        user = await crud.create_user(session=db_async, user_create=user_in)

    [record] = [r for r in caplog.records if r.getMessage() == "User created"]
    logged = str(record.__dict__)
    assert str(user.id) in logged
    assert user_in.email not in logged
    assert user_in.username not in logged


async def test_check_if_user_is_active_inactive(db_async: AsyncSession) -> None:
    """Test checking if inactive user is active."""
    email = random_email()
    password = random_lower_string()
    user_in = UserCreate(
        email=email,
        username="u" + random_lower_string()[:12],
        password=password,
        first_name="Test",
        last_name="User",
        is_active=False,
    )
    user = await crud.create_user(session=db_async, user_create=user_in)
    assert user.is_active is False


async def test_check_if_user_is_superuser(db_async: AsyncSession) -> None:
    """Test checking if user is superuser."""
    email = random_email()
    password = random_lower_string()
    user_in = UserCreate(
        email=email,
        username="u" + random_lower_string()[:12],
        password=password,
        first_name="Test",
        last_name="User",
        is_superuser=True,
    )
    user = await crud.create_user(session=db_async, user_create=user_in)
    assert user.is_superuser is True


async def test_update_user(db_async: AsyncSession) -> None:
    """Test updating a user."""
    password = random_lower_string()
    email = random_email()
    user_in = UserCreate(
        email=email,
        username="u" + random_lower_string()[:12],
        password=password,
        first_name="Test",
        last_name="User",
        is_superuser=True,
    )
    user = await crud.create_user(session=db_async, user_create=user_in)
    new_password = random_lower_string()
    user_in_update = UserUpdate(password=new_password, is_superuser=True)
    if user.id is not None:
        await crud.update_user(session=db_async, db_user=user, user_in=user_in_update)
    user_2 = await db_async.get(User, user.id)
    assert user_2
    assert user.email == user_2.email
    assert verify_password(new_password, user_2.hashed_password)
