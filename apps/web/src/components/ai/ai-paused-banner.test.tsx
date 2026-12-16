import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AiPausedBanner } from './ai-paused-banner';

describe('AiPausedBanner', () => {
  it('renders nothing when AI is active', () => {
    const { container } = render(<AiPausedBanner status="active" />);
    expect(container.firstChild).toBeNull();
  });

  it('renders a loading skeleton while checking AI availability', () => {
    render(<AiPausedBanner status="loading" />);
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('Checking AI availability…')).toBeTruthy();
  });

  it('renders the paused message with no reactivation controls or recovery timelines', () => {
    render(<AiPausedBanner status="paused" />);
    const banner = screen.getByRole('status', { name: 'AI availability' });
    expect(banner.textContent).toContain('AI is paused, our team has been notified');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(banner.textContent).not.toMatch(/minutes|hours|ETA|reactivate|resume/i);
  });

  it('renders an unavailable notice when AI status cannot be checked', () => {
    render(<AiPausedBanner status="unavailable" />);
    const banner = screen.getByRole('status', { name: 'AI availability' });
    expect(banner.textContent).toContain('AI availability could not be checked');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
