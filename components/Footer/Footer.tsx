import React from "react";
import classes from "./Footer.module.css";
import Image from "next/image";
import TrackedCtaLink from "@/components/common/TrackedCtaLink";

const Locations = () => {
  const locations = [
    "Alabama",
    "Alaska",
    "Arizona",
    "Arkansas",
    "California",
    "Colorado",
    "Connecticut",
    "Delaware",
    "Florida",
    "Georgia",
    "Hawaii",
    "Idaho",
    "Illinois",
    "Indiana",
    "Iowa",
    "Kansas",
    "Kentucky",
    "Louisiana",
    "Maine",
    "Maryland",
    "Massachusetts",
    "Michigan",
    "Minnesota",
    "Mississippi",
    "Missouri",
    "Montana",
    "Nebraska",
    "Nevada",
    "New Hampshire",
    "New Jersey",
    "New Mexico",
    "New York",
    "North Carolina",
    "North Dakota",
    "Ohio",
    "Oklahoma",
    "Oregon",
    "Pennsylvania",
    "Rhode Island",
    "South Carolina",
    "South Dakota",
    "Tennessee",
    "Texas",
    "Utah",
    "Vermont",
    "Virginia",
    "Washington",
    "Washington DC",
    "West Virginia",
    "Wisconsin",
    "Wyoming",
  ];
  const currentDate = new Date();
  const currentYear = currentDate.getFullYear();
  const exploreLinks = [
    { href: "/how-it-works", label: "How It Works", intent: "navigate" },
    { href: "/bah-calculator", label: "BAH Calculator", intent: "calculator" },
    { href: "/va-loan-calculator", label: "VA Loan Calculator", intent: "calculator" },
    { href: "/pcs-resources", label: "Guides & PCS Resources", intent: "navigate_content" },
    { href: "/contact-agent", label: "Find an Agent", intent: "contact_agent" },
    { href: "/contact-lender", label: "Find a Lender", intent: "contact_lender" },
  ];

  const formattedLocation = (location: string) => {
    return location.toLowerCase().replace(/\s+/g, "-");
  };

  return (
    <div className={classes.FooterLocationsContainer}>
      <div className={classes.FooterContainer}>
        <div className="container mx-auto">
          <details className="mx-5 mb-8 rounded-xl border border-white/30 px-4 py-3 text-white md:hidden">
            <summary className="cursor-pointer text-center roboto text-2xl font-bold">
              Locations
            </summary>
            <div className="mt-5 grid grid-cols-1 gap-2">
              {locations.map((location, index) => (
                <div key={index} className={classes.LocationItem}>
                  <TrackedCtaLink
                    href={`/${formattedLocation(location)}`}
                    className="flex min-h-11 items-center justify-center text-center roboto text-base font-medium text-white"
                    cta={{
                      ctaId: 'footer_location_state',
                      ctaIntent: 'state_page',
                      ctaPosition: 'footer_locations_mobile',
                      ctaComponent: 'site_footer',
                      ctaLabel: location,
                      destination: `/${formattedLocation(location)}`,
                      stateSlug: formattedLocation(location),
                    }}
                  >
                    {location}
                  </TrackedCtaLink>
                </div>
              ))}
            </div>
          </details>
          <div className="mb-10 hidden justify-center items-center roboto font-bold md:flex">
            <div className="text-white text-center roboto text-3xl font-bold">
              LOCATIONS
            </div>
          </div>
          <div className="hidden grid-cols-1 gap-2 md:grid md:grid-cols-3 lg:grid-cols-4">
            {locations.map((location, index) => (
              <div key={index} className={classes.LocationItem}>
                <TrackedCtaLink
                  href={`/${formattedLocation(location)}`}
                  className="flex min-h-11 items-center justify-center text-white text-center roboto text-base font-medium"
                  cta={{
                    ctaId: 'footer_location_state',
                    ctaIntent: 'state_page',
                    ctaPosition: 'footer_locations_desktop',
                    ctaComponent: 'site_footer',
                    ctaLabel: location,
                    destination: `/${formattedLocation(location)}`,
                    stateSlug: formattedLocation(location),
                  }}
                >
                  {location}
                </TrackedCtaLink>
              </div>
            ))}
          </div>
          <div className="mt-10 px-5">
            <div className="md:flex sm:block sm:justify-center text-center flex-wrap gap-5 md:justify-between items-center">
              <div>
                <TrackedCtaLink
                  href="/terms-of-use"
                  className="inline-flex items-center min-h-11 text-white text-center roboto text-lg font-medium"
                  cta={{
                    ctaId: 'footer_terms',
                    ctaIntent: 'legal_navigation',
                    ctaPosition: 'footer_legal',
                    ctaComponent: 'site_footer',
                    ctaLabel: 'Terms Of Service',
                    destination: '/terms-of-use',
                  }}
                >
                  Terms Of Service
                </TrackedCtaLink>
              </div>
              <div className="my-7 md:my-0">
                <span className="text-white text-center roboto text-lg font-medium">
                  VeteranPCS ©2021 - {currentYear}
                </span>
              </div>
              <div>
                <TrackedCtaLink
                  href="/privacy-policy"
                  className="inline-flex items-center min-h-11 text-white text-center roboto text-lg font-medium"
                  cta={{
                    ctaId: 'footer_privacy',
                    ctaIntent: 'legal_navigation',
                    ctaPosition: 'footer_legal',
                    ctaComponent: 'site_footer',
                    ctaLabel: 'Privacy Policy',
                    destination: '/privacy-policy',
                  }}
                >
                  Privacy Policy{" "}
                </TrackedCtaLink>
              </div>
            </div>
            <p className="mt-4 text-center text-base text-white">
              We use Google Analytics to understand how visitors use this site.{" "}
              <a href="https://policies.google.com/technologies/partner-sites"
                 className="inline-block py-2 underline underline-offset-4" rel="noreferrer">
                How Google collects and uses data
              </a>
            </p>
          </div>
        </div>
      </div>
      <div className={classes.Footer}>
        <div className="container mx-auto">
          <div className="grid md:grid-cols-3 grid-cols-1 gap-8">
            <div>
              <div>
                <Image
                  width={200}
                  height={52}
                  className="w-[200px] h-[52px]"
                  src="/icon/solid-oak-logo.svg"
                  alt=""
                />
              </div>
              <div className="text-white text-[14px] font-medium roboto my-4">
                <p>Solid Oak Realty, Inc.</p>
                <p>D.B.A. VeteranPCS</p>
                <p>415 N. Tejon St.</p>
                <p>Colorado Springs, CO 80903</p>
                <p>License: ER.100089091</p>
              </div>
              <div className="flex items-center">
                <div>
                  <Image
                    width={100}
                    height={100}
                    className="w-auto h-auto"
                    src="/icon/foot2.svg"
                    alt=""
                  />
                </div>
                <div>
                  <Image
                    width={100}
                    height={100}
                    className="w-auto h-auto"
                    src="/icon/foot3.svg"
                    alt=""
                  />
                </div>
              </div>
            </div>
            <div>
              <h2 className="text-white text-[18px] font-bold roboto mb-4">
                Explore
              </h2>
              <ul className="space-y-2">
                {exploreLinks.map((link) => (
                  <li key={link.href}>
                    <TrackedCtaLink
                      href={link.href}
                      className="inline-flex min-h-11 items-center text-white text-[14px] font-medium roboto hover:underline"
                      cta={{
                        ctaId: `footer_explore_${link.label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
                        ctaIntent: link.intent,
                        ctaPosition: 'footer_explore',
                        ctaComponent: 'site_footer',
                        ctaLabel: link.label,
                        destination: link.href,
                      }}
                    >
                      {link.label}
                    </TrackedCtaLink>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="text-white text-[14px] font-medium roboto mb-2">
                The VeteranPCS Bonus is offered in most states, but due to local
                regulations, it may not be available in your state. In such
                states, VeteranPCS may offer a “Relocation Grant” in lieu of the
                VeteranPCS Bonus if it is not available in your state. You must
                apply and be approved for the Relocation Grant, and VeteranPCS
                is under no obligation to approve such application. We will
                reach out to you once you begin using the service and notify you
                if the VeteranPCS Bonus is not available in your state and what
                next steps may be available.
              </p>
              <p className="text-white text-[14px] font-medium roboto">
                The VeteranPCS Bonus (or Relocation Grant, as applicable) is only
                available with the purchase and/or sale of your home through the
                use of a VeteranPCS-introduced real estate agent. Other terms
                and conditions may apply. This is not a solicitation if you are
                already represented by a real estate broker. Please contact
                <TrackedCtaLink
                  href='mailto:info@veteranpcs.com'
                  cta={{
                    ctaId: 'footer_email',
                    ctaIntent: 'contact_email',
                    ctaPosition: 'footer_disclaimer',
                    ctaComponent: 'site_footer',
                    ctaLabel: 'info@veteranpcs.com',
                    destination: 'mailto:info@veteranpcs.com',
                  }}
                > info@veteranpcs.com</TrackedCtaLink> for details. Program terms and
                conditions are subject to change at any time without notice. By
                using the services offered herein, you represent that you have
                read, understood, and agree to the Platform Terms of Use.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Locations;
