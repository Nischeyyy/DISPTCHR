import { useId, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';

export default function Modal({ title, onClose, children, size = 'md' }) {
  const sizes = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' };
  const ref = useRef(null);
  const titleId = useId();
  useLayoutEffect(() => {
    // Native modality keeps focus inside and returns it to the opener on close.
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      className={`m-auto w-[calc(100%-2rem)] ${sizes[size]} rounded-2xl border border-gray-200 bg-white shadow-xl backdrop:bg-black/50 backdrop:backdrop-blur-sm`}
    >
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <div className="flex shrink-0 items-center justify-between px-6 py-4 border-b border-gray-100">
          <h2 id={titleId} className="text-lg font-semibold text-gray-900">{title}</h2>
          <button type="button" aria-label="Close dialog" onClick={onClose}
            className="grid size-9 shrink-0 place-items-center rounded-full text-gray-600 hover:bg-gray-100 hover:text-gray-900 focus-visible:ring-2">
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="p-6 max-h-[80vh] overflow-y-auto overscroll-contain">{children}</div>
      </div>
    </dialog>
  );
}
