/**
 * A picture of the media library at its public address (contracts `publishedImageSchema`). A plain `<img>` with its width
 * and height, so the page does not jump while it loads; pictures below the first screen load when scrolled to.
 */
import type { PublishedImage } from '@marketing-os/contracts';

export function Picture({
  image,
  className,
  sizes,
  eager = false,
}: {
  image: PublishedImage;
  className?: string;
  sizes?: string;
  eager?: boolean;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- Addresses of the media library, not of this app; Next's image optimizer would fetch any business's pictures through us.
    <img
      src={image.src}
      width={image.width}
      height={image.height}
      alt={image.alt}
      sizes={sizes}
      className={className}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      fetchPriority={eager ? 'high' : undefined}
    />
  );
}
