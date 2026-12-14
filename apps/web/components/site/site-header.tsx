import Link from 'next/link';
import { ButtonLink, Logo } from '../ui';

// The public header: the mark, the page's sections on wide screens, and the two ways in.
export function SiteHeader({ sections = [] }: { sections?: Array<{ href: string; label: string }> }) {
  return (
    <header className="sticky top-0 z-10 border-b border-line bg-surface/95 backdrop-blur">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-2 sm:px-6">
        <Link href="/" className="flex min-h-11 items-center no-underline">
          <Logo />
        </Link>
        {sections.length === 0 ? null : (
          <nav aria-label="On this page" className="hidden lg:block">
            <ul className="flex gap-6 text-sm font-semibold">
              {sections.map((s) => (
                <li key={s.href}>
                  <a href={s.href} className="flex min-h-11 items-center text-ink-muted no-underline hover:text-ink">
                    {s.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div className="flex items-center gap-1 sm:gap-2">
          <Link href="/sign-in" className="flex min-h-11 items-center px-2 text-sm font-semibold text-ink no-underline hover:underline">
            Sign in
          </Link>
          <ButtonLink href="/start" variant="primary">
            Register
          </ButtonLink>
        </div>
      </div>
    </header>
  );
}
