'use client';

import { Eye, EyeSlash } from '../icons';
import { useState } from 'react';
import { useUiText } from '../provider/context';
import { TextInput, type TextInputProps } from './Field';
import { Icon } from './Icon';

export type PasswordInputProps = Omit<TextInputProps, 'type' | 'trailing'>;

/** Password field with a show/hide toggle. */
export function PasswordInput(props: PasswordInputProps) {
  const { t } = useUiText();
  const [visible, setVisible] = useState(false);
  return (
    <TextInput
      autoComplete="current-password"
      {...props}
      type={visible ? 'text' : 'password'}
      trailing={
        <button
          type="button"
          className="af-input__btn"
          aria-pressed={visible}
          aria-label={visible ? t.password.hide : t.password.show}
          onClick={() => setVisible((v) => !v)}
        >
          <Icon icon={visible ? EyeSlash : Eye} size={18} />
        </button>
      }
    />
  );
}
