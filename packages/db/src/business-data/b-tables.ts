/**
 * Developer B's business tables: add each new one here in the pull request that adds the table. CI fails while one
 * is missing. How: docs/api/business-deletion.md.
 */
import type { BusinessTable } from './types.js';

const b = (table: string, more: Partial<BusinessTable> = {}): BusinessTable => ({
  table,
  owner: 'B',
  export: true,
  ...more,
});

export const B_TABLES: readonly BusinessTable[] = [
  b('media_folders'),
  b('media_assets', { files: ['media', 'media-incoming'] }),
  b('sites'),
  b('site_pages'),
  b('section_templates'),
  b('site_versions'),
  b('site_generations'),
  b('site_domains'),
  b('forms'),
  b('form_submissions', {
    person: { skip: 'the same answers are in the timeline and under Leads' },
  }),
];
