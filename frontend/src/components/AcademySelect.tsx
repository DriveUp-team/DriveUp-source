import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

export type AcademySelectOption<Value extends string> = {
  value: Value;
  label: string;
  disabled?: boolean;
  hint?: string;
};

export default function AcademySelect<Value extends string>({
  label,
  value,
  options,
  open,
  onOpenChange,
  onChange,
  alignEnd = false,
}: {
  label: string;
  value: Value;
  options: readonly AcademySelectOption<Value>[];
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onChange: (next: Value) => void;
  alignEnd?: boolean;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [active, setActive] = useState(0);
  const selected = options.findIndex((option) => option.value === value);
  const optionId = (index: number) => id + "-" + index;

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target)
      ) {
        onOpenChange(false);
      }
    }
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [open, onOpenChange]);

  useEffect(() => {
    const item = list.current?.children[active];
    if (!open || !list.current || !item) return;
    const view = list.current.getBoundingClientRect();
    const row = item.getBoundingClientRect();
    if (row.bottom > view.bottom)
      list.current.scrollTop += row.bottom - view.bottom;
    if (row.top < view.top) list.current.scrollTop += row.top - view.top;
  }, [open, active]);

  function show() {
    setActive(selected < 0 ? 0 : selected);
    onOpenChange(true);
  }

  function choose(index: number) {
    const option = options[index];
    if (!option || option.disabled) return;
    onChange(option.value);
    onOpenChange(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      if (!open) return; // The native button opens on click.
      event.preventDefault();
      choose(active);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (!open) {
      show();
      return;
    }
    const enabled = options.flatMap((option, index) =>
      option.disabled ? [] : [index],
    );
    const next =
      event.key === "Home"
        ? enabled[0]
        : event.key === "End"
          ? enabled[enabled.length - 1]
          : event.key === "ArrowDown"
            ? enabled.find((index) => index > active)
            : enabled.filter((index) => index < active).pop();
    if (next !== undefined) setActive(next);
  }

  return (
    <div
      className="academy-select"
      data-align-end={alignEnd || undefined}
      ref={root}
    >
      <button
        type="button"
        className="academy-select-trigger"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-controls={id}
        aria-expanded={open}
        aria-activedescendant={open ? optionId(active) : undefined}
        onClick={() => (open ? onOpenChange(false) : show())}
        onKeyDown={onKeyDown}
        onBlur={() => onOpenChange(false)}
      >
        {options[selected]?.label}
        <span aria-hidden="true" className="academy-select-chevron" />
      </button>
      {open && (
        <ul
          className="academy-select-list"
          data-native-map-overlay
          role="listbox"
          aria-label={label}
          ref={list}
          id={id}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={optionId(index)}
              role="option"
              aria-selected={option.value === value}
              aria-disabled={option.disabled || undefined}
              data-active={index === active || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <span>
                {option.label}
                {option.hint && <small>{option.hint}</small>}
              </span>
              {option.value === value && (
                <span className="academy-select-check" aria-hidden="true" />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
