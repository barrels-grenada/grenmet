"""The dev key script makes a pair that signs and verifies, and refuses unsafe use."""

import importlib.util
import sys
from pathlib import Path

import pytest

from src.cap import sign
from src.cap.config import cap_config

_SCRIPT = (
    Path(__file__).resolve().parents[2] / "scripts" / "generate_cap_signing_key.py"
)
_spec = importlib.util.spec_from_file_location("generate_cap_signing_key", _SCRIPT)
assert _spec is not None
assert _spec.loader is not None
gen = importlib.util.module_from_spec(_spec)
sys.modules["generate_cap_signing_key"] = gen
_spec.loader.exec_module(gen)

_XML = (
    '<?xml version="1.0"?>'
    '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">'
    "<identifier>GEN-001</identifier></alert>"
)


def test_generated_pair_signs_and_verifies(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert gen.main(["--out", str(tmp_path / "keys")]) == 0
    key_path = tmp_path / "keys" / "cap-signing.key"
    cert_path = tmp_path / "keys" / "cap-signing.crt"
    assert key_path.stat().st_mode & 0o777 == 0o600

    monkeypatch.setattr(cap_config, "CAP_SIGNING_CERT", str(cert_path))
    monkeypatch.setattr(cap_config, "CAP_SIGNING_KEY", str(key_path))
    signed = sign.sign_and_verify(_XML)
    assert "Signature" in signed
    assert sign.verify_xml(signed) is True


def test_refuses_to_overwrite(tmp_path: Path) -> None:
    assert gen.main(["--out", str(tmp_path)]) == 0
    assert gen.main(["--out", str(tmp_path)]) == 2


def test_refuses_output_inside_the_repository() -> None:
    assert gen.main(["--out", str(gen.REPO_ROOT / "cap-key-test")]) == 2


def test_refuses_a_dangling_symlink_at_the_key_path(tmp_path: Path) -> None:
    out = tmp_path / "keys"
    out.mkdir(mode=0o700)
    target = tmp_path / "elsewhere"
    (out / "cap-signing.key").symlink_to(target)
    assert gen.main(["--out", str(out)]) == 2
    assert not target.exists()


def test_refuses_an_existing_key_file(tmp_path: Path) -> None:
    out = tmp_path / "keys"
    out.mkdir(mode=0o700)
    (out / "cap-signing.key").write_text("keep")
    assert gen.main(["--out", str(out)]) == 2
    assert (out / "cap-signing.key").read_text() == "keep"


def test_refuses_a_group_writable_folder(tmp_path: Path) -> None:
    out = tmp_path / "keys"
    out.mkdir()
    out.chmod(0o770)
    assert gen.main(["--out", str(out)]) == 2


def test_new_folder_is_private(tmp_path: Path) -> None:
    out = tmp_path / "keys"
    assert gen.main(["--out", str(out)]) == 0
    assert out.stat().st_mode & 0o777 == 0o700
