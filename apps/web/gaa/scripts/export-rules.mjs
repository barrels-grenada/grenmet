// What the finished site may contain before the launch and while a section is
// switched off. Pure functions; finish-export.mjs applies them to out/.

const ALL_PAGES = "\n/*\n";

/** The response headers, with noindex on every file until the launch. */
export function withIndexing(headers, launched) {
  if (launched) {
    return headers;
  }
  if (!headers.includes(ALL_PAGES)) {
    throw new Error("public/_headers has no block for every page (/*)");
  }
  return headers.replace(
    ALL_PAGES,
    `${ALL_PAGES}  X-Robots-Tag: noindex, nofollow\n`
  );
}

/** Addresses of the sections that are switched off. */
export function hiddenPages(settings) {
  return [
    ...(settings.GAA_SHOW_CAREERS ? [] : ["/careers"]),
    ...(settings.GAA_SHOW_TENDERS ? [] : ["/tenders"]),
  ];
}

/** Files and folders in out/ that must not be published. */
export function hiddenFiles(settings) {
  return [
    ...hiddenPages(settings).flatMap((page) => [
      `${page.slice(1)}.html`,
      `${page.slice(1)}.txt`,
      page.slice(1),
    ]),
    ...(settings.GAA_LAUNCHED ? [] : ["sitemap.xml"]),
  ];
}

/** The hidden addresses that a finished page still links to. */
export function linksToHidden(html, settings) {
  return hiddenPages(settings).filter((page) =>
    ['"', "#", "?", "/"].some((end) => html.includes(`href="${page}${end}`))
  );
}
