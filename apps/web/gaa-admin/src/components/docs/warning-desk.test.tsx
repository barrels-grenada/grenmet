import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DocsMdxContent } from "./docs-mdx-content";

const settings = vi.hoisted(() => ({ desk: undefined as string | undefined }));
vi.mock("@/lib/env", async (original) => ({
  ...(await original<typeof import("@/lib/env")>()),
  getCapDeskUrl: () => settings.desk,
}));

const LIVE = "cap.barrels.gd/desk (this link opens the LIVE desk)";
const STAGING =
  "cap.staging.barrels.gd/desk (this link opens the STAGING desk; keep Status on Exercise)";

function guide(path: string) {
  const { container } = render(<DocsMdxContent path={path} />);
  const links = Array.from(container.querySelectorAll("a"), (a) => a.href);
  return {
    desks: links.filter((href) => href.includes("/desk")),
    text: container.textContent,
  };
}

describe.each(["conversations", "quickstart"])(
  "the desk link in %s",
  (path) => {
    beforeEach(() => {
      settings.desk = undefined;
    });

    it("opens the live desk and says LIVE on the live site", () => {
      settings.desk = "https://cap.barrels.gd/desk";
      const { desks, text } = guide(path);
      expect(desks).toEqual(["https://cap.barrels.gd/desk"]);
      expect(text).toContain(LIVE);
    });

    it.each([undefined, "http://localhost:3010/desk"])(
      "has no desk link when the desk is %s",
      (desk) => {
        settings.desk = desk;
        const { desks, text } = guide(path);
        expect(desks).toEqual([]);
        expect(text).toContain("cap.barrels.gd/desk (not linked here)");
        expect(text).not.toContain("LIVE");
      }
    );

    it("opens the staging desk and says STAGING on staging", () => {
      settings.desk = "https://cap.staging.barrels.gd/desk";
      const { desks, text } = guide(path);
      expect(desks).toEqual(["https://cap.staging.barrels.gd/desk"]);
      expect(text).toContain(STAGING);
      expect(text).not.toContain("LIVE");
    });
  }
);
