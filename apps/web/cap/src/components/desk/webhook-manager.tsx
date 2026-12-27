"use client";

import type { CapWebhookCreated } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { createWebhook, updateWebhook } from "@/app/desk/integrations/actions";
import { DeskErrorNotice } from "@/components/desk/error-notice";
import type { DeskError } from "@/lib/desk/errors";
import type { WebhookRow } from "@/lib/desk/integrations";
import { statusLabel } from "@/lib/desk/integrations";
import { pageAccount } from "@/lib/desk/page-account";

export const NO_WEBHOOKS = "Not configured: no webhook endpoint is set up.";

/** The one-time secret panel. It lives only in this component's state. */
function SecretOnce({
  created,
  onDismiss,
}: {
  created: CapWebhookCreated;
  onDismiss: () => void;
}) {
  return (
    <section
      aria-label="New webhook signing secret"
      className="bg-card space-y-2 rounded-lg border border-amber-500 p-4"
    >
      <h2 className="font-semibold">Webhook added: {created.name}</h2>
      <p className="text-body-sm">
        Copy this signing secret now and give it to the receiver. It is shown
        once and cannot be read again. If it is lost, add a new webhook.
      </p>
      <code className="bg-muted text-body-sm block rounded p-2 break-all">
        {created.signing_secret}
      </code>
      <Button onClick={onDismiss} type="button" variant="outline">
        I have copied it
      </Button>
    </section>
  );
}

function WebhookForm({ row }: { row: WebhookRow }) {
  const router = useRouter();
  const idPrefix = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<DeskError | null>(null);
  const [message, setMessage] = useState("");
  const disabled = row.status !== "ACTIVE";

  function change(input: { name?: string; url?: string; status?: string }) {
    setError(null);
    setMessage("");
    startTransition(async () => {
      const result = await updateWebhook(row.id, input, pageAccount());
      if (result.ok) {
        setMessage("Webhook saved.");
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <section className="bg-card space-y-3 rounded-lg border p-4">
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          change({
            name: String(data.get("name") ?? "").trim(),
            url: String(data.get("url") ?? "").trim(),
          });
        }}
      >
        <h2 className="font-semibold">{row.name}</h2>
        <p className="text-body-sm text-muted-foreground">
          Status: {statusLabel(row.status)}
        </p>
        <fieldset className="space-y-3" disabled={pending}>
          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-name`}>Name</Label>
            <Input
              defaultValue={row.name}
              id={`${idPrefix}-name`}
              maxLength={255}
              name="name"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-url`}>Receiver URL</Label>
            <Input
              defaultValue={row.url}
              id={`${idPrefix}-url`}
              maxLength={1000}
              name="url"
              required
              type="url"
            />
          </div>
          <div className="flex flex-wrap gap-3">
            <Button type="submit">
              {pending ? "Working…" : "Save webhook"}
            </Button>
            <Button
              onClick={() =>
                change({ status: disabled ? "ACTIVE" : "INACTIVE" })
              }
              type="button"
              variant="outline"
            >
              {disabled ? "Enable webhook" : "Disable webhook"}
            </Button>
          </div>
        </fieldset>
      </form>
      <DeskErrorNotice error={error} />
      {message ? (
        <p className="text-body-sm" role="status">
          {message}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Staff add, rename, retarget, disable and enable CAP webhooks. The signing
 * secret is shown once, straight after create, and is never in `webhooks`.
 */
export function WebhookManager({ webhooks }: { webhooks: WebhookRow[] }) {
  const router = useRouter();
  const idPrefix = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<DeskError | null>(null);
  const [created, setCreated] = useState<CapWebhookCreated | null>(null);

  function add(form: HTMLFormElement) {
    const data = new FormData(form);
    setError(null);
    startTransition(async () => {
      const result = await createWebhook(
        {
          name: String(data.get("name") ?? "").trim(),
          url: String(data.get("url") ?? "").trim(),
        },
        pageAccount()
      );
      if (result.ok) {
        setCreated(result.data);
        form.reset();
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <div className="space-y-6">
      <p className="text-body-sm text-muted-foreground">
        Receivers get CAP events signed with a per-webhook secret. Only public
        https addresses are accepted. Saving a webhook does not confirm that it
        has received anything.
      </p>
      {created ? (
        <SecretOnce created={created} onDismiss={() => setCreated(null)} />
      ) : null}
      <form
        aria-label="Add a webhook"
        className="bg-card space-y-3 rounded-lg border p-4"
        onSubmit={(event) => {
          event.preventDefault();
          add(event.currentTarget);
        }}
      >
        <h2 className="font-semibold">Add a webhook</h2>
        <fieldset className="space-y-3" disabled={pending}>
          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-new-name`}>Name</Label>
            <Input
              id={`${idPrefix}-new-name`}
              maxLength={255}
              name="name"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-new-url`}>Receiver URL</Label>
            <Input
              id={`${idPrefix}-new-url`}
              maxLength={1000}
              name="url"
              required
              type="url"
            />
          </div>
          <Button type="submit">{pending ? "Working…" : "Add webhook"}</Button>
        </fieldset>
      </form>
      <DeskErrorNotice error={error} />
      {webhooks.length === 0 ? (
        <p className="text-body-sm text-muted-foreground">{NO_WEBHOOKS}</p>
      ) : null}
      {webhooks.map((row) => (
        <WebhookForm key={row.id} row={row} />
      ))}
    </div>
  );
}
