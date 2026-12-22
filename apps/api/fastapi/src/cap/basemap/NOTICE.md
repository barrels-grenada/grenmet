# Grenada parish boundaries

`grenada_parishes.geojson` draws the map under the static warning image
(`src/cap/images.py`).

- Release: geoBoundaries gbOpen, Grenada ADM1, `GRD-ADM1-93511190` (boundaries of
  2017), the simplified geometry:
  <https://www.geoboundaries.org/api/current/gbOpen/GRD/ADM1/>. Its sources are
  OpenStreetMap and Wikipedia (<https://www.openstreetmap.org/copyright>).
- Licence: Creative Commons Attribution-ShareAlike 2.0
  (<https://creativecommons.org/licenses/by-sa/2.0/>), as that release record states.
- Our adapted copy of the outlines is itself offered under CC BY-SA 2.0.
- Changed from the release: simplified further, coordinates rounded to 5 decimal
  places, and properties replaced by `id`, `isoCode` and `name`. This file is a copy
  of `apps/web/cap/src/data/grenada-boundaries.ts` as GeoJSON; it has not been
  compared with a fresh download of the release.
- Credit drawn on every map: the `MAP_CREDIT` line in `images.py`.
- Not a survey-grade or official Government of Grenada boundary.

## Town positions

The town points in `images.py` only label the map.

- Gouyave, Victoria, Sauteurs and Grenville: the coordinates of their English
  Wikipedia articles, read 21 December 2026 (revisions 1375915532, 1376970962,
  1387098820 and 1390132595).
- St. George's and Hillsborough: as in `apps/web/cap/src/lib/map-geometry.ts`, within
  about 2 km of the same Wikipedia articles.
