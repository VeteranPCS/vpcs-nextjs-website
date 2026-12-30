"use client";
import type { LeadSubmissionFields } from '@/lib/leads/captcha-types';
import { Suspense, useState } from "react";
import ContactQueryWatcher from "@/components/common/ContactQueryWatcher";
import ContactAgents from "@/components/ContactAgents/ContactAgent";
import { submitContactAgentLead } from "./actions";
import { trackContactResponse } from '@/lib/analytics/contact-success';
import { ContactAgentFormData } from "@/types";
import { invalidContactLink, parseContactSelection } from "@/lib/leads/contact-selection";
import { formTrackingPayload } from "@/lib/analytics/client";
import type { CustomerSubmitResult } from "@/lib/leads/submission-outcome";
import { CONTACT_AGENT_VARIANT_ATTRIBUTE } from "@/lib/experiments/desktop-contact-agent";
import { useDesktopContactAgentVariant } from "@/components/ContactAgents/useDesktopContactAgentVariant";
import v2 from "@/components/ContactAgents/ContactAgentV2.module.css";

export default function ContactAgentPage() {
  // null until the browser has reported the address; the selected agent and state live there.
  const [search, setSearch] = useState<string | null>(null);
  const derivedStateCode = search ? parseContactSelection(search, 'agent')?.state : null;
  const experiment = useDesktopContactAgentVariant();

  const handleSubmit = async (formData: ContactAgentFormData & LeadSubmissionFields): Promise<CustomerSubmitResult> => {
    const selection = parseContactSelection(window.location.search, 'agent');
    if (!selection) return { success: false, outcome: 'validation_error', fieldErrors: { selection: invalidContactLink } };

    let tracking = {};
    try { tracking = formTrackingPayload('contact_agent'); } catch { /* Optional attribution. */ }
    const result = await submitContactAgentLead({ ...formData, ...tracking }, selection.query);
    if (result.outcome === 'accepted') {
      trackContactResponse('agent', selection.state, result.submissionId, formData.state);
    }
    return result;
  };

  // const renderProgressBar = () => {
  //   return (
  //     <div className="flex md:justify-start justify-center">
  //       <div className="flex items-center gap-4">
  //         <span className={`border rounded-full w-5 h-5 p-[1px] ${currentStep >= 1 ? 'bg-[#000080]' : 'bg-[#FFFFFF] border-[#B9B9C3]'}`}></span>
  //         <span className={`border w-10 p-[1px] ${currentStep >= 1 ? 'bg-[#000080]' : 'bg-[#B9B9C3]'}`}></span>
  //         <span className={`border rounded-full w-5 h-5 p-[1px] ${currentStep >= 2 ? 'bg-[#000080]' : 'bg-[#FFFFFF] border-[#B9B9C3]'}`}></span>
  //         <span className={`border w-10 p-[1px] ${currentStep >= 2 ? 'bg-[#000080]' : 'bg-[#B9B9C3]'}`}></span>
  //         <span className={`border rounded-full w-5 h-5 p-[1px] ${currentStep >= 3 ? 'bg-[#000080]' : 'bg-[#FFFFFF] border-[#B9B9C3]'}`}></span>
  //         <span className={`border w-10 p-[1px] ${currentStep >= 3 ? 'bg-[#000080]' : 'bg-[#B9B9C3]'}`}></span>
  //         <span className={`border rounded-full w-5 h-5 p-[1px] ${currentStep >= 4 ? 'bg-[#000080]' : 'bg-[#FFFFFF] border-[#B9B9C3]'}`}></span>
  //       </div>
  //     </div>
  //   );
  // };

  return (
    <div
      className={`container mx-auto w-full ${v2.root}`}
      {...{ [CONTACT_AGENT_VARIANT_ATTRIBUTE]: experiment?.variant }}
    >
      <div className={`flex flex-wrap md:flex-nowrap justify-between items-center md:pt-[140px] pt-[80px] md:mx-0 mx-5 ${v2.spacer}`}>
      </div>
      <Suspense fallback={null}>
        <ContactQueryWatcher onChange={setSearch} />
      </Suspense>
      <ContactAgents
        onSubmit={handleSubmit}
        derivedStateCode={derivedStateCode}
        urlSearch={search}
        experiment={experiment}
      />
    </div>
  );
}
