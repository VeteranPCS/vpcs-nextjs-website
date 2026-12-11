@IsTest
private class VpcsReferralHoursTest {
    @IsTest
    static void exactNamedCalendarShapeIsRequired() {
        Time opens = Time.newInstance(9, 0, 0, 0);
        Time closes = Time.newInstance(17, 0, 0, 0);
        BusinessHours row = new BusinessHours(
            Name = VpcsReferralHours.CALENDAR_NAME, IsActive = true, IsDefault = false,
            TimeZoneSidKey = 'America/Los_Angeles',
            SundayStartTime = opens, SundayEndTime = closes, MondayStartTime = opens, MondayEndTime = closes,
            TuesdayStartTime = opens, TuesdayEndTime = closes, WednesdayStartTime = opens, WednesdayEndTime = closes,
            ThursdayStartTime = opens, ThursdayEndTime = closes, FridayStartTime = opens, FridayEndTime = closes,
            SaturdayStartTime = opens, SaturdayEndTime = closes
        );
        System.assertEquals(true, VpcsReferralHours.hasExpectedConfiguration(row));
        row.SundayStartTime = null;
        System.assertEquals(false, VpcsReferralHours.hasExpectedConfiguration(row));
        row.SundayStartTime = opens;
        row.TimeZoneSidKey = 'America/Denver';
        System.assertEquals(false, VpcsReferralHours.hasExpectedConfiguration(row));
        row.TimeZoneSidKey = 'America/Los_Angeles';
        row.IsActive = false;
        System.assertEquals(false, VpcsReferralHours.hasExpectedConfiguration(row));
        row.IsActive = true;
        row.IsDefault = true;
        System.assertEquals(false, VpcsReferralHours.hasExpectedConfiguration(row));
        row.IsDefault = false;
        row.Name = row.Name.toLowerCase();
        System.assertEquals(false, VpcsReferralHours.hasExpectedConfiguration(row));
    }

    @IsTest
    static void missingCalendarHasNoDefaultFallback() {
        VpcsReferralHours.useTestCalendar = true;
        VpcsReferralHours.testNow = gmt('2026-11-28 17:00:00');
        System.assertEquals(gmt('2026-11-28 17:00:00'), VpcsReferralHours.now());
        System.assertEquals(null, VpcsReferralHours.current());
        System.assertEquals('The referral calendar is unavailable.', VpcsReferralHours.failureReason());
    }

    @IsTest
    static void horizonRejectsLostWorkingTimeOnEitherDay() {
        Datetime at = gmt('2026-03-08 00:30:00');
        System.assertEquals(false, VpcsReferralHours.hasTwoFullDays(new ShortDayCalendar(), at));
    }

    // This test only reads the pre-provisioned setup calendar. It checks Salesforce's native
    // arithmetic and DST behavior against exact UTC instants in both environments.
    @IsTest(SeeAllData=true)
    static void nativePacificBoundsWeekendsAndDst() {
        Datetime springHandoff = gmt('2026-03-08 00:30:00'); // Saturday 16:30 PST
        VpcsReferralHours.testNow = springHandoff;
        VpcsReferralHours.Calendar calendar = VpcsReferralHours.current();
        System.assertNotEquals(null, calendar, 'Expected native referral calendar: ' + VpcsReferralHours.failureReason());
        System.assertEquals(null, VpcsReferralHours.failureReason());

        Datetime opens = gmt('2026-11-28 17:00:00'); // Saturday 09:00 PST
        Datetime closes = gmt('2026-11-29 01:00:00');
        Datetime nextOpen = gmt('2026-11-29 17:00:00');
        System.assertEquals(false, calendar.isWithin(opens.addSeconds(-1)));
        System.assertEquals(true, calendar.isWithin(opens));
        System.assertEquals(true, calendar.isWithin(closes.addSeconds(-1)));
        System.assertEquals(false, calendar.isWithin(closes));
        System.assertEquals(opens, calendar.nextOpening(opens.addSeconds(-1)));
        System.assertEquals(nextOpen, calendar.nextOpening(closes));
        System.assertEquals(nextOpen, calendar.addWorking(closes.addHours(-1), 3600000L));
        System.assertEquals(nextOpen.addHours(1), calendar.addWorking(closes, 3600000L));
        System.assertEquals(0L, calendar.workingBetween(closes, nextOpen));
        Datetime withSeconds = gmt('2026-11-29 00:59:30');
        System.assertEquals(nextOpen.addSeconds(30), calendar.addWorking(withSeconds, 60000L));
        System.assertEquals(withSeconds, calendar.addWorking(withSeconds, 0L));
        System.assertEquals(nextOpen, calendar.addWorking(closes, 0L));
        System.assertEquals(1770000L, calendar.workingBetween(closes.addMinutes(-30).addSeconds(30), closes));
        System.assertEquals(60000L, calendar.workingBetween(withSeconds, nextOpen.addSeconds(30)));

        Datetime springDue = gmt('2026-03-08 16:30:00'); // Sunday 09:30 PDT
        System.assertEquals(springDue, calendar.addWorking(springHandoff, 3600000L));
        System.assertEquals(3600000L, calendar.workingBetween(springHandoff, springDue));
        Datetime autumnHandoff = gmt('2026-10-31 23:30:00'); // Saturday 16:30 PDT
        Datetime autumnDue = gmt('2026-11-01 17:30:00'); // Sunday 09:30 PST
        System.assertEquals(true, VpcsReferralHours.hasTwoFullDays(calendar, autumnHandoff));
        System.assertEquals(autumnDue, calendar.addWorking(autumnHandoff, 3600000L));
        System.assertEquals(3600000L, calendar.workingBetween(autumnHandoff, autumnDue));
    }

