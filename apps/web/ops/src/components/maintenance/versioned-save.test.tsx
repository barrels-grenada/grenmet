import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WriterProvider } from "@/components/writer";
import { assetUpdate, scheduleUpdate } from "@/lib/maintenance/inputs";
import { VersionedSave } from "./versioned-save";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const asset = { name: "Pump", kind: "Pump", place: "Workshop", note: "" };
const schedule = {
  asset_id: "",
  template_id: "template_1",
  place: "Workshop",
  first_due: "2027-01-31",
  every: "3",
  unit: "months",
};

function edit(kind: "assets" | "schedules") {
  const original = kind === "assets" ? asset : schedule;
  render(
    <WriterProvider id="writer">
      <VersionedSave
        action={`/api/org/example/maintenance/${kind}/record_1`}
        back={`/example/${kind}/record_1/edit`}
        label="Save"
        original={original}
        version={2}
      >
        {kind === "assets" ? (
          <select aria-label="State" name="in_service">
            <option value="keep">Keep current state</option>
          </select>
        ) : (
          <input name="step" type="hidden" value="edit" />
        )}
        {Object.entries(original).map(([name, value]) =>
          name === "asset_id" ? (
            <select aria-label="Asset" key={name} name={name}>
              <option value="">No asset</option>
            </select>
          ) : (
            <input
              aria-label={name}
              defaultValue={value}
              key={name}
              name={name}
            />
          )
        )}
      </VersionedSave>
    </WriterProvider>
  );
  return screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
}

it.each(["assets", "schedules"] as const)(
  "gives an unchanged %s edit a neutral notice without sending",
  async (kind) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        Response.json({ kind: "failed", message: "That did not go through." })
      );
    vi.stubGlobal("fetch", fetchMock);
    fireEvent.click(edit(kind));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Nothing was changed."
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  }
);

it.each(["assets", "schedules"] as const)(
  "keeps typed %s edits and compares the retry with the current record",
  async (kind) => {
    const original = kind === "assets" ? asset : schedule;
    const field = kind === "assets" ? "name" : "every";
    const typed = kind === "assets" ? "My pump" : "5";
    const theirs = kind === "assets" ? "Their pump" : "4";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          {
            kind: "conflict",
            message: "Another person saved changes.",
            again: {
              seen: "4",
              fields: {
                ...original,
                [field]: theirs,
                place: "Their workshop",
                ...(kind === "schedules" && { asset_id: "asset_2" }),
              },
              now: [
                { label: field, text: theirs },
                { label: "Place", text: "Their workshop" },
                ...(kind === "schedules"
                  ? [{ label: "Asset", text: "Other pump (Retired)" }]
                  : []),
              ],
            },
          },
          { status: 409 }
        )
      )
      .mockResolvedValueOnce(
        Response.json(
          { kind: "failed", message: "Test reply" },
          { status: 422 }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const save = edit(kind);
    const changed = screen.getByRole("textbox", { name: field });
    fireEvent.input(changed, { target: { value: typed } });
    fireEvent.click(save);
    const keep = await screen.findByRole("button", { name: "Keep my changes" });
    expect(screen.getByText(theirs)).toBeInTheDocument();
    expect(screen.getByText("Their workshop")).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(keep);

    expect(save).toBeEnabled();
    expect(changed).toHaveValue(typed);
    expect(screen.getByRole("textbox", { name: "place" })).toHaveValue(
      "Their workshop"
    );
    if (kind === "schedules") {
      expect(
        screen.getByRole("combobox", { name: "Asset" })
      ).toHaveDisplayValue("Other pump (Retired)");
      expect(screen.queryByText("asset_2")).toBeNull();
    }
    const firstValue = Object.entries(original).find(
      ([name]) => name === field
    )?.[1];
    fireEvent.input(changed, { target: { value: firstValue } });
    fireEvent.click(save);
    await screen.findByText("Test reply");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const data = JSON.parse(fetchMock.mock.calls[1]?.[1].body);
    expect(data.version).toBe("4");
    expect(JSON.parse(data.original)).toMatchObject({
      [field]: theirs,
      place: "Their workshop",
    });
    const patch =
      kind === "assets" ? assetUpdate.parse(data) : scheduleUpdate.parse(data);
    expect(JSON.parse(JSON.stringify(patch))).toEqual(
      kind === "assets"
        ? { version: 4, name: firstValue }
        : { version: 4, step: "edit", every: Number(firstValue) }
    );
  }
);
