import { useState } from 'react';
import { storePassFromLink } from '../../lib/scannerPass';

/**
 * "Paste the link from the organizer". Needed where a link cannot open the installed app
 * directly — on iPhone a home-screen app does not share storage with Safari.
 */
export function PassLinkForm({ onAdopted }: { onAdopted: () => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (storePassFromLink(value)) {
      setError('');
      onAdopted();
    } else {
      setError('Это не похоже на ссылку контролёра');
    }
  };

  return (
    <form onSubmit={submit} className="mt-5 pt-5 border-t border-gray-100 space-y-2" data-testid="pass-link-form">
      <p className="text-sm text-gray-600">Контролёр? Вставьте ссылку от организатора:</p>
      <input
        value={value}
        onChange={e => setValue(e.target.value)}
        placeholder="https://…/admin?pass=…"
        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
      />
      {error && <p className="text-xs text-red-600">{error}</p>}
      <button
        type="submit"
        disabled={!value.trim()}
        className="w-full py-2 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
      >
        Открыть сканер
      </button>
    </form>
  );
}
