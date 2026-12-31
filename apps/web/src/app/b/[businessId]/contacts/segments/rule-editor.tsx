'use client';

import { Button } from '@/components/ui/button';
import { Chip, ChipGroup } from '@/components/ui/chip';
import { ChoiceFieldset } from '@/components/ui/choice';
import { DismissIcon } from '@/components/ui/icons';
import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import {
  BUILT_IN,
  choicesFor,
  FIELD_LABELS,
  GONE,
  hasTouch,
  isCustom,
  opsOf,
  shapeOf,
  withField,
  type DraftRule,
  type Names,
} from './model';

type Props = {
  /** "Rule 2", for its name and its Remove button. */
  title: string;
  rule: DraftRule;
  names: Names;
  /** What is missing or wrong. */
  problem: string | undefined;
  disabled: boolean;
  onChange: (rule: DraftRule) => void;
  onRemove: () => void;
};

/** One rule: what to look at, the condition, and its values. */
export function RuleEditor({ title, rule, names, problem, disabled, onChange, onRemove }: Props) {
  const { what, op } = rule;
  const set = (part: Partial<DraftRule>) => {
    onChange({ ...rule, ...part });
  };
  const ops = opsOf(what, names);
  const gone = isCustom(what) && shapeOf(what, names) === undefined;
  return (
    <div role="group" aria-label={title} className="rounded-md border border-stroke bg-surface p-3">
      <div className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Select
            label="Look at"
            value={what}
            disabled={disabled}
            placeholder="Choose…"
            onChange={(event) => {
              onChange(withField(rule, event.target.value, names));
            }}
          >
            {BUILT_IN.map((field) => (
              <option key={field} value={field}>
                {FIELD_LABELS[field]}
              </option>
            ))}
            {(names.fields.length > 0 || gone) && (
              <optgroup label="Your custom fields">
                {names.fields.map(({ id, label }) => (
                  <option key={id} value={`custom:${id}`}>
                    {label}
                  </option>
                ))}
                {gone && <option value={what}>A field that is {GONE}</option>}
              </optgroup>
            )}
          </Select>
          {hasTouch(what) && (
            <Select
              label="Which time"
              value={rule.touch}
              disabled={disabled}
              onChange={(event) => {
                set({ touch: event.target.value === 'first' ? 'first' : 'last' });
              }}
            >
              <option value="last">The last time they got in touch</option>
              <option value="first">The first time they got in touch</option>
            </Select>
          )}
          {what === 'consent' && (
            <Select
              label="Channel"
              value={rule.channel}
              disabled={disabled}
              onChange={(event) => {
                set({ channel: event.target.value === 'email' ? 'email' : 'whatsapp' });
              }}
            >
              <option value="whatsapp">WhatsApp</option>
              <option value="email">Email</option>
            </Select>
          )}
          {ops.length > 0 && (
            <Select
              label="Condition"
              value={op}
              disabled={disabled}
              onChange={(event) => {
                set({ op: event.target.value });
              }}
            >
              {ops.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          )}
        </div>
        {!disabled && (
          <Button variant="subtle" size="sm" aria-label={`Remove ${title}`} onClick={onRemove}>
            <DismissIcon />
          </Button>
        )}
      </div>
      <div className="mt-3 empty:hidden">
        <Values rule={rule} names={names} disabled={disabled} set={set} />
      </div>
      {problem !== undefined && <p className="mt-2 text-small text-danger-fg">{problem}</p>}
    </div>
  );
}

function Values({
  rule,
  names,
  disabled,
  set,
}: {
  rule: DraftRule;
  names: Names;
  disabled: boolean;
  set: (part: Partial<DraftRule>) => void;
}) {
  const { what, op } = rule;
  const shape = shapeOf(what, names);
  if (shape === undefined || ['is_set', 'is_not_set', 'this_month'].includes(op)) return null;
  if (op === 'between') {
    const numbers = shape === 'number';
    return (
      <div className="flex flex-wrap gap-3">
        {(['from', 'to'] as const).map((end) => (
          <TextField
            key={end}
            label={numbers ? { from: 'Lowest', to: 'Highest' }[end] : { from: 'From', to: 'To' }[end]}
            type={numbers ? 'text' : 'date'}
            inputMode={numbers ? 'decimal' : undefined}
            className="w-44"
            value={rule[end]}
            disabled={disabled}
            hint={end === 'to' ? 'You can leave one empty.' : undefined}
            onChange={(event) => {
              set({ [end]: event.target.value });
            }}
          />
        ))}
      </div>
    );
  }
  switch (shape) {
    case 'when':
    case 'ago':
      return (
        <div className="flex flex-wrap gap-3">
          <TextField
            label="How long"
            inputMode="numeric"
            className="w-28"
            value={rule.amount}
            disabled={disabled}
            onChange={(event) => {
              set({ amount: event.target.value });
            }}
          />
          <Select
            label="Unit"
            className="w-32"
            value={rule.unit}
            disabled={disabled}
            onChange={(event) => {
              set({ unit: event.target.value === 'hours' ? 'hours' : 'days' });
            }}
          >
            <option value="days">days</option>
            <option value="hours">hours</option>
          </Select>
        </div>
      );
    case 'choices':
      return <Choices rule={rule} names={names} disabled={disabled} set={set} />;
    default:
      return (
        <TextField
          label={shape === 'cities' ? 'Cities' : shape === 'number' ? 'Number' : 'Text'}
          inputMode={shape === 'number' ? 'decimal' : undefined}
          className="sm:max-w-md"
          value={rule.text}
          disabled={disabled}
          hint={
            shape === 'cities' ? 'Put a comma between them. Capital letters do not matter.' : undefined
          }
          onChange={(event) => {
            set({ text: event.target.value });
          }}
        />
      );
  }
}

/** Few choices: tap them. The business's own tags and campaigns: pick from a list, one after the other. */
function Choices({
  rule,
  names,
  disabled,
  set,
}: {
  rule: DraftRule;
  names: Names;
  disabled: boolean;
  set: (part: Partial<DraftRule>) => void;
}) {
  const { many, choices } = choicesFor(rule.what, names);
  const { values } = rule;
  const without = (value: string) => values.filter((v) => v !== value);
  if (!many) {
    return (
      <ChoiceFieldset legend="Values">
        <ChipGroup label="Values">
          {choices.map(({ value, label }) => (
            <Chip
              key={value}
              label={label}
              selected={values.includes(value)}
              disabled={disabled}
              onSelectedChange={(selected) => {
                set({ values: selected ? [...values, value] : without(value) });
              }}
            />
          ))}
          {values
            .filter((value) => !choices.some((c) => c.value === value))
            .map((value) => (
              <Chip
                key={value}
                label={`A choice that is ${GONE}`}
                disabled={disabled}
                onRemove={() => {
                  set({ values: without(value) });
                }}
              />
            ))}
        </ChipGroup>
      </ChoiceFieldset>
    );
  }
  const noun = rule.what === 'tag' ? 'tag' : 'campaign';
  const left = choices.filter(({ value }) => !values.includes(value));
  return (
    <div className="flex flex-col gap-2">
      {!disabled && (
        <Select
          label={`Add a ${noun}`}
          className="sm:max-w-md"
          value=""
          placeholder={
            choices.length === 0
              ? `You have no ${noun}s yet`
              : left.length === 0
                ? 'All of them are chosen'
                : 'Choose…'
          }
          disabled={left.length === 0}
          onChange={(event) => {
            set({ values: [...values, event.target.value] });
          }}
        >
          {left.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      )}
      {values.length > 0 && (
        <ChipGroup label={`Chosen ${noun}s`}>
          {values.map((value) => (
            <Chip
              key={value}
              label={choices.find((c) => c.value === value)?.label ?? `A ${noun} that is ${GONE}`}
              onRemove={
                disabled
                  ? undefined
                  : () => {
                      set({ values: without(value) });
                    }
              }
            />
          ))}
        </ChipGroup>
      )}
    </div>
  );
}
