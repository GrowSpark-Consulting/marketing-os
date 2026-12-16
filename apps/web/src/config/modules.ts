/**
 * The six Marketing OS modules in priority order (V1 Project Plan, section 2).
 * The Day 2 sidebar adds each module's route under /b/{businessId}/… (D5).
 */
export const MODULES = [
  { id: 'meta-ads', name: 'Meta Ads', priority: 1 },
  { id: 'website', name: 'Website, Landing Pages & Blog', priority: 2 },
  { id: 'messaging', name: 'WhatsApp & Email', priority: 3 },
  { id: 'social', name: 'Social Media Management', priority: 4 },
  { id: 'dashboard', name: 'Master Dashboard & AI Companion', priority: 5 },
  { id: 'scheduled-tasks', name: 'Scheduled Tasks', priority: 6 },
] as const;

export type ModuleId = (typeof MODULES)[number]['id'];
