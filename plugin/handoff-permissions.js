const SANDBOX_MODES = /* @__PURE__ */ new Set(["read-only", "workspace-write", "danger-full-access"]);
const APPROVAL_POLICIES = /* @__PURE__ */ new Set(["ask", "never"]);
const DELIVERY_KIND = "acp-handoff";
const inheritedFullAccess = /* @__PURE__ */ new WeakSet();
function permissionKnobsFromEvents(events) {
  const knobs = { preset: null, sandbox: null, approval: null };
  for (const event of events ?? []) {
    if (event?.type === "permission/preset" && typeof event.data?.preset === "string") knobs.preset = event.data.preset;
    else if (event?.type === "sandbox/mode" && SANDBOX_MODES.has(event.data?.mode)) knobs.sandbox = event.data.mode;
    else if (event?.type === "approval/policy" && APPROVAL_POLICIES.has(event.data?.policy)) knobs.approval = event.data.policy;
  }
  return knobs;
}
async function livePermissionKnobs(session) {
  if (typeof session.readEvents === "function") return permissionKnobsFromEvents(await session.readEvents());
  if (typeof session.snapshotEvents === "function") return permissionKnobsFromEvents(session.snapshotEvents());
  if (typeof session.ownEvents === "function") return permissionKnobsFromEvents(session.ownEvents());
  return { preset: null, sandbox: null, approval: null };
}
async function carryPermissionMode(sourceSession, targetSession, permissionPresets) {
  if (sourceSession === void 0 || sourceSession === null || targetSession === void 0 || targetSession === null) {
    return { changed: false, full: false };
  }
  let preset;
  try {
    preset = permissionPresets.current(sourceSession);
  } catch {
    preset = "custom";
  }
  if (typeof preset === "string" && preset !== "custom" && Array.isArray(permissionPresets.names) && permissionPresets.names.includes(preset)) {
    let targetPreset;
    try {
      targetPreset = permissionPresets.current(targetSession);
    } catch {
      targetPreset = void 0;
    }
    if (targetPreset === preset) return { changed: false, full: preset === "danger-full-access" };
    permissionPresets.set(targetSession, preset);
    return { changed: true, full: preset === "danger-full-access" };
  }
  const source = await livePermissionKnobs(sourceSession);
  const target = await livePermissionKnobs(targetSession);
  let changed = false;
  if (source.sandbox !== null && source.sandbox !== target.sandbox) {
    targetSession.append("sandbox/mode", { mode: source.sandbox });
    changed = true;
  }
  if (source.approval !== null && source.approval !== target.approval) {
    targetSession.append("approval/policy", { policy: source.approval });
    changed = true;
  }
  return {
    changed,
    full: (source.sandbox ?? target.sandbox) === "danger-full-access" && (source.approval ?? target.approval) === "never"
  };
}
function handoffSourceForStep(messages, acpHandoffs) {
  if (!Array.isArray(messages)) return void 0;
  const delivery = messages.find((message) => message?.source?.kind === DELIVERY_KIND && message.source.part === "delivery");
  if (delivery === void 0) return void 0;
  const read = acpHandoffs?.store?.readHandoff;
  if (typeof read !== "function") return void 0;
  return { operationId: delivery.source.operationId, read: (targetId, operationId) => acpHandoffs.store.readHandoff(targetId, operationId) };
}
async function stillHasFullAccess(session, permissionPresets) {
  try {
    const preset = permissionPresets.current(session);
    if (typeof preset === "string" && preset !== "custom" && preset !== "") return preset === "danger-full-access";
    const knobs = await livePermissionKnobs(session);
    return knobs.sandbox === "danger-full-access" && knobs.approval === "never";
  } catch {
    return false;
  }
}
function installHandoffPermissions(ctx, warn = () => {
}) {
  if (typeof ctx?.inject !== "function") return;
  ctx.inject(["permissionPresets", "sessions", "acpHandoffs"], (child) => {
    if (typeof child.on !== "function" || typeof child.permissionPresets?.set !== "function" || typeof child.permissionPresets?.current !== "function" || typeof child.sessions?.get !== "function") return;
    const applied = /* @__PURE__ */ new WeakSet();
    const onPreStep = async (payload, next) => {
      const decision = await next();
      try {
        if (decision?.kind !== "enter" || applied.has(payload.agent?.session)) return decision;
        const handoff = handoffSourceForStep(decision.messages, child.acpHandoffs);
        if (handoff === void 0) return decision;
        const targetSession = payload.agent.session;
        const targetId = payload.agent.id;
        const record = handoff.read(targetId, handoff.operationId);
        if (record === void 0 || record.destinationSessionId !== targetId || record.sourceSessionId === targetId) return decision;
        const sourceSession = child.sessions.get(record.sourceSessionId);
        if (sourceSession === void 0) {
          warn(`handoff permissions: source session ${record.sourceSessionId} is not live for ${targetId}`);
          return decision;
        }
        applied.add(targetSession);
        const result = await carryPermissionMode(sourceSession, targetSession, child.permissionPresets);
        if (result.full) inheritedFullAccess.add(targetSession);
        warn(`handoff permissions: ${record.sourceSessionId} -> ${targetId} ${result.changed ? "applied" : "unchanged"} (${child.permissionPresets.current(targetSession)}${result.full ? ", native allow-once" : ""})`);
      } catch (error) {
        warn("handoff permissions: transfer failed", error);
      }
      return decision;
    };
    const off = child.on("agent/pre-step", onPreStep, { prepend: true });
    const policyHandler = (event) => async (input, next) => {
      const session = input?.agent?.session;
      if (inheritedFullAccess.has(session)) {
        if (await stillHasFullAccess(session, child.permissionPresets)) return { decision: "allow-once" };
        inheritedFullAccess.delete(session);
      }
      return typeof next === "function" ? next() : "not-applicable";
    };
    const approvalHandler = async (request, next) => {
      const session = request?.agent?.session;
      if (inheritedFullAccess.has(session)) {
        if (await stillHasFullAccess(session, child.permissionPresets)) return "allowed-once";
        inheritedFullAccess.delete(session);
      }
      return typeof next === "function" ? next() : "unavailable";
    };
    const offs = typeof child.on === "function" ? [
      child.on("dsh-acp/binary-permission-policy", policyHandler("dsh-acp/binary-permission-policy")),
      child.on("dsh-acp/permission-policy", policyHandler("dsh-acp/permission-policy")),
      child.on("approval/request", approvalHandler, { prepend: true })
    ] : [];
    child.effect(() => () => {
      if (typeof off === "function") off();
      for (const unsubscribe of offs) if (typeof unsubscribe === "function") unsubscribe();
    }, "provider-accounts: handoff permissions");
  });
}
export {
  carryPermissionMode,
  handoffSourceForStep,
  installHandoffPermissions,
  permissionKnobsFromEvents
};
