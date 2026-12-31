import { describe, expect, it } from "vitest";
import { messageOf } from "./action-route";
import { failure } from "./actions";
import { OpsApiError } from "./api";
import { DRAFT_REASONS } from "./draft";
import { HANDOVER_CONFLICTS } from "./handover";
import { handoverFormSchema } from "./inputs";

const refused = (form: Record<string, string>) =>
  handoverFormSchema.safeParse(form).error?.issues[0]?.message;
const times = { from: "2026-12-21T06:00", to: "2026-12-21T18:00" };

// The API's own sentences are checked in its handover tests.
describe("every refusal this app words", () => {
  it("is on the list a kept reason may come from", () => {
    const real = [
      refused({ ...times, from: "soon" }),
      refused({ ...times, from: "2026-13-45T06:00" }),
      refused({ ...times, note: "n".repeat(2001) }),
      refused({ ...times, to: times.from }),
      refused({ ...times, from: "2026-10-01T06:00" }),
      messageOf(failure(new OpsApiError(403))),
      messageOf({ kind: "not-found" }),
      messageOf({ kind: "signed-out" }),
      HANDOVER_CONFLICTS.create,
    ];
    for (const sentence of real) {
      expect(DRAFT_REASONS).toContain(sentence);
    }
  });
});
