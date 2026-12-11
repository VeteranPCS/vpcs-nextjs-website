/** Native Pacific calendar for customer referral handoffs and reminder clocks. */
public without sharing class VpcsReferralHours {
    public static final String CALENDAR_NAME = 'VeteranPCS Referral Hours';
    private static final String ZONE_ID = 'America/Los_Angeles';
    private static final TimeZone PACIFIC = TimeZone.getTimeZone(ZONE_ID);
    private static final Time OPENS = Time.newInstance(9, 0, 0, 0);
    private static final Time CLOSES = Time.newInstance(17, 0, 0, 0);
    private static final Time AFTER_PACIFIC_DST_TRANSITION_UTC = Time.newInstance(20, 0, 0, 0);
    private static final Long TWO_OPEN_DAYS_MS = 57600000L;
    private static final Long MINUTE_MS = 60000L;

    private static Boolean resolved = false;
    private static Calendar resolvedCalendar;
    private static String resolutionFailure;
    @TestVisible private static Datetime testNow;
    @TestVisible private static Calendar testCalendar;
    @TestVisible private static Boolean useTestCalendar = false;

    public interface Calendar {
        Boolean isWithin(Datetime at);
        Datetime nextOpening(Datetime at);
        Datetime addWorking(Datetime startAt, Long durationMs);
        Long workingBetween(Datetime startAt, Datetime endAt);
    }

    public static Datetime now() {
        return testNow == null ? System.now() : testNow;
    }

    // One operational default per destination, including states that span zones.
    private static final Map<String, String> STATES_BY_ZONE = new Map<String, String>{
        'America/New_York' => 'CT DC DE FL GA IN KY MA MD ME MI NC NH NJ NY OH PA RI SC VA VT WV',
        'America/Chicago' => 'AL AR IA IL KS LA MN MO MS ND NE OK SD TN TX WI',
        'America/Denver' => 'CO ID MT NM UT WY',
        'America/Phoenix' => 'AZ',
        'America/Los_Angeles' => 'CA NV OR WA',
        'America/Anchorage' => 'AK',
        'Pacific/Honolulu' => 'HI',
        'America/Puerto_Rico' => 'PR'
    };
    private static final Map<String, Calendar> destinations = new Map<String, Calendar>();
    static {
        for (String zone : STATES_BY_ZONE.keySet()) {
            Calendar calendar = new DestinationCalendar(zone);
            for (String state : STATES_BY_ZONE.get(zone).split(' ')) destinations.put(state, calendar);
        }
    }

    public static Calendar forDestination(String destination) {
        if (useTestCalendar) return testCalendar;
        String state = VpcsCustomerRouting.normalizeDestination(destination);
        return destinations.containsKey(state) ? destinations.get(state) : destinations.get('NY');
    }

    private class DestinationCalendar implements Calendar {
        private final TimeZone zone;

        DestinationCalendar(String id) {
            zone = TimeZone.getTimeZone(id);
        }

        private Datetime wall(Datetime instant) {
            return Datetime.newInstance(instant.getTime() + zone.getOffset(instant));
        }

        private Datetime boundary(Date day, Integer hour) {
            // All supported zones change offset before the 06:00 opening. At 18:00 UTC
            // they are all on the target local day, past any DST transition.
            Datetime midday = Datetime.newInstanceGmt(day, Time.newInstance(18, 0, 0, 0));
            Datetime local = Datetime.newInstanceGmt(day, Time.newInstance(hour, 0, 0, 0));
            return Datetime.newInstance(local.getTime() - zone.getOffset(midday));
        }

        public Boolean isWithin(Datetime at) {
            Integer hour = wall(at).hourGmt();
            return hour >= 6 && hour < 20;
        }

        public Datetime nextOpening(Datetime at) {
            Datetime local = wall(at);
            if (local.hourGmt() < 6) return boundary(local.dateGmt(), 6);
            if (local.hourGmt() >= 20) return boundary(local.dateGmt().addDays(1), 6);
            return at;
        }

        public Datetime addWorking(Datetime at, Long durationMs) {
            if (durationMs == null || durationMs < 0) return null;
            if (durationMs == 0) return at;
            Datetime start = nextOpening(at);
            Date day = wall(start).dateGmt();
            Long available = boundary(day, 20).getTime() - start.getTime();
            if (durationMs <= available) return Datetime.newInstance(start.getTime() + durationMs);
            Long remainder = durationMs - available;
            Long fullDays = (remainder - 1L) / 50400000L;
            Datetime opening = boundary(day.addDays(1 + fullDays.intValue()), 6);
            return Datetime.newInstance(opening.getTime() + remainder - fullDays * 50400000L);
        }

        private Long elapsedToday(Datetime instant, Date day) {
            Long elapsed = instant.getTime() - boundary(day, 6).getTime();
            return Math.max(0L, Math.min(50400000L, elapsed));
        }

        public Long workingBetween(Datetime startAt, Datetime endAt) {
            Date startDay = wall(startAt).dateGmt();
            Date endDay = wall(endAt).dateGmt();
            return startDay.daysBetween(endDay) * 50400000L
                + elapsedToday(endAt, endDay) - elapsedToday(startAt, startDay);
        }
    }

    // Retained for the narrower controlled-delivery permit and historical calendar verification.
    public static Calendar current() {
        if (useTestCalendar) {
            return testCalendar;
        }
        if (!resolved) {
            resolve();
        }
        return resolvedCalendar;
    }

    public static String failureReason() {
        if (current() != null) {
            return null;
        }
        return useTestCalendar ? 'The referral calendar is unavailable.' : resolutionFailure;
    }

    private static void resolve() {
        resolved = true;
        try {
            List<BusinessHours> rows = [
                SELECT Id, Name, IsActive, IsDefault, TimeZoneSidKey,
                       SundayStartTime, SundayEndTime, MondayStartTime, MondayEndTime,
                       TuesdayStartTime, TuesdayEndTime, WednesdayStartTime, WednesdayEndTime,
                       ThursdayStartTime, ThursdayEndTime, FridayStartTime, FridayEndTime,
                       SaturdayStartTime, SaturdayEndTime
                FROM BusinessHours WHERE Name = :CALENDAR_NAME WITH SYSTEM_MODE LIMIT 2
            ];
            if (rows.size() != 1) {
                resolutionFailure = 'Expected one dedicated VeteranPCS Referral Hours calendar.';
                return;
            }
            BusinessHours row = rows[0];
            if (!hasExpectedConfiguration(row)) {
                resolutionFailure = 'The referral calendar must be active, non-default, and open every day 9 AM to 5 PM Pacific.';
                return;
            }
            Calendar nativeCalendar = new NativeCalendar(row.Id);
            if (hasTwoFullDays(nativeCalendar, now())) {
                resolvedCalendar = nativeCalendar;
            } else {
                resolutionFailure = 'The referral calendar does not have two complete Pacific workdays. Check holiday assignments.';
            }
        } catch (Exception invalidCalendar) {
            resolutionFailure = 'Salesforce Business Hours could not read the referral calendar.';
        }
    }

    @TestVisible
    private static Boolean hasExpectedConfiguration(BusinessHours row) {
        return CALENDAR_NAME.equals(row.Name) && ZONE_ID.equals(row.TimeZoneSidKey)
            && row.IsActive == true && row.IsDefault == false
            && row.SundayStartTime == OPENS && row.SundayEndTime == CLOSES
            && row.MondayStartTime == OPENS && row.MondayEndTime == CLOSES
            && row.TuesdayStartTime == OPENS && row.TuesdayEndTime == CLOSES
            && row.WednesdayStartTime == OPENS && row.WednesdayEndTime == CLOSES
            && row.ThursdayStartTime == OPENS && row.ThursdayEndTime == CLOSES
            && row.FridayStartTime == OPENS && row.FridayEndTime == CLOSES
            && row.SaturdayStartTime == OPENS && row.SaturdayEndTime == CLOSES;
    }

    // SOQL does not expose the BusinessHours-to-Holiday assignment. Deployment verification
    // inspects BusinessHoursSettings. Apex also rejects a shortened day in the dispatch horizon.
    @TestVisible
    private static Boolean hasTwoFullDays(Calendar calendar, Datetime at) {
        Date today = pacificWallTime(at).dateGmt();
        return calendar.workingBetween(pacificInstant(today, OPENS),
            pacificInstant(today.addDays(1), CLOSES)) == TWO_OPEN_DAYS_MS;
    }

    private static Datetime pacificWallTime(Datetime at) {
        return Datetime.newInstance(at.getTime() + PACIFIC.getOffset(at));
    }

    private static Datetime pacificInstant(Date day, Time timeOfDay) {
        // Sample the offset near Pacific midday. A 09:00 UTC sample can precede the spring shift.
        Datetime wall = Datetime.newInstanceGmt(day, timeOfDay);
        Datetime midday = Datetime.newInstanceGmt(day, AFTER_PACIFIC_DST_TRANSITION_UTC);
        return Datetime.newInstance(wall.getTime() - PACIFIC.getOffset(midday));
    }

    private class NativeCalendar implements Calendar {
        private final String calendarId;

        private NativeCalendar(Id calendarId) {
            this.calendarId = String.valueOf(calendarId);
        }

        public Boolean isWithin(Datetime at) {
            Integer localHour = VpcsReferralHours.pacificWallTime(at).hourGmt();
            return localHour >= OPENS.hour() && localHour < CLOSES.hour() && BusinessHours.isWithin(calendarId, at);
        }

        public Datetime nextOpening(Datetime at) {
            if (isWithin(at)) {
                return at;
            }
            Time local = VpcsReferralHours.pacificWallTime(at).timeGmt();
            // Closing is exclusive, including when native addition lands exactly at 17:00.
            Datetime searchFrom = local == CLOSES ? at.addSeconds(1) : at;
            Datetime opening = BusinessHours.nextStartDate(calendarId, searchFrom);
            return opening != null && isWithin(opening) ? opening : null;
        }

        public Datetime addWorking(Datetime startAt, Long durationMs) {
            Datetime start = nextOpening(startAt);
            if (start == null || durationMs == 0) {
                return start;
            }
            // Native addition drops seconds on a carry into the next business day. Pass it
            // whole minutes and restore the remainder within the destination open minute.
            Datetime startMinute = minuteStart(start);
            Long adjustedMs = durationMs + start.getTime() - startMinute.getTime();
            Long wholeMinutesMs = (adjustedMs / MINUTE_MS) * MINUTE_MS;
            Datetime due = wholeMinutesMs == 0 ? startMinute : BusinessHours.addGmt(calendarId, startMinute, wholeMinutesMs);
            Datetime dueMinute = due == null ? null : nextOpening(due);
            return dueMinute == null ? null : Datetime.newInstance(dueMinute.getTime() + adjustedMs - wholeMinutesMs);
        }

        public Long workingBetween(Datetime startAt, Datetime endAt) {
            Datetime startMinute = minuteStart(startAt);
            Datetime endMinute = minuteStart(endAt);
            Long wholeMinutesMs = BusinessHours.diff(calendarId, startMinute, endMinute);
            return wholeMinutesMs == null ? null : wholeMinutesMs + openRemainder(endAt, endMinute) - openRemainder(startAt, startMinute);
        }

        private Datetime minuteStart(Datetime at) {
            return Datetime.newInstance(at.getTime() - at.secondGmt() * 1000L - at.millisecondGmt());
        }

        private Long openRemainder(Datetime at, Datetime minute) {
            Long remainder = at.getTime() - minute.getTime();
            return remainder != 0 && isWithin(at) ? remainder : 0L;
        }
    }
}
