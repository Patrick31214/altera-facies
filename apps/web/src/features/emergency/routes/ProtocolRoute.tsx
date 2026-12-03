import { ProtocolSheet } from '../ProtocolSheet';
import { type SearchParams, first, UUID, caps } from './shared';

export async function ProtocolRoute({ mode, protocolId, searchParams }: { mode: 'intercepted' | 'page'; protocolId: string | null; searchParams: SearchParams }) {
  const c = await caps();
  if (!c.protocolRead || (protocolId === null && !c.protocolManage)) return null;
  if (protocolId !== null && !UUID.test(protocolId)) return null;
  const version = first(searchParams.versao);
  return <ProtocolSheet mode={mode} protocolId={protocolId} versionId={UUID.test(version) ? version : null} caps={{ manage: c.protocolManage, approve: c.protocolApprove }} />;
}
