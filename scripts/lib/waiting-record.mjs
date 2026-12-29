// The "waiting for" record: one GitHub comment on an issue or pull request that
// says what it waits for when GitHub cannot know (a decision, a delivery, another
// change). A marker, one plain sentence and a JSON block, so people read it and
// scripts/agents/waiting.mjs parses it. There is one per number, edited in place.

export const MARKER = "<!-- waiting-for:v1 -->";
/** Who can be declared. The other answers (review, ci) are read from GitHub. */
export const DECLARED = ["owner", "agent", "dependency", "outside"];

const REASON_LIMIT = 200;
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const RECORD_BLOCK = /```json\n([\s\S]*?)\n```/u;
const LOGIN = /^[a-z\d](?:[a-z\d-]{0,38})$/iu;
const FULL_SHA = /^[0-9a-f]{40}$/u;
const FORBIDDEN = /[@`<>]/u;
const FIELDS = new Set(["at", "by", "for", "head", "number", "on", "reason"]);

// Control characters, line separators and every invisible format character: text
// that a person cannot see must not reach a terminal or an agent.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

/** Text from GitHub made safe for one terminal line. */
export function oneLine(text, limit = REASON_LIMIT) {
  const safe = String(text ?? "")
    .replace(UNSAFE, " ")
    .trim();
  return safe.length > limit ? `${safe.slice(0, limit - 1)}…` : safe;
}

const isNumber = (value) => Number.isInteger(value) && value > 0;

function problemsOfReason(reason) {
  if (typeof reason !== "string" || reason.trim() === "")
    return ["--reason is missing"];
  if (reason === oneLine(reason) && !FORBIDDEN.test(reason)) return [];
  return [
    `--reason must be one line of at most ${REASON_LIMIT} characters, without @, backticks, angle brackets, emoji or hidden characters`,
  ];
}

/** Why a record is not valid; an empty list when it is. */
export function problemsOf(record) {
  if (record === null || typeof record !== "object") return ["not an object"];
  const problems = Object.keys(record)
    .filter((key) => !FIELDS.has(key))
    .map((key) => `unknown field ${oneLine(key, 40)}`);
  if (!isNumber(record.number)) problems.push("number is missing");
  if (Number.isNaN(Date.parse(record.at ?? ""))) problems.push("at is missing");
  // Who declared it. The comment's own author stays the first one who wrote it.
  if (!LOGIN.test(record.by ?? "")) problems.push("by is missing");
  if (record.head !== undefined && !FULL_SHA.test(record.head))
    problems.push("head must be a full commit sha");
  if (record.for === null) return problems;
  if (!DECLARED.includes(record.for))
    problems.push(`--for must be one of ${DECLARED.join(", ")}`);
  if (record.for === "dependency" && !isNumber(record.on))
    problems.push("a dependency needs --on <number>");
  if (record.for !== "dependency" && record.on !== undefined)
    problems.push("--on belongs to --for dependency");
  if (record.on !== undefined && record.on === record.number)
    problems.push("it cannot wait for itself");
  return [...problems, ...problemsOfReason(record.reason)];
}

function sentence(record) {
  if (record.for === null) return "**Waiting for:** nothing declared.";
  const who =
    record.for === "dependency" ? `#${record.on} to land` : record.for;
  return `**Waiting for:** ${who}: ${record.reason}`;
}

export function formatRecord(record) {
  const problems = problemsOf(record);
  if (problems.length > 0) throw new Error(problems.join("; "));
  return `${MARKER}\n${sentence(record)}\n\n\`\`\`json\n${JSON.stringify(record, null, 2)}\n\`\`\`\n`;
}

/** Only people with write access count, never a bot or a passer-by. */
const trusted = (comment) =>
  TRUSTED.has(comment?.author_association) &&
  comment.user?.type !== "Bot" &&
  !comment.user?.login?.endsWith("[bot]");

function parse(body, number) {
  // A comment edited in the browser comes back with Windows line endings.
  const block = RECORD_BLOCK.exec(body.replaceAll("\r\n", "\n"));
  if (!block) return null;
  try {
    const record = JSON.parse(block[1]);
    return problemsOf(record).length === 0 && record.number === number
      ? record
      : null;
  } catch {
    return null;
  }
}

/**
 * The newest record among an issue's comments: {author, id, record, url}. `record` is null when
 * that comment does not parse, so a damaged one is reported and not passed over.
 * The marker has to open the comment: a quoted record is not a record.
 */
export function findRecord(comments, number) {
  const mine = comments
    .filter((c) => trusted(c) && (c.body ?? "").startsWith(MARKER))
    .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)))
    .at(-1);
  if (!mine) return null;
  return {
    author: oneLine(mine.user?.login, 40),
    id: mine.id,
    record: parse(mine.body, number),
    url: oneLine(mine.html_url),
  };
}
