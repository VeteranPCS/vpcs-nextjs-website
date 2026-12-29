import 'server-only';
import { z } from 'zod';
import { CUSTOMER_LIMITS } from '../validation/contactForms';

export const sources: ReadonlyMap<string, string> = new Map([
    ['Google', 'google'], ['Facebook', 'facebook'], ['Instagram', 'instagram'],
    ['Linkedin', 'linkedin'], ['Tiktok', 'tiktok'], ['Base Event', 'base_event'],
    ['Transition Brief', 'transition_brief'], ['Agent Referral', 'agent_referral'],
    ['Friend Referral', 'friend_referral'], ['Skillbridge', 'skillbridge'],
    ['Youtube', 'youtube'], ['Other', 'other'],
]);
export const notes = z.string().max(CUSTOMER_LIMITS.notes)
    .refine(text => !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text.replace(/[\r\n]/g, '')));
export const location = z.string().regex(/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]*$/u)
    .trim().max(CUSTOMER_LIMITS.location);
