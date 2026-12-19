# climate_bulletins AGENTS.md

Slice of the wxproducts split (#3001, parent #2873). Product module, tier `high`.

## Owns
- The Grenada National Climate Bulletin sheet: `context.py` (`climate_bulletin_context`, pure) and `templates/climate.html.j2`; tests `tests/climate_bulletins/`.
- No routes, models or database. The `climate-bulletin` kind is still written, validated (`wxproducts/validation.py`), stored and served through `/wxproducts` (contract identical); this module only draws its PDF.

## Boundaries
- Imports no product module, not wxproducts. `sheet.register()` (manifest `registrations`) installs the sheet in `src/sheet_renderers.py` (kernel); wxproducts `forecast_pdf.render_document` asks that registry, adds the contact block and renders with its `base.html.j2` and `sheet.css`.
- Left out of `DOMAINS`, wxproducts still starts; the `climate-bulletin` PDF then answers 422 `UnsupportedSheetKind` (its climate tests live here, so they need the module).
- Period labels, SPI windows and the field lists (`CLIMATE_SECTORS`, `CLIMATE_VERIFICATION`, `LEGACY_CLIMATE_FIELDS`) are in `src/climate_labels.py` (kernel), shared with wxproducts validation; date text is in `src/sheet_format.py`.
- Left in wxproducts for later slices: the climate schedule, bounds and errors in `validation.py`, `fields.json`, the revision/PDF pipeline.
