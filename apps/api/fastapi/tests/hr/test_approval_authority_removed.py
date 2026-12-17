"""#3257: the deprecated can_approve_* flags and their table are gone."""

from pathlib import Path

from src.hr import models as hr_models
from src.hr.schemas import EmploymentAdminUpdate, UserProfilePublic
from src.orm import Base

SRC = Path(__file__).resolve().parents[2] / "src"


def test_table_and_schema_fields_are_removed() -> None:
    assert hr_models.UserProfile.__table__.schema == "hr"
    assert "hr.approval_authority" not in Base.metadata.tables
    assert "approval_authority" not in UserProfilePublic.model_fields
    assert "approval_authority" not in EmploymentAdminUpdate.model_fields


def test_no_source_names_the_flags() -> None:
    users = [
        str(path.relative_to(SRC))
        for path in SRC.rglob("*.py")
        if "can_approve_" in path.read_text()
    ]
    assert not users, users
