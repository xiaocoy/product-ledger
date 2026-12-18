import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

function isEnabledControl(element: HTMLElement | null): element is HTMLElement {
  if (!element) return false;
  try { return !element.matches(':disabled'); }
  catch { return !element.hasAttribute('disabled'); }
}

export default function Modal({
  title,
  description,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const titleId = useId();
  const descriptionId = useId();
  const container = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const element = container.current;
    const focusables = () => Array.from(
      element?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex="0"]') || [],
    ).filter(isEnabledControl);
    const autofocusTarget = element?.querySelector<HTMLElement>('[data-autofocus]') ?? null;
    const firstInput = Array.from(element?.querySelectorAll<HTMLElement>('input:not([disabled]), select:not([disabled])') || []).find(isEnabledControl) ?? null;
    const target = (isEnabledControl(autofocusTarget) ? autofocusTarget : null) || firstInput || focusables()[0] || element;
    target?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeRef.current();
      }
      if (event.key === 'Tab') {
        const items = focusables();
        if (!items.length) { event.preventDefault(); element?.focus(); return; }
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === element)) { event.preventDefault(); last.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', keydown);
    return () => {
      document.removeEventListener('keydown', keydown);
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined} ref={container} tabIndex={-1}>
        <div className="modal-heading">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description && <p id={descriptionId}>{description}</p>}
          </div>
          <button type="button" className="icon-button" aria-label="关闭弹窗" onClick={onClose}><X size={20} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}
