import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { deskAlert, deskInfo } from "@/test/desk-alert.fixture";
import { DeskRefused, grenadaTime, SavedAlert } from "./desk-panels";

const ALL_CLEAR = /All Clear: it warns of nothing/u;

describe("desk panels render addresses in their own element (#1365)", () => {
  it("DeskRefused puts the signed-in address in its own element", () => {
    render(<DeskRefused email="meteorology@gaa.gd" />);
    const address = screen.getByText("meteorology@gaa.gd", {
      selector: "span",
    });
    expect(address.parentElement?.textContent).toBe(
      "meteorology@gaa.gd is signed in but does not hold CAP warning access. Ask for it here, and a GMS administrator decides."
    );
    expect(
      screen.getByRole("link", { name: "Ask for access" }).getAttribute("href")
    ).toContain("/organisations/join?app=cap");
  });

  it("SavedAlert puts the sender address in its own element", () => {
    const alert = deskAlert();
    render(<SavedAlert alert={alert} />);
    const sender = screen.getByText(alert.sender, { selector: "span" });
    expect(sender.parentElement?.textContent).toBe(
      `${alert.sender} · ${grenadaTime(alert.sent)}`
    );
  });

  it("SavedAlert links a cancelled alert forward to its Cancel message", () => {
    render(
      <SavedAlert
        alert={deskAlert({ cancelled_by_identifier: "urn:oid:1.2:cancel-1" })}
      />
    );
    expect(
      screen.getByRole("link", { name: "urn:oid:1.2:cancel-1" })
    ).toHaveAttribute(
      "href",
      "/desk/alerts/by-identifier/urn%3Aoid%3A1.2%3Acancel-1"
    );
    expect(screen.getByText("Cancelled by")).toBeTruthy();
  });

  it("SavedAlert calls the note public, because the message carries it", () => {
    render(<SavedAlert alert={deskAlert({ note: "Second of two" })} />);
    expect(
      screen.getByText("Public note").nextElementSibling
    ).toHaveTextContent("Second of two");
  });

  it("SavedAlert says it of a part that is an All Clear, and of no other", () => {
    const clear = deskInfo({ headline: "Over", response_types: ["AllClear"] });
    render(
      <SavedAlert
        alert={deskAlert({ info: [deskInfo({ id: "i0" }), clear] })}
      />
    );
    const line = screen.getByText(ALL_CLEAR);
    expect(line.closest("section")).toHaveTextContent("Over");
  });

  it("SavedAlert shows no Cancelled by row for a live alert", () => {
    render(<SavedAlert alert={deskAlert()} />);
    expect(screen.queryByText("Cancelled by")).toBeNull();
  });
});
