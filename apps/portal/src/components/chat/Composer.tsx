'use client';

import { IconButton, Icon } from '@af/ui';
import { Camera, PaperPlaneTilt } from '@af/ui/icons';
import { useId, useRef, useState } from 'react';

/**
 * The message box at the bottom of a conversation: grows with the text, Enter sends on a
 * keyboard (Shift+Enter breaks the line), and a camera button when photos can be sent.
 */
export function Composer({
  label,
  sendLabel,
  photoLabel,
  onSend,
  onPhoto,
  busy,
}: {
  label: string;
  sendLabel: string;
  photoLabel?: string;
  onSend: (text: string) => Promise<boolean>;
  onPhoto?: (file: File) => void;
  busy?: boolean;
}) {
  const [text, setText] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const id = useId();
  const submit = async () => {
    const value = text.trim();
    if (!value || busy) return;
    if (await onSend(value)) setText('');
  };
  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {onPhoto && (
        <>
          <IconButton variant="plain" icon={<Icon icon={Camera} />} aria-label={photoLabel ?? label} onClick={() => file.current?.click()} />
          <input
            ref={file}
            id={`${id}-photo`}
            className="af-visually-hidden"
            type="file"
            accept="image/*"
            capture="environment"
            tabIndex={-1}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onPhoto(f);
              e.target.value = '';
            }}
          />
        </>
      )}
      <label htmlFor={`${id}-text`} className="af-visually-hidden">
        {label}
      </label>
      <textarea
        id={`${id}-text`}
        className="composer__input"
        rows={1}
        maxLength={2000}
        placeholder={label}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && window.matchMedia('(hover: hover)').matches) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      <IconButton type="submit" variant="primary" icon={<Icon icon={PaperPlaneTilt} />} aria-label={sendLabel} disabled={!text.trim() || busy} />
    </form>
  );
}
