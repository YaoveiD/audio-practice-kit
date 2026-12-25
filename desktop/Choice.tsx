import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

type Props = {
  label: string;
  options: string[];
  selected: number;
  onSelect: (index: number) => void;
  placeholder?: string;
  disabled?: boolean;
  inline?: boolean;
  headings?: Record<number, string>;
};

export default function Choice({ label, options, selected, onSelect, placeholder, disabled, inline, headings }: Props) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [active, setActive] = useState(0);
  const open = () => {
    button.current!.focus();
    setActive(Math.max(0, selected));
    setMenu(button.current!.getBoundingClientRect());
  };
  const choose = (i: number) => {
    setMenu(null);
    if (inline) button.current!.blur();
    onSelect(i);
  };
  useLayoutEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const scroller = button.current!.closest('dialog, main');
    scroller?.addEventListener('scroll', close);
    window.addEventListener('resize', close);
    return () => {
      scroller?.removeEventListener('scroll', close);
      window.removeEventListener('resize', close);
    };
  }, [menu]);
  useLayoutEffect(() => {
    if (menu) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [menu, active, id]);

  const height = inline ? 340 : 224;
  const above = menu && menu.bottom + height > innerHeight && menu.top > innerHeight - menu.bottom;
  const right = menu && menu.left + menu.width / 2 > innerWidth / 2;
  return (
    <div className="choice">
      {!inline && <label htmlFor={`${id}-button`}>{label}</label>}
      <button ref={button} id={`${id}-button`} role="combobox" aria-label={label}
        disabled={disabled || !options.length} aria-expanded={!!menu} aria-controls={menu ? id : undefined}
        aria-activedescendant={menu ? `${id}-${active}` : undefined}
        onBlur={() => setMenu(null)} onClick={() => menu ? setMenu(null) : open()}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!menu) open();
            else setActive(Math.max(0, Math.min(options.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1))));
          } else if (menu && e.key === 'Home') setActive(0);
          else if (menu && e.key === 'End') setActive(options.length - 1);
          else if (menu && e.key === 'Escape') setMenu(null);
          else if (menu && (e.key === 'Enter' || e.key === ' ')) choose(active);
          else return;
          e.preventDefault();
        }}>
        <span>{options[selected] ?? placeholder}</span>
      </button>
      {menu && createPortal(
        <div className="choiceOptions" role="listbox" id={id} aria-label={label}
          onMouseDown={(e) => e.preventDefault()}
          style={{
            minWidth: menu.width,
            maxWidth: inline ? Math.min(420, (right ? menu.right : innerWidth - menu.left) - 12) : menu.width,
            maxHeight: Math.min(height, (above ? menu.top : innerHeight - menu.bottom) - 12),
            ...(right ? { right: innerWidth - menu.right } : { left: menu.left }),
            ...(above ? { bottom: innerHeight - menu.top + 5 } : { top: menu.bottom + 5 }),
          }}>
          {options.map((name, i) => (
            <Fragment key={i}>
              {headings?.[i] && <div className="choiceHeading" role="presentation">{headings[i]}</div>}
              <div id={`${id}-${i}`} role="option" aria-selected={i === selected}
                data-active={i === active} onMouseMove={() => setActive(i)} onClick={() => choose(i)}>
                {name}
              </div>
            </Fragment>
          ))}
        </div>,
        button.current!.closest('dialog') ?? document.body
      )}
    </div>
  );
}
