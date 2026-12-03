'use client';

import {
  Avatar,
  Button,
  DropdownMenu,
  Icon,
  IconButton,
  PillTabs,
  SegmentedControl,
  useUiText,
  type DropdownMenuEntry,
  type SegmentedOption,
} from '@af/ui';
import {
  ArrowsClockwise,
  CaretLeft,
  CheckCircle,
  Cube,
  DotsThreeVertical,
  FloppyDisk,
  Play,
  Plus,
  ScanSmiley,
  User,
  Warning,
  Clock,
} from '@phosphor-icons/react';
import Link from 'next/link';
import { useApp } from '@/lib/app-context';
import type { CameraPreset, FaceSourceId } from '../model';
import {
  type StudioPatient,
  type StudioSafetyItem,
  type StudioSource,
  type StudioTab,
  type StudioTimelineItem,
} from './types';

const TAB_KEYS = {
  anatomy: 'studio.tab.anatomy',
  planning: 'studio.tab.planning',
  evolution: 'studio.tab.evolution',
  ar: 'studio.tab.ar',
  simulation: 'studio.tab.simulation',
} as const;

export interface StudioTopBarProps {
  readonly patient: StudioPatient | null;
  readonly backHref: string;
  readonly tab: StudioTab;
  /** The modes this person may use (permission-gated). */
  readonly tabs: readonly StudioTab[];
  readonly onTabChange: (tab: StudioTab) => void;
  readonly safetyItems: readonly StudioSafetyItem[] | null;
  readonly checklistHref?: string;
  readonly saving: boolean;
  readonly actions: {
    readonly compare: (() => void) | null;
    readonly save: (() => void) | null;
    readonly present: (() => void) | null;
  };
}

/** Back to Pacientes, the patient, the five modes, the checklist pill and the session actions. */
export function StudioTopBar({
  patient,
  backHref,
  tab,
  tabs,
  onTabChange,
  safetyItems,
  checklistHref,
  saving,
  actions,
}: StudioTopBarProps) {
  const { t } = useApp();
  const pending = safetyItems?.filter((i) => !i.ok).length ?? 0;
  const firstPending = safetyItems?.find((i) => !i.ok);
  const checklistTarget = firstPending?.href ?? checklistHref;
  const menu: DropdownMenuEntry[] = [];
  if (actions.compare)
    menu.push({
      key: 'compare',
      label: t('studio.compareSessions'),
      icon: <Icon icon={ArrowsClockwise} />,
      onSelect: actions.compare,
    });
  if (actions.save)
    menu.push({
      key: 'save',
      label: t('studio.saveMap'),
      icon: <Icon icon={FloppyDisk} />,
      onSelect: actions.save,
    });
  if (actions.present)
    menu.push({
      key: 'present',
      label: t('studio.present'),
      icon: <Icon icon={Play} />,
      onSelect: actions.present,
    });
  return (
    <header className="studio-top">
      <div className="studio-top__who">
        <Button
          href={backHref}
          variant="ghost"
          size="sm"
          leadingIcon={<Icon icon={CaretLeft} size={14} />}
          className="studio-top__back"
          aria-label={patient ? t('studio.back') : t('studio.backBuiltIn')}
        >
          <span className="studio-hide-phone">{patient ? t('studio.back') : t('studio.backBuiltIn')}</span>
        </Button>
        {patient ? (
          <div className="studio-patient">
            <Avatar name={patient.name} src={patient.avatarUrl ?? null} size="sm" ring />
            <div className="studio-patient__text">
              <h1 className="studio-patient__name">
                {patient.name}
                {patient.ageYears !== null && (
                  <span className="studio-patient__age">
                    {' '}
                    · {t('studio.patientAge', { age: patient.ageYears })}
                  </span>
                )}
              </h1>
              {patient.sessionLine && (
                <p className="studio-muted-small studio-hide-phone">{patient.sessionLine}</p>
              )}
            </div>
          </div>
        ) : (
          <div className="studio-patient__text">
            <h1 className="studio-patient__name">{t('studio.builtInTitle')}</h1>
            <p className="studio-muted-small studio-hide-phone">{t('studio.builtInSubtitle')}</p>
          </div>
        )}
      </div>
      <PillTabs
        className="studio-top__tabs"
        size="sm"
        aria-label={t('studio.tabsLabel')}
        value={tab}
        onValueChange={(v) => onTabChange(v as StudioTab)}
        items={tabs.map((value) => ({ value, label: t(TAB_KEYS[value]) }))}
      />
      <div className="studio-top__actions">
        {safetyItems && safetyItems.length > 0 && (
          <ChecklistPill pending={pending} href={pending > 0 ? checklistTarget : undefined} />
        )}
        <span className="studio-hide-tablet studio-top__buttons">
          {actions.compare && (
            <Button
              variant="ghost"
              size="sm"
              onClick={actions.compare}
              leadingIcon={<Icon icon={ArrowsClockwise} size={14} />}
            >
              {t('studio.compareSessions')}
            </Button>
          )}
          {actions.save && (
            <Button
              variant="ghost"
              size="sm"
              onClick={actions.save}
              loading={saving}
              leadingIcon={<Icon icon={CheckCircle} size={14} />}
            >
              {t('studio.saveMap')}
            </Button>
          )}
          {actions.present && (
            <Button
              variant="nacre"
              size="sm"
              onClick={actions.present}
              leadingIcon={<Icon icon={Play} size={14} />}
            >
              {t('studio.present')}
            </Button>
          )}
        </span>
        {menu.length > 0 && (
          <span className="studio-show-tablet">
            <DropdownMenu
              items={menu}
              trigger={
                <IconButton
                  aria-label={t('studio.moreActions')}
                  icon={<Icon icon={DotsThreeVertical} size={18} />}
                />
              }
            />
          </span>
        )}
      </div>
    </header>
  );
}

