import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Alert as UiAlert, Button as UiButton, ButtonLink } from './ui';

// The auth screens' form helpers, now drawn with the shared components in ./ui (Sprint 3 task 1).
export { Checkbox, Field } from './ui';

export function Button({ children, busy, ...rest }: { children: ReactNode; busy?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <UiButton type="submit" full busy={busy === true} {...rest}>
      {children}
    </UiButton>
  );
}

export function SecondaryButton({ children, ...rest }: { children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <UiButton variant="secondary" full {...rest}>
      {children}
    </UiButton>
  );
}

export function Alert({ children, tone = 'error' }: { children: ReactNode; tone?: 'error' | 'success' }) {
  return <UiAlert tone={tone === 'error' ? 'danger' : 'success'}>{children}</UiAlert>;
}

export function LinkButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <ButtonLink href={href} full>
      {children}
    </ButtonLink>
  );
}
