import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  MODEL_GUIDANCE_LABEL,
  ModelGuidance,
} from "@/components/model-guidance";

const CC_BY = /CC-BY-4\.0/u;

it("always carries the fixed not-an-official-forecast label", () => {
  render(
    <ModelGuidance title="Meteogram">
      <p>chart</p>
    </ModelGuidance>
  );
  expect(MODEL_GUIDANCE_LABEL).toBe("Model guidance, not an official forecast");
  expect(screen.getByRole("note")).toHaveTextContent(MODEL_GUIDANCE_LABEL);
  expect(screen.getByText("chart")).toBeInTheDocument();
  expect(screen.queryByText("Official product")).toBeNull();
});

it("shows the source and attribution when given", () => {
  render(
    <ModelGuidance
      attribution="Contains ECMWF open data (CC-BY-4.0)"
      source="ECMWF IFS"
      title="Meteogram"
    >
      <p>chart</p>
    </ModelGuidance>
  );
  expect(screen.getByText("ECMWF IFS")).toBeInTheDocument();
  expect(screen.getByText(CC_BY)).toBeInTheDocument();
});
