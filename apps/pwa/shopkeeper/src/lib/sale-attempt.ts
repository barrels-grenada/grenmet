// The sale that may exist on the server: the exact request body (client id, lines,
// prices, VAT rates, cash) and the basket it came from. It is kept in this tab's
// localStorage, per person and business (owner decision, #3778), from the moment
// it is sent until the server gives a definite answer, so leaving the screen,
// switching business, reloading or closing the app cannot mint a second id or
// change a byte of the sale. It holds no token and no customer details. A sign-out
// that has said so deletes it; otherwise it goes when the app is opened after
// 24 hours. Never IndexedDB (AGENTS.md).

import { saleCreateSchema } from "@barrelsgd/api-client";
import type { Cart, CartLine } from "@/lib/cart";
import { MAX_QUANTITY, MAX_SALE_LINES } from "@/lib/cart";
import { MAX_AMOUNT_MINOR } from "@/lib/money";
import { reportError } from "@/lib/report-error";
import type { SessionStorageLike } from "@/lib/session";

/** A stored attempt older than this is dropped: the sale is long since settled or abandoned. */
export const ATTEMPT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Every attempt key starts with this. */
export const ATTEMPT_KEY_PREFIX = "shopkeeper.sale.";

/** The key for one person's attempt at one business. */
export function attemptKey(userId: string, businessId: string): string {
  return `${ATTEMPT_KEY_PREFIX}${userId}.${businessId}`;
}

/** The request body of a sale, exactly as it is sent. */
export type SaleBody = ReturnType<typeof saleCreateSchema.parse>;

export interface SaleAttempt {
  /** The request body, built once; a retry after the server has no record keeps its id. */
  readonly body: SaleBody;
  readonly cart: Cart;
  /** The cash typed, kept so the locked cash step reopens as it was. */
  readonly cashText: string;
  /**
   * True when the sale was changed after an earlier send under the same id. The
   * server may then hold the earlier version, so its receipt says so. Display only.
   */
  readonly edited?: true;
  /**
   * True once any send of this attempt may have left the phone. A stored attempt
   * is always sent: it is only ever written just before the request.
   */
  readonly sent: boolean;
}

/** True when a record saved at `savedAt` is still within its 24 hours (and not from the future). */
function isFresh(savedAt: unknown, now: number): boolean {
  return (
    typeof savedAt === "number" &&
    Number.isFinite(savedAt) &&
    savedAt <= now &&
    now - savedAt <= ATTEMPT_MAX_AGE_MS
  );
}

function whole(value: unknown, max: number): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= max
  );
}

export function isLine(value: unknown): value is CartLine {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const line = value as Record<string, unknown>;
  const common =
    typeof line.key === "string" &&
    whole(line.unitPriceMinor, MAX_AMOUNT_MINOR) &&
    whole(line.quantity, MAX_QUANTITY) &&
    (line.quantity as number) >= 1;
  if (line.kind === "custom") {
    return common && typeof line.description === "string";
  }
  return (
    line.kind === "unit" &&
    common &&
    typeof line.productId === "string" &&
    typeof line.unitId === "string" &&
    typeof line.unitName === "string" &&
    typeof line.name === "string" &&
    typeof line.zeroRated === "boolean"
  );
}

/**
 * A stored attempt, or null when it does not meet the server's limits or is
 * older than 24 hours (or has no save time, or one in the future).
 */
export function parseAttempt(
  text: string,
  now: number = Date.now()
): SaleAttempt | null {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  const body = saleCreateSchema.safeParse(row.body);
  if (
    !(isFresh(row.savedAt, now) && body.success) ||
    typeof row.cashText !== "string" ||
    typeof row.sent !== "boolean" ||
    !Array.isArray(row.cart) ||
    row.cart.length < 1 ||
    row.cart.length > MAX_SALE_LINES ||
    !row.cart.every(isLine)
  ) {
    return null;
  }
  return {
    sent: row.sent,
    // The stored object, not the parsed one: the resend must be byte-identical.
    body: row.body as SaleBody,
    cashText: row.cashText,
    cart: row.cart,
    ...(row.edited === true ? { edited: true as const } : {}),
  };
}

/** A value held in memory and mirrored to sessionStorage when it can be. */
class Slot<T> {
  private readonly storage: SessionStorageLike | null;
  private readonly key: string | null;
  private readonly encode: (value: T) => string;
  private value: T | null = null;

  /** Without a user id nothing is written: the lock then lives in memory only. */
  constructor(
    storage: SessionStorageLike | null,
    key: string | null,
    parseValue: (text: string) => T | null,
    encode: (value: T) => string = (value) => JSON.stringify(value)
  ) {
    this.storage = storage;
    this.encode = encode;
    this.key = key;
    if (key === null) {
      return;
    }
    try {
      const text = storage?.getItem(key);
      this.value = text ? parseValue(text) : null;
      if (text && this.value === null) {
        storage?.removeItem(key);
      }
    } catch {
      this.value = null;
      try {
        storage?.removeItem(key);
      } catch {
        // Nothing more can be done; the unreadable value stays unused.
      }
    }
  }

