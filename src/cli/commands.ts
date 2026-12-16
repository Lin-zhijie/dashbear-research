import { cliOperations } from "../protocol/core-commands.js";

export function isRequired(command: string, key: string, required?: string[]) {
  return !!required?.includes(key) || (command === "handoff out" && ["summary", "state"].includes(key));
}

// The CLI help and desktop reference must agree on subcommands and long options.
export const commands: ReadonlyMap<string, string> = new Map(Object.entries(cliOperations).flatMap(([tool, command]) =>
  (command === "handoff" ? ["handoff in", "handoff out"] : [command]).map(name => [name, tool] as const)));
export const kebab = (name: string) => name.replace(/[A-Z]/g, c => "-" + c.toLowerCase());
