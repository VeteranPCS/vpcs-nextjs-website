import { isProductionSalesforceRuntime } from '@/lib/salesforce/environment.mjs';
import type { Metadata } from "next";
import { Inter, Poppins, Roboto, Lora } from "next/font/google";
import "./globals.css";
import { Suspense } from "react";
import { RealEstateAgent, WithContext } from "schema-dts";
import Script from "next/script";
import { GoogleLoader } from '@/components/Analytics/GoogleLoader';
import { SpeedInsights } from "@vercel/speed-insights/next"
import { MaxwellRouteTracker, PageviewTracker } from "@/components/Analytics/Trackers";

const BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL;
const GTM_ID = process.env.NEXT_PUBLIC_GOOGLE_TAG_MANAGER_ID || "";

const inter = Inter({
    subsets: ["latin"],
    display: 'swap',
    variable: '--font-inter',
});

const poppins = Poppins({
    weight: ['400', '500', '600', '700'],
    subsets: ['latin'],
    display: 'swap',
    variable: '--font-poppins',
});

const roboto = Roboto({
    weight: ['400', '500', '700'],
    subsets: ['latin'],
    display: 'swap',
    variable: '--font-roboto',
});

const lora = Lora({
    weight: ['400', '700'],
    subsets: ['latin'],
    display: 'swap',
    variable: '--font-lora',
});

const META_TITLE = "Military PCS Moves: Veteran Real Estate Agents & $4,000 VeteranPCS Bonus";
const META_DESCRIPTION = "PCSing? Connect with military-experienced real estate agents who understand your BAH, VA loans, and base requirements. Earn up to $4,000 in VeteranPCS Bonuses, support veteran charities, and make your next PCS your best PCS—at zero cost to you.";

export const metadata: Metadata = {
    metadataBase: new URL(BASE_URL || "https://veteranpcs.com"),
    title: {
        template: "%s | VeteranPCS",
        default: META_TITLE,
    },
    description: META_DESCRIPTION,
    openGraph: {
        type: "website",
        locale: "en_US",
        url: BASE_URL,
        siteName: "VeteranPCS",
        images: [
            {
                url: `${BASE_URL}/opengraph/og-logo.png`,
                width: 1200,
                height: 630,
                alt: "VeteranPCS",
            },
        ],
    },
    twitter: {
        card: "summary_large_image",
        description: META_DESCRIPTION,
        title: META_TITLE,
        images: ['/opengraph/og-logo.png'],
    },
};

const jsonLd: WithContext<RealEstateAgent> =
{
    "@context": "https://schema.org",
    "@type": "RealEstateAgent",
    url: BASE_URL,
    name: "VeteranPCS",
    description: "VeteranPCS was created by veterans for veterans to help make your next PCS move your best PCS move using our agents, lenders, and resources.",
    logo: `${BASE_URL}/opengraph/og-logo.png`,
    image: [
        {
            "@type": "ImageObject",
            url: `${BASE_URL}/opengraph/og-logo.png`,
        }
    ],
    telephone: "+1 719-445-7845",
    address: {
        "@type": "PostalAddress",
        streetAddress: "415 N. Tejon St.",
        addressLocality: "Colorado Springs",
        addressRegion: "CO",
        postalCode: "80903",
        addressCountry: "US"
    },
    geo: {
        "@type": "GeoCoordinates",
        latitude: "38.859055",
        longitude: "-104.813499"
    },
    openingHours: [
        "Mo-Fr 09:00-17:00",
        "Sa 09:00-17:00"
    ],
    priceRange: "$",
    brand: {
        "@type": "Brand",
        name: "VeteranPCS",
        logo: `${BASE_URL}/opengraph/og-logo.png`
    },
    email: 'info@veteranpcs.com',
    knowsAbout: [
        "military relocation",
        "veteran real estate agents",
        "military spouse real estate agents",
        "VA loan",
        "VA loan eligibility",
        "VA rehab loans",
        "VA streamline refinancing",
        "IRRRL",
        "BAH",
        "Basic Allowance for Housing",
        "PCS move",
        "CONUS relocation",
        "OCONUS relocation",
        "military spouse employment",
        "veteran homeownership",
        "commission rebate",
    ],
    areaServed: [
        { "@type": "Country", name: "United States" },
        { "@type": "AdministrativeArea", name: "All 50 U.S. states" },
        { "@type": "Place", name: "OCONUS military installations (overseas assignments)" },
    ],
    serviceArea: {
        "@type": "AdministrativeArea",
        name: "All 50 U.S. states and OCONUS",
    },
    slogan: "Together we'll make it home.",
    sameAs: [
        "https://www.linkedin.com/company/veteranpcs/",
        "https://www.facebook.com/VeteranPCS/",
        "https://www.instagram.com/veteranpcs/",
        "https://www.tiktok.com/@veteranpcs",
    ],
    aggregateRating: {
        "@type": "AggregateRating",
        ratingValue: "5",
        reviewCount: "80"
    }
}

export default function RootLayout({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    const productionTelemetry = isProductionSalesforceRuntime();
    return (
        <html lang="en" className={`scroll-pt-20 ${inter.variable} ${poppins.variable} ${roboto.variable} ${lora.variable}`}>
            <head>
                {productionTelemetry && <GoogleLoader gtmId={GTM_ID} />}
                <Script id={`json-ld-real-estate-agent`} type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
            </head>
            <body className={inter.className}>
                <Suspense fallback={null}>
                    {productionTelemetry && <PageviewTracker />}
                    {process.env.NEXT_PUBLIC_VPCS_ANALYTICS_ENABLED === '1' && <MaxwellRouteTracker />}
                </Suspense>
                {children}
                {productionTelemetry && <SpeedInsights />}
            </body>
        </html>
    );
}
