#!/usr/bin/env python3
"""Generate a bounded WebDev native email overlay using four fixed-recipient Workflow alerts."""

import argparse
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
import runpy
import shutil
import xml.etree.ElementTree as ET


HERE = Path(__file__).resolve().parent
PREP = runpy.run_path(str(HERE / 'prepare.py'))
SMS = PREP['SMS_GENERATOR']
FLOW = runpy.run_path(str(HERE.parent / 'scripts' / 'generate-producer-flows.py'))
require, q, apex = (PREP[name] for name in ('require', 'q', 'apex'))
name_of = lambda row: row.findtext(q('fullName'))
TECH = PREP['TECH_EMAIL']
DISPATCH_FLOW = 'Vpcs_Webdev_Referral_Email_Dispatch'
ALERTS = {
    'Lead.New_Lead_Alert_to_Agent_V2': ('New_Lead_Alert_to_Agent_V2', 'Agent', 'INITIAL_AGENT'),
    'Lead.New_Lead_Alert_to_Lender': ('New_Lead_Alert_to_Lender', 'Lender', 'INITIAL_LENDER'),
    'Lead.VPCS_Admin_Copy_New_Lead_Alert_to_Customer_w_Assigned_Agent': (
        'New_Lead_Alert_to_Customer_w_Assigned_Agent', 'Agent', 'ADMIN_COPY'),
    'Lead.VPCS_Admin_Copy_New_Lead_Alert_to_Customer_w_Assigned_Lender': (
        'New_Lead_Alert_to_Customer_w_Assigned_Lender', 'Lender', 'ADMIN_COPY'),
}
SLOT_FIELDS = ('deliveryId', 'eventId', 'leadId', 'partnerId', 'actionName', 'eventKey', 'scenario', 'lastName', 'submissionId')


def validate(data, now):
    require(data.get('orgId') == PREP['WEBDEV'] and data.get('isSandbox') is True, 'The email approval is only for exact WebDev.')
    run = data['runId']
    require(SMS['TOKEN'].fullmatch(run) is not None and run != 'baseline-capture', 'Use a dedicated capture run marker.')
    issued, expires = SMS['instant'](data['issuedAt']), SMS['instant'](data['expiresAt'])
    require(issued <= now < expires and timedelta(0) < expires - issued <= timedelta(minutes=30),
            'The email approval must be current and at most 30 minutes.')
    slots = data['slots']
    require(isinstance(slots, list) and len(slots) == 4, 'Provide four exact email slots, or omit approval for inactive mode.')
    for name in ('deliveryId', 'eventId', 'leadId', 'submissionId', 'scenario'):
        require(len({slot[name][:15] if name.endswith('Id') and name != 'submissionId' else slot[name] for slot in slots}) == 4,
                f'Each approved email must have a distinct {name}.')
    for slot in slots:
        ids = ('deliveryId', 'eventId', 'leadId', 'partnerId')
        require(all(SMS['ID'].fullmatch(slot[key]) for key in ids) and slot['leadId'].startswith('00Q') and
                slot['partnerId'].startswith('001'), 'Expected exact Salesforce record IDs for each email slot.')
        require(slot['actionName'] in ALERTS, 'The email action is not a reviewed Lead workflow action.')
        original, role, kind = ALERTS[slot['actionName']]
        scenario = slot['scenario']
        require(scenario in SMS['SCENARIOS'] and scenario.startswith(role), 'The synthetic scenario does not match the email action.')
        expected = f'{sha256(run.encode()).hexdigest()[:16]}-{scenario}'
        require(slot['lastName'] == expected and SMS['TOKEN'].fullmatch(slot['submissionId']) is not None,
                'The Lead is missing an exact synthetic fixture identity.')
        event = slot['eventKey']
        require(SMS['EVENT'].fullmatch(event) is not None, 'Invalid event key.')
        parts = event.split(':')
        expectedParts = (len(parts) == 4 and parts[1] == f'ADMIN_COPY_{original}' and parts[2].isdigit() and parts[3] == 'NONE'
                         if kind == 'ADMIN_COPY' else len(parts) == 3 and parts[1] == kind and parts[2][:15] == slot['partnerId'][:15])
        require(parts[0][:15] == slot['leadId'][:15] and expectedParts, 'The event key does not match the exact Lead/action context.')
    return run, issued, expires, slots


