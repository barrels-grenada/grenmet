// The home page icons and tile pictures: plain shapes built from the logo's
// rounded bars, in a 48 by 48 box. `a` is the main colour and `b` the second;
// each tile tone sets both in home.css. No emoji, no icon package, no style
// attribute (the CSP allows none).
const bar = (x, y, width, height, part = "a", radius = height / 2) =>
  `<rect class="${part}" height="${height}" rx="${Math.min(radius, width / 2)}" width="${width}" x="${x}" y="${y}"/>`;
const dot = (x, y, radius, part = "a") =>
  `<circle class="${part}" cx="${x}" cy="${y}" r="${radius}"/>`;
const path = (d, part = "a") => `<path class="${part}" d="${d}"/>`;
const icon = (...shapes) =>
  `<svg aria-hidden="true" class="glyph" focusable="false" viewBox="0 0 48 48">${shapes.join("")}</svg>`;
const BINGO = [10, 24, 38];

export const ICONS = {
  weather: icon(dot(30, 17, 10, "b"), bar(5, 24, 34, 10), bar(12, 36, 28, 7)),
  alert: icon(
    path(
      "M24 5c2 0 3 1 4 3l15 27c2 4 0 7-4 7H9c-4 0-6-3-4-7L20 8c1-2 2-3 4-3z"
    ),
    bar(21, 16, 6, 14, "b", 3),
    dot(24, 35, 3, "b")
  ),
  ticket: icon(
    path(
      "M9 11h30a5 5 0 0 1 5 5v4a5 5 0 0 0 0 9v4a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5v-4a5 5 0 0 0 0-9v-4a5 5 0 0 1 5-5z"
    ),
    bar(28, 16, 4, 5, "b", 2),
    bar(28, 23, 4, 5, "b", 2),
    bar(28, 30, 4, 4, "b", 2)
  ),
  calendar: icon(
    bar(6, 9, 36, 33, "a", 9),
    bar(13, 4, 5, 11),
    bar(30, 4, 5, 11),
    bar(12, 21, 24, 5, "b"),
    bar(12, 30, 14, 5, "b")
  ),
  bingo: icon(
    ...BINGO.flatMap((y, row) =>
      BINGO.map((x, column) => dot(x, y, 6, row === column ? "b" : "a"))
    )
  ),
  news: icon(bar(5, 8, 38, 8, "b"), bar(5, 20, 30, 8), bar(5, 32, 36, 8)),
  ballot: icon(bar(6, 22, 36, 21, "a", 7), bar(15, 5, 18, 22, "b", 5)),
  book: icon(
    path(
      "M24 13c-5-5-12-6-19-5v29c7-1 14 0 19 5 5-5 12-6 19-5V8c-7-1-14 0-19 5z"
    ),
    bar(22, 12, 4, 27, "b", 2)
  ),
  scan: icon(
    path(
      "M5 17V9a4 4 0 0 1 4-4h8v6h-6v6zM31 5h8a4 4 0 0 1 4 4v8h-6v-6h-6zM43 31v8a4 4 0 0 1-4 4h-8v-6h6v-6zM17 43H9a4 4 0 0 1-4-4v-8h6v6h6z"
    ),
    bar(4, 21, 40, 6, "b")
  ),
  person: icon(dot(24, 15, 10, "b"), bar(7, 28, 34, 16, "a", 11)),
  pages: icon(
    bar(9, 4, 30, 40, "a", 7),
    bar(15, 13, 18, 5, "b"),
    bar(15, 22, 18, 5, "b"),
    bar(15, 31, 10, 5, "b")
  ),
  commit: icon(bar(3, 21, 42, 6), dot(24, 24, 11), dot(24, 24, 5, "b")),
  plane: icon(
    path(
      "M22 5c2-2 6 0 6 4v9l15 9v5l-15-4v9l5 4v4l-9-2-9 2v-4l5-4v-9L5 32v-5l15-9V9c0-2 1-3 2-4z"
    )
  ),
  tower: icon(
    path("M11 7h26l-4 14H15z"),
    bar(15, 11, 18, 5, "b"),
    bar(18, 21, 12, 22, "a", 3)
  ),
  parking: icon(
    bar(5, 5, 38, 38, "a", 12),
    path("M18 36V12h8a8 8 0 0 1 0 16h-3v8z", "b"),
    dot(25, 20, 2.6)
  ),
  clock: icon(
    dot(24, 24, 19),
    bar(22, 12, 4, 14, "b"),
    bar(22, 22, 13, 4, "b")
  ),
  taxi: icon(
    bar(4, 20, 40, 16, "a", 7),
    path("M13 22l4-10h14l4 10z"),
    dot(14, 37, 5, "b"),
    dot(34, 37, 5, "b"),
    bar(19, 6, 10, 5, "b")
  ),
  bag: icon(
    bar(6, 15, 36, 27, "a", 8),
    path("M17 15V8a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v7h-4V9h-6v6z"),
    bar(13, 15, 5, 27, "b", 0),
    bar(30, 15, 5, 27, "b", 0)
  ),
  people: icon(
    dot(17, 14, 8),
    bar(4, 25, 26, 17, "a", 10),
    dot(34, 18, 6, "b"),
    bar(29, 28, 15, 14, "b", 8)
  ),
  shop: icon(
    bar(8, 20, 32, 23, "a", 5),
    path(
      "M7 6h34l4 14a6 6 0 0 1-10 3 6 6 0 0 1-11 0 6 6 0 0 1-11 0 6 6 0 0 1-10-3z",
      "b"
    ),
    bar(19, 28, 10, 15, "b", 3)
  ),
  van: icon(
    bar(3, 11, 28, 25, "a", 6),
    path("M29 18h8l7 9v9H29z", "b"),
    dot(13, 37, 5),
    dot(35, 37, 5)
  ),
  broom: icon(
    bar(21, 3, 6, 22),
    path("M12 24h24l5 19H7z", "b"),
    bar(12, 22, 24, 6)
  ),
  tools: icon(
    bar(5, 8, 38, 30, "a", 8),
    bar(12, 16, 14, 5, "b"),
    bar(12, 25, 22, 5, "b")
  ),
  lash: icon(
    path("M4 24c8-13 32-13 40 0-8 13-32 13-40 0z"),
    dot(24, 24, 7, "b")
  ),
};

