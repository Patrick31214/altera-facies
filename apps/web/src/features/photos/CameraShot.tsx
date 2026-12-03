'use client';

import { Button, Icon } from '@af/ui';
import { ArrowsClockwise, Camera } from '@af/ui/icons';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CameraProblem, classifyCameraError, currentPlatform, stopStream, type CameraErrorKind, type PlatformInfo } from '@/features/camera';
import { stillFromVideo } from '@/features/face-capture/photo';
import { useApp } from '@/lib/app-context';
import { CaptureGuide } from './CaptureGuide';
import type { PhotoAngle } from './types';

type Facing = 'environment' | 'user';

/** The camera at its largest still resolution, facing the patient (rear) or the person holding it (front). */
async function openCamera(facing: Facing, platform: PlatformInfo): Promise<MediaStream> {
  if (!platform.isSecureContext) throw Object.assign(new Error('insecure context'), { name: 'InsecureContextError' });
  if (!platform.hasMediaDevices) throw Object.assign(new Error('no mediaDevices'), { name: 'UnsupportedError' });
  const ladder: MediaTrackConstraints[] = [{ facingMode: facing, width: { ideal: 4096 }, height: { ideal: 4096 } }, { facingMode: facing }, {}];
  let last: unknown = null;
  for (const video of ladder) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (e) {
      last = e;
      if (classifyCameraError(e) !== 'not_found') throw e;
    }
  }
  throw last instanceof Error ? last : new Error('camera unavailable');
}

/**
 * The live camera with the guide for one standard angle and a shutter. Frames never leave the device until the
 * person keeps the photo; the still is taken unmirrored at full resolution.
 */
export default function CameraShot({ angle, onShot, alternative }: { angle: PhotoAngle; onShot: (shot: { blob: Blob; width: number; height: number }) => void; alternative: ReactNode }) {
  const { t } = useApp();
  const video = useRef<HTMLVideoElement>(null);
  const [facing, setFacing] = useState<Facing>('environment');
  const [problem, setProblem] = useState<{ kind: CameraErrorKind; platform: PlatformInfo } | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    let stream: MediaStream | null = null;
    const platform = currentPlatform();
    openCamera(facing, platform).then(
      async (s) => {
        if (!live) return stopStream(s);
        stream = s;
        const v = video.current;
        if (!v) return;
        v.srcObject = s;
        await v.play().catch(() => undefined);
        if (live) setReady(true);
      },
      (e) => live && setProblem({ kind: classifyCameraError(e), platform }),
    );
    return () => {
      live = false;
      stopStream(stream);
    };
  }, [facing, attempt]);

  if (problem) return <CameraProblem kind={problem.kind} platform={problem.platform} onRetry={() => (setProblem(null), setReady(false), setAttempt((n) => n + 1))} alternative={alternative} />;

  const shoot = async () => {
    if (!video.current) return;
    setBusy(true);
    try {
      onShot(await stillFromVideo(video.current));
    } catch (e) {
      setProblem({ kind: classifyCameraError(e), platform: currentPlatform() });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="photo-camera">
      <div className="photo-camera__frame">
        <video ref={video} playsInline muted className={facing === 'user' ? 'photo-camera__video photo-camera__video--mirror' : 'photo-camera__video'} aria-label={t('photos.capture.preview')} />
        <CaptureGuide angle={angle} />
      </div>
      <div className="photo-camera__bar">
        <Button size="sm" variant="ghost" leadingIcon={<Icon icon={ArrowsClockwise} />} onClick={() => (setReady(false), setFacing((f) => (f === 'user' ? 'environment' : 'user')))}>
          {t('photos.capture.switchCamera')}
        </Button>
        <Button leadingIcon={<Icon icon={Camera} />} disabled={!ready} loading={busy} onClick={() => void shoot()}>
          {t('photos.capture.shoot')}
        </Button>
        {alternative}
      </div>
    </div>
  );
}
