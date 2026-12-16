import { useId } from 'react';
import { Credits } from './credits';
import { featureLabel, finiteOrNull, rankFeatures, type AiUsageFeature } from './usage';

export type UsageByFeatureProps = {
  features: readonly AiUsageFeature[];
  locale: string;
};

/**
 * Credits per feature as a ranked list: the name and its credits as text, with a thin bar for
 * comparison. The bar is decorative (aria-hidden); the text carries every value.
 */
export function UsageByFeature({ features, locale }: UsageByFeatureProps) {
  const headingId = useId();
  const ranked = rankFeatures(features);
  const max = Math.max(0, ...ranked.map((f) => finiteOrNull(f.credits) ?? 0));

  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <h3 id={headingId} className="flex min-h-7 items-center text-body font-semibold text-fg">
        By feature
      </h3>
      {ranked.length === 0 ? (
        <p className="mt-2 text-body text-fg-subtle">No feature usage to show.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-3">
          {ranked.map((feature, index) => {
            const credits = finiteOrNull(feature.credits);
            const label = featureLabel(feature);
            const unnamed = !feature.label?.trim();
            const width = credits !== null && max > 0 ? (Math.max(credits, 0) / max) * 100 : 0;
            return (
              <li key={`${feature.feature}-${index}`} className="min-w-0">
                <div className="flex items-baseline justify-between gap-3 text-body">
                  <span className="min-w-0 break-words text-fg">
                    {label}
                    {unnamed && feature.feature.trim() !== '' && (
                      <span className="block font-mono text-caption break-all text-fg-subtle">
                        {feature.feature}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-fg tabular-nums">
                    <Credits value={credits} locale={locale} />
                  </span>
                </div>
                <div aria-hidden="true" className="mt-1.5 h-2">
                  {width > 0 && (
                    <div
                      className="h-full min-w-0.5 rounded-e-[4px] bg-brand"
                      style={{ width: `${width}%` }}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
