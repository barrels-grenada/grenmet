"""Download the public sources used to cross-check the election history.

Run from the app: python3 scripts/history/capture_sources.py --out ~/elections-sources

The files are other publishers' work, so they stay outside this public
repository: the script refuses an output folder inside it, except the ignored
/private folder. Each file gets a neighbour `<name>.source.json` with its
address, time and SHA-256. A file that is already there is never replaced.
Official Parliamentary Elections Office registers: import_peo_registers.py.
"""

import argparse
import hashlib
import json
import sys
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

REPO = Path(__file__).resolve().parents[5]
USER_AGENT = "Elections Grenada source verification"
ELECTION_YEARS = (
    1951,
    1954,
    1957,
    1961,
    1962,
    1967,
    1972,
    1976,
    1984,
    1990,
    1995,
    1999,
    2003,
    2008,
    2013,
    2018,
    2022,
)
GEOBOUNDARIES = "geography/geoboundaries-api.json"
GEOBOUNDARIES_FILES = {
    "gjDownloadURL": "geography/geoboundaries.geojson",
    "simplifiedGeometryGeoJSON": "geography/geoboundaries-simplified.geojson",
}


@dataclass(frozen=True)
class Source:
    path: str
    url: str
    role: str


SOURCES = (
    Source(
        "electionpassport/GD.xlsx",
        "https://www.electionpassport.com/files/GD/GD.xlsx",
        "secondary: constituency and candidate results, 1951-2013",
    ),
    Source(
        "electionpassport/GD-codebook.pdf",
        "https://www.electionpassport.com/files/GD/GD.pdf",
        "codebook for GD.xlsx",
    ),
    Source(
        "pdba/parl51-76.html",
        "https://pdba.georgetown.edu/Elecdata/Grenada/parl51-76.html",
        "secondary: national results, 1951-1976",
    ),
    Source(
        "peo/referendum.html",
        "https://peogrenada.org/Referendum",
        "official: referendum page",
    ),
    Source(
        "ifes/grenada-country-profile.html",
        "https://www.electionguide.org/countries/id/87/",
        "secondary: election dates and turnout",
    ),
    Source(
        "ifes/r01622_0.pdf",
        "https://www.ifes.org/sites/default/files/migrate/r01622_0.pdf",
        "secondary: election context, 1970s-1980s",
    ),
    Source(
        "gred/codebook.pdf",
        "https://electiondataarchive.org/wp-content/uploads/2021/08/GRED_20190215_codebook.pdf",
        "codebook for the registration-only constituency boundaries",
    ),
    Source(
        GEOBOUNDARIES,
        "https://www.geoboundaries.org/api/current/gbOpen/GRD/ADM1/",
        "open parish boundaries: metadata; never a stand-in for constituencies",
    ),
    Source(
        "census/census-report-2011.pdf",
        "https://stats.gov.gd/wp-content/uploads/2021/03/Census-Report-2011-Revised-Final.pdf",
        "official: 2011 population and housing census",
    ),
    *(
        Source(
            f"wikipedia/{year}.html",
            f"https://en.wikipedia.org/wiki/{year}_Grenadian_general_election",
            "tertiary: election context",
        )
        for year in ELECTION_YEARS
    ),
    *(
        Source(
            f"wikipedia/referendum-{year}.html",
            f"https://en.wikipedia.org/wiki/{year}_Grenadian_constitutional_referendum",
            "tertiary: referendum result",
        )
        for year in (2016, 2018)
    ),
)


def check_output_folder(folder, repo=REPO):
    folder, repo = Path(folder).expanduser().resolve(), Path(repo).resolve()
    if folder.is_relative_to(repo) and not folder.is_relative_to(repo / "private"):
        raise ValueError(f"Choose a folder outside the repository, not {folder}")
    return folder


def fetch(url):
    if urlsplit(url).scheme != "https":
        raise ValueError(f"Not an https address: {url}")
    with urlopen(
        Request(url, headers={"User-Agent": USER_AGENT}), timeout=90
    ) as response:
        return response.read(), response.headers.get_content_type(), response.geturl()


def capture(source, root):
    target = root / source.path
    if target.exists():
        return "kept"
    content, media_type, final_url = fetch(source.url)
    if target.suffix == ".pdf" and not content.startswith(b"%PDF"):
        raise ValueError("Expected a PDF")
    if target.suffix == ".xlsx" and not content.startswith(b"PK"):
        raise ValueError("Expected a spreadsheet")
    record = {
        "url": source.url,
        "finalUrl": final_url,
        "role": source.role,
        "retrievedAt": datetime.now(UTC).isoformat(timespec="seconds"),
        "mediaType": media_type,
        "bytes": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
    }
    target.parent.mkdir(parents=True, exist_ok=True)
    # The record goes first: a file without one would be kept unexplained.
    target.with_name(target.name + ".source.json").write_text(
        json.dumps(record, indent=2) + "\n"
    )
    target.write_bytes(content)
    return "downloaded"


def boundary_sources(root):
    """The boundary files named by the geoBoundaries metadata, once it is here."""
    metadata = root / GEOBOUNDARIES
    if not metadata.exists():
        return []
    links = json.loads(metadata.read_text())
    return [
        Source(path, links[field], "open parish boundaries")
        for field, path in GEOBOUNDARIES_FILES.items()
        if links.get(field)
    ]


def run(root, sources=SOURCES):
    failed = 0

    def attempt(source):
        nonlocal failed
        try:
            print(f"{capture(source, root):<11}{source.path}")
        except (OSError, ValueError) as error:
            failed += 1
            print(f"{'failed':<11}{source.path}: {error}")

    for source in sources:
        attempt(source)
    for source in boundary_sources(root):
        attempt(source)
    return failed


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True, help="folder outside this repository")
    try:
        root = check_output_folder(parser.parse_args().out)
    except ValueError as error:
        parser.error(str(error))
    failed = run(root)
    print(f"{failed} failed. Files: {root}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