    @IsTest
    static void localBoundariesAndDstUseDestinationNotRunningUser() {
        Map<String, String> zoneWinterOpen = new Map<String,String>{
            'Florida'=>'11:00', 'Tennessee'=>'12:00', 'Idaho'=>'13:00', 'AZ'=>'13:00',
            'Oregon'=>'14:00', 'Alaska'=>'15:00', 'Hawaii'=>'16:00', 'Puerto Rico'=>'10:00',
            'unmapped'=>'11:00'
        };
        for (String state : zoneWinterOpen.keySet()) {
            Datetime opening = gmt('2026-12-06 ' + zoneWinterOpen.get(state) + ':00');
            VpcsReferralHours.Calendar calendar = VpcsReferralHours.forDestination(state);
            Assert.isFalse(calendar.isWithin(opening.addSeconds(-1)), state);
            Assert.isTrue(calendar.isWithin(opening), state);
            Assert.isFalse(calendar.isWithin(opening.addHours(14)), state);
            Datetime closing = opening.addHours(14);
            Assert.areEqual(closing, calendar.addWorking(closing.addHours(-1), 3600000L));
            Assert.areEqual(closing.addDays(1), calendar.addWorking(opening, 28L * 3600000L));
            Assert.areEqual(closing.addHours(2), calendar.addWorking(closing.addHours(2), 0L));
            Assert.areEqual(opening.addHours(1), calendar.addWorking(opening, 3600000L), state);
            Assert.areEqual(opening.addDays(1).addMinutes(45), calendar.addWorking(opening.addHours(14).addMinutes(-15), 3600000L), state);
        }
        VpcsReferralHours.Calendar east = VpcsReferralHours.forDestination(null);
        for (String transition : new List<String>{'2026-03-08 00:45:00','2026-10-31 23:45:00'}) {
            Datetime handoff = gmt(transition);
            Datetime due = transition.startsWith('2026-03') ? gmt('2026-03-08 10:45:00') : gmt('2026-11-01 11:45:00');
            Assert.areEqual(due, east.addWorking(handoff, 3600000L));
            Assert.areEqual(3600000L, east.workingBetween(handoff, due));
        }
        Assert.areEqual(gmt('2026-07-05 13:00:00'), VpcsReferralHours.forDestination('AZ').nextOpening(gmt('2026-07-05 12:59:00')));
        Assert.areEqual(gmt('2026-07-05 12:00:00'), VpcsReferralHours.forDestination('CO').nextOpening(gmt('2026-07-05 11:59:00')));
    }

    private static Datetime gmt(String value) {
        return Datetime.valueOfGmt(value);
    }

    private class ShortDayCalendar implements VpcsReferralHours.Calendar {
        public Boolean isWithin(Datetime at) { return false; }
        public Datetime nextOpening(Datetime at) { return null; }
        public Datetime addWorking(Datetime startAt, Long durationMs) { return null; }
        public Long workingBetween(Datetime startAt, Datetime endAt) { return 54000000L; }
    }
}
