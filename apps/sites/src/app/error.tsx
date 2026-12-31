'use client';

/** Storage could not be read and no copy of the site is cached yet. Nothing about the cause is shown. */
export default function SiteError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="s-container s-message">
      <h1>This website is briefly unavailable</h1>
      <p>Please try again in a minute.</p>
      <p>
        <button type="button" className="s-button" onClick={reset}>
          Try again
        </button>
      </p>
    </main>
  );
}
