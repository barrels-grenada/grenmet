"""The files eRegister hands to wis2box: folder, name and every byte (#3041).

The expected file was written by the code from before eRegister used the shared storage
module, and these tests pass on that code too. A change here changes what the station
reports, so it needs the same decision as a change to the CSV itself.
"""

import os
import re
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.cap import tasks as cap_tasks
from src.cap.config import Wis2boxCapConfig
from src.eregister import publisher, sends
from src.eregister.config import Wis2boxConfig
from src.storage.service import StorageService
from src.storage.wis2box_incoming import Wis2boxIncomingConfig
from tests import test_eregister_send as send_tests

send_client = send_tests.send_client
incoming = send_tests.incoming

REPOSITORY = Path(__file__).resolve().parents[4]
FOLDER = (
    "origin/a/wis2/gd-metservice/data/core/weather/surface-based-observations/synop"
)
NAME = "wmo_data_0-20000-0-78958_20260330T1200.csv"
KEY = f"{FOLDER}/{NAME}"
EXPECTED = (
    Path(__file__).parent / "fixtures" / "eregister_wis2box" / NAME
).read_bytes()

TEXTS = [
    EXPECTED.decode(),
    "",
    "no line end",
    "a,b\r\nc,d\n\n",
    "Point Salines °C é \u2028 😀\n",
]


def test_an_empty_value_in_the_environment_means_the_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The deployment passes a variable nobody set as an empty text. With an empty topic
    the file would lie where wis2box looks for nothing, and the look at the network
    would find no report of ours."""
    for name in ("WIS2BOX_TOPIC_HIERARCHY", "WIS2BOX_S3_BUCKET", "WIS2BOX_WIGOS_ID"):
        monkeypatch.setenv(name, "")
    config = Wis2boxConfig(_env_file=None)
    assert config.WIS2BOX_TOPIC_HIERARCHY == FOLDER
    assert config.WIS2BOX_S3_BUCKET == "wis2box-incoming"
    assert config.WIS2BOX_WIGOS_ID == "0-20000-0-78958"


def test_an_empty_value_switches_nothing_on(monkeypatch: pytest.MonkeyPatch) -> None:
    """The settings that switch something on have no default: empty stays off. The others
    say where a file goes and what it says, and are read only once a target is set. A new
    setting that is not off when empty has to be put on this list on purpose."""
    empty_is_off = {
        "WIS2BOX_INCOMING_DIR",
        "WIS2BOX_S3_ENDPOINT_URL",
        "WIS2BOX_S3_ACCESS_KEY_ID",
        "WIS2BOX_S3_SECRET_ACCESS_KEY",
        "WIS2BOX_CAP_TOPIC_HIERARCHY",
    }
    empty_is_the_default = {
        "WIS2BOX_S3_BUCKET",
        "WIS2BOX_TOPIC_HIERARCHY",
        "WIS2BOX_MAX_ATTEMPTS",
        "WIS2BOX_WIGOS_ID",
        "WIS2BOX_STATION_LATITUDE",
        "WIS2BOX_STATION_LONGITUDE",
        "WIS2BOX_STATION_HEIGHT_M",
        "WIS2BOX_BAROMETER_HEIGHT_M",
        "WIS2BOX_THERMOMETER_HEIGHT_M",
        "WIS2BOX_ANEMOMETER_HEIGHT_M",
    }
    for name in (*Wis2boxConfig.model_fields, *Wis2boxCapConfig.model_fields):
        monkeypatch.setenv(name, "")
    observations = Wis2boxConfig(_env_file=None)
    warnings = Wis2boxCapConfig(_env_file=None)
    values = observations.model_dump() | warnings.model_dump()
    assert {name for name, value in values.items() if value is None} == empty_is_off
    assert set(values) - empty_is_off == empty_is_the_default

    # No target: nothing is sent, nothing is looked for.
    assert observations.sink is None
    assert publisher.default_sink(observations) is None
    # Warnings stay off with an empty topic, also where a target is set for observations.
    monkeypatch.setattr(cap_tasks, "wis2box_cap_config", warnings)
    monkeypatch.setattr(
        cap_tasks,
        "wis2box_incoming_config",
        Wis2boxIncomingConfig(_env_file=None, WIS2BOX_INCOMING_DIR="/somewhere"),
    )
    assert cap_tasks.wis2box_enabled() is False


def test_the_deployment_hands_over_five_of_them() -> None:
    """These arrive as an empty text where nobody filled them in. Two of them have a
    default: with a target set, an empty one now means that default."""
    compose = (REPOSITORY / "infra/docker/docker-compose.deploy.yml").read_text()
    assert set(re.findall(r"^ +(WIS2BOX_\w+): \$\{\1:-\}$", compose, re.M)) == {
        "WIS2BOX_S3_ENDPOINT_URL",
        "WIS2BOX_S3_ACCESS_KEY_ID",
        "WIS2BOX_S3_SECRET_ACCESS_KEY",
        "WIS2BOX_S3_BUCKET",
        "WIS2BOX_TOPIC_HIERARCHY",
    }


def _writer_from_before(root: Path) -> Callable[[str, str], None]:
    """eRegister's own directory writer, as it was."""

    def put(key: str, content: str) -> None:
        target = (root / key).resolve()
        if root.resolve() not in target.parents:
            raise ValueError("Object key escapes the incoming directory")
        target.parent.mkdir(parents=True, exist_ok=True)
        handle, temporary = tempfile.mkstemp(dir=target.parent, suffix=".part")
        with os.fdopen(handle, "w", encoding="utf-8", newline="") as stream:
            stream.write(content)
        Path(temporary).replace(target)

    return put


