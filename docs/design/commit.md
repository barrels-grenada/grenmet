---
colors:
  background: "#030712"
  foreground: "#ffffff"
  accent: "#7dd3fc"
---

# Commit

Barrels Grenada engineering blog (`commit.barrels.gd`), derived from the
Tailwind Plus "Commit" template. A fixed dark sidebar (Tailwind `gray-950`
background, white headline, `sky-300` accent, radial sky glow and a star field)
holds the intro and links; the timeline of posts scrolls beside it on desktop
and below it on mobile. Posts read in the `.typography` styles
(`src/styles/typography.css`) in light or dark mode, chosen by the toggle in
the top right. Each post shows its date on the timeline and a `v<release>`
badge. The date and title link to the post's own page (`/releases/<file-name>`),
which shows the same article with previous/next links and an "All versions"
list grouped by month. Each `###` heading shows a `#` link on hover and focus
(always on touch screens). Release pages also show the app labels, a Breaking badge when the post is
marked breaking, the highlights, and a link to the GitHub release; entries
carry a gray app label and a Live, Preview or Coming soon badge (gray and sky
only; Breaking is an inverted gray badge). The "All changes" page (`/changes`) lists entries by month with App, Type and Search controls (gray and sky only, shown after hydration; without scripts the full list shows), and each app has a page and RSS feed under `/apps/<app>`. Display face Commit Display, a cut of Mona Sans, body Inter.

The palette is Tailwind's default `gray` and `sky` scales, restated as hex in
`src/styles/tailwind.css`; no `--gm-*` or GMS tokens, and no new tokens without
approval. The star field twinkles with CSS only and is still under
`prefers-reduced-motion`. Keep focus visible on every link. No forms, no
analytics.

Source: `apps/web/commit/src/styles/tailwind.css`.
