import { developmentWarn } from "../logger";

export type TransferState =
  | "idle"
  | "preparing"
  | "waitingForPeer"
  | "connecting"
  | "transferring"
  | "paused"
  | "reconnecting"
  | "verifying"
  | "completed"
  | "cancelled"
  | "failed";

const TRANSITIONS: Record<TransferState, ReadonlySet<TransferState>> = {
  idle: new Set<TransferState>(["preparing", "waitingForPeer", "cancelled", "failed"]),
  preparing: new Set<TransferState>(["waitingForPeer", "connecting", "transferring", "cancelled", "failed"]),
  waitingForPeer: new Set<TransferState>(["preparing", "connecting", "cancelled", "failed"]),
  connecting: new Set<TransferState>(["preparing", "transferring", "cancelled", "failed"]),
  transferring: new Set<TransferState>(["paused", "reconnecting", "verifying", "cancelled", "failed"]),
  paused: new Set<TransferState>(["transferring", "reconnecting", "cancelled", "failed"]),
  reconnecting: new Set<TransferState>(["transferring", "paused", "verifying", "cancelled", "failed"]),
  verifying: new Set<TransferState>(["preparing", "transferring", "reconnecting", "completed", "cancelled", "failed"]),
  completed: new Set<TransferState>(),
  cancelled: new Set<TransferState>(),
  failed: new Set<TransferState>(),
};

export function canTransitionTransfer(
  current: TransferState,
  next: TransferState,
): boolean {
  return current === next || TRANSITIONS[current].has(next);
}

export function transitionTransfer(
  current: TransferState,
  next: TransferState,
): TransferState {
  if (canTransitionTransfer(current, next)) return next;
  developmentWarn("transfer.transition.ignored", { current, next });
  return current;
}
