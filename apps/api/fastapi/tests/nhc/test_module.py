"""The NHC feed is its own module (#2997): same URLs, own manifest and worker."""

from pathlib import Path

from src.domains import DOMAINS

WXWATCH_SRC = Path(__file__).resolve().parents[2] / "src" / "wxwatch"


def test_nhc_manifest_mounts_the_workspace_router() -> None:
    nhc = next(domain for domain in DOMAINS if domain.name == "nhc")
    assert [(m.key, m.router) for m in nhc.mounts] == [
        ("nhc.nhc", "src.nhc.router:router")
    ]
    assert not any(m.key == "wxwatch.nhc" for d in DOMAINS for m in d.mounts)


def test_nhc_routes_keep_their_prefix_and_tag() -> None:
    from src.nhc.router import router

    assert router.prefix == "/wxwatch/nhc"
    assert router.tags == ["wxwatch-nhc"]


def test_wxwatch_holds_no_nhc_collection_code() -> None:
    assert not list(WXWATCH_SRC.glob("nhc_*.py"))


def test_nhc_worker_settings_live_in_nhc() -> None:
    from src.nhc.worker import NhcWorkerSettings

    assert NhcWorkerSettings.queue_name == "grenmet:nhc"
