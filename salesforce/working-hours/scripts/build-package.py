#!/usr/bin/env python3
"""Convert the explicit working-hours source snapshot to a fresh scoped MDAPI package."""
import argparse,json,shutil,subprocess,xml.etree.ElementTree as E
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--sf',default='sf');p.add_argument('--output',required=True,type=Path);p.add_argument('--core',action='store_true');a=p.parse_args()
source=Path(__file__).resolve().parents[1]/'metadata'
if a.output.exists():raise SystemExit('Refusing to overwrite an existing package snapshot.')
r=subprocess.run([a.sf,'project','convert','source','--root-dir',str(source),'--output-dir',str(a.output),'--api-version','67.0','--json'],capture_output=True,text=True,cwd=source.parents[1]);r.check_returncode()
if a.core:
 ns='http://soap.sforce.com/2006/04/metadata';E.register_namespace('',ns);pkg=E.parse(a.output/'package.xml');root=pkg.getroot()
 for t in list(root.findall('{'+ns+'}types')):
  if t.findtext('{'+ns+'}name') in ['Flow','Workflow','WorkflowAlert','FlexiPage','LightningComponentBundle']:root.remove(t)
 for d in ['flows','workflows','flexipages','lwc']:
  if (a.output/d).exists():shutil.rmtree(a.output/d)
 E.indent(root,space='    ');pkg.write(a.output/'package.xml',encoding='UTF-8',xml_declaration=True)
print(json.dumps({'package':str(a.output),'core':a.core,'version':'67.0'}))
