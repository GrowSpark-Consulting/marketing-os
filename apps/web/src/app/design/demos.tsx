'use client';

import { type SubmitEvent, useState } from 'react';
import {
  Badge,
  Button,
  Chip,
  ChipGroup,
  EmptyState,
  InboxIcon,
  Modal,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableEmptyRow,
  TableHead,
  TableHeader,
  TableRow,
  TextField,
  type ToastVariant,
  useToast,
} from '@/components/ui';
import { SAMPLE_CAMPAIGNS, STATUS_BADGE, formatDate, formatMoney } from './sample-data';

/* Interactive previews for /design. Everything here runs locally; nothing calls the API. */

const ROLES = ['Owner', 'Admin', 'Editor', 'Viewer'] as const;

export function SelectDemo() {
  const [role, setRole] = useState('');
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Select
        label="Role"
        placeholder="Choose a role"
        value={role}
        onChange={(event) => {
          setRole(event.target.value);
        }}
        hint={role ? `Controlled value: ${role}` : 'Controlled select with a placeholder.'}
      >
        {ROLES.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </Select>
      <Select label="Currency" defaultValue="INR" hint="Uncontrolled, with a default value.">
        <option value="INR">INR: Indian rupee</option>
        <option value="USD">USD: US dollar</option>
        <option value="AED">AED: UAE dirham</option>
      </Select>
      <Select
        label="Timezone"
        required
        defaultValue=""
        placeholder="Choose a timezone"
        error="Choose the business timezone."
      >
        <option value="Asia/Kolkata">Asia/Kolkata</option>
        <option value="Asia/Dubai">Asia/Dubai</option>
        <option value="Asia/Singapore">Asia/Singapore</option>
      </Select>
      <Select label="Locale" defaultValue="en-IN" disabled>
        <option value="en-IN">English (India)</option>
      </Select>
    </div>
  );
}

const CHANNELS = ['Facebook', 'Instagram', 'WhatsApp', 'Email', 'Website'] as const;
const INITIAL_TAGS = ['Diwali', 'Chennai', 'Returning customer', 'High intent'];

export function ChipsDemo() {
  const [channels, setChannels] = useState<string[]>(['WhatsApp']);
  const [tags, setTags] = useState(INITIAL_TAGS);

  return (
    <div className="flex flex-col gap-5">
      <div>
        <p className="mb-2 text-caption font-semibold text-fg-muted">Selectable (filter)</p>
        <ChipGroup label="Filter by channel">
          {CHANNELS.map((channel) => (
            <Chip
              key={channel}
              label={channel}
              selected={channels.includes(channel)}
              onSelectedChange={(selected) => {
                setChannels((current) =>
                  selected ? [...current, channel] : current.filter((c) => c !== channel),
                );
              }}
            />
          ))}
        </ChipGroup>
        <p className="mt-2 text-caption text-fg-subtle">
          Selected: {channels.length > 0 ? channels.join(', ') : 'none'}
        </p>
      </div>

      <div>
        <p className="mb-2 text-caption font-semibold text-fg-muted">Removable (tags)</p>
        <ChipGroup label="Contact tags">
          {tags.map((tag) => (
            <Chip
              key={tag}
              label={tag}
              onRemove={() => {
                setTags((current) => current.filter((t) => t !== tag));
              }}
            />
          ))}
          {tags.length === 0 && <p className="text-body text-fg-subtle">No tags.</p>}
        </ChipGroup>
        <Button
          size="sm"
          variant="subtle"
          className="mt-2"
          disabled={tags.length === INITIAL_TAGS.length}
          onClick={() => {
            setTags(INITIAL_TAGS);
          }}
        >
          Reset tags
        </Button>
      </div>

      <div>
        <p className="mb-2 text-caption font-semibold text-fg-muted">Static and disabled</p>
        <ChipGroup label="Static chips">
          <Chip label="Read only" />
          <Chip label="Disabled" disabled />
        </ChipGroup>
      </div>
    </div>
  );
}

type TableState = 'data' | 'loading' | 'empty';

