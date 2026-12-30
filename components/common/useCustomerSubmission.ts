'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { FieldValues, Path, UseFormReturn } from 'react-hook-form';
import { trackFormSubmitAttempted, trackFormSubmissionFailed, trackFormValidationFailed } from '@/lib/analytics/client';
import { bindView } from '@/lib/analytics/measurement';
import { measureForm } from '@/lib/analytics/form-measurement';
import { CUSTOMER_FIELDS } from '@/lib/validation/contactForms';
import { invalidContactLink, parseContactSelection } from '@/lib/leads/contact-selection';
import { navigateCustomerSuccess } from '@/lib/leads/customer-navigation';
import type { LeadSubmissionFields } from '@/lib/leads/captcha-types';
import type { CustomerSubmitResponse } from '@/lib/leads/submission-outcome';
import { bestEffort, useLeadSubmission } from './useLeadSubmission';

export function useCustomerSubmission<T extends FieldValues>({ formId, form, onSubmit, getSpamFields }: {
  formId: 'contact_agent' | 'contact_lender';
  form: Pick<UseFormReturn<T>, 'handleSubmit' | 'getValues' | 'setError' | 'reset'>;
  onSubmit: (data: T & LeadSubmissionFields) => Promise<CustomerSubmitResponse> | void;
  getSpamFields: () => Record<string, unknown>;
}) {
  const submission = useLeadSubmission(formId);
  const busy = useRef(false);
  const measurement = useRef<ReturnType<typeof measureForm>>(undefined);
  useEffect(() => bindView(view => {
    measurement.current = measureForm(view, formId);
    return () => { measurement.current = undefined; };
  }), [formId]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [resolverFailed, setResolverFailed] = useState(false);
  const [selectionFailed, setSelectionFailed] = useState(false);

  async function attempt(recoveryReference?: string) {
    if (busy.current || (submission.blocked && !recoveryReference)) return;
    // A malformed link never reaches the CAPTCHA, attempt bridge or dispatched event.
    const role = formId === 'contact_agent' ? 'agent' : 'lender';
    const selection = parseContactSelection(window.location.search, role);
    setSelectionFailed(!selection);
    if (!selection) {
      bestEffort(() => trackFormValidationFailed(formId, { selection: { type: 'invalid' } }));
      return;
    }
    busy.current = true;
    setIsSubmitting(true);
    submission.clearFailure();
    setResolverFailed(false);
    let accepted = false;
    const values = form.getValues();
    let observed: ReturnType<NonNullable<typeof measurement.current>['attempt']>;
    bestEffort(() => { observed = measurement.current?.attempt(Boolean(recoveryReference), values.state); });
    bestEffort(() => trackFormSubmitAttempted(formId, {
      has_email: Boolean(values.email), has_phone: Boolean(values.phone), state_code: values.state,
      ...observed?.properties(),
    }));
    try {
      await form.handleSubmit(async (data) => {
        // Do not silently switch partner if navigation raced asynchronous validation.
        if (parseContactSelection(window.location.search, role)?.query !== selection.query) {
          setSelectionFailed(true);
          bestEffort(() => trackFormValidationFailed(formId, { selection: { type: 'changed' } }, observed?.properties()));
          return;
        }
        const response = await submission.submit(
          { ...data, ...getSpamFields() },
          async payload => {
            let bridge = {};
            bestEffort(() => {
              bridge = observed?.bridge() ?? {};
              observed?.status('dispatched');
            });
            return onSubmit({ ...payload, ...bridge });
          },
          { ...data, query: selection.query },
          recoveryReference,
        );
        if (!response) {
          bestEffort(() => observed?.status('challenge_pending'));
          return;
        }
        if (response.outcome === 'accepted') {
          accepted = true;
          bestEffort(() => observed?.status('accepted_response'));
          form.reset();
          navigateCustomerSuccess(response.redirectUrl || '/thank-you');
          return;
        }
        if (response.outcome === 'validation_error') {
          const errors: Record<string, { type: string; message: string }> = {};
          for (const [field, message] of Object.entries(response.fieldErrors)) {
            if (!CUSTOMER_FIELDS.includes(field)) continue;
            errors[field] = { type: 'server', message };
            form.setError(field as Path<T>, errors[field]);
          }
          setFocusRequest((request) => request + 1);
          bestEffort(() => trackFormValidationFailed(formId, errors, { ...observed?.properties(), failure_stage: 'server_validation' }));
          return;
        }
        bestEffort(() => trackFormSubmissionFailed(formId, 'server_submission', [response.outcome], observed?.properties()));
      }, (errors) => {
        setFocusRequest((request) => request + 1);
        bestEffort(() => trackFormValidationFailed(formId, errors, observed?.properties()));
      })();
    } catch {
      // Preserve known acceptance if subsequent navigation throws.
      if (!accepted) {
        bestEffort(() => observed?.status('client_error'));
        setResolverFailed(true);
      }
    } finally {
      if (!accepted) {
        busy.current = false;
        setIsSubmitting(false);
      }
    }
  }

  const failure = selectionFailed && !submission.unknownReference
    ? { outcome: 'validation_error', success: false, fieldErrors: { selection: invalidContactLink } } as const
    : submission.failure ?? (resolverFailed ? { outcome: 'not_sent', success: false } as const : undefined);
  const showValidationFeedback = failure?.outcome === 'validation_error'
    && !Object.keys(failure.fieldErrors).some(field => CUSTOMER_FIELDS.includes(field));
  return {
    captcha: submission.captcha, isSubmitting, focusRequest, blocked: submission.blocked, failure, showValidationFeedback,
    submitLabel: isSubmitting ? 'Submitting...' : 'Submit',
    recoverRequest: submission.unknownReference
      ? () => { void attempt(submission.unknownReference); }
      : undefined,
    onCustomerInput: (event: FormEvent<HTMLFormElement>) => {
      const target = event.target;
      if ((target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)
        && CUSTOMER_FIELDS.includes(target.name)) bestEffort(() => measurement.current?.start());
    },
    onFormSubmit: (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void attempt(); },
  };
}
