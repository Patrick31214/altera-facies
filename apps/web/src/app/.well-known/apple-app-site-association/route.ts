import { aasaConfig, appleAppSiteAssociation } from '@/lib/apple-app-site-association';

/**
 * Build 5B · `/.well-known/apple-app-site-association` (universal links and passkeys of the iPhone/iPad app),
 * served as JSON without redirects, from APPLE_TEAM_ID and IOS_BUNDLE_IDS. Not found while they are not set.
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  const config = aasaConfig(process.env);
  if (!config)
    return new Response('Not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  return new Response(JSON.stringify(appleAppSiteAssociation(config)), {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' },
  });
}
