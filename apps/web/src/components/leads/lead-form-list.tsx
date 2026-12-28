import type { LeadForm } from '@marketing-os/contracts';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDateTime } from '@/lib/format';
import { FORM_STATUS_BADGES, consentText } from './lead-form-model';

export function LeadFormList({
  forms,
  business,
}: {
  forms: readonly LeadForm[];
  business: { locale: string; timezone: string };
}) {
  return (
    <Table caption="Lead forms" hideCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Form</TableHead>
          <TableHead>Facebook Page</TableHead>
          <TableHead>Status</TableHead>
          <TableHead align="end">Leads</TableHead>
          <TableHead>Last lead</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {forms.map((form) => {
          const badge = FORM_STATUS_BADGES[form.status];
          return (
            <TableRow key={form.id}>
              <TableCell>
                <span className="block font-semibold text-fg">{form.name}</span>
                <span className="block text-caption text-fg-subtle">{consentText(form)}</span>
              </TableCell>
              <TableCell>
                {form.page.name ?? form.page.externalId}
                {form.page.assetId === null && (
                  <span className="block text-caption text-fg-subtle">Not connected any more</span>
                )}
              </TableCell>
              <TableCell>
                <Badge tone={badge.tone}>{badge.label}</Badge>
              </TableCell>
              <TableCell align="end">
                {new Intl.NumberFormat(business.locale).format(form.leadsCount)}
              </TableCell>
              <TableCell>
                {form.lastLeadAt === null ? 'None yet' : formatDateTime(form.lastLeadAt, business)}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
