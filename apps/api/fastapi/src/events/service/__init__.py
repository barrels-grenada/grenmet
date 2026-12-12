"""Barrels Events business rules.

Filtering, joins and counts happen in SQL; Pydantic shapes the result at the
edge. Safety rules live here so every client gets them:

- direct messages only between accepted connections or members of a shared
  group (``can_message``);
- a block hides each person from the other: profiles, going lists, people
  suggestions and messaging;
- ``visibility="connections"`` profiles show only name and headline to people
  outside the member's network."""

from .admission import admit_ticket, manifest
from .cancellation import (
    cancel_event,
    cancel_event_for_organisation,
    event_holds_paid_money,
    postpone_event,
    refund_ticket,
)
from .common import FRIDAY, GOING_PREVIEW, GRENADA, SUNDAY, UTC_TZ, when_window
from .discover import (
    get_group,
    get_listing,
    get_organiser,
    list_groups,
    list_listings,
    set_follow,
    set_membership,
    set_rsvp,
    set_saved,
)
from .messaging import get_thread, list_threads, open_direct_thread, send_message
from .moderation import (
    create_suggestion,
    list_reports,
    list_suggestions,
    update_report,
    update_suggestion,
)
from .network import (
    accept_connection,
    create_report,
    get_person,
    network,
    plans,
    remove_connection,
    request_connection,
    set_block,
)
from .organiser_admin import (
    create_listing,
    create_organiser,
    listing_activity,
    managed_organiser,
    organiser_public,
    pending_organisers,
    request_organiser,
    resubmit_organiser,
    review_organiser,
    set_organiser_logo,
    update_listing,
    update_organiser_profile,
)
from .outlet import (
    close_till,
    get_sale,
    open_till,
    sell_tickets,
)
from .outlet import (
    overview as outlet_overview,
)
from .people import (
    blocked_ids,
    can_message,
    connection_state,
    get_or_create_profile,
    my_profile,
    update_profile,
)
from .settlement import organiser_settlement, settlement, settlement_csv
from .taxonomy import category_tree
from .ticketing import (
    cancel_ticket,
    claim_tickets,
    has_order_for_key,
    my_order,
    my_ticket,
    my_tickets,
)

__all__ = [
    "FRIDAY",
    "GOING_PREVIEW",
    "GRENADA",
    "SUNDAY",
    "UTC_TZ",
    "accept_connection",
    "admit_ticket",
    "blocked_ids",
    "can_message",
    "cancel_event",
    "cancel_event_for_organisation",
    "cancel_ticket",
    "category_tree",
    "claim_tickets",
    "close_till",
    "connection_state",
    "create_listing",
    "create_organiser",
    "create_report",
    "create_suggestion",
    "event_holds_paid_money",
    "get_group",
    "get_listing",
    "get_or_create_profile",
    "get_organiser",
    "get_person",
    "get_sale",
    "get_thread",
    "has_order_for_key",
    "list_groups",
    "list_listings",
    "list_reports",
    "list_suggestions",
    "list_threads",
    "listing_activity",
    "managed_organiser",
    "manifest",
    "my_order",
    "my_profile",
    "my_ticket",
    "my_tickets",
    "network",
    "open_direct_thread",
    "open_till",
    "organiser_public",
    "organiser_settlement",
    "outlet_overview",
    "pending_organisers",
    "plans",
    "postpone_event",
    "refund_ticket",
    "remove_connection",
    "request_connection",
    "request_organiser",
    "resubmit_organiser",
    "review_organiser",
    "sell_tickets",
    "send_message",
    "set_block",
    "set_follow",
    "set_membership",
    "set_organiser_logo",
    "set_rsvp",
    "set_saved",
    "settlement",
    "settlement_csv",
    "update_listing",
    "update_organiser_profile",
    "update_profile",
    "update_report",
    "update_suggestion",
    "when_window",
]
