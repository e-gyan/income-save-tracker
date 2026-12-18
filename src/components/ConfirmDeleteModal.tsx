import React from 'react';
import { ModalPortal } from './ModalPortal.tsx';

interface ConfirmDeleteModalProps {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ConfirmDeleteModal: React.FC<ConfirmDeleteModalProps> = ({
  isOpen,
  title,
  message,
  confirmLabel = 'Confirm Delete',
  onCancel,
  onConfirm,
}) => {
  if (!isOpen) return null;

  return (
    <ModalPortal
      isOpen={isOpen}
      onClose={onCancel}
      align="center"
      zIndexClass="z-[80]"
      backdropClassName="bg-slate-900/40 backdrop-blur-xs"
      ariaLabel={title}
    >
      <div
        className="w-full max-w-sm max-h-[86dvh] sm:max-h-[90vh] overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y rounded-xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="space-y-1.5">
          <h3 className="font-display text-base font-semibold text-slate-900">
            {title}
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed">{message}</p>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm();
              onCancel();
            }}
            className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-medium text-white hover:bg-rose-700"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </ModalPortal>
  );
};
