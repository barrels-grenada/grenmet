"""Request routes (#1892, ADR-0025 zones ``public`` and ``org``).

Routers commit; services flush. The public routes are in ``public_router.py``.
"""

from datetime import date, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, Path, Query, Response, status

from src import idempotency
from src.auth import privileged_mfa
from src.dependencies import SessionDep, TokenDep
from src.exceptions import AppValidationError
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations.dependencies import OrgContext, require_org_permission
from src.pagination import PaginationDep
from src.utils.datetime import utc_now

from . import found_items, privacy, service
from .models import (
    FoundItemState,
    PropertyCategory,
    RequestAction,
    RequestKind,
    RequestState,
)
from .public_router import router as public_router
from .schemas import (
    FoundItemCreate,
    FoundItemDispose,
    FoundItemHandOver,
    FoundItemMatch,
    FoundItemPage,
    FoundItemPublic,
    FoundItemUnmatch,
    FoundItemUpdate,
    RequestAnswer,
    RequestAnswerRequired,
    RequestAssignees,
    RequestAssignment,
    RequestNoteCreate,
    RequestPersonErased,
    RequestPersonExport,
    RequestPersonLookup,
    RequestReopen,
    RequestSettingsPublic,
    RequestSettingsUpdate,
    SeenForm,
    SenderRequestDetail,
    SenderRequestPage,
)

router = APIRouter(prefix="/requests", tags=["requests"])
router.include_router(public_router)

#: A page of the version before sends no body: it does not say what it showed.
_NOTHING_SEEN = SeenForm()
_NO_MATCH_SEEN = FoundItemUnmatch()
_FORM_CLOCK_SKEW = timedelta(minutes=2)


def _retry_time(opened_at: datetime | None, key: str | None, expired: str) -> datetime:
    now = utc_now()
    if opened_at is None:
        return now
    if key is None or opened_at - now > _FORM_CLOCK_SKEW:
        raise AppValidationError("Reload the page and try again.")
    if now - opened_at >= idempotency.TTL:
        raise AppValidationError(expired)
    # Keep the key valid through the form's window, even if its clock was ahead.
    return max(now, opened_at)


Reader = Annotated[OrgContext, Depends(require_org_permission(service.READ_KEY))]
Progresser = Annotated[
    OrgContext, Depends(require_org_permission("requests.requests.progress"))
]
Assigner = Annotated[
    OrgContext, Depends(require_org_permission("requests.requests.assign"))
]
Completer = Annotated[
    OrgContext, Depends(require_org_permission("requests.requests.complete"))
]
Decliner = Annotated[
    OrgContext, Depends(require_org_permission("requests.requests.decline"))
]
Approver = Annotated[
    OrgContext, Depends(require_org_permission("requests.requests.approve"))
]
Reopener = Annotated[
    OrgContext, Depends(require_org_permission("requests.requests.reopen"))
]
NoteWriter = Annotated[
    OrgContext, Depends(require_org_permission("requests.notes.write"))
]
ItemReader = Annotated[
    OrgContext, Depends(require_org_permission("requests.found_items.read"))
]
ItemWriter = Annotated[
    OrgContext, Depends(require_org_permission("requests.found_items.write"))
]
ItemMatcher = Annotated[
    OrgContext, Depends(require_org_permission("requests.found_items.match"))
]
ItemReleaser = Annotated[
    OrgContext, Depends(require_org_permission("requests.found_items.release"))
]
ItemDisposer = Annotated[
    OrgContext, Depends(require_org_permission("requests.found_items.dispose"))
]
SettingsReader = Annotated[
    OrgContext, Depends(require_org_permission("requests.settings.read"))
]
SettingsManager = Annotated[
    OrgContext, Depends(require_org_permission("requests.settings.manage"))
]
PersonExporter = Annotated[
    OrgContext, Depends(require_org_permission("requests.people.export"))
]
PersonEraser = Annotated[
    OrgContext, Depends(require_org_permission("requests.people.erase"))
]

RequestId = Annotated[str, Path(max_length=40, pattern=r"^req_[0-9a-f]{16}$")]
ItemId = Annotated[str, Path(max_length=40, pattern=r"^fnd_[0-9a-f]{16}$")]

