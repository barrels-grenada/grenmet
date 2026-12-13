"""Ops picture module boundary (ADR-0077, #2887): no other domain's internals."""

import ast
from pathlib import Path

from src import module_layers as layers
from tests.test_module_boundaries import _targets

SRC = Path(__file__).resolve().parents[2] / "src"
#: The only modules opspicture may import: organisations (the caller's grants and
#: entitlements) and worker (the cron monitor of its job). Every other domain
#: arrives through events named in `consumes`.
ALLOWED_MODULES = frozenset({"organisations", "worker"})


def _imported_modules() -> dict[str, set[str]]:
    modules = layers.PLATFORM_MODULES | layers.PRODUCT_MODULES
    found: dict[str, set[str]] = {}
    for file in sorted((SRC / "opspicture").rglob("*.py")):
        targets = _targets(file, ast.parse(file.read_text(encoding="utf-8")))
        found[file.relative_to(SRC).as_posix()] = (targets & modules) - {"opspicture"}
    return found


def test_opspicture_imports_no_product_module_and_no_feeding_domain() -> None:
    imports = _imported_modules()
    assert imports, "no opspicture files were scanned"
    products = {f: m & layers.PRODUCT_MODULES for f, m in imports.items()}
    assert not {f: m for f, m in products.items() if m}, products
    extra = {f: m - ALLOWED_MODULES for f, m in imports.items() if m - ALLOWED_MODULES}
    assert not extra, (
        f"opspicture follows other domains only through events (`consumes`): {extra}"
    )
