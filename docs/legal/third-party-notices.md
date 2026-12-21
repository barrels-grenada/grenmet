# Third-party notices and licence inventory

**Status:** First draft for owner read; not legal advice  
**Owner:** Barrels Grenada engineering (legal review: #934)  
**Last updated:** 2026-12-02

Covers #2357 (part of #2341). It lists the runtime dependencies whose licence asks for a notice or carries a condition, the licences that need an owner decision, and a proposed CI licence gate (not built). Runtime means what ships in a deployed image or a served site: development and test tooling is excluded.

## How the inventory was made

Read from the repository on 2 Dec 2026 with standard local tools only; no dependency was added.

- Python: the closure of the production workspace members (`fast-back`, `gms-ingest`, `wxwatch`, `sutron-collector`, `gnc-collector`) in `uv.lock` with `tomllib`, excluding development groups, `notebooks` and `geonetcast` (185 third-party packages). Licences come from each installed package's metadata (`License-Expression`, `License` or the licence classifier).
- npm: the closure of every workspace `dependencies` and `optionalDependencies` block in `pnpm-lock.yaml` (1,129 package versions, `devDependencies` excluded). Licences come from the `license` field of each installed `package.json`.
- Not covered: Python and npm packages that were not installed locally (about 176 npm platform binaries and a few newer web packages: their licence is taken from the sibling package and marked "to confirm"), container base images and operating-system packages (the image scan and SBOM in [security.md](../security.md) list those), vendored `surface/`, `wis2box/` and `geonetcast/` (below), and fonts or images (`docs/design-system.md`).
- Re-run before a release. The numbers move whenever a lockfile changes.

Summary of licences found: npm is 816 MIT, 48 ISC, 24 BSD-3-Clause, 21 Apache-2.0, 15 BSD-2-Clause and a long tail of permissive licences; Python is mostly MIT, Apache-2.0 and BSD. Among the packages whose licence we could read, none is licensed GPL, AGPL or SSPL. The items below are the exceptions.

## Components that need a notice

All are used unmodified and linked dynamically or loaded as separate files, which is the condition on which LGPL and MPL allow use in a closed product. Distributing a modified copy of any of them would need its source published; Barrels does not modify them.

| Component | Where | Licence | Obligation and how it is met |
| --- | --- | --- | --- |
| `psycopg` 3.3.x and `psycopg-binary` | API and weather service (PostgreSQL driver) | LGPL-3.0-only | Notice and licence text below; the library is a separate installed Python package, replaceable by the user of the image. Source: <https://github.com/psycopg/psycopg> |
| `@img/sharp-libvips-*` (libvips, ten platform builds in `pnpm-lock.yaml`) | Next.js image optimiser in the web images | LGPL-3.0-or-later | Same. `sharp` itself is Apache-2.0. Source: <https://github.com/lovell/sharp-libvips> |
| `pyphen` 0.18 | PDF hyphenation (WeasyPrint) | Code: GPL-2.0+, LGPL-2.1+ or MPL-1.1 (tri-licence). Bundled hyphenation dictionaries carry their own licences: `hyph_cs_CZ.dic` is GPL (its README: "GPL license, 2003", from csTeX), and 22 of the dictionary README files mention GPL | The code is used under the LGPL or MPL option. The dictionaries sit in the installed package (`pyphen/dictionaries/`), which the API image copies with the whole virtual environment (`Dockerfile.prod`, `/app/.venv`), through WeasyPrint's dependency on pyphen. Owner decision needed on the GPL dictionaries (see the decision table). |
| `certifi` | HTTPS root certificates (via `requests`, `httpx`) | MPL-2.0 | Unmodified; source <https://github.com/certifi/python-certifi> |
| `pywebpush`, `py-vapid` | Web Push delivery | MPL-2.0 | Unmodified; sources on PyPI and GitHub (`web-push-libs`) |
| `tqdm` | Progress bars in data tools | MPL-2.0 AND MIT | Unmodified |
| `lightningcss` and its platform builds | CSS minifier at build time (Tailwind) | MPL-2.0 | Build tool, not shipped to browsers as code; unmodified |
| `dompurify` | HTML sanitiser in some web apps | MPL-2.0 OR Apache-2.0 | Used under the Apache-2.0 option |
| `posthog-js` | Analytics | Apache-2.0 AND MIT | Keep the notice files in the bundle |
| `caniuse-lite` | Browser data used by build tools | CC-BY-4.0 | Attribution below |

Licence texts: LGPL-3.0 (<https://www.gnu.org/licenses/lgpl-3.0.txt>), MPL-2.0 (<https://www.mozilla.org/MPL/2.0/>), CC-BY-4.0 (<https://creativecommons.org/licenses/by/4.0/>). Each package also carries its own licence file in its distribution; the images keep those files.

Public notice text (for a page such as `barrels.gd/legal` or the footer of the docs site, owner to approve where it goes): "Barrels software uses open-source components under their own licences, including psycopg and libvips (GNU Lesser General Public License 3.0), pyphen, certifi, pywebpush and lightningcss (Mozilla Public License), and caniuse-lite data from caniuse.com (CC BY 4.0). They are used unmodified. Their source code and licences are at the links above."

Checked: `cartopy` (used by `gnc-collector`, `geonetcast` and `notebooks`; metadata of the installed 0.25.0 and 0.26.0 says BSD-3-Clause, not LGPL). BSD-3-Clause still requires its copyright notice, conditions and disclaimer to accompany redistribution; the licence file ships in the package's `dist-info/licenses` folder, which meets this wherever the package is installed. Whether any image includes cartopy: to confirm. The scan covered every workspace member that ships (`fast-back`, `gms-ingest`, `wxwatch`, `sutron-collector`, `gnc-collector`), reading licences from every installed `.venv` in the main checkout. `psycopg-binary` is installed only on some platforms (marker in `uv.lock`) and carries the same LGPL-3.0 licence as `psycopg`.

## Needs the owner's decision

| Item | Licence | Why it matters | Suggested decision |
| --- | --- | --- | --- |
| `pyphen` GPL dictionaries (`hyph_cs_CZ.dic` and others) | GPL (dictionary data, per each README) | Shipped in the API image inside the pyphen package. The data is loaded as separate files, not linked as code, but whether GPL terms then apply to the image or only to the dictionary files is a legal question. | Ask the lawyer (#934). Options: keep and publish the GPL notice and source link for the dictionaries, or delete the unused dictionaries from the image and keep only those under LGPL or MPL (WeasyPrint needs only the languages Barrels uses). To confirm which dictionaries are used. |
| `sentry` 0.50.0 (npm) | FSL-1.1-Apache-2.0 (Functional Source License) | Not open source by the OSI definition: it forbids use in a competing product for two years per release, then converts to Apache-2.0. It is brought in by `@sentry/bundler-plugins`, which `@sentry/nextjs` uses for source-map upload at build time. It is a build-time CLI and does not run in production. Barrels does not compete with Sentry. | Accept as build-time only; record here. The Python `sentry-sdk` is MIT and is separate. |
| `copernicusmarine` 2.5.x and `arcosparse` | EUPL-1.2 | A weak copyleft licence (like MPL, with a compatibility list). Used unmodified as a library by the marine-model data code. | Accept; add to the notice list if the owner wants it public. |
| `formerly` 0.1.0 and `frostwork` 0.2.2 | Unknown (no licence in installed metadata; pulled in by `scrapy` and `w3lib`, the weather-image spider) | Cannot confirm a licence from the repository. | Read the PyPI pages and add the licence; if still unclear, replace the spider's dependency. To confirm. |
| `python-dateutil` | "Dual License" (Apache-2.0 and BSD-3-Clause) | Permissive; recorded for completeness. | None |
| `argparse` 2.0.1 and 3.0.4, `sanitize-filename`, `truncate-utf8-bytes`, `utf8-byte-length`, `@content-collections/mdx` | Python-2.0, PSF-2.0, WTFPL variants, no licence field | Permissive or public-domain style; `@content-collections/mdx` declares no licence (to confirm; it builds content at build time only). | Accept; confirm the last one |
| Packages not installed locally (`dexie`, `zxing-wasm`, `barcode-detector`, `workbox-*`, `@emnapi/runtime`, `fsevents`, `@types/emscripten`, `@isaacs/nonrecursive-glob-match`) | Believed MIT, Apache-2.0 or BSD | Could not be read from `node_modules` | Confirm after `pnpm install` |

Among the packages whose licence could be read, none is AGPL, GPL or SSPL; the unread ones are listed above.

### Vendored code

| Path | Licence | Position |
| --- | --- | --- |
| `surface/` (national archive) | GPL-3.0 | A separate service in its own containers, reached over HTTP. It is not linked with Barrels code. The source and licence ship with the vendored copy ([VENDORED.md](../../VENDORED.md)). Do not import its Python modules into the API. |
| `wis2box/` | Apache-2.0 (upstream) | Separate service; to confirm against its licence file. |
| `geonetcast/` | GPL-3.0 reference code | Runs on a separate receiver machine and is not deployed with the platform. Do not copy its code into other packages. |

## Proposed CI licence gate (diff check built, notice script not built)

The diff half is live: `.github/workflows/dependency-review.yml` sets `deny-licenses` for GPL, AGPL and SSPL on dependencies a PR adds (#2352). The rest below is still proposed.

The gate would fail a pull request that adds a dependency with a licence outside an allowlist, unless the PR names an owner decision.

1. Allowlist file `docs/legal/licence-allowlist.json` with three lists: allowed identifiers (MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD, Unlicense, CC0-1.0, PSF-2.0, Python-2.0, BlueOak-1.0.0, Zlib), notice-required (LGPL-3.0-only, LGPL-3.0-or-later, MPL-2.0, EUPL-1.2, CC-BY-4.0; the code of `pyphen` is accepted under its LGPL-2.1+ or MPL-1.1 option) and decided exceptions (package name, version range, reason, date, who decided).
2. A script `scripts/ci/check-licences.mjs` that reads the lockfiles (no network), uses the installed package metadata as in this document, treats `AND` as all-must-pass and `OR` as any-passes, and fails on: GPL, AGPL, SSPL, a missing or unknown licence, or a notice-required licence not listed in this file. It prints the package and which list to update.
3. Run it in the existing dependency job (`ci.yml`) only when `uv.lock`, `pnpm-lock.yaml` or this file changes, so it costs nothing on other pull requests. This overlaps the dependency-review issue: GitHub's `actions/dependency-review-action` with `deny-licenses` could do step 2 for new additions without code, but it only sees the diff and cannot express "notice required". Recommended: the action for the diff (fails on GPL, AGPL, SSPL) plus this script for the notice list.
4. The new `.github` workflow change and the script under `scripts/` are owner-merge.

## Keeping this current

When a PR adds a runtime dependency with an LGPL, MPL, EUPL, CC-BY or unknown licence, it adds a row to "Components that need a notice" or "Needs the owner's decision" in the same PR.
