'use client';

import { useToast } from '@af/ui';
import { useRouter } from 'next/navigation';
import { RouteSheet, useOverlay } from '@/components/overlay/RouteOverlay';
import { useApp } from '@/lib/app-context';
import { PhotosFlow, type PhotosFlowProps } from './PhotosFlow';

type FlowInput = Omit<PhotosFlowProps, 'onCancel' | 'onDone'>;

/** Title of each photo flow. */
function useTitles(mode: FlowInput['mode']) {
  const { t } = useApp();
  return mode === 'reconstruction'
    ? { title: t('face3dPages.photos.titleReconstruction'), description: t('face3dPages.photos.bodyReconstruction') }
    : { title: t('face3dPages.photos.titleStandardized'), description: t('face3dPages.photos.bodyStandardized') };
}

/** Opened from the Studio or Face AI: a sheet over the page (closing returns exactly there). */
export function PhotosOverlay({ flow, parentHref }: { flow: FlowInput; parentHref: string }) {
  const { title, description } = useTitles(flow.mode);
  return (
    <RouteSheet mode="intercepted" parentHref={parentHref} size="xl" title={title} description={description}>
      <OverlayFlow flow={flow} />
    </RouteSheet>
  );
}

function OverlayFlow({ flow }: { flow: FlowInput }) {
  const overlay = useOverlay();
  const router = useRouter();
  const toast = useToast();
  return (
    <PhotosFlow
      {...flow}
      onCancel={() => overlay.close()}
      onDone={(message, href) => {
        if (!href) {
          overlay.closeAfterSave(message);
          return;
        }
        // The overlay's entry becomes the Studio focused on the new head; back returns to before the overlay.
        toast.success(message);
        router.replace(href, { scroll: false });
      }}
    />
  );
}

/** Opened directly (shared link, reload): the same flow as a page. */
export function PhotosPage({ flow, parentHref }: { flow: FlowInput; parentHref: string }) {
  const router = useRouter();
  const toast = useToast();
  return (
    <div className="f3p-flow f3p-flow--page">
      <PhotosFlow
        {...flow}
        onCancel={() => router.push(parentHref)}
        onDone={(message, href) => {
          toast.success(message);
          router.push(href ?? parentHref);
          router.refresh();
        }}
      />
    </div>
  );
}
