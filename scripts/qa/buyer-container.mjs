// Generate a GTM v2 import for the dedicated QA container only. No network, SDK,
// production settings, account credentials or deploy action in this script.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
export const qa = Object.freeze({
  accountId: '6203813319', containerId: '330192582', publicId: 'GTM-MLHWPVFS',
  measurement: 'G-7QMLBLG2LT', property: '571940804', stream: '16651530331',
  origin: 'https://127.0.0.1:3443',
});
export const names = [
  'article_view_ready', 'article_engagement', 'article_link_clicked',
  'cta_rendered', 'cta_visible', 'cta_clicked', 'resource_visible', 'resource_action',
  'map_visible', 'map_engaged', 'installation_selected', 'directory_ready',
  'directory_section_visible', 'form_ready', 'form_input_started', 'form_submit_attempted',
  'form_validation_failed', 'form_submission_failed', 'form_attempt_status',
  'va_loan_calculated', 'bah_calculator_used', 'moving_bonus_calculated', 'calculator_cta_clicked',
].map(name => 'vpcs_' + name);
export const responses = ['conversion_contact_agent','conversion_contact_lender'];
export const fields = [
  'source_page_path', 'measurement_version', 'destination_path', 'state_slug',
  'destination_state', 'partner_type', 'target_type', 'resource_type', 'surface',
  'action', 'outcome', 'failure_stage', 'cta_position', 'placement', 'installation_id',
  'content_revision', 'end_visible', 'new_tab', 'results_available', 'active_seconds', 'max_depth_percent',
];

export function container() {
  const root = { accountId: qa.accountId, containerId: qa.containerId };
  const parameter = (key, value, type = 'TEMPLATE') => ({type,key,value});
  const table = (key, pairs) => ({type:'LIST', key, list: pairs.map(([k,v])=>({
    type:'MAP',map:[parameter('parameter', k),parameter('parameterValue', v)],
  }))});
  const variable = [];
  const add = (name, type, params) => {
    variable.push({...root,name,variableId:String(100+variable.length),type,parameter:params});
    return '{{' + name + '}}';
  };
  const dl = (key, name = 'QA - ' + key, version = '1') => add(name,'v',[
    parameter('name',key), parameter('dataLayerVersion',version,'INTEGER'), parameter('setDefaultValue','false','BOOLEAN'),
  ]);
  const permit = dl('qa_permission');
  // Match the production draft without requiring unsafe-eval. The application
  // sends _clear on each buyer event to replace nested data layer state.
  const mapping = fields.map(key=>[key,dl('buyer.'+key,'QA buyer - '+key,'2')]);
  const filter = (type, left, right) => ({type,parameter:[parameter('arg0',left),parameter('arg1',right)]});
  const trigger = [];
  const tag = [];
  function rule(name, events, type, params, conditions = []) {
    const triggerId = String(20+trigger.length);
    trigger.push({...root,name,triggerId,type:'CUSTOM_EVENT',
      customEventFilter:[filter('MATCH_REGEX','{{_event}}','^(' + events.join('|') + ')$')],
      filter:[filter('MATCH_REGEX','{{Page URL}}','^https://127[.]0[.]0[.]1:3443/'),
        filter('EQUALS',permit,'granted'), ...conditions]});
    tag.push({...root,tagId:String(10+tag.length),name,type,parameter:params,
      firingTriggerId:[triggerId],tagFiringOption:'ONCE_PER_EVENT',
      consentSettings:{consentStatus:'NEEDED',consentType:{type:'LIST',list:[{type:'TEMPLATE',value:'analytics_storage'}]}}});
  }
  rule('QA - Configure Analytics',['vpcs_qa_start'],'googtag',[
    parameter('tagId',qa.measurement),
    table('configSettingsTable',[['send_page_view','false'],['allow_google_signals','false'],
      ['allow_ad_personalization_signals','false'],['cookie_expires','7776000'],
      ['page_location',qa.origin+'{{Page Path}}'],['page_referrer',qa.origin+'/']]),
  ]);
  const measure = (name,events,pairs,eventName='{{Event}}',conditions) => rule(name,events,'gaawe',[
    parameter('measurementIdOverride',qa.measurement),parameter('eventName',eventName),
    table('eventSettingsTable',[['page_location',qa.origin+'{{Page Path}}'],['debug_mode','true'],...pairs]),
  ],conditions);
  measure('QA - Committed page',['vpcs_qa_page'],[],'page_view');
  measure('QA - Buyer actions',names,mapping,'{{Event}}',[
    filter('EQUALS','{{QA buyer - measurement_version}}','2'),
  ]);
  const role = dl('partner_type'), state = dl('state');
  for(const response of responses) measure('QA - '+response,[response],[['partner_type',role],['state',state]]);
  const builtInVariable = [['EVENT','Event'],['PAGE_URL','Page URL'],['PAGE_PATH','Page Path']]
    .map(([type,name])=>({...root,type,name}));
  return {exportFormatVersion:2,containerVersion:{...root,containerVersionId:'0',
    container:{...root,name:'VeteranPCS Buyer QA',publicId:qa.publicId,usageContext:['WEB']},
    tag,trigger,variable,builtInVariable}};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(process.argv[2], JSON.stringify(container(),null,2)+'\n');
}
