/**
 * A storage key read from a business row, checked against the business of the current request.
 * A key under another business's prefix is never signed: the answer is 404, as for any other
 * business's data (CLAUDE.md rule 4, D20).
 */
import { getContext, NotFoundError } from '@marketing-os/core';
import { assertKeyInBusiness, type StorageKey } from '@marketing-os/storage';

export function ownStorageKey(key: string): StorageKey {
  try {
    return assertKeyInBusiness(key, getContext().requireBusinessId());
  } catch {
    throw new NotFoundError();
  }
}
