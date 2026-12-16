"""The Ops desk is a staff-scope app (#3783): its organisation routes refuse app tokens."""

from pydantic import SecretStr

from src.auth import apps
from src.auth.config import auth_settings


def test_ops_is_a_staff_scope_app_with_sso(monkeypatch):
    monkeypatch.setattr(
        auth_settings,
        "OPS_SSO_CLIENT_SECRET",
        SecretStr("ops-test-sso-secret-0123456789abcdef"),
    )
    app = apps.find_app("ops")
    assert app is not None
    assert app.scope == "staff"
    assert app.sso
    assert not app.self_signup
    assert app.url == auth_settings.OPS_APP_URL.rstrip("/")
    assert not apps.is_app_scoped("ops")
    assert app in apps.registered_apps()


def test_ops_sso_is_off_without_a_secret(monkeypatch):
    monkeypatch.setattr(auth_settings, "OPS_SSO_CLIENT_SECRET", SecretStr(""))
    assert apps.find_app("ops") not in apps.registered_apps()
