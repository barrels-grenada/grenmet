"""Add a real owner to data exports and backfill it from `prepared_by` (#4092).

The backfill links a row only when its `prepared_by` text names exactly one
user (full name "First Last", else username). Ambiguous or unknown names stay
NULL, so those rows are visible to staff only. The reverse drops the column.
"""
import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


def backfill_requested_by(apps, schema_editor):
    app_label, model_name = settings.AUTH_USER_MODEL.split(".")
    User = apps.get_model(app_label, model_name)

    # label -> user ids that produce it (the label the export views stored)
    owners = {}
    for user in User.objects.all().only("id", "username", "first_name", "last_name"):
        if user.first_name and user.last_name:
            label = f"{user.first_name} {user.last_name}"
        else:
            label = user.username
        owners.setdefault(label, []).append(user.id)

    for model_name in ("DataFile", "CombineDataFile"):
        Model = apps.get_model("wx", model_name)
        names = (
            Model.objects.filter(requested_by__isnull=True, prepared_by__isnull=False)
            .values_list("prepared_by", flat=True)
            .distinct()
        )
        for name in names:
            ids = owners.get(name, [])
            if len(ids) == 1:
                Model.objects.filter(requested_by__isnull=True, prepared_by=name).update(requested_by_id=ids[0])


class Migration(migrations.Migration):

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
        ("wx", "0079_strip_html_from_rich_text_fields"),
    ]

    operations = [
        migrations.AddField(
            model_name="datafile",
            name="requested_by",
            field=models.ForeignKey(
                blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                related_name="+", to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.AddField(
            model_name="combinedatafile",
            name="requested_by",
            field=models.ForeignKey(
                blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL,
                related_name="+", to=settings.AUTH_USER_MODEL,
            ),
        ),
        migrations.RunPython(backfill_requested_by, migrations.RunPython.noop),
    ]
