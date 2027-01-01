import { describe, expect, it, vi } from 'vitest';
import type { Command } from '../contract';
import { offlineBoulder, demo, type OfflineAssignment, type OfflinePrincipal } from '../offlineBoulder';

vi.mock('server-only', () => ({}));

const view = {action:'view', version:1} as const;
const update = {action:'progress', version:2, status:'Attempted', nextContact:'2027-01-07'} as const;
const denied = {kind:'unavailable'};
function setup() {
  const state: { actor: OfflinePrincipal | null; assignment: OfflineAssignment | null; at: string } = {
    actor:{subject:demo.subject, session:'session-1', expiresAt:'2027-01-04T23:00:00.000Z'},
    assignment:{deal:demo.deal, agents:[demo.partner], active:true, open:true, revision:demo.revision, service:'agent'},
    at:'2027-01-04T20:30:00.000Z',
  };
  const server = offlineBoulder({
    principal: () => state.actor, assignment: id => id === demo.deal ? state.assignment : null, now: () => state.at, businessDate: () => '2027-01-04',
  });
  return {state,server,port:server.session()};
}

describe('single fictional agent session',()=>{
  it('shows no details on passive access, acknowledges once and attributes a dated update',async()=>{
    const {state,server,port}=setup();
    const before=server.observe();
    expect(before.due).toBe('2027-01-04T21:15:00.000Z');
    for(let i=0;i<3;i++) expect(await port.summary()).toEqual({
      kind:'summary',referral:{label:'Agent referral',city:'Boulder',state:'CO',version:1},
    });
    expect(server.observe()).toEqual(before);
    expect(await port.submit({...update,version:1})).toEqual(denied);
    const at=state.at;
    expect(await port.submit(view)).toMatchObject({
      kind:'viewed',viewedAt:at,customer:{name:'Alex Example'},progress:null,
    });
    expect(await port.submit(view)).toEqual(denied);
    const actor={actor:demo.subject,deal:demo.deal,partner:demo.partner,revision:1};
    const event={action:'view',at,...actor,version:2};
    expect(server.observe()).toMatchObject({
      version:2,events:[event],due:null,progressDue:'2027-01-05T15:00:00.000Z',
    });
    state.at='2027-01-04T20:50:00.000Z';
    const results=await Promise.all([port.submit(update),port.submit(update)]);
    expect(results[0]).toMatchObject({kind:'viewed',progress:{status:update.status,nextContact:update.nextContact,updatedAt:state.at}});
    expect(results[1]).toEqual(denied);
    expect(server.observe()).toMatchObject({version:3,viewedAt:at,events:[
      event,{...update,...actor,at:state.at,version:3}],due:null,progressDue:null});
    const fresh=server.session();
    expect(await fresh.submit({...update,version:3})).toEqual(denied);
    expect(await fresh.summary()).not.toHaveProperty('customer');
    expect(await fresh.submit({action:'view',version:3})).toMatchObject({kind:'viewed',viewedAt:at});
    expect(server.observe().events).toHaveLength(2);
  });

  it('does not let a second tab turn the same summary into a second acknowledgment',async()=>{
    const {server,port}=setup();
    const other=server.session();
    expect(await other.submit(view)).toEqual(denied);
    await Promise.all([port.summary(),other.summary()]);
    const replies=await Promise.all([port.submit(view),other.submit(view)]);
    expect(replies.filter(r=>r.kind==='viewed')).toHaveLength(1);
    expect(server.observe().events).toHaveLength(1);
  });

  it.each(['absent','wrong user','new session','expired','inactive','ambiguous','reassigned','different referral',
    'stale revision','lender','closed','missing assignment'])('revokes the old view on %s',async fault=>{
    const {state,server,port}=setup();
    await port.summary();
    await port.submit(view);
    const before=server.observe();
    const initial=structuredClone(state);
    const row=state.assignment!;
    if(fault==='absent') state.actor=null;
    if(fault==='wrong user') state.actor={...state.actor!,subject:'another'};
    if(fault==='new session') state.actor={...state.actor!,session:'session-2'};
    if(fault==='expired') state.at=state.actor!.expiresAt;
    if(fault==='inactive') state.assignment={...row,active:false};
    if(fault==='ambiguous') state.assignment={...row,agents:[demo.partner,'other']};
    if(fault==='reassigned') state.assignment={...row,agents:['other']};
    if(fault==='different referral') state.assignment={...row,deal:'other'};
    if(fault==='stale revision') state.assignment={...row,revision:2};
    if(fault==='lender') state.assignment={...row,service:'lender'};
    if(fault==='closed') state.assignment={...row,open:false};
    if(fault==='missing assignment') state.assignment=null;
    expect(await port.submit(update)).toEqual(denied);
    expect(await port.summary()).toEqual(denied);
    Object.assign(state,initial);
    expect(await port.submit(update)).toEqual(denied);
    expect(server.observe()).toEqual(before);
  });

  it('preserves an explicitly selected meeting date separately from the attempted interval',async()=>{
    const {port,server}=setup();
    await port.summary();
    const reply=await port.submit(view);
    expect(reply).toMatchObject({attemptDate:'2027-01-07'});
    const progress={status:'Meeting scheduled',nextContact:'2027-01-12'} as const;
    expect(await port.submit({...update,...progress})).toMatchObject({kind:'viewed',progress});
    expect(server.observe()).toMatchObject({progress,progressDue:null});
  });

  it('rejects forged fields, invalid dates and stale mutations',async()=>{
    const {port,server}=setup();
    await port.summary();await port.submit(view);
    for(const cmd of [{...update,deal:'other'},{...update,nextContact:'2027-02-29'},{...update,nextContact:'2027-01-05'},{...update,status:'Closed'},
      {...update,actor:'other'},{...update,version:1},{...update,nextContact:''}]) {
      expect(await port.submit(cmd as Command)).toEqual(denied);
    }
    expect(server.observe().events).toHaveLength(1);
  });
});
