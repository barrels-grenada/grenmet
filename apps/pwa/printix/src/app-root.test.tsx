// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The two apps are replaced by markers: this test is about which one mounts.
vi.mock("@/components/gate-app", () => ({
  GateApp: () => "gate scanner",
}));
vi.mock("@/organiser/organiser-app", () => ({
  OrganiserApp: () => "organiser screens",
}));

vi.mock("@/scan-job/open-app", () => ({
  OpenApp: () => "scan link screen",
}));

vi.mock("@/volunteer/volunteer-app", () => ({
  VolunteerApp: () => "volunteer screen",
}));

import { ScannerRoot } from "@/app-root";

afterEach(() => {
  cleanup();
});

describe("ScannerRoot", () => {
  it("renders the organiser screens at /organiser", () => {
    render(<ScannerRoot pathname="/organiser" />);
    expect(screen.getByText("organiser screens")).toBeInTheDocument();
    expect(screen.queryByText("gate scanner")).toBeNull();
  });

  it("renders the Scan link screen at /open", () => {
    render(<ScannerRoot pathname="/open" />);
    expect(screen.getByText("scan link screen")).toBeInTheDocument();
    expect(screen.queryByText("gate scanner")).toBeNull();
  });

  it("renders the volunteer screen at /volunteer", () => {
    render(<ScannerRoot pathname="/volunteer" />);
    expect(screen.getByText("volunteer screen")).toBeInTheDocument();
    expect(screen.queryByText("gate scanner")).toBeNull();
  });

  it("keeps the gate scanner at /", () => {
    render(<ScannerRoot pathname="/" />);
    expect(screen.getByText("gate scanner")).toBeInTheDocument();
    expect(screen.queryByText("organiser screens")).toBeNull();
  });
});
