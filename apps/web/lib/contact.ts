// One box for a mobile number or an email address: anything with an @ is an email.
export function contactOf(value: string): { phone: string } | { email: string } | null {
  const v = value.trim();
  if (v === '') return null;
  return v.includes('@') ? { email: v } : { phone: v };
}