const WINDOWS = [92, 116, 140, 164, 188]
  .map((x) => `<circle cx="${x}" cy="50" fill="#111" r="5.5"/>`)
  .join("");
const DAYS = [0, 1, 2]
  .flatMap((row) =>
    [0, 1, 2].map(
      (column) =>
        `<circle cx="${42 + column * 53}" cy="${92 + row * 48}" fill="${row === 1 && column === 1 ? "#ff8577" : "#dfe8fb"}" r="17"/>`
    )
  )
  .join("");

/** The picture on the first tile of each band. */
export const PICTURES = {
  sky: `<svg aria-hidden="true" class="picture picture-sun" focusable="false" viewBox="0 0 190 130"><circle cx="112" cy="62" fill="#ffd02e" r="48"/><rect fill="#fff" height="34" rx="17" width="150" x="36" y="80"/></svg><svg aria-hidden="true" class="picture picture-land" focusable="false" preserveAspectRatio="none" viewBox="0 0 400 130"><path d="M170 130V74C205 26 246 12 286 48c34-28 78-30 114-4v86z" fill="#2f9e6e"/><path d="M0 130V88c60-34 120-28 176 8 50 24 130 22 224 4v30z" fill="#0a5cf0"/><path d="M0 130v-20c90-18 170 8 400 0v20z" fill="#0846b8"/></svg>`,
  runway: `<span aria-hidden="true" class="picture picture-runway"></span><svg aria-hidden="true" class="picture picture-corner" focusable="false" preserveAspectRatio="xMaxYMax meet" viewBox="120 104 280 196"><g transform="translate(176 118) rotate(-10)"><path d="M8 60C8 34 40 30 84 30h128c18 0 34 14 34 28s-14 24-40 24H60C28 82 8 80 8 60z" fill="#fff"/><path d="M8 60 0 2h28l34 32z" fill="#0a5cf0"/><path d="M104 62h52l-34 56H96z" fill="#0a5cf0"/>${WINDOWS}</g></svg>`,
  ticket: `<svg aria-hidden="true" class="picture picture-corner" focusable="false" preserveAspectRatio="xMaxYMax meet" viewBox="120 104 280 196"><g transform="translate(165 162) rotate(-12) scale(.85)"><path d="M28 0h232a28 28 0 0 1 28 28v24a22 22 0 0 0 0 44v24a28 28 0 0 1-28 28H28a28 28 0 0 1-28-28V96a22 22 0 0 0 0-44V28A28 28 0 0 1 28 0z" fill="#fff"/><path d="M196 0h64a28 28 0 0 1 28 28v24a22 22 0 0 0 0 44v24a28 28 0 0 1-28 28h-64z" fill="#ffd02e"/><path d="m98 34 12 25 27 4-20 19 5 27-24-13-24 13 5-27-20-19 27-4z" fill="#0a5cf0"/><path d="M196 14v120" stroke="#111" stroke-dasharray="3 14" stroke-linecap="round" stroke-width="6"/></g></svg>`,
  diary: `<svg aria-hidden="true" class="picture picture-corner" focusable="false" preserveAspectRatio="xMaxYMax meet" viewBox="150 86 250 190"><g transform="translate(196 92) rotate(7)"><rect fill="#fff" height="230" rx="34" width="190"/><rect fill="#ffd02e" height="58" rx="29" width="190"/>${DAYS}<path d="m86 140 7 8 13-15" fill="none" stroke="#111" stroke-linecap="round" stroke-linejoin="round" stroke-width="5"/></g></svg>`,
};
