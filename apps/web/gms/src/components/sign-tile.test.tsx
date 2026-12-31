import { render } from "@testing-library/react";
import { SunIcon } from "lucide-react";
import { describe, expect, it } from "vitest";
import type { SignTone } from "./sign-tile";
import { SIGN_TONE, SignTile } from "./sign-tile";

const WARNING_COLOURS = /gm-(?:risk|warning)/u;

describe("SignTile", () => {
  it("is decoration: the name beside it says the same", () => {
    const { container } = render(<SignTile Icon={SunIcon} tone="sun" />);
    expect(container.querySelector("[aria-hidden='true']")).not.toBeNull();
  });

  it.each(Object.keys(SIGN_TONE) as SignTone[])(
    "gives %s a ground and a symbol colour, never a warning colour",
    (tone) => {
      expect(SIGN_TONE[tone]).toContain("bg-");
      expect(SIGN_TONE[tone]).toContain("text-");
      expect(SIGN_TONE[tone]).not.toMatch(WARNING_COLOURS);
    }
  );
});
