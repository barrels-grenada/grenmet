"""Keep job lists and grant history when rolling back the API."""

from runpy import run_path

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import create_engine, inspect


@pytest.mark.parametrize("feature_data", ["empty", "list", "grant"])
def test_job_roles_downgrade(feature_data: str) -> None:
    downgrade = run_path("alembic/versions/2027-01-16_job_roles.py")["downgrade"]
    engine = create_engine("sqlite://")
    with engine.begin() as connection:
        connection.exec_driver_sql("CREATE TABLE grade_role_template (id TEXT)")
        connection.exec_driver_sql(
            "CREATE TABLE user_role_assignment (id TEXT, grade_template_id TEXT)"
        )
        connection.exec_driver_sql(
            "INSERT INTO user_role_assignment VALUES ('manual', NULL)"
        )
        if feature_data == "list":
            connection.exec_driver_sql(
                "INSERT INTO grade_role_template VALUES ('line')"
            )
        if feature_data == "grant":
            connection.exec_driver_sql(
                "INSERT INTO user_role_assignment VALUES ('job', 'line')"
            )

        with Operations.context(MigrationContext.configure(connection)):
            if feature_data == "empty":
                downgrade()
            else:
                with pytest.raises(RuntimeError, match="Job role data exists"):
                    downgrade()

        assert inspect(connection).has_table("grade_role_template") == (
            feature_data != "empty"
        )
        columns = inspect(connection).get_columns("user_role_assignment")
        assert any(column["name"] == "grade_template_id" for column in columns) == (
            feature_data != "empty"
        )
