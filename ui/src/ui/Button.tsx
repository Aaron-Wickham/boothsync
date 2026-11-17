import type { ButtonHTMLAttributes } from "react";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  /** Disables the button and shows `busyLabel` in place of the children. */
  busy?: boolean;
  busyLabel?: string;
}

const cls = (...p: (string | false | undefined)[]) => p.filter(Boolean).join(" ");

/** `.btn`: secondary by default (today's look); md is the 32px control height. */
export function Button({ variant = "secondary", size = "md", busy, busyLabel, className, disabled, children, type = "button", ...rest }: ButtonProps) {
  return (
    <button {...rest} type={type} className={cls("btn", variant !== "secondary" && variant, size !== "md" && size, className)} disabled={disabled || busy} aria-busy={busy || undefined}>
      {busy && busyLabel ? busyLabel : children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  /** The accessible name; icon-only buttons have no visible text. */
  label: string;
  variant?: "ghost" | "secondary";
}

export function IconButton({ label, variant = "ghost", className, type = "button", ...rest }: IconButtonProps) {
  return <button {...rest} type={type} aria-label={label} className={cls("btn", variant === "ghost" ? "ghost" : "", "icon-btn", className)} />;
}
