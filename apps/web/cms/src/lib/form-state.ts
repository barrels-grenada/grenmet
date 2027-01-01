import type { Payload, PayloadRequest, ServerFunction } from "payload";
import {
  docAccessOperation,
  docAccessOperationGlobal,
  NotFound,
  UnauthorizedError,
} from "payload";

interface Named {
  collectionSlug?: unknown;
  globalSlug?: unknown;
  id?: unknown;
}

/** Whether the person may change the one record this form names. */
async function mayUpdate(
  req: PayloadRequest,
  { collectionSlug, globalSlug, id }: Named
): Promise<boolean> {
  const payload: Payload = req.payload;
  if (typeof globalSlug === "string" && !collectionSlug) {
    const globalConfig = payload.globals.config.find(
      ({ slug }) => slug === globalSlug
    );
    if (!globalConfig) return false;
    const permissions = await docAccessOperationGlobal({ globalConfig, req });
    return Boolean(permissions.update);
  }
  if (typeof collectionSlug !== "string" || globalSlug) return false;
  if (!(id && Object.hasOwn(payload.collections, collectionSlug))) return false;
  const collection =
    payload.collections[collectionSlug as keyof Payload["collections"]];
  try {
    const permissions = await docAccessOperation({
      collection,
      id: id as number,
      req,
    });
    return Boolean(permissions.update);
  } catch (error) {
    // Somebody else deleted the record while its form was open.
    if (error instanceof NotFound) return false;
    throw error;
  }
}

/**
 * Payload's form-state function, which also takes the editing lock. It asks for
 * the lock only for somebody who may change the record. A server function given
 * to Payload in place of its own must check the sign-in itself.
 */
export const lockingFormState =
  (build: ServerFunction): ServerFunction =>
  async (args) => {
    const { permissions, req, returnLockStatus } = args;
    if (!(req.user && permissions?.canAccessAdmin))
      throw new UnauthorizedError();
    return build({
      ...args,
      returnLockStatus: Boolean(
        returnLockStatus && (await mayUpdate(req, args as Named))
      ),
    });
  };
