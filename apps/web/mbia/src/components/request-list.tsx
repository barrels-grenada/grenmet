"use client";

import { PageCard } from "@/components/page-card";
import {
  ContactLink,
  RequestsFailed,
  RequestsLoading,
} from "@/components/request-notices";
import { REQUEST_FORMS } from "@/lib/request-kinds";
import { useRequestForms } from "@/lib/use-request-forms";

/** The open forms only: a closed kind is not a service the airport offers here. */
export function RequestList() {
  const [state, retry] = useRequestForms();
  if (state.status === "loading") {
    return <RequestsLoading />;
  }
  if (state.status === "failed") {
    return <RequestsFailed onRetry={retry} />;
  }
  const open = REQUEST_FORMS.filter((form) =>
    state.forms.kinds.includes(form.kind)
  );
  if (open.length === 0) {
    return (
      <p>
        No request forms are open right now. Please <ContactLink />.
      </p>
    );
  }
  return (
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {open.map((form) => (
        <PageCard
          action="Open the form"
          dek={form.dek}
          href={`/requests/${form.slug}`}
          key={form.slug}
          title={form.title}
        />
      ))}
    </div>
  );
}
