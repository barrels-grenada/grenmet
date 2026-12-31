import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { budgetOn } from "@/lib/budget/switch";

export default async function BudgetLayout({
  children,
}: {
  children: ReactNode;
}) {
  if (!(await budgetOn())) notFound();
  return children;
}
