import {
  capDisseminationLogPublicSchema,
  capSettingsPublicSchema,
} from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import {
  disseminationEntry,
  disseminationLog,
} from "@/test/desk-dissemination.fixture";
import { deskSettings } from "@/test/desk-settings.fixture";

/**
 * The desk and the API are deployed one after the other. For some minutes the
 * desk can be newer or older than the API, also while a warning is written.
 */
describe("an API of another age than the desk", () => {
  it("still gives the CAP settings and the log when it is older and sends no offices", () => {
    const { offices_to_tell: _settings, ...settings } = deskSettings();
    const { offices_to_tell: _log, ...log } = disseminationLog([
      disseminationEntry(),
    ]);
    expect(capSettingsPublicSchema.parse(settings).sender).toBe("gms.gd");
    expect(capDisseminationLogPublicSchema.parse(log).entries).toHaveLength(1);
  });

  it("still gives them when it is newer and sends a field this desk does not know", () => {
    const newer = { field_of_a_later_release: ["x"] };
    expect(
      capSettingsPublicSchema.safeParse({ ...deskSettings(), ...newer }).success
    ).toBe(true);
    expect(
      capDisseminationLogPublicSchema.safeParse({
        ...disseminationLog(),
        ...newer,
      }).success
    ).toBe(true);
  });
});
