import type { AnyAction } from '../../actions/types';
import './notify';
import './engine';
import './assess';
import { acknowledgeAlert, cancelPlan, careDashboard, getPlan, listPlans, resolveAlert, sendCheckinNow, startPlan } from './plans';
import { portalCare, portalCarePhoto, portalCareReply } from './portal';
import { archiveProtocol, createProtocol, installDefaults, listProtocols, updateProtocol } from './protocols';

/** Care AI follow-up from day 0 to day 5: actions (registered by ../build2.ts). */
export const actions: AnyAction[] = [
  careDashboard,
  listPlans,
  getPlan,
  startPlan,
  cancelPlan,
  sendCheckinNow,
  acknowledgeAlert,
  resolveAlert,
  listProtocols,
  createProtocol,
  updateProtocol,
  archiveProtocol,
  installDefaults,
  portalCare,
  portalCareReply,
  portalCarePhoto,
] as unknown as AnyAction[];
