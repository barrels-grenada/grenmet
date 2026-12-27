import { FIELD, LINK } from "@/components/controls";
import { StepForm } from "@/components/work/step-form";
import type { People, WorkMe, WorkOrder } from "@/lib/work/data";

/** For whoever may give work out: to one person, until the work is done. */
export function GiveForm({
  me,
  order,
  org,
  people,
}: Readonly<{
  me: WorkMe;
  order: WorkOrder;
  org: string;
  people: People | null;
}>) {
  if (people === null) {
    return (
      <p>
        The list of people could not be read, so the work cannot be given out
        here now. Read the page again.
      </p>
    );
  }
  const others = people.list.filter((p) => p.user_id !== order.assigned_to);
  if (others.length === 0) return <p>There is nobody else to give it to.</p>;
  return (
    <details>
      <summary className={`${LINK} cursor-pointer`}>
        {order.status === "open"
          ? "Give it to somebody"
          : "Give it to somebody else"}
      </summary>
      <StepForm
        className="bg-card mt-3 space-y-4 rounded-md border p-4"
        order={order}
        org={org}
        step="give"
        words="Give it out"
      >
        <label className="block">
          Who does the work
          <select className={FIELD} defaultValue="" name="person" required>
            <option value="">Choose a person</option>
            {others.map(({ name, user_id }) => (
              <option key={user_id} value={user_id}>
                {name ?? "A member without a name"}
                {user_id === me.id ? " (you)" : ""}
              </option>
            ))}
          </select>
        </label>
        <p className="text-muted-foreground">
          {people.all
            ? "The list shows every member of the organisation."
            : "The list is not whole: the organisation has more members than fit here."}{" "}
          Choose somebody whose role allows this work.
          {order.team ? ` The team ${order.team} does not have it then.` : ""}
        </p>
      </StepForm>
    </details>
  );
}
