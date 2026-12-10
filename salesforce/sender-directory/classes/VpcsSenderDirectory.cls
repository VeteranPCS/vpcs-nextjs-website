/** Synchronizes Quo line memberships with the Salesforce list setting used by the SMS client. */
public without sharing class VpcsSenderDirectory {
    public class InvalidSnapshotException extends Exception {}
    private static final String DEFAULT_NAME = 'VeteranPCS';

    private class Directory {
        Map<String,OpenPhone_RegisteredNumbers__c> members = new Map<String,OpenPhone_RegisteredNumbers__c>();
        Map<String,String> labels = new Map<String,String>();
        Map<String,Set<String>> legacyKeys = new Map<String,Set<String>>();
        String namedDefaultLine;

        Directory(OpenPhoneGetPhoneNumbersResponse snapshot) {
            Map<String,String> phoneByLine = new Map<String,String>();
            for (OpenPhoneGetPhoneNumbersResponse.PhoneNumberData line : snapshot.data) {
                if (line == null || String.isBlank(line.id) || String.isBlank(line.name) ||
                    String.isBlank(line.vNumber) || line.users == null)
                    throw new InvalidSnapshotException('Incomplete phone directory.');
                String label = line.name.trim();
                if (labels.containsKey(line.id) && (labels.get(line.id) != label || phoneByLine.get(line.id) != line.vNumber))
                    throw new InvalidSnapshotException('Conflicting provider line.');
                labels.put(line.id, label);
                phoneByLine.put(line.id, line.vNumber);
                if (label.equalsIgnoreCase(DEFAULT_NAME)) {
                    if (namedDefaultLine != null && namedDefaultLine != line.id)
                        throw new InvalidSnapshotException('Conflicting default sender lines.');
                    namedDefaultLine = line.id;
                }
                for (OpenPhoneGetPhoneNumbersResponse.User user : line.users) {
                    if (user == null || String.isBlank(user.id) || String.isBlank(user.email))
                        throw new InvalidSnapshotException('Incomplete phone membership.');
                    String key = EncodingUtil.convertToHex(Crypto.generateDigest('SHA-256',
                        Blob.valueOf(JSON.serialize(new List<String>{line.id,user.id}))));
                    String email = user.email.trim().toLowerCase();
                    if (members.containsKey(key) && members.get(key).UserEmail__c != email)
                        throw new InvalidSnapshotException('Conflicting phone membership.');
                    members.put(key, new OpenPhone_RegisteredNumbers__c(Provider_Membership_Key__c=key,
                        Provider_Line_Id__c=line.id, PhoneNumber__c=line.vNumber, UserEmail__c=email));
                    String endpoint = legacyIdentity(line.vNumber, email);
                    if (!legacyKeys.containsKey(endpoint)) legacyKeys.put(endpoint,new Set<String>());
                    legacyKeys.get(endpoint).add(key);
                }
            }
        }
    }

    private static String legacyIdentity(String phone, String email) {
        return JSON.serialize(new List<String>{phone, email?.trim().toLowerCase()});
    }

    public static void reconcile(OpenPhoneGetPhoneNumbersResponse snapshot) {
        if (snapshot == null || snapshot.data == null) throw new InvalidSnapshotException('Missing phone directory.');
        if (snapshot.data.isEmpty()) {
            // The capture adapter intentionally supplies an empty list. Always preserve prior senders.
            System.debug(LoggingLevel.WARN, 'Empty sender snapshot; existing directory retained.');
            return;
        }
        Directory next = new Directory(snapshot);
        Map<String,OpenPhone_RegisteredNumbers__c> matched = new Map<String,OpenPhone_RegisteredNumbers__c>();
        List<OpenPhone_RegisteredNumbers__c> obsolete = new List<OpenPhone_RegisteredNumbers__c>();
        String defaultLine = next.namedDefaultLine;
        String defaultMember;
        for (OpenPhone_RegisteredNumbers__c old : [
            SELECT Id, Name, Provider_Membership_Key__c, Provider_Line_Id__c, PhoneNumber__c, UserEmail__c
            FROM OpenPhone_RegisteredNumbers__c FOR UPDATE
        ]) {
            String key = old.Provider_Membership_Key__c;
            if (key == null) {
                // Adopt pre-upgrade rows only when exactly one provider membership owns that address and number.
                Set<String> eligible = next.legacyKeys.get(legacyIdentity(old.PhoneNumber__c,old.UserEmail__c));
                if (eligible != null && eligible.size() > 1) throw new InvalidSnapshotException('Ambiguous legacy membership.');
                if (eligible != null) for (String candidate : eligible) key = candidate;
            }
            OpenPhone_RegisteredNumbers__c desired = next.members.get(key);
            if (old.Name.equalsIgnoreCase(DEFAULT_NAME)) {
                String previousLine = old.Provider_Line_Id__c ?? desired?.Provider_Line_Id__c;
                if (previousLine == null || (defaultLine != null && defaultLine != previousLine) ||
                    !next.labels.containsKey(previousLine))
                    throw new InvalidSnapshotException('Default sender line changed or is missing.');
                defaultLine = previousLine;
            }
            if (desired == null) {
                obsolete.add(old);
            } else {
                if (matched.containsKey(key)) throw new InvalidSnapshotException('Ambiguous stored membership.');
                matched.put(key,old);
                if (old.Name.equalsIgnoreCase(DEFAULT_NAME) && desired.Provider_Line_Id__c == defaultLine) defaultMember = key;
            }
        }
        List<String> keys = new List<String>(next.members.keySet());
        keys.sort();
        if (defaultMember == null) {
            for (String key : keys) {
                if (next.members.get(key).Provider_Line_Id__c == defaultLine) {
                    defaultMember = key;
                    break;
                }
            }
        }
        if (defaultMember == null) throw new InvalidSnapshotException('Default sender line or its members are missing.');

        Set<String> names = new Set<String>{DEFAULT_NAME.toLowerCase()};
        for (String key : matched.keySet()) {
            if (key != defaultMember) names.add(matched.get(key).Name.toLowerCase());
        }
        Integer maxLength = Math.min(38, OpenPhone_RegisteredNumbers__c.Name.getDescribe().getLength());
        List<OpenPhone_RegisteredNumbers__c> changes = new List<OpenPhone_RegisteredNumbers__c>();
        for (String key : keys) {
            OpenPhone_RegisteredNumbers__c row = next.members.get(key);
            OpenPhone_RegisteredNumbers__c old = matched.get(key);
            if (key == defaultMember) row.Name = DEFAULT_NAME;
            else if (old != null && !old.Name.equalsIgnoreCase(DEFAULT_NAME)) row.Name = old.Name;
            else {
                String label = next.labels.get(row.Provider_Line_Id__c);
                row.Name = label.length() <= maxLength && !names.contains(label.toLowerCase())
                    ? label : ('quo-' + key).left(maxLength);
                if (names.contains(row.Name.toLowerCase())) throw new InvalidSnapshotException('Conflicting sender names.');
            }
            names.add(row.Name.toLowerCase());
            if (old != null) {
                if (old.Name.equals(row.Name) && old.PhoneNumber__c == row.PhoneNumber__c &&
                    old.UserEmail__c == row.UserEmail__c && old.Provider_Line_Id__c == row.Provider_Line_Id__c &&
                    old.Provider_Membership_Key__c == key) continue;
                row.Id = old.Id;
            }
            changes.add(row);
        }
        if (changes.isEmpty() && obsolete.isEmpty()) return;
        Savepoint prior = Database.setSavepoint();
        try {
            if (!obsolete.isEmpty()) delete obsolete;
            if (!changes.isEmpty()) upsert changes;
        } catch (Exception failure) {
            Database.rollback(prior);
            throw failure;
        }
    }
}
