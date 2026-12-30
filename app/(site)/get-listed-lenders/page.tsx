"use client";
import { LeadCaptcha } from '@/components/common/LeadCaptcha';
import { bestEffort, useLeadSubmission } from '@/components/common/useLeadSubmission';
import CustomerSubmissionFeedback from '@/components/common/CustomerSubmissionFeedback';
import { useState } from "react";
import GetListedLenders from "@/components/GetListedLenders/GetListedLenders";
import GetListedLendersProfileInfo from "@/components/GetListedLenders/GetListedLendersProfileInfo";
import GetListedLendersProfileInfoWantShareMore from "@/components/GetListedLenders/GetListedLendersProfileInfoWantShareMore";
import MortgageCompanyInfo from "@/components/GetListedLenders/MortgageCompanyInfo";
import Image from "next/image";
import Link from "next/link";
import { GetListedLendersPostForm } from "@/services/salesForcePostFormsService";
import { useRouter } from 'next/navigation'
import { sendGTMEvent } from "@/lib/analytics/google-event";
import { useHoneypot, HoneypotField } from '@/components/common/honeypot';

export interface FormData {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
}

interface ContactAgentsProps {
  onSubmit: (data: FormData) => void;
}

export default function GetListedLendersPage() {
  const router = useRouter()
  const [currentStep, setCurrentStep] = useState<number>(1);
  const [formData, setFormData] = useState({});
  const submission = useLeadSubmission('get_listed_lenders');
  const { ref: honeypotRef, getSpamFields } = useHoneypot();

  async function submitApplication(stepData: object) {
    const payload = { ...formData, ...stepData };
    const result = await submission.submit({ ...payload, ...getSpamFields() }, GetListedLendersPostForm, payload);
    if (result?.outcome === 'accepted') {
      bestEffort(() => sendGTMEvent({ event: 'conversion_get_listed_lenders' }));
      router.push(result.redirectUrl || '/thank-you');
    }
  }

  const handleNext = () => {
    setCurrentStep(prev => Math.min(prev + 1, 4));
  };


  const handleBack = () => {
    setCurrentStep(prev => Math.max(prev - 1, 1));
  };

  const handleSubmit = async (stepData: any): Promise<{ success?: boolean; redirectUrl?: string }> => {
    setFormData(prev => ({
      ...prev,
      ...stepData
    }));
    handleNext();
    return Promise.resolve({ success: true });
  };


  const renderProgressBar = () => {
    return (
      <div className="flex md:justify-start justify-center">
        <div className="flex items-center gap-4">
          <span className={`border rounded-full w-5 h-5 p-[1px] ${currentStep >= 1 ? 'bg-[#000080]' : 'bg-[#FFFFFF] border-[#B9B9C3]'}`}></span>
          <span className={`border w-10 p-[1px] ${currentStep >= 1 ? 'bg-[#000080]' : 'bg-[#B9B9C3]'}`}></span>
          <span className={`border rounded-full w-5 h-5 p-[1px] ${currentStep >= 2 ? 'bg-[#000080]' : 'bg-[#FFFFFF] border-[#B9B9C3]'}`}></span>
          <span className={`border w-10 p-[1px] ${currentStep >= 2 ? 'bg-[#000080]' : 'bg-[#B9B9C3]'}`}></span>
          <span className={`border rounded-full w-5 h-5 p-[1px] ${currentStep >= 3 ? 'bg-[#000080]' : 'bg-[#FFFFFF] border-[#B9B9C3]'}`}></span>
          <span className={`border w-10 p-[1px] ${currentStep >= 3 ? 'bg-[#000080]' : 'bg-[#B9B9C3]'}`}></span>
          <span className={`border rounded-full w-5 h-5 p-[1px] ${currentStep >= 4 ? 'bg-[#000080]' : 'bg-[#FFFFFF] border-[#B9B9C3]'}`}></span>
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="container mx-auto w-full">
        <HoneypotField ref={honeypotRef} />
        <div className="flex flex-wrap md:flex-nowrap justify-between items-center md:pt-[140px] pt-[80px] md:mx-0 mx-5">
          <div>
            <Image
              src="/assets/Logo.png"
              className="w-[238px] h-[62px]"
              alt="contact us"
              width={400}
              height={400}
            />
          </div>
          <div>
            <Link href="/" aria-label="Close and return to homepage">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="48"
                height="48"
                viewBox="0 0 48 48"
                fill="none"
              >
                <path
                  d="M38 12.82L35.18 10L24 21.18L12.82 10L10 12.82L21.18 24L10 35.18L12.82 38L24 26.82L35.18 38L38 35.18L26.82 24L38 12.82Z"
                  fill="#E2E4E6"
                />
              </svg>
            </Link>
          </div>
        </div>

        <div className="md:w-[456px] w-auto md:mx-auto md:-mt-6 mt-10 mx-5">
          {renderProgressBar()}
        </div>

        {currentStep === 1 && (
          <GetListedLenders
            onSubmit={handleSubmit}
          />
        )}

        {currentStep === 2 && (
          <GetListedLendersProfileInfo
            onSubmit={handleSubmit}
            onBack={handleBack}
            shouldValidate={true}
          />
        )}

        {currentStep === 3 && (
          <GetListedLendersProfileInfoWantShareMore
            onSubmit={handleSubmit}
            onBack={handleBack}
          />
        )}

        {currentStep === 4 && (
          <MortgageCompanyInfo
            onBack={handleBack}
            onSubmit={submitApplication}
            isSubmitting={submission.submitting}
            blocked={submission.blocked}
            feedback={<>
              <LeadCaptcha control={submission.captcha} />
              <CustomerSubmissionFeedback failure={submission.failure} />
            </>}
          />
        )}
      </div>
    </>
  );
}
