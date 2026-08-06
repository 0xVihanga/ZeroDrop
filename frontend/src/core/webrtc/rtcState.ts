import { developmentWarn } from "../logger";

export type RtcState =
  | "idle"
  | "preparing"
  | "waitingForPeer"
  | "creatingOffer"
  | "offerSent"
  | "receivingOffer"
  | "creatingAnswer"
  | "answerSent"
  | "connecting"
  | "connected"
  | "disconnected"
  | "failed"
  | "closed";

const TRANSITIONS: Record<RtcState, ReadonlySet<RtcState>> = {
  idle: new Set<RtcState>(["preparing", "closed"]),
  preparing: new Set<RtcState>(["waitingForPeer", "receivingOffer", "failed", "closed"]),
  waitingForPeer: new Set<RtcState>(["creatingOffer", "receivingOffer", "failed", "closed"]),
  creatingOffer: new Set<RtcState>(["offerSent", "failed", "closed"]),
  offerSent: new Set<RtcState>(["connecting", "connected", "creatingOffer", "failed", "closed"]),
  receivingOffer: new Set<RtcState>(["creatingAnswer", "failed", "closed"]),
  creatingAnswer: new Set<RtcState>(["answerSent", "failed", "closed"]),
  answerSent: new Set<RtcState>(["connecting", "connected", "receivingOffer", "failed", "closed"]),
  connecting: new Set<RtcState>(["connected", "disconnected", "creatingOffer", "receivingOffer", "failed", "closed"]),
  connected: new Set<RtcState>(["disconnected", "creatingOffer", "receivingOffer", "failed", "closed"]),
  disconnected: new Set<RtcState>(["connecting", "connected", "creatingOffer", "receivingOffer", "failed", "closed"]),
  failed: new Set<RtcState>(["closed"]),
  closed: new Set<RtcState>(),
};

export function canTransitionRtc(current: RtcState, next: RtcState): boolean {
  return current === next || TRANSITIONS[current].has(next);
}

export function transitionRtc(current: RtcState, next: RtcState): RtcState {
  if (canTransitionRtc(current, next)) return next;
  developmentWarn("rtc.transition.ignored", { current, next });
  return current;
}
