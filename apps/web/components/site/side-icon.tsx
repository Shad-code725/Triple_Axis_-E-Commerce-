import type { AccountType } from '../../lib/account-types';

// One simple line icon per account type, drawn in SVG and hidden from screen readers.
export function SideIcon({ type, className = 'size-6' }: { type: AccountType | 'shield' | 'phone' | 'check'; className?: string }) {
  const paths: Record<string, string> = {
    shopper: 'M6 8h12l-1 12H7L6 8Zm3 0V6a3 3 0 0 1 6 0v2',
    business_buyer: 'M4 10h16v10H4zM4 10l2-5h12l2 5M9 20v-5h6v5',
    seller: 'M3 9l2-5h14l2 5M3 9h18v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0V9Zm2 5v6h14v-6',
    enterprise: 'M4 21V5l8-3v19M12 9h8v12M7 8h2M7 12h2M7 16h2M15 13h2M15 17h2M2 21h20',
    shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3Zm-3 9l2 2 4-4',
    phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm3 15h2',
    check: 'M5 12l4 4 10-10',
  };
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[type]} />
    </svg>
  );
}
