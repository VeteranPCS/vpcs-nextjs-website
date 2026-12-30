"use client";

import { buyerMarketEnabled } from '@/lib/blog/market-release';
import TrackedCtaLink from '@/components/common/TrackedCtaLink';
import React, { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Button from "@/components/common/Button";
import Link from "next/link";
import type { LendersData, Lenders } from "@/services/stateService";
import orderMilitaryServiceInfo from "@/utils/getMilitaryServiceInfo";
import { clickFields } from "@/lib/analytics/measurement";
import { trackCtaClicked } from "@/lib/analytics/client";
import { buildStateContactCtaProperties } from "@/lib/analytics/state-cta";
import { buildContactCtaHref } from "@/lib/contactAgentUrl";
import { PARTNER_FIXTURE_PHOTO } from "@/lib/salesforce/partner-fixture-assets";

const LenderBio = ({ bio }: { bio: string }) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const el = textRef.current;
    if (!el) return;

    // Compare against the fixed 80px collapse threshold (not clientHeight) so
    // the result is independent of expanded/collapsed state — clientHeight
    // equals scrollHeight while expanded, which would otherwise hide the
    // toggle mid-interaction.
    const remeasure = () => {
      setIsOverflowing(el.scrollHeight > 80);
    };

    remeasure();

    const observer = new ResizeObserver(remeasure);
    observer.observe(el);

    return () => observer.disconnect();
  }, [bio]);

  return (
    <div className="relative">
      <p
        ref={textRef}
        className={`text-[#747D88] [[data-directory-journey]_&]:text-[#575F6E] lg:text-[18px] md:text-[18px] sm:text-[14px] text-[14px] font-normal mt-4 overflow-hidden transition-all duration-300 ${isExpanded ? "max-h-full" : "max-h-[80px]"}`}
      >
        {bio}
      </p>
      {isOverflowing && (
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded((prev) => !prev)}
          className="cursor-pointer text-[#292F6C] text-sm font-bold mt-2 min-h-11 inline-flex items-center"
        >
          {isExpanded ? "Read Less" : "...Read More"}
        </button>
      )}
    </div>
  );
};

const StatePageVaLoan = ({ cityName, lendersData, state }: { cityName: string, lendersData: LendersData, state: string }) => {
  const buyers = buyerMarketEnabled(state);
  const lenderContactHref = (lender: Lenders) => buildContactCtaHref({
    firstName: lender.FirstName,
    salesforceId: lender.AccountId_15__c,
    stateSlug: state,
    form: 'lender',
  });

  const trackLenderCta = (event: React.MouseEvent<HTMLAnchorElement>, lenderId: string, position: string) => {
    trackCtaClicked({ ...buildStateContactCtaProperties({
      ctaId: 'state_lender_card_contact', position, state, partnerId: lenderId,
    }), ...clickFields(event) });
  };

  return (
    <div>
      <div className="container mx-auto md:py-12 py-5 md:px-0 px-5">
        <div className="text-center">
          <h2 id="lenders" tabIndex={-1}
            data-directory-section={buyers ? 'lender' : undefined}
            className="scroll-mt-[calc(var(--site-header-height,160px)+16px)] text-[#292F6C] text-center md:text-[44px] text-[31px] font-bold md:w-[600px] w-full mx-auto">
            {cityName} VA Loan Experts
          </h2>
          <div className="bg-[#7E1618] rounded-full py-1 w-20 mx-auto my-5"></div>
          <p className="text-[#515151] text-center md:text-[18px] text-[14px] font-normal xl:max-w-[1300px] px-5 xl:px-0 w-full mx-auto">
            {buyers ? 'Discuss your move timeline and financing questions with a VA lender.' :
              'VA loan intricacies can be overwhelming. At VeteranPCS, we facilitate your connection with specialized VA loan experts, who will not only guide you expertly but also ensure that all potential benefits are maximized and costly errors are avoided.'}
          </p>
          {buyers && <TrackedCtaLink href={buildContactCtaHref({stateSlug:state,form:'lender'})}
            className="inline-flex items-center min-h-11 text-[#292F6C] underline underline-offset-4"
            cta={{ctaId:'directory_lender_match',ctaPosition:'lender_heading',ctaIntent:'contact_lender',
              ctaComponent:'directory_heading',pageType:'state_page',stateSlug:state,partnerType:'lender'}}>
            Help me find a lender in {cityName}
          </TrackedCtaLink>}
        </div>
        <div className="grid lg:grid-cols-2 grid-cols-1 items-start justify-between gap-10 mt-10">
          {lendersData.records.length === 0
            ? <p className="text-[#515151] text-[18px] text-center lg:col-span-2">No lenders are currently listed for this state.</p>
            : lendersData.records.map((lender: Lenders) => {
              const contactHref = lenderContactHref(lender);

              return (
                <div key={lender.AccountId_15__c} className="rounded-[30px] border bg-white shadow-[0px_5px_14px_0px_rgba(8,_15,_52,_0.04)] flex sm:p-8 p-4">
                  <div className="justify-center items-center flex flex-col">
                    <div className="rounded-full bg-[#E1EDFB] sm:w-[200px] sm:h-[200px] w-[100px] h-[100px] flex justify-center items-center overflow-hidden mb-4 sm:mb-0">
                      <Link
                        href={contactHref}
                        data-journey-id="state_lender_card_contact" data-journey-position="card_image"
                      onClick={event => trackLenderCta(event, lender.AccountId_15__c, 'card_image')}
                      >
                        <Image
                          src={lender?.PhotoUrl || ""}
                          alt={`${lender?.Name}'s Profile Picture`}
                          width={1000}
                          height={1000}
                          sizes="(min-width: 640px) 200px, 100px"
                          unoptimized={lender.PhotoUrl === PARTNER_FIXTURE_PHOTO.lenders}
                          className="object-cover"
                        />
                      </Link>
                    </div>
                    <Link
                      href={contactHref}
                      data-journey-id="state_lender_card_contact" data-journey-position="card_button"
                      onClick={event => trackLenderCta(event, lender.AccountId_15__c, 'card_button')}
                    >
                      <Button buttonText="Contact Now" />
                    </Link>
                  </div>
                  <div className="md:pl-10 pl-4">
                    <div>
                      <Link
                        href={contactHref}
                        data-journey-id="state_lender_card_contact" data-journey-position="card_heading"
                      onClick={event => trackLenderCta(event, lender.AccountId_15__c, 'card_heading')}
                      >
                        <h3 className="text-[#292F6C] md:text-[34px] text-[24px] font-bold">
                          {lender?.Name}
                        </h3>
                      </Link>
                      <div className="text-[#6C757D] md:text-[18px] text-sm font-normal sm:mt-4 mt-0">
                        <p className="font-bold">
                          {orderMilitaryServiceInfo(lender?.Military_Status__pc || "", lender?.Military_Service__pc || "")}
                        </p>
                        <p>NMLS: {lender.Individual_NMLS_ID__pc}</p>
                        {lender.Company_NMLS_ID__pc &&
                          <>
                            <p>{lender.Brokerage_Name__pc}</p>
                            <p>NMLS: {lender.Company_NMLS_ID__pc}</p>
                          </>
                        }
                      </div>
                      <LenderBio bio={lender?.Agent_Bio__pc || ""} />

                    </div>
                  </div>
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
};

export default StatePageVaLoan;
