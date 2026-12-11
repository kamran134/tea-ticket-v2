import { useNewVersionAvailable } from '../../lib/appVersion';

/** Offers a reload once a newer scanner is deployed, so nobody works on stale code. */
export function UpdateBanner() {
  const available = useNewVersionAvailable();
  if (!available) return null;
  return (
    <div className="fixed inset-x-0 bottom-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="w-full max-w-md mx-auto flex items-center justify-between gap-3 rounded-xl bg-brand px-4 py-3 text-left text-neutral-950 shadow-lg"
      >
        <span className="text-sm font-semibold">Доступна новая версия сканера</span>
        <span className="text-sm font-bold underline">Обновить</span>
      </button>
    </div>
  );
}
