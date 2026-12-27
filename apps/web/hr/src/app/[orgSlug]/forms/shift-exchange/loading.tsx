import { OrganisationPage } from "@/components/organisation-page";

/** Shown while the organisation, employment and colleagues are read. */
export default function Loading() {
  return (
    <OrganisationPage account={null}>
      <p className="text-muted-foreground" role="status">
        Loading the shift exchange form…
      </p>
    </OrganisationPage>
  );
}
