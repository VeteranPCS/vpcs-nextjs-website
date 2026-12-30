import { normalizeStateCode, normalizeStateSlug } from '@/lib/states';
import { parseContactSelection } from '@/lib/leads/contact-selection';
import { captureAnalyticsEvent } from './client';
import { safeSessionEntryPath } from './journey-attribution';
import { fields, instance, canMeasureView, postHogPermission, type View } from './measurement';

export type CustomerForm = 'contact_agent' | 'contact_lender';

export function measureForm(view: View, formId: CustomerForm) {
  const role = formId === 'contact_agent' ? 'agent' : 'lender';
  if (view.path !== '/contact-' + role || !canMeasureView(view)) return;
  const key = instance(view, 'form:' + formId);
  const base = { form_id: formId, partner_type: role, form_instance_id: key, placement: 'contact_page' };
  const once = (name: 'form_ready' | 'form_input_started') => {
    if (!canMeasureView(view) || view.seen.has(name) || safeSessionEntryPath(location.pathname) !== view.path) return;
    const selection = parseContactSelection(location.search, role);
    if (!selection) return;
    view.seen.add(name);
    // Read the validated current selection at each step. A same-page change
    // can change the first input's context without creating another view.
    captureAnalyticsEvent(name, fields(view, {
      ...base,
      ...(selection.state && { destination_state: normalizeStateSlug(selection.state) }),
      target_type: selection.id ? 'named_contact' : 'contact',
    }));
  };
  once('form_ready');

  return {
    start() { once('form_ready'); once('form_input_started'); },
    attempt(recovery: boolean, selectedState?: string) {
      if (!canMeasureView(view)) return;
      const selection = parseContactSelection(location.search, role);
      if (!selection) return;
      once('form_ready');
      // A recovery request after a lost response is a readback, not fresh intent.
      if (!recovery) once('form_input_started');
      const attempt_id = crypto.randomUUID();
      // Match CRM dispatch and the backup when the picker differs from a valid URL.
      const state_code = selection.state ?? normalizeStateCode(selectedState) ?? undefined;
      return {
        properties() {
          return canMeasureView(view) ? fields(view, { ...base, state_code, attempt_id, recovery }) : {};
        },
        bridge() {
          if (!canMeasureView(view) || recovery || postHogPermission() !== 'allowed') return {};
          return { form_instance_id: key, view_id: view.id, attempt_id, measurement_version: 2 };
        },
        status(outcome: 'challenge_pending' | 'dispatched' | 'client_error' | 'accepted_response') {
          if (canMeasureView(view)) captureAnalyticsEvent('form_attempt_status',
            fields(view, { ...base, state_code, attempt_id, recovery, outcome }));
        },
      };
    },
  };
}