  get current(): T | null {
    return this.value;
  }

  /** Sets the value and writes it. A failed write keeps the in-memory value. */
  set current(next: T | null) {
    this.value = next;
    if (this.key === null) {
      return;
    }
    try {
      if (next === null) {
        this.storage?.removeItem(this.key);
      } else {
        this.storage?.setItem(this.key, this.encode(next));
      }
    } catch (error) {
      reportError(error, "shopkeeper-storage");
    }
  }
}

export type AttemptSlot = Slot<SaleAttempt>;

/** The sale attempt of this person at this business. */
export function saleSlot(
  storage: SessionStorageLike | null,
  userId: string | null,
  businessId: string
): AttemptSlot {
  return new Slot(
    storage,
    userId === null ? null : attemptKey(userId, businessId),
    (text) => parseAttempt(text),
    (attempt) => JSON.stringify({ ...attempt, savedAt: Date.now() })
  );
}

/** Every void key starts with this. */
export const VOID_KEY_PREFIX = "shopkeeper.void.";

/** A void that may have left the phone: the client id it was sent under. */
export interface VoidAttempt {
  readonly voidId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** A stored void, or null when the id is not a UUID or the record is older than 24 hours. */
function parseVoid(text: string, now: number = Date.now()): VoidAttempt | null {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const row = value as Record<string, unknown>;
  const id = row.voidId;
  return typeof id === "string" && UUID.test(id) && isFresh(row.savedAt, now)
    ? { voidId: id }
    : null;
}

/**
 * The void attempt of this person for one sale: kept in localStorage with a save
 * time and the same 24 hour expiry as the sale attempt (#3881), so a void in
 * flight survives an app restart and the till can ask the server about it.
 */
export function voidSlot(
  storage: SessionStorageLike | null,
  userId: string | null,
  businessId: string,
  saleId: string
): Slot<VoidAttempt> {
  return new Slot(
    storage,
    userId === null
      ? null
      : `${VOID_KEY_PREFIX}${userId}.${businessId}.${saleId}`,
    (text) => parseVoid(text),
    (attempt) => JSON.stringify({ ...attempt, savedAt: Date.now() })
  );
}

function isAttemptKey(key: string | null): key is string {
  return (
    key !== null &&
    (key.startsWith(ATTEMPT_KEY_PREFIX) || key.startsWith(VOID_KEY_PREFIX))
  );
}

/** Removes the stored sale and void keys that `drop` accepts. Storage that cannot be listed is left alone. */
function sweep(
  storage: SessionStorageLike | null,
  drop: (key: string, text: string | null) => boolean
): void {
  try {
    if (!storage || typeof storage.length !== "number" || !storage.key) {
      return;
    }
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (isAttemptKey(key) && drop(key, storage.getItem(key))) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      storage.removeItem(key);
    }
  } catch (error) {
    reportError(error, "shopkeeper-storage");
  }
}

/** One stored record: its storage key with the id of the sale or void now under it. */
function recordOf(key: string, text: string | null): string {
  let id: unknown;
  try {
    const value = JSON.parse(text ?? "null");
    id = value?.body?.id ?? value?.voidId;
  } catch {
    // Unreadable: known by its key alone.
  }
  return `${key} ${typeof id === "string" ? id : ""}`;
}

/** This person's stored sales and voids: what their sign-out would delete. */
export function unsettledRecords(
  storage: SessionStorageLike | null,
  userId: string
): string[] {
  const records: string[] = [];
  sweep(storage, (key, text) => {
    if (
      key.startsWith(`${ATTEMPT_KEY_PREFIX}${userId}.`) ||
      key.startsWith(`${VOID_KEY_PREFIX}${userId}.`)
    ) {
      records.push(recordOf(key, text));
    }
    return false;
  });
  return records;
}

/**
 * Removes exactly the records a screen has counted (`unsettledRecords`), not another
 * sale that has taken the same place since. Any other stays under its own person
 * until the app is opened after its 24 hours are over.
 */
export function deleteRecords(
  storage: SessionStorageLike | null,
  counted: readonly { readonly key: string }[]
): void {
  const records = new Set(counted.map((record) => record.key));
  sweep(storage, (key, text) => records.has(recordOf(key, text)));
}

/**
 * Removes stored sale and void records that are older than 24 hours, have no
 * save time or cannot be read. Run when the app is opened: a session the server ended
 * leaves its records behind, and on a shared phone they must not linger.
 */
export function sweepExpiredAttempts(
  storage: SessionStorageLike | null,
  now: number = Date.now()
): void {
  sweep(storage, (_key, text) => {
    try {
      const value: unknown = text === null ? null : JSON.parse(text);
      return (
        typeof value !== "object" ||
        value === null ||
        !isFresh((value as Record<string, unknown>).savedAt, now)
      );
    } catch {
      return true;
    }
  });
}
