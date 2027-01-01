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

/** Every key for work on the weather content starts with one of these. */
const WEATHER_KEY = /^cms\.(?:article|homepage|publish|weather-now)\./u;

/**
 * True for the people who work on the weather content. Being signed in is not
 * enough: the CMS is to hold other organisations' content too (#2929).
 */
export function isWeatherStaff(user: unknown): boolean {
  const { isSuperuser, permissionKeys } = (user ??
    {}) as NonNullable<StaffUser>;
  if (isSuperuser === true) return true;
  return (
    Array.isArray(permissionKeys) &&
    permissionKeys.some((key) => WEATHER_KEY.test(String(key)))
  );
}
