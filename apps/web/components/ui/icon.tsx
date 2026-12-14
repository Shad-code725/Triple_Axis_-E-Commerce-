// Small status icons drawn in SVG, so they add nothing to the text a screen reader or a test reads.
export type IconName = 'info' | 'success' | 'warning' | 'danger' | 'neutral';

export function StatusIcon({ name, className = 'size-5' }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={`shrink-0 ${className}`} aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
      <circle cx="10" cy="10" r="8.25" />
      {name === 'success' ? <path d="M6.5 10.5l2.3 2.3 4.7-5" strokeLinejoin="round" /> : null}
      {name === 'info' ? (
        <>
          <path d="M10 9v5" />
          <circle cx="10" cy="6.3" r="0.6" fill="currentColor" />
        </>
      ) : null}
      {name === 'warning' || name === 'danger' ? (
        <>
          <path d="M10 5.8v5" />
          <circle cx="10" cy="13.9" r="0.6" fill="currentColor" />
        </>
      ) : null}
      {name === 'neutral' ? <circle cx="10" cy="10" r="1.6" fill="currentColor" /> : null}
    </svg>
  );
}
