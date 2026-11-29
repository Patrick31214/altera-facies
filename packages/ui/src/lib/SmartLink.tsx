'use client';

import type { LinkComponentProps } from '../provider/context';
import { useUiContext } from '../provider/context';

/** An anchor rendered with the app's link component (Next.js `Link` when provided to NacreProvider). */
export function SmartLink({ children, ...props }: LinkComponentProps) {
  const { linkComponent: LinkComp } = useUiContext();
  if (LinkComp === 'a') return <a {...props}>{children}</a>;
  return <LinkComp {...props}>{children}</LinkComp>;
}
