import type { Metadata } from 'next';
import Link from 'next/link';
import { SideIcon } from '../components/site/side-icon';
import { SiteFooter } from '../components/site/site-footer';
import { SiteHeader } from '../components/site/site-header';
import { Badge, ButtonLink, VerificationBadge } from '../components/ui';
import { ACCOUNT_TYPES } from '../lib/account-types';

export const metadata: Metadata = {
  title: 'Mercado Atlas · Buy and sell with verified businesses in Kigali',
  description: 'One marketplace for shoppers, businesses and enterprises in Kigali, with verified sellers and mobile money.',
};

// The landing page (Sprint 3): what Mercado Atlas is, who it is for and how to start. The words come from
// the Vision document and the SRS; there are no figures here until there are real ones to show.
const sections = [
  { href: '#sides', label: 'Who it is for' },
  { href: '#how', label: 'How it works' },
  { href: '#trust', label: 'Trust' },
];

const steps = [
  { title: 'Choose your account', body: 'Shopper, business buyer, seller or enterprise. Each gets the tools and checks that fit how it trades.', icon: 'check' as const },
  { title: 'Create it and confirm your number', body: 'Your name, a Rwandan mobile number or an email, and a password. We send a code to check the number.', icon: 'phone' as const },
  { title: 'Get verified', body: 'Businesses and enterprises upload their documents. An officer reviews them, and you can trade once verified.', icon: 'shield' as const },
];

const trust = [
  { title: 'Every business is checked', body: 'Sellers, business buyers and enterprises upload their registration and TIN certificates, and sellers and enterprises an ID as well. A verification officer approves or rejects each one with a written reason.' },
  { title: 'Unverified sellers cannot publish', body: 'Until a seller is verified, its listings stay in draft. The same lock applies to credit terms, requests for quotes and bids.' },
  { title: 'Your data is protected', body: "Documents are encrypted and only verification officers can open them. We follow Rwanda's law on the protection of personal data." },
];

