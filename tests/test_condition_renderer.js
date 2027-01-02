const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname,'..','custom_components','zeitplan','www','zeitplan-card.js'),'utf8');

function extractMethod(name) {
  const start = source.indexOf('  '+name+'(');
  assert.notEqual(start,-1,'missing '+name);
  const open = source.indexOf('{',start);
  let depth=0, quote=null, escaped=false;
  for(let i=open;i<source.length;i++) {
    const ch=source[i];
    if(quote) {
      if(escaped) escaped=false;
      else if(ch==='\\') escaped=true;
      else if(ch===quote) quote=null;
      continue;
    }
    if(ch==="'"||ch==='"'||ch==='`') { quote=ch; continue; }
    if(ch==='{') depth++;
    else if(ch==='}'&&--depth===0) return source.slice(start,i+1);
  }
  throw new Error('Unclosed method '+name);
}
const methods=[extractMethod('conditionLabel'),extractMethod('conditionBadgesForAutomation')];
const translations={
 'condition.none':'Keine Bedingung','condition.advanced':'Erweiterte Bedingung',
 'condition.and':'Alle: {conditions}','condition.or':'Mindestens eine: {conditions}',
 'condition.binary_yes':'muss eingeschaltet sein','condition.binary_not':'muss ausgeschaltet sein',
 'badge.presence':'Anwesenheit','badge.binary':'Geräte & Sensoren',
 'badge.calendar':'Kalender','badge.vacation':'Urlaubsmodus','badge.season':'Saison'
};
const host={
 data:{season_days:[{id:'easter_monday',name:'Ostermontag'}]},
 stateName:id=>({'sensor.tasmota_energy_power_4':'Waschmaschine Leistung','sensor.tasmota_energy_power_5':'Trockner Leistung','input_boolean.waschmaschine_laeuft':'Waschmaschine läuft','input_boolean.trockner_laeuft':'Trockner läuft'}[id]||id||'Unbekannte Entität'),
 t:(key,values={})=>(translations[key]||key).replace(/\\{([^}]+)\\}/g,(_,name)=>values[name]??''),
 presenceConditionInfo:()=>null
};
Object.assign(host,new Function('return ({'+methods.join(',')+'});')());

const washer=host.conditionLabel([
 {condition:'numeric_state',entity_id:'sensor.tasmota_energy_power_4',below:1},
 {condition:'state',entity_id:'input_boolean.waschmaschine_laeuft',state:'on'}
]);
assert.match(washer,/Waschmaschine Leistung unter 1/);
assert.match(washer,/Waschmaschine läuft hat den Zustand on/);
const dryer=host.conditionLabel([
 {condition:'numeric_state',entity_id:'sensor.tasmota_energy_power_5',below:5},
 {condition:'state',entity_id:'input_boolean.trockner_laeuft',state:'on'}
]);
assert.match(dryer,/Trockner Leistung unter 5/);
assert.match(dryer,/Trockner läuft hat den Zustand on/);

const nested=host.conditionLabel({condition:'and',conditions:[
 {condition:'numeric_state',entity_id:'sensor.tasmota_energy_power_4',below:1},
 {condition:'state',entity_id:'input_boolean.waschmaschine_laeuft',state:'on'},
 {condition:'or',conditions:[
  {condition:'template',value_template:'{{ dauer > 0 and dauer <= 18000 }}'},
  {condition:'template',value_template:'{{ dauer == 0 }}'}
 ]}
]});
assert.match(nested,/Alle:/);
assert.match(nested,/Mindestens eine:/);
assert.match(nested,/dauer > 0 and dauer <= 18000/);
assert.match(host.conditionLabel({type:'binary',entity_id:'input_boolean.waschmaschine_laeuft',state:'off'}),/muss ausgeschaltet sein/);
assert.match(host.conditionLabel({type:'numeric_state',entity_id:'sensor.tasmota_energy_power_4',equal:0}),/gleich 0/);
assert.match(host.conditionLabel({type:'calendar',calendar_entity_id:'calendar.family',calendar_match:'title',calendar_title:'Urlaub',invert:true}),/Kein Termin „Urlaub“ im Kalender calendar.family/);
assert.match(host.conditionLabel({type:'season',season:{start_anchor:'fixed',start_date:'04-01',end_anchor:'easter_monday',end_offset_days:2}}),/01.04. bis Ostermontag \\+2 Tage/);
const badges=host.conditionBadgesForAutomation({conditions:{operator:'and',children:[
 {type:'calendar',calendar_entity_id:'calendar.family'},
 {type:'vacation',vacation_mode:'outside'},
 {type:'season',season:{start_anchor:'fixed',start_date:'04-01',end_anchor:'fixed',end_date:'10-01'}}
]}});
assert.match(badges,/📅/); assert.match(badges,/🧳/); assert.match(badges,/🌿/);
process.stdout.write('Waschmaschine-, Trockner- und Bedingungsbaum-Fixtures erfolgreich.\\n');
