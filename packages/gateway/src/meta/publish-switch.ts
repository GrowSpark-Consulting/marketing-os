/**
 * The two switches of publishing (day 19, D29). A campaign goes to Meta only when both are on:
 * - `META_PUBLISH_ENABLED` in the worker's environment, for the whole platform (default: off);
 * - the feature flag `meta_publish` of the business (no row means off).
 * The publisher asks before every step, so switching either off also stops a publish that is under way.
 */
import { getContext } from '@marketing-os/core';

export const META_PUBLISH_FLAG = 'meta_publish';

export type PublishSwitch = () => Promise<boolean>;

export function createPublishSwitch(options: { platformEnabled: boolean }): PublishSwitch {
  return async () => {
    if (!options.platformEnabled) return false;
    const flag = await getContext().db.featureFlag.findFirst({
      where: { key: META_PUBLISH_FLAG },
      select: { enabled: true },
    });
    return flag?.enabled === true;
  };
}
