'use client';

import { useState, type ComponentProps } from 'react';
import { clientOnly } from '@/lib/lazy';
import type { ReasonModal as ReasonModalImpl } from './ReasonModalImpl';

type Props = ComponentProps<typeof ReasonModalImpl>;

const Impl = clientOnly(() => import('./ReasonModalImpl').then((m) => m.ReasonModal));

/**
 * Confirmation with a required reason (law 16: recorded in the audit log). Its code loads the first
 * time it opens; afterwards it stays mounted so it closes with its animation.
 */
export function ReasonModal(props: Props) {
  const [used, setUsed] = useState(false);
  if (props.open && !used) setUsed(true);
  return used ? <Impl {...props} /> : null;
}
