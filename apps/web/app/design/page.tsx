import { notFound } from 'next/navigation';
import { Alert, Badge, Button, ButtonLink, Card, Checkbox, EmptyState, Field, Logo, PageHeader, RadioCard, RecordList, Select, VerificationBadge, type VerificationStatus } from '../../components/ui';

// The design reference (Sprint 3 task 1): every token and shared component on one page, for review and for
// the accessibility checks in e2e/design.spec.ts. Served only where DESIGN_REFERENCE=1 (local and CI).
export const dynamic = 'force-dynamic';

const swatches: Array<{ name: string; token: string; text?: string }> = [
  { name: 'Primary', token: 'primary', text: 'on-primary' },
  { name: 'Brand 50', token: 'brand-50' },
  { name: 'Sun 400 (shop accent)', token: 'sun-400' },
  { name: 'Ink', token: 'ink', text: 'surface' },
  { name: 'Ink muted', token: 'ink-muted', text: 'surface' },
  { name: 'Canvas', token: 'canvas' },
  { name: 'Line', token: 'line' },
  { name: 'Success', token: 'success-tint' },
  { name: 'Warning', token: 'warning-tint' },
  { name: 'Danger', token: 'danger-tint' },
  { name: 'Info', token: 'info-tint' },
];

interface QueueRow {
  id: string;
  business: string;
  kind: string;
  age: string;
  due: string;
  overdue: boolean;
}
const queue: QueueRow[] = [
  { id: '1', business: 'Inzozi Hardware Ltd', kind: 'Seller · full', age: '26 h', due: '2 h overdue', overdue: true },
  { id: '2', business: 'Kimironko Fresh Foods', kind: 'Seller · full', age: '9 h', due: '15 h left', overdue: false },
  { id: '3', business: 'Nyarutarama Clinic', kind: 'Enterprise · full', age: '3 h', due: '21 h left', overdue: false },
];
const statuses: VerificationStatus[] = ['unverified', 'pending', 'verified', 'rejected', 'suspended'];

export default function DesignReference() {
  if (process.env.DESIGN_REFERENCE !== '1') notFound();
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-8 p-4 sm:p-8">
      <Logo />
      <PageHeader title="Design reference" description="Tokens and shared components for every side of Mercado Atlas. Proposed for approval." actions={<Badge tone="info">Draft</Badge>} />

      <Card title="Colour" description="The console uses neutrals and primary; status colours are the only strong accents (FR-INT-02).">
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {swatches.map((s) => (
            <li key={s.token} className="flex flex-col gap-1 text-sm">
              <span className="flex h-14 items-end rounded-control border border-line p-2 text-xs font-semibold" style={{ background: `var(--color-${s.token})`, color: `var(--color-${s.text ?? 'ink'})` }}>
                Aa
              </span>
              <span className="font-semibold">{s.name}</span>
              <code className="text-xs text-ink-muted">{s.token}</code>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Type" description="The device's own sans-serif, so no font downloads on 3G. Body text is 16 px.">
        <div className="flex flex-col gap-2">
          <p className="text-2xl font-bold tracking-tight">Page title, 24 px bold</p>
          <p className="text-lg font-semibold">Section title, 18 px semibold</p>
          <p className="text-base">Body text, 16 px. Sellers own their stock; prices are in Rwandan francs, for example RWF 12,500.</p>
          <p className="text-sm text-ink-muted">Secondary text, 14 px, for hints and details.</p>
        </div>
      </Card>

      <Card title="Buttons" description="At least 44 px tall. One primary action per screen.">
        <div className="flex flex-wrap gap-3">
          <Button>Submit for verification</Button>
          <Button variant="secondary">Save draft</Button>
          <Button variant="quiet">Cancel</Button>
          <Button variant="danger">Suspend organisation</Button>
          <Button busy>Submit</Button>
          <ButtonLink href="/design">Link as button</ButtonLink>
        </div>
      </Card>

      <div className="grid gap-8 lg:grid-cols-2">
        <Card title="Form controls">
          <Field id="d-name" label="Business name" hint="As it appears on your RDB registration certificate." defaultValue="Inzozi Hardware Ltd" />
          <Field id="d-tin" label="TIN" hint="9 digits." error="Enter the 9-digit TIN, for example 101234567." defaultValue="10123" />
          <Select id="d-district" label="District" defaultValue="gasabo">
            <option value="gasabo">Gasabo</option>
            <option value="kicukiro">Kicukiro</option>
            <option value="nyarugenge">Nyarugenge</option>
          </Select>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold">Account type</legend>
            <RadioCard name="d-type" value="seller" label="Seller" hint="I sell goods on Mercado Atlas." defaultChecked />
            <RadioCard name="d-type" value="buyer" label="Business buyer" hint="I buy stock for a shop or restaurant." />
          </fieldset>
          <Checkbox id="d-terms">I confirm these documents are genuine and belong to this business.</Checkbox>
        </Card>

        <Card title="Feedback">
          <Alert tone="danger" title="The upload did not pass the checks">
            The file is not a PDF, JPEG or PNG. Choose another file and upload it again.
          </Alert>
          <Alert tone="warning">Your case is past its review time. An officer will look at it first.</Alert>
          <Alert tone="success">Your business is verified. You can now publish listings.</Alert>
          <Alert tone="info">Verification usually takes one working day.</Alert>
          <div className="flex flex-wrap gap-2">
            {statuses.map((s) => (
              <VerificationBadge key={s} status={s} />
            ))}
          </div>
        </Card>
      </div>

      <Card title="Records" description="A table from 640 px; one card per record below that, so nothing scrolls sideways at 360 px.">
        <RecordList
          caption="Verification queue, oldest first"
          rowKey={(r: QueueRow) => r.id}
          rows={queue}
          columns={[
            { key: 'business', label: 'Business', cell: (r) => <span className="font-semibold">{r.business}</span> },
            { key: 'kind', label: 'Type', cell: (r) => r.kind },
            { key: 'age', label: 'Waiting', cell: (r) => r.age },
            { key: 'due', label: 'Review time', cell: (r) => <Badge tone={r.overdue ? 'danger' : 'neutral'}>{r.due}</Badge> },
          ]}
        />
      </Card>

      <EmptyState title="No cases waiting" action={<ButtonLink href="/design">Refresh</ButtonLink>}>
        New verification cases appear here as businesses submit them.
      </EmptyState>
    </main>
  );
}
