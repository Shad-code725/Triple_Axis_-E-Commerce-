'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useConsole } from '../../../../../components/site/console-shell';
import { Alert, Button, Card, Field } from '../../../../../components/ui';
import { api, summary, type Problem } from '../../../../../lib/api';
import { PHOTO_TYPES, PHOTOS_PER_PRODUCT, photoUrl, type Product, type ProductImage, sendPhoto } from '../../../../../lib/console';
import type { Editing } from './editor';

// A product's photos (FR-PLT-14; ADR 0009): up to 8, JPEG, PNG or WebP up to 5 MB. Each is checked when it
// is added (type, size, malware scan) and saved again without its location and camera data.
export function Photos({ editing }: { editing: Editing }) {
  const { seller, csrf } = useConsole();
  const { product, editable, apply, reload } = editing;
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [alt, setAlt] = useState('');
  const file = useRef<HTMLInputElement>(null);

  // The files are the seller's own, drafts included, so they are read with the organisation header.
  const ids = product.images.map((i) => i.id).join(',');
  useEffect(() => {
    let live = true;
    const made: string[] = [];
    void Promise.all(product.images.map(async (i) => [i.id, await photoUrl(product.id, i.id, seller.organisation_id)] as const)).then((pairs) => {
      const next: Record<string, string> = {};
      for (const [id, url] of pairs) if (url !== null) { next[id] = url; made.push(url); }
      if (live) setUrls(next);
    });
    return () => {
      live = false;
      for (const u of made) URL.revokeObjectURL(u);
    };
    // The list of photo ids decides what to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, product.id, seller.organisation_id]);

  async function add(e: FormEvent) {
    e.preventDefault();
    const chosen = file.current?.files?.[0];
    if (chosen === undefined) return setProblem({ status: 0, code: 'validation_failed', detail: 'Choose a photo to add.', errors: [], retryAfterSeconds: null });
    setBusy('add');
    const res = await sendPhoto(chosen, product.id, alt, seller.organisation_id, csrf);
    setBusy(null);
    setProblem(res.ok ? null : res.problem);
    if (apply(res, 'The photo is added.')) {
      setAlt('');
      if (file.current !== null) file.current.value = '';
    }
  }

  async function move(image: ProductImage, to: number) {
    setBusy(image.id);
    const res = await api<Product>('PATCH', `seller/products/${product.id}/images/${image.id}`, { sort_order: to }, csrf, seller.organisation_id, image.etag);
    setBusy(null);
    setProblem(res.ok ? null : res.problem);
    apply(res, 'The order is saved.');
  }

  async function describe(image: ProductImage, text: string) {
    setBusy(image.id);
    const res = await api<Product>('PATCH', `seller/products/${product.id}/images/${image.id}`, { alt_text: text }, csrf, seller.organisation_id, image.etag);
    setBusy(null);
    setProblem(res.ok ? null : res.problem);
    apply(res, 'The description is saved.');
  }

  async function remove(image: ProductImage, place: number) {
    setBusy(image.id);
    const res = await api('DELETE', `seller/products/${product.id}/images/${image.id}`, undefined, csrf, seller.organisation_id);
    setBusy(null);
    if (!res.ok) return setProblem(res.problem);
    setProblem(null);
    await reload(`Photo ${place} is removed.`);
  }

  const full = product.images.length >= PHOTOS_PER_PRODUCT;
  return (
    <Card title="Photos" description={`Up to ${PHOTOS_PER_PRODUCT}. The first is shown first. Optional for review.`}>
      {problem !== null ? <Alert>{summary(problem)}</Alert> : null}
      {product.images.length === 0 ? <p className="text-sm text-ink-muted">No photos yet.</p> : null}
      <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {product.images.map((image, i) => (
          <li key={image.id} className="flex flex-col gap-2 rounded-card border border-line p-3">
            <div className="flex aspect-square items-center justify-center overflow-hidden rounded-control bg-muted">
              {urls[image.id] === undefined ? (
                <span className="text-sm text-ink-muted">Loading photo {i + 1}…</span>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element -- a blob of the seller's own file, not a public image
                <img src={urls[image.id]} alt={image.alt_text === '' ? `Photo ${i + 1} of ${product.title}` : image.alt_text} className="size-full object-contain" />
              )}
            </div>
            <p className="text-sm text-ink-muted">
              Photo {i + 1}
              {image.width === null || image.height === null ? '' : ` · ${image.width} × ${image.height}`}
            </p>
            {editable ? <PhotoControls image={image} place={i + 1} last={i === product.images.length - 1} busy={busy === image.id} onMove={move} onDescribe={describe} onRemove={remove} /> : image.alt_text === '' ? null : <p className="text-sm">{image.alt_text}</p>}
          </li>
        ))}
      </ol>
      {editable && !full ? (
        <form method="post" onSubmit={(e) => void add(e)} className="flex flex-col gap-4 border-t border-line pt-4" noValidate>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="photo-file" className="text-sm font-semibold text-ink">
              Photo
            </label>
            <p id="photo-file-hint" className="text-sm text-ink-muted">
              JPEG, PNG or WebP, up to 5 MB.
            </p>
            <input id="photo-file" ref={file} type="file" accept={PHOTO_TYPES.join(',')} aria-describedby="photo-file-hint" className="min-h-11 text-sm file:mr-3 file:min-h-11 file:rounded-control file:border file:border-line-strong file:bg-surface file:px-3 file:font-semibold" />
          </div>
          <Field id="photo-alt" label="Describe the photo" hint="Optional. Read aloud to people who cannot see it, for example: the drill with its two batteries." value={alt} onChange={(e) => setAlt(e.target.value)} />
          <div>
            <Button type="submit" variant="secondary" busy={busy === 'add'}>
              Add the photo
            </Button>
          </div>
        </form>
      ) : null}
      {editable && full ? <p className="text-sm text-ink-muted">This product has {PHOTOS_PER_PRODUCT} photos, the most it can have. Remove one to add another.</p> : null}
    </Card>
  );
}

function PhotoControls({
  image,
  place,
  last,
  busy,
  onMove,
  onDescribe,
  onRemove,
}: {
  image: ProductImage;
  place: number;
  last: boolean;
  busy: boolean;
  onMove: (i: ProductImage, to: number) => Promise<void>;
  onDescribe: (i: ProductImage, text: string) => Promise<void>;
  onRemove: (i: ProductImage, place: number) => Promise<void>;
}) {
  const [text, setText] = useState(image.alt_text);
  return (
    <div className="flex flex-col gap-2">
      <Field id={`alt-${image.id}`} label={`Describe photo ${place}`} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        {text === image.alt_text ? null : (
          <Button variant="secondary" busy={busy} onClick={() => void onDescribe(image, text)}>
            Save
          </Button>
        )}
        {place === 1 ? null : (
          <Button variant="secondary" disabled={busy} onClick={() => void onMove(image, place - 2)} aria-label={`Move photo ${place} earlier`}>
            Earlier
          </Button>
        )}
        {last ? null : (
          <Button variant="secondary" disabled={busy} onClick={() => void onMove(image, place)} aria-label={`Move photo ${place} later`}>
            Later
          </Button>
        )}
        <Button variant="quiet" disabled={busy} onClick={() => void onRemove(image, place)} aria-label={`Remove photo ${place}`}>
          Remove
        </Button>
      </div>
    </div>
  );
}
