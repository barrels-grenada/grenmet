"""What gamification adds to Barrels rewards (#2995): venue check-ins.

Installed by ``register()`` from the manifest's ``registrations``, so the rewards
module imports no gamification code. The summary reads ``rewards.venue_check_in``
from the check-in rows.
"""

import uuid
from typing import Any

from sqlalchemy import Select, Text, cast, select

from src.rewards import sources, summary

from .models import CheckIn


def venue_check_in(user_id: uuid.UUID) -> Select[Any]:
    return select(
        summary.source_label(sources.VENUE_CHECK_IN).label("source_type"),
        cast(CheckIn.id, Text).label("source_id"),
        CheckIn.created_at.label("occurred_at"),
    ).where(CheckIn.user_id == user_id)


def register() -> None:
    summary.register_reader(sources.VENUE_CHECK_IN, venue_check_in)
