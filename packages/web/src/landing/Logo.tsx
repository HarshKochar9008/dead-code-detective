/** The product's mark: a magnifying glass over a pair of code brackets, on an amber tile. */
export function LogoMark({ className = "size-8" }: Readonly<{ className?: string }>) {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className={`shrink-0 ${className}`}>
      <rect width="32" height="32" rx="8" fill="var(--l-amber)" />
      <circle cx="14" cy="14" r="7.25" fill="none" stroke="var(--l-on-amber)" strokeWidth="2.5" />
      <path d="M19.5 19.5L25 25" stroke="var(--l-on-amber)" strokeWidth="3" strokeLinecap="round" />
      <path d="M12 11.5L9.5 14l2.5 2.5M16 11.5l2.5 2.5-2.5 2.5" fill="none" stroke="var(--l-on-amber)" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The mark with the name beside it. */
export function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <LogoMark />
      <span className="text-[0.95rem] leading-none tracking-[-0.01em]">
        <span className="font-extrabold">Dead Code</span> <span className="font-medium text-[var(--l-muted)]">Detective</span>
      </span>
    </span>
  );
}
