import { Badge } from "@barrelsgd/ui/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@barrelsgd/ui/components/ui/card";
import type { LucideIcon } from "lucide-react";
import { AlertTriangle, CloudSun, Inbox, Radar } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { capDeskHref } from "@/lib/cap-desk-paths";
import { getCapDeskUrl } from "@/lib/env";
import { grenadaToday, summarizeImagery, summarizeProducts } from "./home-data";
import { loadAlerts, loadHr, loadImagery, loadProducts } from "./home-loaders";

type StatusVariant = "light-error" | "light-success" | "light-warning";

interface Tile {
  hint: string;
  href: string;
  icon: LucideIcon;
  id: string;
  label: string;
  status?: { label: string; variant: StatusVariant };
  value: string;
}

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

function alertTile(alerts: Awaited<ReturnType<typeof loadAlerts>>): Tile {
  const count = alerts.ok ? alerts.data.data.length : null;
  return {
    hint: alerts.ok ? "Currently in effect" : alerts.message,
    href: capDeskHref("/cap", getCapDeskUrl()),
    icon: AlertTriangle,
    id: "alerts",
    label: "Active CAP alerts",
    status:
      count && count > 0
        ? { label: "In effect", variant: "light-error" }
        : undefined,
    value: count === null ? "—" : String(count),
  };
}

function productTile(products: Awaited<ReturnType<typeof loadProducts>>): Tile {
  const base = {
    href: "/wxproducts/fcsts",
    icon: CloudSun,
    id: "products",
    label: "Today's product types in the live feed",
  };
  if (!products.ok) {
    return { ...base, hint: products.message, value: "—" };
  }

  const summary = summarizeProducts(products.data, grenadaToday());
  return {
    ...base,
    hint: `${plural(summary.bulletins.length, "bulletin")} live`,
    status: undefined,
    value: `${summary.issued} / ${summary.expected}`,
  };
}

function imageryTile(imagery: Awaited<ReturnType<typeof loadImagery>>): Tile {
  const base = {
    href: "/wxwatch",
    icon: Radar,
    id: "imagery",
    label: "Imagery captured today",
  };
  if (!imagery.ok) {
    return { ...base, hint: imagery.message, value: "—" };
  }

  const summary = summarizeImagery(imagery.data);
  return {
    ...base,
    hint: `${plural(summary.sources, "source")} tracked`,
    value: `${summary.captured} / ${summary.expected}`,
  };
}

function approvalTile(hr: Awaited<ReturnType<typeof loadHr>>): Tile {
  const base = {
    href: "/hr/approvals",
    icon: Inbox,
    id: "approvals",
    label: "Awaiting your approval",
  };
  if (!hr.ok) {
    return { ...base, hint: hr.message, value: "—" };
  }

  const waiting = hr.data.approvals?.length ?? 0;
  return {
    ...base,
    hint: `${plural(hr.data.open_requests, "open request")} in total`,
    status:
      waiting > 0
        ? { label: "Action needed", variant: "light-warning" as const }
        : undefined,
    value: String(waiting),
  };
}

export async function StatusStrip() {
  const [alerts, products, imagery, hr] = await Promise.all([
    loadAlerts(),
    loadProducts(),
    loadImagery(),
    loadHr(),
  ]);

  const tiles = [
    alertTile(alerts),
    productTile(products),
    imageryTile(imagery),
    approvalTile(hr),
  ];

  return (
    <div className="*:data-[slot=card]:from-primary/5 *:data-[slot=card]:to-card dark:*:data-[slot=card]:bg-card grid grid-cols-1 gap-4 *:data-[slot=card]:bg-linear-to-t *:data-[slot=card]:shadow-xs sm:grid-cols-2 xl:grid-cols-4">
      {tiles.map((tile) => (
        <StatusTile key={tile.id} tile={tile} />
      ))}
    </div>
  );
}

function StatusTile({ tile }: { tile: Tile }) {
  const Icon = tile.icon;

  return (
    <Link
      className="focus-visible:ring-ring rounded-xl outline-none focus-visible:ring-2"
      href={tile.href as Route}
    >
      <Card className="hover:border-primary/40 h-full transition-colors">
        <CardHeader>
          <CardTitle>
            <div className="bg-muted text-muted-foreground flex size-7 items-center justify-center rounded-lg border">
              <Icon className="size-4" />
            </div>
          </CardTitle>
          <CardDescription>{tile.label}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <div className="text-3xl leading-none font-medium tracking-tight tabular-nums">
              {tile.value}
            </div>
            {tile.status ? (
              <Badge variant={tile.status.variant}>{tile.status.label}</Badge>
            ) : null}
          </div>
          <p className="text-muted-foreground text-sm">{tile.hint}</p>
        </CardContent>
      </Card>
    </Link>
  );
}
