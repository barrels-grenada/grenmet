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

export const hasPermission = (user: StaffUser, key: string): boolean =>
  user?.isSuperuser === true ||
  (Array.isArray(user?.permissionKeys) && user.permissionKeys.includes(key));

/** The keys for work on the weather content, as the API names them. */
export const WEATHER_KEYS: ReadonlySet<string> = new Set([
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

export const SIGNAL_PUBLISH_KEY = "cms.signal.publish";
/** The keys for work on Grenada Signal's content, as the API names them. */
export const SIGNAL_KEYS: ReadonlySet<string> = new Set([
  "cms.signal.write",
  SIGNAL_PUBLISH_KEY,
]);

const holdsAny = (user: unknown, keys: ReadonlySet<string>): boolean => {
  const { isSuperuser, permissionKeys } = (user ??
    {}) as NonNullable<StaffUser>;
  if (isSuperuser === true) return true;
  return (
    Array.isArray(permissionKeys) &&
    permissionKeys.some((key) => keys.has(String(key)))
  );
};

/** True for the people who work on the weather content; a sign-in is not enough. */
export const isWeatherStaff = (user: unknown): boolean =>
  holdsAny(user, WEATHER_KEYS);

/** True for the people who work on Grenada Signal's content. */
export const isSignalStaff = (user: unknown): boolean =>
  holdsAny(user, SIGNAL_KEYS);

/** True for the people who work on any content in this CMS. */
export const isCmsStaff = (user: unknown): boolean =>
  isWeatherStaff(user) || isSignalStaff(user);
