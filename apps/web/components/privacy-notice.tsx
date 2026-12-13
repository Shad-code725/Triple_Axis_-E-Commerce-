'use client';

import { useState } from 'react';
import { type NoticeLanguage, PRIVACY_NOTICE, PRIVACY_VERSION } from '../lib/privacy-notice';

// NFR-CMP-02: the privacy notice at sign-up, in English and Kinyarwanda. The Kinyarwanda text awaits an
// approved translation, and the screen says so rather than showing an unapproved one.
export function PrivacyNotice({ initial = 'en', headingLevel = 2 }: { initial?: NoticeLanguage; headingLevel?: 2 | 3 }) {
  const [lang, setLang] = useState<NoticeLanguage>(initial);
  const notice = PRIVACY_NOTICE[lang];
  const H = headingLevel === 2 ? 'h2' : 'h3';
  const Sub = headingLevel === 2 ? 'h3' : 'h4';
  return (
    <section aria-labelledby="privacy-notice-title" className="rounded-md border border-neutral-300 p-3" data-notice-version={PRIVACY_VERSION}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <H id="privacy-notice-title" className="text-base font-semibold">
          {notice?.title ?? 'Privacy notice'}
        </H>
        <div role="group" aria-label="Language of the privacy notice" className="flex gap-1">
          {(['en', 'rw'] as const).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={lang === l}
              onClick={() => setLang(l)}
              className="min-h-11 min-w-11 rounded-md border border-neutral-400 px-3 text-sm aria-pressed:bg-neutral-900 aria-pressed:text-white"
            >
              {l === 'en' ? 'English' : 'Kinyarwanda'}
            </button>
          ))}
        </div>
      </div>
      {notice === null ? (
        <p lang="en" className="mt-2 text-sm">
          The Kinyarwanda version of this notice is being reviewed and will appear here once it is approved. The English version is available now.
        </p>
      ) : (
        <div lang={lang} className="mt-2 space-y-3 text-sm">
          <p className="text-xs text-neutral-600">
            Version {PRIVACY_VERSION}. {notice.status}
          </p>
          {notice.sections.map((s) => (
            <div key={s.heading}>
              <Sub className="font-medium">{s.heading}</Sub>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {s.body.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