function ChecklistPill({ pending, href }: { pending: number; href?: string }) {
  const { t } = useApp();
  const text =
    pending === 0
      ? t('studio.checklistComplete')
      : pending === 1
        ? t('studio.checklistPendingOne')
        : t('studio.checklistPendingMany', { count: pending });
  const className =
    pending === 0 ? 'studio-checklist studio-checklist--ok' : 'studio-checklist studio-checklist--warn';
  const icon = <Icon icon={pending === 0 ? CheckCircle : Warning} size={14} />;
  if (href) {
    return (
      <Link href={href} className={className}>
        {icon}
        <span>{text}</span>
      </Link>
    );
  }
  return (
    <span className={className} role="status">
      {icon}
      <span>{text}</span>
    </span>
  );
}

export interface CameraRailProps {
  readonly active: CameraPreset | null;
  readonly onPreset: (preset: CameraPreset) => void;
  readonly onZoom: (factor: number) => void;
  readonly onExport: (() => void) | null;
  readonly disabled: boolean;
}

/** Right rail of the canvas: Frente, ¾, Perfil, 360° and more. */
export function CameraRail({ active, onPreset, onZoom, onExport, disabled }: CameraRailProps) {
  const { t } = useApp();
  const presets: { id: CameraPreset; label: string; long: string }[] = [
    { id: 'front', label: t('studio.camera.front'), long: t('studio.camera.front') },
    {
      id: 'three_quarter',
      label: t('studio.camera.threeQuarter'),
      long: t('studio.camera.threeQuarterLong'),
    },
    { id: 'profile', label: t('studio.camera.profile'), long: t('studio.camera.profile') },
    { id: 'orbit', label: t('studio.camera.orbit'), long: t('studio.camera.orbitLong') },
  ];
  const more: DropdownMenuEntry[] = [
    { key: 'in', label: t('studio.camera.zoomIn'), onSelect: () => onZoom(0.8) },
    { key: 'out', label: t('studio.camera.zoomOut'), onSelect: () => onZoom(1.25) },
  ];
  if (onExport) more.push({ key: 'export', label: t('studio.camera.export'), onSelect: onExport });
  return (
    <div
      className="studio-rail"
      role="toolbar"
      aria-label={t('studio.camera.label')}
      aria-orientation="vertical"
    >
      {presets.map((p) => (
        <button
          key={p.id}
          type="button"
          className={active === p.id ? 'studio-rail__btn studio-rail__btn--active' : 'studio-rail__btn'}
          aria-pressed={active === p.id}
          aria-label={p.long}
          disabled={disabled}
          onClick={() => onPreset(p.id)}
        >
          {p.label}
        </button>
      ))}
      <DropdownMenu
        items={more}
        side="left"
        align="start"
        trigger={
          <button
            type="button"
            className="studio-rail__btn"
            aria-label={t('studio.camera.more')}
            disabled={disabled}
          >
            <Icon icon={Plus} size={14} />
          </button>
        }
      />
    </div>
  );
}

