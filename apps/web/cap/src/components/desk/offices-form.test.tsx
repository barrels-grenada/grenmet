import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ saveOfficesToTell: vi.fn() }));
vi.mock("@/app/desk/settings/offices/actions", () => actions);

import { OfficesForm } from "./offices-form";

const TOWER = { channel: "phone", name: "Airport tower" } as const;
const AGENCY = { channel: "email", name: "Disaster agency" } as const;
const SAVE = { name: "Save the list" };

beforeEach(() => {
  vi.clearAllMocks();
  actions.saveOfficesToTell.mockResolvedValue({ data: {}, ok: true });
});

describe("OfficesForm", () => {
  it("starts empty and suggests no office", () => {
    render(<OfficesForm initial={[]} />);
    expect(screen.getByText("No office is on the list.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("saves the whole list with an added and a removed office", async () => {
    render(<OfficesForm initial={[TOWER, AGENCY]} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove office 1, Airport tower" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Add an office" }));
    fireEvent.change(screen.getByLabelText("Office 2"), {
      target: { value: "Coast guard" },
    });
    fireEvent.change(screen.getByLabelText("Usual channel for office 2"), {
      target: { value: "radio" },
    });
    fireEvent.click(screen.getByRole("button", SAVE));
    expect(await screen.findByText("The list is saved.")).toBeInTheDocument();
    expect(actions.saveOfficesToTell).toHaveBeenCalledWith([
      AGENCY,
      { channel: "radio", name: "Coast guard" },
    ]);
  });

  it("keeps what was typed when the connection is lost", async () => {
    actions.saveOfficesToTell.mockRejectedValue(new Error("offline"));
    render(<OfficesForm initial={[TOWER]} />);
    fireEvent.change(screen.getByLabelText("Office 1"), {
      target: { value: "Control tower" },
    });
    fireEvent.click(screen.getByRole("button", SAVE));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The warning service did not answer."
    );
    expect(screen.getByLabelText("Office 1")).toHaveValue("Control tower");
    expect(screen.queryByText("The list is saved.")).toBeNull();
  });
});