def clone_workflows(baseline, output):
    original = ET.parse(baseline / 'workflows' / 'Lead.workflow').getroot()
    rows = {name_of(row): row for row in original.findall(q('alerts'))}
    root = ET.Element(q('Workflow'))
    result = {}
    for action, (name, _, _) in ALERTS.items():
        row = rows.get(name)
        require(row is not None and row.findtext(q('template')) and not row.findall(q('recipients')) and
                [value.text for value in row.findall(q('ccEmails'))] == [TECH], f'Fresh WebDev alert {name} is not Tech-only.')
        destination = 'VPCS_Webdev_WHours_' + name
        clone = ET.SubElement(root, q('alerts'))
        for field, value in (
            ('fullName', destination), ('ccEmails', TECH), ('description', 'Controlled WebDev working-hours canary. Tech mailbox only.'),
            ('protected', 'false'), ('senderAddress', row.findtext(q('senderAddress'))),
            ('senderType', row.findtext(q('senderType'))), ('template', row.findtext(q('template'))),
        ):
            require(bool(value), f'Fresh WebDev alert {name} is missing {field}.')
            ET.SubElement(clone, q(field)).text = value
        result[action] = 'Lead.' + destination
    path = output / 'workflows' / 'Lead.workflow'
    path.parent.mkdir()
    PREP['write_xml'](path, root)
    return result


def flow(output, actions):
    add, node, link, parameter, rule, variable, write = (FLOW[k] for k in ('add', 'node', 'link', 'parameter', 'rule', 'variable', 'write'))
    root = ET.Element(q('Flow'))
    add(root, 'apiVersion', '67.0')
    add(root, 'interviewLabel', 'Controlled WebDev email {!$Flow.CurrentDateTime}')
    add(root, 'label', 'Controlled WebDev referral email')
    add(root, 'processType', 'AutoLaunchedFlow')

    guard = node('actionCalls', 'Consume_Permit')
    add(guard, 'actionName', 'WebdevWorkingHoursEmailPermit')
    add(guard, 'actionType', 'apex')
    link(guard, 'Gate_Action')
    add(guard, 'flowTransactionModel', 'CurrentTransaction')
    parameter(guard, 'recordId', 'recordId', 'elementReference')
    parameter(guard, 'actionName', 'actionName', 'elementReference')
    add(guard, 'nameSegment', 'WebdevWorkingHoursEmailPermit')
    add(guard, 'storeOutputAutomatically', 'true')
    root.append(guard)

    decision = node('decisions', 'Gate_Action')
    add(decision, 'defaultConnectorLabel', 'No matching one-use permit')
    for index, (action, destination) in enumerate(actions.items()):
        suffix = str(index)
        result = 'Send_' + suffix
        rule(decision, 'Approved_' + suffix, 'actionName', 'EqualTo', action, 'stringValue', result, action,
             extra_conditions=(('Consume_Permit.allowed', 'EqualTo', 'true', 'booleanValue'),))
        call = node('actionCalls', result)
        add(call, 'actionName', destination)
        add(call, 'actionType', 'emailAlert')
        link(call, 'Handoff_Accepted')
        add(call, 'flowTransactionModel', 'CurrentTransaction')
        parameter(call, 'SObjectRowId', 'recordId', 'elementReference')
        add(call, 'nameSegment', destination)
        root.append(call)
    root.append(decision)

    accepted = node('assignments', 'Handoff_Accepted')
    item = add(accepted, 'assignmentItems')
    add(item, 'assignToReference', 'handedOff')
    add(item, 'operator', 'Assign')
    add(add(item, 'value'), 'booleanValue', 'true')
    root.append(accepted)
    start = add(root, 'start')
    add(start, 'locationX', '0')
    add(start, 'locationY', '0')
    link(start, 'Consume_Permit')
    add(root, 'status', 'Active')
    variable(root, 'recordId')
    variable(root, 'actionName')
    variable(root, 'handedOff', boolean=True, output=True)
    write(root, output / 'flows' / f'{DISPATCH_FLOW}.flow')


def manifest(path, components):
    root = ET.Element(q('Package'))
    for kind, names in components:
        node = ET.SubElement(root, q('types'))
        for name in sorted(names):
            ET.SubElement(node, q('members')).text = name
        ET.SubElement(node, q('name')).text = kind
    ET.SubElement(root, q('version')).text = '67.0'
    PREP['write_xml'](path / 'package.xml', root)


