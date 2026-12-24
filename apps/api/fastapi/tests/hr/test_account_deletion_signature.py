"""Deleting an account deletes the saved signature, never the signed documents.

The saved signature is a picture of the person's hand, kept only so they can sign
again; the person can delete it alone at any time, so it is theirs. A signed
document holds its own copy (``snapshot``, ``pdf``) and is the employer's evidence:
it still renders and still verifies after the signature is gone.
"""

import hashlib
import json

import pytest
from sqlalchemy import select

from src.auth import service as auth_service
from src.hr.signatures import service
from src.hr.signatures.models import SavedSignature, SignedDocument
from tests.hr.test_signatures import leave_payload, setup


@pytest.mark.asyncio
async def test_deletion_removes_the_saved_signature_and_keeps_signed_documents(
    db_async,
):
    from src.hr.leave import service as leave_service

    actor, dept, saved = await setup(db_async)
    leave = await leave_service.create_leave_request(
        session=db_async,
        current_user=actor,
        payload=leave_payload(dept.id, signature_version=saved.version),
    )
    record = await db_async.scalar(
        select(SignedDocument).where(SignedDocument.entity_id == leave.id)
    )
    original = record.pdf
    actor_id = actor.id
    record_id = record.id
    stored_hash = record.sha256
    snapshot = json.loads(record.snapshot)
    assert await db_async.get(SavedSignature, actor_id) is not None

    await auth_service.delete_user(session=db_async, user=actor)
    db_async.expire_all()

    assert await db_async.get(SavedSignature, actor_id) is None
    kept = await db_async.get(SignedDocument, record_id)
    assert kept is not None
    assert kept.pdf == original
    assert hashlib.sha256(kept.pdf).hexdigest() == stored_hash == kept.sha256
    # It still renders from its own snapshot, without the saved picture.
    assert service.render_pdf(snapshot, None).startswith(b"%PDF-")
