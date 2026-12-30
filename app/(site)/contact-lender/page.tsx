"use client";
import type { LeadSubmissionFields } from '@/lib/leads/captcha-types';
import { Suspense, useState } from "react";
import ContactQueryWatcher from "@/components/common/ContactQueryWatcher";
import ContactLender from "@/components/ContactLender/ContactLender";
import { submitContactLenderLead } from "./actions";
import { trackContactResponse } from '@/lib/analytics/contact-success';
import { invalidContactLink, parseContactSelection } from "@/lib/leads/contact-selection";
import { ContactLenderFormData } from "@/types";
import { formTrackingPayload } from "@/lib/analytics/client";
import type { CustomerSubmitResult } from "@/lib/leads/submission-outcome";

export default function ContactLenderPage() {
  const [search, setSearch] = useState<string | null>(null);
  const derivedStateCode = search ? parseContactSelection(search, 'lender')?.state : null;

  const handleSubmit = async (formData: ContactLenderFormData & LeadSubmissionFields): Promise<CustomerSubmitResult> => {
    const selection = parseContactSelection(window.location.search, 'lender');
    if (!selection) return { success: false, outcome: 'validation_error', fieldErrors: { selection: invalidContactLink } };

    let tracking = {};
    try { tracking = formTrackingPayload('contact_lender'); } catch { /* Optional attribution. */ }
    const result = await submitContactLenderLead({ ...formData, ...tracking }, selection.query);
    if (result.outcome === 'accepted') {
      trackContactResponse('lender', selection.state, result.submissionId, formData.state);
    }
    return result;
  };

  return (
    <div className="container mx-auto w-full">
      <div className="flex flex-wrap md:flex-nowrap justify-between items-center md:pt-[140px] pt-[80px] md:mx-0 mx-5">
      </div>
      <Suspense fallback={null}>
        <ContactQueryWatcher onChange={setSearch} />
      </Suspense>
      <ContactLender
        lenderName={search ? new URLSearchParams(search).get('fn') || 'Us' : 'Us'}
        onSubmit={handleSubmit}
        derivedStateCode={derivedStateCode}
      />
    </div>
  );
}
