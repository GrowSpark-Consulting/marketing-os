import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Button } from '@/components/ui/button';

// Checks the "dom" test project itself: jsdom, React rendering and user-event clicks.
describe('component test setup', () => {
  it('renders a component and clicks it', async () => {
    let clicks = 0;
    render(
      <Button
        onClick={() => {
          clicks += 1;
        }}
      >
        Save
      </Button>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(clicks).toBe(1);
  });
});
