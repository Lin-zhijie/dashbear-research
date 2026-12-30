// Only the current connection's short-lived local capability is needed.
const workbenchRequest = require("../../../shared/workbench-request.cjs");

async function main([name, input]) {
  const list = !name || name === "list" || name === "--help";
  if (input === "-") {
    input = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      input += chunk;
      if (Buffer.byteLength(input) > 1_048_576) throw Error("工具参数过大。");
    }
  }
  const reply = await workbenchRequest({ name, list, arguments: JSON.parse(input || "{}") });
  if (reply.isError) process.exitCode = 1;
  console.log(JSON.stringify(reply.structuredContent ?? reply));
}

main(process.argv.slice(2)).catch(() => {
  process.exitCode = 1;
  console.error("未收到工作台回执。请核对 JSON 参数、当前连接与原操作结果，勿重复写入。");
});