READ_ERRORS: dict[int | str, dict[str, Any]] = {**AUTHENTICATED, **BAD_REQUEST}
ITEM_ERRORS: dict[int | str, dict[str, Any]] = {**READ_ERRORS, **NOT_FOUND}
WRITE_ERRORS: dict[int | str, dict[str, Any]] = {**ITEM_ERRORS, **CONFLICT}


# Settings


@router.get(
    "/org/settings",
    response_model=RequestSettingsPublic,
    status_code=status.HTTP_200_OK,
    summary="Read the request settings",
    description="Open forms, airports, teams and the retention period.",
    responses=READ_ERRORS,
)
async def read_request_settings(
    *, session: SessionDep, context: SettingsReader
) -> RequestSettingsPublic:
    return await service.settings_for(session, context)


@router.put(
    "/org/settings",
    response_model=RequestSettingsPublic,
    status_code=status.HTTP_200_OK,
    summary="Save the request settings",
    description=(
        "Replaces every setting. A form is public once its kind is open. With `seen`, "
        "only while the settings are still those. Opening footage requires an active "
        "member who can read both the inbox and footage requests (409 otherwise)."
    ),
    responses={**READ_ERRORS, **CONFLICT},
)
async def save_request_settings(
    *, session: SessionDep, context: SettingsManager, body: RequestSettingsUpdate
) -> RequestSettingsPublic:
    await service.update_settings(session, context.organisation_id, body)
    await session.commit()
    return await service.settings_for(session, context)


# The inbox


@router.get(
    "/org/requests",
    response_model=SenderRequestPage,
    status_code=status.HTTP_200_OK,
    summary="List requests",
    description=(
        "Newest first. Assistance requests are left out for a reader without "
        "`requests.assistance.read`. Camera footage requires the named grant `requests.footage.read`."
    ),
    responses=READ_ERRORS,
)
async def list_requests(
    *,
    session: SessionDep,
    context: Reader,
    page: PaginationDep,
    kind: RequestKind | None = None,
    state: RequestState | None = None,
    team: Annotated[str | None, Query(max_length=80)] = None,
    mine: bool = False,
) -> SenderRequestPage:
    data, count, kinds = await service.inbox(
        session,
        context,
        kind=kind,
        state=state,
        team=team,
        mine=mine,
        skip=page.skip,
        limit=page.size,
    )
    return SenderRequestPage(
        data=data,
        count=count,
        visible_kinds=[kind for kind in RequestKind if kind.value in kinds],
    )


@router.get(
    "/org/requests/{request_id}",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Read a request",
    description="The sender, the answers and the history.",
    responses=ITEM_ERRORS,
)
async def read_request(
    *, session: SessionDep, context: Reader, request_id: RequestId
) -> SenderRequestDetail:
    return await service.detail(session, context, request_id)


@router.post(
    "/org/requests/{request_id}/start",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Start work on a request",
    description="Also used when the sender has answered a question.",
    responses=WRITE_ERRORS,
)
async def start_request(
    *,
    session: SessionDep,
    context: Progresser,
    request_id: RequestId,
    body: Annotated[SeenForm, Body()] = _NOTHING_SEEN,
) -> SenderRequestDetail:
    await service.start(session, context, request_id, body)
    await session.commit()
    return await service.detail(session, context, request_id)


@router.post(
    "/org/requests/{request_id}/wait",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Ask the sender a question",
    description=(
        "Mails the question and waits for the sender. The mail points to the site's "
        "contact form for the answer, except for passenger assistance: there the "
        "question itself must say how to answer. Camera footage requests refuse questions (409)."
    ),
    responses=WRITE_ERRORS,
)
async def wait_for_request_sender(
    *,
    session: SessionDep,
    context: Progresser,
    request_id: RequestId,
    body: RequestAnswerRequired,
) -> SenderRequestDetail:
    await service.wait_for_sender(session, context, request_id, body)
    await session.commit()
    return await service.detail(session, context, request_id)


@router.get(
    "/org/requests/{request_id}/assignees",
    response_model=RequestAssignees,
    status_code=status.HTTP_200_OK,
    summary="List who a request can be assigned to",
    description="Members who may open this request: account id and name only.",
    responses=ITEM_ERRORS,
)
async def list_request_assignees(
    *, session: SessionDep, context: Assigner, request_id: RequestId
) -> RequestAssignees:
    return await service.assignees(session, context, request_id)


