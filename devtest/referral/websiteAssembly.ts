import 'server-only';
import { createCapturePost } from './captureRoute';
import { createWebsiteStatusGet, type WebsiteStatusPort } from './websiteStatus';

export type WebsiteRuntime = Readonly<{
  // Authenticated and scoped to the exact request by the private assembler.
  capture: NonNullable<Parameters<typeof createCapturePost>[0]>;
  status: (request: Request) => Promise<WebsiteStatusPort | null>;
}>;

export function createWebsiteRoutes(runtime?: WebsiteRuntime) {
  return {
    capture: createCapturePost(runtime?.capture),
    async status(request: Request) {
      try {
        if (runtime && request.method === 'GET' && !request.signal.aborted) {
          const reader = await runtime.status(request);
          if (reader) return await createWebsiteStatusGet(reader)(request);
        }
      } catch { /* No fallback to the regular CRM action. */ }
      return Response.json({ status: 'hold' }, { status: 409, headers: { 'Cache-Control': 'private, no-store' } });
    },
  };
}

// The public source tree has no operator credentials and no provider authority.
export const websiteRoutes = createWebsiteRoutes();
