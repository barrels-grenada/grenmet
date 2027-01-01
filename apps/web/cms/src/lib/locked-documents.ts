import type { Access, PayloadRequest, SanitizedConfig, Where } from "payload";
import type { StaffUser } from "./permissions";
import { isCmsStaff, isSignalStaff, isWeatherStaff } from "./permissions";
import { tenantSlugsOf } from "./tenants";

const SIGNAL_COLLECTIONS = ["signal-briefs", "signal-stories"];

interface Lock {
  document?: { relationTo?: string; value?: unknown } | null;
  globalSlug?: string | null;
  user?: unknown;
}

const idOf = (value: unknown): unknown =>
  value && typeof value === "object" ? (value as { id?: unknown }).id : value;

/** Whether a lock's `user`, as Payload writes it, names this person. */
const isHolder = (holder: unknown, user: NonNullable<StaffUser>): boolean => {
  const { relationTo, value } = (holder ?? {}) as {
    relationTo?: unknown;
    value?: unknown;
  };
  return relationTo === "users" && String(idOf(value)) === String(user.id);
};

/**
 * Payload's own list of who is editing which record. It adds that collection to
 * the finished config, so its rules are set here. Each publication's staff work
 * with the locks on its own records and files.
 */
export function limitLockedDocuments(config: SanitizedConfig): SanitizedConfig {
  const weatherCollections = config.collections
    .map(({ slug }) => String(slug))
    .filter((slug) => slug !== "media" && !SIGNAL_COLLECTIONS.includes(slug));

  /** The publications of these files, by id; a file without one is weather's. */
  const filesOf = async (req: PayloadRequest, ids: unknown[]) => {
    if (ids.length === 0) return new Map<string, string>();
    const { docs } = await req.payload.find({
      collection: "media",
      depth: 1,
      overrideAccess: true,
      pagination: false,
      req,
      where: { id: { in: ids as number[] } },
    });
    return new Map(
      (docs as unknown as { id: number; tenant?: { slug?: string } }[]).map(
        (file) => [String(file.id), file.tenant?.slug ?? "gms"]
      )
    );
  };

  /** Whether this lock is one of theirs to see, take over or end. */
  const covers = (
    user: NonNullable<StaffUser>,
    lock: Lock,
    files: Map<string, string>
  ): boolean => {
    if (lock.globalSlug) return isWeatherStaff(user);
    const target = lock.document?.relationTo ?? "";
    if (target === "media") {
      const file = files.get(String(idOf(lock.document?.value)));
      return tenantSlugsOf(user).some((own) => own === file);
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
    const locks = docs as unknown as (Lock & { id: number })[];
    const files = await filesOf(
      req,
      locks
        .filter((lock) => lock.document?.relationTo === "media")
        .map((lock) => idOf(lock.document?.value))
    );
    const ids = locks
      .filter((lock) => covers(user, lock, files))
      .map((lock) => lock.id);
    return ids.length > 0 ? { id: { in: ids } } : false;
  };

  /** Whether the person works on the record named, given as Payload names it. */
  const worksOn = async (
    req: PayloadRequest,
    user: NonNullable<StaffUser>,
    { document, globalSlug }: Lock
  ): Promise<boolean> => {
    if (globalSlug !== undefined && globalSlug !== null)
      return (
        !document &&
        typeof globalSlug === "string" &&
        config.globals.some(({ slug }) => slug === globalSlug) &&
        isWeatherStaff(user)
      );
    const target: unknown = document?.relationTo;
    if (typeof target !== "string") return false;
    if (SIGNAL_COLLECTIONS.includes(target)) return isSignalStaff(user);
    if (weatherCollections.includes(target)) return isWeatherStaff(user);
    if (target !== "media") return false;
    const file = (await filesOf(req, [idOf(document?.value)])).get(
      String(idOf(document?.value))
    );
    return tenantSlugsOf(user).some((own) => own === file);
  };

  /** A new lock names its record and is held by the person asking. */
  const mayCreate = (
    req: PayloadRequest,
    data: unknown
  ): boolean | Promise<boolean> => {
    const user = req.user as StaffUser;
    const lock = (data ?? {}) as Lock;
    if (!(user && isCmsStaff(user) && isHolder(lock.user, user))) return false;
    return worksOn(req, user, lock);
  };

  /** A lock's record never changes; only who holds it, to the person asking. */
  const mayChange = (req: PayloadRequest, data: unknown): boolean => {
    const user = req.user as StaffUser;
    const lock = (data ?? {}) as Lock;
    if (lock.document !== undefined || lock.globalSlug !== undefined)
      return false;
    return (
      lock.user === undefined || Boolean(user && isHolder(lock.user, user))
    );
  };

  // A filter that matches nothing, not a refusal: the start and document pages
  // read this list for everyone, and Payload does not catch a refusal there.
  const read: Access = async ({ req }) =>
    (await theirs(req)) || { id: { exists: false } };

  for (const item of config.collections)
    if (item.slug === "payload-locked-documents") {
      // A copy of a lock would keep the holder and record of the first.
      item.disableDuplicate = true;
      item.access = {
        ...item.access,
        // Without data, Payload only asks whether the person may lock at all.
        create: ({ req, data }) =>
          data ? mayCreate(req, data) : isCmsStaff(req.user),
        read,
        update: ({ req, data }) => {
          if (data && !mayChange(req, data)) return false;
          return theirs(req);
        },
        delete: ({ req }) => theirs(req),
      };
    }
  return config;
}
