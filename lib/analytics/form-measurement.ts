import { captureAnalyticsEvent } from './client';
import { fields, instance, measurementEnabled, postHogPermission, type View } from './measurement';

export type CustomerForm = 'contact_agent' | 'contact_lender';

export function measureForm(view: View, formId: CustomerForm) {
  const role = formId === 'contact_agent' ? 'agent' : 'lender';
  if (view.path !== '/contact-' + role || !measurementEnabled()) return;
  const key = instance(view, 'form:' + formId);
  const base = { form_id: formId, partner_type: role, form_instance_id: key, placement: 'contact_page' };
  const once = (name: 'form_ready' | 'form_input_started') => {
    if (!measurementEnabled() || view.seen.has(name)) return;
    view.seen.add(name);
    captureAnalyticsEvent(name, fields(view, base));
  };
  once('form_ready');

  return {
    start() { once('form_input_started'); },
    attempt(recovery: boolean) {
      if (!measurementEnabled()) return;
      // A recovery request after a lost response is a readback, not fresh intent.
      if (!recovery) once('form_input_started');
      const attempt_id = crypto.randomUUID();
      return {
        properties() {
          return measurementEnabled() ? fields(view, { ...base, attempt_id, recovery }) : {};
        },
        bridge() {
          if (!measurementEnabled() || recovery || postHogPermission() !== 'allowed') return {};
          return { form_instance_id: key, view_id: view.id, attempt_id, measurement_version: 2 };
        },
        status(outcome: 'challenge_pending' | 'dispatched' | 'client_error' | 'accepted_response') {
          if (measurementEnabled()) captureAnalyticsEvent('form_attempt_status',
            fields(view, { ...base, attempt_id, recovery, outcome }));
        },
      };
    },
  };
}
