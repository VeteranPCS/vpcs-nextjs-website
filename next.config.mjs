import referralMarkets from './lib/blog/referral-markets.json' with { type: 'json' };
import { readdirSync } from 'node:fs';
import { withBotId } from 'botid/next/config';
import { resolveSalesforceEnvironment, isProductionSalesforceRuntime } from './lib/salesforce/environment.mjs';

const salesforceEnvironment = resolveSalesforceEnvironment();
const productionTelemetry = isProductionSalesforceRuntime();
const salesforceImageOrigin = salesforceEnvironment.profile === 'mock' ? '' : salesforceEnvironment.restOrigin;
const conciergeFixture = salesforceEnvironment.profile === 'mock' && process.env.VPCS_BROWSER_FIXTURE === '1'
  && process.env.NODE_ENV === 'development' && process.env.VERCEL !== '1';
const localAnalyticsCapture = salesforceEnvironment.profile === 'mock' && process.env.VPCS_BROWSER_FIXTURE === '1'
  && process.env.VERCEL !== '1' && process.env.NEXT_PUBLIC_POSTHOG_ENABLE_LOCAL_CAPTURE === '1'
  && process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN === 'phc_e2e_local_capture_only';
const videoFrameOrigin = salesforceEnvironment.profile === 'mock' ? '' : ' https://www.youtube-nocookie.com';
const captchaScripts = salesforceEnvironment.profile === 'mock' ? '' : ' https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/';
const captchaFrames = salesforceEnvironment.profile === 'mock' ? '' : ' https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/';
const captchaConnections = salesforceEnvironment.profile === 'mock' ? '' : ' https://www.google.com/recaptcha/';
const nonProductionCsp = `default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'; frame-ancestors 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'${captchaScripts}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${salesforceImageOrigin}; font-src 'self' data:; connect-src 'self'${captchaConnections}; frame-src 'self'${videoFrameOrigin}${captchaFrames}; worker-src 'self' blob:;`;

// Content-Security-Policy, enforced on every route.
// script-src/style-src keep 'unsafe-inline' because Next.js emits inline
// hydration/bootstrap scripts and the app injects runtime styles (styled-jsx,
// emotion/MUI, styled-components, AOS); a nonce cannot cover those cleanly here.
// Salesforce/Slack/OpenPhone/Anthropic are server-side only, so they are not
// listed in connect-src (the browser only ever talks to first-party endpoints).
//
// GTM is a tag LOADER: it injects third-party tags at runtime that a static
// allowlist can't infer. The tags live on production today — Microsoft Clarity
// (*.clarity.ms), Ahrefs Analytics (analytics.ahrefs.com) and the Google Ads /
// DoubleClick conversion + remarketing stack — so they are allowlisted here to
// avoid breaking anything that works now. The doubleclick.net / googlesyndication
// families are wildcarded ONLY in the non-script directives (they can't execute
// code there); script-src stays pinned to specific origins. Vercel's preview
// toolbar (vercel.live) is intentionally NOT listed — it is preview-only, not a
// production dependency.
const siteCsp = `
  default-src 'self';
  base-uri 'self';
  object-src 'none';
  form-action 'self';
  frame-ancestors 'self';
  script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://www.google-analytics.com https://ssl.google-analytics.com https://va.vercel-scripts.com https://us-assets.i.posthog.com https://www.clarity.ms https://*.clarity.ms https://analytics.ahrefs.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://pagead2.googlesyndication.com https://adservice.google.com${captchaScripts};
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob: https://veteranpcs.my.salesforce.com https://lh3.googleusercontent.com https://www.googletagmanager.com https://www.google-analytics.com https://*.clarity.ms https://www.google.com https://*.doubleclick.net https://*.g.doubleclick.net https://pagead2.googlesyndication.com https://www.googleadservices.com;
  font-src 'self' data:;
  connect-src 'self' https://us.i.posthog.com https://us-assets.i.posthog.com https://us.posthog.com https://www.google-analytics.com https://region1.google-analytics.com https://analytics.google.com https://www.googletagmanager.com https://vitals.vercel-insights.com https://*.clarity.ms https://analytics.ahrefs.com https://www.google.com https://*.doubleclick.net https://*.g.doubleclick.net https://www.googleadservices.com https://pagead2.googlesyndication.com https://ade.googlesyndication.com https://cct.google;
  frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://www.googletagmanager.com https://*.doubleclick.net https://*.g.doubleclick.net https://www.googleadservices.com https://www.google.com https://recaptcha.google.com/recaptcha/;
  worker-src 'self' blob:;
  upgrade-insecure-requests;
`;

// Portraits are served from public/ by Next.js and Vercel. Keep their filenames
// here so resolving a partner or author does not require image files in a function bundle.
const partnerHeadshotPaths = ['agents', 'lenders'].flatMap((folder) =>
  readdirSync(new URL(`./public/images/${folder}/`, import.meta.url), { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:jpe?g|png|webp)$/.test(entry.name))
    .map((entry) => `/images/${folder}/${entry.name}`),
).sort().join('\n');

const toCspHeaderValue = (csp) => csp.replace(/\s{2,}/g, ' ').trim();

