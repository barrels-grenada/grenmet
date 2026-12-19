# Display font

`commit-display.var.woff2` is the display face of the Commit blog (headings and
the 404 page). It is a modified copy of **Mona Sans 1.0** by GitHub, licensed
under the SIL Open Font License 1.1 (`OFL.txt`, upstream's licence file at tag
`v1.0`, kept unchanged).

The licence reserves the font name "Mona Sans", so a modified copy must not
carry it: the file and its internal names say "Commit Display" instead. Keep
that name if you rebuild the file, and keep `OFL.txt` beside it. The copyright
and licence notice is also written into the font's name table (name ID 13), so
it travels with the file the site serves.

## What was changed

|                      | Upstream `Mona-Sans.woff2` | `commit-display.var.woff2`    |
| -------------------- | -------------------------- | ----------------------------- |
| Size                 | 133,748 bytes              | 32,112 bytes                  |
| Weight axis (`wght`) | 200 to 900                 | 200 to 900 (unchanged)        |
| Width axis (`wdth`)  | 75 to 125                  | removed, fixed at 100         |
| Italic axis (`ital`) | 0 to 12                    | removed, fixed at 0 (upright) |
| Characters           | 305                        | 305 (none removed)            |
| OpenType features    | all                        | all kept                      |

The site never changes the width of the display face and never italicises it,
so those two axes are fixed at their default values. That removes data without
changing any value that is left: at every weight the outlines, advance widths,
kerning and glyph substitutions are identical to upstream (checked with
HarfBuzz at seven weights for all 356 glyphs, and by pixel-identical
screenshots of the site).

The weight range is deliberately left whole. The site only uses light (300)
and semibold (600), but cutting the range to 300 to 600 saves just 1.5 KB and
makes fonttools re-round every outline and advance width, which moves text by
fractions of a pixel. Keeping the range keeps the rendering exact, and a
heading in any other weight keeps working.

The upstream font is already Latin only (305 characters), so no character was
removed. `src/lib/display-font.test.ts` checks the size, the axes and that
every character in the posts and the interface text is in the font.

## How to rebuild

Run from an empty folder outside the repository. Tool: fonttools 4.69.1 (with
its `woff` extra), run through `uvx`; nothing is added to the repository.

```bash
# Source: Mona Sans 1.0, file "Mona Sans/Mona-Sans.woff2" in the release zip.
# sha256 6bde7bbfcd77d21bf13d8d2199e4299f66d24e9a69c231ae674266951f5c3a6c
curl -sLO https://github.com/github/mona-sans/releases/download/v1.0/Mona.Sans.1.0.zip
unzip -j Mona.Sans.1.0.zip "Mona Sans/Mona-Sans.woff2"

# 1. Fix the width and italic axes at their defaults; keep the weight axis.
uvx --from 'fonttools[woff]==4.69.1' fonttools varLib.instancer Mona-Sans.woff2 \
  wdth=100 ital=0 --quiet --output step1.woff2

# 2. Drop glyph names and anything unreachable; keep every character,
#    feature and name.
uvx --from 'fonttools[woff]==4.69.1' pyftsubset step1.woff2 \
  --unicodes='*' --layout-features='*' --name-IDs='*' --notdef-outline \
  --flavor=woff2 --output-file=step2.woff2

# 3. Rename (reserved font name) and write the licence notice into the font.
uvx --from 'fonttools[woff]==4.69.1' python -I - <<'PY'
from fontTools.ttLib import TTFont

font = TTFont("step2.woff2")
name = font["name"]
for record in list(name.names):
    text = record.toUnicode()
    renamed = text.replace("Mona Sans", "Commit Display").replace(
        "MonaSans", "CommitDisplay"
    )
    if renamed != text:
        name.setName(
            renamed, record.nameID, record.platformID, record.platEncID, record.langID
        )
notice = (
    "Copyright (c) 2022, GitHub https://github.com/github/mona-sans with "
    'Reserved Font Name "Mona Sans". This Font Software is licensed under the '
    "SIL Open Font License, Version 1.1. This license is available with a FAQ "
    "at: https://openfontlicense.org"
)
name.setName(notice, 13, 3, 1, 0x409)
name.setName("https://openfontlicense.org", 14, 3, 1, 0x409)
font.flavor = "woff2"
font.save("commit-display.var.woff2")
PY
```

The same upstream file was in this folder as `Mona-Sans.var.woff2` until
December 2026 (same sha256); it is in the git history if the release zip ever
disappears. The output is not byte-identical between runs (the font records its
save time), so compare size and contents, not hashes.
