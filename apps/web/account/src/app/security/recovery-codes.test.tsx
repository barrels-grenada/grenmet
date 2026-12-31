import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecoveryCodes } from "./recovery-codes";

const CODES = ["example-code-1", "example-code-2"];

function stubClipboard(writeText: (text: string) => Promise<void>) {
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("RecoveryCodes", () => {
  it("copies every code and says so", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    render(<RecoveryCodes codes={CODES} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));

    expect(await screen.findByRole("button", { name: "Copied" })).toBeVisible();
    expect(writeText).toHaveBeenCalledWith(CODES.join("\n"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says that nothing was copied when the browser refuses", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error("refused")));
    render(<RecoveryCodes codes={CODES} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The codes were not copied"
    );
    expect(screen.getByRole("button", { name: "Copy" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copied" })).toBeNull();
  });
});
