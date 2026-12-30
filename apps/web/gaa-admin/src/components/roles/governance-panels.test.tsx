import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { STEP_UP_AGAIN_MESSAGE } from "../users/superuser-action-error";
import { OrganisationPanel } from "./organisation-panel";
import { PermissionSetsPanel } from "./permission-sets-panel";
import { WorkflowPanel } from "./workflow-panel";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

const MANAGEMENT_SUMMARY = /management · 1 permissions/u;
const WORKFLOW_SAVE_FAILED = /Unable to save/u;
const base = "http://localhost";
const role = {
  id: "role-1",
  name: "management",
  permission_keys: ["workflow.instance.action"],
};
const workflow = {
  template: {
    id: "template-1",
    name: "Leave request",
    department_id: "gms",
    workflow_type: "LEAVE_REQUEST",
    is_active: true,
  },
  allow_self_approval: false,
  require_distinct_approvers: true,
  steps: [
    {
      id: "step-1",
      workflow_template_id: "template-1",
      step_order: 1,
      required_role_id: "role-1",
      required_user_id: null,
      label: "Manager review",
      purpose: "REVIEW",
      required_scope: "DEPARTMENT",
      is_required: true,
    },
  ],
};
const server = setupServer(
  http.get(`${base}/api/v1/hr/setup/roles`, () => HttpResponse.json([role])),
  http.get(`${base}/api/v1/hr/setup/workflows`, () =>
    HttpResponse.json([workflow])
  ),
  http.get(`${base}/api/v1/auth/users`, () =>
    HttpResponse.json({
      data: [{ id: "user-1", full_name: "HR Recorder", is_active: true }],
      count: 1,
    })
  )
);
beforeAll(() => {
  configureApiClient({ baseURL: base });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
function show(component: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      {component}
    </QueryClientProvider>
  );
}
function stepUpRefusal() {
  return HttpResponse.json(
    { detail: "Step-up required", code: "step_up_required" },
    { status: 403 }
  );
}
describe("Governance panels", () => {
  it.each([
    ["people", 403, 1],
    ["people", 503, 2],
    ["permissions", 403, 1],
    ["permissions", 503, 2],
  ] as const)(
    "reads the %s as often as the page reader says (answer %i: %i)",
    async (list, status, times) => {
      const reads = vi.fn();
      function refuse() {
        reads();
        return HttpResponse.json({ detail: "No" }, { status });
      }
      server.use(
        http.get(`${base}/api/v1/auth/users`, refuse),
        http.get(`${base}/api/v1/auth/permissions`, refuse)
      );
      // The query library tries again by default: these two lists must not.
      render(
        <QueryClientProvider
          client={
            new QueryClient({
              defaultOptions: { queries: { retry: 3, retryDelay: 1 } },
            })
          }
        >
          {list === "people" ? <WorkflowPanel /> : <PermissionSetsPanel />}
        </QueryClientProvider>
      );
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Administrator access is required."
      );
      expect(reads).toHaveBeenCalledTimes(times);
    }
  );

  it("asks for the authenticator code when a permission save needs step-up, then retries", async () => {
    let puts = 0;
    server.use(
      http.get(`${base}/api/v1/auth/permissions`, () =>
        HttpResponse.json({
          data: [
            { id: "p-1", key: "workflow.instance.action", description: "Act" },
          ],
          count: 1,
        })
      ),
      http.put(`${base}/api/v1/hr/setup/roles/role-1`, () => {
        puts += 1;
        return puts === 1
          ? HttpResponse.json(
              { detail: "Step-up required", code: "step_up_required" },
              { status: 403 }
            )
          : HttpResponse.json(role);
      }),
      http.post(`${base}/api/v1/auth/sessions/me/step-up`, () =>
        HttpResponse.json({ step_up_verified_at: "2026-12-17T10:00:00Z" })
      )
    );
    show(<PermissionSetsPanel />);
    fireEvent.click(await screen.findByText(MANAGEMENT_SUMMARY));
    fireEvent.click(
      screen.getByRole("button", { name: "Save management permissions" })
    );
    fireEvent.change(await screen.findByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });
    expect(screen.queryByText("Unable to save permissions.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await screen.findByText("Permissions saved.");
    expect(puts).toBe(2);
  });

  it("stops after one retry when the save is refused again after the code", async () => {
    let puts = 0;
    server.use(
      http.get(`${base}/api/v1/auth/permissions`, () =>
        HttpResponse.json({
          data: [
            { id: "p-1", key: "workflow.instance.action", description: "Act" },
          ],
          count: 1,
        })
      ),
      http.put(`${base}/api/v1/hr/setup/roles/role-1`, () => {
        puts += 1;
        return HttpResponse.json(
          { detail: "Step-up required", code: "step_up_required" },
          { status: 403 }
        );
      }),
      http.post(`${base}/api/v1/auth/sessions/me/step-up`, () =>
        HttpResponse.json({ step_up_verified_at: "2026-12-17T10:00:00Z" })
      )
    );
    show(<PermissionSetsPanel />);
    fireEvent.click(await screen.findByText(MANAGEMENT_SUMMARY));
    fireEvent.click(
      screen.getByRole("button", { name: "Save management permissions" })
    );
    fireEvent.change(await screen.findByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await screen.findByText("Unable to save permissions.");
    expect(puts).toBe(2);
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
  });
  it("saves an explicitly configured non-blocking named recording stage", async () => {
    let saved: unknown;
    server.use(
      http.put(
        `${base}/api/v1/hr/setup/workflows/template-1`,
        async ({ request }) => {
          saved = await request.json();
          return HttpResponse.json(workflow);
        }
      )
    );
    show(<WorkflowPanel />);
    await screen.findByText("gms · Leave request");
    fireEvent.click(screen.getByRole("button", { name: "Add stage" }));
    fireEvent.change(screen.getByLabelText("Stage 2 assignee"), {
      target: { value: "user:user-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
    await waitFor(() =>
      expect(saved).toMatchObject({
        allow_self_approval: false,
        require_distinct_approvers: true,
        steps: [
          { purpose: "REVIEW", is_required: true },
          {
            purpose: "RECORDING",
            required_user_id: "user-1",
            required_role_id: null,
            is_required: false,
          },
        ],
      })
    );
  });
  it("asks for the authenticator code when weakening approval needs step-up, then saves", async () => {
    const saved: unknown[] = [];
    server.use(
      http.put(
        `${base}/api/v1/hr/setup/workflows/template-1`,
        async ({ request }) => {
          saved.push(await request.json());
          return saved.length === 1
            ? stepUpRefusal()
            : HttpResponse.json(workflow);
        }
      ),
      http.post(`${base}/api/v1/auth/sessions/me/step-up`, () =>
        HttpResponse.json({ step_up_verified_at: "2026-12-17T10:00:00Z" })
      )
    );
    show(<WorkflowPanel />);
    await screen.findByText("gms · Leave request");
    fireEvent.click(screen.getByLabelText("Allow self-approval"));
    fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
    fireEvent.change(await screen.findByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });
    expect(screen.queryByText(WORKFLOW_SAVE_FAILED)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await screen.findByText("Workflow saved for future requests.");
    expect(saved).toHaveLength(2);
    expect(saved[1]).toEqual(saved[0]);
    expect(saved[1]).toMatchObject({ allow_self_approval: true });
  });
  it("says so, and stops, when a workflow is refused again after the code", async () => {
    let puts = 0;
    server.use(
      http.put(`${base}/api/v1/hr/setup/workflows/template-1`, () => {
        puts += 1;
        return stepUpRefusal();
      }),
      http.post(`${base}/api/v1/auth/sessions/me/step-up`, () =>
        HttpResponse.json({ step_up_verified_at: "2026-12-17T10:00:00Z" })
      )
    );
    show(<WorkflowPanel />);
    await screen.findByText("gms · Leave request");
    fireEvent.click(screen.getByLabelText("Allow self-approval"));
    fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
    fireEvent.change(await screen.findByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify code" }));
    await screen.findByText(STEP_UP_AGAIN_MESSAGE);
    expect(puts).toBe(2);
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(screen.queryByText(WORKFLOW_SAVE_FAILED)).toBeNull();
  });
  it.each([
    {
      panel: <WorkflowPanel />,
      row: "gms · Leave request",
      save: "Save workflow",
      url: "workflows/template-1",
    },
    {
      panel: <PermissionSetsPanel />,
      row: MANAGEMENT_SUMMARY,
      save: "Save management permissions",
      url: "roles/:id",
    },
  ])(
    "$save: cancelling the code leaves no failure behind",
    async ({ panel, row, save, url }) => {
      let puts = 0;
      server.use(
        http.get(`${base}/api/v1/auth/permissions`, () =>
          HttpResponse.json({
            data: [
              {
                id: "p-1",
                key: "workflow.instance.action",
                description: "Act",
              },
            ],
            count: 1,
          })
        ),
        http.put(`${base}/api/v1/hr/setup/${url}`, () => {
          puts += 1;
          return stepUpRefusal();
        })
      );
      show(panel);
      fireEvent.click(await screen.findByText(row));
      fireEvent.click(screen.getByRole("button", { name: save }));
      expect(await screen.findByLabelText("Authenticator code")).toHaveFocus();
      fireEvent.click(
        screen.getByRole("button", { name: "Cancel this change" })
      );
      // The nearest place that stays: around the save button and its result.
      expect(document.activeElement).toContainElement(
        screen.getByRole("button", { name: save })
      );
      expect(document.body).not.toHaveFocus();
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(screen.queryByLabelText("Authenticator code")).toBeNull();
      expect(puts).toBe(1);
    }
  );
  it("closes the code prompt when a later workflow save goes through without it", async () => {
    let puts = 0;
    server.use(
      http.put(`${base}/api/v1/hr/setup/workflows/template-1`, () => {
        puts += 1;
        return puts === 1 ? stepUpRefusal() : HttpResponse.json(workflow);
      })
    );
    show(<WorkflowPanel />);
    await screen.findByText("gms · Leave request");
    fireEvent.click(screen.getByLabelText("Allow self-approval"));
    fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
    await screen.findByLabelText("Authenticator code");
    fireEvent.click(screen.getByLabelText("Allow self-approval"));
    fireEvent.click(screen.getByRole("button", { name: "Save workflow" }));
    await screen.findByText("Workflow saved for future requests.");
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(puts).toBe(2);
  });
  it("closes the code prompt when a later permission save goes through without it", async () => {
    let puts = 0;
    server.use(
      http.get(`${base}/api/v1/auth/permissions`, () =>
        HttpResponse.json({
          data: [
            { id: "p-1", key: "workflow.instance.action", description: "Act" },
          ],
          count: 1,
        })
      ),
      http.put(`${base}/api/v1/hr/setup/roles/role-1`, () => {
        puts += 1;
        return puts === 1 ? stepUpRefusal() : HttpResponse.json(role);
      })
    );
    show(<PermissionSetsPanel />);
    fireEvent.click(await screen.findByText(MANAGEMENT_SUMMARY));
    const save = screen.getByRole("button", {
      name: "Save management permissions",
    });
    fireEvent.click(save);
    await screen.findByLabelText("Authenticator code");
    fireEvent.click(save);
    await screen.findByText("Permissions saved.");
    expect(screen.queryByLabelText("Authenticator code")).toBeNull();
    expect(puts).toBe(2);
  });

  it("blocks conflicting imports and displays uncertain counts", async () => {
    server.use(
      http.get(`${base}/api/v1/hr/setup/organisation`, () =>
        HttpResponse.json({
          catalogue: {
            units: [
              {
                id: "gms",
                name: "Meteorology",
                parent_id: null,
                source_slide: 15,
              },
            ],
            positions: [
              {
                id: "GMS_CADET",
                unit_id: "gms",
                title: "Cadet",
                authorised_posts: null,
                reported_vacancies: 1,
                notes: "Confirm count",
                source_slide: 15,
              },
            ],
            notes: [],
          },
          missing_positions: ["GMS_CADET"],
          conflicts: ["Existing unit differs"],
        })
      )
    );
    show(<OrganisationPanel />);
    expect(
      await screen.findByRole("button", { name: "Import missing structure" })
    ).toBeDisabled();
    expect(screen.getByText("Unconfirmed")).toBeInTheDocument();
    expect(screen.getByText("Existing unit differs")).toBeInTheDocument();
  });
  it("edits a permission bundle explicitly", async () => {
    let saved: unknown;
    server.use(
      http.get(`${base}/api/v1/auth/permissions`, () =>
        HttpResponse.json({
          data: [
            {
              id: "workflow.instance.action",
              key: "workflow.instance.action",
              description: "Act",
            },
            {
              id: "workflow.instance.view",
              key: "workflow.instance.view",
              description: "View",
            },
          ],
          count: 2,
        })
      ),
      http.put(`${base}/api/v1/hr/setup/roles/role-1`, async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json(role);
      })
    );
    show(<PermissionSetsPanel />);
    await screen.findByText("management · 1 permissions");
    fireEvent.click(screen.getByLabelText("workflow.instance.viewView"));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Save management permissions",
        hidden: true,
      })
    );
    await waitFor(() =>
      expect(saved).toEqual({
        permission_keys: ["workflow.instance.action", "workflow.instance.view"],
      })
    );
  });
  it("groups the permission list by domain and shows every key once", async () => {
    let saved: unknown;
    const data = [
      {
        id: "cap.alert.publish",
        key: "cap.alert.publish",
        description: "Publish",
      },
      {
        id: "cap.alert.cancel",
        key: "cap.alert.cancel",
        description: "Cancel",
      },
      {
        id: "aviationmet.warnings.cancel",
        key: "aviationmet.warnings.cancel",
        description: "Cancel warning",
      },
      {
        id: "workflow.instance.view",
        key: "workflow.instance.view",
        description: "View",
      },
    ];
    server.use(
      http.get(`${base}/api/v1/auth/permissions`, () =>
        HttpResponse.json({ data, count: data.length })
      ),
      http.put(`${base}/api/v1/hr/setup/roles/role-1`, async ({ request }) => {
        saved = await request.json();
        return HttpResponse.json(role);
      })
    );
    show(<PermissionSetsPanel />);
    await screen.findByText("management · 1 permissions");
    expect(screen.getByText("CAP warnings · 0 of 2")).toBeInTheDocument();
    expect(
      screen.getByText("Aviation meteorology · 0 of 1")
    ).toBeInTheDocument();
    expect(screen.getByText("Workflow · 0 of 1")).toBeInTheDocument();
    for (const { key } of data) {
      expect(screen.getAllByText(key, { exact: false })).toHaveLength(1);
    }
    expect(screen.getAllByRole("checkbox")).toHaveLength(data.length);
    // The held key is missing from the catalogue; saving must keep it.
    fireEvent.click(screen.getByLabelText("cap.alert.publishPublish"));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Save management permissions",
        hidden: true,
      })
    );
    await waitFor(() =>
      expect(saved).toEqual({
        permission_keys: ["workflow.instance.action", "cap.alert.publish"],
      })
    );
  });
});
