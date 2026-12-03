import { AuthenticatorOverlayRoute } from '@/features/account/routes/AuthenticatorOverlayRoute';

export default function Intercepted() {
  return <AuthenticatorOverlayRoute mode="intercepted" />;
}
