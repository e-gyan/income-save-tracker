import React, { useEffect, useId } from 'react';
import { createPortal } from 'react-dom';

export interface ModalPortalProps {
  /** Whether the modal is visible. Defaults to true when rendered conditionally. */
  isOpen?: boolean;
  /** Called when the user taps the backdrop or presses Escape (topmost modal only). */
  onClose?: () => void;
  /** Presentation style: bottom sheet on mobile + centered dialog on desktop ('sheet'), or centered on all screens ('center'). */
  align?: 'sheet' | 'center';
  /** Stacking z-index tier so nested pop-ups always appear cleanly above parent modals. */
  zIndexClass?: string;
  /** Optional custom backdrop tint / blur classes. */
  backdropClassName?: string;
  /** Accessible label for screen readers. */
  ariaLabel?: string;
  children: React.ReactNode;
}

// Track active modal stack so Escape only dismisses the topmost pop-up.
const activeModalStack: string[] = [];

/**
 * Renders pop-up modals directly onto document.body via React Portal.
 * Escapes scrolled tab containers, overflow clipping, and CSS transform stacking contexts
 * so tapping any card always opens its pop-up centered/anchored cleanly in the true screen viewport.
 */
export const ModalPortal: React.FC<ModalPortalProps> = ({
  isOpen = true,
  onClose,
  align = 'sheet',
  zIndexClass = 'z-[60]',
  backdropClassName = 'bg-slate-900/50 backdrop-blur-xs',
  ariaLabel,
  children,
}) => {
  const modalId = useId();

  useEffect(() => {
    if (!isOpen) return;
    activeModalStack.push(modalId);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && onClose) {
        const topId = activeModalStack[activeModalStack.length - 1];
        if (topId === modalId) {
          e.stopPropagation();
          onClose();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      const idx = activeModalStack.lastIndexOf(modalId);
      if (idx >= 0) {
        activeModalStack.splice(idx, 1);
      }
    };
  }, [isOpen, modalId, onClose]);

  if (!isOpen) return null;

  const alignClasses =
    align === 'center'
      ? 'items-center justify-center p-3 sm:p-4'
      : 'items-end sm:items-center justify-center p-0 sm:p-4';

  const content = (
    <div
      data-modal-portal="true"
      data-modal-align={align}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      className={`fixed inset-0 ${zIndexClass} flex ${alignClasses} ${backdropClassName} overflow-hidden overscroll-none modal-backdrop-in`}
      onClick={onClose}
    >
      {children}
    </div>
  );

  if (typeof document === 'undefined') {
    return content;
  }

  return createPortal(content, document.body);
};