export default function Landing() {
  return (
    <>
      <SiteHeader sections={sections} />
      <main>
        {/* Hero */}
        <section className="mx-auto grid w-full max-w-6xl items-center gap-10 px-4 py-12 sm:px-6 lg:grid-cols-[1.15fr_1fr] lg:py-20">
          <div className="flex flex-col gap-6">
            <p>
              <Badge tone="info">Starting in Kigali</Badge>
            </p>
            <h1 className="text-4xl font-bold tracking-tight text-ink sm:text-5xl lg:text-6xl">
              Shop, restock and procure in one <span className="text-primary">trusted</span> marketplace.
            </h1>
            <p className="max-w-xl text-lg text-ink-muted">
              Mercado Atlas connects verified sellers with shoppers, businesses and enterprises from one account, paid by mobile money. No phone calls to find stock, no cash trips.
            </p>
            <div className="flex flex-wrap gap-3">
              <ButtonLink href="/start" variant="primary">
                Get started
                <span aria-hidden="true">→</span>
              </ButtonLink>
              <ButtonLink href="#sides" variant="secondary">
                See who it is for
              </ButtonLink>
            </div>
          </div>
          <HeroPreview />
        </section>

        {/* The sides */}
        <section id="sides" aria-labelledby="sides-title" className="scroll-mt-20 border-y border-line bg-surface">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-14 sm:px-6">
            <div className="flex max-w-2xl flex-col gap-2">
              <h2 id="sides-title" className="text-3xl font-bold tracking-tight">
                One marketplace, four ways to use it
              </h2>
              <p className="text-ink-muted">Every side shares one catalogue, one stock count and one trust system, so a verified seller reaches all of them for the cost of one onboarding.</p>
            </div>
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {ACCOUNT_TYPES.map((t) => (
                <li key={t.value} className="flex flex-col gap-3 rounded-card border border-line bg-canvas p-5">
                  <span className="flex size-11 items-center justify-center rounded-control bg-brand-50 text-primary">
                    <SideIcon type={t.value} />
                  </span>
                  <h3 className="text-lg font-semibold">{t.label}</h3>
                  <p className="text-sm text-ink-muted">{t.purpose}</p>
                  <ul className="flex flex-col gap-1.5 text-sm">
                    {t.features.map((f) => (
                      <li key={f} className="flex gap-2">
                        <SideIcon type="check" className="mt-0.5 size-4 shrink-0 text-success" />
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* How it works */}
        <section id="how" aria-labelledby="how-title" className="mx-auto flex w-full max-w-6xl scroll-mt-20 flex-col gap-8 px-4 py-14 sm:px-6">
          <h2 id="how-title" className="text-3xl font-bold tracking-tight">
            How it works
          </h2>
          <ol className="grid gap-4 md:grid-cols-3">
            {steps.map((s, i) => (
              <li key={s.title} className="flex flex-col gap-3 rounded-card border border-line bg-surface p-5">
                <span className="flex items-center gap-3">
                  <span className="flex size-9 items-center justify-center rounded-full bg-primary text-sm font-bold text-on-primary">{i + 1}</span>
                  <SideIcon type={s.icon} className="size-5 text-primary" />
                </span>
                <h3 className="text-lg font-semibold">{s.title}</h3>
                <p className="text-sm text-ink-muted">{s.body}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* Trust */}
        <section id="trust" aria-labelledby="trust-title" className="scroll-mt-20 border-y border-line bg-surface">
          <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-14 sm:px-6 lg:grid-cols-[1fr_2fr]">
            <div className="flex flex-col gap-2">
              <h2 id="trust-title" className="text-3xl font-bold tracking-tight">
                Trade with businesses you can trust
              </h2>
              <p className="text-ink-muted">Verification is at the heart of Mercado Atlas.</p>
            </div>
            <ul className="grid gap-4 sm:grid-cols-3">
              {trust.map((t) => (
                <li key={t.title} className="flex flex-col gap-2">
                  <SideIcon type="shield" className="size-6 text-primary" />
                  <h3 className="font-semibold">{t.title}</h3>
                  <p className="text-sm text-ink-muted">{t.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Closing call to action */}
        <section className="mx-auto w-full max-w-6xl px-4 py-14 sm:px-6">
          <div className="flex flex-col items-start gap-5 rounded-card bg-brand-800 p-8 text-white sm:items-center sm:p-12 sm:text-center">
            <h2 className="text-3xl font-bold tracking-tight">Ready to start?</h2>
            <p className="max-w-xl text-brand-100">Choose the account that fits how you trade. It takes a few minutes, and businesses can start their verification straight away.</p>
            <div className="flex flex-wrap gap-3">
              <Link href="/start" className="inline-flex min-h-11 items-center justify-center rounded-control bg-sun-400 px-5 font-semibold text-ink no-underline hover:bg-sun-500">
                Get started
              </Link>
              <Link href="/sign-in" className="inline-flex min-h-11 items-center justify-center rounded-control border border-white/60 px-5 font-semibold text-white no-underline hover:bg-white/10">
                Sign in
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}

// An illustration of the product, labelled as an example: a verified seller's listing and an open request
// for quotes. The names come from the demo data, not from real businesses.
function HeroPreview() {
  return (
    <div className="relative mx-auto w-full max-w-md" aria-label="Example of Mercado Atlas screens" role="img">
      <div className="flex flex-col gap-4 rounded-card border border-line bg-surface p-5 shadow-sm">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold tracking-wide text-ink-muted uppercase">Example listing</span>
          <VerificationBadge status="verified" />
        </div>
        <div className="flex gap-4">
          <div className="flex size-16 shrink-0 items-center justify-center rounded-control bg-brand-50 text-primary">
            <SideIcon type="seller" className="size-8" />
          </div>
          <div className="flex flex-col">
            <span className="font-semibold">Cordless drill 18 V</span>
            <span className="text-sm text-ink-muted">Ikaze Hardware · Nyarugenge</span>
            <span className="mt-1 text-lg font-bold">RWF 68,000</span>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 text-center text-xs">
          <span className="rounded-control bg-muted p-2">Shoppers</span>
          <span className="rounded-control bg-muted p-2">Businesses</span>
          <span className="rounded-control bg-muted p-2">Enterprises</span>
        </div>
      </div>
      <div className="mt-4 ml-auto flex w-4/5 flex-col gap-2 rounded-card border border-line bg-surface p-4 shadow-sm sm:-mt-6 sm:mr-[-1rem]">
        <span className="text-xs font-bold tracking-wide text-ink-muted uppercase">Example request for quotes</span>
        <span className="font-semibold">Kitchen equipment for a hotel</span>
        <span className="flex items-center justify-between text-sm text-ink-muted">
          <span>Reverse auction</span>
          <Badge tone="warning">Closes in 2 days</Badge>
        </span>
      </div>
    </div>
  );
}
