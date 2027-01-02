import type { BudgetRequestPublic } from "@barrelsgd/api-client";
import { BUTTON, FIELD, LINK } from "@/components/controls";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";

function Seen({ request }: Readonly<{ request: BudgetRequestPublic }>) {
  return (
    <>
      <input name="revision" type="hidden" value={request.revision} />
      <input name="round" type="hidden" value={request.round} />
    </>
  );
}

function Note({
  label,
  most = 500,
  required = false,
}: Readonly<{ label: string; most?: number; required?: boolean }>) {
  return (
    <label className="block">
      {label}
      {required ? "" : " (optional)"}
      <textarea
        className={FIELD}
        maxLength={most}
        name="note"
        required={required}
        rows={3}
      />
    </label>
  );
}

/** For the person who asked: change it, send it, or take it back. */
export function OwnSteps({
  api,
  page,
  request,
}: Readonly<{ api: string; page: string; request: BudgetRequestPublic }>) {
  return (
    <>
      {request.can_edit ? (
        <a className={LINK} href={`${page}/edit`}>
          Change the draft
        </a>
      ) : null}
      {request.status === "draft" &&
      request.can_cancel &&
      !(request.can_edit || request.can_submit) ? (
        <p>
          You cannot change or send this draft any more: you moved to another
          department, or your role changed. You can cancel it and ask again.
        </p>
      ) : null}
      {request.can_submit ? (
        <KeptForm action={`${api}/send`} ends>
          <Seen request={request} />
          <p>
            Read it once more. After you send it, you cannot change it unless
            somebody sends it back.
          </p>
          <button className={BUTTON} type="submit">
            Send the request
          </button>
        </KeptForm>
      ) : null}
      {request.can_cancel ? (
        <Fold title="Cancel the request">
          <KeptForm action={`${api}/cancel`} className={CARD} ends>
            <Seen request={request} />
            <p>A cancelled request cannot be opened again.</p>
            <button className={BUTTON} type="submit">
              Cancel it
            </button>
          </KeptForm>
        </Fold>
      ) : null}
    </>
  );
}

/** For the person who may sign the step it waits at now. */
export function Decide({
  api,
  request,
}: Readonly<{ api: string; request: BudgetRequestPublic }>) {
  const now = request.steps.find(({ state }) => state === "waiting");
  if (!(request.can_decide && now)) return null;
  const step = (
    <>
      <input name="step" type="hidden" value={now.step} />
      <input name="round" type="hidden" value={request.round} />
    </>
  );
  return (
    <section aria-labelledby="decide" className="space-y-3">
      <h2 className="text-lg font-semibold" id="decide">
        It waits for you
      </h2>
      <KeptForm
        action={`${api}/approve`}
        className={`${CARD} max-w-xl`}
        comesBack
        ends
      >
        {step}
        <Note label="Note" />
        <button className={BUTTON} type="submit">
          Approve
        </button>
      </KeptForm>
      <Fold title="Send it back for changes">
        <KeptForm
          action={`${api}/return`}
          className={`${CARD} max-w-xl`}
          comesBack
          ends
        >
          {step}
          <Note label="What has to change" required />
          <button className={BUTTON} type="submit">
            Send it back
          </button>
        </KeptForm>
      </Fold>
      <Fold title="Refuse">
        <KeptForm
          action={`${api}/refuse`}
          className={`${CARD} max-w-xl`}
          comesBack
          ends
        >
          {step}
          <Note label="Reason" required />
          <p>A refusal is final. The person who asked reads the reason.</p>
          <button className={BUTTON} type="submit">
            Refuse the request
          </button>
        </KeptForm>
      </Fold>
    </section>
  );
}

/** For the accounts office, once every step said yes. */
export function Receive({
  api,
  request,
}: Readonly<{ api: string; request: BudgetRequestPublic }>) {
  return request.can_receive ? (
    <KeptForm
      action={`${api}/receive`}
      className={`${CARD} max-w-xl`}
      comesBack
      ends
    >
      <Note label="Your reference or a note" most={100} />
      <button className={BUTTON} type="submit">
        Take it over
      </button>
    </KeptForm>
  ) : null;
}
