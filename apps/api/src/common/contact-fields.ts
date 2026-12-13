import { normaliseRwandanMobile } from '@mercado-atlas/shared';
import { z } from 'zod';

// Body fields shared by the routes that take a phone number or an email address.
export const phone = z
  .string()
  .max(32)
  .transform((value, ctx) => {
    const normal = normaliseRwandanMobile(value);
    if (normal === null) {
      ctx.addIssue({ code: 'custom', message: 'Enter a Rwandan mobile number (MTN or Airtel).' });
      return z.NEVER;
    }
    return normal;
  });

export const email = z
  .string()
  .trim()
  .max(254)
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address.' }));

// Exactly one of phone or email.
export const oneContact = (b: { phone?: string | undefined; email?: string | undefined }, ctx: z.RefinementCtx) => {
  if ((b.phone === undefined) === (b.email === undefined)) ctx.addIssue({ code: 'custom', path: ['phone'], message: 'Give either the mobile number or the email address.' });
};
