'use client';

import { useState } from 'react';
import type { BrochureFormat, UploadProgress } from '@/components/brain/brochure-upload';
import { IMPORT_MATCH_RULES } from '@/components/contacts/import-adapter';
import {
  ContactExport,
  ImportWizard,
  type ConsentBasisOption,
  type ExportState,
  type ImportField,
  type ImportPreview,
  type ImportPreviewState,
  type ImportRun,
} from '@/components/contacts';
import {
  ALL_MEDIA,
  MediaLibrary,
  type MediaAsset,
  type MediaFilters,
  type MediaFolder,
  type MediaFormat,
} from '@/components/media';
import { Badge } from '@/components/ui/badge';
import { Chip, ChipGroup } from '@/components/ui/chip';

// SAMPLE DATA for design review only. Nothing here calls the API or R2: the import/export contract
// is Developer A's and pending (contract-requests/contacts-import-export.md); the media contract
// is Developer B's and proposed in apps/web/docs/media-library-proposal.md, waiting for A's R2
// conventions (contract-requests/r2-storage-conventions.md). Every result is simulated here.

const BUSINESS = { locale: 'en-IN', timezone: 'Asia/Kolkata' };
const MB = 1024 * 1024;

// Limits from the Week 2 Backend Plan (day 12), pending the contracts.
const IMPORT_FORMATS: readonly BrochureFormat[] = [
  { label: 'CSV', extension: '.csv', mimeType: 'text/csv' },
  {
    label: 'Excel',
    extension: '.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  },
];
const MEDIA_FORMATS: readonly MediaFormat[] = [
  { label: 'JPEG', extension: '.jpg', mimeType: 'image/jpeg', kind: 'image', maxBytes: 10 * MB },
  { label: 'JPEG', extension: '.jpeg', mimeType: 'image/jpeg', kind: 'image', maxBytes: 10 * MB },
  { label: 'PNG', extension: '.png', mimeType: 'image/png', kind: 'image', maxBytes: 10 * MB },
  { label: 'WebP', extension: '.webp', mimeType: 'image/webp', kind: 'image', maxBytes: 10 * MB },
  { label: 'GIF', extension: '.gif', mimeType: 'image/gif', kind: 'image', maxBytes: 10 * MB },
  { label: 'MP4', extension: '.mp4', mimeType: 'video/mp4', kind: 'video', maxBytes: 200 * MB },
];

const SAMPLE_FIELDS: readonly ImportField[] = [
  { id: 'name', label: 'Name' },
  { id: 'phone', label: 'Phone', identifies: true },
  { id: 'email', label: 'Email', identifies: true },
  { id: 'city', label: 'City' },
  { id: 'tags', label: 'Tags' },
  { id: 'custom:treatment', label: 'Treatment interest (custom field)' },
];

const SAMPLE_CONSENT_BASES: readonly ConsentBasisOption[] = [
  {
    id: 'form',
    label: 'They signed up on a form that asked for this',
    description: 'For example our website, a paper form or a lead form.',
  },
  {
    id: 'customer',
    label: 'They are customers who agreed when buying',
  },
  {
    id: 'none',
    label: 'They have not agreed',
    description: 'They are imported, but not messaged on this channel.',
    noConsent: true,
  },
];

function samplePreview(fileName: string): ImportPreview {
  return {
    fileName,
    columns: [
      { index: 0, header: 'Patient name' },
      { index: 1, header: 'Mobile no.' },
      { index: 2, header: 'E-mail' },
      { index: 3, header: 'Area' },
      { index: 4, header: 'Visited for' },
      { index: 5, header: 'Notes' },
    ],
    rows: [
      ['Asha Raman', '98400 11111', 'asha@example.in', 'Anna Nagar', 'Aligners', 'Called twice'],
      ['Vikram S', '+91 98400 22222', '', 'Kilpauk', 'Cleaning', ''],
      ['Meera', '', 'meera@example.in', 'Anna Nagar', 'Implants', 'Wants EMI'],
    ],
    totalRows: 1250,
    suggestedMapping: { 0: 'name', 1: 'phone', 2: 'email', 3: 'city', 4: null, 5: null },
  };
}

function thumb(label: string, hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="hsl(${String(hue)} 55% 82%)"/><text x="150" y="160" font-family="Segoe UI, sans-serif" font-size="22" text-anchor="middle" fill="hsl(${String(hue)} 40% 30%)">${label}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const SAMPLE_FOLDERS: readonly MediaFolder[] = [
  { id: 'folder-diwali', name: 'Diwali offer' },
  { id: 'folder-team', name: 'Team' },
];

const SAMPLE_ASSETS: readonly MediaAsset[] = [
  {
    id: 'a1',
    kind: 'image',
    fileName: 'clinic-front.jpg',
    sizeBytes: 812_000,
    width: 1600,
    height: 1067,
    status: 'ready',
    failureReason: null,
    thumbnailUrl: thumb('Clinic front', 205),
    url: thumb('Clinic front', 205),
    altText: '',
    tags: ['clinic'],
    folderId: null,
    createdAt: '2026-12-15T05:30:00.000Z',
  },
  {
    id: 'a2',
    kind: 'image',
    fileName: 'diwali-banner.png',
    sizeBytes: 1_420_000,
    width: 1080,
    height: 1080,
    status: 'ready',
    failureReason: null,
    thumbnailUrl: thumb('Diwali 20% off', 32),
    url: thumb('Diwali 20% off', 32),
    altText: 'Diwali offer: 20% off teeth whitening',
    tags: ['offer', 'diwali'],
    folderId: 'folder-diwali',
    createdAt: '2026-12-16T09:10:00.000Z',
  },
  {
    id: 'a3',
    kind: 'image',
    fileName: 'dr-priya.webp',
    sizeBytes: 230_000,
    width: 800,
    height: 800,
    status: 'ready',
    failureReason: null,
    thumbnailUrl: thumb('Dr Priya', 150),
    url: thumb('Dr Priya', 150),
    altText: 'Dr Priya smiling in the treatment room',
    tags: ['team'],
    folderId: 'folder-team',
    createdAt: '2026-12-16T10:00:00.000Z',
  },
  {
    id: 'a4',
    kind: 'video',
    fileName: 'clinic-tour.mp4',
    sizeBytes: 48_000_000,
    width: 1920,
    height: 1080,
    status: 'ready',
    failureReason: null,
    thumbnailUrl: thumb('Clinic tour ▶', 265),
    url: null,
    altText: '',
    tags: ['clinic'],
    folderId: null,
    createdAt: '2026-12-16T11:00:00.000Z',
  },
  {
    id: 'a5',
    kind: 'image',
    fileName: 'invoice.png',
    sizeBytes: 90_000,
    width: null,
    height: null,
    status: 'failed',
    failureReason: 'This file is not really a PNG image, so it was not added.',
    thumbnailUrl: null,
    url: null,
    altText: '',
    tags: [],
    folderId: null,
    createdAt: '2026-12-17T04:00:00.000Z',
  },
];

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });

