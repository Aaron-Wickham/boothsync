import { useImperativeHandle, useLayoutEffect, useRef, type ButtonHTMLAttributes, type Ref } from "react";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  /** Disables the button and shows `busyLabel` in place of the children. */
  busy?: boolean;
  busyLabel?: string;
  ref?: Ref<HTMLButtonElement>;
}

const cls = (...p: (string | false | undefined)[]) => p.filter(Boolean).join(" ");

/** `.btn`, a pill: secondary by default; one `primary` on a screen. md is the 32px control height. An icon goes before the words. */
export function Button({ variant = "secondary", size = "md", busy, busyLabel, className, disabled, children, type = "button", ref, ...rest }: ButtonProps) {
  const el = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref, () => el.current!, []);
  // a button that turns itself off while it works drops the keyboard's focus to the page: give it back when it is on again
  const off = !!(disabled || busy);
  const had = useRef(false);
  useLayoutEffect(() => {
    if (off) had.current = document.activeElement === el.current;
    else if (had.current) {
      had.current = false;
      if (document.activeElement === document.body) el.current?.focus();
    }
  }, [off]);
  return (
    <button {...rest} ref={el} type={type} className={cls("btn", variant !== "secondary" && variant, size !== "md" && size, className)} disabled={off} aria-busy={busy || undefined}>
      {busy && busyLabel ? busyLabel : children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  /** The accessible name, and the tooltip unless `title` says more (a shortcut). The child is one 16 px `Icon`. */
  label: string;
  variant?: "ghost" | "secondary";
  ref?: Ref<HTMLButtonElement>;
}

/** A 28px circle with an icon and no words. */
export function IconButton({ label, title = label, variant = "ghost", className, type = "button", ...rest }: IconButtonProps) {
  return <button {...rest} type={type} title={title} aria-label={label} className={cls("btn", variant === "ghost" ? "ghost" : "", "icon-btn", className)} />;
}
