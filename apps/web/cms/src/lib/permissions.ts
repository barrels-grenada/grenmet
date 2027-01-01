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

/** True for the people who work on the weather content; a sign-in is not enough. */
export function isWeatherStaff(user: unknown): boolean {
  const { isSuperuser, permissionKeys } = (user ??
    {}) as NonNullable<StaffUser>;
  if (isSuperuser === true) return true;
  return (
    Array.isArray(permissionKeys) &&
    permissionKeys.some((key) => WEATHER_KEYS.has(String(key)))
  );
}