@router.put(
    "/org/requests/{request_id}/assignment",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Assign a request",
    description=(
        "To a member who may open it, to a team in the settings, or to neither. The "
        "member is notified."
    ),
    responses=WRITE_ERRORS,
)
async def assign_request(
    *,
    session: SessionDep,
    context: Assigner,
    request_id: RequestId,
    body: RequestAssignment,
) -> SenderRequestDetail:
    await service.assign(session, context, request_id, body)
    await session.commit()
    return await service.detail(session, context, request_id)


@router.post(
    "/org/requests/{request_id}/notes",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Write an internal note",
    description=(
        "Staff only; it is never mailed to the sender. The same note and request "
        "with the same Idempotency-Key write once within 24 hours. A keyed form "
        "can send opened_at, up to two minutes ahead, and expires after 24 hours."
    ),
    responses=WRITE_ERRORS,
)
async def create_request_note(
    *,
    session: SessionDep,
    response: Response,
    context: NoteWriter,
    request_id: RequestId,
    body: RequestNoteCreate,
    key: idempotency.OptionalIdempotencyKey,
) -> SenderRequestDetail:
    now = _retry_time(
        body.opened_at,
        key,
        "This form is too old. Check the notes before sending from a fresh form.",
    )

    async def record() -> idempotency.HandlerResult:
        await service.write_note(session, context, request_id, body.text)
        return status.HTTP_201_CREATED, {}

    if key is None:
        await record()
    else:
        result = await idempotency.run_idempotent(
            session,
            scope=f"requests.note:{context.user.id}",
            organisation_id=context.organisation_id,
            key=key,
            request_body={"request_id": request_id, "text": body.text},
            handler=record,
            now=now,
        )
        if result.replayed:
            response.headers["Idempotency-Replayed"] = "true"
    await session.commit()
    return await service.detail(session, context, request_id)


@router.post(
    "/org/requests/{request_id}/complete",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Complete a request",
    description=(
        "Mails the answer. 409 for a kind that needs an approval decision. Once the "
        "contact details are removed, nothing is mailed and the answer is not kept."
    ),
    responses=WRITE_ERRORS,
)
async def complete_request(
    *,
    session: SessionDep,
    context: Completer,
    request_id: RequestId,
    body: RequestAnswer,
) -> SenderRequestDetail:
    await service.finish(
        session,
        context,
        request_id,
        action=RequestAction.COMPLETED,
        body=body,
    )
    await session.commit()
    return await service.detail(session, context, request_id)


@router.post(
    "/org/requests/{request_id}/decline",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Decline a request",
    description=(
        "Mails the reason. 409 for a kind that needs an approval decision. Once the "
        "contact details are removed, nothing is mailed and the reason is not kept."
    ),
    responses=WRITE_ERRORS,
)
async def decline_request(
    *,
    session: SessionDep,
    context: Decliner,
    request_id: RequestId,
    body: RequestAnswerRequired,
) -> SenderRequestDetail:
    await service.finish(
        session, context, request_id, action=RequestAction.DECLINED, body=body
    )
    await session.commit()
    return await service.detail(session, context, request_id)


@router.post(
    "/org/requests/{request_id}/approve",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Approve a request",
    description=(
        "Filming, late opening and cold storage mail the answer. "
        "Camera footage requires the named grant and sends fixed next steps instead. 409 for a "
        "request sent from your own email address, and once the contact details are "
        "removed: such a request can only be refused."
    ),
    responses=WRITE_ERRORS,
)
async def approve_request(
    *,
    session: SessionDep,
    context: Approver,
    request_id: RequestId,
    body: RequestAnswer,
) -> SenderRequestDetail:
    await service.finish(
        session, context, request_id, action=RequestAction.APPROVED, body=body
    )
    await session.commit()
    return await service.detail(session, context, request_id)


@router.post(
    "/org/requests/{request_id}/reject",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Refuse a request that needs approval",
    description=(
        "Filming, late opening and cold storage mail the reason. "
        "Camera footage requires the named grant and sends fixed next steps instead. 409 for a "
        "request sent from your own email address."
    ),
    responses=WRITE_ERRORS,
)
async def reject_request(
    *,
    session: SessionDep,
    context: Approver,
    request_id: RequestId,
    body: RequestAnswerRequired,
) -> SenderRequestDetail:
    await service.finish(
        session, context, request_id, action=RequestAction.REFUSED, body=body
    )
    await session.commit()
    return await service.detail(session, context, request_id)


