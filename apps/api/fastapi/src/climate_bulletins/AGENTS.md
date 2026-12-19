# climate_bulletins AGENTS.md

Slice of the wxproducts split (#3001, parent #2873). Product module, tier `high`.

## Owns
- The Grenada National Climate Bulletin sheet: `context.py` (`climate_bulletin_context`, pure) and `templates/climate.html.j2`; tests `tests/climate_bulletins/`.
- `rules.py`: the kind's schedule (month reviewed, valid until the next 15th, legacy keys dropped on write), numeric bounds, from/to ranges and publish errors; `register()` installs them in `src/product_rules.py`. Tests `tests/climate_bulletins/` and the climate cases in `tests/wxproducts/test_validation.py`.
- No routes, models or database. The `climate-bulletin` kind is still stored and served through `/wxproducts` (contract identical).

## Boundaries
- Imports no product module, not wxproducts. `rules.register()` and `sheet.register()` (manifest `registrations`) install the rules in `src/product_rules.py` and the sheet in `src/sheet_renderers.py` (kernel); wxproducts `forecast_pdf.render_document` asks that registry, adds the contact block and renders with its `base.html.j2` and `sheet.css`.
- Left out of `DOMAINS`, wxproducts still starts; the `climate-bulletin` PDF then answers 422 `UnsupportedSheetKind` (its climate tests live here, so they need the module).
- Period labels, SPI windows and the field lists (`CLIMATE_SECTORS`, `CLIMATE_VERIFICATION`, `LEGACY_CLIMATE_FIELDS`) are in `src/climate_labels.py` (kernel), shared with wxproducts validation; date text is in `src/sheet_format.py`.
- wxproducts applies the rules through `validation.MODULE_KINDS`; with the module left out of `DOMAINS`, a `climate-bulletin` write answers "This product kind is not available" (never saved unchecked). Product-free helpers (`number`, `optional_number`, `exceeds`, `local_time`) are in `src/product_values.py` (kernel).
- Left in wxproducts: `fields.json` (generated mirror of `packages/gms/src/products.ts`, parity-tested; its climate entries are passed to the rules as labels), the revision/PDF pipeline.
