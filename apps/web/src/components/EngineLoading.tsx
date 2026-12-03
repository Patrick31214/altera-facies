'use client';

import { Skeleton } from '@af/ui';
import { useApp } from '@/lib/app-context';

/**
 * Placeholder while a heavy client-only engine (3D viewer, camera, AR mirror) loads after the page
 * itself is interactive: it keeps the engine's space so nothing shifts (CLS) and is announced once.
 */
export function EngineLoading({ height = '100%', className }: { height?: number | string; className?: string }) {
  const { t } = useApp();
  return (
    <div className={className ? `engine-loading ${className}` : 'engine-loading'} role="status" style={{ minHeight: height }}>
      <Skeleton height={height} radius="md" />
      <span className="visually-hidden">{t('common.loading')}</span>
    </div>
  );
}