async function simulateTransfer({ onProgress, signal }: UploadProgress, fail: boolean) {
  for (let tenth = 1; tenth <= 10; tenth += 1) {
    await wait(180, signal);
    onProgress(tenth / 10);
    if (fail && tenth === 6) throw new Error('Sample failure');
  }
}

type Role = 'owner' | 'admin' | 'editor' | 'viewer';
const ROLES: readonly { value: Role; label: string }[] = [
  { value: 'owner', label: 'Owner' },
  { value: 'admin', label: 'Admin' },
  { value: 'editor', label: 'Editor' },
  { value: 'viewer', label: 'Viewer' },
];

export function ImportMediaDay12Demo() {
  const [role, setRole] = useState<Role>('admin');
  const [failUploads, setFailUploads] = useState(false);
  const [failRows, setFailRows] = useState(true);

  const canEdit = role !== 'viewer';
  const isAdmin = role === 'owner' || role === 'admin';

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <Badge tone="warning">Sample data: simulated in this page, no API or R2 calls</Badge>
        <ChipGroup label="View as">
          {ROLES.map(({ value, label }) => (
            <Chip
              key={value}
              label={label}
              selected={role === value}
              onSelectedChange={() => {
                setRole(value);
              }}
            />
          ))}
        </ChipGroup>
        <ChipGroup label="Simulate">
          <Chip label="Uploads fail" selected={failUploads} onSelectedChange={setFailUploads} />
          <Chip label="Some rows fail" selected={failRows} onSelectedChange={setFailRows} />
        </ChipGroup>
      </div>

      <section aria-labelledby="day12-import" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 id="day12-import" className="text-subtitle font-semibold text-fg">
            Contact import and export
          </h3>
          <ExportDemo canExport={isAdmin} />
        </div>
        <ImportDemo canImport={canEdit} failUploads={failUploads} failRows={failRows} />
      </section>

      <section aria-labelledby="day12-media" className="flex flex-col gap-3">
        <h3 id="day12-media" className="text-subtitle font-semibold text-fg">
          Media library
        </h3>
        <MediaDemo canEdit={canEdit} canDelete={isAdmin} failUploads={failUploads} />
      </section>
    </div>
  );
}

