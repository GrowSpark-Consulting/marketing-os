/**
 * What a module does when its business is deleted (D36), for whatever is not a row or a file of ours: ads on Facebook, a
 * published website, a phone number. Rows and files need no code here: rows go by the list in
 * packages/db/src/business-data/, files by their place in the storage. How to add one: docs/api/business-deletion.md.
 */
export interface StopRequest {
  requestedAt: Date;
  requestedByUserId: string | null;
  /** The last chance: do what can be done now, there is no next time. */
  force: boolean;
}

export interface BusinessEraser {
  module: string;
  /**
   * Takes the module's things offline and gives up its access. Called in the business's context, right after the deletion
   * was requested and again before the data goes, so it must be safe to repeat. `wait`: not finished, ask again in a few
   * minutes (for a day at most, then with `force`). An error is tried again too.
   */
  stop(request: StopRequest): Promise<'done' | 'wait'>;
}

export function checkedErasers(erasers: readonly BusinessEraser[]): readonly BusinessEraser[] {
  const names = erasers.map((eraser) => eraser.module);
  if (new Set(names).size !== names.length) throw new Error('Two erasers have the same module.');
  return erasers;
}
