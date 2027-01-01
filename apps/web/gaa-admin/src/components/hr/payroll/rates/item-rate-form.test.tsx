import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { reportError } from "@/lib/report-error";
import { ItemRateForm } from "./item-rate-form";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const BASE = "http://localhost";
const RATES = `${BASE}/api/v1/hr/payroll/rates`;
const SECURITY = "https://auth.example/security";

let sent: unknown[] = [];
const server = setupServer();
beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  server.resetHandlers(
    http.post(RATES, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({}, { status: 201 });
    })
  );
  sent = [];
  refresh.mockClear();
  vi.mocked(reportError).mockClear();
});
afterAll(() => server.close());

function show() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ItemRateForm
        items={[{ id: "i1", name: "Night duty", rule_state: "PROVISIONAL" }]}
        securityUrl={SECURITY}
      />
    </QueryClientProvider>
  );
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function save() {
  fireEvent.click(screen.getByRole("button", { name: "Save rate" }));
}

function chooseItemAndDate() {
  type("Pay item", "i1");
  type("Starts on", "2026-04-01");
}

describe("ItemRateForm refusals", () => {
  it("needs a pay item", () => {
    show();
    save();
    expect(screen.getByRole("alert").textContent).toBe("Choose the pay item.");
  });

  it("needs a start date", () => {
    show();
    type("Pay item", "i1");
    save();
    expect(screen.getByRole("alert").textContent).toBe(
      "Choose the date this rate starts."
    );
  });

  it.each(["", "0", "-1", "one and a half"])(
    "refuses the multiple %j",
    (value) => {
      show();
      chooseItemAndDate();
      type("Multiple (for example 1.5)", value);
      save();
      expect(screen.getByRole("alert").textContent).toContain(
        "Enter the multiple of the hourly rate"
      );
      expect(sent).toEqual([]);
    }
  );

  it.each(["", "12.345", "-5", "ten"])(
    "refuses the fixed amount %j",
    (value) => {
      show();
      chooseItemAndDate();
      type("How it is paid", "FIXED_AMOUNT");
      type("Fixed amount (XCD)", value);
      save();
      expect(screen.getByRole("alert").textContent).toBe(
        "Enter the fixed amount in XCD."
      );
      expect(sent).toEqual([]);
    }
  );
});

describe("ItemRateForm saving", () => {
  it("sends a multiplier rate without any amount or guarantee", async () => {
    show();
    chooseItemAndDate();
    type("Multiple (for example 1.5)", " 1.5 ");
    save();
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent).toEqual([
      {
        pay_item_id: "i1",
        rate_kind: "HOURLY_MULTIPLIER",
        multiplier: "1.5",
        guaranteed_hours: null,
        guaranteed_multiplier: null,
        effective_from: "2026-04-01",
        effective_to: null,
        source_reference: null,
      },
    ]);
  });

  it("sends a fixed amount in cents with its guarantee", async () => {
    show();
    chooseItemAndDate();
    type("How it is paid", "FIXED_AMOUNT");
    type("Fixed amount (XCD)", "EC$1,234.50");
    type("Guaranteed hours (optional)", "4");
    type("Multiple for those hours (optional)", "2");
    type("Ends on (optional)", "2026-12-31");
    type("Source reference (optional)", " Circular 1 ");
    save();
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(sent[0]).toMatchObject({
      amount_minor: 123_450,
      guaranteed_hours: "4",
      guaranteed_multiplier: "2",
      effective_to: "2026-12-31",
      source_reference: "Circular 1",
    });
  });

  it("links to account security when two-step verification is needed", async () => {
    server.use(
      http.post(RATES, () =>
        HttpResponse.json(
          {
            detail: "Sign in again with your authenticator or recovery code",
          },
          { status: 403 }
        )
      )
    );
    show();
    chooseItemAndDate();
    type("Multiple (for example 1.5)", "2");
    save();
    const link = await screen.findByRole("link", {
      name: "Open account security",
    });
    expect(link.getAttribute("href")).toBe(SECURITY);
    expect(refresh).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });

  it("asks for a new code beside the form, and keeps what was typed", async () => {
    server.use(
      http.post(RATES, () =>
        HttpResponse.json(
          { code: "step_up_required", detail: "Enter a current code" },
          { status: 403 }
        )
      )
    );
    show();
    chooseItemAndDate();
    type("Multiple (for example 1.5)", "2");
    save();
    const code = await screen.findByLabelText("Authenticator code");
    // Leaving for a passkey would drop what was typed.
    expect(screen.queryByText("Use your passkey")).toBeNull();
    expect(code.closest("form")?.parentElement?.closest("form")).toBeNull();
    expect(screen.getByLabelText("Multiple (for example 1.5)")).toHaveProperty(
      "value",
      "2"
    );
  });

  it("reports only an unexpected failure, with a plain message", async () => {
    server.use(
      http.post(RATES, () =>
        HttpResponse.json({ detail: "trace" }, { status: 500 })
      )
    );
    show();
    chooseItemAndDate();
    type("Multiple (for example 1.5)", "2");
    save();
    expect(
      await screen.findByText("Something went wrong. Try again.")
    ).toBeTruthy();
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-payroll-item-rate"
    );
  });
});
