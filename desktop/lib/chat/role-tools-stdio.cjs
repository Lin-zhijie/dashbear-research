// 只转送本次连接的 MCP 字节，身份、插件路径与内核凭据均由聊天宿主持有。
const socket = require("node:net").connect(process.env.DASHBEAR_ROLE_PIPE);
socket.on("error", () => process.exit(1));
socket.on("close", () => process.exit());
socket.once("connect", () => {
  socket.write(process.env.DASHBEAR_ROLE_KEY + "\n");
  process.stdin.pipe(socket).pipe(process.stdout);
});
