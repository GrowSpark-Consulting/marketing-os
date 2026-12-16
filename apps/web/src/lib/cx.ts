/** Joins class names, skipping empty values: cx('a', isOpen && 'b') → 'a b'. */
export function cx(...classes: (string | false | null | undefined)[]): string {
  return classes.filter(Boolean).join(' ');
}
