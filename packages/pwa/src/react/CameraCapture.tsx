'use client';

import { useId, useRef } from 'react';
import { usePwa } from './PwaProvider';

/**
 * Camera capture for phones (photos, documents): opens the rear camera directly where the
 * browser supports `capture`, or the gallery. 44 px touch targets; no hover-only interaction.
 */
export function CameraCapture({ onFiles, accept = 'image/jpeg,image/png,image/webp', multiple = false, facing = 'environment', label, galleryLabel }: { onFiles: (files: File[]) => void; accept?: string; multiple?: boolean; facing?: 'environment' | 'user'; label?: string; galleryLabel?: string }) {
  const { messages: m } = usePwa();
  const id = useId();
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const pick = (input: HTMLInputElement | null) => {
    const files = input?.files ? [...input.files] : [];
    if (files.length) onFiles(files);
    if (input) input.value = '';
  };
  return (
    <div className="af-capture">
      <label className="af-capture__button af-capture__button--primary" htmlFor={`${id}-camera`}>
        {label ?? m.takePhoto}
      </label>
      <input ref={camera} id={`${id}-camera`} className="af-visually-hidden" type="file" accept={accept} capture={facing} multiple={multiple} onChange={() => pick(camera.current)} />
      <label className="af-capture__button" htmlFor={`${id}-gallery`}>
        {galleryLabel ?? m.choosePhoto}
      </label>
      <input ref={gallery} id={`${id}-gallery`} className="af-visually-hidden" type="file" accept={accept} multiple={multiple} onChange={() => pick(gallery.current)} />
    </div>
  );
}
