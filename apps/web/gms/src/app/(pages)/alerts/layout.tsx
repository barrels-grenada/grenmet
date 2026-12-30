import { ReadOften } from "@/components/keep-current";

/** The warnings in effect, each warning's own page, past ones and bulletins. */
export default function AlertsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <ReadOften />
      {children}
    </>
  );
}
