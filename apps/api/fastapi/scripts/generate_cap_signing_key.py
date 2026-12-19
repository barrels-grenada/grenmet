"""Dev-only: make a self-signed CAP signing key and certificate (ADR-0089, #914).

    uv run python scripts/generate_cap_signing_key.py --out ~/cap-signing-dev

Writes ``cap-signing.key`` (mode 0600) and ``cap-signing.crt`` into ``--out``, which
must be outside the repository, and prints the certificate's SHA-256 fingerprint.
It never overwrites a file. Never commit the key. For staging and production the
owner generates the key by hand (``docs/operations/cap-signing-key.md``).
"""

from __future__ import annotations

import argparse
import datetime as dt
import os
import sys
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

REPO_ROOT = Path(__file__).resolve().parents[4]


def make_key_pair(
    common_name: str, days: int, now: dt.datetime | None = None
) -> tuple[bytes, bytes]:
    """Return (private key PEM, certificate PEM): RSA 3072, SHA-256, self-signed."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    name = x509.Name(
        [
            x509.NameAttribute(
                NameOID.ORGANIZATION_NAME, "Grenada Meteorological Service"
            ),
            x509.NameAttribute(NameOID.COMMON_NAME, common_name),
        ]
    )
    start = (now or dt.datetime.now(dt.UTC)) - dt.timedelta(minutes=5)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(start)
        .not_valid_after(start + dt.timedelta(days=days))
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=True,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=False,
                crl_sign=False,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .sign(key, hashes.SHA256())
    )
    key_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    return key_pem, cert.public_bytes(serialization.Encoding.PEM)


def fingerprint(cert_pem: bytes) -> str:
    cert = x509.load_pem_x509_certificate(cert_pem)
    return cert.fingerprint(hashes.SHA256()).hex(":").upper()


def _write_new(path: Path, data: bytes, mode: int) -> None:
    """Create ``path`` exclusively (never follows a symlink) and write ``data``."""
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
    fd = os.open(path, flags, mode)
    with os.fdopen(fd, "wb") as handle:
        handle.write(data)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Make a dev CAP signing key pair.")
    parser.add_argument(
        "--out", type=Path, required=True, help="directory outside the repo"
    )
    parser.add_argument(
        "--cn", default="GMS CAP signing (dev)", help="certificate common name"
    )
    parser.add_argument("--days", type=int, default=365)
    args = parser.parse_args(argv)

    out = args.out.expanduser().resolve()
    if out == REPO_ROOT or REPO_ROOT in out.parents:
        print("Refusing: --out is inside the repository.", file=sys.stderr)
        return 2
    key_path = out / "cap-signing.key"
    cert_path = out / "cap-signing.crt"
    if out.exists():
        info = out.stat()
        if not out.is_dir() or info.st_uid != os.getuid() or info.st_mode & 0o022:
            print(
                "Refusing: the folder is not yours or is group/world-writable.",
                file=sys.stderr,
            )
            return 2
    else:
        out.mkdir(mode=0o700, parents=True)

    key_pem, cert_pem = make_key_pair(args.cn, args.days)
    try:
        _write_new(key_path, key_pem, 0o600)
        _write_new(cert_path, cert_pem, 0o644)
    except FileExistsError:
        print("Refusing: key or certificate already exists there.", file=sys.stderr)
        return 2
    except OSError:
        print("Refusing: could not create the files safely.", file=sys.stderr)
        return 2
    print(f"Wrote {key_path} (0600) and {cert_path}")
    print(f"SHA-256 fingerprint: {fingerprint(cert_pem)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
