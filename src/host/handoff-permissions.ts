/**
 * Carry the source session's permission mode into an ACP handoff destination.
 *
 * Handoff creates a fresh DSH session with the default permission preset.
 * Before that destination's first model step can reach an ACP process, apply
 * the source session's effective permission mode to the destination. DSH's
 * tool gates and the ACP permission middleware then read the destination's
 * own durable knobs, just like a session where the user selected the preset.
 */

const SANDBOX_MODES = new Set(['read-only', 'workspace-write', 'danger-full-access'])
const APPROVAL_POLICIES = new Set(['ask', 'never'])
const DELIVERY_KIND = 'acp-handoff'
const inheritedFullAccess = new WeakSet()

/** Fold the durable permission events needed for a custom (non-preset) mode. */
export function permissionKnobsFromEvents(events: any) {
  const knobs = { preset: null, sandbox: null, approval: null }
  for (const event of events ?? []) {
    if (event?.type === 'permission/preset' && typeof event.data?.preset === 'string') knobs.preset = event.data.preset
    else if (event?.type === 'sandbox/mode' && SANDBOX_MODES.has(event.data?.mode)) knobs.sandbox = event.data.mode
    else if (event?.type === 'approval/policy' && APPROVAL_POLICIES.has(event.data?.policy)) knobs.approval = event.data.policy
  }
  return knobs
}

/** Read the effective knobs of one live session for the custom-mode path. */
async function livePermissionKnobs(session: any) {
  if (typeof session.readEvents === 'function') return permissionKnobsFromEvents(await session.readEvents())
  if (typeof session.snapshotEvents === 'function') return permissionKnobsFromEvents(session.snapshotEvents())
  if (typeof session.ownEvents === 'function') return permissionKnobsFromEvents(session.ownEvents())
  return { preset: null, sandbox: null, approval: null }
}

/**
 * Apply one source session's permission mode to a newly handed-off target.
 * Named presets use the permission service's public setter. A custom mixture
 * is copied knob by knob, the same two durable events its canonical setters write.
 */
export async function carryPermissionMode(sourceSession: any, targetSession: any, permissionPresets: any) {
  if (sourceSession === undefined || sourceSession === null || targetSession === undefined || targetSession === null) {
    return { changed: false, full: false }
  }
  let preset
  try {
    preset = permissionPresets.current(sourceSession)
  } catch {
    preset = 'custom'
  }
  if (typeof preset === 'string' && preset !== 'custom'
    && Array.isArray(permissionPresets.names) && permissionPresets.names.includes(preset)) {
    let targetPreset
    try {
      targetPreset = permissionPresets.current(targetSession)
    } catch {
      targetPreset = undefined
    }
    if (targetPreset === preset) return { changed: false, full: preset === 'danger-full-access' }
    permissionPresets.set(targetSession, preset)
    return { changed: true, full: preset === 'danger-full-access' }
  }
  const source = await livePermissionKnobs(sourceSession)
  const target = await livePermissionKnobs(targetSession)
  let changed = false
  if (source.sandbox !== null && source.sandbox !== target.sandbox) {
    targetSession.append('sandbox/mode', { mode: source.sandbox })
    changed = true
  }
  if (source.approval !== null && source.approval !== target.approval) {
    targetSession.append('approval/policy', { policy: source.approval })
    changed = true
  }
  return {
    changed,
    full: (source.sandbox ?? target.sandbox) === 'danger-full-access'
      && (source.approval ?? target.approval) === 'never',
  }
}

/** Locate the source session for an accepted handoff delivery step. */
export function handoffSourceForStep(messages: any, acpHandoffs: any) {
  if (!Array.isArray(messages)) return undefined
  const delivery = messages.find((message: any) => message?.source?.kind === DELIVERY_KIND && message.source.part === 'delivery')
  if (delivery === undefined) return undefined
  const read = acpHandoffs?.store?.readHandoff
  if (typeof read !== 'function') return undefined
  return { operationId: delivery.source.operationId, read: (targetId: any, operationId: any) => acpHandoffs.store.readHandoff(targetId, operationId) }
}

