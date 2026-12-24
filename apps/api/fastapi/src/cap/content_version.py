"""Which text of a warning a person has read (#4753).

``content_version`` is a fingerprint of what a warning says. The desk reads it with the
warning and sends it back with submit, approve and publish, so the API can refuse when
the warning was changed in between. It follows the content only: a colleague who
submits, approves or reviews does not change it, so one version holds from the read to
the publish, and a change of state never stops an emergency publish.

Not ``updated_at``: that is sent in whole seconds, so two edits in one second look the
same, and it also moves with every change of state.
"""

import hashlib
import json
from typing import Any

from src.cap.schemas import CapAlertPublic

#: What a warning says. ``tests/cap/test_cap_content_version.py`` fails for a field of
#: ``CapAlertPublic`` that is neither here nor on its list of fields that say nothing.
CONTENT_FIELDS = frozenset(
    {
        "identifier",
        "sender",
        "status",
        "msg_type",
        "source",
        "scope",
        "restriction",
        "addresses",
        "codes",
        "note",
        "references",
        "incidents",
        "info",
    }
)

# Row ids are new after every save. The link to a saved area is cleared when somebody
# deletes that area, without an edit; the area's own name and shape stay in.
_NOT_CONTENT: dict[str, Any] = {
    "references": {"__all__": {"id"}},
    "info": {
        "__all__": {
            "id": True,
            "resources": {"__all__": {"id"}},
            "areas": {"__all__": {"id", "predefined_area_id"}},
        }
    },
}


def content_version(alert: CapAlertPublic) -> str:
    """The same text for the same content, as the JSON response shows it."""
    content = alert.model_dump(
        mode="json", include=set(CONTENT_FIELDS), exclude=_NOT_CONTENT
    )
    text = json.dumps(content, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(text.encode()).hexdigest()
