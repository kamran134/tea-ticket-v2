interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  /** null hides the cancel button (info dialogs with a single action). */
  cancelLabel?: string | null;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Подтвердить',
  cancelLabel = 'Отмена',
  danger = true,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onCancel} />
      <div data-testid="confirm-dialog" className="relative bg-white rounded-2xl shadow-xl w-full max-w-sm p-6 space-y-4">
        <h3 className="text-lg font-semibold text-gray-800">{title}</h3>
        <p className="text-sm text-gray-600">{message}</p>
        <div className="flex gap-3 justify-end pt-1">
          {cancelLabel !== null && (
          <button
            onClick={onCancel}
            data-testid="confirm-dialog-cancel"
            className="px-4 py-2 text-sm text-gray-600 bg-gray-100 rounded-xl hover:bg-gray-200 transition-colors"
          >
            {cancelLabel}
          </button>
          )}
          <button
            onClick={onConfirm}
            data-testid="confirm-dialog-ok"
            className={`px-4 py-2 text-sm rounded-xl transition-colors font-semibold ${
              danger
                ? 'bg-red-600 hover:bg-red-700 text-white'
                : 'bg-brand hover:bg-brand-hover text-neutral-950'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
