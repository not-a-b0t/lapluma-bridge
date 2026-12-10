// DSH adapter. Keep native prompt receipts and mux envelopes intact: the bridge
// distinguishes rejected prompts from thrown transport errors, and snapshots from live events.
// Host selection, retries, conversation ownership and QQ sends are not adapter responsibilities.
export function createDshHost(client) {
  return Object.freeze({
    followSession: (...args) => client.events.follow(...args),
    forgetSession: (...args) => client.events.forget?.(...args),
    eventStream: (...args) => client.events.mux(...args),
    createWorkspace: (...args) => client.workspace.create(...args),
    renameWorkspace: (...args) => client.workspace.rename(...args),
    archiveSession: (...args) => client.workspace.archiveSession(...args),
    createSession: (...args) => client.sessions.create(...args),
    submitPrompt: (...args) => client.sessions.prompt(...args),
    listSessions: (...args) => client.sessions.list(...args),
    selectModel: (...args) => client.sessions.selectModel(...args),
    describeSettings: (...args) => client.settings.describe(...args),
    updateSettings: (...args) => client.settings.update(...args),
    listPresets: (...args) => client.agentPresets.list(...args),
    stopSessionWork: (...args) => client.stopSessionWork(...args),
    respond: (...args) => client.respond(...args),
    async fetchModelCatalog() {
      // The pinned client has no current catalog method. Legacy RPC fallback is only for protocol incompatibility.
      try {
        return await client.callUnary('session.modelCatalog', {});
      } catch (error) {
        const message = String(error?.message ?? error);
        if (!/not.?found|unknown|unsupported|404|invalid server-response/i.test(message)) throw error;
        return client.callUnary('session.models', {});
      }
    },
  });
}
