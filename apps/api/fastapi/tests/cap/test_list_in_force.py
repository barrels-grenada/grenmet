"""The warning desk asks for what is in force, not the newest published messages."""

from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import router
from src.cap import service as cap_service
from src.cap.models import CapLifecycleState
from src.cap.schemas import CapAlertAction, CapPublishAction
from src.pagination import PaginationParams
from tests.factories import make_user

from .test_cap_state_machine import _create_alert_for_test, _publish_approved


async def test_cancel_messages_can_be_left_out_of_the_published_list(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async, superuser=True)
    ids = []
    for _ in range(2):
        draft = await _create_alert_for_test(db_async, user)
        await _publish_approved(
            session=db_async,
            current_user=user,
            alert_id=draft.id,
            payload=CapPublishAction(),
        )
        ids.append(draft.id)
    standing, withdrawn = ids
    await cap_service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=withdrawn,
        payload=CapAlertAction(note="Seas have eased"),
    )

    # One place only: the Cancel message is the newest and would take it.
    listed = await router.read_alerts(
        session=db_async,
        current_user=user,
        pagination=PaginationParams(size=1),
        lifecycle_state=CapLifecycleState.PUBLISHED,
        exclude_cancel=True,
    )

    assert [alert.id for alert in listed.data] == [standing]
    assert listed.count == 1