export interface FaceSelectorProps {
  readonly sources: readonly StudioSource[];
  readonly active: FaceSourceId;
  readonly onChange: (id: FaceSourceId) => void;
}

/** "Rosto": the patient's real 3D, or the built-in female and male models. */
export function FaceSelector({ sources, active, onChange }: FaceSelectorProps) {
  const { t } = useApp();
  const ui = useUiText();
  const options: SegmentedOption<FaceSourceId>[] = sources.map((s) => {
    // "Em breve" only for a built-in model whose licensed pack is not installed (law 14).
    const suffix =
      s.status === 'processing'
        ? t('studio.face.processing')
        : s.status === 'not_available'
          ? t('studio.face.notAvailable')
          : s.status === 'not_installed'
            ? ui.t.common.comingSoon
            : null;
    return {
      value: s.id,
      disabled: s.status !== 'ready',
      icon: (
        <Icon
          icon={
            s.id === 'patient_scan' || s.id === 'patient_photos'
              ? ScanSmiley
              : s.id === 'model_female'
                ? User
                : Cube
          }
          size={14}
        />
      ),
      label: (
        <span className="studio-face-option" data-status={s.status}>
          {s.label}
          {suffix && (
            <span className="studio-face-option__soon">
              <span aria-hidden="true"> · </span>
              {suffix}
            </span>
          )}
        </span>
      ),
    };
  });
  return (
    <div className="studio-face">
      <span className="studio-face__label" aria-hidden="true">
        {t('studio.face.label')}
      </span>
      <SegmentedControl<FaceSourceId>
        aria-label={t('studio.face.label')}
        size="sm"
        options={options}
        value={active}
        onValueChange={onChange}
      />
    </div>
  );
}

export interface StudioTimelineProps {
  readonly items: readonly StudioTimelineItem[];
  readonly arHref: string | null;
}

/** "LINHA DO TEMPO": the patient's sessions, each going straight to its record; and the AR mirror. */
export function StudioTimeline({ items, arHref }: StudioTimelineProps) {
  const { t } = useApp();
  return (
    <nav className="studio-timeline" aria-label={t('studio.timeline.label')}>
      <span className="studio-eyebrow studio-timeline__title">
        <Icon icon={Clock} size={14} />
        {t('studio.timeline.title')}
      </span>
      <ol className="studio-timeline__track">
        {items.map((item) => (
          <li key={item.id} className={`studio-timeline__item studio-timeline__item--${item.state}`}>
            <Link
              href={item.href}
              className="studio-timeline__link"
              aria-current={item.state === 'current' ? 'step' : undefined}
            >
              <span className="studio-timeline__dot" aria-hidden="true" />
              <span className="studio-timeline__text">{item.label}</span>
              {item.state === 'current' && (
                <span className="af-visually-hidden"> ({t('studio.timeline.current')})</span>
              )}
            </Link>
          </li>
        ))}
      </ol>
      {arHref && (
        <Button
          href={arHref}
          variant="ghost"
          size="sm"
          className="studio-timeline__ar"
          leadingIcon={<Icon icon={ScanSmiley} size={14} />}
        >
          {t('studio.timeline.ar')}
        </Button>
      )}
    </nav>
  );
}
