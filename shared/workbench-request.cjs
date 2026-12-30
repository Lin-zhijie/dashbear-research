const { connect } = require("node:net");

// One local operation. Never replay a write or fall back to another kernel.
module.exports = async function workbenchRequest(params) {
  const { DASHBEAR_ROLE_PIPE: address, DASHBEAR_ROLE_KEY: key } = process.env;
  if (!key || !address) throw Error("没有当前工作台连接。");
  const socket = connect(address);
  socket.once("connect", () => socket.write(key + "\n" + JSON.stringify(params) + "\n"));
  let data = "";
  socket.setEncoding("utf8");
  for await (const chunk of socket) data += chunk;
  if (!data) throw Error("工作台连接已中断，结果未确认。");
  return JSON.parse(data);
};
