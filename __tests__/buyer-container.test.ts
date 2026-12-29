import {describe,expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import {container,names,qa,responses,fields} from '../scripts/qa/buyer-container.mjs';

describe('QA-only GTM contract',()=>{
  const data = container().containerVersion;
  it('covers the exact client allowlist and two existing response names',()=>{
    const code = readFileSync('lib/analytics/buyer-gtm.ts','utf8');
    const definitions = code.split('const events = new Set([')[1]?.split(']);')[0] ?? '';
    expect([...definitions.matchAll(/'([a-z_]+)'/g)].map(m=>'vpcs_'+m[1]).sort()).toEqual([...names].sort());
    expect(new Set([...names, ...responses]).size).toBe(25);
    const patterns = data.trigger.map(t=>new RegExp(t.customEventFilter[0].parameter[1].value));
    for(const event of [...names,...responses]) {
      expect(patterns.filter(pattern=>pattern.test(event))).toHaveLength(1);
      expect(patterns.some(pattern=>pattern.test(event+'_other'))).toBe(false);
    }
    expect(fields).not.toContain('submission_id');
    expect(fields).not.toContain('vpcs_visitor_id');
    expect(fields).not.toContain('email');
    expect(fields.length+2).toBeLessThanOrEqual(25);
  });
  it('requires the exact loopback origin and both permission gates',()=>{
    expect(JSON.stringify(data)).not.toMatch(/GTM-TNWKSN77|G-G98TNDRRM0|289589120|480186/);
    for(const trigger of data.trigger){
      const address = new RegExp(trigger.filter[0].parameter[1].value);
      expect(address.test(qa.origin+'/blog')).toBe(true);
      for(const url of ['https://www.veteranpcs.com/','http://127.0.0.1:3443/',qa.origin+'0/',qa.origin+'@example.com/']){
        expect(address.test(url)).toBe(false);
      }
      expect(trigger.filter[1].parameter.map((p:{value:string})=>p.value)).toEqual(['{{QA - qa_permission}}','granted']);
    }
    for(const tag of data.tag){
      expect(tag.consentSettings.consentStatus).toBe('NEEDED');
      expect(tag.parameter.some((p:{value?:string})=>p.value===qa.measurement)).toBe(true);
    }
  });
});
