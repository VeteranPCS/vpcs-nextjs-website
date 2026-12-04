@IsTest
private class VpcsReferralClockTest {
    private static final Datetime FIRST_HANDOFF = Datetime.newInstanceGmt(2026, 11, 28, 17, 0, 0);
    private static final VpcsReferralHours.Calendar OPEN_CALENDAR = new OpenCalendar();

    @IsTest
    static void onlyCompletedHandoffsAdvanceAndFourthReminderIsUrgent() {
        Lead record = new Lead(Status = 'New:_Not_Contacted', Referral_Clock_Issue__c = 'Pending review');
        System.assertEquals(false, VpcsReferralClock.isReminderDue(record, OPEN_CALENDAR, FIRST_HANDOFF));
        System.assertEquals(false, VpcsReferralClock.recordInitialHandoff(record, null, FIRST_HANDOFF));
        System.assertEquals(null, record.Referral_Initial_Handoff_At__c);

        System.assertEquals(true, VpcsReferralClock.recordInitialHandoff(record, OPEN_CALENDAR, FIRST_HANDOFF));
        System.assertEquals(false, VpcsReferralClock.recordInitialHandoff(record, OPEN_CALENDAR, FIRST_HANDOFF));
        System.assertEquals(FIRST_HANDOFF, record.Referral_Initial_Handoff_At__c);
        System.assertEquals(FIRST_HANDOFF, record.Last_Speed_To_Lead_Reminder__c);
        System.assertEquals(FIRST_HANDOFF.addHours(1), record.Referral_Clock_Due_At__c);
        System.assertEquals(0, VpcsReferralClock.reminderCount(record));
        System.assertEquals(null, record.Referral_Clock_Issue__c);
        System.assertEquals(false, VpcsReferralClock.recordReminderHandoff(record, OPEN_CALENDAR, FIRST_HANDOFF));

        Datetime late = FIRST_HANDOFF.addHours(27);
        System.assertEquals(true, VpcsReferralClock.isReminderDue(record, OPEN_CALENDAR, late));
        System.assertEquals(false, VpcsReferralClock.isReminderDue(record, null, late));
        System.assertEquals(0, VpcsReferralClock.reminderCount(record));
        for (Integer count = 1; count <= VpcsReferralClock.MAX_REMINDERS; count++) {
            Datetime handoff = late.addHours(count - 1);
            System.assertEquals(true, VpcsReferralClock.recordReminderHandoff(record, OPEN_CALENDAR, handoff));
            System.assertEquals(count, VpcsReferralClock.reminderCount(record));
            System.assertEquals(handoff, record.Last_Speed_To_Lead_Reminder__c);
            System.assertEquals(false, VpcsReferralClock.recordReminderHandoff(record, OPEN_CALENDAR, handoff));
            if (count < VpcsReferralClock.MAX_REMINDERS) {
                System.assertEquals(handoff.addHours(1), record.Referral_Clock_Due_At__c);
                System.assertEquals('New:_Not_Contacted', record.Status);
            }
        }
        System.assertEquals('Urgent', record.Status);
        System.assertEquals(null, record.Referral_Clock_Due_At__c);
        System.assertEquals(false, VpcsReferralClock.isReminderDue(record, OPEN_CALENDAR, late.addDays(1)));
    }

    @IsTest
    static void holdBeforeInitialLeavesClockUnstarted() {
        Lead record = new Lead();
        System.assertEquals(false, VpcsReferralClock.hold(record, null, FIRST_HANDOFF, ' '));
        System.assertEquals(true, VpcsReferralClock.hold(record, null, FIRST_HANDOFF, '  Verify recipient  '));
        System.assertEquals('Verify recipient', record.Referral_Hold_Reason__c);
        System.assertEquals(FIRST_HANDOFF, record.Referral_Held_At__c);
        System.assertEquals(false, VpcsReferralClock.hold(record, OPEN_CALENDAR, FIRST_HANDOFF.addMinutes(1), 'Other reason'));
        System.assertEquals(false, VpcsReferralClock.recordInitialHandoff(record, OPEN_CALENDAR, FIRST_HANDOFF));
        Datetime releaseAt = FIRST_HANDOFF.addDays(2);
        System.assertEquals(false, VpcsReferralClock.release(record, null, releaseAt));
        System.assertEquals(true, VpcsReferralClock.release(record, OPEN_CALENDAR, releaseAt));
        System.assertEquals(false, record.Referral_Held__c);
        System.assertEquals(null, record.Referral_Held_At__c);
        System.assertEquals(null, record.Referral_Hold_Reason__c);
        System.assertEquals(null, record.Referral_Initial_Handoff_At__c);
        System.assertEquals(null, record.Referral_Clock_Due_At__c);
        System.assertEquals(null, record.Referral_Clock_Remaining_Ms__c);
        System.assertEquals(0, VpcsReferralClock.reminderCount(record));
    }

    @IsTest
    static void adoptedClockQualifiesWithoutInventingAnInitialHandoff() {
        Datetime due = FIRST_HANDOFF.addHours(1);
        Lead record = new Lead(Status = 'New:_Not_Contacted', Speed_To_Lead_Reminder_Count__c = 2,
            Referral_Clock_Adopted_At__c = FIRST_HANDOFF, Referral_Clock_Due_At__c = due);
        System.assertEquals(false, VpcsReferralClock.isReminderDue(record, OPEN_CALENDAR, due.addSeconds(-1)));
        System.assertEquals(true, VpcsReferralClock.isReminderDue(record, OPEN_CALENDAR, due));
        System.assertEquals(false, VpcsReferralClock.recordInitialHandoff(record, OPEN_CALENDAR, due));
        System.assertEquals(true, VpcsReferralClock.recordReminderHandoff(record, OPEN_CALENDAR, due));
        System.assertEquals(3, VpcsReferralClock.reminderCount(record));
        System.assertEquals(FIRST_HANDOFF, record.Referral_Clock_Adopted_At__c);
        System.assertEquals(null, record.Referral_Initial_Handoff_At__c);
        System.assertEquals(due, record.Last_Speed_To_Lead_Reminder__c);
        System.assertEquals(due.addHours(1), record.Referral_Clock_Due_At__c);
    }