/** @type {import('next').NextConfig} */
// Keep CLAUDE.md as the single operational guide; next dev must not append a second guide.
const nextConfig = {
  agentRules: false,
  // Form action arguments contain contact data and single-use CAPTCHA tokens.
  logging: { serverFunctions: false },
  distDir: process.env.VPCS_NEXT_DIST_DIR || '.next',
  outputFileTracingIncludes: {
    '/blog/*/{opengraph-image*,twitter-image*}': [
      './content/blog/*.mdx',
      './public/images/blog/*/{main,hero}*.{webp,png,jpg,jpeg,gif}',
      './public/assets/blogctabgimage.webp',
      './public/icon/VeteranPCSlogo.svg',
      './styles/lora-font/Lora-Bold.ttf',
    ],
  },
  env: {
    VPCS_BLOG_HEADSHOT_PATHS: partnerHeadshotPaths,
    // Only the protected, read-only integration Preview rehearses the entire
    // market matrix. Production and other branches keep their explicit flags.
    ...(process.env.VERCEL_ENV === 'preview' && salesforceEnvironment.profile === 'webdev' &&
      process.env.VERCEL_GIT_COMMIT_REF === 'codex/buyers-20261229-integration'
      ? { NEXT_PUBLIC_BUYER_MARKETS: 'all' } : {}),
    // Rehearse exactly the six markets on this protected Preview. Production
    // continues to use the explicit NEXT_PUBLIC_BUYER_MARKETS release list.
    ...(process.env.VERCEL_ENV === 'preview' && salesforceEnvironment.profile === 'webdev' &&
      process.env.VERCEL_GIT_COMMIT_REF === 'codex/buyers-six-markets'
      ? { NEXT_PUBLIC_BUYER_MARKETS: Object.keys(referralMarkets).join(',') } : {}),
    NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED: productionTelemetry || localAnalyticsCapture ? '1' : '0',
    ...(productionTelemetry ? {} : { NEXT_PUBLIC_CONCIERGE_ENABLED: conciergeFixture ? '1' : '0' }),
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload'
          },
          // Enforced CSP for every route.
          { key: "Content-Security-Policy", value: toCspHeaderValue(productionTelemetry ? siteCsp : nonProductionCsp) },
          // Same-origin /ingest requests must not forward landing queries in Referer.
          { key: 'Referrer-Policy', value: 'strict-origin' },
        ],
      },
      {
        source: "/api/:path*",
        headers: [
          // NOTE: no Access-Control-Allow-Credentials — it is invalid (and a
          // security smell) alongside a wildcard Access-Control-Allow-Origin.
          { key: "Access-Control-Allow-Origin", value: "*" },
          { key: "Access-Control-Allow-Methods", value: "GET,OPTIONS,PATCH,DELETE,POST,PUT" },
          { key: "Access-Control-Allow-Headers", value: "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version" },
        ]
      }
    ]
  },
  images: {
    // The image optimizer applies remotePatterns to the first URL only.
    ...(productionTelemetry ? {} : { maximumRedirects: 0 }),
    remotePatterns: [
      ...(salesforceImageOrigin ? [{ protocol: /** @type {'https'} */ ('https'), hostname: new URL(salesforceImageOrigin).hostname }] : []),
      ...(productionTelemetry ? [{ protocol: /** @type {'https'} */ ('https'), hostname: 'lh3.googleusercontent.com' }] : []),
    ],
    dangerouslyAllowSVG: true,
    contentDispositionType: 'attachment',
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
    minimumCacheTTL: 2678400, // 31 days
  },
  async rewrites() {
    if (!productionTelemetry) return [];
    return [
      {
        source: '/ingest/static/:path*',
        destination: 'https://us-assets.i.posthog.com/static/:path*',
      },
      {
        source: '/ingest/array/:path*',
        destination: 'https://us-assets.i.posthog.com/array/:path*',
      },
      {
        source: '/ingest/:path*',
        destination: 'https://us.i.posthog.com/:path*',
      },
    ];
  },
  skipTrailingSlashRedirect: true,
  async redirects() {
    return [
      { source: "/find-an-agent", destination: "/agents", permanent: true },
      { source: "/intership", destination: "/internship", permanent: true },
      { source: "/intership/", destination: "/internship", permanent: true },
      {
        source: "/blog/us-military-bases/:path*/:slug",
        destination: "/blog/:slug",
        permanent: true,
      },
      {
        source: "/blog/va-loan-help/:path*/:slug",
        destination: "/blog/:slug",
        permanent: true,
      },
      {
        source: "/blog/pcs-help/:path*/:slug",
        destination: "/blog/:slug",
        permanent: true,
      },
      {
        source: "/blog/military-transition-help/:path*/:slug",
        destination: "/blog/:slug",
        permanent: true,
      },
      {
        source: "/blog/things-to-do/:path*/:slug",
        destination: "/blog/:slug",
        permanent: true,
      },
      {
        source: "/sitemap_index.xml",
        destination: "/sitemap.xml",
        permanent: true,
      },
      {
        source: '/home',
        destination: '/',
        permanent: true,
      },
      {
        source: '/main',
        destination: '/',
        permanent: true,
      },
      {
        source: '/(new|old|backup|bk|bc|wp|wordpress|feed)',
        destination: '/',
        permanent: true,
      },

      {
        source: '/blog/what-military-bases-are-in-colorado-2',
        destination: '/blog/what-military-bases-are-in-colorado',
        permanent: true,
      },
      {
        source: '/what-military-bases-are-in-colorado-2',
        destination: '/blog/what-military-bases-are-in-colorado',
        permanent: true,
      },
      {
        source: '/blog/best-places-to-live-near-ft-eisenhower-augusta-georgia-veteranpcs',
        destination: '/blog/best-places-to-live-near-ft-gordon-augusta-georgia',
        permanent: true,
      },
      {
        source: '/blog/best-places-to-live-near-fort-moore-a-comprehensive-guide-for-pcsing-military-personnel',
        destination: '/blog/best-places-to-live-near-fort-benning',
        permanent: true,
      },
      {
        source: '/blog/best-places-to-live-near-fort-cavazos-fort-hood',
        destination: '/blog/best-places-to-live-near-fort-hood',
        permanent: true,
      },
    ]
  }
};

export default productionTelemetry ? withBotId(nextConfig) : nextConfig;
