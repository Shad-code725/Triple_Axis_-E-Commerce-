// A text field from a submitted form; a missing field or a file reads as empty.
export function value(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
}
