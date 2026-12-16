import { Card, CardHeader } from '@/components/ui';
import { cx } from '@/lib/cx';

/* Token previews for /design. Values mirror src/app/globals.css (Figma names in brackets). */

const COLOURS: { token: string; figma: string; hex: string; swatch: string }[] = [
  { token: 'brand', figma: 'color/primary', hex: '#0078D4', swatch: 'bg-brand' },
  { token: 'brand-hover', figma: 'color/primaryHover', hex: '#106EBE', swatch: 'bg-brand-hover' },
  { token: 'brand-tint', figma: 'color/primaryLight', hex: '#EFF6FC', swatch: 'bg-brand-tint' },
  { token: 'canvas', figma: 'color/bg', hex: '#F5F5F5', swatch: 'bg-canvas' },
  { token: 'surface', figma: 'color/surface', hex: '#FFFFFF', swatch: 'bg-surface' },
  { token: 'surface-subtle', figma: 'color/subtle', hex: '#FAFAFA', swatch: 'bg-surface-subtle' },
  { token: 'fg', figma: 'color/text', hex: '#242424', swatch: 'bg-fg' },
  { token: 'fg-muted', figma: 'color/text2', hex: '#616161', swatch: 'bg-fg-muted' },
  { token: 'fg-disabled', figma: 'color/text3', hex: '#8A8A8A', swatch: 'bg-fg-disabled' },
  { token: 'stroke-strong', figma: 'color/border', hex: '#D1D1D1', swatch: 'bg-stroke-strong' },
  { token: 'stroke', figma: 'color/divider', hex: '#E0E0E0', swatch: 'bg-stroke' },
  { token: 'placeholder', figma: 'color/placeholder', hex: '#EDEBE9', swatch: 'bg-placeholder' },
  { token: 'success', figma: 'color/success', hex: '#107C10', swatch: 'bg-success' },
  { token: 'success-tint', figma: 'color/successBg', hex: '#DFF6DD', swatch: 'bg-success-tint' },
  { token: 'warning', figma: 'color/warning', hex: '#F7630C', swatch: 'bg-warning' },
  { token: 'warning-tint', figma: 'color/warningBg', hex: '#FFF4CE', swatch: 'bg-warning-tint' },
  { token: 'danger', figma: 'color/error', hex: '#D13438', swatch: 'bg-danger' },
  { token: 'danger-tint', figma: 'color/errorBg', hex: '#FDE7E9', swatch: 'bg-danger-tint' },
  { token: 'dark', figma: 'color/dark', hex: '#242424', swatch: 'bg-dark' },
];

const TYPE_RAMP: { name: string; spec: string; className: string }[] = [
  { name: 'Display', spec: '40/52 semibold', className: 'text-display font-semibold' },
  { name: 'Large title', spec: '32/40 semibold', className: 'text-large-title font-semibold' },
  { name: 'Title 1', spec: '28/36 semibold', className: 'text-title-1 font-semibold' },
  { name: 'Title 2', spec: '24/32 semibold', className: 'text-title-2 font-semibold' },
  { name: 'Title 3', spec: '20/28 semibold', className: 'text-title-3 font-semibold' },
  { name: 'Subtitle', spec: '16/22 semibold', className: 'text-subtitle font-semibold' },
  { name: 'Body strong', spec: '14/20 semibold', className: 'text-body font-semibold' },
  { name: 'Body', spec: '14/20 regular', className: 'text-body' },
  { name: 'Caption strong', spec: '12/16 semibold', className: 'text-caption font-semibold' },
  { name: 'Caption', spec: '12/16 regular', className: 'text-caption' },
];

const SHADOWS = [
  { name: 'Shadow 2', className: 'shadow-2' },
  { name: 'Shadow 4', className: 'shadow-4' },
  { name: 'Shadow 8', className: 'shadow-8' },
  { name: 'Shadow 16', className: 'shadow-16' },
  { name: 'Shadow 28', className: 'shadow-28' },
  { name: 'Shadow 64', className: 'shadow-64' },
];

export function ColourTokens() {
  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title="Colour tokens"
        description="Figma “Colour tokens”. Token class name, Figma variable, value."
      />
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {COLOURS.map((colour) => (
          <li key={colour.token} className="min-w-0">
            <div
              className={cx('h-12 rounded-md border border-stroke', colour.swatch)}
              aria-hidden="true"
            />
            <p className="mt-1.5 truncate text-caption font-semibold text-fg">{colour.token}</p>
            <p className="truncate text-caption text-fg-subtle">
              {colour.figma} · {colour.hex}
            </p>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function TypeRamp() {
  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title="Typography"
        description="Figma type ramp. Segoe UI where installed, Inter as the fallback (as in the Figma plugin)."
      />
      <ul className="flex flex-col gap-3">
        {TYPE_RAMP.map((style) => (
          <li
            key={style.name}
            className="grid grid-cols-1 items-baseline gap-1 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-4"
          >
            <span className="text-caption text-fg-subtle">
              {style.name} · {style.spec}
            </span>
            <span className={cx('truncate text-fg', style.className)}>
              Grow your Chennai clinic with Marketing OS
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function Elevation() {
  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title="Elevation"
        description="Figma effect styles MOS/Shadow 2 to 64. Cards use a border, not a shadow."
      />
      <ul className="grid grid-cols-2 gap-6 bg-canvas p-6 sm:grid-cols-3 lg:grid-cols-6">
        {SHADOWS.map((shadow) => (
          <li key={shadow.name} className="flex flex-col items-center gap-2">
            <div
              className={cx('h-16 w-full max-w-24 rounded-lg bg-surface', shadow.className)}
              aria-hidden="true"
            />
            <span className="text-caption text-fg-subtle">{shadow.name}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
