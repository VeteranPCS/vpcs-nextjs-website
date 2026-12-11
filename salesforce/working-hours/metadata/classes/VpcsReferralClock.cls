/** State transitions for the reminder clock on an already locked Customer Lead. */
public without sharing class VpcsReferralClock {
    public static final Long REMINDER_INTERVAL_MS = 3600000L;
    public static final Integer MAX_REMINDERS = 4;

    public static Integer reminderCount(Lead record) {
        return record.Speed_To_Lead_Reminder_Count__c == null
            ? 0 : record.Speed_To_Lead_Reminder_Count__c.intValue();
    }

    public static Boolean isReminderDue(Lead record, VpcsReferralHours.Calendar calendar, Datetime at) {
        return hasDueClock(record, at) && calendar != null && calendar.isWithin(at);
    }

    // The caller records a completed logical handoff, after confirming its identity and eligibility.
    public static Boolean recordInitialHandoff(Lead record, VpcsReferralHours.Calendar calendar, Datetime at) {
        if (record.Referral_Held__c == true || hasAnchor(record) || calendar == null) {
            return false;
        }
        Datetime due = calendar.addWorking(at, REMINDER_INTERVAL_MS);
        if (due == null) {
            return false;
        }
        record.Referral_Initial_Handoff_At__c = at;
        record.Last_Speed_To_Lead_Reminder__c = at;
        record.Speed_To_Lead_Reminder_Count__c = reminderCount(record);
        record.Referral_Clock_Due_At__c = due;
        record.Referral_Clock_Remaining_Ms__c = null;
        record.Referral_Clock_Issue__c = null;
        return true;
    }

    public static Boolean recordReminderHandoff(Lead record, VpcsReferralHours.Calendar calendar, Datetime at) {
        if (!hasDueClock(record, at) || calendar == null) {
            return false;
        }
        Integer count = reminderCount(record) + 1;
        Datetime due;
        if (count < MAX_REMINDERS) {
            due = calendar.addWorking(at, REMINDER_INTERVAL_MS);
            if (due == null) {
                return false;
            }
        } else {
            record.Status = 'Urgent';
        }
        record.Speed_To_Lead_Reminder_Count__c = count;
        record.Last_Speed_To_Lead_Reminder__c = at;
        record.Referral_Clock_Due_At__c = due;
        record.Referral_Clock_Remaining_Ms__c = null;
        record.Referral_Clock_Issue__c = null;
        return true;
    }

    public static Boolean hasDueClock(Lead record, Datetime at) {
        return record.Referral_Held__c != true && hasAnchor(record)
            && record.Referral_Clock_Due_At__c != null && record.Referral_Clock_Due_At__c <= at
            && reminderCount(record) < MAX_REMINDERS;
    }

    private static Boolean hasAnchor(Lead record) {
        return record.Referral_Initial_Handoff_At__c != null || record.Referral_Clock_Adopted_At__c != null;
    }

    public static Boolean hold(Lead record, VpcsReferralHours.Calendar calendar, Datetime at, String reason) {
        if (record.Referral_Held__c == true || String.isBlank(reason) || reason.trim().length() > 255) {
            return false;
        }
        Long remaining = remainingAt(record.Referral_Clock_Due_At__c, calendar, at);
        if (remaining != null) {
            record.Referral_Clock_Remaining_Ms__c = remaining;
            record.Referral_Clock_Due_At__c = null;
        }
        // When the calendar is unavailable, keep the original due date. Release will use the
        // original hold instant to calculate the remainder after the calendar is restored.
        record.Referral_Held__c = true;
        record.Referral_Held_At__c = at;
        record.Referral_Hold_Reason__c = reason.trim();
        return true;
    }

    public static Boolean release(Lead record, VpcsReferralHours.Calendar calendar, Datetime at) {
        if (record.Referral_Held__c != true || record.Referral_Held_At__c == null
            || at < record.Referral_Held_At__c || calendar == null) {
            return false;
        }
        Long remaining = record.Referral_Clock_Remaining_Ms__c?.longValue();
        if (remaining == null && record.Referral_Clock_Due_At__c != null) {
            remaining = remainingAt(record.Referral_Clock_Due_At__c, calendar, record.Referral_Held_At__c);
            if (remaining == null) {
                return false;
            }
        }
        Datetime due;
        if (remaining != null) {
            if (remaining < 0 || remaining > REMINDER_INTERVAL_MS) {
                return false;
            }
            due = remaining == 0 ? at : calendar.addWorking(at, remaining);
            if (due == null) {
                return false;
            }
        }
        record.Referral_Held__c = false;
        record.Referral_Held_At__c = null;
        record.Referral_Hold_Reason__c = null;
        record.Referral_Clock_Due_At__c = due;
        record.Referral_Clock_Remaining_Ms__c = null;
        return true;
    }

    private static Long remainingAt(Datetime due, VpcsReferralHours.Calendar calendar, Datetime at) {
        if (due == null) {
            return null;
        }
        if (due <= at) {
            return 0L;
        }
        Long remaining = calendar == null ? null : calendar.workingBetween(at, due);
        return remaining != null && remaining >= 0 && remaining <= REMINDER_INTERVAL_MS ? remaining : null;
    }
}
