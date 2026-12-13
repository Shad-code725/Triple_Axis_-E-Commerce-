// The privacy notice shown at sign-up (NFR-CMP-02, TC-NFR-CMP-02). The approved text, in plain English and
// Kinyarwanda, comes from counsel; until then this is a draft that only lists what sign-up actually
// collects and why (NFR-CMP-04). The version is sent with the sign-up, and the API refuses one it does not
// hold as current (PRIVACY_VERSION and TERMS_VERSION), so the consent row names the text the person saw.
// Do not write a Kinyarwanda version here: it needs an approved translation (ADR 0007).
export const PRIVACY_VERSION = 'draft';
export const TERMS_VERSION = 'draft';

export interface NoticeSection {
  heading: string;
  body: string[];
}

export interface Notice {
  title: string;
  status: string;
  sections: NoticeSection[];
}

export type NoticeLanguage = 'en' | 'rw';

export const PRIVACY_NOTICE: Record<NoticeLanguage, Notice | null> = {
  en: {
    title: 'Privacy notice',
    status: 'Draft. The approved notice replaces this text before launch.',
    sections: [
      {
        heading: 'What we ask for when you sign up',
        body: [
          'Your name.',
          'A mobile number, an email address, or both, so you can sign in and we can send you sign-in and reset codes.',
          'A password. We keep only a one-way hash of it, never the password itself.',
          'That you are 18 or older. We do not ask for your date of birth.',
          'For a business, seller or enterprise account: the name of the organisation.',
          'Whether you want offers by SMS or email. Both are off unless you turn them on.',
        ],
      },
      {
        heading: 'Why we need it',
        body: [
          'To create your account, keep it secure and let you sign in.',
          'To send the codes that check your mobile number and reset your password.',
          'To send offers only if you agreed to them. You can stop them at any time in your account.',
        ],
      },
      {
        heading: 'Your record of consent',
        body: ['We keep a record of what you agreed to, which version of this notice you saw, and when.'],
      },
    ],
  },
  // Awaiting an approved Kinyarwanda text (NFR-CMP-02).
  rw: null,
};
