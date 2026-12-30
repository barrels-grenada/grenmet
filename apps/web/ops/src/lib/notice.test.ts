import { describe, expect, it } from "vitest";
import { noticeFromFlash } from "@/lib/notice";

describe("noticeFromFlash for the incident page", () => {
  it("words a recorded action and a closed incident", () => {
    expect(noticeFromFlash("ok.action")).toEqual({
      good: true,
      text: "Action recorded.",
    });
    expect(noticeFromFlash("ok.close")).toEqual({
      good: true,
      text: "Incident closed.",
    });
  });

  it("words an added update", () => {
    expect(noticeFromFlash("ok.comment")?.text).toBe("Update added.");
  });

  it("words a checklist conflict as a refusal", () => {
    const notice = noticeFromFlash("conflict.close");
    expect(notice?.good).toBe(false);
    expect(notice?.text).toContain("checklist");
  });

  it("claims no lost text for a withdrawn handover, which has none", () => {
    expect(noticeFromFlash("ok.handover-withdraw")?.text).toBe(
      "Handover withdrawn."
    );
    expect(noticeFromFlash("failed.handover-withdraw")?.text).toBe(
      "That did not go through. Try again."
    );
    expect(noticeFromFlash("failed.action")?.text).toContain("not kept");
  });

  it("ignores unknown codes and forms", () => {
    expect(noticeFromFlash("ok.other")).toBeNull();
    expect(noticeFromFlash("hacked.close")).toBeNull();
    expect(noticeFromFlash("ok.close.extra")).toBeNull();
    expect(noticeFromFlash("ok.__proto__")).toBeNull();
  });
});
