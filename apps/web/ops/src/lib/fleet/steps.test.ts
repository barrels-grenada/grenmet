import { beforeEach, describe, expect, it, vi } from "vitest";

const membershipFor = vi.hoisted(() => vi.fn());
const orgRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/actions", async (original) => ({
  ...(await original<typeof import("@/lib/actions")>()),
  membershipFor,
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  orgRequest,
}));
const calls = vi.hoisted(() => ({
  fleetReleaseVehicle: vi.fn(() => ({ unwrap: vi.fn() })),
  fleetSubmitCheck: vi.fn(() => ({ unwrap: vi.fn() })),
}));
vi.mock("@barrelsgd/api-client", async (original) => ({
  ...(await original<typeof import("@barrelsgd/api-client")>()),
  ...calls,
}));

import { OpsApiError } from "@/lib/api";
import { SAVED_ALREADY } from "@/lib/once";
import { loadVehicles } from "./data";
import { releaseVehicle, submitCheck } from "./steps";

const ID = "1b0e6c1e-6a4e-4e58-9b06-0a3f0f8b9a01";
const REQUEST = "7f0a3f5e-0d64-4f6c-9a51-2f1f0b6a3c11";
const RELEASE_ID = "c10aad9e-1f3a-4c6e-b379-9afc2f0c847a";
const release = { block_id: ID, request: REQUEST };

beforeEach(() => {
  vi.clearAllMocks();
  membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example Airport" },
  });
  orgRequest.mockImplementation((_token, _org, _schema, operation) => {
    operation({});
    return Promise.resolve({});
  });
});

describe("a step on a vehicle", () => {
  it("sends the block it showed, under the form's own key", async () => {
    const result = await releaseVehicle("tok", "gaa", ID, release);
    expect(result).toMatchObject({ kind: "ok", to: `/gaa/vehicles/${ID}` });
    expect(calls.fleetReleaseVehicle).toHaveBeenCalledWith(
      expect.objectContaining({
        body: {
          block_id: ID,
          client_key: REQUEST,
          client_time: expect.any(String),
        },
        path: { vehicle_id: ID },
      })
    );
  });

  it.each([null, RELEASE_ID])(
    "sends the observed release ID %s",
    async (releaseId) => {
      await submitCheck("tok", "gaa", ID, {
        answers: [{ answer: "ok", key: "tyres" }],
        list_version: 1,
        note: undefined,
        odometer_corrected: false,
        odometer_km: undefined,
        release_id: releaseId,
        request: REQUEST,
      });
      expect(calls.fleetSubmitCheck).toHaveBeenCalledWith(
        expect.objectContaining({
          body: expect.objectContaining({
            list_version: 1,
            release_id: releaseId,
          }),
        })
      );
    }
  );

  it("passes on why FastAPI refused", async () => {
    const detail =
      "You repaired this vehicle. Somebody else has to release it.";
    orgRequest.mockRejectedValue(new OpsApiError(409, detail));
    expect(await releaseVehicle("tok", "gaa", ID, release)).toEqual({
      kind: "conflict",
      message: detail,
    });
  });

  it("says a second try was saved the first time", async () => {
    orgRequest.mockRejectedValue(
      new OpsApiError(409, "This step was sent before with other content. X")
    );
    expect(await releaseVehicle("tok", "gaa", ID, release)).toEqual({
      kind: "conflict",
      message: SAVED_ALREADY,
    });
  });

  it("does not call a lost answer a failure", async () => {
    orgRequest.mockRejectedValue(new Error("timeout"));
    const result = await releaseVehicle("tok", "gaa", ID, release);
    expect(result.kind).toBe("unsure");
  });

  it("never sends an address as an id", async () => {
    const result = await releaseVehicle("tok", "gaa", "../keys", release);
    expect(result.kind).toBe("failed");
    expect(orgRequest).not.toHaveBeenCalled();
  });
});

it("tells a person outside the organisation nothing", async () => {
  membershipFor.mockResolvedValue(null);
  expect(await loadVehicles("tok", "other", "")).toEqual({ kind: "not-found" });
  expect(orgRequest).not.toHaveBeenCalled();
});
