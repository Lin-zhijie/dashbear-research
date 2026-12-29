// A turn keeps its original workspace even when a user edits the next turn's bindings.
function protectSessionRuns(protectRuns) {
  const occupied = new Map();
  const renew = () => {
    if (!occupied.size || !protectRuns) return;
    const ids = [...new Set([...occupied.values()].flat())];
    if (ids.length) void protectRuns(ids).catch(() => {});
  };
  const timer = setInterval(renew, 30_000);
  timer.unref();
  function track(session) {
    if (!session?.sessionId) return;
    if (session.archived || !["replying", "needs_you"].includes(session.status)) {
      occupied.delete(session.sessionId);
      return;
    }
    const prior = occupied.get(session.sessionId) ?? [];
    const next = [...new Set([...prior, ...(session.runIds ?? []),
      ...(session.linkedRuns ?? []).map(item => item.id),
      session.currentRunId, session.linkedRunId, session.runId,
    ].filter(Boolean))];
    if (prior.length === next.length) return;
    occupied.set(session.sessionId, next);
    renew();
  }
  const reset = () => occupied.clear();
  return { track, reset, close() { clearInterval(timer); reset(); } };
}

module.exports = { protectSessionRuns };
