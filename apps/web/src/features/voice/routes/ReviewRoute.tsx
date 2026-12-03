import { ReviewSheet } from '../ReviewSheet';
import { type SearchParams, first, UUID } from './shared';

export function ReviewRoute({ mode, dictationId, searchParams }: { mode: 'intercepted' | 'page'; dictationId: string; searchParams: SearchParams }) {
  if (!UUID.test(dictationId)) return null;
  const sessionId = first(searchParams.sessao);
  const parent = `/voz?ditado=${dictationId}${UUID.test(sessionId) ? `&sessao=${sessionId}` : ''}`;
  return <ReviewSheet mode={mode} dictationId={dictationId} parentHref={parent} />;
}
