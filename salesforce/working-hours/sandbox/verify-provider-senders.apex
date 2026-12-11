// Run only for an independently recoverable WebDev credential preflight, with both live permits inactive.
Organization org = [SELECT Id, IsSandbox FROM Organization LIMIT 1];
Id operatorId = UserInfo.getUserId();
Assert.isTrue(org.IsSandbox && org.Id == (Id)'00Djg000000EK8YEAW' && operatorId == (Id)'0054x000008x6NqAAI');
Assert.areEqual(WebdevOutboundCapture.Mode.Capture, WebdevOutboundCapture.mode());
Assert.areEqual(WebdevOutboundCapture.Mode.Capture, WebdevOutboundCapture.messagingMode());
Assert.isNull(WebdevControlledSmsPolicy.window());
Assert.isNull(WebdevWorkingHoursEmailPolicy.window());
Assert.areEqual(1, [SELECT COUNT() FROM PermissionSetAssignment WHERE AssigneeId = :operatorId
    AND PermissionSet.Name = 'VPCS_Webdev_Quo_Test_Operator']);

ConnectApi.NamedCredential binding = ConnectApi.NamedCredentials.getNamedCredential('OpenPhone');
Assert.isTrue('https://api.openphone.com'.equals(binding.calloutUrl));
Assert.areEqual('Enabled', String.valueOf(binding.calloutStatus));
Assert.areEqual(1, binding.externalCredentials.size());
Assert.areEqual('VPCS_Webdev_Quo_Test', binding.externalCredentials[0].developerName);
Assert.isTrue(binding.calloutOptions.allowMergeFieldsInHeader);
Assert.isFalse(binding.calloutOptions.generateAuthorizationHeader);

HttpRequest request = new HttpRequest();
request.setMethod('GET');
request.setEndpoint('callout:OpenPhone/v1/phone-numbers');
request.setTimeout(15000);
HttpResponse response = new Http().send(request);
Integer status = response.getStatusCode();
if (status != 200) {
    // Return only fixed categories. The raw provider body can contain sensitive data.
    String diagnostic = String.valueOf(response.getBody()).toLowerCase();
    Map<String,Object> evidence = new Map<String,Object>{
        'status' => status, 'mentionsMissing' => diagnostic.contains('missing') || diagnostic.contains('required'),
        'mentionsInvalid' => diagnostic.contains('invalid'), 'mentionsExpired' => diagnostic.contains('expired'),
        'mentionsRevoked' => diagnostic.contains('revoked'), 'mentionsUnauthorized' => diagnostic.contains('unauthorized'),
        'mentionsPermission' => diagnostic.contains('permission'), 'mentionsKey' => diagnostic.contains('key')};
    System.debug(LoggingLevel.WARN, 'WEBDEV_QUO_PREFLIGHT ' + JSON.serialize(evidence));
    Assert.fail('Quo rejected the read-only line lookup. See its sanitized status categories.');
}

Map<String,Object> body = (Map<String,Object>)JSON.deserializeUntyped(response.getBody());
Map<String,Integer> expected = new Map<String,Integer>{'+17192495359' => 0, '+17192494757' => 0};
for (Object item : (List<Object>)body.get('data')) {
    Map<String,Object> line = (Map<String,Object>)item;
    String phone = (String)line.get('number');
    if (expected.containsKey(phone) && String.isNotBlank((String)line.get('id'))) {
        expected.put(phone, expected.get(phone) + 1);
    }
}
Assert.areEqual(1, expected.get('+17192495359'), 'Colorado regional line unavailable or ambiguous.');
Assert.areEqual(1, expected.get('+17192494757'), 'Florida regional line unavailable or ambiguous.');
System.debug(LoggingLevel.WARN, 'WEBDEV_QUO_PREFLIGHT HTTP 200, both regional sender IDs verified');
