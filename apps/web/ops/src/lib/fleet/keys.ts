import "server-only";

import type { ClientInstance, KeyStatus } from "@barrelsgd/api-client";
import {
  fleetAcceptKeyOffer,
  fleetCreateKey,
  fleetDeclineKeyOffer,
  fleetFoundKey,
  fleetGetKey,
  fleetHandedOverKey,
  fleetKeyHistory,
  fleetListColleagues,
  fleetListKeys,
  fleetListVehicles,
  fleetMyKeys,
  fleetReportedLostKey,
  fleetRetiredKey,
  fleetSignedOutKey,
  fleetTakenBackKey,
  fleetUpdateKey,
  fleetWithdrawKeyOffer,
  keyEventPublicSchema,
  keyPublicSchema,
  paginatedResponseColleagueSchema,
  paginatedResponseKeyHistoryEventPublicSchema,
  paginatedResponseKeyPublicSchema,
  paginatedResponseVehiclePublicSchema,
} from "@barrelsgd/api-client";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import { ALL, rightsOf } from "@/lib/fleet/data";
import type {
  changeKeySchema,
  custodySchema,
  handOverSchema,
  lostSchema,
  newKeySchema,
  offerSchema,
  replySchema,
  retireKeySchema,
  signOutSchema,
  takeBackSchema,
} from "@/lib/fleet/key-inputs";
import { FLEET_SUBJECT } from "@/lib/fleet/pages";
import { KEY_USED, phone } from "@/lib/fleet/steps";
import { SAVED_ALREADY } from "@/lib/once";
import { load, write } from "@/lib/org-calls";

/** What a 409 means when the API gave no words; also for scripts-off notices. */
export const KEY_CONFLICT =
  "This key changed hands since you opened the page, or that step is not possible now. Look at it as it is.";

const MINE = 100;
const DESK = 100;
const EVENTS = 50;

export interface DeskFilter {
  left?: true;
  overdue?: true;
  q?: string;
  status?: KeyStatus;
}

/** The colleagues a key can go to; a person without a name is only counted. */
async function colleagues(token: string, orgId: string) {
  const page = await orgRequest(
    token,
    orgId,
    paginatedResponseColleagueSchema,
    (client) => fleetListColleagues({ client, query: { size: ALL } }).unwrap()
  );
  const people = page.data.flatMap(({ name, user_id }) =>
    name ? [{ id: user_id, name }] : []
  );
  return { leftOut: page.count - people.length, people };
}
export type Colleagues = Awaited<ReturnType<typeof colleagues>>;

const NOBODY: Colleagues = { leftOut: 0, people: [] };

/** The person's own keys and offers and, for the keys office, all keys. */
export function loadKeys(token: string, slug: string, filter: DeskFilter) {
  return load(token, slug, async (orgId) => {
    const can = await rightsOf(token, orgId);
    const [mine, desk, others] = await Promise.all([
      orgRequest(token, orgId, paginatedResponseKeyPublicSchema, (client) =>
        fleetMyKeys({ client, query: { size: MINE } }).unwrap()
      ),
      can.has("fleet.keys.read")
        ? orgRequest(token, orgId, paginatedResponseKeyPublicSchema, (client) =>
            fleetListKeys({
              client,
              query: { ...filter, size: DESK },
            }).unwrap()
          )
        : null,
      can.has("fleet.keys.hand_over") ? colleagues(token, orgId) : NOBODY,
    ]);
    return { can, desk, mine: mine.data, others };
  });
}

/** The vehicles a key can belong to, for a person who may read them. */
async function vehiclesOf(
  token: string,
  orgId: string,
  can: ReadonlySet<string>
) {
  if (!can.has("fleet.vehicles.read")) return null;
  const { data } = await orgRequest(
    token,
    orgId,
    paginatedResponseVehiclePublicSchema,
    (client) => fleetListVehicles({ client, query: { size: ALL } }).unwrap()
  );
  return data;
}

export function loadKey(token: string, slug: string, id: string) {
  return load(token, slug, async (orgId) => {
    const path = { key_id: safeId(id) };
    const can = await rightsOf(token, orgId);
    const [key, events, others, vehicles] = await Promise.all([
      orgRequest(token, orgId, keyPublicSchema, (client) =>
        fleetGetKey({ client, path }).unwrap()
      ),
      orgRequest(
        token,
        orgId,
        paginatedResponseKeyHistoryEventPublicSchema,
        (client) =>
          fleetKeyHistory({ client, path, query: { size: EVENTS } }).unwrap()
      ),
      can.has("fleet.keys.sign_out") ? colleagues(token, orgId) : NOBODY,
      vehiclesOf(token, orgId, can),
    ]);
    return { can, events: events.data, key, others, vehicles };
  });
}

export function loadKeyForm(token: string, slug: string) {
  return load(token, slug, async (orgId) => {
    const can = await rightsOf(token, orgId);
    return { can, vehicles: await vehiclesOf(token, orgId, can) };
  });
}

const OWN = new Set(["key-accept", "key-decline", "key-offer", "key-withdraw"]);

