// What the finished site may contain before the launch and while a section is
// switched off. Pure functions; finish-export.mjs applies them to out/.

const ALL_PAGES = "\n/*\n";
const PAGE_FILE = /(?:^|\/)index\.html$|\.html$/u;
// Links in the page, and links in the data for the phone menu, which is drawn
// in the browser and not in the built page.
const LINKS = /\bhref="([^"]*)"|\\"href\\":\\"([^"\\]*)/gu;
const NOINDEX = /<meta name="robots" content="[^"]*noindex/u;
const PAGE_EXTENSION = /\.(?:html|txt)$/u;
const NOT_FOUND = new Set(["404.html", "_not-found.html"]);
const END_SLASHES = /\/+$/u;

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

/** Addresses that must not be published; everything under them counts too. */
export function hiddenAddresses(shown) {
  return [
    ...(shown.careers ? [] : ["/careers"]),
    ...(shown.news ? [] : ["/news"]),
    // The documents belong to tenders and notices.
    ...(shown.tenders ? [] : ["/tenders", "/documents"]),
  ];
}

/** Files and folders in out/ that must not be published. */
export function hiddenFiles(shown, launched) {
  return [
    ...hiddenAddresses(shown).flatMap((address) => {
      const name = address.slice(1);
      return [`${name}.html`, `${name}.txt`, name];
    }),
    ...(launched ? [] : ["sitemap.xml"]),
  ];
}

/** The address of a file in out/: "news/a.html" is "/news/a". */
export function pageAddress(file) {
  return `/${file.replaceAll("\\", "/").replace(PAGE_FILE, "")}`;
}

function plainPath(pathname) {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // Not a valid address: compare it as it is written.
  }
  return path.replace(PAGE_EXTENSION, "").replace(END_SLASHES, "") || "/";
}

/**
 * The addresses on this site that a page links to. Each link is resolved
 * against the page's own address, as a browser does, so a relative link and a
 * full link to one of the site's own hosts count as well.
 */
export function siteLinks(html, page, origins) {
  const hosts = new Set(origins.map((origin) => new URL(origin).host));
  const base = new URL(page, origins[0]);
  const found = new Set();
  for (const [, inPage, inData] of html.matchAll(LINKS)) {
    const link = (inPage ?? inData).replaceAll("&amp;", "&");
    if (!URL.canParse(link, base)) {
      continue;
    }
    const url = new URL(link, base);
    if (hosts.has(url.host)) {
      found.add(plainPath(url.pathname));
    }
  }
  return [...found];
}

/** The hidden addresses that a finished page still links to. */
export function linksToHidden(html, page, origins, shown) {
  const hidden = hiddenAddresses(shown);
  return siteLinks(html, page, origins).filter((path) =>
    hidden.some((address) => path === address || path.startsWith(`${address}/`))
  );
}

/**
 * True when a page tells search engines the same as the launch setting. The
 * not-found page is never listed, so it says noindex after the launch too.
 */
export function agreesOnIndexing(file, html, launched) {
  return NOT_FOUND.has(file) || NOINDEX.test(html) !== launched;
}
