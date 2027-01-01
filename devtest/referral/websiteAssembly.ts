import 'server-only';
import { createCapturePost } from './captureRoute';
import { createWebsiteStatusGet, type WebsiteStatusPort } from './websiteStatus';

export type WebsiteRuntime = Readonly<{
  // Authenticated and scoped to the exact request by the private assembler.
  capture: NonNullable<Parameters<typeof createCapturePost>[0]>;
  status: (request: Request) => Promise<WebsiteStatusPort | null>;
}>;

// A recovery deployment receives only a protected reader. Neither POST grants
// nor a write-capable provider are accepted by this assembler.
export function createStatusOnlyRoutes(status?: WebsiteRuntime['status']) {
  return {
    capture: createCapturePost(),
    async status(request: Request) {
      try {
        if (status && request.method === 'GET' && !request.signal.aborted) {
          const reader = await status(request);
          if (reader) return await createWebsiteStatusGet(reader)(request);
        }
      } catch { /* No fallback to the regular CRM action. */ }
      return Response.json({ status: 'hold' }, { status: 409, headers: { 'Cache-Control': 'private, no-store' } });
    },
  };
}

export function createWebsiteRoutes(runtime?: WebsiteRuntime) {
  return {
    capture: createCapturePost(runtime?.capture),
    status: createStatusOnlyRoutes(runtime && (request => runtime.status(request))).status,
  };
}

// The public source tree has no operator credentials and no provider authority.
export const websiteRoutes = createWebsiteRoutes();
