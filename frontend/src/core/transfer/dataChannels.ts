export const TRANSFER_CHANNEL_LABELS = {
  control: "zerodrop-control",
  metadata: "zerodrop-metadata",
  transfer: "zerodrop-transfer",
  retry: "zerodrop-retry",
} as const;

export type TransferChannelRole = keyof typeof TRANSFER_CHANNEL_LABELS;

export interface TransferChannels {
  control: RTCDataChannel;
  metadata: RTCDataChannel;
  transfer: RTCDataChannel;
  retry: RTCDataChannel;
}

export function transferChannelRole(label: string): TransferChannelRole | null {
  const match = (Object.entries(TRANSFER_CHANNEL_LABELS) as Array<[
    TransferChannelRole,
    string,
  ]>).find(([, expected]) => expected === label);
  return match?.[0] ?? null;
}

export function allTransferChannels(
  channels: Partial<TransferChannels>,
): channels is TransferChannels {
  return Boolean(channels.control && channels.metadata && channels.transfer && channels.retry);
}