def _tree(root: Path) -> dict[str, tuple[int, bytes]]:
    """Every folder and file below ``root`` with its permissions and content."""
    return {
        path.relative_to(root).as_posix(): (
            path.stat().st_mode,
            path.read_bytes() if path.is_file() else b"",
        )
        for path in root.rglob("*")
    }


async def test_an_approved_hour_gives_the_same_folder_name_and_bytes(
    send_client: tuple[httpx.AsyncClient, User],
    db_async: AsyncSession,
    incoming: Path,
) -> None:
    client, _ = send_client
    observation = await send_tests.save(client, accepted=True)
    response = await client.post(
        f"/api/v1/eregister/observations/{observation}/publish"
    )
    assert response.status_code == 202, response.text
    await publisher.process_due_publications(
        session=db_async, config=sends.wis2box_settings
    )
    files = {name: content for name, (_, content) in _tree(incoming).items() if content}
    assert files == {KEY: EXPECTED}


def test_the_directory_gets_the_same_tree_as_from_the_writer_before(
    tmp_path: Path,
) -> None:
    before, now = tmp_path / "before", tmp_path / "now"
    before.mkdir()
    now.mkdir()
    old = _writer_from_before(before)
    new = publisher.default_sink(
        Wis2boxConfig(_env_file=None, WIS2BOX_INCOMING_DIR=str(now))
    )
    assert new is not None
    for put in (old, new):
        for number, content in enumerate(TEXTS):
            put(f"{FOLDER}/{number}.csv", content)
        # A correction has the name of the original and replaces it.
        put(KEY, "first\n")
        put(KEY, EXPECTED.decode())
    assert _tree(now) == _tree(before)
    assert (now / KEY).read_bytes() == EXPECTED


def test_the_bucket_gets_the_same_request(monkeypatch: pytest.MonkeyPatch) -> None:
    requests: list[dict[str, Any]] = []
    targets: list[tuple[str | None, str | None, str | None]] = []

    class Client:
        def put_object(self, **request: Any) -> None:
            requests.append(request)

    def client(service: StorageService) -> Client:
        config = service._config
        targets.append(
            (
                config.STORAGE_ENDPOINT_URL,
                config.STORAGE_ACCESS_KEY_ID,
                config.STORAGE_SECRET_ACCESS_KEY,
            )
        )
        return Client()

    monkeypatch.delenv("WIS2BOX_INCOMING_DIR", raising=False)
    monkeypatch.setattr(StorageService, "client", property(client))
    put = publisher.default_sink(
        Wis2boxConfig(
            _env_file=None,
            WIS2BOX_S3_ENDPOINT_URL="https://s3.example",
            WIS2BOX_S3_BUCKET="wis2box-incoming",
            WIS2BOX_S3_ACCESS_KEY_ID="k",
            WIS2BOX_S3_SECRET_ACCESS_KEY="s",
        )
    )
    assert put is not None
    put(KEY, EXPECTED.decode())
    assert requests == [
        {
            "Bucket": "wis2box-incoming",
            "Key": KEY,
            "Body": EXPECTED,
            "ContentType": "text/csv",
        }
    ]
    assert targets == [("https://s3.example", "k", "s")]
