import { CopilotOverlay } from '@/components/CopilotOverlay';
import HomePage from '../inicio/page';

export const metadata = { title: 'Copilot' };

/** Opened directly: the home page with the Copilot over it. */
export default async function CopilotPage() {
  return (
    <>
      <HomePage />
      <CopilotOverlay mode="page" />
    </>
  );
}
