'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import type { ResultDays } from '@/lib/api/endpoints-campaigns';

/** The days the numbers count. Without any: everything so far. */
export function useResultDays() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // The server refuses it too; days are written so that their text is in order.
  const problem = from !== '' && to !== '' && from > to;
  const days: ResultDays = problem
    ? {}
    : { ...(from === '' ? {} : { from }), ...(to === '' ? {} : { to }) };
  return {
    from,
    to,
    setFrom,
    setTo,
    problem,
    days,
    chosen: !problem && (from !== '' || to !== ''),
    clear: () => {
      setFrom('');
      setTo('');
    },
  };
}

export function ResultDaysFields({ days }: { days: ReturnType<typeof useResultDays> }) {
  return (
    <div className="flex w-full flex-wrap items-start gap-3 sm:w-auto">
      <TextField
        label="Numbers from"
        type="date"
        className="w-full sm:w-40"
        value={days.from}
        onChange={(event) => {
          days.setFrom(event.target.value);
        }}
      />
      <TextField
        label="Numbers to"
        type="date"
        className="w-full sm:w-40"
        value={days.to}
        error={days.problem ? 'Choose a day after the first one.' : undefined}
        onChange={(event) => {
          days.setTo(event.target.value);
        }}
      />
      {(days.from !== '' || days.to !== '') && (
        <Button size="sm" variant="subtle" className="sm:mt-7" onClick={days.clear}>
          Show everything so far
        </Button>
      )}
    </div>
  );
}
