import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDirectory = path.join(
  process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".local", "share"),
  "DashBear",
  "research-kernel",
);
const configPath = path.join(dataDirectory, "config.json");

await fs.mkdir(dataDirectory, { recursive: true });
const dataReadmePath = path.join(dataDirectory, "README.md");
try {
  await fs.access(dataReadmePath);
} catch {
  await fs.writeFile(dataReadmePath, [
    "# DashBear 内核数据",
    "",
    "保存科研内核 SQLite 数据库、本机配置、日志和运行数据。",
    "",
  ].join("\n"), { encoding: "utf8", flag: "wx" });
}
try {
  await fs.access(configPath);
  console.log(`Local config already exists: ${configPath}`);
  console.log("No file was changed.");
  process.exit(0);
} catch {
  // Reserve the new token in a fresh config.
}

const config = {
  host: "127.0.0.1",
  port: 37621,
  databasePath: "",
  traceLogPath: "",
  runtime: {
    mode: "background",
    taskName: "DashBear Research Kernel",
  },
  callers: [
    {
      token: randomBytes(32).toString("hex"),
      callerId: "local-agent",
      kind: "external-agent",
    },
    {
      token: randomBytes(32).toString("hex"),
      callerId: "local-ui",
      kind: "user-ui",
    },
  ],
};

await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, {
  encoding: "utf8",
  flag: "wx",
  mode: 0o600,
});

console.log(`Created local config: ${configPath}`);
console.log("The bearer token is stored in the config file and is not printed here.");