/** One step on one key. The holder's steps return to their keys, the others to the key. */
function step(
  token: string,
  slug: string,
  id: string,
  form: keyof typeof FLEET_SUBJECT,
  operation: (
    client: ClientInstance,
    path: { key_id: string }
  ) => Promise<unknown>
): Promise<ActionResult> {
  return write(token, slug, KEY_CONFLICT, async (orgId) => {
    const path = { key_id: safeId(id) };
    const answer = form === "key-edit" ? keyPublicSchema : keyEventPublicSchema;
    try {
      await orgRequest<unknown>(token, orgId, answer, (client) =>
        operation(client, path)
      );
    } catch (error) {
      // The first try is saved in full, and this one has a later time.
      if (error instanceof OpsApiError && error.detail?.startsWith(KEY_USED)) {
        return { kind: "conflict", message: SAVED_ALREADY };
      }
      throw error;
    }
    const all = `/${encodeURIComponent(slug)}/keys`;
    return {
      kind: "ok",
      message: FLEET_SUBJECT[form],
      to: OWN.has(form) ? all : `${all}/${encodeURIComponent(id)}`,
    };
  });
}

type Step<S extends z.ZodType> = (
  token: string,
  slug: string,
  id: string,
  input: z.output<S>
) => Promise<ActionResult>;

export const signOut: Step<typeof signOutSchema> = (
  token,
  slug,
  id,
  { due_back_at, note, request, who }
) => {
  const body = { ...who, due_back_at, note, ...phone(request) };
  return step(token, slug, id, "key-sign-out", (client, path) =>
    fleetSignedOutKey({ body, client, path }).unwrap()
  );
};

export const handOver: Step<typeof handOverSchema> = (
  token,
  slug,
  id,
  { request, who, ...input }
) => {
  const body = { ...input, ...who, ...phone(request) };
  return step(token, slug, id, "key-hand-over", (client, path) =>
    fleetHandedOverKey({ body, client, path }).unwrap()
  );
};

export const offer: Step<typeof offerSchema> = (
  token,
  slug,
  id,
  { request, ...input }
) => {
  const body = { ...input, ...phone(request) };
  return step(token, slug, id, "key-offer", (client, path) =>
    fleetHandedOverKey({ body, client, path }).unwrap()
  );
};

export const accept: Step<typeof replySchema> = (
  token,
  slug,
  id,
  { request, ...input }
) => {
  const body = { ...input, client_key: request };
  return step(token, slug, id, "key-accept", (client, path) =>
    fleetAcceptKeyOffer({ body, client, path }).unwrap()
  );
};

export const decline: Step<typeof replySchema> = (
  token,
  slug,
  id,
  { request, ...input }
) => {
  const body = { ...input, client_key: request };
  return step(token, slug, id, "key-decline", (client, path) =>
    fleetDeclineKeyOffer({ body, client, path }).unwrap()
  );
};

export const withdraw: Step<typeof replySchema> = (
  token,
  slug,
  id,
  { request, ...input }
) => {
  const body = { ...input, client_key: request };
  return step(token, slug, id, "key-withdraw", (client, path) =>
    fleetWithdrawKeyOffer({ body, client, path }).unwrap()
  );
};

export const takeBack: Step<typeof takeBackSchema> = (
  token,
  slug,
  id,
  { request, ...input }
) => {
  const body = { ...input, ...phone(request) };
  return step(token, slug, id, "key-take-back", (client, path) =>
    fleetTakenBackKey({ body, client, path }).unwrap()
  );
};

export const found: Step<typeof custodySchema> = (
  token,
  slug,
  id,
  { request, ...input }
) => {
  const body = { ...input, ...phone(request) };
  return step(token, slug, id, "key-found", (client, path) =>
    fleetFoundKey({ body, client, path }).unwrap()
  );
};

export const reportLost: Step<typeof lostSchema> = (
  token,
  slug,
  id,
  { request, ...input }
) => {
  const body = { ...input, ...phone(request) };
  return step(token, slug, id, "key-lost", (client, path) =>
    fleetReportedLostKey({ body, client, path }).unwrap()
  );
};

export const retireKey: Step<typeof retireKeySchema> = (
  token,
  slug,
  id,
  body
) =>
  step(token, slug, id, "key-retire", (client, path) =>
    fleetRetiredKey({ body, client, path }).unwrap()
  );

export const changeKey: Step<typeof changeKeySchema> = (
  token,
  slug,
  id,
  { changes, seen }
) =>
  step(token, slug, id, "key-edit", (client, path) =>
    fleetUpdateKey({ body: { ...changes, seen }, client, path }).unwrap()
  );

export function addKey(
  token: string,
  slug: string,
  body: z.output<typeof newKeySchema>
) {
  return write(token, slug, KEY_CONFLICT, async (orgId) => {
    // The number is taken once: a second send makes no second key.
    const { id } = await orgRequest(token, orgId, keyPublicSchema, (client) =>
      fleetCreateKey({ body, client }).unwrap()
    );
    return {
      kind: "ok",
      message: FLEET_SUBJECT["key-new"],
      to: `/${encodeURIComponent(slug)}/keys/${encodeURIComponent(id)}`,
    };
  });
}
