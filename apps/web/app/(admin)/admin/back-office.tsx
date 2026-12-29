'use client';

import { Alert, ButtonLink, Card, PageHeader } from '../../../components/ui';
import { summary } from '../../../lib/api';
import { useMe } from '../../../lib/use-me';

// Where staff land after sign-in: the tools their staff roles open (FR-PLT-43, FR-PLT-44).
export function BackOffice() {
  const { me, problem } = useMe('/admin');
  if (problem !== null) return <Alert>{summary(problem)}</Alert>;
  if (me === null) return <p className="text-sm text-ink-muted">Loading your account…</p>;
  const officer = me.staff_roles.includes('verification_officer');
  const admin = me.staff_roles.includes('admin');
  return (
    <>
      <PageHeader title="Back office" description={`Signed in as ${me.full_name}.`} />
      {!officer && !admin ? (
        <Alert tone="info" title="No back-office tools for your account">
          The back office is for Mercado Atlas staff. If you should have access, ask an admin to give your account a staff role.
        </Alert>
      ) : null}
      <div className="grid gap-4 md:grid-cols-2">
        {officer ? (
          <Card title="Verification queue" description="Check businesses' documents and decide their cases.">
            <div>
              <ButtonLink href="/admin/verification" variant="primary">
                Open the queue
              </ButtonLink>
            </div>
          </Card>
        ) : null}
        {admin ? (
          <Card title="Suspend or restore" description="Suspend an organisation or a person, or restore them, with a reason.">
            <div>
              <ButtonLink href="/admin/suspension" variant="secondary">
                Suspend or restore
              </ButtonLink>
            </div>
          </Card>
        ) : null}
        {admin ? (
          <Card title="Product review" description="List the products sellers send for review, or send them back with a note.">
            <div>
              <ButtonLink href="/admin/products" variant="primary">
                Review products
              </ButtonLink>
            </div>
          </Card>
        ) : null}
        {admin ? (
          <Card title="Categories" description="The category tree sellers choose from, and the details each category asks for.">
            <div>
              <ButtonLink href="/admin/categories" variant="secondary">
                Manage categories
              </ButtonLink>
            </div>
          </Card>
        ) : null}
        {admin ? (
          <Card title="Audit log" description="Search privileged actions and check that the log has not been tampered with.">
            <div>
              <ButtonLink href="/admin/audit" variant="secondary">
                Open the audit log
              </ButtonLink>
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}
