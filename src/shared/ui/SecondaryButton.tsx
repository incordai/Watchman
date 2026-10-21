import type { ComponentPropsWithRef } from "react";

type Props = Omit<ComponentPropsWithRef<"button">, "className"> & {
  danger?: boolean;
};

export function SecondaryButton({
  danger = false,
  type = "button",
  children,
  ...props
}: Props) {
  return (
    // The app's button (`.btn`, styles/index.css).
    <button {...props} type={type} className={`btn btn-sm${danger ? " btn-danger" : ""}`}>
      {children}
    </button>
  );
}
