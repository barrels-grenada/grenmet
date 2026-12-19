"""#3916: the baseline_audit table and its SetupAudit model are gone."""

from src.audit import models as audit_models
from src.orm import Base


def test_setup_audit_table_and_model_are_removed() -> None:
    assert "baseline_audit" not in Base.metadata.tables
    assert not hasattr(audit_models, "SetupAudit")
