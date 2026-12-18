"""Data export files: who may read or delete one, and where it lives (#4087).

A request names an export by its database id only. The file path is built here
from the record's integer primary key and the fixed export directory, never
from request text, so `../` and absolute paths cannot reach the filesystem.

Ownership: DataFile and CombineDataFile carry a nullable `requested_by` user
FK (#4092). A file belongs to that user; staff and superusers may reach any
file. `prepared_by` stays as the display name only. Rows with no requester
(old rows whose name matched no single user) are visible to staff only.
"""
import os
import re

from django.conf import settings

from wx.models import CombineDataFile, DataFile

MANUAL_CHECK_ROOT = "/data/documents/ingest/manual/check"

# "12" is a DataFile id; "combine-12" is a CombineDataFile id.
_EXPORT_ID = re.compile(r"(combine-)?([0-9]{1,18})", re.ASCII)


def prepared_by_label(user):
    """The value the export views store in `prepared_by` for this user."""
    if user.first_name and user.last_name:
        return f"{user.first_name} {user.last_name}"
    return user.username


def user_owns_export(user, record):
    if not user.is_authenticated:
        return False
    if user.is_staff or user.is_superuser:
        return True
    return record.requested_by_id is not None and record.requested_by_id == user.pk


def owned_exports(user, queryset):
    """Narrow an export queryset to what `user` may see (staff see all)."""
    if user.is_staff or user.is_superuser:
        return queryset
    return queryset.filter(requested_by_id=user.pk)


def manual_check_dir(user):
    """Per-user staging folder for manual-import uploads (#4092)."""
    return os.path.join(MANUAL_CHECK_ROOT, str(int(user.pk)))


def export_path(name):
    """`name` is built here from an integer id, never from a request."""
    return os.path.join(settings.EXPORTED_DATA_CELERY_PATH, name)


def resolve_export(raw_id, user):
    """Return (record, is_combined) for an id the user may use, else None.

    None covers a malformed id, a missing record and another user's record, so
    callers answer all three with the same 404.
    """
    match = _EXPORT_ID.fullmatch(raw_id or "")
    if match is None:
        return None
    is_combined = match.group(1) is not None
    model = CombineDataFile if is_combined else DataFile
    record = model.objects.filter(pk=int(match.group(2))).first()
    if record is None or not user_owns_export(user, record):
        return None
    return record, is_combined


def csv_name(record):
    return f"{record.pk}.csv"


def xlsx_name(record, is_combined):
    return f"combine-{record.pk}.xlsx" if is_combined else f"{record.pk}.xlsx"
