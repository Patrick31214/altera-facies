import {
  Children,
  cloneElement,
  isValidElement,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';
import { cx } from './cx';

type AnyProps = Record<string, unknown>;

function mergeHandlers(slotHandler: unknown, childHandler: unknown): unknown {
  if (typeof slotHandler !== 'function') return childHandler;
  if (typeof childHandler !== 'function') return slotHandler;
  return (...args: unknown[]) => {
    (childHandler as (...a: unknown[]) => void)(...args);
    const event = args[0] as { defaultPrevented?: boolean } | undefined;
    if (!event?.defaultPrevented) (slotHandler as (...a: unknown[]) => void)(...args);
  };
}

export interface SlotProps extends HTMLAttributes<HTMLElement> {
  children?: ReactNode;
  ref?: Ref<HTMLElement>;
}

/**
 * Renders its only child with the slot's props merged in (class names joined, event handlers chained,
 * the child's own props winning otherwise). Powers `asChild` on Button and SideNavItem.
 */
export function Slot({ children, ...slotProps }: SlotProps) {
  const child = Children.only(children);
  if (!isValidElement(child)) return null;
  const element = child as ReactElement<AnyProps>;
  const childProps = element.props;
  const merged: AnyProps = { ...slotProps, ...childProps };
  for (const key of Object.keys(slotProps)) {
    if (/^on[A-Z]/.test(key)) merged[key] = mergeHandlers((slotProps as AnyProps)[key], childProps[key]);
  }
  merged.className = cx(slotProps.className, childProps.className as string | undefined);
  if (slotProps.style || childProps.style) {
    merged.style = { ...slotProps.style, ...(childProps.style as object | undefined) };
  }
  return cloneElement(element, merged);
}
