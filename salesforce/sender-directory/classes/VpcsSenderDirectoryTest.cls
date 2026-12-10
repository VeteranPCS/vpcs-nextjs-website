@IsTest
private class VpcsSenderDirectoryTest {
    private class SharedLine implements HttpCalloutMock {
        public HttpResponse respond(HttpRequest request) {
            HttpResponse response = new HttpResponse();
            response.setStatusCode(200);
            response.setBody('{"data":[{"id":"PN1","name":"VeteranPCS","number":"+15555550100",' +
                '"users":[{"id":"U1","email":"first@example.invalid"},{"id":"U2","email":"second@example.invalid"},' +
                '{"id":"U1","email":"first@example.invalid"}]}]}');
            return response;
        }
    }
    @IsTest
    static void sharedLineAndDuplicateMembershipProduceTwoRows() {
        Test.setMock(HttpCalloutMock.class, new SharedLine());
        Test.startTest();
        new OpenPhoneClient('OpenPhone').PopulateRegisteredNumbers();
        Test.stopTest();
        Assert.areEqual(2, [SELECT COUNT() FROM OpenPhone_RegisteredNumbers__c]);
        Assert.areEqual('+15555550100', OpenPhoneClient.GetDefaultSender());
        Assert.areEqual('+15555550100', OpenPhoneClient.GetPhoneByEmail('second@example.invalid'));
    }

    @IsTest
    static void repeatRefreshPreservesIdsAndInvalidSnapshotPreservesRows() {
        OpenPhoneGetPhoneNumbersResponse snapshot = OpenPhoneClient.sanitizeAndParse(new SharedLine().respond(null).getBody());
        VpcsSenderDirectory.reconcile(snapshot);
        Map<Id,OpenPhone_RegisteredNumbers__c> first = new Map<Id,OpenPhone_RegisteredNumbers__c>(
            [SELECT Id FROM OpenPhone_RegisteredNumbers__c]);
        VpcsSenderDirectory.reconcile(snapshot);
        Assert.areEqual(2, [SELECT COUNT() FROM OpenPhone_RegisteredNumbers__c WHERE Id IN :first.keySet()]);
        snapshot.data[0].users[0].id = null;
        try {
            VpcsSenderDirectory.reconcile(snapshot);
            Assert.fail('An incomplete snapshot must fail visibly.');
        } catch (VpcsSenderDirectory.InvalidSnapshotException expected) {
            Assert.areEqual(2, [SELECT COUNT() FROM OpenPhone_RegisteredNumbers__c WHERE Id IN :first.keySet()]);
        }
    }

    private static OpenPhoneGetPhoneNumbersResponse.PhoneNumberData line(String id, String name, String phone, List<String> users) {
        OpenPhoneGetPhoneNumbersResponse.PhoneNumberData result = new OpenPhoneGetPhoneNumbersResponse.PhoneNumberData();
        result.id = id;
        result.name = name;
        result.vNumber = phone;
        result.users = new List<OpenPhoneGetPhoneNumbersResponse.User>();
        for (String key : users) {
            OpenPhoneGetPhoneNumbersResponse.User user = new OpenPhoneGetPhoneNumbersResponse.User();
            user.id = key;
            user.email = key + '@example.invalid';
            result.users.add(user);
        }
        return result;
    }

