import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TEST_HOURS } from "@/lib/shift/shift-fixtures";

const mocks = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("@barrelsgd/auth", () => ({
  useSessionUser: () => ({
    email: "ann@example.test",
    full_name: "Ann",
    id: "account-ann",
  }),
}));
vi.mock("./actions", () => ({ saveDuties: mocks.save }));

import { DutiesForm, DutiesTable } from "./duties-form";

const OUTSIDE = /morning shift works from 05:45 to 14:00/u;
const UNCHECKED = /nothing checks that a time falls in its shift/u;
const LATE = /Morning shift, 1 June to 30 November, late after 15 min/u;
const MARKED = /^Not saved\. Look at/u;
const DUTY = {
  grace_minutes: 15,
  kind: "morning" as const,
  season_from: null,
  season_to: null,
  shift: "morning" as const,
  time: "07:00",
};
const form = () => render(<DutiesForm hours={TEST_HOURS} saved={[DUTY]} />);
const time = (value: string) =>
  fireEvent.change(screen.getByLabelText("Due at"), { target: { value } });
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  mocks.save.mockReset().mockResolvedValue({ ok: true });
});
afterEach(cleanup);

it("saves the changed list, without what is only of the page", async () => {
  form();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled
  ).toBe(true);
  time("08:00");
  press("Save");
  await waitFor(() => expect(screen.getByText("Saved.")).toBeTruthy());
  const saved = [{ ...DUTY, time: "08:00" }];
  expect(mocks.save).toHaveBeenCalledWith("account-ann", saved, [DUTY]);
  // The next change starts from what was saved now.
  time("09:00");
  press("Save");
  await waitFor(() =>
    expect(mocks.save).toHaveBeenLastCalledWith(
      "account-ann",
      [{ ...DUTY, time: "09:00" }],
      saved
    )
  );
});

it("does not save a time outside the shift, which would count for the next day", () => {
  form();
  time("15:00");
  expect(screen.getByText(OUTSIDE)).toBeTruthy();
  press("Save");
  expect(mocks.save).not.toHaveBeenCalled();
});

it("says that nothing checks the times while the roster has no shift hours", async () => {
  render(<DutiesForm hours={null} saved={[DUTY]} />);
  expect(screen.getByText(UNCHECKED)).toBeTruthy();
  time("15:00");
  press("Save");
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
});

it("adds and removes a forecast, and says when it was not saved", async () => {
  mocks.save.mockResolvedValue({ error: "Not saved." });
  form();
  press("Add a forecast");
  expect(screen.getAllByLabelText("Due at")).toHaveLength(2);
  press("Remove Morning Forecast at 07:00");
  time("08:00");
  press("Save");
  await waitFor(() => expect(screen.getByText("Not saved.")).toBeTruthy());
  expect(mocks.save.mock.calls[0]?.[1]).toMatchObject([
    { kind: "outlook", time: "08:00" },
  ]);
});

it("goes back to the usual list only when it was changed", async () => {
  render(<DutiesForm hours={TEST_HOURS} saved={null} />);
  expect(
    screen.queryByRole("button", { name: "Go back to the usual list" })
  ).toBeNull();
  cleanup();
  form();
  press("Go back to the usual list");
  // It takes the place of the saved list for everybody, so it asks first.
  expect(screen.getByRole("alert").textContent).toContain("for everybody");
  press("No, keep this list");
  expect(screen.queryByRole("alert")).toBeNull();
  press("Go back to the usual list");
  expect(mocks.save).not.toHaveBeenCalled();
  press("Yes, use the usual list");
  expect(mocks.save).toHaveBeenCalledWith("account-ann", null, [DUTY]);
  await waitFor(() => expect(screen.getByText("Saved.")).toBeTruthy());
  expect(screen.getAllByLabelText("Due at")).toHaveLength(8);
});

it("lets the browser ask before a changed list is lost, until it is saved", async () => {
  form();
  const asks = () =>
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(asks()).toBe(false);
  fireEvent.change(screen.getByLabelText("Late after (minutes)"), {
    target: { value: "25" },
  });
  expect(asks()).toBe(true);
  expect(document.querySelector("[data-unsent]")).not.toBeNull();
  press("Save");
  await waitFor(() => expect(screen.getByText("Saved.")).toBeTruthy());
  // The hook drops its listener in an effect, which can run after the text.
  await waitFor(() => expect(asks()).toBe(false));
});

it("tells the others what each shift owes", () => {
  render(
    <DutiesTable
      duties={[{ ...DUTY, season_from: "06-01", season_to: "11-30" }]}
    />
  );
  expect(screen.getByText(LATE)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("takes no change while it saves, and an empty number is not zero", async () => {
  let done: (saved: { ok: true }) => void = () => undefined;
  mocks.save.mockReturnValue(
    new Promise((resolve) => {
      done = resolve;
    })
  );
  form();
  const late = screen.getByLabelText<HTMLInputElement>("Late after (minutes)");
  fireEvent.change(late, { target: { value: "" } });
  expect(late.value).toBe("");
  press("Save");
  expect(mocks.save).not.toHaveBeenCalled();
  fireEvent.change(late, { target: { value: "20" } });
  press("Save");
  await waitFor(() => expect(late.matches(":disabled")).toBe(true));
  done({ ok: true });
  await waitFor(() => expect(screen.getByText("Saved.")).toBeTruthy());
});

it.each([
  [
    "a second morning forecast",
    [DUTY, { ...DUTY, time: "08:00" }],
    /more than once/u,
  ],
  [
    "outlooks that are too close, also over midnight",
    [
      {
        ...DUTY,
        kind: "outlook" as const,
        shift: "night" as const,
        time: "23:00",
      },
      {
        ...DUTY,
        kind: "outlook" as const,
        shift: "night" as const,
        time: "03:00",
      },
    ],
    /at least six hours apart/u,
  ],
  [
    "30 February",
    [{ ...DUTY, season_from: "02-01", season_to: "02-30" }],
    /This day does not exist/u,
  ],
])(
  "says at the row itself what is wrong with %s, and saves nothing",
  (_, duties, text) => {
    render(<DutiesForm hours={TEST_HOURS} saved={duties} />);
    fireEvent.change(
      screen.getAllByLabelText("Late after (minutes)")[0] as HTMLElement,
      {
        target: { value: "20" },
      }
    );
    const [said] = screen.getAllByText(text);
    press("Save");
    expect(mocks.save).not.toHaveBeenCalled();
    expect(screen.getByText(MARKED)).toBeTruthy();
    const wrong = document.activeElement;
    expect(wrong?.getAttribute("aria-invalid")).toBe("true");
    expect(wrong?.getAttribute("aria-describedby")).toContain(said?.id);
  }
);

it("takes outlooks six hours apart and 29 February", async () => {
  render(
    <DutiesForm
      hours={TEST_HOURS}
      saved={[
        { ...DUTY, kind: "outlook", time: "07:00" },
        {
          ...DUTY,
          kind: "outlook",
          season_from: "02-01",
          season_to: "02-29",
          time: "13:00",
        },
      ]}
    />
  );
  fireEvent.change(
    screen.getAllByLabelText("Late after (minutes)")[0] as HTMLElement,
    {
      target: { value: "20" },
    }
  );
  press("Save");
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
});
