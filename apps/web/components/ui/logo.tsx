// The Mercado Atlas mark: a hill under a rising sun, for a Kigali marketplace. Proposed, pending approval.
export function Logo({ withName = true }: { withName?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 text-ink">
      <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true" focusable="false">
        <rect width="32" height="32" rx="8" fill="var(--color-brand-800)" />
        <circle cx="21" cy="12" r="4.5" fill="var(--color-sun-400)" />
        <path d="M4 25 L12.5 13 L17 19 L20 15.5 L28 25 Z" fill="#ffffff" />
      </svg>
      {withName ? (
        <span className="text-lg font-bold tracking-tight">
          Mercado <span className="text-primary">Atlas</span>
        </span>
      ) : (
        <span className="sr-only">Mercado Atlas</span>
      )}
    </span>
  );
}
