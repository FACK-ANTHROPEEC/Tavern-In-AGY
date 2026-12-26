import { randomUUID } from 'node:crypto';
import type { SessionRuntime, TavernConfig } from './types.js';

export const RP_RELAY_CLAIM_TTL_MS = 90_000;
const MAX_REJECTED_RELAY_PANES = 20;

export interface RelayAuthorizationInput {
  paneId?: string;
  rpRelayToken?: string;
}

export interface RelayAuthorizationResult {
  authorized: boolean;
  /** True when `shared` was updated (e.g. persisting verifiedRelayPaneId) and must be saved. */
  sessionDirty: boolean;
  reason?: 'unbound_pane' | 'rejected_pane' | 'rp_not_bound';
}

function cleanId(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Issues a fresh RP relay lease when `/rp` binds a conversation window.
 * The immediately following `story_open_panel` call claims `pendingRpRelayClaim`
 * and hands the token exclusively to the newly bound RP side-pane.
 */
export function issueRpRelayLease(shared: SessionRuntime, now = Date.now()): string {
  const token = randomUUID();
  shared.activeRpRelayToken = token;
  shared.pendingRpRelayClaim = {
    token,
    expiresAt: now + RP_RELAY_CLAIM_TTL_MS,
  };
  shared.verifiedRelayPaneId = undefined;
  // Allow a window that was previously used unbound to become the authorized RP pane once `/rp` is run there.
  shared.rejectedRelayPaneIds = undefined;
  return token;
}

/**
 * Revokes desktop relay ownership when `/rp off` unbinds the active RP conversation.
 */
export function clearRpRelayLease(shared: SessionRuntime): void {
  shared.activeRpRelayToken = undefined;
  shared.pendingRpRelayClaim = undefined;
  shared.verifiedRelayPaneId = undefined;
}

/**
 * Consumes the short-lived `/rp` claim inside `story_open_panel` so only the RP window's
 * side-pane receives `rpRelayToken`, while manual side-pane opens in coding windows do not.
 */
export function claimPendingRpRelayToken(
  shared: SessionRuntime,
  now = Date.now(),
): { token?: string; dirty: boolean } {
  const claim = shared.pendingRpRelayClaim;
  if (!claim) return { dirty: false };
  shared.pendingRpRelayClaim = undefined;
  if (!claim.token || claim.expiresAt <= now) {
    return { dirty: true };
  }
  return { token: claim.token, dirty: true };
}

/**
 * Checks whether a desktop side-pane polling Companion Web or external IM inbound queues
 * is authorized to refresh desktop relay heartbeat and pop inbound messages.
 */
export function authorizeRelayPane(
  shared: SessionRuntime,
  config: TavernConfig,
  input: RelayAuthorizationInput,
): RelayAuthorizationResult {
  const paneId = cleanId(input.paneId);
  const rpRelayToken = cleanId(input.rpRelayToken);

  if (paneId && Array.isArray(shared.rejectedRelayPaneIds) && shared.rejectedRelayPaneIds.includes(paneId)) {
    return { authorized: false, sessionDirty: false, reason: 'rejected_pane' };
  }

  const requiresRpBinding = Boolean(config.directorMode || !config.statelessPerTurn);
  if (!requiresRpBinding) {
    return { authorized: true, sessionDirty: false };
  }

  if (rpRelayToken && shared.activeRpRelayToken && rpRelayToken === shared.activeRpRelayToken) {
    if (paneId && shared.verifiedRelayPaneId !== paneId) {
      shared.verifiedRelayPaneId = paneId;
      return { authorized: true, sessionDirty: true };
    }
    return { authorized: true, sessionDirty: false };
  }

  if (paneId && shared.verifiedRelayPaneId && paneId === shared.verifiedRelayPaneId) {
    return { authorized: true, sessionDirty: false };
  }

  // Backward compatibility for headless/legacy callers (and direct unit tests) that omit both
  // paneId and rpRelayToken; every desktop sidebar instance always supplies a non-empty paneId.
  if (!paneId && !rpRelayToken) {
    return { authorized: true, sessionDirty: false };
  }

  const hasBoundOwner = Boolean(shared.activeRpRelayToken || shared.verifiedRelayPaneId);
  return {
    authorized: false,
    sessionDirty: false,
    reason: hasBoundOwner ? 'unbound_pane' : 'rp_not_bound',
  };
}

/**
 * Promotes a desktop side-pane to verified relay owner once PreInvocation confirms
 * its staged turn landed inside an active `/rp` conversation (handles restarts without retyping `/rp`).
 */
export function verifyRelayPaneFromRpTurn(shared: SessionRuntime, paneId: string | undefined): boolean {
  const clean = cleanId(paneId);
  if (!clean) return false;
  let dirty = false;
  if (shared.verifiedRelayPaneId !== clean) {
    shared.verifiedRelayPaneId = clean;
    dirty = true;
  }
  if (Array.isArray(shared.rejectedRelayPaneIds) && shared.rejectedRelayPaneIds.includes(clean)) {
    const filtered = shared.rejectedRelayPaneIds.filter((id) => id !== clean);
    shared.rejectedRelayPaneIds = filtered.length > 0 ? filtered : undefined;
    dirty = true;
  }
  return dirty;
}

/**
 * Safety net: if a side-pane staged turn ever lands in an unbound (non-`/rp`) conversation,
 * immediately disqualify that pane from acting as a Companion/IM relay and record any
 * Companion send failure so the mobile PWA unblocks immediately.
 */
export function rejectUnboundRelayPane(
  shared: SessionRuntime,
  paneId: string | undefined,
  companionId: string | undefined,
  now = Date.now(),
): boolean {
  let dirty = false;
  const cleanPane = cleanId(paneId);
  if (cleanPane) {
    const existing = Array.isArray(shared.rejectedRelayPaneIds) ? shared.rejectedRelayPaneIds : [];
    if (!existing.includes(cleanPane)) {
      shared.rejectedRelayPaneIds = [...existing, cleanPane].slice(-MAX_REJECTED_RELAY_PANES);
      dirty = true;
    }
    if (shared.verifiedRelayPaneId === cleanPane) {
      shared.verifiedRelayPaneId = undefined;
      dirty = true;
    }
  }
  const cleanCompanion = cleanId(companionId);
  if (cleanCompanion) {
    shared.lastRejectedCompanionSend = {
      id: cleanCompanion,
      error: '当前电脑侧边栏所在的窗口未开启 /rp，请在电脑的 RP 对话窗口发送 /rp 后重试。',
      at: now,
    };
    dirty = true;
  }
  return dirty;
}
