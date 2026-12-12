import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  download: vi.fn(),
  report: vi.fn(),
}));

vi.mock("@barrelsgd/api-client", () => ({
  useAuthGetEffectiveAccess: () => mocks.access(),
}));
vi.mock("@/components/document/pdf-preview", () => ({
  downloadBlob: mocks.download,
}));
vi.mock("@/lib/report-error", () => ({ reportError: mocks.report }));

import { DataExport } from "./data-export";

const DOWNLOAD = { name: "Download" };
const FIRST = /First date/u;
const PREPARING = /Preparing/u;
const LAST = /Last date/u;

function grant(keys: string[], isSuperuser = false) {
  mocks.access.mockReturnValue({
    data: { is_superuser: isSuperuser, all_scope_permission_keys: keys },
  });
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  mocks.download.mockReset();
  mocks.report.mockReset();
  fetchMock.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("visibility by permission", () => {
  it("shows the products export to a holder of the products key", () => {
    grant(["wxproducts.products.export"]);
    render(<DataExport kind="products" />);
    expect(screen.getByRole("button", DOWNLOAD)).toBeInTheDocument();
  });

  it("hides it without the key, or with only the other export's key", () => {
    grant(["eregister.observations.export"]);
    const { container } = render(<DataExport kind="products" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("hides the register export without its key and while access loads", () => {
    grant(["wxproducts.products.export"]);
    const first = render(<DataExport kind="register" />);
    expect(first.container).toBeEmptyDOMElement();
    mocks.access.mockReturnValue({ data: undefined });
    const second = render(<DataExport kind="register" />);
    expect(second.container).toBeEmptyDOMElement();
  });

  it("hides it for a department-scoped grant only", () => {
    mocks.access.mockReturnValue({
      data: {
        is_superuser: false,
        all_scope_permission_keys: [],
        permission_keys: ["wxproducts.products.export"],
      },
    });
    const { container } = render(<DataExport kind="products" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows both to a superuser", () => {
    grant([], true);
    render(
      <>
        <DataExport kind="products" />
        <DataExport kind="register" />
      </>
    );
    expect(screen.getAllByRole("button", DOWNLOAD)).toHaveLength(2);
  });
});

describe("downloading", () => {
  beforeEach(() => grant(["eregister.observations.export"]));

  it("requests the proxied route and saves the file", async () => {
    const blob = new Blob(["a,b\n"], { type: "text/csv" });
    fetchMock.mockResolvedValue(new Response(blob, { status: 200 }));
    render(<DataExport kind="register" />);
    fireEvent.change(screen.getByLabelText(FIRST), {
      target: { value: "2026-12-01" },
    });
    fireEvent.change(screen.getByLabelText(LAST), {
      target: { value: "2026-12-03" },
    });
    fireEvent.change(screen.getByLabelText("Format"), {
      target: { value: "json" },
    });
    fireEvent.click(screen.getByRole("button", DOWNLOAD));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(
      "/api/v1/eregister/export?start=2026-12-01T00%3A00%3A00.000Z&end=2026-12-04T00%3A00%3A00.000Z&format=json"
    );
    expect(init).toMatchObject({ credentials: "same-origin" });
    expect(mocks.download.mock.calls[0]?.[1]).toBe(
      "wx-register-2026-12-01-to-2026-12-03.json"
    );
  });

  it("shows a message and saves nothing when the server refuses", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 403 }));
    render(<DataExport kind="register" />);
    fireEvent.click(screen.getByRole("button", DOWNLOAD));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You do not have permission to export this data."
    );
    expect(mocks.download).not.toHaveBeenCalled();
    expect(screen.getByRole("button", DOWNLOAD)).toBeEnabled();
    expect(screen.getByLabelText(FIRST)).toHaveAccessibleDescription(
      "You do not have permission to export this data."
    );
  });

  it("marks the button busy while the file is prepared", async () => {
    let finish: (value: Response) => void = () => undefined;
    fetchMock.mockReturnValue(
      new Promise<Response>((resolve) => {
        finish = resolve;
      })
    );
    render(<DataExport kind="register" />);
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(
      await screen.findByRole("button", { name: PREPARING })
    ).toHaveAttribute("aria-busy", "true");
    finish(new Response("x", { status: 200 }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalled());
  });

  it("reports a network failure and lets the user retry", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));
    render(<DataExport kind="register" />);
    fireEvent.click(screen.getByRole("button", DOWNLOAD));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not be made"
    );
    expect(mocks.report).toHaveBeenCalledTimes(1);
  });

  it("refuses a range over 366 days without calling the server", () => {
    render(<DataExport kind="register" />);
    fireEvent.change(screen.getByLabelText(FIRST), {
      target: { value: "2024-01-01" },
    });
    fireEvent.change(screen.getByLabelText(LAST), {
      target: { value: "2025-06-01" },
    });
    fireEvent.click(screen.getByRole("button", DOWNLOAD));
    expect(screen.getByRole("alert")).toHaveTextContent("at most 366 days");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