@router.post(
    "/org/requests/{request_id}/reopen",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Reopen a closed request",
    description=(
        "Needs a reason, which stays internal. Mails the sender that the request is "
        "looked at again. Not possible once the contact details are removed."
    ),
    responses=WRITE_ERRORS,
)
async def reopen_request(
    *,
    session: SessionDep,
    context: Reopener,
    request_id: RequestId,
    body: RequestReopen,
) -> SenderRequestDetail:
    await service.reopen(session, context, request_id, body)
    await session.commit()
    return await service.detail(session, context, request_id)


# Found items


@router.get(
    "/org/found-items",
    response_model=FoundItemPage,
    status_code=status.HTTP_200_OK,
    summary="List found items",
    description="Latest found first.",
    responses=READ_ERRORS,
)
async def list_found_items(
    *,
    session: SessionDep,
    context: ItemReader,
    page: PaginationDep,
    state: FoundItemState | None = None,
    category: PropertyCategory | None = None,
    found_from: date | None = None,
) -> FoundItemPage:
    return await found_items.list_items(
        session,
        context,
        state=state,
        category=category,
        found_from=found_from,
        skip=page.skip,
        limit=page.size,
    )


@router.post(
    "/org/found-items",
    response_model=FoundItemPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Record a found item",
    description=(
        "Answers the reference to write on the item's label. With an `Idempotency-Key` "
        "the same form sent twice within 24 hours records one item. A keyed form "
        "can send opened_at, up to two minutes ahead, and expires after 24 hours."
    ),
    responses=WRITE_ERRORS,
)
async def create_found_item(
    *,
    session: SessionDep,
    response: Response,
    context: ItemWriter,
    body: FoundItemCreate,
    key: idempotency.OptionalIdempotencyKey,
) -> FoundItemPublic:
    now = _retry_time(
        body.opened_at,
        key,
        "This form is too old. Check the found items list before recording it again.",
    )

    async def record() -> idempotency.HandlerResult:
        # Only the id is kept for a replay: the description can be removed later.
        made = await found_items.create(session, context, body)
        return status.HTTP_201_CREATED, {"id": made.id}

    if key is None:
        _, made = await record()
    else:
        result = await idempotency.run_idempotent(
            session,
            scope=f"requests.found_item:{context.user.id}",
            organisation_id=context.organisation_id,
            key=key,
            request_body=body.model_dump(mode="json", exclude={"opened_at"}),
            handler=record,
            now=now,
        )
        made = result.body
        if result.replayed:
            response.headers["Idempotency-Replayed"] = "true"
    item = await found_items.find(session, context.organisation_id, made["id"])
    await session.commit()
    return await found_items.to_public(session, context, item)


@router.get(
    "/org/found-items/{item_id}",
    response_model=FoundItemPublic,
    status_code=status.HTTP_200_OK,
    summary="Read a found item",
    description="Where it was found, where it is kept and what became of it.",
    responses=ITEM_ERRORS,
)
async def read_found_item(
    *, session: SessionDep, context: ItemReader, item_id: ItemId
) -> FoundItemPublic:
    item = await found_items.find(session, context.organisation_id, item_id)
    return await found_items.to_public(session, context, item)


@router.patch(
    "/org/found-items/{item_id}",
    response_model=FoundItemPublic,
    status_code=status.HTTP_200_OK,
    summary="Edit a found item",
    description=(
        "Only while the item is still held. With `seen`, only while those fields are "
        "still as they were shown."
    ),
    responses=WRITE_ERRORS,
)
async def update_found_item(
    *,
    session: SessionDep,
    context: ItemWriter,
    item_id: ItemId,
    body: FoundItemUpdate,
) -> FoundItemPublic:
    item = await found_items.update(session, context.organisation_id, item_id, body)
    await session.commit()
    return await found_items.to_public(session, context, item)


@router.post(
    "/org/found-items/{item_id}/match",
    response_model=FoundItemPublic,
    status_code=status.HTTP_200_OK,
    summary="Match a found item to a request",
    description="The request must be an open lost property request.",
    responses=WRITE_ERRORS,
)
async def match_found_item(
    *,
    session: SessionDep,
    context: ItemMatcher,
    item_id: ItemId,
    body: FoundItemMatch,
) -> FoundItemPublic:
    item = await found_items.match(session, context, item_id, body.request_id)
    await session.commit()
    return await found_items.to_public(session, context, item)


