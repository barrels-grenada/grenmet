import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { StandardSetupForm } from "@/components/department-forms";

vi.mock("@/app/[orgSlug]/setup/departments/actions", () => ({
  addStandardSetupAction: vi.fn(),
  renameDepartmentAction: vi.fn(),
}));

const PREVIEW = {
  conflicts: [] as string[],
  department_id: "gms",
  missing_grade_ids: [] as string[],
  missing_policy_keys: [] as string[],
  missing_workflow_types: [] as string[],
};
const OWN_WARNING = /approve their own warning/u;

it("shows what is in the way also when nothing is missing", () => {
  const { container, rerender } = render(
    <StandardSetupForm missing={0} orgSlug="gaa" preview={PREVIEW} />
  );
  expect(container).toBeEmptyDOMElement();
  rerender(
    <StandardSetupForm
      missing={0}
      orgSlug="gaa"
      preview={{ ...PREVIEW, conflicts: ["GMS_MGR is inactive"] }}
    />
  );
  expect(screen.getByText("GMS_MGR is inactive")).toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it("says that the shared warning policy lets people approve their own", () => {
  const { rerender } = render(
    <StandardSetupForm
      missing={1}
      orgSlug="gaa"
      preview={{ ...PREVIEW, missing_policy_keys: ["hr:gms:leave"] }}
    />
  );
  expect(screen.queryByText(OWN_WARNING)).not.toBeInTheDocument();
  rerender(
    <StandardSetupForm
      missing={1}
      orgSlug="gaa"
      preview={{ ...PREVIEW, missing_policy_keys: ["cap"] }}
    />
  );
  expect(screen.getByText(OWN_WARNING)).toBeInTheDocument();
});