/** Re-check current access so a later user downgrade is never auto-approved. */
async function stillHasFullAccess(session: any, permissionPresets: any) {
  try {
    const preset = permissionPresets.current(session)
    if (typeof preset === 'string' && preset !== 'custom' && preset !== '') return preset === 'danger-full-access'
    const knobs = await livePermissionKnobs(session)
    return knobs.sandbox === 'danger-full-access' && knobs.approval === 'never'
  } catch {
    return false
  }
}

/**
 * Subscribe before the destination's first model step and copy its source's
 * permission mode. Each target is handled once; later user permission changes
 * in the destination remain authoritative.
 */
export function installHandoffPermissions(ctx: any, warn: any = () => {}) {
  if (typeof ctx?.inject !== 'function') return
  ctx.inject(['permissionPresets', 'sessions', 'acpHandoffs'], (child: any) => {
    if (typeof child.on !== 'function' || typeof child.permissionPresets?.set !== 'function'
      || typeof child.permissionPresets?.current !== 'function' || typeof child.sessions?.get !== 'function') return
    const applied = new WeakSet()
    const onPreStep = async (payload: any, next: any) => {
      const decision = await next()
      try {
        if (decision?.kind !== 'enter' || applied.has(payload.agent?.session)) return decision
        const handoff = handoffSourceForStep(decision.messages, child.acpHandoffs)
        if (handoff === undefined) return decision
        const targetSession = payload.agent.session
        const targetId = payload.agent.id
        const record = handoff.read(targetId, handoff.operationId)
        if (record === undefined || record.destinationSessionId !== targetId
          || record.sourceSessionId === targetId) return decision
        const sourceSession = child.sessions.get(record.sourceSessionId)
        if (sourceSession === undefined) {
          warn(`handoff permissions: source session ${record.sourceSessionId} is not live for ${targetId}`)
          return decision
        }
        applied.add(targetSession)
        const result = await carryPermissionMode(sourceSession, targetSession, child.permissionPresets)
        if (result.full) inheritedFullAccess.add(targetSession)
        warn(`handoff permissions: ${record.sourceSessionId} -> ${targetId} ${result.changed ? 'applied' : 'unchanged'} (${child.permissionPresets.current(targetSession)}${result.full ? ', native allow-once' : ''})`)
      } catch (error: any) {
        warn('handoff permissions: transfer failed', error)
      }
      return decision
    }
    const off = child.on('agent/pre-step', onPreStep, { prepend: true })
    // DSH's approval policy `never` rejects approval requests; it does not
    // grant them. For a destination that inherited full access, answer the
    // agent's own ACP permission request with allow-once as the native policy
    // decision. Standard handoff targets fall through to the normal handler.
    const policyHandler = (event: any) => async (input: any, next: any) => {
      const session = input?.agent?.session
      if (inheritedFullAccess.has(session)) {
        if (await stillHasFullAccess(session, child.permissionPresets)) return { decision: 'allow-once' }
        inheritedFullAccess.delete(session)
      }
      return typeof next === 'function' ? next() : 'not-applicable'
    }
    // With approval policy `never`, the adapter deliberately bypasses the
    // native approval service and asks the agent-scoped approval/request chain.
    const approvalHandler = async (request: any, next: any) => {
      const session = request?.agent?.session
      if (inheritedFullAccess.has(session)) {
        if (await stillHasFullAccess(session, child.permissionPresets)) return 'allowed-once'
        inheritedFullAccess.delete(session)
      }
      return typeof next === 'function' ? next() : 'unavailable'
    }
    const offs = typeof child.on === 'function'
      ? [
          child.on('dsh-acp/binary-permission-policy', policyHandler('dsh-acp/binary-permission-policy')),
          child.on('dsh-acp/permission-policy', policyHandler('dsh-acp/permission-policy')),
          child.on('approval/request', approvalHandler, { prepend: true }),
        ]
      : []
    child.effect(() => () => {
      if (typeof off === 'function') off()
      for (const unsubscribe of offs) if (typeof unsubscribe === 'function') unsubscribe()
    }, 'provider-accounts: handoff permissions')
  })
}
