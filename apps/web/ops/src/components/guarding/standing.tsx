import type { Walked } from "@/lib/guarding/words";
import { count, nameOf, roundWords } from "@/lib/guarding/words";

export interface StandingData {
  patrols: (Walked & { key: string; name: string })[];
  posts: {
    key: string;
    name: string;
    note?: string | null;
    people: { name?: string | null; user_id: string }[];
  }[];
  reportsOpen?: number | null;
  reportsWritten?: number | null;
}

/** Who stands where and which rounds were walked: at a handover, or just before it. */
export function Standing({ data }: Readonly<{ data: StandingData }>) {
  const { patrols, posts, reportsOpen, reportsWritten } = data;
  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-semibold">Posts</h3>
        {posts.length === 0 ? <p>No posts are set up.</p> : null}
        <ul className="divide-y">
          {posts.map((post) => (
            <li className="py-2" key={post.key}>
              <p className="break-words">
                <span className="font-medium">{post.name}:</span>{" "}
                {post.people.length > 0
                  ? post.people.map(nameOf).join(", ")
                  : "nobody"}
              </p>
              {post.note ? (
                <p className="text-muted-foreground break-words whitespace-pre-wrap">
                  Note: {post.note}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className="font-semibold">Rounds</h3>
        {patrols.length === 0 ? <p>No patrols are set up.</p> : null}
        <ul className="divide-y">
          {patrols.map((patrol) => (
            <li className="py-2 break-words" key={patrol.key}>
              <span className="font-medium">{patrol.name}:</span>{" "}
              {roundWords(patrol)}
            </li>
          ))}
        </ul>
      </div>
      {typeof reportsOpen === "number" ? (
        <p>
          {typeof reportsWritten === "number"
            ? `${count(reportsWritten, "security report")} written in this shift. `
            : ""}
          {count(reportsOpen, "security report")} open at this airport.
        </p>
      ) : null}
    </div>
  );
}
