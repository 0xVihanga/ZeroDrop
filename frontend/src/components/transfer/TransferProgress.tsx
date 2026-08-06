interface TransferProgressProps {
  progress: number;
  speed: number;
  elapsedSeconds: number;
  estimatedRemainingSeconds: number | null;
  failed?: boolean;
  completed?: boolean;
}

function formatRate(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "0 B/s";
  const units = ["B/s", "KB/s", "MB/s", "GB/s"];
  const index = Math.min(Math.floor(Math.log(bytesPerSecond) / Math.log(1024)), units.length - 1);
  const value = bytesPerSecond / 1024 ** index;
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function formatTime(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  if (seconds < 60) return `${Math.max(0, Math.ceil(seconds))}s`;
  return `${Math.floor(seconds / 60)}m ${Math.ceil(seconds % 60)}s`;
}

export default function TransferProgress({
  progress,
  speed,
  elapsedSeconds,
  estimatedRemainingSeconds,
  failed = false,
  completed = false,
}: TransferProgressProps) {
  const percentage = Math.max(0, Math.min(100, Math.round(progress)));
  return (
    <div>
      <div
        className="mt-5 h-3 overflow-hidden rounded-full bg-slate-100"
        role="progressbar"
        aria-valuenow={percentage}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={`h-full rounded-full transition-all duration-300 ${failed ? "bg-rose-500" : completed ? "bg-emerald-500" : "bg-indigo-600"}`}
          style={{ width: `${percentage}%` }}
        />
      </div>
      <div className="mt-4 grid grid-cols-3 gap-3 text-xs text-slate-500 sm:text-sm">
        <span><strong className="block text-slate-700">{formatRate(speed)}</strong>Speed</span>
        <span className="text-center"><strong className="block text-slate-700">{formatTime(elapsedSeconds)}</strong>Elapsed</span>
        <span className="text-right"><strong className="block text-slate-700">{completed ? "0s" : formatTime(estimatedRemainingSeconds)}</strong>Remaining</span>
      </div>
    </div>
  );
}
