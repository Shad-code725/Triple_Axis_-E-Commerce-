import Link from 'next/link';
import { Logo } from '../ui';

const columns = [
  { title: 'Get started', links: [{ href: '/start', label: 'Register' }, { href: '/sign-in', label: 'Sign in' }, { href: '/reset-password', label: 'Reset your password' }] },
  { title: 'Mercado Atlas', links: [{ href: '/#sides', label: 'Who it is for' }, { href: '/#how', label: 'How it works' }, { href: '/#trust', label: 'Trust and verification' }] },
  { title: 'Legal', links: [{ href: '/privacy', label: 'Privacy notice' }, { href: '/terms', label: 'Terms of use' }] },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-line bg-surface">
      <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-10 sm:px-6 md:grid-cols-[2fr_1fr_1fr_1fr]">
        <div className="flex flex-col gap-3">
          <Logo />
          <p className="max-w-xs text-sm text-ink-muted">A marketplace where verified sellers reach shoppers, businesses and enterprises from one account, starting in Kigali.</p>
        </div>
        {columns.map((c) => (
          <nav key={c.title} aria-label={c.title}>
            <h2 className="text-xs font-bold tracking-wide text-ink-muted uppercase">{c.title}</h2>
            <ul className="mt-2">
              {c.links.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="flex min-h-11 items-center text-sm text-ink no-underline hover:underline">
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
    </footer>
  );
}
