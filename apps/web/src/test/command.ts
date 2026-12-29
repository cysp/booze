import { cellarCommand, type CommandReceipt } from "../../shared/cellar-command.ts";
export function savedCommand(
  init: RequestInit | undefined,
  revision: string,
  results: CommandReceipt["results"],
): Response {
  if (typeof init?.body !== "string") throw new TypeError("Missing save");
  const {
    command,
    arguments: { requestId },
  } = cellarCommand.parse(JSON.parse(init.body));
  return Response.json({ command, requestId, revision, results });
}
