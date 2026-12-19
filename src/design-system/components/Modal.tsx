import React, { useEffect, useId } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { motionTokens } from '../tokens';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  maxWidthClass?: string;
}

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  maxWidthClass = 'sm:max-w-lg',
}) => {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: motionTokens.durationFast }}
            onClick={onClose}
            className="fixed inset-0 bg-[#142238]/40 backdrop-blur-[2px]"
          />

          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.985 }}
            transition={{
              duration: motionTokens.durationBase,
              ease: motionTokens.easeOut,
            }}
            className={[
              'relative z-10 w-full max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white border border-[#142238]/12 shadow-[0_20px_50px_rgba(20,34,56,0.16)] overflow-hidden',
              maxWidthClass,
            ].join(' ')}
          >
            <div className="px-5 sm:px-6 py-4 sm:py-5 border-b border-[#142238]/8 flex items-start justify-between gap-4 shrink-0">
              <div className="min-w-0">
                <h2
                  id={titleId}
                  className="text-base sm:text-lg font-semibold text-[#142238] tracking-[-0.015em]"
                >
                  {title}
                </h2>
                {subtitle && (
                  <p className="text-xs text-[#5F6B78] mt-1 truncate">
                    {subtitle}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-2 -mr-1 rounded-lg text-[#5F6B78] hover:text-[#142238] hover:bg-[#F7F7F3] transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#142238]/30"
                aria-label="Close dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 sm:px-6 py-5 text-sm text-[#202A36] leading-relaxed overflow-y-auto">
              {children}
            </div>

            {footer && (
              <div className="px-5 sm:px-6 py-4 bg-[#F7F7F3]/80 border-t border-[#142238]/8 flex flex-wrap items-center justify-end gap-2.5 shrink-0">
                {footer}
              </div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
