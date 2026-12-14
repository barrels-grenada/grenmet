#!/usr/bin/env python3
"""age encryption for off-site database backups (#2356).

Every dump that leaves the host is encrypted to the public recipients in
infra/backups/age-recipients.txt. The private key is held offline by the owner, so
no job here can decrypt. There is no plaintext fallback: a missing `age` binary, an
empty recipients file or an output that is not an age file stops the backup.

CLI: age_backup.py encrypt <plaintext> <encrypted>   (writes atomically, keeps input)
     age_backup.py check                              (preflight only)
"""

import shutil
import subprocess
import sys
from pathlib import Path

RECIPIENTS = Path(__file__).resolve().parents[2] / "infra/backups/age-recipients.txt"
AGE_MAGIC = b"age-encryption.org/v1\n"
INSTALL_HINT = (
    "age is not installed on this runner, so no backup can be encrypted and none "
    "is uploaded. One-time owner step on the runner host: sudo apt-get install -y age"
)


class AgeError(RuntimeError):
    pass


def recipients_path(path=None):
    return Path(path or RECIPIENTS)


def require_age(path=None):
    """Fail unless age exists and the recipients file lists at least one X25519 key."""
    if shutil.which("age") is None:
        raise AgeError(INSTALL_HINT)
    file = recipients_path(path)
    try:
        lines = [
            line.strip()
            for line in file.read_text().splitlines()
            if line.strip() and not line.startswith("#")
        ]
    except OSError:
        raise AgeError(f"Backup recipients file is unreadable: {file}") from None
    if not lines or not all(line.startswith("age1") for line in lines):
        raise AgeError(f"Backup recipients file has no valid age recipient: {file}")
    return file


def is_age_file(path):
    with Path(path).open("rb") as source:
        return source.read(len(AGE_MAGIC)) == AGE_MAGIC


def encrypt_file(source, destination, path=None, allow_empty=False):
    """Encrypt ``source`` to ``destination``; the plaintext is left for the caller."""
    recipients = require_age(path)
    source, destination = Path(source), Path(destination)
    if not source.is_file() or (not allow_empty and not source.stat().st_size):
        raise AgeError("Nothing to encrypt: the dump is missing or empty")
    partial = destination.with_name(destination.name + ".partial")
    partial.unlink(missing_ok=True)
    try:
        subprocess.run(
            ["age", "-R", str(recipients), "-o", str(partial), str(source)],
            check=True,
            stdin=subprocess.DEVNULL,
        )
        if not partial.stat().st_size or not is_age_file(partial):
            raise AgeError("age did not produce an encrypted file")
        partial.chmod(0o600)
        partial.replace(destination)
    except subprocess.CalledProcessError:
        raise AgeError("age failed to encrypt the dump") from None
    finally:
        partial.unlink(missing_ok=True)
    return destination


def encrypt_tree(tree, destination, path=None):
    """Stream ``tar -cz`` of ``tree`` into age: no plaintext archive is written (#3678)."""
    recipients = require_age(path)
    tree, destination = Path(tree), Path(destination)
    if not tree.is_dir():
        raise AgeError("Nothing to encrypt: the directory is missing")
    partial = destination.with_name(destination.name + ".partial")
    partial.unlink(missing_ok=True)
    tar = subprocess.Popen(
        ["tar", "-czf", "-", "-C", str(tree.parent), tree.name],
        stdout=subprocess.PIPE,
        stdin=subprocess.DEVNULL,
    )
    try:
        age = subprocess.run(
            ["age", "-R", str(recipients), "-o", str(partial)],
            stdin=tar.stdout,
        )
        tar.stdout.close()
        if tar.wait() != 0 or age.returncode != 0:
            raise AgeError("tar or age failed to encrypt the directory")
        if not partial.stat().st_size or not is_age_file(partial):
            raise AgeError("age did not produce an encrypted file")
        partial.chmod(0o600)
        partial.replace(destination)
    finally:
        if tar.poll() is None:
            tar.kill()
            tar.wait()
        partial.unlink(missing_ok=True)
    return destination


def main(argv):
    try:
        if argv[1:2] == ["check"] and len(argv) == 2:
            require_age()
            return 0
        if argv[1:2] == ["encrypt"] and len(argv) == 4:
            encrypt_file(argv[2], argv[3])
            return 0
    except AgeError as error:
        print(f"::error::{error}", file=sys.stderr)
        return 1
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
