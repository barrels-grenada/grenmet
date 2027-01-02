import type { GuardBoardPost, GuardPerson } from "@barrelsgd/api-client";
import { BUTTON, FIELD, LINK } from "@/components/controls";
import { CARD, Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { nameOf } from "@/lib/guarding/words";
import { clock, when } from "@/lib/report-format";

interface Shared {
  airport: string;
  /** `/api/org/<org>/security` */
  api: string;
}

function Note({ label }: Readonly<{ label: string }>) {
  return (
    <label className="block">
      {label}
      <textarea className={FIELD} maxLength={1000} name="note" rows={3} />
      <span className="text-muted-foreground">
        Leave it empty when there is nothing to pass on. Everybody with a
        Security role can read it.
      </span>
    </label>
  );
}

const Airport = ({ airport }: Readonly<{ airport: string }>) => (
  <input name="shown" type="hidden" value={airport} />
);

export function LeavePost({
  airport,
  api,
  dutyId,
  who,
}: Readonly<Shared & { dutyId: string; who?: string }>) {
  return (
    <Fold title={who ? `Take ${who} off this post` : "Leave this post"}>
      <KeptForm
        action={`${api}/duties/${encodeURIComponent(dutyId)}/leave`}
        className={CARD}
        comesBack
      >
        <Airport airport={airport} />
        <Note label="What the next person has to know" />
        <button className={BUTTON} type="submit">
          {who ? "Take off the post" : "Leave the post"}
        </button>
      </KeptForm>
    </Fold>
  );
}

function Relieve({
  action,
  airport,
  officers,
}: Readonly<{
  action: string;
  airport: string;
  officers: GuardBoardPost["officers"];
}>) {
  const [only] = officers;
  return (
    <Fold
      title={
        officers.length === 1 ? `Relieve ${nameOf(only)}` : "Relieve somebody"
      }
    >
      <KeptForm action={action} className={CARD} comesBack>
        <Airport airport={airport} />
        {officers.length === 1 ? (
          <input name="relieves" type="hidden" value={only?.duty_id} />
        ) : (
          <label className="block">
            Who leaves
            <select className={FIELD} defaultValue="" name="relieves" required>
              <option value="">Choose…</option>
              {officers.map((officer) => (
                <option key={officer.duty_id} value={officer.duty_id}>
                  {nameOf(officer)}
                </option>
              ))}
            </select>
          </label>
        )}
        <Note label="What that person told you" />
        <button className={BUTTON} type="submit">
          Take over the post
        </button>
      </KeptForm>
    </Fold>
  );
}

function Place({
  action,
  airport,
  people,
}: Readonly<{ action: string; airport: string; people: GuardPerson[] }>) {
  return (
    <Fold title="Place somebody here">
      <KeptForm action={action} className={CARD} comesBack>
        <Airport airport={airport} />
        <label className="block">
          Person
          <select className={FIELD} defaultValue="" name="officer_id" required>
            <option value="">Choose…</option>
            {people.map((person) => (
              <option key={person.user_id} value={person.user_id}>
                {nameOf(person)}
              </option>
            ))}
          </select>
          <span className="text-muted-foreground">
            They leave the post they are at now.
          </span>
        </label>
        <button className={BUTTON} type="submit">
          Place at the post
        </button>
      </KeptForm>
    </Fold>
  );
}

/** One post: who is there, since when, and what this person may do about it. */
export function PostCard({
  airport,
  api,
  can,
  people,
  post,
}: Readonly<
  Shared & {
    can: ReadonlySet<string>;
    people: GuardPerson[];
    post: GuardBoardPost;
  }
>) {
  const base = `${api}/posts/${encodeURIComponent(post.id)}`;
  const mine = post.officers.some((officer) => officer.is_me);
  const others = post.officers.filter((officer) => !officer.is_me);
  const mayTake = !post.archived && can.has("guarding.duties.write") && !mine;
  const mayPlace = can.has("guarding.duties.assign");
  return (
    <li className="space-y-3 py-4">
      <h3 className="text-base font-semibold break-words">{post.name}</h3>
      {post.archived ? <p>Out of use.</p> : null}
      {post.officers.length === 0 ? <p>Nobody is here.</p> : null}
      <ul>
        {post.officers.map((officer) => (
          <li className="break-words" key={officer.duty_id}>
            {officer.is_me ? "You" : nameOf(officer)}, since{" "}
            {clock(officer.since)}
          </li>
        ))}
      </ul>
      {post.note ? (
        <p className="border-l-4 pl-3 break-words whitespace-pre-wrap">
          <span className="font-medium">
            Note from {when(post.note.written_at)}:
          </span>{" "}
          {post.note.text}
        </p>
      ) : null}
      <div className="flex flex-wrap items-start gap-2">
        {mayTake ? (
          <KeptForm action={`${base}/take`}>
            <Airport airport={airport} />
            <button className={LINK} type="submit">
              {others.length > 0 ? "Join this post" : "Take this post"}
              <span className="sr-only">: {post.name}</span>
            </button>
          </KeptForm>
        ) : null}
        {mayTake && others.length > 0 ? (
          <Relieve
            action={`${base}/take`}
            airport={airport}
            officers={others}
          />
        ) : null}
        {!post.archived && mayPlace && people.length > 0 ? (
          <Place action={`${base}/place`} airport={airport} people={people} />
        ) : null}
        {mayPlace
          ? others.map((officer) => (
              <LeavePost
                airport={airport}
                api={api}
                dutyId={officer.duty_id}
                key={officer.duty_id}
                who={nameOf(officer)}
              />
            ))
          : null}
      </div>
    </li>
  );
}
