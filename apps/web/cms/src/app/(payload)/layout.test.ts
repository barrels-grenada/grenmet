import { describe, expect, it, vi } from "vitest";

const handle = vi.hoisted(() => vi.fn());
vi.mock("@payloadcms/next/layouts", () => ({
  handleServerFunctions: handle,
  RootLayout: () => null,
}));
vi.mock("@payloadcms/next/css", () => ({}));
vi.mock("@payload-config", () => ({ default: {} }));
vi.mock("./admin/importMap", () => ({ importMap: {} }));
vi.mock("@barrelsgd/ui/components/public-env-script", () => ({
  PublicEnvScript: () => null,
}));
vi.mock("@payloadcms/ui/utilities/buildFormState", () => ({
  buildFormStateHandler: vi.fn(),
}));

describe("the editor's server functions", () => {
  it("gives Payload our form-state function", async () => {
    const { default: Layout } = await import("./layout");
    const element = Layout({ children: null });
    await element.props.serverFunction({ name: "form-state", args: {} });
    expect(handle.mock.calls[0]?.[0].serverFunctions).toHaveProperty(
      "form-state",
      expect.any(Function)
    );
  });
});
