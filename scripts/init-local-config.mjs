import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { configPath as resolveConfigPath } from "../shared/dashbear-home.cjs";

const configPath = resolveConfigPath();
const dataDirectory = path.dirname(configPath);

if (process.env.DASHBEAR_DEV_PROFILE) {
  const { validateDevelopmentEnvironment } = await import("../shared/development.cjs");
  validateDevelopmentEnvironment(process.env);
  const port = Number(process.env.DASHBEAR_DEV_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 37621) {
    throw Error("请通过 npm run desktop:dev 初始化开发配置。");
  }
}
await fs.mkdir(dataDirectory, { recursive: true, mode: 0o700 });
if (!process.env.DASHBEAR_KERNEL_CONFIG || process.env.DASHBEAR_DEV_PROFILE) {
  await fs.writeFile(path.join(dataDirectory, "README.md"), [
    "# DashBear 内核数据",
    "",
    "保存科研内核 SQLite 数据库、本机配置、日志和运行数据。",
    "",
  ].join("\n"), { encoding: "utf8", flag: "wx" }).catch(error => {
    if (error.code !== "EEXIST") throw error;
  });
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
  port: process.env.DASHBEAR_DEV_PROFILE ? Number(process.env.DASHBEAR_DEV_PORT) : 37621,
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
