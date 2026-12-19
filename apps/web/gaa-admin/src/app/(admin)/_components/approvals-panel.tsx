import { Badge } from "@barrelsgd/ui/components/ui/badge";
import Link from "next/link";
import { relativeTime } from "./home-data";
import { loadHr } from "./home-loaders";
import { Panel, PanelEmpty, PanelUnavailable } from "./panel";

const MAX_APPROVALS = 5;

export async function ApprovalsPanel({ className }: { className?: string }) {
  const hr = await loadHr();

  if (!hr.ok) {
    return (
      <Panel
        className={className}
        description="HR requests waiting on you"
        title="Awaiting your approval"
      >
        <PanelUnavailable message={hr.message} />
      </Panel>
    );
  }

  const approvals = (hr.data.approvals ?? []).slice(0, MAX_APPROVALS);

  return (
    <Panel
      action={{ href: "/hr/approvals", label: "Inbox" }}
      className={className}
      description={
        hr.data.can_approve
          ? "HR requests waiting on you"
          : "Your submitted requests"
      }
      title="Awaiting your approval"
    >
      {approvals.length === 0 ? (
        <PanelEmpty>Nothing waiting on you.</PanelEmpty>
      ) : (
        <ul className="divide-y">
          {approvals.map((approval) => (
            <li key={approval.id}>
              <Link
                className="hover:bg-muted focus-visible:ring-ring -mx-2 flex items-center gap-3 rounded-lg px-2 py-2 transition-colors outline-none focus-visible:ring-2"
                href="/hr/approvals"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {approval.name}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {relativeTime(approval.submitted_at)}
                  </p>
                </div>
                <Badge variant="light-light">{approval.kind}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
