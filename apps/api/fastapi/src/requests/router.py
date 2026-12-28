"""Request routes (#1892, ADR-0025 zones ``public`` and ``org``).

Routers commit; services flush. The public routes are in ``public_router.py``.
"""

from collections.abc import Awaitable, Callable
from datetime import date, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, Response, status
from pydantic.json_schema import SkipJsonSchema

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

MAX_FORM_CLOCK_SKEW = timedelta(minutes=2)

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
        "only while the settings are still those."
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
        "`requests.assistance.read`."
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
    data, count = await service.inbox(
        session,
        context,
        kind=kind,
        state=state,
        team=team,
        mine=mine,
        skip=page.skip,
        limit=page.size,
    )
    return SenderRequestPage(data=data, count=count)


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


async def _commit_detail(
    session: SessionDep, context: OrgContext, request_id: str
) -> SenderRequestDetail:
    # A fresh read after commit could refuse access to an already saved change.
    detail = await service.detail(session, context, request_id)
    await session.commit()
    return detail


async def _commit_change(
    session: SessionDep,
    context: OrgContext,
    request_id: str,
    body: SeenForm | None,
    action: RequestAction,
    change: Callable[[], Awaitable[None]],
) -> SenderRequestDetail:
    if body is None or body.seen is None:
        await change()
    else:
        submission = {
            "request_id": request_id,
            "action": action.value,
            "body": body.model_dump(mode="json", exclude_unset=True),
        }

        async def record() -> idempotency.HandlerResult:
            await change()
            # Replays read the current request so removed answers stay removed.
            return status.HTTP_200_OK, {}

        await idempotency.run_idempotent(
            session,
            scope=f"requests.step:{context.user.id}",
            organisation_id=context.organisation_id,
            key=idempotency.hash_request(submission),
            request_body=submission,
            handler=record,
        )
    return await _commit_detail(session, context, request_id)


@router.post(
    "/org/requests/{request_id}/start",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Start work on a request",
    description=(
        "Also used when the sender has answered a question. Send the assignee shown "
        "as seen.assignee_user_id (null for nobody) to refuse a changed assignment."
    ),
    responses=WRITE_ERRORS,
)
async def start_request(
    *,
    session: SessionDep,
    context: Progresser,
    request_id: RequestId,
    body: SeenForm | SkipJsonSchema[None] = None,
) -> SenderRequestDetail:
    return await _commit_change(
        session,
        context,
        request_id,
        body,
        RequestAction.STARTED,
        lambda: service.start(session, context, request_id, body),
    )


@router.post(
    "/org/requests/{request_id}/wait",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Ask the sender a question",
    description=(
        "Mails the question and waits for the sender. The mail points to the site's "
        "contact form for the answer, except for passenger assistance: there the "
        "question itself must say how to answer, for example with a phone number."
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
    return await _commit_change(
        session,
        context,
        request_id,
        body,
        RequestAction.WAITING,
        lambda: service.wait_for_sender(session, context, request_id, body),
    )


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
        "member is notified. With take, assigns to the caller, keeps the current team, "
        "and starts a new request in the same transaction when the caller may start work. "
        "With seen, Take leaves a request already assigned to the caller as it is. "
        "An unchanged retry reads the current request. A different action on an "
        "older view is refused."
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
    return await _commit_change(
        session,
        context,
        request_id,
        body,
        RequestAction.ASSIGNED,
        lambda: service.assign(session, context, request_id, body),
    )


@router.post(
    "/org/requests/{request_id}/notes",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Write an internal note",
    description=(
        "Staff only; it is never mailed to the sender. Reuse the Idempotency-Key "
        "with the same request and text within 24 hours to retry without writing a "
        "second note. A keyed form may send `opened_at` up to two minutes ahead. "
        "When supplied, the form is refused once it is 24 hours old."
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
    now = utc_now()
    opened = body.opened_at
    if opened is not None:
        if key is None or opened > now + MAX_FORM_CLOCK_SKEW:
            raise AppValidationError("Open the request again to send this note")
        if now - opened >= idempotency.TTL:
            raise AppValidationError(
                "This note form is too old. Check the notes first, then open the request again to send it"
            )

    async def record() -> idempotency.HandlerResult:
        await service.write_note(session, context, request_id, body.text)
        # The reply is read afresh, so this record cannot keep an erased note.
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
            keep_until=opened + idempotency.TTL if opened is not None else None,
        )
        if result.replayed:
            response.headers["Idempotency-Replayed"] = "true"
    return await _commit_detail(session, context, request_id)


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
    return await _commit_change(
        session,
        context,
        request_id,
        body,
        RequestAction.COMPLETED,
        lambda: service.finish(
            session,
            context,
            request_id,
            action=RequestAction.COMPLETED,
            body=body,
        ),
    )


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
    return await _commit_change(
        session,
        context,
        request_id,
        body,
        RequestAction.DECLINED,
        lambda: service.finish(
            session, context, request_id, action=RequestAction.DECLINED, body=body
        ),
    )


@router.post(
    "/org/requests/{request_id}/approve",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Approve a request",
    description=(
        "Filming, late opening and cold storage only. Mails the answer. 409 for a "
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
    return await _commit_change(
        session,
        context,
        request_id,
        body,
        RequestAction.APPROVED,
        lambda: service.finish(
            session, context, request_id, action=RequestAction.APPROVED, body=body
        ),
    )


@router.post(
    "/org/requests/{request_id}/reject",
    response_model=SenderRequestDetail,
    status_code=status.HTTP_200_OK,
    summary="Refuse a request that needs approval",
    description=(
        "Filming, late opening and cold storage only. Mails the reason. 409 for a "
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
    return await _commit_change(
        session,
        context,
        request_id,
        body,
        RequestAction.REFUSED,
        lambda: service.finish(
            session, context, request_id, action=RequestAction.REFUSED, body=body
        ),
    )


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
    return await _commit_change(
        session,
        context,
        request_id,
        body,
        RequestAction.REOPENED,
        lambda: service.reopen(session, context, request_id, body),
    )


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
        "the same submission within 24 hours records one item. A keyed create may "
        "include `opened_at` up to two minutes ahead. When supplied, the form is "
        "refused once it is 24 hours old. Without `opened_at`, repeating the keyed "
        "submission after 24 hours can record a second item."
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
    now = utc_now()
    opened = body.opened_at
    if opened is not None:
        if key is None or opened > now + MAX_FORM_CLOCK_SKEW:
            raise AppValidationError(
                "Open the found items list again to record this item"
            )
        if now - opened >= idempotency.TTL:
            raise AppValidationError(
                "Check the found items list first, then open a fresh form to record this item"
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
            keep_until=opened + idempotency.TTL if opened is not None else None,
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
    body: FoundItemUnmatch | SkipJsonSchema[None] = None,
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
        "match that was shown as `matched_request_id`: another one now is a 409. "
        "When `origin_request_id` is sent, the item must be matched to that request."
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
        "how many. Anybody can type an address, so requests others sent with it are in "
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
        requests=len(found.requests),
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
        "the email in the body, assistance included, and the request mail sent to it. "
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
    count = await privacy.erase_person(
        session, context.organisation_id, str(body.email)
    )
    privacy.record_privacy_action(
        session,
        organisation_id=context.organisation_id,
        actor_id=context.user.id,
        action="erase",
        requests=count,
    )
    await session.commit()
    return RequestPersonErased(requests=count)
