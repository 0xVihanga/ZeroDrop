export type TransferErrorCode =
  | "SIGNALING_CONNECTION_FAILED"
  | "SIGNALING_PROTOCOL_ERROR"
  | "ROOM_FULL"
  | "PEER_DISCONNECTED"
  | "RTC_NEGOTIATION_FAILED"
  | "ICE_FAILED"
  | "DATA_CHANNEL_FAILED"
  | "ENCRYPTION_FAILED"
  | "DECRYPTION_FAILED"
  | "INTEGRITY_FAILED"
  | "TRANSFER_CANCELLED"
  | "TRANSFER_TIMEOUT"
  | "SESSION_EXPIRED"
  | "SESSION_ALREADY_USED"
  | "PIN_VALIDATION_FAILED";

export class SessionError extends Error {
  readonly code: TransferErrorCode;
  readonly retryable: boolean;

  constructor(code: TransferErrorCode, message: string, retryable = true) {
    super(message);
    this.name = "SessionError";
    this.code = code;
    this.retryable = retryable;
  }
}

export function toSessionError(
  reason: unknown,
  fallbackCode: TransferErrorCode,
  fallbackMessage: string,
): SessionError {
  if (reason instanceof SessionError) return reason;
  return new SessionError(
    fallbackCode,
    reason instanceof Error && reason.message ? reason.message : fallbackMessage,
  );
}
