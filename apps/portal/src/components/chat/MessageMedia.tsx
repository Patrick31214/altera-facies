/** An attachment inside a bubble: images inline (lazy), anything else as a link. */
export function MessageMedia({ media, label }: { media: { kind: string | null; url: string | null } | null; label: string }) {
  if (!media?.url) return null;
  if (media.kind === 'image' || media.kind?.startsWith('image/')) {
    // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived URLs from the API (no image optimizer in between)
    return <img className="bubble-photo" src={media.url} alt="" loading="lazy" decoding="async" />;
  }
  return (
    <a href={media.url} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}
