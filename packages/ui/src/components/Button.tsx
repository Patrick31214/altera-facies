'use client';

import type { AnchorHTMLAttributes, ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';
import { cx } from '../lib/cx';
import { Slot } from '../lib/Slot';
import { SmartLink } from '../lib/SmartLink';
import { useUiText } from '../provider/context';
import { Spinner } from './States';

export type ButtonVariant = 'primary' | 'ghost' | 'nacre' | 'danger' | 'quiet';
export type ButtonSize = 'md' | 'sm';

interface ButtonOwnProps {
  /** primary = ink, ghost = outlined, nacre = pearl gradient, danger = signal red, quiet = text only. */
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner, sets aria-busy and ignores clicks while a real wait is happening. */
  loading?: boolean;
  /** Accessible text announced while loading (defaults to the catalog "Carregando"). */
  loadingLabel?: string;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  fullWidth?: boolean;
  children?: ReactNode;
}

export type ButtonAsButtonProps = ButtonOwnProps &
  ButtonHTMLAttributes<HTMLButtonElement> & {
    href?: undefined;
    /** Render the single child element (e.g. a router Link) with the button's look. */
    asChild?: boolean;
    ref?: Ref<HTMLButtonElement>;
  };

export type ButtonAsLinkProps = ButtonOwnProps &
  AnchorHTMLAttributes<HTMLAnchorElement> & {
    /** Renders the button as a link (through the provider's link component). */
    href: string;
    asChild?: undefined;
    disabled?: boolean;
    ref?: Ref<HTMLAnchorElement>;
  };

export type ButtonProps = ButtonAsButtonProps | ButtonAsLinkProps;

function buttonClass(
  variant: ButtonVariant,
  size: ButtonSize,
  fullWidth: boolean | undefined,
  extra?: string,
) {
  return cx('af-btn', `af-btn--${variant}`, `af-btn--${size}`, fullWidth && 'af-btn--block', extra);
}

/** The Nacre button: primary (ink), ghost, nacre (pearl gradient), danger and quiet; md or sm. */
export function Button(props: ButtonProps) {
  const { t } = useUiText();
  const {
    variant = 'primary',
    size = 'md',
    loading = false,
    loadingLabel,
    leadingIcon,
    trailingIcon,
    fullWidth,
    className,
    children,
  } = props;

  const content = (
    <>
      {loading ? (
        <Spinner size={size === 'sm' ? 14 : 16} label={loadingLabel ?? t.common.loading} />
      ) : (
        leadingIcon && (
          <span className="af-btn__icon" aria-hidden="true">
            {leadingIcon}
          </span>
        )
      )}
      {children !== undefined && children !== null && <span className="af-btn__label">{children}</span>}
      {trailingIcon && !loading && (
        <span className="af-btn__icon" aria-hidden="true">
          {trailingIcon}
        </span>
      )}
    </>
  );

  if (props.href !== undefined) {
    const {
      variant: _v,
      size: _s,
      loading: _l,
      loadingLabel: _ll,
      leadingIcon: _li,
      trailingIcon: _ti,
      fullWidth: _f,
      className: _c,
      children: _ch,
      disabled,
      onClick,
      href,
      ...anchorRest
    } = props;
    const inert = disabled || loading;
    return (
      <SmartLink
        {...anchorRest}
        href={href}
        className={buttonClass(variant, size, fullWidth, className)}
        aria-busy={loading || undefined}
        aria-disabled={inert || undefined}
        tabIndex={disabled ? -1 : anchorRest.tabIndex}
        onClick={(event: MouseEvent<HTMLAnchorElement>) => {
          if (inert) {
            event.preventDefault();
            return;
          }
          onClick?.(event);
        }}
      >
        {content}
      </SmartLink>
    );
  }

  const {
    variant: _v,
    size: _s,
    loading: _l,
    loadingLabel: _ll,
    leadingIcon: _li,
    trailingIcon: _ti,
    fullWidth: _f,
    className: _c,
    children: _ch,
    asChild,
    onClick,
    type,
    disabled,
    ...buttonRest
  } = props;

  if (asChild) {
    return (
      <Slot
        {...buttonRest}
        className={buttonClass(variant, size, fullWidth, className)}
        aria-busy={loading || undefined}
      >
        {children}
      </Slot>
    );
  }

  return (
    <button
      {...buttonRest}
      type={type ?? 'button'}
      disabled={disabled}
      className={buttonClass(variant, size, fullWidth, className)}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={(event) => {
        if (loading) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
    >
      {content}
    </button>
  );
}

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'> & {
  /** Required: icon-only buttons need an accessible name. */
  'aria-label': string;
  /** The icon (e.g. `<Icon icon={Bell} />`). */
  icon: ReactNode;
  variant?: 'ghost' | 'plain' | 'primary' | 'nacre';
  size?: ButtonSize;
  /** Optional badge (e.g. unread count or a dot when `true`). */
  badge?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
};

/** A square icon-only button (minimum 32 px, 28 px when small — both above the 24 px target size). */
export function IconButton({
  icon,
  variant = 'ghost',
  size = 'md',
  badge,
  className,
  type,
  ...rest
}: IconButtonProps) {
  return (
    <button
      {...rest}
      type={type ?? 'button'}
      className={cx('af-icon-btn', `af-icon-btn--${variant}`, `af-icon-btn--${size}`, className)}
    >
      <span className="af-icon-btn__glyph" aria-hidden="true">
        {icon}
      </span>
      {badge !== undefined && badge !== false && badge !== null && (
        <span
          className={cx('af-icon-btn__badge', badge === true && 'af-icon-btn__badge--dot')}
          aria-hidden="true"
        >
          {badge === true ? null : badge}
        </span>
      )}
    </button>
  );
}
