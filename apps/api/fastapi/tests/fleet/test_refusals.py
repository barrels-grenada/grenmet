"""A refusal says why, and what to do next, in words for somebody at a desk or a car."""

import ast
import re
import uuid
from pathlib import Path

from .support import GUEST, World, phone

SOURCE = Path(__file__).resolve().parents[2] / "src" / "fleet"
REFUSALS = {"Conflict", "AppValidationError", "AuthorizationError"}
SENTENCE = re.compile(r"[.!?](?:\s|$)")


def _texts() -> list[tuple[str, str]]:
    found = []
    for path in sorted(SOURCE.glob("*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not isinstance(node, ast.Call):
                continue
            name = getattr(node.func, "id", getattr(node.func, "attr", ""))
            if name not in REFUSALS:
                continue
            where = f"{path.name}:{node.lineno}"
            assert node.args, f"{where} refuses without a reason"
            text = node.args[0]
            if isinstance(text, ast.Constant) and isinstance(text.value, str):
                found.append((where, text.value))
    return found


def test_every_refusal_gives_a_reason_and_a_next_step() -> None:
    texts = _texts()
    assert len(texts) > 15
    short = [(where, text) for where, text in texts if len(SENTENCE.findall(text)) < 2]
    assert not short, "say why, then what to do next"


async def test_key_refusals(w: World) -> None:
    path = await w.key()
    refused = await w.call(path + "/take-back", phone(custody_id=None), code=422)
    assert refused
    await w.call(path + "/sign-out", phone(**GUEST))
    refused = await w.call(path + "/sign-out", phone(**GUEST), code=409)
    assert refused["detail"] == (
        "This key is already signed out. Take it back first, or hand it over."
    )
    old = await w.custody(path)
    await w.call(path + "/take-back", old)
    await w.call(path + "/sign-out", phone(**GUEST))
    again = old | {"client_key": str(uuid.uuid4())}
    refused = await w.call(path + "/take-back", again, code=409)
    assert refused["detail"] == "This loan has ended meanwhile. Open the key again."


async def test_release_refusals(w: World) -> None:
    path = await w.vehicle()
    fault = await w.call(
        path + "/defects", phone(safety=True, note="Fault"), by=w.driver, code=201
    )
    block = (await w.call(path))["block_id"]
    refused = await w.call(path + "/release", phone(block_id=block), code=409)
    assert refused["detail"] == (
        "A safety fault is still open. Record its repair, then release the vehicle."
    )
    await w.call("/defects/" + fault["id"] + "/repair", {"note": "Fixed"})
    refused = await w.call(path + "/release", phone(block_id=block), code=409)
    assert refused["detail"] == (
        "You repaired this vehicle, or have the work order of its repair. "
        "Somebody else has to release it."
    )
    await w.call(path + "/release", phone(block_id=block), by=w.manager)
