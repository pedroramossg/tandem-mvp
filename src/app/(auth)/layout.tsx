import type { ReactNode } from "react";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="relative min-h-dvh w-full bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 h-[360px]"
        style={{ backgroundImage: "var(--halo-ambient)" }}
      />
      <main className="relative mx-auto flex min-h-dvh w-full max-w-md flex-col px-4 pt-[max(48px,calc(env(safe-area-inset-top)+28px))] pb-[max(28px,env(safe-area-inset-bottom))]">
        {children}
      </main>
    </div>
  );
}
