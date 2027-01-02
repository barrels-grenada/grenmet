import type { Where } from "payload";
/** Who is signed in, with the permission keys FastAPI gave them. */
export type StaffUser =
  | {
      id: number | string;
      role?: string;
      isSuperuser?: boolean | null;
      permissionKeys?: unknown;
    }
  | null
  | undefined;

/** The keys for work on the weather content, as the API names them. */
const WEATHER_KEYS: ReadonlySet<string> = new Set([
  "cms.article.create",
  "cms.article.edit.all",
  "cms.article.edit.own",
  "cms.article.manage",
  "cms.article.social.manage",
  "cms.article.submit",
  "cms.article.unpublish",
  "cms.homepage.manage",
  "cms.publish.desk-updates",
  "cms.publish.discover",
  "cms.publish.live-posts",
  "cms.publish.questions",
  "cms.publish.report-notes",
  "cms.publish.stories",
  "cms.weather-now.note",
]);

const SIGNAL_PUBLISH_KEY = "cms.signal.publish";
/** The keys for work on Grenada Signal's content, as the API names them. */
const SIGNAL_KEYS: ReadonlySet<string> = new Set([
  "cms.signal.write",
  SIGNAL_PUBLISH_KEY,
]);

const filesOf = (slug: string): Where => ({ "tenant.slug": { equals: slug } });
export const weatherFiles: Where = {
  or: [filesOf("gms"), { tenant: { exists: false } }],
};

const gaaWrite = "gaanews.articles.write";
const gaaPublish = "gaanews.articles.publish";
export const GAA = {
  slug: "gaa",
  name: "Grenada Airports Authority",
  collections: ["gaa-news"],
  add: gaaWrite,
  manage: gaaPublish,
  keys: new Set<string>([gaaWrite, gaaPublish]),
  files: filesOf("gaa"),
  implicitSuperuser: false,
} as const;
export const SIGNAL = {
  slug: "signal",
  name: "Grenada Signal",
  collections: ["signal-stories", "signal-briefs"],
  add: "cms.signal.write",
  manage: SIGNAL_PUBLISH_KEY,
  keys: SIGNAL_KEYS,
  files: filesOf("signal"),
  implicitSuperuser: true,
} as const;
const WEATHER = {
  slug: "gms",
  name: "Grenada Meteorological Service",
  collections: [
    "desk-updates",
    "stories",
    "report-notes",
    "discover",
    "questions",
    "live-posts",
    "homepage",
    "card-pictures",
    "weather-now",
  ],
  add: "cms.article.create",
  manage: "cms.article.manage",
  keys: WEATHER_KEYS,
  files: weatherFiles,
  implicitSuperuser: true,
} as const;
export const TENANTS = [WEATHER, SIGNAL, GAA] as const;
export type Publication = (typeof TENANTS)[number];
export type TenantSlug = Publication["slug"];
export type ArticleSlug = (typeof GAA | typeof SIGNAL)["collections"][number];
export const publicationOf = (slug: string) =>
  TENANTS.find((t) => t.collections.some((name) => name === slug));

export const hasPermission = (user: StaffUser, key: string): boolean =>
  (user?.isSuperuser === true &&
    !TENANTS.some((t) => !t.implicitSuperuser && t.keys.has(key))) ||
  (Array.isArray(user?.permissionKeys) && user.permissionKeys.includes(key));

export const staffOf = (user: unknown, tenant: Publication): boolean => {
  const { isSuperuser, permissionKeys } = (user ??
    {}) as NonNullable<StaffUser>;
  if (tenant.implicitSuperuser && isSuperuser === true) return true;
  return (
    Array.isArray(permissionKeys) &&
    permissionKeys.some((key) => tenant.keys.has(String(key)))
  );
};
export const isWeatherStaff = (user: unknown) => staffOf(user, WEATHER);
export const isCmsStaff = (user: unknown) =>
  TENANTS.some((t) => staffOf(user, t));
export const tenantSlugsOf = (user: StaffUser): TenantSlug[] =>
  TENANTS.filter((t) => staffOf(user, t)).map((t) => t.slug);
