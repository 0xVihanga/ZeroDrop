import type { SessionError } from "../../core/errors";

export default function TransferError({
  error,
  onRestart,
}: {
  error: SessionError;
  onRestart: () => void;
}) {
  return (
    <div className="mt-5 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
      <p>{error.message}</p>
      <p className="mt-1 font-mono text-xs text-rose-600">{error.code}</p>
      <button
        type="button"
        onClick={onRestart}
        className="mt-3 rounded-xl bg-rose-700 px-4 py-2 font-semibold text-white transition hover:bg-rose-800"
      >
        Restart transfer
      </button>
    </div>
  );
}
