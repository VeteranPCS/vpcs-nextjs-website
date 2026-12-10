#!/usr/bin/env python3
"""Build private WebDev working-hours source and optional bounded SMS packages locally."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET


HERE = Path(__file__).resolve().parent
CONTROLLED_SMS = HERE.parents[1] / 'outbound-capture' / 'controlled-delivery'
SMS_GENERATOR = runpy.run_path(str(CONTROLLED_SMS / 'generate.py'))
WEBDEV = SMS_GENERATOR['ORG']
NS = SMS_GENERATOR['NS']
XSI = 'http://www.w3.org/2001/XMLSchema-instance'
XSD = 'http://www.w3.org/2001/XMLSchema'
CAPTURE_ACTOR = 'WebdevOutboundCapture'
LEGACY_REMINDER_TEST_CLASSES = ('AgentPortalReminderBatchTest', 'VpcsLegacyReminderBatchFixture')
POLICY = 'customMetadata/Vpcs_Referral_Policy.Default.md-meta.xml'
TECH_EMAIL = 'tech@veteranpcs.com'
LEGACY_DIRECT_SEND = '            Messaging.sendEmail(emails, false);'
CLAIM_UPDATE = '        changes.addAll(unclaimed);\n        update as system changes;'
APEX_META = (f'<?xml version="1.0" encoding="UTF-8"?>\n<ApexClass xmlns="{NS}">\n'
             '    <apiVersion>67.0</apiVersion>\n    <status>Active</status>\n</ApexClass>\n')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def replace_once(source, anchor, replacement):
    require(source.count(anchor) == 1, 'Expected one matching source anchor: ' + anchor.splitlines()[0])
    return source.replace(anchor, replacement, 1)


def q(name):
    return f'{{{NS}}}{name}'


def apex(root, class_name):
    return root / 'classes' / f'{class_name}.cls'


def verify_identity_file(path):
    data = json.loads(path.read_text())
    if 'result' in data:
        records = data['result']['records']
        require(data['status'] == 0 and len(records) == 1, 'The Salesforce identity query must have one result.')
        data = {'orgId': records[0]['Id'], 'isSandbox': records[0]['IsSandbox']}
    require(data.get('orgId') == WEBDEV and data.get('isSandbox') is True,
            'The exact WebDev sandbox identity receipt is required.')


def validate_webdev_baseline(baseline):
    adapter = apex(baseline, CAPTURE_ACTOR).read_text()
    client = apex(baseline, 'OpenPhoneClient').read_text()
    require(WEBDEV in adapter and 'VPCS_Webdev_Capture_Run_Id' in adapter and 'Mode.Capture' in adapter,
            'The baseline is missing the known WebDev capture adapter and label.')
    require('WebdevOutboundCapture.Action.Sms' in client and 'WebdevOutboundCapture.messagingMode()' in client and
            'WebdevControlledSms.consumePermit' not in client,
            'The baseline OpenPhone client does not already contain SMS capture.')


def transplant_legacy_reminder(production, webdev):
    blocks = re.findall(r'^            WebdevOutboundCapture\.Mode outboundMode = .*?\n(?=        \})',
                        webdev, flags=re.MULTILINE | re.DOTALL)
    require(len(blocks) == 1 and LEGACY_DIRECT_SEND.strip() in blocks[0] and
            'WebdevOutboundCapture.record(WebdevOutboundCapture.Action.ReminderEmail, emails.size());' in blocks[0],
            'The fresh WebDev reminder class does not have the expected capture boundary.')
    return replace_once(production, LEGACY_DIRECT_SEND, blocks[0].rstrip('\n'))


def patch_email_capture(source):
    anchor = '            if (simulate && testOutcomes == null) {'
    return replace_once(source, anchor, '''            Boolean sandboxCapture = !Test.isRunningTest();
            if (sandboxCapture && WebdevOutboundCapture.mode() != WebdevOutboundCapture.Mode.Capture) {
                hold(row, 'Governed WebDev email requires verified sandbox capture.');
                continue;
            }
            if ((simulate || sandboxCapture) && testOutcomes == null) {''')


def add_capture_clock(policy):
    ET.register_namespace('', NS)
    ET.register_namespace('xsi', XSI)
    root = ET.fromstring(policy)
    require(root.tag == q('CustomMetadata'), 'Expected the referral Custom Metadata policy.')
    values = [row for row in root.findall(q('values')) if row.findtext(q('field')) == 'Capture_Clock__c']
    require(len(values) <= 1, 'The referral capture setting occurs more than once.')
    row = values[0] if values else ET.SubElement(root, q('values'))
    if not values:
        ET.SubElement(row, q('field')).text = 'Capture_Clock__c'
        ET.SubElement(row, q('value'), {f'{{{XSI}}}type': 'xsd:boolean'})
    row.find(q('value')).text = 'true'
    # ElementTree does not track namespace prefixes used only in xsi:type lexical values.
    root.set('xmlns:xsd', XSD)
    ET.indent(root, space='    ')
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding='unicode') + '\n'


def require_new_output(output, *sources):
    require(not output.exists() and output.parent.is_dir(), 'Use a fresh output directory inside an existing private parent.')
    require(not any(output == source or output.is_relative_to(source) for source in sources),
            'The output must be outside every input tree.')


def prepare_capture(production, baseline, output):
    validate_webdev_baseline(baseline)
    require_new_output(output, production, baseline)
    reminder = transplant_legacy_reminder(apex(production, 'AgentPortalReminderBatch').read_text(),
                                         apex(baseline, 'AgentPortalReminderBatch').read_text())
    email = patch_email_capture(apex(production, 'VpcsNotificationEmail').read_text())
    policy = add_capture_clock((production / POLICY).read_text())
    for name in ('OpenPhoneClient', CAPTURE_ACTOR, 'WebdevControlledSms'):
        require(not apex(production, name).exists(), 'Environment-specific transport already present in Production inputs.')
    output.mkdir(mode=0o700)
    shutil.copytree(production, output, dirs_exist_ok=True)
    output.chmod(0o700)
    # Keep the sandbox portal and sandbox-hosted logo when packaging the versioned agent link.
    for template in (HERE / 'email' / 'Leads').iterdir():
        destination = output / 'email' / 'Leads' / template.name
        if destination.is_file():
            shutil.copyfile(template, destination)
    apex(output, 'AgentPortalReminderBatch').write_text(reminder)
    apex(output, 'VpcsNotificationEmail').write_text(email)
    (output / POLICY).write_text(policy)
    status_field = output / 'objects/SMS_Message_Queue__c/fields/Status__c.field-meta.xml'
    if status_field.is_file():
        root = ET.parse(status_field).getroot()
        values = root.find(f".//{q('valueSetDefinition')}")
        require(values is not None and values.find(q('value')) is not None, 'Expected the regional SMS status picklist.')
        names = {row.findtext(q('fullName')) for row in values.findall(q('value'))}
        require('Canceled' in names and 'Captured' not in names, 'Expected the reviewed Production SMS statuses.')
        captured = ET.SubElement(values, q('value'))
        for name, value in [('fullName', 'Captured'), ('default', 'false'), ('label', 'Captured')]:
            ET.SubElement(captured, q(name)).text = value
        write_xml(status_field, root)
    for name in LEGACY_REMINDER_TEST_CLASSES:
        legacy_test = apex(output, name)
        if not legacy_test.is_file():
            continue
        source = legacy_test.read_text()
        anchor = 'VpcsReferralPolicy.testEnabled = false;'
        require(anchor in source, 'The legacy reminder tests need an explicit policy override.')
        source = re.sub(r'^( +)' + re.escape(anchor) + r'$',
                        r'\1' + anchor + '\n' + r'\1WebdevOutboundCapture.testMode = WebdevOutboundCapture.Mode.Capture;',
                        source, flags=re.MULTILINE)
        legacy_test.write_text(source)


def write_xml(path, root):
    ET.register_namespace('', NS)
    ET.indent(root, space='    ')
    ET.ElementTree(root).write(path, encoding='utf-8', xml_declaration=True)


def preserve_contained_customer_alerts(output, baseline):
    # WebDev's original contained alert can have only a Tech CC. Splitting that alert
    # would otherwise create a Customer-only native action with zero recipients.
    aliases = {}
    prefix = 'VPCS_CustomerOnly_'
    for object_name in ('Lead', 'Opportunity'):
        generated_path = output / 'workflows' / f'{object_name}.workflow-meta.xml'
        if not generated_path.is_file():
            continue
        original = ET.parse(baseline / 'workflows' / f'{object_name}.workflow').getroot()
        generated = ET.parse(generated_path).getroot()
        originals = {row.findtext(q('fullName')): row for row in original.findall(q('alerts'))}
        rejected = []
        for alert in generated.findall(q('alerts')):
            name = alert.findtext(q('fullName'), '')
            if not name.startswith(prefix) or alert.findall(q('recipients')) or alert.findall(q('ccEmails')):
                continue
            old_name = name.removeprefix(prefix)
            old = originals.get(old_name)
            require(old is not None and not old.findall(q('recipients')) and
                    [node.text for node in old.findall(q('ccEmails'))] == [TECH_EMAIL],
                    f'The zero-recipient split alert {name} has no exact Tech-only WebDev original.')
            rejected.append(alert)
            aliases[f'{object_name}.{name}'] = f'{object_name}.{old_name}'
        if rejected:
            for alert in rejected:
                generated.remove(alert)
            write_xml(generated_path, generated)

    seen = set()
    for path in (output / 'flows').glob('*.flow-meta.xml'):
        root = ET.parse(path).getroot()
        changed = False
        for action in root.findall(q('actionCalls')):
            name = action.findtext(q('actionName'))
            if name not in aliases:
                continue
            require(action.findtext(q('actionType')) == 'emailAlert' and action.findtext(q('nameSegment')) == name,
                    f'Unexpected usage of contained customer alert {name}.')
            action.find(q('actionName')).text = aliases[name]
            action.find(q('nameSegment')).text = aliases[name]
            seen.add(name)
            changed = True
        if changed:
            write_xml(path, root)
    require(seen == aliases.keys(), 'One or more zero-recipient WebDev alerts has an unexpected source reference.')
    return len(seen)


def regenerate_webdev_producers(baseline, output):
    command = HERE.parent / 'scripts' / 'generate-producer-flows.py'
    subprocess.run([sys.executable, str(command), '--baseline', str(baseline), '--output', str(output)], check=True)
    preserved = preserve_contained_customer_alerts(output, baseline)
    print(f'Kept {preserved} existing Tech-only native actions for WebDev immediate customer email.')


def patch_sms_worker(source):
    for anchor in ('if (governed && !windowOpen(calendar, attemptedAt)) {',
                   'if (!windowOpen(calendar, now)) {',
                   'recordHandoffs(accepted, false, warnings);', 'recordHandoffs(captured, true, warnings);'):
        require(source.count(anchor) == 1, 'Missing working-hours SMS boundary: ' + anchor)
    for before, after in (
        ('for (SMS_Message_Queue__c row : rows) {',
         'for (SMS_Message_Queue__c row : WebdevControlledSms.liveFirst(rows)) {'),
        ('SendMessageResult result = service.sendSMS(request);',
         'SendMessageResult result = WebdevControlledSms.sendOrCapture(jobId, row.Id, service, request);'),
        (CLAIM_UPDATE, CLAIM_UPDATE + '\n        WebdevControlledSms.reserve(ids, jobId);'),
    ):
        source = replace_once(source, before, after)
    return source


def patch_sms_client(source):
    # Preserve every existing capture behavior, requiring the one-use permit for real SMS.
    patched = SMS_GENERATOR['patch_client'](source)
    old = ('if (outboundMode != WebdevOutboundCapture.Mode.Production &&\n'
           '           !WebdevControlledSms.consumePermit(req, this.namedCredentialName)) {')
    new = ('if (!(Test.isRunningTest() && outboundMode == WebdevOutboundCapture.Mode.Production) &&\n'
           '           !WebdevControlledSms.consumePermit(req, this.namedCredentialName)) {')
    return replace_once(patched, old, new)


def patch_sms_permit(source):
    source = replace_once(source, '    @TestVisible private static DeliveryWindow testWindow;', '''    @TestVisible private static DeliveryWindow testWindow;
    @TestVisible private static Boolean testWorkingNow;

    private static Boolean workingNow() {
        if (Test.isRunningTest() && testWorkingNow != null) return testWorkingNow;
        VpcsReferralHours.Calendar calendar = VpcsReferralHours.current();
        return VpcsReferralPolicy.enabled() && calendar != null && calendar.isWithin(VpcsReferralHours.now());
    }

    @TestVisible
    private static Boolean isWebDev(Id orgId, WebdevOutboundCapture.Mode mode) {
        return orgId == WEBDEV_ORG && mode == WebdevOutboundCapture.Mode.Capture;
    }''')
    source = replace_once(source, '    private static Boolean active(DeliveryWindow window) {',
                          '    @TestVisible\n    private static Boolean active(DeliveryWindow window) {')
    source = replace_once(source, 'Related_Lead__r.FirstName, Related_Lead__r.LastName,',
                          'Related_Lead__r.Referral_Assignment_Sequence__c, Related_Lead__r.FirstName, Related_Lead__r.LastName,')
    source = replace_once(source, 'VpcsCustomerRouting.forLead(customer).portalLink(item.partnerId)',
                          'VpcsReferralAssignment.portalLink(customer, VpcsCustomerRouting.forLead(customer).portalLink(item.partnerId))')
    source = replace_once(source, '        if (partnerId != item.partnerId) return false;', """        if (partnerId != item.partnerId) return false;
        if (event == 'INITIAL_AGENT' && !item.eventKey.equals(customer.Id + ':' +
            VpcsReferralAssignment.token(event, customer) + ':' + partnerId)) return false;""")
    return replace_once(source,
                        'window != null && (Id)UserInfo.getOrganizationId() == WEBDEV_ORG &&\n'
                        '            WebdevOutboundCapture.mode() == WebdevOutboundCapture.Mode.Capture &&',
                        'window != null && isWebDev((Id)UserInfo.getOrganizationId(), WebdevOutboundCapture.mode()) &&\n'
                        '            workingNow() &&')


def sms_permit_source(name):
    source = (CONTROLLED_SMS / f'{name}.cls').read_text()
    if name == 'WebdevControlledSms':
        return patch_sms_permit(source)
    source = replace_once(source, '        WebdevOutboundCapture.testMode = WebdevOutboundCapture.Mode.Capture;',
                          '        WebdevOutboundCapture.testMode = WebdevOutboundCapture.Mode.Capture;\n'
                          '        WebdevControlledSms.testWorkingNow = true;\n'
                          '        VpcsReferralPolicy.testEnabled = false;')
    if name == 'WebdevControlledSmsNativeTest':
        return replace_once(source, "System.assert(body.contains(PORTAL + '?agentId='));",
                            """SMS_Message_Queue__c approved = [SELECT Related_Partner__c, Related_Lead__c
                    FROM SMS_Message_Queue__c WHERE Related_Lead__r.LastName = :AGENT_NAME WITH SYSTEM_MODE LIMIT 1];
                System.assert(body.contains(PORTAL + '?agentId=' + approved.Related_Partner__c +
                    '&referralId=' + approved.Related_Lead__c + '&assignment=1'));""")
    source = replace_once(source, "PORTAL + '?agentId=' + row.Related_Partner__c",
                          "PORTAL + '?agentId=' + row.Related_Partner__c + '&referralId=' + row.Related_Lead__c + '&assignment=1'")
    return replace_once(source, "        forged.message = 'Different body';", """        forged.message = requestFor(row).message.replace('&assignment=1', '&assignment=2');
        System.assertEquals(false, WebdevControlledSms.sendOrCapture(JOB, row.Id, provider, forged).success);
        forged.message = requestFor(row).message.replace('&referralId=' + row.Related_Lead__c, '&referralId=00Q000000000001');
        System.assertEquals(false, WebdevControlledSms.sendOrCapture(JOB, row.Id, provider, forged).success);
        // A previously approved row cannot follow the same agent into a later assignment.
        update as system new Lead(Id=row.Related_Lead__c, Referral_Assignment_Sequence__c=2);
        forged.message = requestFor(row).message.replace('&assignment=1', '&assignment=2');
        System.assertEquals(false, WebdevControlledSms.sendOrCapture(JOB, row.Id, provider, forged).success);
        update as system new Lead(Id=row.Related_Lead__c, Referral_Assignment_Sequence__c=1);
        forged.message = 'Different body';""")


def prepare_sms(controlled, restore, capture_source, baseline, approval):
    validate_webdev_baseline(baseline)
    require(controlled != restore, 'Use separate controlled delivery and restoration packages.')
    for dest in (controlled, restore):
        require_new_output(dest, capture_source, baseline)
    client = apex(baseline, 'OpenPhoneClient')
    worker = apex(capture_source, 'VpcsRegionalSmsWorker')
    worker_source, client_source = worker.read_text(), client.read_text()
    patched_worker, patched_client = patch_sms_worker(worker_source), patch_sms_client(client_source)
    templates = SMS_GENERATOR['TEMPLATES']
    approved = None if approval is None else SMS_GENERATOR['validate'](approval, datetime.now(timezone.utc))
    for dest in (controlled, restore):
        dest.mkdir(mode=0o700)
        (dest / 'classes').mkdir()
        for item in (client, worker):
            shutil.copy2(item.with_name(item.name + '-meta.xml'), dest / 'classes')
    apex(restore, 'VpcsRegionalSmsWorker').write_text(worker_source)
    apex(restore, 'OpenPhoneClient').write_text(client_source)
    apex(controlled, 'VpcsRegionalSmsWorker').write_text(patched_worker)
    apex(controlled, 'OpenPhoneClient').write_text(patched_client)
    for name in templates:
        apex(controlled, name).write_text(sms_permit_source(name))
    shutil.copy2(HERE / 'WebdevWorkingHoursSmsPermitTest.cls', (controlled / 'classes'))
    inactive_policy = '''public class WebdevControlledSmsPolicy {
    public static WebdevControlledSms.DeliveryWindow window() { return null; }
}
'''
    apex(restore, 'WebdevControlledSmsPolicy').write_text(inactive_policy)
    (restore / 'classes' / 'WebdevControlledSmsPolicy.cls-meta.xml').write_text(APEX_META)
    if approved is None:
        apex(controlled, 'WebdevControlledSmsPolicy').write_text(inactive_policy)
    else:
        SMS_GENERATOR['write_policy'](apex(controlled, 'WebdevControlledSmsPolicy'), *approved)
    names = templates + ['WebdevControlledSmsPolicy', 'WebdevWorkingHoursSmsPermitTest']
    for name in names:
        (controlled / 'classes' / f'{name}.cls-meta.xml').write_text(APEX_META)
    (controlled / 'objects').mkdir()
    shutil.copy2(CONTROLLED_SMS / 'Webdev_Live_SMS_Reservation__c.object', controlled / 'objects')
    SMS_GENERATOR['manifest'](controlled, SMS_GENERATOR['TARGET_CLASSES'] + names, reservation=True)
    SMS_GENERATOR['manifest'](restore, SMS_GENERATOR['TARGET_CLASSES'] + ['WebdevControlledSmsPolicy'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--webdev-identity', required=True, type=Path)
    parser.add_argument('--webdev-baseline', required=True, type=Path)
    mode = parser.add_subparsers(dest='command', required=True)
    capture = mode.add_parser('capture')
    capture.add_argument('--production-source', required=True, type=Path)
    capture.add_argument('--output', required=True, type=Path)
    sms = mode.add_parser('sms')
    sms.add_argument('--capture-source', required=True, type=Path)
    sms.add_argument('--output', required=True, type=Path)
    sms.add_argument('--restore', required=True, type=Path)
    sms.add_argument('--approval', type=Path, help='Omit to build a controlled transport with no live SMS slots.')
    args = parser.parse_args()
    try:
        verify_identity_file(args.webdev_identity)
        baseline = args.webdev_baseline.resolve()
        if args.command == 'capture':
            output = args.output.resolve()
            prepare_capture(args.production_source.resolve(), baseline, output)
            regenerate_webdev_producers(baseline, output)
        else:
            approved = None if args.approval is None else json.loads(args.approval.read_text())
            prepare_sms(args.output.resolve(), args.restore.resolve(), args.capture_source.resolve(), baseline, approved)
    except (OSError, KeyError, TypeError, ValueError, ET.ParseError, subprocess.CalledProcessError) as failure:
        parser.exit(1, f'Could not prepare the WebDev overlay: {failure}\n')


if __name__ == '__main__':
    main()
