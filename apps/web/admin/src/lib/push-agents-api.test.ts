import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ authApiFetch: vi.fn() }));

vi.mock("@barrelsgd/auth/server", () => mocks);
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));

import {
  cancelPairingCode,
  createPairingCode,
  listDeviceOrganisations,
  listDevices,
  listUnusedCodes,
  revokeDevice,
} from "@/lib/push-agents-api";

const TOKEN = { accessToken: "staff-token" };

function called(path: string, init: object = TOKEN) {
  expect(mocks.authApiFetch).toHaveBeenCalledWith(
    {},
    path,
    expect.anything(),
    init
  );
}

describe("push agents API calls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads the picker in the API's largest page", async () => {
    await listDeviceOrganisations("staff-token");
    called("/organisations?page=1&size=1000");
  });

  it("lists only the selected organisation's unused pairing codes by page", async () => {
    await listUnusedCodes("staff-token", "org_a&b", 2);
    called(
      "/organisations/admin/push-agents/pairing-codes?organisation_id=org_a%26b&page=2&size=100"
    );
  });

  it("posts to the cancellation endpoint for the selected code", async () => {
    await cancelPairingCode("staff-token", "pair_1");
    called("/organisations/admin/push-agents/pairing-codes/pair_1/cancel", {
      ...TOKEN,
      method: "POST",
    });
  });

  it("lists one organisation's devices by page", async () => {
    await listDevices("staff-token", "org_a&b", 2);
    called(
      "/organisations/admin/push-agents?organisation_id=org_a%26b&page=2&size=100"
    );
  });

  it("makes a pairing code", async () => {
    const body = {
      organisation_id: "org_1",
      label: "Terminal 1",
      expires_in_minutes: 60,
    };
    await createPairingCode("staff-token", body);
    called("/organisations/admin/push-agents/pairing-codes", {
      ...TOKEN,
      method: "POST",
      body,
    });
  });

  it("revokes one device, with its id kept inside the path", async () => {
    await revokeDevice("staff-token", "dev_1/../x");
    called("/organisations/admin/push-agents/dev_1%2F..%2Fx/revoke", {
      ...TOKEN,
      method: "POST",
    });
  });
});