export function TableDemo() {
  const [state, setState] = useState<TableState>('data');
  const columns = 5;

  return (
    <div className="flex flex-col gap-4">
      <Select
        label="Preview state"
        className="sm:max-w-60"
        value={state}
        onChange={(event) => {
          setState(event.target.value as TableState);
        }}
      >
        <option value="data">With rows</option>
        <option value="loading">Loading (skeleton rows)</option>
        <option value="empty">Empty</option>
      </Select>

      <Table caption="Lead campaigns (sample data)" hideCaption aria-busy={state === 'loading'}>
        <TableHeader>
          <TableRow>
            <TableHead>Campaign</TableHead>
            <TableHead>Status</TableHead>
            <TableHead align="end">Leads</TableHead>
            <TableHead align="end">Spend</TableHead>
            <TableHead>Updated</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {state === 'data' &&
            SAMPLE_CAMPAIGNS.map((campaign) => {
              const status = STATUS_BADGE[campaign.status];
              return (
                <TableRow key={campaign.id}>
                  <TableCell className="min-w-56 font-semibold">{campaign.name}</TableCell>
                  <TableCell>
                    <Badge tone={status.tone}>{status.label}</Badge>
                  </TableCell>
                  <TableCell align="end">{campaign.leads}</TableCell>
                  <TableCell align="end" className="whitespace-nowrap">
                    {formatMoney(campaign.spend)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-fg-muted">
                    {formatDate(campaign.updatedAt)}
                  </TableCell>
                </TableRow>
              );
            })}
          {state === 'loading' &&
            [0, 1, 2].map((row) => (
              <TableRow key={row}>
                <TableCell>
                  <Skeleton className="h-4 w-48" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-5 w-20" />
                </TableCell>
                <TableCell align="end">
                  <Skeleton className="ms-auto h-4 w-8" />
                </TableCell>
                <TableCell align="end">
                  <Skeleton className="ms-auto h-4 w-20" />
                </TableCell>
                <TableCell>
                  <Skeleton className="h-4 w-24" />
                </TableCell>
              </TableRow>
            ))}
          {state === 'empty' && (
            <TableEmptyRow colSpan={columns}>
              <EmptyState
                icon={<InboxIcon />}
                title="No campaigns match these filters"
                description="Change or clear the filters to see more campaigns."
                action={
                  <Button
                    onClick={() => {
                      setState('data');
                    }}
                  >
                    Clear filters
                  </Button>
                }
              />
            </TableEmptyRow>
          )}
        </TableBody>
      </Table>
      {/* Always mounted, so the change to "Loading…" is announced. */}
      <p role="status" className="sr-only">
        {state === 'loading' ? 'Loading campaigns…' : ''}
      </p>
    </div>
  );
}

export function ModalDemo() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const toast = useToast();

  function close() {
    setOpen(false);
    setError(undefined);
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a business name.');
      return;
    }
    close();
    toast.show({
      variant: 'success',
      title: 'Preview only: nothing was saved',
      description: `The dialog returned “${trimmed}”.`,
    });
  }

  return (
    <>
      <Button
        variant="primary"
        onClick={() => {
          setName('GrowSpark');
          setOpen(true);
        }}
      >
        Open dialog
      </Button>
      <Modal
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title="Rename business"
        description="Shown to everyone in this business. Escape, the close button or the backdrop cancels."
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" type="submit" form="rename-business-form">
              Save
            </Button>
          </>
        }
      >
        <form id="rename-business-form" noValidate onSubmit={handleSubmit}>
          <TextField
            label="Business name"
            required
            data-autofocus
            value={name}
            error={error}
            onChange={(event) => {
              setName(event.target.value);
              setError(undefined);
            }}
          />
        </form>
      </Modal>
    </>
  );
}

const TOAST_EXAMPLES: {
  variant: ToastVariant;
  label: string;
  title: string;
  description: string;
}[] = [
  {
    variant: 'info',
    label: 'Info',
    title: 'Sync started',
    description: 'Leads from Meta will appear in a few minutes.',
  },
  {
    variant: 'success',
    label: 'Success',
    title: 'Teammate invited',
    description: 'They will get an email with a link to join.',
  },
  {
    variant: 'warning',
    label: 'Warning',
    title: '80% of AI credits used',
    description: 'Heavy tasks may pause when the allowance runs out.',
  },
  {
    variant: 'danger',
    label: 'Error',
    title: 'Could not publish the campaign',
    description: 'Errors stay until dismissed.',
  },
];

export function ToastDemo() {
  const toast = useToast();
  return (
    <div className="flex flex-wrap gap-2">
      {TOAST_EXAMPLES.map((example) => (
        <Button
          key={example.variant}
          onClick={() => {
            toast.show({
              variant: example.variant,
              title: example.title,
              description: example.description,
            });
          }}
        >
          {example.label}
        </Button>
      ))}
      <Button
        variant="subtle"
        onClick={() => {
          toast.show({ title: 'This one stays until you dismiss it', duration: null });
        }}
      >
        Persistent info
      </Button>
    </div>
  );
}
