import type { Metadata } from 'next';
import { Invitation } from '@/components/auth/Invitation';
import { ApiError, serverApi, unwrap } from '@/lib/api/server';
import { signInErrorMessage } from '@/lib/auth-flow';
import { getT } from '@/lib/locale';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('auth.title') };
}

/**
 * The link of a clinic's invitation: the patient confirms the invited contact with a code and
 * the portal opens with that clinic (also when the person already has an account).
 */
export default async function InvitationPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = await getT();
  const api = await serverApi();
  let invitation = null;
  let problem: string | undefined;
  try {
    invitation = await unwrap(api.GET('/portal/invitations/{token}', { params: { path: { token } } }));
  } catch (error) {
    if (!(error instanceof ApiError) || error.status >= 500) throw error;
    const m = signInErrorMessage(error, (iso) => iso);
    problem = t(m.key === 'errors.generic' || m.key === 'errors.validation' ? 'invite.invalid' : m.key, m.params);
  }
  return <Invitation token={token} invitation={invitation} problem={problem} />;
}
