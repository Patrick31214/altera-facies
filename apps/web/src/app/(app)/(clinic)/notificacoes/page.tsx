import { NotificationsInbox } from '@/features/platform/NotificationsInbox';
import HomePage from '../inicio/page';

export const metadata = { title: 'Notificações' };

/** Opened directly: the home page with the inbox over it. */
export default function NotificationsPage() {
  return (
    <>
      <HomePage />
      <NotificationsInbox mode="page" />
    </>
  );
}
