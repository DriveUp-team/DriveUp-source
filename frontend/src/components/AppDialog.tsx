import {
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import AppIcon from "./AppIcon";

export default function AppDialog({
  title,
  description,
  icon,
  compact = false,
  onCancel,
  children,
}: {
  title: string;
  description?: ReactNode;
  icon?: ComponentProps<typeof AppIcon>["name"];
  compact?: boolean;
  onCancel: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    heading.current?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      data-native-map-overlay
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-auto bg-ink/45 p-4 text-ink backdrop:bg-transparent"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <div className="grid min-h-full place-items-center">
        <div
          className={
            compact
              ? "w-full max-w-[17rem] rounded-[20px] bg-panel p-4 text-center shadow-xl"
              : "w-full max-w-sm rounded-card bg-panel p-5 shadow-xl"
          }
        >
          {icon && (
            <span className="mb-3 grid size-12 place-items-center rounded-2xl bg-route-soft text-route">
              <AppIcon name={icon} size={24} />
            </span>
          )}
          <h2
            id={titleId}
            ref={heading}
            tabIndex={-1}
            className={
              compact
                ? "break-keep text-base font-bold leading-snug focus:outline-none"
                : "text-[22px] leading-tight font-bold focus:outline-none"
            }
          >
            {title}
          </h2>
          {description && (
            <p
              id={descriptionId}
              className="mt-2 text-[15px] leading-6 text-sub"
            >
              {description}
            </p>
          )}
          <div className={compact ? "mt-3 grid gap-2" : "mt-5 grid gap-2"}>
            {children}
          </div>
        </div>
      </div>
    </dialog>
  );
}