    @IsTest
    static void adoptsLegacyKeysAndPreservesMembershipsWhenTheDefaultLineChangesNameOrMembers() {
        OpenPhone_RegisteredNumbers__c original = new OpenPhone_RegisteredNumbers__c(Name='VeteranPCS',
            UserEmail__c='alice@example.invalid',PhoneNumber__c='+15555550100');
        insert original;
        OpenPhoneGetPhoneNumbersResponse snapshot = new OpenPhoneGetPhoneNumbersResponse();
        snapshot.data = new List<OpenPhoneGetPhoneNumbersResponse.PhoneNumberData>{
            line('PN1','VeteranPCS','+15555550100',new List<String>{'alice','bob'}),
            line('PN2','Business','+15555550200',new List<String>{'bob'})
        };
        VpcsSenderDirectory.reconcile(snapshot);
        OpenPhone_RegisteredNumbers__c bob = [SELECT Id, Provider_Membership_Key__c FROM OpenPhone_RegisteredNumbers__c
            WHERE UserEmail__c='bob@example.invalid' AND Provider_Line_Id__c='PN1'];
        Assert.areEqual(original.Id,[SELECT Id FROM OpenPhone_RegisteredNumbers__c WHERE Name='VeteranPCS'].Id);
        String multiLine = OpenPhoneClient.GetPhoneByEmail('bob@example.invalid');
        snapshot.data = new List<OpenPhoneGetPhoneNumbersResponse.PhoneNumberData>{
            line('PN2','Business','+15555550200',new List<String>{'bob'}),
            line('PN1','Renamed shared line','+15555550100',new List<String>{'bob'})
        };
        VpcsSenderDirectory.reconcile(snapshot);
        Assert.areEqual(bob.Id,[SELECT Id FROM OpenPhone_RegisteredNumbers__c WHERE Name='VeteranPCS'].Id);
        Assert.areEqual(0,[SELECT COUNT() FROM OpenPhone_RegisteredNumbers__c WHERE Id=:original.Id]);
        Assert.areEqual('+15555550100',OpenPhoneClient.GetDefaultSender());
        Assert.areEqual(multiLine,OpenPhoneClient.GetPhoneByEmail('bob@example.invalid'));
        snapshot.data[1].vNumber = '+15555550300';
        snapshot.data[1].users[0].email = 'new@example.invalid';
        VpcsSenderDirectory.reconcile(snapshot);
        Assert.areEqual(bob.Id,[SELECT Id FROM OpenPhone_RegisteredNumbers__c WHERE UserEmail__c='new@example.invalid'].Id);
        Assert.areEqual('+15555550300',OpenPhoneClient.GetDefaultSender());
    }

    @IsTest
    static void missingOrAmbiguousDefaultRequiresReview() {
        OpenPhoneGetPhoneNumbersResponse snapshot = new OpenPhoneGetPhoneNumbersResponse();
        snapshot.data = new List<OpenPhoneGetPhoneNumbersResponse.PhoneNumberData>{
            line('PN1','Office','+15555550100',new List<String>{'alice'})};
        try {
            VpcsSenderDirectory.reconcile(snapshot);
            Assert.fail('Missing default must fail.');
        } catch (VpcsSenderDirectory.InvalidSnapshotException expected) {}
        Assert.areEqual(0,[SELECT COUNT() FROM OpenPhone_RegisteredNumbers__c]);
        snapshot.data[0].name = 'VeteranPCS';
        VpcsSenderDirectory.reconcile(snapshot);
        snapshot.data.add(line('PN2','VeteranPCS','+15555550200',new List<String>{'bob'}));
        try {
            VpcsSenderDirectory.reconcile(snapshot);
            Assert.fail('Two default lines must fail.');
        } catch (VpcsSenderDirectory.InvalidSnapshotException expected) {}
        Assert.areEqual(1,[SELECT COUNT() FROM OpenPhone_RegisteredNumbers__c]);
        Assert.areEqual('+15555550100',OpenPhoneClient.GetDefaultSender());
    }

    @IsTest
    static void firstRefreshCannotTransferTheLegacyDefaultToAnotherLine() {
        insert new OpenPhone_RegisteredNumbers__c(Name='VeteranPCS', PhoneNumber__c='+15555550100',
            UserEmail__c='alice@example.invalid');
        OpenPhoneGetPhoneNumbersResponse snapshot = new OpenPhoneGetPhoneNumbersResponse();
        snapshot.data = new List<OpenPhoneGetPhoneNumbersResponse.PhoneNumberData>{
            line('PN1','Main office','+15555550100',new List<String>{'alice'}),
            line('PN2','VeteranPCS','+15555550200',new List<String>{'bob'})
        };
        try {
            VpcsSenderDirectory.reconcile(snapshot);
            Assert.fail('A renamed line cannot substitute for the prior default.');
        } catch (VpcsSenderDirectory.InvalidSnapshotException expected) {}
        Assert.areEqual('+15555550100', OpenPhoneClient.GetDefaultSender());
        Assert.areEqual(1, [SELECT COUNT() FROM OpenPhone_RegisteredNumbers__c]);
        snapshot.data.remove(1);
        VpcsSenderDirectory.reconcile(snapshot);
        Assert.areEqual('PN1', [SELECT Provider_Line_Id__c FROM OpenPhone_RegisteredNumbers__c
            WHERE Name='VeteranPCS' WITH SYSTEM_MODE].Provider_Line_Id__c);
    }
}
