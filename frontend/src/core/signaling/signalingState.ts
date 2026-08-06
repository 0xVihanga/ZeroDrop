import { developmentWarn } from "../logger";

export type SignalingState =
  | "idle"
  | "connecting"
  | "open"
  | "joining"
  | "joined"
  | "peerAvailable"
  | "reconnecting"
  | "closed"
  | "failed";

const TRANSITIONS: Record<SignalingState, ReadonlySet<SignalingState>> = {
  idle: new Set<SignalingState>(["connecting", "closed"]),
  connecting: new Set<SignalingState>(["open", "reconnecting", "closed", "failed"]),
  open: new Set<SignalingState>(["joining", "reconnecting", "closed", "failed"]),
  joining: new Set<SignalingState>(["joined", "reconnecting", "closed", "failed"]),
  joined: new Set<SignalingState>(["peerAvailable", "reconnecting", "closed", "failed"]),
  peerAvailable: new Set<SignalingState>(["joined", "reconnecting", "closed", "failed"]),
  reconnecting: new Set<SignalingState>(["connecting", "open", "closed", "failed"]),
  closed: new Set<SignalingState>(["connecting"]),
  failed: new Set<SignalingState>(["connecting", "closed"]),
};

export function canTransitionSignaling(
  current: SignalingState,
  next: SignalingState,
): boolean {
  return current === next || TRANSITIONS[current].has(next);
}

export function transitionSignaling(
  current: SignalingState,
  next: SignalingState,
): SignalingState {
  if (canTransitionSignaling(current, next)) return next;
  developmentWarn("signaling.transition.ignored", { current, next });
  return current;
}
