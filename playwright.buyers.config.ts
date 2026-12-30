import { defineConfig } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base, testMatch:['buyer-markets.spec.ts', 'buyer-readability.spec.ts', 'buyer-identity.spec.ts'], timeout:90000,
  webServer: process.env.CI ? {
    command:'npm run test:e2e:server', url:base.use!.baseURL!, timeout:120000, reuseExistingServer:false,
  } : undefined,
  projects: (['chromium','firefox','webkit'] as const).flatMap(browserName =>
    [{width:360,height:800},{width:768,height:1024},{width:1440,height:900}].map(viewport=>({
      name:browserName+'-'+viewport.width, use:{browserName,viewport,
        // Match the existing locally intercepted SDK tests on headless Chromium.
        ...(browserName === 'chromium' ? { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36' } : {}),
        hasTouch:viewport.width<1024}
    }))),
});
