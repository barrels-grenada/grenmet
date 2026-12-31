import { describe, expect, it } from "vitest";
import {
  joinNoticeFor,
  joinNoticeForError,
  parseJoinAnswer,
} from "./join-request-form";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("answering a request to join", () => {
  it("reads only a real request and a real answer", () => {
    const request_id = "jreq_0123456789abcdef01234567";
    expect(parseJoinAnswer(form({ request_id, answer: "accept" }))).toEqual({
      accept: true,
      id: request_id,
    });
    expect(parseJoinAnswer(form({ request_id, answer: "maybe" }))).toBeNull();
    expect(
      parseJoinAnswer(form({ request_id: "../x", answer: "accept" }))
    ).toBeNull();
    expect(parseJoinAnswer(form({}))).toBeNull();
  });

  it("maps refusals to fixed notices and reports the unexpected ones", () => {
    expect(joinNoticeForError(409, "")).toEqual({
      code: "join-closed",
      known: true,
    });
    expect(joinNoticeForError(403, "superuser_mfa_required").code).toBe(
      "join-mfa"
    );
    expect(joinNoticeForError(403, "This organisation is suspended").code).toBe(
      "join-suspended"
    );
    expect(joinNoticeForError(500, "").known).toBe(false);
    expect(joinNoticeFor("toString")).toBeUndefined();
    expect(joinNoticeFor("join-accepted")?.tone).toBe("ok");
  });
});
