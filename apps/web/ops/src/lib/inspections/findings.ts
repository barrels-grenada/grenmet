import "server-only";

import {
  findingPageSchema,
  findingPublicSchema,
  inspectionMeSchema,
  inspectionsGetFinding,
  inspectionsGetMe,
  inspectionsListFindings,
  inspectionsOrderWork,
  inspectionsReopenFinding,
  inspectionsSolveFinding,
  workOrderMeSchema,
  workordersGetMe,
} from "@barrelsgd/api-client";
import { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import { OpsApiError, orgRequest, safeId } from "@/lib/api";
import type { PlaceAsked } from "@/lib/inspections/finding-words";
import { INSPECTION_SUBJECT } from "@/lib/inspections/pages";
import { requestId } from "@/lib/once";
import { load, write } from "@/lib/org-calls";

export const FINDINGS_ON_PAGE = 50;

/** Work orders are a product of their own: without them there is only no link. */
async function readsOrders(token: string, orgId: string) {
  try {
    const { can } = await orgRequest(
      token,
      orgId,
      workOrderMeSchema,
      (client) => workordersGetMe({ client }).unwrap()
    );
    return can.includes("workorders.orders.read");
  } catch {
    return false;
  }
}

/**
 * The findings that are not solved, the worst first and then the oldest. FastAPI
 * keeps the order. It leaves out and does not count findings about a person's work
 * for somebody without `inspections.persons.read`, so the page has to say that.
 */
export function loadFindings(
  token: string,
  slug: string,
  { page, place }: { page: number; place: PlaceAsked }
) {
  return load(token, slug, async (orgId) => {
    const query = {
      open_only: true,
      page,
      size: FINDINGS_ON_PAGE,
      ...(place.kind === "at" ? { location: place.name } : {}),
      ...(place.kind === "none" ? { no_location: true } : {}),
    };
    const [findings, { can }, orders] = await Promise.all([
      orgRequest(token, orgId, findingPageSchema, (client) =>
        inspectionsListFindings({ client, query }).unwrap()
      ),
      orgRequest(token, orgId, inspectionMeSchema, (client) =>
        inspectionsGetMe({ client }).unwrap()
      ),
      readsOrders(token, orgId),
    ]);
    const persons = can.includes("inspections.persons.read");
    const may = {
      check: can.includes("inspections.findings.verify"),
      order: can.includes("inspections.findings.order"),
    };
    return { ...findings, may, reads: { orders, persons } };
  });
}

/** The part of the list that was shown, so that the same part comes back. */
export const findingOrderSchema = z.object({
  page: z.coerce.number().int().min(1).max(9999).catch(1),
  place: z.string().max(203).catch(""),
});

const listAt = (
  slug: string,
  { page, place }: z.output<typeof findingOrderSchema>
) =>
  `/${encodeURIComponent(slug)}/inspections/findings?${new URLSearchParams({ page: String(page), place })}`;

export const ORDER_CONFLICT =
  "No work order was asked for. The finding was solved or accepted meanwhile, or work orders are not switched on for this organisation. Look at the list as it is now.";

/** Asking twice makes one order: FastAPI sends nothing the second time. */
export function askForWork(
  token: string,
  slug: string,
  id: string,
  { page, place }: z.output<typeof findingOrderSchema>
): Promise<ActionResult> {
  return write(token, slug, ORDER_CONFLICT, async (orgId) => {
    const path = { finding_id: safeId(id) };
    try {
      const { status } = await orgRequest(
        token,
        orgId,
        findingPublicSchema,
        (client) => inspectionsOrderWork({ client, path }).unwrap()
      );
      // Without work orders FastAPI answers well and leaves the finding open.
      if (status !== "work_ordered") {
        return { kind: "conflict", message: ORDER_CONFLICT };
      }
    } catch (error) {
      if (error instanceof OpsApiError && error.status === 409) {
        return { kind: "conflict", message: ORDER_CONFLICT };
      }
      throw error;
    }
    return {
      kind: "ok",
      message: INSPECTION_SUBJECT["finding-order"],
      to: listAt(slug, { page, place }),
    };
  });
}

const NOTE_LACKS = "Say what you saw";
export const findingCheckSchema = findingOrderSchema.extend({
  note: z
    .string(NOTE_LACKS)
    .trim()
    .min(1, NOTE_LACKS)
    .max(2000, "Keep it to 2000 characters"),
  request: requestId,
});

export const CLOSED_ALREADY =
  "This finding was solved or accepted meanwhile, so your note was not saved. Look at the list as it is now.";
export const CHECK_CONFLICT =
  "Nothing was saved. Something happened to the finding or its work order since you opened the page. Look at the list as it is now.";

type Finding = z.output<typeof findingPublicSchema>;

/** What each step asks FastAPI, and how it knows its own note after a lost answer. */
const FINDING_STEPS = {
  "not-solved": {
    isSaved: (now: Finding, note: string) =>
      now.status === "open" &&
      now.work_order_status === "not_solved" &&
      now.work_order_reason === note,
    send: inspectionsReopenFinding,
  },
  solve: {
    isSaved: (now: Finding, note: string, me: string) =>
      now.status === "solved" &&
      now.closed_by === me &&
      now.closing_note === note,
    send: inspectionsSolveFinding,
  },
} as const;
export type FindingStep = keyof typeof FINDING_STEPS;
export const isFindingStep = (step: string): step is FindingStep =>
  Object.hasOwn(FINDING_STEPS, step);

/**
 * A work order never closes a finding: a person looks and says so. FastAPI refuses
 * it while the work is under way, and to the person who did the repair.
 */
export function checkFinding(
  step: FindingStep,
  { note, page, place }: z.output<typeof findingCheckSchema>
) {
  const { isSaved, send } = FINDING_STEPS[step];
  return (token: string, slug: string, id: string) =>
    write(token, slug, CHECK_CONFLICT, async (orgId) => {
      const path = { finding_id: safeId(id) };
      const done: ActionResult = {
        kind: "ok",
        message: INSPECTION_SUBJECT[`finding-${step}`],
        to: listAt(slug, { page, place }),
      };
      try {
        await orgRequest(token, orgId, findingPublicSchema, (client) =>
          send({ body: { note }, client, path }).unwrap()
        );
        return done;
      } catch (error) {
        if (!(error instanceof OpsApiError && error.status === 409)) {
          throw error;
        }
        const [now, me] = await Promise.all([
          orgRequest(token, orgId, findingPublicSchema, (client) =>
            inspectionsGetFinding({ client, path }).unwrap()
          ),
          orgRequest(token, orgId, inspectionMeSchema, (client) =>
            inspectionsGetMe({ client }).unwrap()
          ),
        ]);
        // Sent again after a lost answer.
        if (isSaved(now, note, me.user_id)) return done;
        if (now.status === "solved" || now.status === "accepted") {
          return { kind: "conflict", message: CLOSED_ALREADY };
        }
        throw error;
      }
    });
}
