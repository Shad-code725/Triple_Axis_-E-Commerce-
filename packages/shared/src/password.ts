// Password length bounds (ADR 0007), shared so the sign-up form and the API agree. No composition rules.
export const PASSWORD_LENGTH = { min: 10, max: 128 } as const;
