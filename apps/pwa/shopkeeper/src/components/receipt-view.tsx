"use client";

import { useState } from "react";
import { BUTTON_QUIET } from "@/components/ui";
import { formatMoney } from "@/lib/money";
import { reportError } from "@/lib/report-error";
import type { Receipt } from "@/lib/sales-api";

const GRENADA_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Grenada",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** The receipt time in Grenada time, whatever the phone's own zone is. */
export function formatSoldAt(soldAt: string): string {
  return GRENADA_TIME.format(new Date(soldAt));
}

/** The receipt as plain text for the system share sheet. */
export function receiptText(receipt: Receipt, businessName: string): string {
  const lines = receipt.lines.map(
    (line) =>
      `${line.quantity} x ${line.description}  ${formatMoney(line.line_total_minor, receipt.currency)}`
  );
  const rows = [
    businessName,
    `Receipt ${receipt.receipt_number}${receipt.kind === "void" ? " (void)" : ""}`,
    formatSoldAt(receipt.sold_at),
    "",
    ...lines,
    "",
    `Total ${formatMoney(receipt.total_minor, receipt.currency)}`,
  ];
  if (receipt.vat_minor !== 0) {
    rows.push(
      `VAT included ${formatMoney(receipt.vat_minor, receipt.currency)}`
    );
  }
  if (receipt.kind === "sale") {
    rows.push(
      `Cash ${formatMoney(receipt.tendered_minor, receipt.currency)}`,
      `Change ${formatMoney(receipt.change_minor, receipt.currency)}`
    );
  }
  return rows.join("\n");
}

interface ReceiptViewProps {
  readonly businessName: string;
  readonly receipt: Receipt;
}

/** One receipt, exactly as the server recorded it. */
export function ReceiptView({ businessName, receipt }: ReceiptViewProps) {
  const isVoid = receipt.kind === "void";
  const voided = receipt.voided_by_sale_id !== null;
  const [shareFailed, setShareFailed] = useState(false);
  const canShare =
    typeof navigator !== "undefined" && typeof navigator.share === "function";

  async function share() {
    setShareFailed(false);
    try {
      await navigator.share({
        title: `Receipt ${receipt.receipt_number}`,
        text: receiptText(receipt, businessName),
      });
    } catch (error) {
      // Closing the share sheet rejects with AbortError; anything else is reported and shown.
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        reportError(error, "shopkeeper-share");
        setShareFailed(true);
      }
    }
  }

  return (
    <article
      aria-labelledby="receipt-title"
      className="border-pwa-rule flex flex-col gap-4 rounded-lg border p-4"
    >
      <header className="flex flex-col gap-1">
        <h2
          className="text-2xl font-semibold tracking-tight"
          id="receipt-title"
        >
          Receipt {receipt.receipt_number}
        </h2>
        <p className="text-pwa-muted text-sm">{businessName}</p>
        <p className="text-pwa-muted text-sm">
          {formatSoldAt(receipt.sold_at)}
        </p>
        {isVoid ? (
          <p className="font-semibold">
            Void of a sale
            {receipt.void_reason ? `: ${receipt.void_reason}` : ""}
          </p>
        ) : null}
        {voided ? (
          <p className="text-pwa-bad font-semibold">This sale was voided.</p>
        ) : null}
      </header>
      <ul className="divide-pwa-rule flex flex-col divide-y">
        {receipt.lines.map((line) => (
          <li
            className="flex items-start justify-between gap-3 py-2"
            key={line.line_number}
          >
            <span className="min-w-0 break-words">
              {line.quantity} x {line.description}
            </span>
            <span className="shrink-0">
              {formatMoney(line.line_total_minor, receipt.currency)}
            </span>
          </li>
        ))}
      </ul>
      <dl className="flex flex-col gap-1">
        <Row
          label="Total"
          strong
          value={formatMoney(receipt.total_minor, receipt.currency)}
        />
        {receipt.vat_minor === 0 ? null : (
          <Row
            label="VAT included"
            value={formatMoney(receipt.vat_minor, receipt.currency)}
          />
        )}
        {isVoid ? null : (
          <>
            <Row
              label="Cash"
              value={formatMoney(receipt.tendered_minor, receipt.currency)}
            />
            <Row
              label="Change"
              value={formatMoney(receipt.change_minor, receipt.currency)}
            />
          </>
        )}
      </dl>
      {canShare ? (
        <button
          className={BUTTON_QUIET}
          onClick={() => void share()}
          type="button"
        >
          Share receipt
        </button>
      ) : null}
      {shareFailed ? (
        <p className="text-pwa-bad" role="alert">
          The receipt was not shared. Try again.
        </p>
      ) : null}
    </article>
  );
}

function Row(props: {
  readonly label: string;
  readonly strong?: boolean;
  readonly value: string;
}) {
  return (
    <div
      className={`flex justify-between gap-3 ${props.strong ? "text-lg font-semibold" : ""}`}
    >
      <dt>{props.label}</dt>
      <dd>{props.value}</dd>
    </div>
  );
}
