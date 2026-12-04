#!/usr/bin/env python3
"""Combine scoped WebDev MDAPI capture and transport packages without replacing Workflow parents."""

import argparse
from collections import defaultdict
from pathlib import Path
import xml.etree.ElementTree as ET


NS = 'http://soap.sforce.com/2006/04/metadata'
PACKAGE = Path('package.xml')
OVERRIDABLE = {'OpenPhoneClient', 'VpcsRegionalSmsWorker', 'VpcsNotificationEmail'}
FILE_MEMBERS = {
    'ApexClass': ('classes/{0}.cls', 'classes/{0}.cls-meta.xml'),
    'CustomMetadata': ('customMetadata/{0}.md',),
    'CustomObject': ('objects/{0}.object',),
    'CustomPermission': ('customPermissions/{0}.customPermission',),
    'FlexiPage': ('flexipages/{0}.flexipage',),
    'Flow': ('flows/{0}.flow',),
    'LightningComponentBundle': ('lwc/{0}/{0}.js', 'lwc/{0}/{0}.js-meta.xml'),
    'PermissionSet': ('permissionsets/{0}.permissionset',),
    'Workflow': ('workflows/{0}.workflow',),
}
CHILD_MEMBERS = {
    'CustomField': ('objects/{0}.object', 'CustomObject', 'fields'),
    'ListView': ('objects/{0}.object', 'CustomObject', 'listViews'),
    'WorkflowAlert': ('workflows/{0}.workflow', 'Workflow', 'alerts'),
}

ET.register_namespace('', NS)


def q(name):
    return f'{{{NS}}}{name}'


def read_manifest(data):
    root = ET.fromstring(data)
    versions = root.findall(q('version'))
    if root.tag != q('Package') or len(versions) != 1 or not versions[0].text:
        raise ValueError('Expected an unpackaged MDAPI manifest with one API version.')

    members = defaultdict(set)
    for row in root:
        if row.tag == q('version'):
            continue
        names = row.findall(q('name'))
        definitions = row.findall(q('members'))
        if row.tag != q('types') or len(names) != 1 or not definitions or len(row) != 1 + len(definitions):
            raise ValueError('Expected explicit <types> and <members> in the unpackaged manifest.')
        kind = names[0].text
        if kind not in FILE_MEMBERS and kind not in CHILD_MEMBERS:
            raise ValueError(f'Unsupported MDAPI member type: {kind}.')
        for definition in definitions:
            member = definition.text
            if not member or Path(member).name != member or member in {'.', '..', '*'}:
                raise ValueError(f'Expected an explicit {kind} member name.')
            members[kind].add(member)
    return versions[0].text, members


def validate_members(members, files):
    parents = {}
    for kind, names in sorted(members.items()):
        for name in sorted(names):
            if kind in FILE_MEMBERS:
                for template in FILE_MEMBERS[kind]:
                    path = Path(template.format(name))
                    if path not in files:
                        raise ValueError(f'Missing {kind} member {name} in {path}.')
                    if kind == 'Workflow' and path not in parents:
                        parents[path] = ET.fromstring(files[path])
                        workflow_children(parents[path], path)
                continue

            parent, separator, child = name.partition('.')
            template, expected_root, tag = CHILD_MEMBERS[kind]
            path = Path(template.format(parent))
            if not parent or not separator or not child or path not in files:
                raise ValueError(f'Missing {kind} member {name} in {path}.')
            if path not in parents:
                parents[path] = ET.fromstring(files[path])
                if expected_root == 'Workflow':
                    workflow_children(parents[path], path)
            matches = [item for item in parents[path].findall(q(tag)) if item.findtext(q('fullName')) == child]
            if parents[path].tag != q(expected_root) or len(matches) != 1:
                raise ValueError(f'Missing or duplicate {kind} member {name} in {path}.')


def read_package(directory):
    files = {}
    for path in directory.rglob('*'):
        if path.is_symlink():
            raise ValueError(f'Unexpected symbolic link: {path.relative_to(directory)}.')
        if path.is_file():
            relative = path.relative_to(directory)
            if relative.name.startswith('destructiveChanges'):
                raise ValueError('Destructive metadata is outside the sandbox overlay package.')
            files[relative] = path.read_bytes()
    try:
        if PACKAGE not in files:
            raise ValueError('Missing package.xml.')
        version, members = read_manifest(files.pop(PACKAGE))
        validate_members(members, files)
        return version, members, files
    except (ET.ParseError, ValueError) as error:
        raise ValueError(f'{directory}: {error}') from error