    @IsTest
    static void holdFreezesRemainingTimeAndReleaseDoesNotIncrementCount() {
        Lead record = new Lead(Speed_To_Lead_Reminder_Count__c = 2);
        VpcsReferralClock.recordInitialHandoff(record, OPEN_CALENDAR, FIRST_HANDOFF);
        Datetime heldAt = FIRST_HANDOFF.addMinutes(15);
        Datetime releaseAt = heldAt.addDays(2);
        System.assertEquals(true, VpcsReferralClock.hold(record, OPEN_CALENDAR, heldAt, 'Recipient confirmation'));
        System.assertEquals(2700000, record.Referral_Clock_Remaining_Ms__c);
        System.assertEquals(null, record.Referral_Clock_Due_At__c);
        System.assertEquals(false, VpcsReferralClock.isReminderDue(record, OPEN_CALENDAR, releaseAt));
        System.assertEquals(true, VpcsReferralClock.release(record, OPEN_CALENDAR, releaseAt));
        System.assertEquals(releaseAt.addMinutes(45), record.Referral_Clock_Due_At__c);
        System.assertEquals(null, record.Referral_Clock_Remaining_Ms__c);
        System.assertEquals(2, VpcsReferralClock.reminderCount(record));
        System.assertEquals(FIRST_HANDOFF, record.Last_Speed_To_Lead_Reminder__c);
    }

    @IsTest
    static void calendarOutageDoesNotLoseOriginalPausedTime() {
        Lead record = new Lead();
        VpcsReferralClock.recordInitialHandoff(record, OPEN_CALENDAR, FIRST_HANDOFF);
        Datetime heldAt = FIRST_HANDOFF.addMinutes(40);
        Datetime releaseAt = heldAt.addDays(1);
        System.assertEquals(true, VpcsReferralClock.hold(record, null, heldAt, 'Investigate calendar'));
        System.assertEquals(FIRST_HANDOFF.addHours(1), record.Referral_Clock_Due_At__c);
        System.assertEquals(false, VpcsReferralClock.isReminderDue(record, OPEN_CALENDAR, releaseAt));
        System.assertEquals(false, VpcsReferralClock.release(record, OPEN_CALENDAR, heldAt.addSeconds(-1)));
        System.assertEquals(true, VpcsReferralClock.release(record, OPEN_CALENDAR, releaseAt));
        System.assertEquals(releaseAt.addMinutes(20), record.Referral_Clock_Due_At__c);
    }

    @IsTest(SeeAllData=true)
    static void afterHoursReleaseResumesAtNextOpening() {
        Datetime initialAt = Datetime.newInstanceGmt(2026, 11, 29, 0, 30, 0); // 16:30 PST
        VpcsReferralHours.testNow = initialAt;
        VpcsReferralHours.Calendar calendar = VpcsReferralHours.current();
        System.assertNotEquals(null, calendar, 'Expected native referral calendar: ' + VpcsReferralHours.failureReason());
        Datetime closed = initialAt.addHours(1);
        Datetime opens = Datetime.newInstanceGmt(2026, 11, 29, 17, 0, 0); // 09:00 PST
        Lead record = new Lead();
        System.assertEquals(true, VpcsReferralClock.recordInitialHandoff(record, calendar, initialAt));
        System.assertEquals(opens.addMinutes(30), record.Referral_Clock_Due_At__c);
        System.assertEquals(true, VpcsReferralClock.hold(record, calendar, initialAt.addMinutes(5).addSeconds(30), 'Hold overnight'));
        System.assertEquals(3270000, record.Referral_Clock_Remaining_Ms__c);
        System.assertEquals(true, VpcsReferralClock.release(record, calendar, closed));
        System.assertEquals(opens.addMinutes(54).addSeconds(30), record.Referral_Clock_Due_At__c);
        System.assertEquals(false, VpcsReferralClock.isReminderDue(record, calendar, opens));
        System.assertEquals(false, VpcsReferralClock.isReminderDue(record, calendar, opens.addMinutes(54).addSeconds(29)));
        System.assertEquals(true, VpcsReferralClock.isReminderDue(record, calendar, opens.addMinutes(54).addSeconds(30)));

        Datetime secondClose = closed.addDays(1);
        System.assertEquals(true, VpcsReferralClock.hold(record, calendar, secondClose, 'Already due'));
        System.assertEquals(0, record.Referral_Clock_Remaining_Ms__c);
        System.assertEquals(true, VpcsReferralClock.release(record, calendar, secondClose));
        System.assertEquals(opens.addDays(1), record.Referral_Clock_Due_At__c);
        System.assertEquals(false, VpcsReferralClock.isReminderDue(record, calendar, secondClose));
        System.assertEquals(true, VpcsReferralClock.isReminderDue(record, calendar, opens.addDays(1)));
    }

    private class OpenCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) { return true; }
        public Datetime nextOpening(Datetime at) { return at; }
        public Datetime addWorking(Datetime startAt, Long durationMs) {
            return Datetime.newInstance(startAt.getTime() + durationMs);
        }
        public Long workingBetween(Datetime startAt, Datetime endAt) {
            return endAt.getTime() - startAt.getTime();
        }
    }
}