function ImportDemo({
  canImport,
  failUploads,
  failRows,
}: {
  canImport: boolean;
  failUploads: boolean;
  failRows: boolean;
}) {
  const [preview, setPreview] = useState<ImportPreviewState>({ status: 'none' });
  const [run, setRun] = useState<ImportRun>({ status: 'idle' });
  const [matchRule, setMatchRule] = useState('fill_empty');

  async function upload(file: File, progress: UploadProgress) {
    await simulateTransfer(progress, failUploads);
    setPreview({ status: 'reading', fileName: file.name });
    void wait(1500).then(() => {
      setPreview({ status: 'ready', preview: samplePreview(file.name) });
    });
  }

  async function start() {
    await wait(600);
    setRun({ status: 'running', state: 'queued' });
    await wait(800);
    for (const processed of [0, 500, 1000]) {
      setRun({ status: 'running', state: 'running', processedRows: processed });
      await wait(900);
    }
    const failed = failRows ? 30 : 0;
    setRun({
      status: 'completed',
      report: { totalRows: 1250, created: 1100 - failed, updated: 150, failed, duplicates: 12 },
    });
  }

  return (
    <ImportWizard
      formats={IMPORT_FORMATS}
      maxBytes={20 * MB}
      locale={BUSINESS.locale}
      onUpload={upload}
      preview={preview}
      fields={SAMPLE_FIELDS}
      consentChannels={['whatsapp', 'email']}
      consentBases={SAMPLE_CONSENT_BASES}
      matchRules={IMPORT_MATCH_RULES}
      matchRule={matchRule}
      onMatchRuleChange={setMatchRule}
      run={run}
      onStart={start}
      onDownloadErrors={() => wait(500)}
      onStartOver={() => {
        setPreview({ status: 'none' });
        setRun({ status: 'idle' });
      }}
      canImport={canImport}
    />
  );
}

function ExportDemo({ canExport }: { canExport: boolean }) {
  const [state, setState] = useState<ExportState>({ status: 'idle' });
  return (
    <ContactExport
      canExport={canExport}
      filterSummary="2 filters applied"
      state={state}
      business={BUSINESS}
      onExport={async (kind) => {
        await wait(500);
        setState({ status: 'running' });
        await wait(1800);
        const csv = `name,phone,email\nAsha Raman,+919840011111,asha@example.in\n'=SUM(A1),+919840022222,\n`;
        setState({
          status: 'ready',
          // Sample file in the page (a real link is a 15-minute signed R2 link).
          url: `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`,
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          fileName: kind === 'leads' ? 'leads-sample.csv' : 'contacts-sample.csv',
        });
      }}
      onReset={() => {
        setState({ status: 'idle' });
      }}
    />
  );
}

function MediaDemo({
  canEdit,
  canDelete,
  failUploads,
}: {
  canEdit: boolean;
  canDelete: boolean;
  failUploads: boolean;
}) {
  const [assets, setAssets] = useState<readonly MediaAsset[]>(SAMPLE_ASSETS);
  const [folders, setFolders] = useState<readonly MediaFolder[]>(SAMPLE_FOLDERS);
  const [filters, setFilters] = useState<MediaFilters>(ALL_MEDIA);

  // The server filters in the real screen; here the sample list is filtered in the page.
  const visible = assets.filter(
    (asset) =>
      (filters.folderId === null || asset.folderId === filters.folderId) &&
      (filters.kind === 'all' || asset.kind === filters.kind) &&
      (filters.tag === null || asset.tags.includes(filters.tag)),
  );
  const tags = Array.from(new Set(assets.flatMap((asset) => asset.tags))).sort();

  async function upload(file: File, progress: UploadProgress) {
    await simulateTransfer(progress, failUploads);
    const id = `upload-${String(Date.now())}`;
    const kind = file.type.startsWith('video/') ? 'video' : 'image';
    const preview = kind === 'image' ? URL.createObjectURL(file) : thumb('New video ▶', 265);
    setAssets((current) => [
      {
        id,
        kind,
        fileName: file.name,
        sizeBytes: file.size,
        width: null,
        height: null,
        status: 'processing',
        failureReason: null,
        thumbnailUrl: null,
        url: null,
        altText: '',
        tags: [],
        folderId: filters.folderId,
        createdAt: new Date().toISOString(),
      },
      ...current,
    ]);
    // The worker checks the real type and makes the thumbnail (simulated).
    void wait(2500).then(() => {
      setAssets((current) =>
        current.map((asset) =>
          asset.id === id
            ? {
                ...asset,
                status: 'ready',
                thumbnailUrl: preview,
                url: kind === 'image' ? preview : null,
              }
            : asset,
        ),
      );
    });
  }

  return (
    <MediaLibrary
      state={{ status: 'ready', assets: visible, hasMore: false }}
      folders={folders}
      tags={tags}
      filters={filters}
      onFiltersChange={setFilters}
      onLoadMore={() => Promise.resolve()}
      formats={MEDIA_FORMATS}
      business={BUSINESS}
      onUpload={upload}
      onSave={async (id, edit) => {
        await wait(500);
        setAssets((current) =>
          current.map((asset) => (asset.id === id ? { ...asset, ...edit } : asset)),
        );
      }}
      onDelete={async (id) => {
        await wait(500);
        setAssets((current) => current.filter((asset) => asset.id !== id));
      }}
      onCreateFolder={async (name) => {
        await wait(400);
        setFolders((current) => [...current, { id: `folder-${String(Date.now())}`, name }]);
      }}
      canEdit={canEdit}
      canDelete={canDelete}
    />
  );
}