@router.post(
    "/org/found-items/{item_id}/unmatch",
    response_model=FoundItemPublic,
    status_code=status.HTTP_200_OK,
    summary="Undo a match",
    description=(
        "The item goes back to storage. With `matched_request_id`, only while it is "
        "still matched to that request."
    ),
    responses=WRITE_ERRORS,
)
async def unmatch_found_item(
    *,
    session: SessionDep,
    context: ItemMatcher,
    item_id: ItemId,
    body: Annotated[FoundItemUnmatch, Body()] = _NO_MATCH_SEEN,
) -> FoundItemPublic:
    item = await found_items.unmatch(session, context, item_id, body)
    await session.commit()
    return await found_items.to_public(session, context, item)


@router.post(
    "/org/found-items/{item_id}/hand-over",
    response_model=FoundItemPublic,
    status_code=status.HTTP_200_OK,
    summary="Hand a found item over",
    description=(
        "Records who collected it, after their identity was checked. Final. Send the "
        "match that was shown as `matched_request_id`: another one now is a 409."
    ),
    responses=WRITE_ERRORS,
)
async def hand_over_found_item(
    *,
    session: SessionDep,
    context: ItemReleaser,
    item_id: ItemId,
    body: FoundItemHandOver,
) -> FoundItemPublic:
    item = await found_items.hand_over(session, context, item_id, body)
    await session.commit()
    return await found_items.to_public(session, context, item)


@router.post(
    "/org/found-items/{item_id}/dispose",
    response_model=FoundItemPublic,
    status_code=status.HTTP_200_OK,
    summary="Dispose of a found item",
    description="Records what was done with it. A matched item is refused. Final.",
    responses=WRITE_ERRORS,
)
async def dispose_found_item(
    *,
    session: SessionDep,
    context: ItemDisposer,
    item_id: ItemId,
    body: FoundItemDispose,
) -> FoundItemPublic:
    item = await found_items.dispose(session, context, item_id, body.note)
    await session.commit()
    return await found_items.to_public(session, context, item)


# One person's data


@router.post(
    "/org/people/export",
    response_model=RequestPersonExport,
    status_code=status.HTTP_200_OK,
    summary="Export what is held about a sender",
    description=(
        "Every request sent with the email in the body, internal notes included. "
        "Without `requests.assistance.read` it leaves assistance requests out and says "
        "how many. If footage_included is false, a person with the footage grant "
        "must also run this export. The flag reflects only the operator's access. "
        "Anybody can type an address, so requests others sent with it are in "
        "it too. Check that the person asking owns the address first. `collected_by` can "
        "name somebody else, who came for the item: decide on that name before you pass "
        "the export on. It is audited and needs an account session with two-step sign-in."
    ),
    responses=READ_ERRORS,
)
async def export_request_person(
    *,
    session: SessionDep,
    context: PersonExporter,
    token: TokenDep,
    body: RequestPersonLookup,
) -> RequestPersonExport:
    await privileged_mfa.require_mfa_session(session, context.user, token=token)
    found = await privacy.export_person(session, context, str(body.email))
    privacy.record_privacy_action(
        session,
        organisation_id=context.organisation_id,
        actor_id=context.user.id,
        action="export",
        requests=sum(row.kind != RequestKind.FOOTAGE for row in found.requests),
    )
    await session.commit()
    return found


@router.post(
    "/org/people/erase",
    response_model=RequestPersonErased,
    status_code=status.HTTP_200_OK,
    summary="Erase a sender's details",
    description=(
        "Removes the contact details, answers and texts of every request sent with "
        "the email in the body, including assistance, and the associated sender mail. "
        "Footage requires its named grant. If footage_included is false, a person "
        "with the grant must also run this erasure. The flag reflects only access. "
        "Irreversible. Needs an account session with two-step sign-in."
    ),
    responses=READ_ERRORS,
)
async def erase_request_person(
    *,
    session: SessionDep,
    context: PersonEraser,
    token: TokenDep,
    body: RequestPersonLookup,
) -> RequestPersonErased:
    await privileged_mfa.require_mfa_session(session, context.user, token=token)
    result = await privacy.erase_person(session, context, str(body.email))
    await session.commit()
    return result
