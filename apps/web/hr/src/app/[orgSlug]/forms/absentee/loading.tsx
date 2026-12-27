import { OrganisationPage } from "@/components/organisation-page";

/** Shown while the organisation and the person's employment are read. */
export default function Loading() {
  return (
    <OrganisationPage account={null}>
      <p className="text-muted-foreground" role="status">
        Loading the absentee report form…
      </p>
    </OrganisationPage>
  );
}
