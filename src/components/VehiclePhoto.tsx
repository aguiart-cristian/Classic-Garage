import { useEffect, useState } from 'preact/hooks';
import { mediaUrl } from '../services/media';
import { Icon } from './Icon';

/** Exibe a foto armazenada localmente no IndexedDB, com fallback discreto. */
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

  useEffect(() => {
    let active = true;
    if (!mediaId) {
      setUrl(null);
      return;
    }
    mediaUrl(mediaId, variant)
      .then((u) => {
        if (active) setUrl(u);
      })
      .catch(() => {
        if (active) setUrl(null);
      });
    return () => {
      active = false;
    };
  }, [mediaId, variant]);

  if (url) {
    return <img src={url} alt={alt} class={cls} loading="lazy" />;
  }

  return (
    <>
      <Icon name="car" size={placeholderLabel ? 30 : 20} strokeWidth={1.6} />
      {placeholderLabel && <span>{placeholderLabel}</span>}
    </>
  );
}
