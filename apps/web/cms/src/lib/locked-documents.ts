import type { Access, PayloadRequest, SanitizedConfig, Where } from "payload";
import type { StaffUser } from "./permissions";
import { isCmsStaff, isSignalStaff, isWeatherStaff } from "./permissions";
import { tenantSlugsOf } from "./tenants";

const SIGNAL_COLLECTIONS = ["signal-briefs", "signal-stories"];

interface Lock {
  document?: { relationTo?: string } | null;
  globalSlug?: string | null;
  user?: { value?: number | string | { id?: number | string } } | null;
}

/**
 * Payload's own list of who is editing which record. It adds that collection to
 * the finished config, so its rules are set here. Each publication's staff work
 * with the locks on their own records and, for files, with their own locks.
 */
export function limitLockedDocuments(config: SanitizedConfig): SanitizedConfig {
  const weatherCollections = config.collections
    .map(({ slug }) => String(slug))
    .filter((slug) => slug !== "media" && !SIGNAL_COLLECTIONS.includes(slug));

  /** Whether this lock is one of theirs to see, take over or end. */
  const covers = (user: NonNullable<StaffUser>, lock: Lock): boolean => {
    if (lock.globalSlug) return isWeatherStaff(user);
    const target = lock.document?.relationTo ?? "";
    if (target === "media") {
      const holder = lock.user?.value;
      const id = typeof holder === "object" ? holder?.id : holder;
      return String(id) === String(user.id);
    }
    if (SIGNAL_COLLECTIONS.includes(target)) return isSignalStaff(user);
    return weatherCollections.includes(target) && isWeatherStaff(user);
  };

  // By id: a query cannot filter on which collection a lock's record is in, and
  // there are only as many locks as records being edited.
  const theirs = async (req: PayloadRequest): Promise<boolean | Where> => {
    const user = req.user as StaffUser;
    if (user?.isSuperuser === true) return true;
    if (!(user && isCmsStaff(user))) return false;
    const { docs } = await req.payload.find({
      collection: "payload-locked-documents",
      depth: 0,
      overrideAccess: true,
      pagination: false,
      req,
    });
    const ids = (docs as unknown as (Lock & { id: number })[])
      .filter((lock) => covers(user, lock))
      .map((lock) => lock.id);
    return ids.length > 0 ? { id: { in: ids } } : false;
  };

  /** Whether the record a lock names is one this person works on. */
  const mayLock: Access = async ({ req, data }) => {
    const user = req.user as StaffUser;
    if (!(user && isCmsStaff(user))) return false;
    const { document, globalSlug } = (data ?? {}) as {
      document?: { relationTo?: string; value?: unknown };
      globalSlug?: string;
    };
    if (globalSlug) return isWeatherStaff(user);
    const target = document?.relationTo;
    if (!target) return false;
    if (SIGNAL_COLLECTIONS.includes(target)) return isSignalStaff(user);
    if (target !== "media") return isWeatherStaff(user);
    const value = document?.value;
    const file = (await req.payload.findByID({
      collection: "media",
      id: (typeof value === "object" && value
        ? (value as { id: number }).id
        : value) as number,
      depth: 1,
      disableErrors: true,
      overrideAccess: true,
      req,
    })) as { tenant?: { slug?: string } | null } | null;
    const slug = file?.tenant?.slug ?? "gms";
    return Boolean(file) && tenantSlugsOf(user).some((own) => own === slug);
  };

  // A filter that matches nothing, not a refusal: the start and document pages
  // read this list for everyone, and Payload does not catch a refusal there.
  const read: Access = async ({ req }) =>
    (await theirs(req)) || { id: { exists: false } };

  for (const item of config.collections)
    if (item.slug === "payload-locked-documents")
      item.access = {
        ...item.access,
        // Without data, Payload only asks whether the person may lock at all.
        create: (args) =>
          args.data ? mayLock(args) : isCmsStaff(args.req.user),
        read,
        update: async (args) => {
          const { data } = args;
          if (
            data &&
            (data.document || data.globalSlug) &&
            !(await mayLock(args))
          )
            return false;
          return theirs(args.req);
        },
        delete: ({ req }) => theirs(req),
      };
  return config;
}