def workflow_children(root, path):
    if root.tag != q('Workflow'):
        raise ValueError(f'Expected a Workflow root in {path}.')
    children = {}
    for child in root:
        names = child.findall(q('fullName'))
        if len(names) != 1 or not names[0].text:
            raise ValueError(f'Expected a named Workflow child in {path}.')
        key = (child.tag, names[0].text)
        if key in children:
            raise ValueError(f'Duplicate Workflow child {key[1]} in {path}.')
        children[key] = child
    return children


def validate_workflow_overlay(path, data, members):
    if path.stem in members.get('Workflow', set()):
        return
    declared_alerts = members.get('WorkflowAlert', set())
    for tag, name in workflow_children(ET.fromstring(data), path):
        if tag != q('alerts') or f'{path.stem}.{name}' not in declared_alerts:
            raise ValueError(f'Undeclared Workflow child {name} in overlay file {path}.')


def fingerprint(element):
    return (
        element.tag, tuple(sorted(element.attrib.items())),
        element.text if element.text and element.text.strip() else None,
        tuple(fingerprint(child) for child in element),
    )


def xml_bytes(root):
    ET.indent(root, space='    ')
    return ET.tostring(root, encoding='utf-8', xml_declaration=True) + b'\n'


def merge_workflow(path, existing, overlay):
    root = ET.fromstring(existing)
    current = workflow_children(root, path)
    additional = ET.fromstring(overlay)
    if root.attrib != additional.attrib:
        raise ValueError(f'Conflicting Workflow parent attributes in {path}.')
    for key, child in workflow_children(additional, path).items():
        if key in current:
            if fingerprint(current[key]) != fingerprint(child):
                raise ValueError(f'Conflicting Workflow child {key[1]} in {path}.')
            continue
        # Insert at the end of the same metadata tag group and preserve existing child order.
        siblings = [index for index, item in enumerate(root) if item.tag == child.tag]
        index = siblings[-1] + 1 if siblings else next(
            (index for index, item in enumerate(root) if item.tag > child.tag), len(root)
        )
        root.insert(index, child)
        current[key] = child
    return xml_bytes(root)


def manifest_bytes(version, members):
    root = ET.Element(q('Package'))
    for kind, names in sorted(members.items()):
        types = ET.SubElement(root, q('types'))
        for name in sorted(names):
            ET.SubElement(types, q('members')).text = name
        ET.SubElement(types, q('name')).text = kind
    ET.SubElement(root, q('version')).text = version
    return xml_bytes(root)


def assemble(base, overlays, output, allow_class_overrides):
    inputs = [base.resolve(), *(overlay.resolve() for overlay in overlays)]
    if output.is_symlink():
        raise ValueError('Use a fresh output directory outside the input packages.')
    output = output.resolve()
    if output.exists() or any(output.is_relative_to(directory) for directory in inputs):
        raise ValueError('Use a fresh output directory outside the input packages.')
    if not set(allow_class_overrides) <= OVERRIDABLE:
        raise ValueError('Only the scoped SMS worker, OpenPhone client and notification email class can override Apex source.')
    override_paths = {Path(f'classes/{name}.cls') for name in allow_class_overrides}
    applied = set()
    version, members, files = read_package(inputs[0])
    for overlay in inputs[1:]:
        overlay_version, additional_members, additional_files = read_package(overlay)
        if version != overlay_version:
            raise ValueError(f'API version mismatch in {overlay}.')
        for kind, names in additional_members.items():
            members[kind].update(names)
        for path, data in additional_files.items():
            is_workflow = path.parent == Path('workflows') and path.suffix == '.workflow'
            if is_workflow:
                validate_workflow_overlay(path, data, additional_members)
            if path not in files or files[path] == data:
                files[path] = data
            elif is_workflow:
                files[path] = merge_workflow(path, files[path], data)
            elif path in override_paths and path not in applied:
                files[path] = data
                applied.add(path)
            else:
                raise ValueError(f'Conflicting package file {path} in {overlay}.')
    validate_members(members, files)
    files[PACKAGE] = manifest_bytes(version, members)

    output.mkdir(parents=True, mode=0o700)
    for path, data in sorted(files.items()):
        destination = output / path
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', type=Path, required=True, help='WebDev default capture MDAPI package')
    parser.add_argument('--overlay', type=Path, action='append', required=True, help='MDAPI overlay in application order')
    parser.add_argument('--allow-class-override', action='append', choices=sorted(OVERRIDABLE), default=[])
    parser.add_argument('--output', type=Path, required=True, help='Fresh private directory for the combined package')
    arguments = parser.parse_args()
    try:
        assemble(arguments.base, arguments.overlay, arguments.output, arguments.allow_class_override)
        print(f'Combined sandbox MDAPI package written to {arguments.output}.')
    except (OSError, ET.ParseError, ValueError) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
