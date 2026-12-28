import {
  CAMPAIGN_DRAFT_LIMITS,
  CAMPAIGN_GOAL_OPTIONS,
  SPECIAL_AD_CATEGORY_OPTIONS,
  type SpecialAdCategory,
} from '@marketing-os/contracts';
import { Card, CardHeader } from '@/components/ui/card';
import { Checkbox, ChoiceFieldset, RadioGroup } from '@/components/ui/choice';
import { TextField } from '@/components/ui/text-field';
import type { StepProps } from './step-props';

/** "None of these" stands alone; choosing a category takes it away. */
function toggleCategory(
  current: readonly SpecialAdCategory[],
  category: SpecialAdCategory,
  on: boolean,
): SpecialAdCategory[] | null {
  if (on && category === 'none') return ['none'];
  const next = current.filter((item) => item !== category && item !== 'none');
  if (on) next.push(category);
  return next.length === 0 ? null : next;
}

/** Step 1: name, goal, special ad category and kind of budget. */
export function CampaignStep({ draft, edits, onEdit, problems }: StepProps<'campaign'>) {
  const data = { ...draft.steps.campaign.data, ...edits };
  const categories = data.specialAdCategories ?? [];
  return (
    <>
      <Card className="flex flex-col gap-4">
        <TextField
          label="Campaign name"
          required
          value={data.name ?? ''}
          maxLength={CAMPAIGN_DRAFT_LIMITS.nameMax}
          hint="Only your team sees this."
          error={problems.name}
          onChange={(event) => {
            onEdit({ name: event.target.value });
          }}
        />
        <RadioGroup
          legend="What should this campaign do?"
          value={data.goal}
          error={problems.goal}
          options={CAMPAIGN_GOAL_OPTIONS.map(({ value, label }) => {
            const available = draft.goals.find((item) => item.goal === value)?.available === true;
            return {
              value,
              label,
              disabled: !available,
              ...(available ? {} : { description: 'Coming soon' }),
            };
          })}
          onChange={(goal) => {
            onEdit({ goal });
          }}
        />
      </Card>

      <Card>
        <ChoiceFieldset
          legend="Is the ad about one of these?"
          hint="Facebook requires an answer. Some answers limit who you can choose in the next step."
          error={problems.specialAdCategories}
        >
          {SPECIAL_AD_CATEGORY_OPTIONS.map(({ value, label }) => (
            <Checkbox
              key={value}
              label={label}
              checked={categories.includes(value)}
              onChange={(on) => {
                onEdit({ specialAdCategories: toggleCategory(categories, value, on) });
              }}
            />
          ))}
        </ChoiceFieldset>
      </Card>

      <Card className="flex flex-col gap-4">
        <CardHeader
          className="mb-0"
          title="Budget"
          description="You give the amount in the next step."
        />
        <RadioGroup
          legend="Kind of budget"
          value={data.budgetType}
          error={problems.budgetType}
          options={[
            {
              value: 'daily',
              label: 'Per day',
              description: 'About the same amount every day, with or without an end date.',
            },
            {
              value: 'lifetime',
              label: 'In total',
              description: 'One amount for the whole campaign. Needs an end date.',
            },
          ]}
          onChange={(budgetType) => {
            onEdit({ budgetType });
          }}
        />
        <RadioGroup
          legend="Who divides the budget?"
          value={data.budgetLevel}
          error={problems.budgetLevel}
          options={[
            {
              value: 'campaign',
              label: 'Facebook, over the whole campaign',
              description: 'Facebook moves money to the audience that works best.',
            },
            { value: 'ad_set', label: 'A fixed budget for this audience' },
          ]}
          onChange={(budgetLevel) => {
            onEdit({ budgetLevel });
          }}
        />
      </Card>
    </>
  );
}
