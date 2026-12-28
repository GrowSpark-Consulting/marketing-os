/**
 * What segment rules point at: tags, custom fields, their choices, campaigns. All must be this business's own and still
 * there. Another business's ID looks exactly like an unknown one (rule 4).
 */
import type { SegmentIssue, SegmentRule, SegmentRules } from '@marketing-os/contracts';
import { choicesOf, type ContactsDb } from '@marketing-os/core';

/** Every rule with where it stands (`rules.items.0.items.1`). */
function rulesOf(rules: SegmentRules): { path: string; rule: SegmentRule }[] {
  return rules.items.flatMap((item, i) => {
    const path = `rules.items.${String(i)}`;
    return 'items' in item
      ? item.items.map((rule, j) => ({ path: `${path}.items.${String(j)}`, rule }))
      : [{ path, rule: item }];
  });
}

/** The issues of each of these rule sets, read in at most three queries. */
export async function segmentIssues(
  db: ContactsDb,
  sets: readonly SegmentRules[],
): Promise<SegmentIssue[][]> {
  const all = sets.map(rulesOf);
  const rules = all.flat().map(({ rule }) => rule);
  const unique = (ids: string[]) => [...new Set(ids)];
  const tagIds = unique(rules.flatMap((r) => (r.field === 'tag' ? r.tagIds : [])));
  const fieldIds = unique(rules.flatMap((r) => (r.field === 'custom_field' ? [r.fieldId] : [])));
  const campaignIds = unique(
    rules.flatMap((r) => (r.field === 'touch_campaign' ? r.campaignIds : [])),
  );
  const [tags, fields, campaigns] = await Promise.all([
    tagIds.length === 0
      ? []
      : db.contactTag.findMany({ where: { id: { in: tagIds } }, select: { id: true } }),
    fieldIds.length === 0
      ? []
      : db.contactCustomField.findMany({
          where: { id: { in: fieldIds }, archivedAt: null },
          select: { id: true, type: true, choices: true },
        }),
    campaignIds.length === 0
      ? []
      : db.campaign.findMany({ where: { id: { in: campaignIds } }, select: { id: true } }),
  ]);
  const knownTags = new Set(tags.map((t) => t.id));
  const knownCampaigns = new Set(campaigns.map((c) => c.id));
  const knownFields = new Map(fields.map((f) => [f.id, f]));

  function issueOf(rule: SegmentRule): Omit<SegmentIssue, 'path'> | null {
    if (rule.field === 'tag' && rule.tagIds.some((id) => !knownTags.has(id))) {
      return { code: 'unknown_tag', message: 'This tag no longer exists' };
    }
    if (rule.field === 'touch_campaign' && rule.campaignIds.some((id) => !knownCampaigns.has(id))) {
      return { code: 'unknown_campaign', message: 'This campaign no longer exists' };
    }
    if (rule.field !== 'custom_field') return null;
    const field = knownFields.get(rule.fieldId);
    if (field === undefined) {
      return { code: 'unknown_field', message: 'This custom field no longer exists' };
    }
    if (field.type !== rule.type) {
      return { code: 'field_type_mismatch', message: 'This custom field has another type' };
    }
    if (rule.type === 'single_choice' && 'values' in rule.condition) {
      const choices = new Set(choicesOf(field).map((choice) => choice.id));
      if (rule.condition.values.some((id) => !choices.has(id))) {
        return { code: 'unknown_choice', message: 'This choice no longer exists' };
      }
    }
    return null;
  }
  return all.map((set) =>
    set.flatMap(({ path, rule }) => {
      const issue = issueOf(rule);
      return issue === null ? [] : [{ path, ...issue }];
    }),
  );
}
