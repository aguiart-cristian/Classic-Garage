import { useEffect, useState } from 'preact/hooks';
import { getMediaBlob, getThumbBlob } from '../services/media';
import { Icon } from './Icon';

type PhotoStatus = 'loading' | 'loaded' | 'empty';

/**
 * Displays a locally stored photo from IndexedDB with:
 * - Scoped `URL.createObjectURL` + reliable `URL.revokeObjectURL` cleanup on unmount/change.
 * - Distinct loading skeleton state so empty-state text only renders when no photo exists.
 */
export function VehiclePhoto({
  mediaId,
  alt,
  variant = 'thumb',
  placeholderLabel,
  class: cls = '',
}: {
  mediaId: string | null;
  alt: string;
  variant?: 'thumb' | 'full';
  placeholderLabel?: string;
  class?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<PhotoStatus>(mediaId ? 'loading' : 'empty');

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    if (!mediaId) {
      setUrl(null);
      setStatus('empty');
      return;
    }

    setStatus('loading');
    setUrl(null);

    const load =
      variant === 'thumb'
        ? getThumbBlob(mediaId).then((b) => b ?? getMediaBlob(mediaId))
        : getMediaBlob(mediaId);

    load
      .then((blob) => {
        if (!active) return;
        if (!blob) {
          setUrl(null);
          setStatus('empty');
          return;
        }
        createdUrl = URL.createObjectURL(blob);
        setUrl(createdUrl);
        setStatus('loaded');
      })
      .catch(() => {
        if (!active) return;
        setUrl(null);
        setStatus('empty');
      });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
        createdUrl = null;
      }
    };
  }, [mediaId, variant]);

  if (status === 'loading') {
    return (
      <div
        class={`photo-skeleton ${cls}`.trim()}
        role="status"
        aria-label="Carregando foto"
      />
    );
  }

  if (status === 'loaded' && url) {
    return (
      <img
        src={url}
        alt={alt}
        class={cls}
        loading="lazy"
        onError={() => setStatus('empty')}
      />
    );
  }

  return (
    <>
      <Icon name="car" size={placeholderLabel ? 30 : 20} strokeWidth={1.6} />
      {placeholderLabel && <span>{placeholderLabel}</span>}
    </>
  );
}
