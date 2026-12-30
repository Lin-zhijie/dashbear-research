import { dirname, join } from "node:path";
import { commands, kebab, isRequired } from "../src/cli/commands.ts";
import { build } from "esbuild";
import { z } from "zod";
import { readFile, writeFile, chmod, mkdir, readdir, copyFile } from "node:fs/promises";
import { registerOperations } from "../src/protocol/kernel-operations.ts";
import { agentCatalog } from "../src/protocol/agent-operations.ts";
import { cliOperations } from "../src/protocol/core-commands.ts";

// Collect the same declarations without a database, server, credentials or plugin host.
// Registration captures dependencies in callbacks. None of those callbacks run at build time.
const catalog = {};
registerOperations({
  registerTool(name, { title, inputSchema, outputSchema, description }) {
    if (!Object.hasOwn(cliOperations, name)) return;
    catalog[name] = {
      title, description,
      input: z.toJSONSchema(inputSchema, { io: "input" }),
      output: outputSchema ? z.toJSONSchema(outputSchema) : null,
    };
  },
}, { workspaceService: {} });
if (Object.keys(catalog).length !== Object.keys(cliOperations).length) throw Error("Incomplete CLI catalog");
const { version } = JSON.parse(await readFile("package.json", "utf8"));
const outfile = process.argv[2] ?? "dist/cli/dashbear.cjs";
await build({
  entryPoints: ["src/cli/main.ts"], outfile, bundle: true,
  format: "cjs", platform: "node", target: "node22", banner: { js: "#!/usr/bin/env node" },
  define: { CLI_CATALOG: JSON.stringify(catalog), CLI_VERSION: JSON.stringify(version) },
});
await chmod(outfile, 0o755);

const samples = {
  "topic create": "--input topic.json --json",
  "run reconcile": "--topic-id T --json",
  "handoff in": "--topic-id T --no-claim --json",
  "git log": "--topic-id T --json",
  "git show": "--topic-id T --commit a5a23c6 --json",
};
const reference = Array.from(commands, ([command, name]) => {
  const { title, description, input } = catalog[name];
  const flags = Object.entries(input.properties).filter(([key]) => key !== "direction").map(([key, field]) => ({
    name: "--" + kebab(key), type: field.type ?? "JSON",
    required: isRequired(command, key, input.required),
    description: [field.description, field.enum?.join(" / "), field.default !== undefined && "默认 " + JSON.stringify(field.default)]
      .filter(Boolean).join(" · "),
  }));
  const label = command === "handoff in" ? "接收课题交接" : command === "handoff out" ? "写入课题交接" : title;
  return { command, title: label ?? description.split(/[。；]/)[0], description, flags, examples: ["dashbear " + command + " " + (samples[command] ?? "--help")] };
});
await writeFile(join(dirname(outfile), "catalog.json"), JSON.stringify({ schemaVersion: 1, commands: reference }, null, 2) + "\n");

// New native threads can load definitions even if the service is temporarily offline.
await writeFile(join(dirname(outfile), "agent-tools.json"), JSON.stringify(agentCatalog({ workspaceService: {} })) + "\n");

// Copy data only. Building the desktop app must never load or run a plugin.
const catalogs = new URL("../distribution/expert-catalogs/", import.meta.url);
const destination = join(dirname(outfile), "experts");
await mkdir(destination, { recursive: true });
for (const file of (await readdir(catalogs)).sort()) {
  if (/^[a-z0-9][a-z0-9-]{0,47}\.json$/.test(file)) {
    await copyFile(new URL(file, catalogs), join(destination, file));
  }
}
