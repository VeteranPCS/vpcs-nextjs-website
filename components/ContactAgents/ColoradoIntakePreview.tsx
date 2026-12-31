'use client';

import { useId, useRef, useState } from 'react';

const blank = {
  firstName: '', lastName: '', email: '', phone: '', currentBase: '', state: 'CO',
  destinationBase: '', howDidYouHear: '', tellusMore: '', additionalComments: '',
};
export type AgentAnswers = typeof blank;
type Field = keyof AgentAnswers;
type Errors = Partial<Record<Field, string>>;

const sources = [
  'Google', 'Facebook', 'Instagram', 'Linkedin', 'Tiktok', 'Base Event', 'Transition Brief',
  'Agent Referral', 'Friend Referral', 'Skillbridge', 'Youtube', 'Other',
];
const captions: Record<string, string> = { Linkedin: 'LinkedIn', Tiktok: 'TikTok', Youtube: 'YouTube' };
const required = {
  firstName: 'First name', lastName: 'Last name', currentBase: 'Current Base/City', destinationBase: 'Destination Base/City',
};

// Standalone preview mirrors contactForms without importing the site's service dependency graph.
function validate(value: AgentAnswers) {
  const errors: Errors = {};
  for (const key of Object.keys(required) as (keyof typeof required)[]) {
    const limit = key === 'firstName' || key === 'lastName' ? 120 : 255;
    if (!value[key].trim()) errors[key] = required[key] + ' is required';
    else if (value[key].trim().length > limit) errors[key] = 'Use ' + limit + ' characters or fewer.';
  }
  const email = value.email.trim();
  const phone = value.phone.trim();
  if (!email && !phone) errors.email = 'Enter an email or phone number.';
  if (email.length > 200) errors.email = 'Use 200 characters or fewer.';
  else if (email && !/^(?!\.)(?!.*\.\.)[A-Z0-9_'+.\-]*[A-Z0-9_+-]@(?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+[A-Z]{2,}$/i.test(email)) {
    errors.email = 'Invalid email address';
  }
  if (phone && !/^\+?[1-9]\d{9,14}$/.test(phone.replace(/[\s().-]/g, ''))) {
    errors.phone = 'Enter a phone number with 10–15 digits, including the country code if needed.';
  }
  for (const key of ['tellusMore', 'additionalComments'] as const) {
    if (value[key].trim().length > 5000) errors[key] = 'Use 5000 characters or fewer.';
  }
  return errors;
}

/** Controlled public fields only. Consent and validation policy belong to the containing experience. */
export function AgentContactFields({ value, change, errors, requireEmailAndPhone = false }: {
  value: AgentAnswers;
  change: (next: AgentAnswers) => void;
  errors: Errors;
  requireEmailAndPhone?: boolean;
}) {
  const prefix = useId();
  function field(key: Field, title: string, type = 'text') {
    const id = prefix + key;
    const error = errors[key];
    const props = {
      id, name: key, value: value[key], autoComplete: 'off',
      required: Object.hasOwn(required, key) || (requireEmailAndPhone && (key === 'email' || key === 'phone')),
      'aria-invalid': !!error, 'aria-describedby': error ? id + '-error' : undefined,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        const next = event.currentTarget.value;
        change({ ...value, [key]: next, ...(key === 'howDidYouHear' && next !== 'Other' && { tellusMore: '' }) });
      },
    };
    return (
      <div style={{ minWidth: 0 }}>
        <label htmlFor={id}>{title}{props.required && '*'}</label>
        {key === 'howDidYouHear' ? (
          <select {...props}>
            <option value="">Select an option</option>
            {sources.map(source => <option key={source} value={source}>{captions[source] ?? source}</option>)}
          </select>
        ) : key === 'additionalComments' ? <textarea {...props} rows={3} /> : <input {...props} type={type} />}
        {error && <p id={id + '-error'} className="review-error">{error}</p>}
      </div>
    );
  }
  return (
    <>
      <fieldset>
        <legend>Contact details</legend>
        <p>{!requireEmailAndPhone && 'Enter an email or phone number. '}An asterisk marks required fields.</p>
        <div className="review-pair">
          {field('firstName', required.firstName)}
          {field('lastName', required.lastName)}
          {field('email', 'Email', 'email')}
          {field('phone', 'Phone', 'tel')}
        </div>
      </fieldset>
      <fieldset>
        <legend>Move details</legend>
        <p>Destination state: <strong>{value.state}</strong>. Enter the destination separately from the service area.</p>
        <div className="review-pair">
          {field('currentBase', required.currentBase)}
          {field('destinationBase', required.destinationBase)}
        </div>
      </fieldset>
      {field('howDidYouHear', 'How did you hear about us?')}
      {value.howDidYouHear === 'Other' && (
        <div>
          {field('tellusMore', 'Please tell us more')}
          <p>You can leave this detail blank in the preview.</p>
        </div>
      )}
      {field('additionalComments', 'Additional Comments')}
    </>
  );
}

export function ColoradoIntakePreview() {
  const [value, setValue] = useState(blank);
  const [checked, setChecked] = useState(false);
  const [edited, setEdited] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const errors = checked ? validate(value) : {};
  const invalid = Object.keys(errors).length > 0;
  return (
    <section ref={panel} aria-label="Dev Test contact details" data-intake-preview="">
      <style>{`
        [data-intake-preview] { display:grid; gap:1.15rem; min-width:0; font-size:1rem }
        [data-intake-preview] p { margin:.25rem 0 .7rem; color:#43576b; font-size:.925rem }
        [data-intake-preview] .review-pair { display:grid; gap:1rem; grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr)) }
        [data-intake-preview] label { font-size:.94rem; font-weight:600 }
        [data-intake-preview] :is(input,select,textarea) {
          display:block; box-sizing:border-box; width:100%; min-width:0; min-height:44px; margin-top:.3rem;
          border:1px solid #8196aa; border-radius:8px; padding:.65rem; background:white; color:#132f49; font:inherit }
        [data-intake-preview] textarea { resize:vertical }
        [data-intake-preview] [aria-invalid=true] { border-color:#a52a24!important }
        [data-intake-preview] .review-error { color:#982621; margin:.25rem 0 0 }
        [data-colorado-review] [data-intake-preview] button:first-child { background:#153e5c; color:white; font-weight:700 }
      `}</style>
      <div style={{ background: '#fff6de', padding: '1rem', borderRadius: 10, color: '#654109' }}>
        <strong>Dev Test · Fictional details only</strong>
        <div>Do not enter personal information. Nothing is saved or sent.</div>
      </div>
      <AgentContactFields value={value} errors={errors} change={next => { setValue(next); setEdited(true); }} />
      <div>
        <button type="button" onClick={() => {
          setEdited(false);
          setChecked(true);
          const first = Object.keys(validate(value))[0];
          if (first) panel.current?.querySelector<HTMLElement>('[name="' + first + '"]')?.focus();
        }}>Check details</button>
        <button type="button" onClick={() => { setValue(blank); setChecked(false); }}>Clear details</button>
        {checked && (invalid
          ? <p role="alert" className="review-error">Check the highlighted fields.</p>
          : !edited && <p role="status">Local checks passed. Nothing was submitted.</p>)}
      </div>
    </section>
  );
}
