import type { LogLoad } from "@/lib/actions";

export function LogSelect({
  logs,
  logId,
}: Pick<Extract<LogLoad, { kind: "ok" }>, "logs" | "logId">) {
  return (
    <label className="block text-sm">
      Log
      <select
        className="bg-background block max-w-full rounded-md border px-2 py-1.5 text-sm"
        defaultValue={logId ?? ""}
        name="log"
      >
        {logs.map((log) => (
          <option key={log.id} value={log.id}>
            {log.name}
          </option>
        ))}
      </select>
    </label>
  );
}