def write_policy(path, approved):
    constructor = 'null'
    if approved is not None:
        run, issued, expires, slots = approved
        rows = ',\n'.join('            new WebdevWorkingHoursEmailPermit.Slot(' +
                          ', '.join(f"'{slot[key]}'" for key in SLOT_FIELDS) + ')' for slot in slots)
        constructor = (f"new WebdevWorkingHoursEmailPermit.Window('{run}', {SMS['apex_date'](issued)}, "
                       f"{SMS['apex_date'](expires)}, new List<WebdevWorkingHoursEmailPermit.Slot>{{\n{rows}\n        }})")
    path.write_text('public class WebdevWorkingHoursEmailPolicy {\n'
                    '    public static WebdevWorkingHoursEmailPermit.Window window() {\n'
                    f'        return {constructor};\n    }}\n}}\n')


def prepare(capture, baseline, output, restore, approval=None):
    PREP['validate_webdev_baseline'](baseline)
    for dest in (output, restore):
        PREP['require_new_output'](dest, capture, baseline)
    require(output != restore, 'Use separate delivery and restoration paths.')
    approved = None if approval is None else validate(approval, datetime.now(timezone.utc))
    source = apex(capture, 'VpcsNotificationEmail')
    baseline_dispatch = source.read_text()
    anchor = """            if ((simulate || sandboxCapture) && testOutcomes == null) {
                // Capture stops before invoking either native email transport.
                settleOutcome(row, 'Captured', now, accepted, captured);
                continue;
            }"""
    dispatch = PREP['replace_once'](baseline_dispatch, anchor, """            if ((simulate || sandboxCapture) && testOutcomes == null) {
                if (sandboxCapture) {
                    WebdevWorkingHoursEmailPermit.Outcome result = WebdevWorkingHoursEmailPermit.sendOrCapture(row.Id, jobId);
                    settleOutcome(row, result.status, result.handoff, accepted, captured);
                } else {
                    settleOutcome(row, 'Captured', now, accepted, captured);
                }
                continue;
            }""")
    for dest in (output, restore):
        dest.mkdir(mode=0o700)
        (dest / 'classes').mkdir()
        shutil.copy2(source.with_name(source.name + '-meta.xml'), dest / 'classes')
    apex(output, 'VpcsNotificationEmail').write_text(dispatch)
    apex(restore, 'VpcsNotificationEmail').write_text(baseline_dispatch)
    names = ['WebdevWorkingHoursEmailPermit', 'WebdevWorkingHoursEmailPermitTest']
    for name in names:
        shutil.copy2(HERE / f'{name}.cls', output / 'classes')
    write_policy(apex(output, 'WebdevWorkingHoursEmailPolicy'), approved)
    write_policy(apex(restore, 'WebdevWorkingHoursEmailPolicy'), None)
    for dest, classes in ((output, names + ['WebdevWorkingHoursEmailPolicy']), (restore, ['WebdevWorkingHoursEmailPolicy'])):
        for name in classes:
            (dest / 'classes' / f'{name}.cls-meta.xml').write_text(PREP['APEX_META'])
    actions = clone_workflows(baseline, output)
    flow(output, actions)
    always = ['VpcsNotificationEmail', 'WebdevWorkingHoursEmailPolicy']
    manifest(output, [('ApexClass', always + names), ('Flow', [DISPATCH_FLOW]), ('WorkflowAlert', actions.values())])
    manifest(restore, [('ApexClass', always)])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('webdev-identity', 'webdev-baseline', 'capture-source', 'output', 'restore'):
        parser.add_argument(f'--{name}', required=True, type=Path)
    parser.add_argument('--approval', type=Path, help='Omit to generate an inactive permit for validation.')
    args = parser.parse_args()
    try:
        PREP['verify_identity_file'](args.webdev_identity)
        approval = None if args.approval is None else json.loads(args.approval.read_text())
        prepare(args.capture_source.resolve(), args.webdev_baseline.resolve(), args.output.resolve(), args.restore.resolve(), approval)
    except (OSError, KeyError, TypeError, ValueError, ET.ParseError) as error:
        parser.exit(1, f'Could not prepare the WebDev native email overlay: {error}\n')


if __name__ == '__main__':
    main()
