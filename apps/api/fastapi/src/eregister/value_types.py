"""The type of every workbook value in an observation body, checked first.

A body is free-form JSON, and each workbook field is text: the group as it was keyed.
A number, true or false, a list or an object is refused with the field's name and never
converted, because ``0149`` and ``149`` are different groups. ``null`` means not
recorded, the same as leaving the field out.

Used wherever a body enters the register or is approved or sent (``entries``), for every
kind of report.
"""

from typing import Any

from .schemas import SynopValidationIssue, SynopWorkbook

CODE = "wrong_type"
WORKBOOK = "workbook"

_NAMES: dict[type, str] = {
    str: "text",
    bool: "true or false",
    int: "a number",
    float: "a number",
    list: "a list",
    dict: "an object",
}


def _issue(field: str, expected: str, value: object) -> SynopValidationIssue:
    found = _NAMES.get(type(value), "another type")
    return SynopValidationIssue(
        field=field, code=CODE, message=f"must be {expected}, not {found}"
    )


def check(body: Any) -> list[SynopValidationIssue]:
    """One error per field with a value of the wrong type.

    Fields can be flat or under ``workbook``, and some readers take the flat ones
    either way, so both places are checked.
    """
    if not isinstance(body, dict):
        return [_issue("body", "an object", body)]
    nested = body.get(WORKBOOK)
    if nested is not None and not isinstance(nested, dict):
        return [_issue(WORKBOOK, "an object", nested)]
    wrong: dict[str, object] = {}
    for values in (body, nested or {}):
        for field in SynopWorkbook.model_fields:
            value = values.get(field)
            if value is not None and not isinstance(value, str):
                wrong[field] = value
    return [_issue(field, "text", value) for field, value in wrong.items()]
