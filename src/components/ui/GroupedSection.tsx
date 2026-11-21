"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { triggerHaptic } from "@/lib/haptics";

export interface GroupedSectionProps {
  title?: string;
  footer?: string;
  children: ReactNode;
  className?: string;
  rightLabel?: ReactNode;
}

export function GroupedSection({
  title,
  footer,
  children,
  className = "",
  rightLabel,
}: GroupedSectionProps) {
  return (
    <section className={className}>
      {(title || rightLabel) && (
        <div className="mb-2 flex items-center justify-between px-4">
          {title ? (
            <h2 className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
              {title}
            </h2>
          ) : (
            <span />
          )}
          {rightLabel && (
            <div className="text-xs font-medium text-[var(--text-secondary)]">
              {rightLabel}
            </div>
          )}
        </div>
      )}
      <div className="overflow-hidden rounded-[24px] border border-[var(--border-hairline)] bg-[var(--surface-2)] divide-y divide-[var(--border-hairline)]">
        {children}
      </div>
      {footer && (
        <p className="mt-2 px-4 text-xs leading-relaxed text-[var(--text-muted)]">
          {footer}
        </p>
      )}
    </section>
  );
}

export interface GroupedRowProps {
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  href?: string;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}

export function GroupedRow({
  leading,
  title,
  subtitle,
  trailing,
  href,
  onClick,
  disabled = false,
  className = "",
}: GroupedRowProps) {
  const rowContent = (
    <div className="flex min-h-[52px] w-full items-center gap-3 px-4 py-3 text-left">
      {leading && (
        <div className="flex shrink-0 items-center justify-center text-[var(--text-primary)]">
          {leading}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-medium leading-snug text-[var(--text-primary)]">
          {title}
        </div>
        {subtitle && (
          <div className="mt-0.5 text-[13px] leading-snug text-[var(--text-secondary)]">
            {subtitle}
          </div>
        )}
      </div>
      {trailing && (
        <div className="flex shrink-0 items-center gap-1.5 text-[var(--text-secondary)]">
          {trailing}
        </div>
      )}
    </div>
  );

  if (href) {
    return (
      <Link
        href={href}
        onClick={() => triggerHaptic("light")}
        className={`block w-full transition-colors duration-150 hover:bg-[var(--surface-3)] active:bg-[var(--surface-3)] ${className}`.trim()}
      >
        {rowContent}
      </Link>
    );
  }

  if (onClick) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          triggerHaptic("light");
          onClick();
        }}
        className={`block w-full cursor-pointer transition-colors duration-150 hover:bg-[var(--surface-3)] active:bg-[var(--surface-3)] disabled:cursor-not-allowed disabled:opacity-50 ${className}`.trim()}
      >
        {rowContent}
      </button>
    );
  }

  return <div className={className}>{rowContent}</div>;
}
