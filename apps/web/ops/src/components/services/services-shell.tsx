import type { AdminShellProps } from "@barrelsgd/admin-kit/components/admin-shell";
import { AdminShell } from "@barrelsgd/admin-kit/components/admin-shell";
import { NO_SERVICES, readServiceRights } from "@/lib/service-rights";
import type { ServiceId } from "./navigation";
import { servicesNavigation } from "./navigation";

/** The shared admin shell, with the airport services of the signed-in person in its menu. */
export async function ServicesShell({
  navigation,
  service,
  ...slots
}: AdminShellProps & { readonly service?: ServiceId }) {
  const services = servicesNavigation(
    (await readServiceRights()) ?? NO_SERVICES,
    service
  );
  return (
    <AdminShell
      {...slots}
      navigation={
        // Inside a service its own pages lead, and take the phone's tab bar first.
        service ? [...services, ...navigation] : [...navigation, ...services]
      }
    />
  );
}
