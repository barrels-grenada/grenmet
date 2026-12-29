"""Download the public sources used to cross-check the election history.

Run from the app: python3 scripts/history/capture_sources.py --out ~/elections-sources

The files are other publishers' work, so they stay outside this public
repository: the script refuses an output folder inside any Git checkout, other
worktrees included. Each file gets a neighbour `<name>.source.json` with its
address, time and SHA-256. A file that is already there is never replaced.
Official Parliamentary Elections Office registers: import_peo_registers.py.
"""

import argparse
import hashlib
import json
import os
import sys
from dataclasses import dataclass
from datetime import UTC, datetime
from http.client import HTTPException, IncompleteRead
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

USER_AGENT = "Elections Grenada source verification"
MAX_BYTES = 100 * 1024 * 1024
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


# geoBoundaries keeps its files on GitHub, which redirects to its content hosts.
HOSTS = {urlsplit(source.url).hostname.removeprefix("www.") for source in SOURCES} | {
    "github.com",
    "raw.githubusercontent.com",
    "media.githubusercontent.com",
}


def check_output_folder(folder):
    folder = Path(folder).expanduser().resolve()
    for parent in (folder, *folder.parents):
        if (parent / ".git").exists():
            raise ValueError(f"Choose a folder outside the Git checkout {parent}")
    return folder


def check_address(url):
    parts = urlsplit(url)
    if parts.scheme != "https":
        raise ValueError(f"Not an https address: {url}")
    if (parts.hostname or "").removeprefix("www.") not in HOSTS:
        raise ValueError(f"Not a host on the source list: {url}")


class CheckedRedirects(HTTPRedirectHandler):
    """Check every redirect target before it is requested."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_address(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def read_all(response, limit=MAX_BYTES):
    content = response.read(limit + 1)
    if len(content) > limit:
        raise ValueError(f"Larger than {limit} bytes")
    # A read with a size does not report a cut-off download by itself.
    if response.length:
        raise IncompleteRead(content, response.length)
    return content


def fetch(url):
    check_address(url)
    request = Request(url, headers={"User-Agent": USER_AGENT})
    with build_opener(CheckedRedirects).open(request, timeout=90) as response:
        content = read_all(response)
        return content, response.headers.get_content_type(), response.geturl()


def check_content(path, content):
    if path.suffix == ".pdf" and not content.startswith(b"%PDF"):
        raise ValueError("Expected a PDF")
    if path.suffix == ".xlsx" and not content.startswith(b"PK"):
        raise ValueError("Expected a spreadsheet")
    if path.suffix in {".json", ".geojson"}:
        try:
            data = json.loads(content)
        except ValueError as error:
            raise ValueError("Expected JSON") from error
        if not isinstance(data, dict):
            raise ValueError("Expected a JSON object")


def write_whole(path, content):
    """An interrupted write must not leave a cut file that later runs keep."""
    part = path.with_name(path.name + ".part")
    part.write_bytes(content)
    os.replace(part, path)


def capture(source, root):
    target = root / source.path
    if target.exists():
        try:
            check_content(target, target.read_bytes())
        except ValueError as error:
            raise ValueError(f"{error}; delete {target} and run again") from error
        return "kept"
    content, media_type, final_url = fetch(source.url)
    check_content(target, content)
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
    write_whole(
        target.with_name(target.name + ".source.json"),
        (json.dumps(record, indent=2) + "\n").encode(),
    )
    write_whole(target, content)
    return "downloaded"


def boundary_sources(root):
    """The boundary files named by the geoBoundaries metadata, once it is here."""
    metadata = root / GEOBOUNDARIES
    if not metadata.exists():
        return []
    try:
        check_content(metadata, metadata.read_bytes())
    except ValueError:
        return []  # Already counted as a failure by capture().
    links = json.loads(metadata.read_bytes())
    return [
        Source(path, str(links[field]), "open parish boundaries")
        for field, path in GEOBOUNDARIES_FILES.items()
        if links.get(field)
    ]


def run(root, sources=SOURCES):
    failed = 0

    def attempt(source):
        nonlocal failed
        try:
            print(f"{capture(source, root):<11}{source.path}")
        except (OSError, ValueError, HTTPException) as error:
            failed += 1
            print(f"{'failed':<11}{source.path}: {error}")

    for source in sources:
        attempt(source)
    for source in boundary_sources(root):
        attempt(source)
    return failed


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True, help="folder outside any Git checkout")
    try:
        root = check_output_folder(parser.parse_args().out)
    except ValueError as error:
        parser.error(str(error))
    failed = run(root)
    print(f"{failed} failed. Files: {root}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
