'use client';

import { CaretDown, Check } from '../icons';
import * as SelectPrimitive from '@radix-ui/react-select';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../lib/cx';
import { useTheme, useUiText } from '../provider/context';
import { useField } from './field-context';
import { Icon } from './Icon';
import type { SelectOption, SelectProps } from './Select';

/** Themed select: the list follows the current theme (never a plain white dropdown on theatre). */
/** The Radix implementation of Select, loaded after the first load (see Select). */
export default function SelectImpl<V extends string = string>({
  options,
  groups,
  value,
  defaultValue,
  onValueChange,
  placeholder,
  disabled,
  required,
  name,
  id,
  size = 'md',
  leadingIcon,
  className,
  open,
  onOpenChange,
  initialOpen = false,
  focusTrigger = false,
  ...rest
}: SelectProps<V> & { initialOpen?: boolean; focusTrigger?: boolean }) {
  const [own, setOwn] = useState(initialOpen);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusTrigger || initialOpen) triggerRef.current?.focus();
    if (initialOpen && open === undefined) onOpenChange?.(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the light trigger is replaced
  }, []);
  const { t } = useUiText();
  const theme = useTheme();
  const field = useField();
  const renderOption = (option: SelectOption<V>) => (
    <SelectPrimitive.Item
      key={option.value}
      value={option.value}
      disabled={option.disabled}
      className="af-menu__item af-select__item"
    >
      {option.icon && (
        <span className="af-menu__icon" aria-hidden="true">
          {option.icon}
        </span>
      )}
      <span className="af-select__item-text">
        <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
        {option.description && <span className="af-select__item-desc">{option.description}</span>}
      </span>
      <SelectPrimitive.ItemIndicator className="af-select__check">
        <Icon icon={Check} size={16} />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );

  return (
    <SelectPrimitive.Root
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => onValueChange?.(next as V)}
      disabled={disabled ?? field?.disabled}
      required={required ?? field?.required}
      name={name}
      open={open ?? own}
      onOpenChange={(next) => {
        setOwn(next);
        onOpenChange?.(next);
      }}
    >
      <SelectPrimitive.Trigger
        ref={triggerRef}
        id={id ?? field?.id}
        aria-label={rest['aria-label']}
        aria-describedby={field?.describedBy}
        aria-invalid={field?.invalid || undefined}
        className={cx(
          'af-input',
          'af-select',
          `af-input--${size}`,
          field?.invalid && 'af-input--invalid',
          className,
        )}
      >
        {leadingIcon && (
          <span className="af-input__icon" aria-hidden="true">
            {leadingIcon}
          </span>
        )}
        <span className="af-select__value">
          <SelectPrimitive.Value placeholder={placeholder ?? t.select.placeholder} />
        </span>
        <SelectPrimitive.Icon className="af-select__caret">
          <Icon icon={CaretDown} size={16} />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          data-theme={theme}
          position="popper"
          sideOffset={6}
          collisionPadding={12}
          className="af-menu af-select__content"
        >
          <SelectPrimitive.Viewport className="af-select__viewport">
            {options?.map(renderOption)}
            {groups?.map((group) => (
              <SelectPrimitive.Group key={group.label} className="af-select__group">
                <SelectPrimitive.Label className="af-menu__label">{group.label}</SelectPrimitive.Label>
                {group.options.map(renderOption)}
              </SelectPrimitive.Group>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
