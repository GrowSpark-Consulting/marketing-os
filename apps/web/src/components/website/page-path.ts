/** A page address made from its title: "About us" → "/about-us". The API checks the result. */
export function slugForPath(title: string): string {
  const slug = title
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return slug === '' ? '' : `/${slug}`;
}
