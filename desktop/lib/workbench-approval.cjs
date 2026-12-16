// A Codex MCP approval is a single-field form, not an ordinary numbered
// question. Extract the form separately so its arguments never enter chat.
const calling = /^\s*(?:[•▸▹▶‣▾]\s*)?(?:\d+ tool calls?\s*·\s*)?Calling\s+([\w.:-]+)/u;
function codexApproval(s, text, version) {
  if (s.kind !== "codex" || s.status !== "blocked") return;
  const lines = text.split(/\r?\n/).map((line) => line.trimEnd());
  const field = lines.findLastIndex((line) => /^\s*Field \d+\/\d+\b/.test(line));
  if (field < 0) return;
  const before = lines.slice(0, field);
  const call = before.findLastIndex((line) => calling.test(line));
  const form = lines
    .slice(field)
    .map((line) => line.trim())
    .filter(Boolean);
  const question = /^Allow the ([\w.:-]+) MCP server to run tool "([\w.:-]+)"\?$/.exec(form[1]);
  if (!question && !/^Allow the .*MCP server/.test(form[1]) && call < 0) return;
  const start = call >= 0 ? call : field;
  const body = lines.slice(0, start).join("\n");
  const fallback = { body, approval: { interactive: false } };
  if (!question || call < 0 || s.scrolled || !/^codex-cli 0\.177\.4$/.test(version)) return fallback;
  const [, server, tool] = question;
  const name = calling.exec(lines[call])[1];
  const options = form.slice(-3, -1);
  const cursor = options.findIndex((line) => line.startsWith("› "));
  const parameters = form.slice(2, -3);
  if (
    name !== server + "." + tool ||
    !/^Field 1\/1(?: \(1 required unanswered\))?$/.test(form[0]) ||
    form.at(-1) !== "enter to submit | esc to cancel" ||
    options.filter((line) => line.startsWith("› ")).length !== 1 ||
    !/^(?:› )?1\. Allow\s+Run the tool and continue$/.test(options[0]) ||
    !/^(?:› )?2\. Cancel\s+Cancel this tool call$/.test(options[1]) ||
    parameters.some((line) => /^(?:[›❯>→]\s*|\d+[.)]\s|Field \d+\/)|…|\.\.\./.test(line)) ||
    before.slice(call + 1).some((line) => /^[›•❯●]/.test(line))
  )
    return fallback;
  return {
    body,
    approval: { interactive: true, server, tool, parameters, cursor, original: form.join("\n") },
    // Cursor motion also changes the required-field hint. No other change
    // is expected between navigation and Enter.
    identity: [before, question[0], parameters],
  };
}
module.exports = { codexApproval, calling };
