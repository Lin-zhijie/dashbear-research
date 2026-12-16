const { promises: fs } = require("node:fs");

async function readJsonLines(filePath, limit) {
  try {
    const text = await fs.readFile(filePath, "utf8");
    return text
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-limit)
      .flatMap(line => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      })
      .reverse();
  } catch (error) {
    if (error && error.code === "ENOENT") return [];
    throw error;
  }
}

async function readInteractionHistory(config, limit = 100) {
  const safeLimit = Math.max(1, Math.min(Number(limit) || 100, 100));
  const [wire, application] = await Promise.all([
    readJsonLines(config.wireLogPath, safeLimit),
    readJsonLines(config.traceLogPath, safeLimit),
  ]);
  return {
    wire,
    application,
    paths: {
      wire: config.wireLogPath,
      application: config.traceLogPath,
    },
  };
}

module.exports = { readInteractionHistory };
