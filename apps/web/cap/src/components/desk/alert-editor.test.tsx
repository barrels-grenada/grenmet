import type { CapAlertCreate, CapAlertUpdate } from "@barrelsgd/api-client";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GmsCatalogueProvider } from "@/components/desk/gms-catalogue";
import { gmsCatalogueFixture } from "@/test/cap-gms-catalogue.fixture";
import { deskAlert, deskInfo } from "@/test/desk-alert.fixture";
import { renderWithGmsCatalogue as render } from "@/test/with-gms-catalogue";

const router = { push: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("react-map-gl/maplibre", () => ({
  AttributionControl: () => null,
  Layer: () => null,
  Map: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="cap-map">{children}</div>
  ),
  NavigationControl: () => null,
  ScaleControl: () => null,
  Source: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

const api = vi.hoisted(() => ({
  capCreateAlert: vi.fn(),
  capUpdateAlert: vi.fn(),
  wxproductsListPublicProducts: vi.fn(),
}));
vi.mock("@barrelsgd/api-client", () => api);

import { AlertEditor } from "./alert-editor";

const EXPIRES = /^Expires/u;
const PATTERN_1 = /Headline/u;
const PATTERN_2 = /^Description/u;
const PATTERN_3 = /^Status/u;
const PATTERN_4 = /Saving a change sends it back to Draft/u;
const PATTERN_5 = /replaces urn:original when published/u;
const NOTE_IS_PUBLIC = /people outside the service can read it/u;
const PATTERN_6 = /no longer in a state that allows this/u;
const CANNOT_BE_PUBLISHED =
  /cannot be published: a new warning cannot refer to an earlier one, and it refers to urn:original.*Duplicate as draft/u;
const KEPT_AS_WRITTEN = /refers to urn:original\. The reference is kept/u;
const MISSING_LEVEL = /This warning has no/u;
const STILL_ALL_CLEAR = /Is it still one\?/u;
const YES_ALL_CLEAR = /^Yes\. It warns of nothing/u;
const NO_IT_WARNS = /^No, it warns/u;
const ANSWER_FIRST = /Say whether this text is still an All Clear/u;
const ASKED_AGAIN = /so answer again/u;
const LATER_ALL_CLEAR =
  /Marked as an All Clear, and saved as one: “Over in the south”/u;

function clickSave() {
  const [button] = screen.getAllByRole("button", { name: "Save draft" });
  if (!button) throw new Error("No Save draft button");
  fireEvent.click(button);
}

function firstCall<T>(calls: unknown[][]): [T] {
  const call = calls.at(0);
  if (!call) throw new Error("The API was not called");
  return call as [T];
}

const CATALOGS = {
  languages: ["en"],
  message_types: ["Alert", "Update", "Cancel"],
  scopes: ["Public", "Restricted", "Private"],
  statuses: ["Actual", "Exercise", "System", "Test", "Draft"],
} as never;

function ok<T>(value: T) {
  return { unwrap: () => Promise.resolve(value) };
}

/** The documented request-validation 422: a fixed detail and the errors list. */
function refusedValidation(errors: unknown[]) {
  const error = Object.assign(new Error("failed"), {
    data: { detail: "Validation error", errors },
    name: "ResponseError",
    status: 422,
  });
  return { unwrap: () => Promise.reject(error) };
}

function refused(status: number, detail: unknown) {
  const error = Object.assign(new Error("failed"), {
    data: { detail },
    name: "ResponseError",
    status,
  });
  return { unwrap: () => Promise.reject(error) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe.each(["Europe/London", "Pacific/Auckland"])(
  "the times on a computer that is set to %s",
  (zone) => {
    // July: in December a clock in London shows the same as the server.
    const saved = deskAlert({
      info: [
        deskInfo({
          effective: "2026-07-01T18:00:00Z",
          expires: "2026-07-01T22:00:00Z",
          onset: "2026-07-01T19:30:00Z",
        }),
      ],
    });
    const container = document.createElement("div");
    afterEach(() => {
      vi.unstubAllEnvs();
      container.remove();
    });

    it("are Grenada times, and each field says so", async () => {
      vi.stubEnv("TZ", zone);
      api.capUpdateAlert.mockReturnValue(ok(saved));
      render(<AlertEditor alert={saved} catalogs={CATALOGS} mode="edit" />);
      expect(screen.getByLabelText("Effective (Grenada time)")).toHaveValue(
        "2026-07-01T14:00"
      );
      expect(screen.getByLabelText("Onset (Grenada time)")).toHaveValue(
        "2026-07-01T15:30"
      );
      const expires = screen.getByLabelText("Expires (Grenada time)*");
      expect(expires).toHaveValue("2026-07-01T18:00");
      fireEvent.change(expires, { target: { value: "2026-07-01T20:00" } });
      clickSave();
      await waitFor(() => expect(api.capUpdateAlert).toHaveBeenCalled());
      const [{ body }] = firstCall<{ body: CapAlertUpdate }>(
        api.capUpdateAlert.mock.calls
      );
      expect(body.info?.[0]).toMatchObject({
        effective: "2026-07-01T18:00:00.000Z",
        expires: "2026-07-02T00:00:00.000Z",
        onset: "2026-07-01T19:30:00.000Z",
      });
    });

    it("are the same in the page from the server, which runs in UTC", async () => {
      const page = (
        <GmsCatalogueProvider catalogue={gmsCatalogueFixture}>
          <AlertEditor alert={saved} catalogs={CATALOGS} mode="edit" />
        </GmsCatalogueProvider>
      );
      vi.stubEnv("TZ", "UTC");
      container.innerHTML = renderToString(page);
      document.body.append(container);
      vi.stubEnv("TZ", zone);
      const onRecoverableError = vi.fn();
      const root = await act(async () =>
        hydrateRoot(container, page, { onRecoverableError })
      );
      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(container).toHaveTextContent("2026-07-01T18:00");
      act(() => root.unmount());
    });
  }
);

describe("creating a warning", () => {
  it("says what is missing instead of saving", () => {
    render(<AlertEditor catalogs={CATALOGS} mode="create" />);
    expect(screen.queryByText(MISSING_LEVEL)).not.toBeInTheDocument();
    clickSave();
    expect(
      screen.getByText("Headline, event, and description are required.")
    ).toBeVisible();
    expect(api.capCreateAlert).not.toHaveBeenCalled();
  });

  it("saves an Alert with the GMS level and opens it", async () => {
    api.capCreateAlert.mockReturnValue(ok(deskAlert()));
    render(<AlertEditor catalogs={CATALOGS} mode="create" />);
    fireEvent.change(screen.getByLabelText(PATTERN_1), {
      target: { value: "Heavy Rainfall Watch for Grenada" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Event" }), {
      target: { value: "Heavy Rainfall Watch" },
    });
    fireEvent.change(screen.getByLabelText(PATTERN_2), {
      target: { value: "Heavy rain is expected." },
    });
    fireEvent.click(screen.getByRole("radio", { name: "Watch" }));
    fireEvent.click(screen.getByRole("radio", { name: "Yellow" }));
    fireEvent.click(screen.getByRole("button", { name: "St. Andrew" }));
    clickSave();

    await waitFor(() => expect(api.capCreateAlert).toHaveBeenCalled());
    const [{ body }] = firstCall<{ body: CapAlertCreate }>(
      api.capCreateAlert.mock.calls
    );
    expect(body.msg_type).toBe("Alert");
    expect(body.status).toBe("Actual");
    expect(body.info?.[0]?.severity).toBe("Moderate");
    expect(body.info?.[0]?.parameters).toEqual(
      expect.arrayContaining([
        { value: "Watch", value_name: "GMS:product" },
        expect.objectContaining({ value_name: "awareness_level" }),
      ])
    );
    expect(body.info?.[0]?.areas?.[0]?.geocodes).toEqual([
      { value: "GD-01", value_name: "ISO3166-2:GD" },
    ]);
    expect(router.push).toHaveBeenCalledWith(`/desk/alerts/${deskAlert().id}`);
  });

  it("says that the note goes out with the warning", () => {
    render(<AlertEditor catalogs={CATALOGS} mode="create" />);
    expect(
      screen.getByRole("textbox", { name: "Public note (optional)" })
    ).toHaveAccessibleDescription(NOTE_IS_PUBLIC);
  });

  it("warns that a non-Actual status is not a live warning", () => {
    render(<AlertEditor catalogs={CATALOGS} mode="create" />);
    fireEvent.change(screen.getByLabelText(PATTERN_3), {
      target: { value: "Exercise" },
    });
    expect(
      screen.getByText("Status: Exercise. This is not a live warning")
    ).toBeVisible();
  });

  it.each([
    ["Exercise", "The public site labels this message as a drill"],
    ["Test", "The public site labels this message as a drill"],
    ["Draft", "No public page shows it."],
    ["System", "No public page shows it."],
  ])("says where a warning with status %s is seen", (status, words) => {
    render(<AlertEditor catalogs={CATALOGS} mode="create" />);
    fireEvent.change(screen.getByLabelText(PATTERN_3), {
      target: { value: status },
    });
    const notice = screen.getByText(
      `Status: ${status}. This is not a live warning`
    ).parentElement;
    expect(notice).toHaveTextContent(words);
    expect(notice).toHaveTextContent(
      "Set the status to Actual before issuing a real warning."
    );
  });

  it("is not ready without an expiry time, as after copying", () => {
    render(
      <AlertEditor
        alert={deskAlert({
          info: [deskInfo({ effective: null, expires: null })],
        })}
        catalogs={CATALOGS}
        mode="edit"
      />
    );
    const line = () => screen.getByText("Expiry time set").closest("li");
    expect(line()?.querySelector("svg")).toBeNull();
    fireEvent.change(screen.getByLabelText(EXPIRES), {
      target: { value: "2099-10-18T12:00" },
    });
    expect(line()?.querySelector("svg")).not.toBeNull();
  });

  it("names the chosen status in the ready-to-submit list", () => {
    render(<AlertEditor catalogs={CATALOGS} mode="create" />);
    expect(screen.getByText("Status is Actual: a real warning")).toBeVisible();
    fireEvent.change(screen.getByLabelText(PATTERN_3), {
      target: { value: "Exercise" },
    });
    expect(
      screen.getByText("Status is Exercise: practice, not a real warning")
    ).toBeVisible();
  });
});

describe("editing a saved draft", () => {
  it("explains the missing choices at the field that needs them", () => {
    const alert = deskAlert({ info: [deskInfo({ parameters: [] })] });
    render(<AlertEditor alert={alert} catalogs={CATALOGS} mode="edit" />);
    expect(
      screen.getByRole("group", { name: "Product *" })
    ).toHaveAccessibleDescription(
      "This warning has no product or colour yet. Choose them before you save."
    );

    fireEvent.click(screen.getByRole("radio", { name: "Warning" }));
    expect(
      screen.getByRole("group", { name: "Colour *" })
    ).toHaveAccessibleDescription(
      "This warning has no colour yet. Choose it before you save."
    );
    fireEvent.click(screen.getByRole("radio", { name: "Orange" }));
    expect(screen.queryByText(MISSING_LEVEL)).not.toBeInTheDocument();
  });

  it.each([
    ["product", { value: "3; orange; Severe", value_name: "awareness_level" }],
    ["colour", { value: "Watch", value_name: "GMS:product" }],
  ] as const)("names only the missing %s", (missing, saved) => {
    const alert = deskAlert({ info: [deskInfo({ parameters: [saved] })] });
    render(<AlertEditor alert={alert} catalogs={CATALOGS} mode="edit" />);
    expect(
      screen.getByText(
        `This warning has no ${missing} yet. Choose it before you save.`
      )
    ).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: "Outlook" }));
    expect(screen.queryByText(MISSING_LEVEL)).not.toBeInTheDocument();
  });

  it("opens and saves a copied Exercise with the same product, colour and polygon", async () => {
    const area = {
      area_desc: "Grenada",
      kind: "POLYGON" as const,
      polygons: [
        [
          [-61.8, 12.0],
          [-61.7, 12.2],
          [-61.6, 12.1],
          [-61.8, 12.0],
        ],
      ],
    };
    const info = deskInfo({
      areas: [{ ...area, id: "a1", sequence: 0 }],
      headline: "E2E exercise",
      parameters: [
        { value: "Warning", value_name: "GMS:product" },
        { value: "3; orange; Severe", value_name: "awareness_level" },
      ],
    });
    const copy = deskAlert({ info: [info], status: "Exercise" });
    api.capUpdateAlert.mockReturnValue(ok(copy));
    render(<AlertEditor alert={copy} catalogs={CATALOGS} mode="edit" />);
    expect(screen.getByRole("radio", { name: "Warning" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Orange" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Polygon" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByText("4 points")).toBeInTheDocument();
    expect(screen.getByLabelText("Area in words")).toHaveValue(area.area_desc);
    expect(screen.queryByText(MISSING_LEVEL)).not.toBeInTheDocument();
    clickSave();

    await waitFor(() => expect(api.capUpdateAlert).toHaveBeenCalled());
    const [{ body }] = firstCall<{ body: CapAlertUpdate }>(
      api.capUpdateAlert.mock.calls
    );
    expect(body.status).toBe("Exercise");
    expect(body.info?.[0]?.parameters).toEqual(info.parameters);
    expect(body.info?.[0]?.severity).toBe("Severe");
    expect(body.info?.[0]?.areas).toEqual([area]);
  });

  it("sends a PATCH with the edited content, keeping the saved level and areas", async () => {
    const alert = deskAlert();
    api.capUpdateAlert.mockReturnValue(ok(alert));
    render(<AlertEditor alert={alert} catalogs={CATALOGS} mode="edit" />);
    expect(screen.getByRole("heading", { name: "Edit draft" })).toBeVisible();
    const headline = screen.getByLabelText(PATTERN_1);
    expect(headline).toHaveValue("Heavy Rainfall Warning");
    fireEvent.change(headline, {
      target: { value: "Heavy Rainfall Warning (corrected)" },
    });
    clickSave();

    await waitFor(() => expect(api.capUpdateAlert).toHaveBeenCalled());
    const [{ body, path }] = firstCall<{
      body: CapAlertUpdate;
      path: { alert_id: string };
    }>(api.capUpdateAlert.mock.calls);
    expect(path).toEqual({ alert_id: alert.id });
    expect(body).not.toHaveProperty("msg_type");
    expect(body).not.toHaveProperty("references");
    expect(body.info?.[0]?.headline).toBe("Heavy Rainfall Warning (corrected)");
    expect(body.info?.[0]?.severity).toBe("Severe");
    expect(body.info?.[0]?.areas?.[0]?.geocodes).toEqual([
      { value: "GD-01", value_name: "ISO3166-2:GD" },
    ]);
    expect(api.capCreateAlert).not.toHaveBeenCalled();
    expect(router.push).toHaveBeenCalledWith(`/desk/alerts/${alert.id}`);
  });

  describe("a text with the All Clear mark", () => {
    const edit = () => {
      const alert = deskAlert({
        info: [deskInfo({ response_types: ["AllClear", "Prepare"] })],
      });
      api.capUpdateAlert.mockReturnValue(ok(alert));
      render(<AlertEditor alert={alert} catalogs={CATALOGS} mode="edit" />);
      const group = screen.getByRole("group", { name: STILL_ALL_CLEAR });
      const answer = (name: RegExp) =>
        within(group).getByRole("radio", { name });
      return answer;
    };
    const sent = async () => {
      await waitFor(() => expect(api.capUpdateAlert).toHaveBeenCalled());
      const [{ body }] = firstCall<{ body: CapAlertUpdate }>(
        api.capUpdateAlert.mock.calls
      );
      return body.info?.[0]?.response_types;
    };

    it("shows the mark, chooses nothing and is not saved before an answer", () => {
      const answer = edit();
      expect(answer(YES_ALL_CLEAR)).not.toBeChecked();
      expect(answer(NO_IT_WARNS)).not.toBeChecked();
      clickSave();
      expect(screen.getByText(ANSWER_FIRST)).toBeVisible();
      expect(api.capUpdateAlert).not.toHaveBeenCalled();
    });

    it("keeps the mark after a yes, and the preview names no colour", async () => {
      const answer = edit();
      expect(screen.queryByText("ALL CLEAR")).toBeNull();
      fireEvent.click(answer(YES_ALL_CLEAR));
      expect(screen.getByText("ALL CLEAR")).toBeVisible();
      clickSave();
      expect(await sent()).toEqual(["AllClear", "Prepare"]);
    });

    it("takes the mark off after a no", async () => {
      const answer = edit();
      fireEvent.click(answer(NO_IT_WARNS));
      expect(screen.queryByText("ALL CLEAR")).toBeNull();
      clickSave();
      expect(await sent()).toEqual(["Prepare"]);
    });

    it("asks again when the level changes after a yes, not after a no", () => {
      const answer = edit();
      fireEvent.click(answer(YES_ALL_CLEAR));
      fireEvent.click(screen.getByRole("radio", { name: "Red" }));
      expect(answer(YES_ALL_CLEAR)).not.toBeChecked();
      fireEvent.click(answer(NO_IT_WARNS));
      fireEvent.click(screen.getByRole("radio", { name: "Orange" }));
      expect(answer(NO_IT_WARNS)).toBeChecked();
    });

    it("asks again, aloud, when the words are rewritten after a yes", async () => {
      const answer = edit();
      fireEvent.click(answer(YES_ALL_CLEAR));
      expect(screen.queryByText(ASKED_AGAIN)).toBeNull();
      fireEvent.change(screen.getByLabelText(PATTERN_1), {
        target: { value: "Flood over the south" },
      });

      expect(answer(YES_ALL_CLEAR)).not.toBeChecked();
      expect(
        screen.getByText(ASKED_AGAIN).closest('[aria-live="polite"]')
      ).not.toBeNull();
      clickSave();
      expect(screen.getByText(ANSWER_FIRST)).toBeVisible();
      expect(api.capUpdateAlert).not.toHaveBeenCalled();

      fireEvent.click(answer(NO_IT_WARNS));
      expect(screen.queryByText(ASKED_AGAIN)).toBeNull();
      clickSave();
      expect(await sent()).toEqual(["Prepare"]);
    });

    it("keeps what was typed before the answer", async () => {
      const answer = edit();
      fireEvent.change(screen.getByLabelText(PATTERN_1), {
        target: { value: "Flood over the south" },
      });
      expect(screen.queryByText(ASKED_AGAIN)).toBeNull();
      fireEvent.click(answer(YES_ALL_CLEAR));
      clickSave();

      expect(await sent()).toEqual(["AllClear", "Prepare"]);
      const [{ body }] = firstCall<{ body: CapAlertUpdate }>(
        api.capUpdateAlert.mock.calls
      );
      expect(body.info?.[0]?.headline).toBe("Flood over the south");
    });

    it("names a later part that has it, and asks nothing about the first", () => {
      const later = deskInfo({
        headline: "Over in the south",
        id: "i2",
        response_types: ["AllClear"],
      });
      render(
        <AlertEditor
          alert={deskAlert({ info: [deskInfo(), later] })}
          catalogs={CATALOGS}
          mode="edit"
        />
      );
      expect(screen.getByText(LATER_ALL_CLEAR)).toBeVisible();
      expect(screen.queryByRole("group", { name: STILL_ALL_CLEAR })).toBeNull();
    });
  });

  it("says when Advisory was removed from the blocks it does not edit", () => {
    const alert = deskAlert({
      info: [
        deskInfo(),
        deskInfo({
          id: "i2",
          language: "fr",
          parameters: [{ value: "Advisory", value_name: "GMS:product" }],
        }),
      ],
    });
    render(<AlertEditor alert={alert} catalogs={CATALOGS} mode="edit" />);
    expect(
      screen.getByText(
        "This alert has 2 information blocks. The desk edits the first. Saving removes Advisory from the other blocks and keeps the rest unchanged."
      )
    ).toBeVisible();
  });

  it("explains a retired Advisory separately from a missing product", () => {
    const alert = deskAlert({
      info: [
        deskInfo({
          parameters: [{ value: "Advisory", value_name: "GMS:product" }],
        }),
      ],
    });
    render(<AlertEditor alert={alert} catalogs={CATALOGS} mode="edit" />);
    expect(screen.queryByText(MISSING_LEVEL)).not.toBeInTheDocument();
    expect(
      screen.getByText("This draft had Advisory, which is no longer offered.")
    ).toBeVisible();
  });

  it("says why no product is chosen on an imported Advisory draft", () => {
    const alert = deskAlert({
      import_source: "partner-feed",
      info: [
        deskInfo({
          parameters: [{ value: "Advisory", value_name: "GMS:product" }],
        }),
      ],
    });
    render(<AlertEditor alert={alert} catalogs={CATALOGS} mode="edit" />);
    expect(screen.queryByText(MISSING_LEVEL)).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "Imported with Advisory. It keeps that unless you choose another product."
      )
    ).toBeVisible();
  });

  it("warns that saving an approved alert sends it back to Draft", () => {
    render(
      <AlertEditor
        alert={deskAlert({ lifecycle_state: "APPROVED" })}
        catalogs={CATALOGS}
        mode="edit"
      />
    );
    expect(screen.getByText(PATTERN_4)).toBeVisible();
  });

  it("names the Update's reference and keeps it", () => {
    render(
      <AlertEditor
        alert={deskAlert({
          msg_type: "Update",
          references: [
            {
              id: "r1",
              identifier: "urn:original",
              sender: "meteorology@gaa.gd",
              sent: "2026-10-31T10:00:00Z",
            },
          ] as never,
        })}
        catalogs={CATALOGS}
        mode="edit"
      />
    );
    expect(screen.getByText(PATTERN_5)).toBeVisible();
  });

  it.each([
    [null, CANNOT_BE_PUBLISHED],
    ["feed", KEPT_AS_WRITTEN],
  ])(
    "says what a reference means for an Alert (imported: %s)",
    (source, text) => {
      render(
        <AlertEditor
          alert={deskAlert({
            import_source: source,
            msg_type: "Alert",
            references: [
              {
                id: "r1",
                identifier: "urn:original",
                sender: "meteorology@gaa.gd",
                sent: "2026-10-31T10:00:00Z",
              },
            ] as never,
          })}
          catalogs={CATALOGS}
          mode="edit"
        />
      );
      expect(screen.getByText(text)).toBeVisible();
      expect(screen.queryByText(PATTERN_5)).toBeNull();
    }
  );

  it("lists each field the API refused with 422", async () => {
    api.capUpdateAlert.mockReturnValue(
      refusedValidation([
        {
          loc: ["body", "info", 0, "web"],
          msg: "Value error, web must be a single address",
          type: "value_error",
        },
      ])
    );
    render(<AlertEditor alert={deskAlert()} catalogs={CATALOGS} mode="edit" />);
    clickSave();
    expect(
      await screen.findByText("Some values could not be saved.")
    ).toBeVisible();
    expect(
      screen.getByText(
        "info › 0 › web: Value error, web must be a single address"
      )
    ).toBeVisible();
  });

  it("explains a 409 when the draft was published meanwhile", async () => {
    api.capUpdateAlert.mockReturnValue(
      refused(
        409,
        "Only draft, submitted, or approved CAP alerts can be edited."
      )
    );
    render(<AlertEditor alert={deskAlert()} catalogs={CATALOGS} mode="edit" />);
    clickSave();
    expect(await screen.findByText(PATTERN_6)).toBeVisible();
  });
});
