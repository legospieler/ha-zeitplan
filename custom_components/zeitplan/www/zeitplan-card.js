/* Zeitplan Lovelace card – local Home Assistant websocket UI */
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DAYS = ['Mo','Di','Mi','Do','Fr','Sa','So'];
let uidCounter = 0;
const uid = () => {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  // Fallback for browsers such as older iOS Safari versions.
  const seed = Date.now().toString(16) + (++uidCounter).toString(16);
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const random = Math.floor(Math.random() * 16);
    const value = c === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  }).replace('xxxxxxxx', seed.slice(-8).padStart(8, '0'));
};
class ZeitplanCard extends HTMLElement {
  static getConfigElement() { return document.createElement('zeitplan-card-editor'); }
  static getStubConfig() { return {title:'Zeitsteuerung',default_area:''}; }
  setConfig(config) { this.config = config || {}; this._entityFilter = this.config.entity || '*'; this._loaded = false; }
  set hass(hass) { this._hass = hass; if (!this._loaded) { this._loaded = true; this.refresh(); } }
  getCardSize() { return 8; }
  async ws(message) { return this._hass.callWS(message); }
  async refresh() { try { this.data = await this.ws({type:'zeitplan/list'}); this.render(); } catch(e) { this.innerHTML = '<ha-card><div style="padding:16px">Zeitplan-Integration nicht erreichbar: '+esc(e.message)+'</div></ha-card>'; } }
  stateName(id) { return this._hass.states[id]?.attributes?.friendly_name || id; }
  entityCategory(id) {
    const domain=id.split('.')[0];
    if(domain==='light') return 'light';
    if(['switch','input_boolean'].includes(domain)) return 'switch';
    if(['cover'].includes(domain)) return 'cover';
    if(['climate'].includes(domain)) return 'climate';
    if(['fan'].includes(domain)) return 'fan';
    if(['sensor','binary_sensor'].includes(domain)) return 'sensor';
    if(['media_player'].includes(domain)) return 'media_player';
    return 'other';
  }
  entityOptions(selected='', category='*', advanced=false, areaId='*') {
    const predefined=this.data?.predefined_entities||[];
    return Object.keys(this._hass.states).filter(id=>{
      const domain=id.split('.')[0];
      if(['zone','sun','persistent_notification'].includes(domain)) return false;
      if(category!=='*' && this.entityCategory(id)!==category) return false;
      if(areaId!=='*' && (this.data?.entity_areas||{})[id]!==areaId) return false;
      return advanced || predefined.includes(id) || id===selected;
    }).sort().map(id=>'<option value="'+esc(id)+'" '+(id===selected?'selected':'')+'>'+esc(this.stateName(id))+' · '+esc(id)+'</option>').join('');
  }
  render() {
    const schedules=this.data?.schedules||[], hist=(this.data?.history||[]).slice(-12).reverse();
    const safety=this.data?.engine_safety||{};
    const entities=[...new Set(schedules.flatMap(s=>s.targets.map(t=>t.entity_id)))].sort();
    const selected=this._entityFilter||'*', status=this._statusFilter||'*';
    const filtered=schedules.filter(s=>(selected==='*'||s.targets.some(t=>t.entity_id===selected))&&(status==='*'||(status==='active'?s.enabled:!s.enabled)));
    const active=filtered.filter(s=>s.enabled).length;
    this.innerHTML='<ha-card header="'+esc(this.config.title||'Zeitsteuerung')+'">'+(safety.paused?'<div class="safety"><b>⚠ Sicherheitsmodus aktiv – Zeitplan-Engine angehalten</b><p>'+esc(safety.reason||'Unbekannter kritischer Fehler')+'</p><small>Seit: '+esc(safety.since||'unbekannt')+' · Fehler: '+esc(safety.last_error||'')+'</small><p><button id="safety-resume">Nach Prüfung wiederherstellen</button></p></div>':'')+'<div class="toolbar"><button id="add">＋ Zeitplan</button><button id="reload">↻ Aktualisieren</button></div><div class="filters"><label>Entität <select id="entity"><option value="*">Alle Entitäten</option>'+entities.map(id=>'<option value="'+esc(id)+'" '+(id===selected?'selected':'')+'>'+esc(this.stateName(id))+'</option>').join('')+'</select></label><label>Status <select id="status"><option value="*">Alle</option><option value="active" '+(status==='active'?'selected':'')+'>Aktiv</option><option value="inactive" '+(status==='inactive'?'selected':'')+'>Deaktiviert</option></select></label><button id="lock">'+(selected!=='*'?(this.data.entity_locks?.[selected]?'Entitätssperre aufheben':'Entität sperren'):'')+'</button></div><section class="section"><details><summary><b>'+ (selected==='*'?'Alle Zeitpläne':'Zeitpläne: '+esc(this.stateName(selected)))+'</b> · '+active+' aktiv / '+(filtered.length-active)+' deaktiviert</summary><div class="schedule-list">'+ (filtered.length?filtered.map(s=>this.scheduleHtml(s,selected)).join(''):'<p class="muted">Keine Zeitpläne vorhanden.</p>')+'</div></details></section><section class="section"><details><summary>Kommende Termine</summary>'+((this.data?.upcoming||[]).slice(0,40).map(e=>'<p>'+esc(new Date(e.at).toLocaleString())+' · '+esc(e.name)+' · '+e.targets.length+' Ziel(e)</p>').join('')||'Keine Termine')+'</details></section><section class="section"><details><summary>Ausführungsprotokoll</summary>'+hist.map(h=>'<p><b>'+esc(h.name)+'</b> · '+esc(h.status)+'<br><small>'+esc(new Date(h.at).toLocaleString())+' · '+esc(h.message)+'</small></p>').join('')+'</details></section><dialog id="dialog" class="dialog"></dialog><dialog id="entityPicker" class="dialog entity-picker-dialog"></dialog><style>:host{display:block;color:var(--primary-text-color)}button,select,input{font:inherit}.toolbar,.filters{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:12px 14px}.toolbar button,.filters button,.actions button,.dialog button{border:0;border-radius:18px;padding:8px 12px;background:var(--secondary-background-color);color:var(--primary-text-color);cursor:pointer}.filters label{display:flex;gap:6px;align-items:center}.filters select{max-width:230px}.section{border-top:1px solid var(--divider-color);padding:12px 14px}.safety{padding:14px;background:var(--warning-color, #8a5a00);color:var(--primary-text-color);border-bottom:1px solid var(--divider-color)}.safety p{margin:6px 0}.section h3{font-size:15px;margin:0 0 8px}.item{padding:10px 0;border-bottom:1px solid var(--divider-color)}.head,.target{display:flex;justify-content:space-between;gap:8px;align-items:center}.name{font-weight:600}.muted,small{color:var(--secondary-text-color);font-size:12px}.targets{display:grid;gap:5px;margin:8px 0}.target{font-size:13px}.actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.actions button{font-size:12px}.danger{color:var(--error-color)!important}.dialog{box-sizing:border-box;width:min(760px,calc(100vw - 24px));max-width:760px;max-height:90vh;margin:auto;padding:18px;border:1px solid var(--divider-color);border-radius:18px;background:var(--card-background-color);color:var(--primary-text-color);overflow:auto}.dialog::backdrop{background:rgba(0,0,0,.48)}.detail-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.detail-head h3{margin:0 0 5px}.detail-info{padding:10px 0}.detail-info p{line-height:1.45}.detail-actions{padding:10px 0;border-top:1px solid var(--divider-color)}.detail-delete{display:flex;gap:8px;flex-wrap:wrap;border-top:1px solid var(--divider-color);padding-top:12px;margin-top:8px}.detail-delete .danger{color:var(--error-color)!important}.dialog label{display:block;font-size:12px;margin:9px 0 4px;color:var(--secondary-text-color)}.dialog input,.dialog select{box-sizing:border-box;width:100%;padding:8px;border:1px solid var(--divider-color);border-radius:8px;background:var(--card-background-color);color:var(--primary-text-color)}.grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}.checks{display:flex;gap:8px;flex-wrap:wrap}.checks label{display:flex;align-items:center;gap:3px}.checks input{width:auto}.target-edit{border:1px solid var(--divider-color);padding:10px;border-radius:9px;margin:8px 0}.presence-settings{border-top:1px solid var(--divider-color);border-bottom:1px solid var(--divider-color);padding:10px 0;margin:12px 0}.editor-title{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.editor-title h3{margin:0}.editor-title .muted-note{margin:4px 0 0}.editor-section{padding:14px 0;border-bottom:1px solid var(--divider-color)}.editor-section h4{font-size:15px;margin:0 0 10px}.secondary-action{margin-top:8px}.repeat-presets{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.repeat-presets label{display:flex;align-items:center;gap:7px;padding:10px;border:1px solid var(--divider-color);border-radius:9px;color:var(--primary-text-color);font-size:13px}.repeat-presets input,.advanced-check input{width:auto}.repeat-presets input{accent-color:var(--primary-color)}#customDays{margin-top:10px}#customDays[hidden],#onceDateField[hidden],#recurringValidityFields[hidden],#presencePeople[hidden],#sunOffsetField[hidden],#fixedTimeField[hidden]{display:none}.entity-picker-dialog{width:min(520px,calc(100vw - 24px))}.target-edit .entity-pick{display:block;width:100%;text-align:left;border:1px solid var(--divider-color);border-radius:8px;padding:10px;background:var(--card-background-color)}.offset-control{display:flex;align-items:center;gap:10px}.offset-control input{max-width:110px}.offset-control span{font-size:12px;color:var(--secondary-text-color)}.advanced-settings{margin:12px 0;border:1px solid var(--divider-color);border-radius:10px;padding:10px}.advanced-settings>summary{cursor:pointer;font-weight:600}.advanced-content{padding-top:8px}.advanced-content>.grid{margin-top:12px}.advanced-content>label{margin-top:12px}.presence-settings{margin:10px 0}.advanced-check{display:flex!important;align-items:center;gap:7px}.editor-actions{position:sticky;bottom:-18px;background:var(--card-background-color);padding:12px 0 2px}.editor-actions #save{background:var(--primary-color);color:var(--text-primary-color,var(--text-light-primary-color,#fff));font-weight:600;padding:11px 18px}.editor-section .target-edit{background:var(--secondary-background-color)}.presence-settings summary{cursor:pointer;font-weight:600}.presence-settings .presence-person{display:flex;align-items:center;gap:7px;margin:7px 0;color:var(--primary-text-color);font-size:13px}.presence-settings .presence-person input{width:auto}.presence-settings .presence-person small{margin-left:auto}.target-edit button{float:right}.target-edit .value-area{clear:both}.muted-note{font-size:11px;color:var(--secondary-text-color)}.calendar-head,.calendar-nav,.calendar-views{display:flex;align-items:center;gap:6px}.calendar-head,.calendar-nav{justify-content:space-between}.calendar-nav{margin:10px 0}.calendar-nav strong{font-size:14px;text-align:center}.calendar-views button[aria-pressed=true]{background:var(--primary-color);color:white}.cal-event{display:block;width:100%;text-align:left;border-radius:8px!important;margin:4px 0;padding:7px 9px!important;background:var(--secondary-background-color)!important}.cal-event.presence-home{background:color-mix(in srgb,#2e9d55 22%,var(--card-background-color))!important;border-left:4px solid #2e9d55!important}.cal-event.presence-away{background:color-mix(in srgb,#d9822b 22%,var(--card-background-color))!important;border-left:4px solid #d9822b!important}.cal-event.presence-always{background:color-mix(in srgb,#3478c8 22%,var(--card-background-color))!important;border-left:4px solid #3478c8!important}.cal-event.disabled{background:color-mix(in srgb,#8a8f98 20%,var(--card-background-color))!important;border-left:4px solid #8a8f98!important}.cal-dots i.presence-home{background:#2e9d55!important}.cal-dots i.presence-away{background:#d9822b!important}.cal-dots i.presence-always{background:#3478c8!important}.cal-dots i.disabled{background:#8a8f98!important}.cal-status{display:inline-block;min-width:20px;font-weight:800;color:var(--primary-color)}.execution-row{padding:9px 0;border-bottom:1px solid var(--divider-color)}.execution-row b{display:block}.execution-row small{display:block;margin-top:3px;white-space:normal}.execution-status{color:var(--primary-color)}.cal-event small{display:block}.cal-event.disabled{opacity:.5}.cal-event.excluded{opacity:.55;text-decoration:line-through;border:1px dashed var(--secondary-text-color)!important}.cal-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:5px}.cal-week-day{min-width:0;border:1px solid var(--divider-color);border-radius:8px;padding:6px 4px;min-height:100px}.cal-week-day.today,.cal-month-day.today{border-color:var(--primary-color)}.cal-week-day>strong{display:block;text-align:center;font-size:12px}.cal-week-day .cal-event{font-size:11px;padding:5px!important}.cal-month{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:3px}.cal-month-label{text-align:center;color:var(--secondary-text-color);font-size:11px;padding:4px}.cal-month-day{min-height:54px;border:1px solid var(--divider-color);border-radius:6px;padding:4px;text-align:left!important;background:transparent!important;color:var(--primary-text-color)}.cal-month-day.outside{opacity:.35}.cal-dots{display:flex;gap:3px;margin-top:4px}.cal-dots i{width:5px;height:5px;border-radius:50%;background:var(--primary-color)}@media(max-width:600px){.cal-week{grid-template-columns:1fr}.cal-week-day{min-height:0}.cal-week-day>strong{text-align:left}.calendar-head{align-items:flex-start;flex-direction:column}.calendar-views{width:100%}.calendar-views button{flex:1}}@media(max-width:500px){.grid{grid-template-columns:1fr}}/* Modern editor visual refresh – presentation only */ .dialog{width:min(700px,calc(100vw - 20px));max-height:min(92vh,920px);padding:22px;border:1px solid var(--divider-color);border-radius:22px;box-shadow:0 18px 60px rgba(0,0,0,.24)} .dialog::backdrop{background:rgba(10,18,30,.58);backdrop-filter:blur(3px)} .editor-title{align-items:center;padding:2px 2px 18px;margin-bottom:4px;border-bottom:1px solid var(--divider-color)} .editor-title h3{font-size:21px;font-weight:700;letter-spacing:-.35px} .editor-title .muted-note{font-size:13px;margin-top:5px} .editor-title>button{width:36px;height:36px;padding:0;border-radius:50%;font-size:17px;background:var(--secondary-background-color)} .editor-section{margin:14px 0 0;padding:17px;border:1px solid var(--divider-color);border-radius:16px;background:var(--secondary-background-color)} .editor-section h4{display:flex;align-items:center;gap:10px;margin:0 0 15px;font-size:15px;font-weight:700;letter-spacing:.1px} .editor-section h4::first-letter{color:var(--primary-color)} .dialog label{display:block;margin:11px 0 6px;font-size:12px;font-weight:600;letter-spacing:.15px;color:var(--secondary-text-color)} .dialog input:not([type=checkbox]):not([type=radio]),.dialog select{min-height:42px;padding:9px 12px;border:1px solid var(--divider-color);border-radius:11px;background:var(--card-background-color);font-size:14px;transition:border-color .15s,box-shadow .15s} .dialog input:focus,.dialog select:focus{outline:none;border-color:var(--primary-color);box-shadow:0 0 0 2px color-mix(in srgb,var(--primary-color) 18%,transparent)} .grid{gap:12px} .offset-control{align-items:center} .offset-control input{max-width:125px} .target-edit{position:relative;margin:10px 0;padding:14px;border:1px solid var(--divider-color);border-radius:14px;background:var(--card-background-color)!important;box-shadow:0 2px 8px rgba(0,0,0,.035)} .target-edit .remove{float:right;margin:-3px -3px 4px 8px;padding:6px 10px;border-radius:9px;color:var(--error-color);background:color-mix(in srgb,var(--error-color) 9%,var(--card-background-color));font-size:12px} .target-edit .entity-pick{min-height:44px;padding:10px 12px;border-radius:11px;background:var(--card-background-color);border:1px solid var(--divider-color);font-size:14px;text-align:left} .target-edit .value-area{padding-top:2px} .secondary-action{display:flex;align-items:center;justify-content:center;width:100%;min-height:42px;margin-top:12px;padding:10px 14px!important;border:1px dashed var(--primary-color)!important;border-radius:12px!important;background:color-mix(in srgb,var(--primary-color) 6%,var(--card-background-color))!important;color:var(--primary-color)!important;font-weight:650} .repeat-presets{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px} .repeat-presets label{min-height:44px;margin:0;padding:10px 12px;border:1px solid var(--divider-color);border-radius:12px;background:var(--card-background-color);font-size:13px;font-weight:550;transition:border-color .15s,background .15s} .repeat-presets label:has(input:checked){border-color:var(--primary-color);background:color-mix(in srgb,var(--primary-color) 10%,var(--card-background-color));color:var(--primary-text-color)} .repeat-presets input{width:17px;height:17px;accent-color:var(--primary-color)} #onceDateField{margin-top:12px;padding:12px;border-radius:12px;background:var(--card-background-color)} #customDays{padding-top:4px} #customDays label{display:flex;align-items:center;justify-content:center;min-width:42px;min-height:38px;margin:3px;padding:7px 10px;border:1px solid var(--divider-color);border-radius:10px;background:var(--card-background-color);color:var(--primary-text-color)} #customDays input{accent-color:var(--primary-color)} .advanced-settings{margin:14px 0 0;padding:14px 16px;border:1px solid var(--divider-color);border-radius:15px;background:var(--secondary-background-color)} .advanced-settings>summary,.presence-settings summary{display:flex;align-items:center;min-height:28px;font-size:14px} .advanced-content{padding-top:12px} .presence-settings{padding:12px;border:1px solid var(--divider-color);border-radius:12px;background:var(--card-background-color)} .presence-settings .presence-person{padding:7px 0;border-bottom:1px solid var(--divider-color)} .editor-actions{bottom:-22px;display:flex;justify-content:flex-end;gap:9px;margin:14px -22px -22px;padding:14px 22px 18px;border-top:1px solid var(--divider-color);background:var(--card-background-color);box-shadow:0 -8px 18px rgba(0,0,0,.045)} .editor-actions #save{min-height:44px;padding:11px 22px;border-radius:12px;background:var(--primary-color);color:var(--text-primary-color,var(--text-light-primary-color,#fff));font-size:14px;font-weight:700;box-shadow:0 2px 8px color-mix(in srgb,var(--primary-color) 25%,transparent)} .entity-picker-dialog{width:min(520px,calc(100vw - 20px))} .entity-picker-dialog .editor-title{margin-bottom:14px} .entity-picker-dialog .advanced-check{display:flex;align-items:center;gap:9px;padding:10px 12px;border:1px solid var(--divider-color);border-radius:11px;background:var(--secondary-background-color);color:var(--primary-text-color)} .entity-picker-dialog .advanced-check input{width:17px;height:17px;accent-color:var(--primary-color)} .dialog button:focus-visible{outline:2px solid var(--primary-color);outline-offset:2px} @media(max-width:600px){.dialog{width:calc(100vw - 12px);max-height:94vh;padding:16px;border-radius:18px}.editor-section{padding:14px;border-radius:14px}.editor-actions{margin:14px -16px -16px;padding:12px 16px 14px}.repeat-presets{grid-template-columns:1fr 1fr}} @media(max-width:380px){.repeat-presets{grid-template-columns:1fr}.editor-title h3{font-size:19px}}</style></ha-card>';
    this._calendarDate=this._calendarDate||new Date();this._calendarView=this._calendarView||'week';
    this.querySelector('.filters').insertAdjacentHTML('afterend','<section class="section calendar"><div class="calendar-head"><h3>Kalender</h3><div class="calendar-views"><button data-view="day">Tag</button><button data-view="week">Woche</button><button data-view="month">Monat</button></div></div><div class="calendar-nav"><button id="cal-prev">‹</button><button id="cal-today">Heute</button><strong id="cal-title"></strong><button id="cal-next">›</button></div><div id="calendar-body"></div></section>');
    this.renderCalendar();

    this.querySelector('#reload').onclick=()=>this.refresh();
    const safetyResume=this.querySelector('#safety-resume');if(safetyResume)safetyResume.onclick=async()=>{if(confirm('Zeitplan-Engine wirklich wieder starten? Bitte vorher den protokollierten Fehler prüfen.')){try{await this.ws({type:'zeitplan/safety_resume'});await this.refresh();}catch(e){alert('Wiederherstellung fehlgeschlagen: '+e.message);}}};
    this.querySelector('#entity').onchange=e=>{this._entityFilter=e.target.value;this.render();};
    this.querySelector('#status').onchange=e=>{this._statusFilter=e.target.value;this.render();};
    const lock=this.querySelector('#lock');if(selected!=='*')lock.onclick=async()=>{await this.ws({type:'zeitplan/entity_global_toggle',entity_id:selected,enabled:!!this.data.entity_locks?.[selected]});await this.refresh();};
    this.querySelector('#add').onclick=()=>this.openEditor();
    filtered.forEach(s=>{const el=this.querySelector('[data-id="'+CSS.escape(s.id)+'"]');if(!el)return;
      el.querySelector('.toggle').onclick=async()=>{await this.ws({type:'zeitplan/toggle',schedule_id:s.id,enabled:!s.enabled});await this.refresh();};
      el.querySelector('.edit').onclick=()=>this.openEditor(s);
      el.querySelector('.copy').onclick=()=>{const c=JSON.parse(JSON.stringify(s));c.id=uid();c.name+=' (Kopie)';this.openEditor(c);};
      el.querySelector('.delete').onclick=async()=>{if(confirm('Zeitplan wirklich löschen?')){await this.ws({type:'zeitplan/delete',schedule_id:s.id});await this.refresh();}};
    });
  }
  calendarKey(date) { return date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0'); }
  calendarDate(key) { const parts=key.split('-').map(Number);return new Date(parts[0],parts[1]-1,parts[2]); }
  calendarTitle() { const d=this._calendarDate;if(this._calendarView==='month')return d.toLocaleDateString('de-DE',{month:'long',year:'numeric'});if(this._calendarView==='week'){const s=new Date(d);s.setDate(s.getDate()-((s.getDay()+6)%7));const e=new Date(s);e.setDate(e.getDate()+6);return s.toLocaleDateString('de-DE',{day:'2-digit',month:'short'})+' – '+e.toLocaleDateString('de-DE',{day:'2-digit',month:'short',year:'numeric'});}return d.toLocaleDateString('de-DE',{weekday:'long',day:'2-digit',month:'long',year:'numeric'}); }
  calendarEvents(date) { const key=this.calendarKey(date),filter=this._entityFilter||'*';return (this.data?.calendar_events||[]).filter(event=>this.calendarKey(new Date(event.at))===key&&(filter==='*'||event.targets?.some(target=>target.entity_id===filter))).sort((a,b)=>new Date(a.at)-new Date(b.at)); }
  executionStatus(event) { const logs=event.execution_log||[];if(!logs.length)return new Date(event.at)<new Date()?'?':'◷';const statuses=logs.map(item=>item.status);if(statuses.includes('error')&&statuses.includes('executed'))return '✓!';if(statuses.includes('error'))return '!';if(statuses.includes('executed'))return '✓';if(statuses.includes('skipped'))return '⊘';return '?'; }
  calendarConditionClass(event) { if(!event.enabled)return 'disabled';const types=new Set();const walk=node=>{if(!node||typeof node!=='object')return;if(node.type==='home'||node.type==='away')types.add(node.type);if(Array.isArray(node.children))node.children.forEach(walk);};walk(event.condition);if(types.has('home'))return 'presence-home';if(types.has('away'))return 'presence-away';return 'presence-always';}
  calendarEvent(event) { const sun=event.time_type==='sunrise'?'🌅 ':event.time_type==='sunset'?'🌇 ':'';const offset=event.time_type==='fixed'?'':' ('+(event.offset>0?'+':'')+event.offset+' min)';const status=this.executionStatus(event);const colorClass=this.calendarConditionClass(event);return '<button class="cal-event '+colorClass+(event.excluded?' excluded':'')+'" data-cal-event="'+esc(event.schedule_id)+'" data-cal-event-date="'+esc(this.calendarKey(new Date(event.at)))+'" data-cal-event-at="'+esc(event.at)+'"><b><span class="cal-status">'+status+'</span> '+sun+new Date(event.at).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'})+offset+' · '+esc(event.name)+'</b><small>'+esc((event.targets||[]).map(t=>this.stateName(t.entity_id)).join(', '))+(event.deleted?' · Serie gelöscht':event.excluded?' · Ausgenommen':'')+'</small></button>'; }
  renderCalendar() {
    const d=new Date(this._calendarDate),today=this.calendarKey(new Date()),view=this._calendarView,body=this.querySelector('#calendar-body');
    this.querySelector('#cal-title').textContent=this.calendarTitle();
    this.querySelectorAll('[data-view]').forEach(button=>{button.setAttribute('aria-pressed',String(button.dataset.view===view));button.onclick=()=>{this._calendarView=button.dataset.view;this.renderCalendar();};});
    this.querySelector('#cal-prev').onclick=()=>this.shiftCalendar(-1);this.querySelector('#cal-next').onclick=()=>this.shiftCalendar(1);this.querySelector('#cal-today').onclick=()=>{this._calendarDate=new Date();this.renderCalendar();};
    if(view==='day'){const events=this.calendarEvents(d);body.innerHTML=events.length?events.map(e=>this.calendarEvent(e)).join(''):'<p class="muted">Keine Zeitpläne an diesem Tag.</p>';}
    else if(view==='week'){const start=new Date(d);start.setDate(start.getDate()-((start.getDay()+6)%7));body.innerHTML='<div class="cal-week">'+Array.from({length:7},(_,i)=>{const day=new Date(start);day.setDate(start.getDate()+i);const key=this.calendarKey(day),events=this.calendarEvents(day);return '<div class="cal-week-day '+(key===today?'today':'')+'"><strong><button data-cal-date="'+key+'">'+DAYS[i]+' '+day.getDate()+'.</button></strong>'+(events.length?events.map(e=>this.calendarEvent(e)).join(''):'<span class="muted">–</span>')+'</div>';}).join('')+'</div>';}
    else {const first=new Date(d.getFullYear(),d.getMonth(),1),offset=(first.getDay()+6)%7,start=new Date(first);start.setDate(1-offset);const labels=DAYS.map(day=>'<div class="cal-month-label">'+day+'</div>').join('');const cells=Array.from({length:42},(_,i)=>{const day=new Date(start);day.setDate(start.getDate()+i);const key=this.calendarKey(day),events=this.calendarEvents(day);return '<button class="cal-month-day '+(day.getMonth()===d.getMonth()?'':'outside')+' '+(key===today?'today':'')+'" data-cal-date="'+key+'">'+day.getDate()+'<span class="cal-dots">'+events.slice(0,4).map(event=>'<i class="'+this.calendarConditionClass(event)+'"></i>').join('')+'</span></button>';}).join('');body.innerHTML='<div class="cal-month">'+labels+cells+'</div>';}
    body.querySelectorAll('[data-cal-date]').forEach(button=>button.onclick=()=>{this._calendarDate=this.calendarDate(button.dataset.calDate);this._calendarView='day';this.renderCalendar();});
    body.querySelectorAll('[data-cal-event]').forEach(button=>button.onclick=()=>{const event=(this.data?.calendar_events||[]).find(item=>item.schedule_id===button.dataset.calEvent&&item.at===button.dataset.calEventAt);if(!event)return;const past=new Date(event.at)<new Date();const s=(this.data?.schedules||[]).find(item=>item.id===event.schedule_id);if(past)this.openExecutionDetails(event,s);else if(s)this.openDetails(s,button.dataset.calEventDate,button.dataset.calEventAt);});
  }
  shiftCalendar(direction) { const d=new Date(this._calendarDate);if(this._calendarView==='month')d.setMonth(d.getMonth()+direction);else if(this._calendarView==='week')d.setDate(d.getDate()+7*direction);else d.setDate(d.getDate()+direction);this._calendarDate=d;this.renderCalendar(); }
  presenceEntities() {
    const all=this.data?.location_entities||[];
    const people=all.filter(item=>item.entity_id?.startsWith('person.'));
    const trackers=all.filter(item=>item.entity_id?.startsWith('device_tracker.'));
    const selected=people.length?people:(trackers.length?trackers:all);
    return selected.slice().sort((a,b)=>(a.name||a.entity_id).localeCompare(b.name||b.entity_id,'de'));
  }
  presenceConditionInfo(node) {
    if(!node) return {mode:'none',entityIds:[]};
    const leaves=node.operator==='or'||node.operator==='and'?(node.children||[]):[node];
    if(!leaves.length||!leaves.every(item=>item&&['home','away'].includes(item.type)&&typeof item.entity_id==='string'&&!item.operator)) return null;
    const types=new Set(leaves.map(item=>item.type));
    if(types.size!==1) return null;
    const type=leaves[0].type;
    if(leaves.length>1&&((type==='home'&&node.operator!=='or')||(type==='away'&&node.operator!=='and'))) return null;
    if(leaves.length===1&&node.operator) return null;
    return {mode:type==='home'?'any_home':'all_away',entityIds:[...new Set(leaves.map(item=>item.entity_id))]};
  }
  findCalendarCondition(node) {
    if(!node) return null;
    if(node.type==='calendar') return node;
    if(node.operator==='and'||node.operator==='or') {
      for(const child of node.children||[]) { const found=this.findCalendarCondition(child); if(found)return found; }
    }
    return null;
  }
  removeCalendarCondition(node) {
    if(!node) return null;
    if(node.type==='calendar') return null;
    if(node.operator==='and'||node.operator==='or') {
      const children=(node.children||[]).map(child=>this.removeCalendarCondition(child)).filter(Boolean);
      if(!children.length)return null;
      if(children.length===1)return children[0];
      return {...node,children};
    }
    return node;
  }
  conditionLabel(node) {
    if(!node) return 'Keine Anwesenheitsbedingung';
    const info=this.presenceConditionInfo(node);
    if(info) {
      const names=info.entityIds.map(id=>this.stateName(id)).join(', ');
      return (info.mode==='any_home'?'Mindestens eine Person ist zu Hause: ':'Alle ausgewählten Personen sind abwesend: ')+names;
    }
    if(node.operator==='and'||node.operator==='or') return (node.operator==='and'?'Alle folgenden Bedingungen müssen erfüllt sein: ':'Mindestens eine der folgenden Bedingungen muss erfüllt sein: ')+(node.children||[]).map(child=>this.conditionLabel(child)).join('; ');
    if(node.type==='home'||node.type==='away') return this.stateName(node.entity_id)+' '+(node.type==='home'?'ist zu Hause':'ist abwesend');
    if(node.type==='zone') return this.stateName(node.entity_id)+' befindet sich in '+this.stateName(node.zone_entity_id);
    if(node.type==='state') return this.stateName(node.entity_id)+' hat den Zustand '+node.state;
    if(node.type==='calendar') return (node.invert?'Kein ':'')+(node.calendar_match==='title'?'Termin „'+node.calendar_title+'“':'Termin')+' im Kalender '+this.stateName(node.calendar_entity_id)+' (zum Ausführungszeitpunkt)';
    return 'Erweiterte Bedingung vorhanden';
  }
  scheduleHtml(s,filter='*') {
    const targets=s.targets.filter(t=>filter==='*'||t.entity_id===filter);
    return '<section class="item" data-id="'+esc(s.id)+'"><div class="head"><span class="name">'+esc(s.name)+'</span><span class="muted">'+(s.enabled?'● Aktiv':'○ Deaktiviert')+'</span></div><div class="muted">'+esc(s.time_type==='fixed'?s.time:(s.time_type==='sunset'?'Sonnenuntergang':'Sonnenaufgang')+' '+(s.offset>=0?'+':'')+s.offset+' min')+' · '+DAYS.filter((d,i)=>s.weekdays.includes(i)).join(', ')+' · alle '+s.interval_weeks+' Woche(n) · ab '+esc(s.start_date)+'</div><div class="targets">'+targets.map(t=>'<div class="target"><span>'+esc(this.stateName(t.entity_id))+'</span><b>'+esc(t.value_label||t.service)+'</b></div>').join('')+'</div><div class="muted-note">'+(s.targets.length>1?'Gemeinsamer Zeitplan · '+s.targets.length+' Entitäten':'Einzelne Zielentität')+'</div><div class="actions"><button class="toggle">'+(s.enabled?'Deaktivieren':'Aktivieren')+'</button><button class="edit">Bearbeiten</button><button class="copy">Kopieren</button><button class="delete danger">Löschen</button></div></section>';
  }
  openExecutionDetails(event, schedule) {
    const d=this.querySelector('#dialog');
    const date=this.calendarDate(this.calendarKey(new Date(event.at)));
    const dateLabel=date.toLocaleDateString('de-DE',{weekday:'long',day:'2-digit',month:'long',year:'numeric'});
    const status=this.executionStatus(event);
    const statusLabel=status==='✓'?'Ausgeführt':status==='⊘'?'Übersprungen':status==='!'?'Fehler':status==='✓!'?'Teilweise ausgeführt':'Nicht protokolliert';
    const logs=event.execution_log||[];
    const rows=logs.map(item=>{const icon=item.status==='executed'?'✓':item.status==='error'?'!':'⊘';const label=item.status==='executed'?'Erfolgreich':item.status==='error'?'Fehler':'Übersprungen';return '<div class="execution-row"><b>'+icon+' '+label+'</b><small>'+esc(item.message||'Keine Details')+'</small></div>';}).join('');
    const executedAt=logs.length?logs.map(item=>new Date(item.at).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',second:'2-digit'})).filter((v,i,a)=>a.indexOf(v)===i).join(', '):'';
    d.innerHTML='<div class="detail-head"><div><h3>'+esc(event.name)+'</h3><span class="muted">'+(event.deleted?'Serie gelöscht':'Ausführungsprotokoll')+'</span></div><button id="detail-close" aria-label="Schließen">✕</button></div><div class="detail-info"><p><b>Vergangener Termin</b><br>'+esc(dateLabel)+' · '+esc(new Date(event.at).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'}))+'</p><p><b>Ausführungsstatus</b><br><strong class="execution-status">'+status+' '+statusLabel+'</strong></p>'+(executedAt?'<p><b>Protokollzeitpunkt</b><br>'+esc(executedAt)+'</p>':'')+'<b>Ergebnisse</b>'+(rows||'<p class="muted">Für diesen Termin liegt kein Ausführungsnachweis im Protokoll vor.</p>')+'</div><div class="actions detail-actions">'+(schedule?'<button id="detail-open-schedule">Zeitplanübersicht öffnen</button>':'<span class="muted">Die zugehörige Zeitplanserie wurde gelöscht.</span>')+'</div>';
    if(!d.open)d.showModal();
    d.querySelector('#detail-close').onclick=()=>d.close();
    const open=schedule?d.querySelector('#detail-open-schedule'):null;
    if(open)open.onclick=()=>{d.close();this.openDetails(schedule,this.calendarKey(new Date(event.at)),event.at);};
  }
  openDetails(schedule, occurrenceDate, occurrenceAt=null) {
    const d=this.querySelector('#dialog');
    const date=this.calendarDate(occurrenceDate);
    const excluded=(schedule.excluded_dates||[]).includes(occurrenceDate);
    const occurrenceTime=occurrenceAt?new Date(occurrenceAt).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'}):'';
    const sun=schedule.time_type==='sunrise'?'🌅 ':schedule.time_type==='sunset'?'🌇 ':'';
    const dateLabel=date.toLocaleDateString('de-DE',{weekday:'long',day:'2-digit',month:'long',year:'numeric'});
    const offset=schedule.time_type==='fixed'?'':' ('+(schedule.offset>0?'+':'')+schedule.offset+' min)';
    const timeLabel=schedule.time_type==='fixed'?schedule.time:sun+(occurrenceTime||(schedule.time_type==='sunrise'?'Sonnenaufgang':'Sonnenuntergang'))+offset;
    const weekdays=DAYS.filter((day,index)=>schedule.weekdays.includes(index)).join(', ');
    const targets=schedule.targets.map(target=>'<div class="target"><span>'+esc(this.stateName(target.entity_id))+'</span><b>'+esc(target.value_label||target.service)+'</b></div>').join('');
    const condition='<p><b>Anwesenheit / Bedingungen:</b> '+esc(this.conditionLabel(schedule.condition))+'</p>';
    d.innerHTML='<div class="detail-head"><div><h3>'+esc(schedule.name)+'</h3><span class="muted">'+(schedule.enabled?'● Aktiv':'○ Deaktiviert')+'</span></div><button id="detail-close" aria-label="Schließen">✕</button></div><div class="detail-info"><p><b>Dieser Termin</b><br>'+esc(dateLabel)+' · '+esc(timeLabel)+(excluded?' · <b>Ausgenommen</b>':'')+'</p><p><b>Wiederholung</b><br>'+esc(weekdays)+' · alle '+schedule.interval_weeks+' Woche(n)</p><p><b>Gültigkeit</b><br>Ab '+esc(schedule.start_date)+(schedule.end_date?' bis '+esc(schedule.end_date):' · ohne Enddatum')+'</p><b>Zielaktionen</b><div class="targets">'+targets+'</div>'+condition+'</div><div class="actions detail-actions"><button id="detail-toggle">'+(schedule.enabled?'Deaktivieren':'Aktivieren')+'</button><button id="detail-copy">Kopieren</button><button id="detail-edit">Bearbeiten</button></div><div class="detail-delete">'+(excluded?'<button id="detail-restore-day">Diesen Tag wieder aufnehmen</button>':'<button id="detail-delete-day" class="danger">Diesen Tag löschen</button>')+'<button id="detail-delete-series" class="danger">Ganze Serie löschen</button></div><p class="muted-note">'+(excluded?'Dieser Termin ist ausgenommen. Du kannst ihn wieder in die Serie aufnehmen.':'„Diesen Tag löschen“ lässt alle anderen Wiederholungen unverändert.')+'</p>';
    if(!d.open)d.showModal();
    d.querySelector('#detail-close').onclick=()=>d.close();
    d.querySelector('#detail-toggle').onclick=async()=>{try{await this.ws({type:'zeitplan/toggle',schedule_id:schedule.id,enabled:!schedule.enabled});d.close();await this.refresh();}catch(e){alert('Statusänderung fehlgeschlagen: '+e.message);}};
    d.querySelector('#detail-copy').onclick=()=>{const copy=JSON.parse(JSON.stringify(schedule));copy.id=uid();copy.name+=' (Kopie)';d.close();this.openEditor(copy);};
    d.querySelector('#detail-edit').onclick=()=>{d.close();this.openEditor(schedule);};
    const deleteDay=d.querySelector('#detail-delete-day');if(deleteDay)deleteDay.onclick=async()=>{if(!confirm('Nur den Termin am '+dateLabel+' aus dieser Serie entfernen? Alle anderen Termine bleiben bestehen.'))return;try{await this.ws({type:'zeitplan/exclude_occurrence',schedule_id:schedule.id,date:occurrenceDate});d.close();await this.refresh();}catch(e){alert('Einzeltermin konnte nicht entfernt werden: '+e.message);}};
    const restoreDay=d.querySelector('#detail-restore-day');if(restoreDay)restoreDay.onclick=async()=>{try{await this.ws({type:'zeitplan/include_occurrence',schedule_id:schedule.id,date:occurrenceDate});d.close();await this.refresh();}catch(e){alert('Termin konnte nicht wieder aufgenommen werden: '+e.message);}};
    d.querySelector('#detail-delete-series').onclick=async()=>{if(!confirm('Die gesamte Zeitplan-Serie „'+schedule.name+'“ einschließlich aller zukünftigen Termine löschen?'))return;try{await this.ws({type:'zeitplan/delete',schedule_id:schedule.id});d.close();await this.refresh();}catch(e){alert('Zeitplan konnte nicht gelöscht werden: '+e.message);}};
  }
  openEditor(existing) {
    const defaultEntity=this.config.entity||'', domain=defaultEntity.split('.')[0];
    const defaultService=({cover:'cover.set_cover_position',light:'light.turn_on',climate:'climate.set_temperature',switch:'switch.turn_on',fan:'fan.set_percentage',number:'number.set_value',input_number:'input_number.set_value'}[domain]||'homeassistant.turn_on');
    const s=existing?JSON.parse(JSON.stringify(existing)):{id:uid(),name:defaultEntity?this.stateName(defaultEntity):'',enabled:true,targets:defaultEntity?[{entity_id:defaultEntity,service:defaultService,service_data:{},value_label:defaultService}]:[],time_type:'fixed',time:'07:00',offset:0,interval_weeks:1,weekdays:[0,1,2,3,4],start_date:new Date().toLocaleDateString('en-CA'),end_date:null,entity_enabled:{},condition:null};
    this._editorFilter='*';this._editorAdvanced=false;
    const d=this.querySelector('#dialog');
    const days=s.weekdays||[0,1,2,3,4];
    const preset=s.repeat_type==='once'?'once':(days.length===7?'daily':(days.join(',')==='0,1,2,3,4'?'workdays':(days.join(',')==='5,6'?'weekend':'custom')));
    d.innerHTML='<div class="editor-title"><div><h3>'+(existing?'Zeitplan bearbeiten':'Neuen Zeitplan erstellen')+'</h3><p class="muted-note">In wenigen Schritten eingerichtet</p></div><button id="cancel" type="button" aria-label="Schließen">✕</button></div>'+
      '<section class="editor-section"><h4>1. Wann?</h4><div class="grid"><div><label>Auslöser</label><select id="type"><option value="fixed">Zu einer Uhrzeit</option><option value="sunrise">Bei Sonnenaufgang</option><option value="sunset">Bei Sonnenuntergang</option></select></div><div id="fixedTimeField"><label>Uhrzeit</label><input id="time" type="time" value="'+esc(s.time)+'"></div></div><div id="sunOffsetField"><label>Wie viel früher oder später?</label><div class="offset-control"><input id="offset" type="number" min="-120" max="120" step="5" value="'+(s.offset||0)+'"><span>Minuten (−120 bis +120)</span></div></div></section>'+
      '<section class="editor-section"><h4>2. Was soll passieren?</h4><div id="targets">'+s.targets.map(t=>this.targetEditor(t)).join('')+'</div><button id="addTarget" type="button" class="secondary-action">＋ Aktion hinzufügen</button></section>'+
      '<section class="editor-section"><h4>3. Wie oft?</h4><div class="repeat-presets"><label><input type="radio" name="repeat" value="once" '+(preset==='once'?'checked':'')+'> Einmalig</label><label><input type="radio" name="repeat" value="daily" '+(preset==='daily'?'checked':'')+'> Jeden Tag</label><label><input type="radio" name="repeat" value="workdays" '+(preset==='workdays'?'checked':'')+'> Werktags</label><label><input type="radio" name="repeat" value="weekend" '+(preset==='weekend'?'checked':'')+'> Wochenende</label><label><input type="radio" name="repeat" value="custom" '+(preset==='custom'?'checked':'')+'> Individuell</label></div><div id="onceDateField"><label>Ausführen am</label><input id="onceDate" type="date" value="'+esc(s.start_date)+'"></div><div id="customDays" class="checks">'+DAYS.map((x,i)=>'<label><input type="checkbox" data-day="'+i+'" '+(days.includes(i)?'checked':'')+'>'+x+'</label>').join('')+'</div></section>'+
       '<section class="editor-section"><h4>3. Wie oft?</h4><div class="repeat-presets"><label><input type="radio" name="repeat" value="once" '+(preset==='once'?'checked':'')+'> Einmalig</label><label><input type="radio" name="repeat" value="daily" '+(preset==='daily'?'checked':'')+'> Jeden Tag</label><label><input type="radio" name="repeat" value="workdays" '+(preset==='workdays'?'checked':'')+'> Werktags</label><label><input type="radio" name="repeat" value="weekend" '+(preset==='weekend'?'checked':'')+'> Wochenende</label><label><input type="radio" name="repeat" value="custom" '+(preset==='custom'?'checked':'')+'> Individuell</label></div><div id="onceDateField"><label>Ausführen am</label><input id="onceDate" type="date" value="'+esc(s.start_date)+'"></div><div id="customDays" class="checks">'+DAYS.map((x,i)=>'<label><input type="checkbox" data-day="'+i+'" '+(days.includes(i)?'checked':'')+'>'+x+'</label>').join('')+'</div><div id="recurringValidityFields" class="grid"><div><label>Gültig ab</label><input id="start" type="date" value="'+esc(s.start_date)+'"></div><div><label>Endet am (optional)</label><input id="end" type="date" value="'+esc(s.end_date||'')+'"></div></div><label>Wiederholungsabstand</label><select id="interval"><option value="1">Jede Woche</option><option value="2">Alle 2 Wochen</option><option value="3">Alle 3 Wochen</option><option value="4">Alle 4 Wochen</option></select></section>'+
       '<section class="editor-section"><h4>4. Anwesenheit</h4><label class="advanced-check"><input id="presenceEnabled" type="checkbox"> Anwesenheitsbedingung berücksichtigen</label><div id="presenceFields"><p class="muted-note">Wird zum Ausführungszeitpunkt geprüft. Ist die Bedingung nicht erfüllt oder der Standort unbekannt, wird die Aktion übersprungen.</p><label>Ausführen, wenn</label><select id="presenceMode"><option value="none">Unabhängig von der Anwesenheit</option><option value="any_home">Mindestens eine Person zu Hause ist</option><option value="all_away">Alle ausgewählten Personen abwesend sind</option>'+(this.presenceConditionInfo(s.condition)?'':'<option value="custom">Vorhandene erweiterte Bedingung beibehalten</option>')+'</select><div id="presencePeople"><label>Welche Personen?</label>'+(this.presenceEntities().length?this.presenceEntities().map(item=>'<label class="presence-person"><input type="checkbox" data-presence-entity="'+esc(item.entity_id)+'"> '+esc(item.name||item.entity_id)+'</label>').join(''):'<p class="muted-note">Keine Personen oder Standortgeräte gefunden. Lege in Home Assistant eine Person-Entität oder einen Geräte-Tracker an.</p>')+'</div><p id="presenceCustomNote" class="muted-note" hidden>Die vorhandene erweiterte Bedingung bleibt unverändert erhalten.</p></div></section>'+
       '<section class="editor-section calendar-settings"><h4>5. Kalender</h4><label class="advanced-check"><input id="calendarEnabled" type="checkbox"> Kalenderbedingung berücksichtigen</label><div id="calendarFields"><label>Kalender</label><select id="calendarEntity"><option value="">Kalender auswählen</option>'+((this.data?.calendar_entities||[]).map(item=>'<option value="'+esc(item.entity_id)+'">'+esc(item.name||item.entity_id)+'</option>').join(''))+'</select><label>Terminprüfung</label><select id="calendarMatch"><option value="any">Beliebiger Termin</option><option value="title">Bestimmter Termin (Titel enthält)</option></select><input id="calendarTitle" type="text" placeholder="Suchtext im Termintitel"><label class="advanced-check"><input id="calendarInvert" type="checkbox"> Umkehren (Termin darf nicht vorhanden sein)</label><p class="muted-note">Prüfung zum Ausführungszeitpunkt. Ganztägige Termine gelten von 00:00 bis 24:00 Uhr. Bei nicht erreichbarem Kalender wird die Aktion übersprungen.</p></div></section>'+
       '<section class="editor-section season-settings"><h4>6. Saison / Zeitraum</h4><label class="advanced-check"><input id="seasonEnabled" type="checkbox"> Saisonbedingung berücksichtigen</label><div id="seasonFields"><label>Beginn</label><select id="seasonStartAnchor"><option value="first_advent">1. Advent</option><option value="good_friday">Karfreitag</option><option value="easter_sunday">Ostersonntag</option><option value="easter_monday">Ostermontag</option><option value="ascension_day">Christi Himmelfahrt</option><option value="pentecost_sunday">Pfingstsonntag</option><option value="pentecost_monday">Pfingstmontag</option><option value="corpus_christi">Fronleichnam</option><option value="penitence_day">Buß- und Bettag</option><option value="christmas_eve">Heiligabend (24.12.)</option><option value="new_year">Neujahr (01.01.)</option><option value="epiphany">Heilige Drei Könige (06.01.)</option><option value="fixed">Festes Datum (jährlich)</option></select><input id="seasonStartDate" type="text" placeholder="MM-TT, z. B. 12-01"><label id="seasonStartOffsetLabel">Offset Beginn (Tage)</label><input id="seasonStartOffset" type="number" min="-366" max="366" step="1" value="0"><label>Ende</label><select id="seasonEndAnchor"><option value="first_advent">1. Advent</option><option value="good_friday">Karfreitag</option><option value="easter_sunday">Ostersonntag</option><option value="easter_monday">Ostermontag</option><option value="ascension_day">Christi Himmelfahrt</option><option value="pentecost_sunday">Pfingstsonntag</option><option value="pentecost_monday">Pfingstmontag</option><option value="corpus_christi">Fronleichnam</option><option value="penitence_day">Buß- und Bettag</option><option value="christmas_eve">Heiligabend (24.12.)</option><option value="new_year">Neujahr (01.01.)</option><option value="epiphany">Heilige Drei Könige (06.01.)</option><option value="fixed">Festes Datum (jährlich)</option></select><input id="seasonEndDate" type="text" placeholder="MM-TT, z. B. 01-06"><label id="seasonEndOffsetLabel">Offset Ende (Tage)</label><input id="seasonEndOffset" type="number" min="-366" max="366" step="1" value="0"><label class="advanced-check"><input id="seasonInvert" type="checkbox"> Umkehren (außerhalb des Zeitraums ausführen)</label><p class="muted-note">Jährlich wiederkehrend, auch über den Jahreswechsel. Bewegliche Feiertage werden automatisch berechnet.</p></div></section>'+
       '<section class="editor-section"><h4>7. Bezeichnung</h4><label>Name des Zeitplans (optional)</label><input id="name" value="'+esc(s.name)+'"></section>'+
       '<div class="actions editor-actions"><button id="save" type="button">Zeitplan speichern</button></div>'
    d.querySelector('#type').value=s.time_type;
    d.querySelector('#interval').value=String(s.interval_weeks||1);
    const updateTimeFields=()=>{const fixed=d.querySelector('#type').value==='fixed';d.querySelector('#fixedTimeField').hidden=!fixed;d.querySelector('#sunOffsetField').hidden=fixed;};
    d.querySelector('#type').onchange=updateTimeFields;updateTimeFields();
    const updateRepeat=()=>{const value=d.querySelector('[name="repeat"]:checked')?.value||'workdays';d.querySelector('#customDays').hidden=value!=='custom';d.querySelector('#onceDateField').hidden=value!=='once';d.querySelector('#recurringValidityFields').hidden=value==='once';};
    d.querySelectorAll('[name="repeat"]').forEach(input=>input.onchange=updateRepeat);updateRepeat();
    const existingCalendar=this.findCalendarCondition(s.condition);
    const baseCondition=this.removeCalendarCondition(s.condition);
    const season=s.season||null;
    const seasonEnabled=d.querySelector('#seasonEnabled');
    seasonEnabled.checked=!!season;
    if(season) {
      d.querySelector('#seasonStartAnchor').value=season.start_anchor||'first_advent';
      d.querySelector('#seasonStartDate').value=season.start_date||'';
      d.querySelector('#seasonStartOffset').value=season.start_offset_days??0;
      d.querySelector('#seasonEndAnchor').value=season.end_anchor||'epiphany';
      d.querySelector('#seasonEndDate').value=season.end_date||'';
      d.querySelector('#seasonEndOffset').value=season.end_offset_days??0;
      d.querySelector('#seasonInvert').checked=!!season.invert;
    }
    const updateSeasonFields=()=>{
      d.querySelector('#seasonFields').hidden=!seasonEnabled.checked;
      d.querySelector('#seasonStartDate').hidden=d.querySelector('#seasonStartAnchor').value!=='fixed';
      d.querySelector('#seasonEndDate').hidden=d.querySelector('#seasonEndAnchor').value!=='fixed';
      d.querySelector('#seasonStartOffsetLabel').hidden=d.querySelector('#seasonStartAnchor').value==='fixed';
      d.querySelector('#seasonStartOffset').hidden=d.querySelector('#seasonStartAnchor').value==='fixed';
      d.querySelector('#seasonEndOffsetLabel').hidden=d.querySelector('#seasonEndAnchor').value==='fixed';
      d.querySelector('#seasonEndOffset').hidden=d.querySelector('#seasonEndAnchor').value==='fixed';
    };
    seasonEnabled.onchange=updateSeasonFields;
    d.querySelector('#seasonStartAnchor').onchange=updateSeasonFields;
    d.querySelector('#seasonEndAnchor').onchange=updateSeasonFields;
    updateSeasonFields();
    if(baseCondition && !this.presenceConditionInfo(baseCondition)) d.querySelector('#presenceCustomNote').hidden=false;
    const calendarEntity=d.querySelector('#calendarEntity');
    const calendarEnabled=d.querySelector('#calendarEnabled');
    calendarEnabled.checked=!!existingCalendar;
    if(existingCalendar) {
      calendarEntity.value=existingCalendar.calendar_entity_id||'';
      d.querySelector('#calendarMatch').value=existingCalendar.calendar_match||'any';
      d.querySelector('#calendarTitle').value=existingCalendar.calendar_title||'';
      d.querySelector('#calendarInvert').checked=!!existingCalendar.invert;
    }
    const updateCalendarFields=()=>{d.querySelector('#calendarFields').hidden=!calendarEnabled.checked;d.querySelector('#calendarTitle').hidden=d.querySelector('#calendarMatch').value!=='title';};
    calendarEnabled.onchange=updateCalendarFields;
    d.querySelector('#calendarMatch').onchange=updateCalendarFields;updateCalendarFields();
    const existingPresence=this.presenceConditionInfo(baseCondition);
    const presenceMode=d.querySelector('#presenceMode');
    const presenceEnabled=d.querySelector('#presenceEnabled');
    presenceEnabled.checked=!!baseCondition;
    const updatePresenceEnabled=()=>{d.querySelector('#presenceFields').hidden=!presenceEnabled.checked;};
    presenceEnabled.onchange=updatePresenceEnabled;
    updatePresenceEnabled();
    presenceMode.value=existingPresence?.mode||(baseCondition?'custom':'none');
    const selectedPresenceIds=existingPresence?.entityIds||[];
    d.querySelectorAll('[data-presence-entity]').forEach(input=>{input.checked=selectedPresenceIds.includes(input.dataset.presenceEntity);});
    const updatePresenceFields=()=>{const mode=presenceMode.value;d.querySelector('#presencePeople').hidden=!['any_home','all_away'].includes(mode);d.querySelector('#presenceCustomNote').hidden=mode!=='custom';};
    presenceMode.onchange=updatePresenceFields;updatePresenceFields();
    d.querySelector('#addTarget').onclick=()=>{d.querySelector('#targets').insertAdjacentHTML('beforeend',this.targetEditor({entity_id:'',service:'homeassistant.turn_on',service_data:{}}));this.bindTargets();const row=d.querySelector('#targets .target-edit:last-child');if(row)this.openEntityPicker(row);};
    this.bindTargets();
    const nameInput=d.querySelector('#name');
    let nameManuallyEdited=!!existing;
    nameInput.oninput=()=>{nameManuallyEdited=true;};
    d.querySelectorAll('.target-edit .entity').forEach(entity=>entity.addEventListener('change',()=>{
      if(nameManuallyEdited)return;
      const first=d.querySelector('#targets .target-edit .entity');
      if(first?.value)nameInput.value=this.stateName(first.value);
    }));
    d.querySelector('#cancel').onclick=()=>d.close();
    d.querySelector('#save').onclick=async()=>{try{
      const targets=[...d.querySelectorAll('.target-edit')].map(row=>{
        const entity_id=row.querySelector('.entity').value;
        const service=row.querySelector('.service').value;
        const action=this.targetActions(entity_id).find(item=>item.service===service);
        if(!action) return null;
        const field=action.field;let service_data={};let value_label=action.label;
        if(field){const control=row.querySelector('.value');let value=control?.value;if(field.type==='number')value=Number(value);if(['number','select','text'].includes(field.type)){service_data[field.key]=value;value_label=field.label+': '+value;}}
        return {entity_id,service,service_data,value_label};
      }).filter(x=>x&&x.entity_id);
      if(!targets.length) throw new Error('Bitte wähle mindestens eine Zielentität und Aktion aus.');
      const presenceMode=d.querySelector('#presenceEnabled').checked?d.querySelector('#presenceMode').value:'none';
      let condition=this.removeCalendarCondition(s.condition);
      if(presenceMode==='none') condition=null;
      else if(presenceMode==='any_home'||presenceMode==='all_away'){
        const entityIds=[...d.querySelectorAll('[data-presence-entity]:checked')].map(input=>input.dataset.presenceEntity);
        if(!entityIds.length) throw new Error('Bitte mindestens eine Person auswählen.');
        const type=presenceMode==='any_home'?'home':'away',leaves=entityIds.map(entity_id=>({type,entity_id}));
        condition=leaves.length===1?leaves[0]:{operator:presenceMode==='any_home'?'or':'and',children:leaves};
      } else if(presenceMode==='custom'&&!condition) throw new Error('Es ist keine vorhandene erweiterte Bedingung vorhanden.');
      const calendarEntityId=d.querySelector('#calendarEnabled').checked?d.querySelector('#calendarEntity').value:'';
      if(d.querySelector('#calendarEnabled').checked&&!calendarEntityId) throw new Error('Bitte einen Kalender auswählen.');
      if(calendarEntityId) {
        const match=d.querySelector('#calendarMatch').value;
        const title=d.querySelector('#calendarTitle').value.trim();
        if(match==='title'&&!title) throw new Error('Bitte gib einen Suchtext für den Kalendertermin ein.');
        const calendarCondition={type:'calendar',calendar_entity_id:calendarEntityId,calendar_match:match,calendar_title:title,invert:d.querySelector('#calendarInvert').checked};
        condition=condition?{operator:'and',children:[condition,calendarCondition]}:calendarCondition;
      }
      const repeat=d.querySelector('[name="repeat"]:checked')?.value||'workdays';
      const weekdays=repeat==='once'?[]:repeat==='daily'?[0,1,2,3,4,5,6]:repeat==='workdays'?[0,1,2,3,4]:repeat==='weekend'?[5,6]:[...d.querySelectorAll('[data-day]:checked')].map(x=>Number(x.dataset.day));
      if(repeat!=='once'&&!weekdays.length) throw new Error('Bitte wähle mindestens einen Wochentag aus.');
      const startDate=repeat==='once'?d.querySelector('#onceDate').value:d.querySelector('#start').value;
      if(!startDate) throw new Error('Bitte wähle ein Ausführungsdatum.');
      let season=null;
      if(d.querySelector('#seasonEnabled').checked) {
        const startAnchor=d.querySelector('#seasonStartAnchor').value;
        const endAnchor=d.querySelector('#seasonEndAnchor').value;
        const startDateValue=d.querySelector('#seasonStartDate').value.trim();
        const endDateValue=d.querySelector('#seasonEndDate').value.trim();
        if(startAnchor==='fixed'&&!/^\\d{2}-\\d{2}$/.test(startDateValue)) throw new Error('Bitte das Saison-Startdatum als MM-TT eingeben.');
        if(endAnchor==='fixed'&&!/^\\d{2}-\\d{2}$/.test(endDateValue)) throw new Error('Bitte das Saison-Enddatum als MM-TT eingeben.');
        season={enabled:true,start_anchor:startAnchor,start_date:startAnchor==='fixed'?startDateValue:null,start_offset_days:startAnchor==='fixed'?0:Number(d.querySelector('#seasonStartOffset').value||0),end_anchor:endAnchor,end_date:endAnchor==='fixed'?endDateValue:null,end_offset_days:endAnchor==='fixed'?0:Number(d.querySelector('#seasonEndOffset').value||0),invert:d.querySelector('#seasonInvert').checked};
      }
      const item={...s,name:d.querySelector('#name').value.trim()||this.stateName(targets[0].entity_id),targets,time_type:d.querySelector('#type').value,time:d.querySelector('#time').value,offset:Number(d.querySelector('#offset').value||0),repeat_type:repeat==='once'?'once':'weekly',interval_weeks:repeat==='once'?1:Number(d.querySelector('#interval').value),weekdays,start_date:startDate,end_date:repeat==='once'?null:(d.querySelector('#end').value||null),condition,season};
      await this.ws({type:'zeitplan/save',schedule:item});d.close();await this.refresh();
    }catch(e){alert('Speichern fehlgeschlagen: '+e.message);}};
    if(!d.open)d.showModal();
  }
  targetEditor(t) {
    const domain=(t.entity_id||'').split('.')[0],service=t.service||({cover:'cover.set_cover_position',light:'light.turn_on',climate:'climate.set_temperature',switch:'switch.turn_on',fan:'fan.set_percentage',number:'number.set_value',input_number:'input_number.set_value'}[domain]||'homeassistant.turn_on');
    const value=t.service_data?.position??t.service_data?.brightness_pct??t.service_data?.temperature??t.service_data?.percentage??t.service_data?.value??100;
    const services=['cover.set_cover_position','cover.open_cover','cover.close_cover','light.turn_on','light.turn_off','switch.turn_on','switch.turn_off','climate.set_temperature','fan.set_percentage','fan.turn_on','fan.turn_off','number.set_value','input_number.set_value','homeassistant.turn_on','homeassistant.turn_off'];
    return '<div class="target-edit"><button type="button" class="remove">Entfernen</button><label>Zielentität</label><select class="entity"><option value="">Entität auswählen…</option>'+this.entityOptions(t.entity_id,'*',false,'*')+'</select><label>Aktion</label><select class="service">'+services.map(v=>'<option value="'+v+'" '+(v===service?'selected':'')+'>'+v+'</option>').join('')+'</select><label>Zielwert</label><input class="value" type="number" step="any" value="'+esc(value)+'"></div>';
  }
  openEntityPicker(row) {
    const picker=this.querySelector('#entityPicker');
    const current=row.querySelector('.entity').value;
    const areas=this.data?.areas||[];
    const configuredArea=this.config?.default_area||'*';
    const defaultArea=areas.some(area=>area.area_id===configuredArea)?configuredArea:'*';
    picker.innerHTML='<div class="editor-title"><div><h3>Entität auswählen</h3><p class="muted-note">Bereich und Typ eingrenzen; „Alle Entitäten“ erweitert nur den gewählten Bereich.</p></div><button id="pickerCancel" type="button" aria-label="Schließen">✕</button></div><label>Bereich</label><select id="pickerArea"><option value="*">Alle Bereiche</option>'+areas.slice().sort((a,b)=>a.name.localeCompare(b.name,'de')).map(area=>'<option value="'+esc(area.area_id)+'" '+(area.area_id===defaultArea?'selected':'')+'>'+esc(area.name)+'</option>').join('')+'</select><label>Entitätstyp filtern</label><select id="pickerCategory"><option value="*">Alle Typen</option><option value="light">Leuchten</option><option value="switch">Schalter</option><option value="cover">Rollläden / Abdeckungen</option><option value="climate">Klima</option><option value="fan">Ventilatoren</option><option value="sensor">Sensoren</option><option value="media_player">Medienplayer</option><option value="other">Sonstige</option></select><label class="advanced-check"><input id="pickerAdvanced" type="checkbox"> Alle Entitäten anzeigen</label><label>Entität</label><select id="pickerEntity"><option value="">Entität auswählen…</option></select><div class="actions editor-actions"><button id="pickerApply" type="button">Entität übernehmen</button></div>';
    const area=picker.querySelector('#pickerArea'),category=picker.querySelector('#pickerCategory'),advanced=picker.querySelector('#pickerAdvanced'),select=picker.querySelector('#pickerEntity');
    const update=()=>{const value=select.value;select.innerHTML='<option value="">Entität auswählen…</option>'+this.entityOptions(current,category.value,advanced.checked,area.value);if(value&&[...select.options].some(option=>option.value===value))select.value=value;else if(current&&[...select.options].some(option=>option.value===current))select.value=current;};
    area.onchange=update;category.onchange=update;advanced.onchange=update;update();
    picker.querySelector('#pickerCancel').onclick=()=>picker.close();
    picker.querySelector('#pickerApply').onclick=()=>{if(!select.value){alert('Bitte wähle eine Entität aus.');return;}const entity=row.querySelector('.entity');entity.innerHTML='<option value="">Entität auswählen…</option>'+this.entityOptions(select.value,category.value,advanced.checked,area.value);entity.value=select.value;entity.dispatchEvent(new Event('change'));picker.close();};
    if(!picker.open)picker.showModal();
  }
  targetActions(entityId) {
    const domain=(entityId||'').split('.')[0];
    const attrs=this._hass.states[entityId]?.attributes||{};
    const number=(service,label,key,min,max,step,defaultValue)=>({service,label,field:{type:'number',label,key,min,max,step,defaultValue}});
    const plain=(service,label)=>({service,label});
    const choice=(service,label,key,options,defaultValue)=>({service,label,field:{type:'select',label,key,options,defaultValue}});
    if(domain==='light') return [
      number('light.turn_on','Einschalten · Helligkeit','brightness_pct',1,100,1,100),
      plain('light.turn_off','Ausschalten')
    ];
    if(domain==='switch'||domain==='input_boolean') return [
      plain(domain+'.turn_on','Einschalten'),plain(domain+'.turn_off','Ausschalten')
    ];
    if(domain==='cover') return [
      plain('cover.open_cover','Öffnen'),plain('cover.close_cover','Schließen'),plain('cover.stop_cover','Stoppen'),
      number('cover.set_cover_position','Position einstellen','position',0,100,1,attrs.current_position??0)
    ];
    if(domain==='climate') {
      const result=[];
      const min=Number(attrs.min_temp??5),max=Number(attrs.max_temp??35),step=Number(attrs.target_temp_step??0.5);
      result.push(number('climate.set_temperature','Temperatur einstellen','temperature',min,max,step,attrs.temperature??attrs.current_temperature??20));
      if(Array.isArray(attrs.hvac_modes)&&attrs.hvac_modes.length) result.push(choice('climate.set_hvac_mode','Betriebsart einstellen','hvac_mode',attrs.hvac_modes,attrs.hvac_mode||attrs.hvac_modes[0]));
      result.push(plain('climate.turn_off','Ausschalten'));
      return result;
    }
    if(domain==='fan') {
      const result=[plain('fan.turn_on','Einschalten'),plain('fan.turn_off','Ausschalten'),number('fan.set_percentage','Drehzahl einstellen','percentage',1,100,1,attrs.percentage??100)];
      if(Array.isArray(attrs.preset_modes)&&attrs.preset_modes.length) result.push(choice('fan.set_preset_mode','Betriebsmodus einstellen','preset_mode',attrs.preset_modes,attrs.preset_mode||attrs.preset_modes[0]));
      return result;
    }
    if(domain==='media_player') return [
      plain('media_player.turn_on','Einschalten'),plain('media_player.turn_off','Ausschalten'),
      plain('media_player.media_play_pause','Wiedergabe / Pause'),
      number('media_player.volume_set','Lautstärke einstellen','volume_level',0,1,0.01,attrs.volume_level??0.5)
    ];
    if(domain==='number'||domain==='input_number') return [
      number(domain+'.set_value','Wert einstellen','value',Number(attrs.min??0),Number(attrs.max??100),Number(attrs.step??1),Number(this._hass.states[entityId]?.state??attrs.min??0))
    ];
    if(domain==='select'||domain==='input_select') {
      const options=attrs.options||[];
      return options.length?[choice(domain+'.select_option','Option auswählen','option',options,this._hass.states[entityId]?.state||options[0])]:[];
    }
    if(domain==='input_text') return [{service:'input_text.set_value',label:'Text setzen',field:{type:'text',label:'Textwert',key:'value',defaultValue:this._hass.states[entityId]?.state||''}}];
    if(domain==='lock') return [plain('lock.lock','Verriegeln'),plain('lock.unlock','Entriegeln')];
    if(domain==='button') return [plain('button.press','Taste drücken')];
    if(domain==='scene') return [plain('scene.turn_on','Szene aktivieren')];
    if(domain==='script') return [plain('script.turn_on','Skript ausführen')];
    if(domain==='sensor'||domain==='binary_sensor') return [];
    return [plain('homeassistant.turn_on','Einschalten'),plain('homeassistant.turn_off','Ausschalten')];
  }
  renderTargetRow(row, preferredService=null, oldData=null) {
    const entity=row.querySelector('.entity').value;
    const actions=this.targetActions(entity);
    const serviceSelect=row.querySelector('.service');
    const previous=preferredService||serviceSelect.value;
    serviceSelect.innerHTML=actions.map(action=>'<option value="'+esc(action.service)+'">'+esc(action.label)+'</option>').join('');
    const selected=actions.find(action=>action.service===previous)||actions[0];
    if(!selected){
      row.querySelector('.value-area').innerHTML='<div class="muted-note">Diese Entität ist nicht direkt schaltbar (z. B. Sensor).</div>';
      serviceSelect.disabled=true;
      return;
    }
    serviceSelect.disabled=false;
    serviceSelect.value=selected.service;
    const field=selected.field;
    if(!field){row.querySelector('.value-area').innerHTML='';return;}
    const stored=oldData&&oldData[field.key]!==undefined?oldData[field.key]:field.defaultValue;
    let control='';
    if(field.type==='select'){
      control='<select class="value">'+field.options.map(option=>'<option value="'+esc(option)+'" '+(String(option)===String(stored)?'selected':'')+'>'+esc(option)+'</option>').join('')+'</select>';
    } else if(field.type==='text'){
      control='<input class="value" type="text" value="'+esc(stored??'')+'">';
    } else {
      control='<input class="value" type="number" min="'+esc(field.min)+'" max="'+esc(field.max)+'" step="'+esc(field.step)+'" value="'+esc(stored??'')+'">';
    }
    row.querySelector('.value-area').innerHTML='<label>'+esc(field.label)+'</label>'+control;
  }
  bindTargets(){
    this.querySelectorAll('.target-edit').forEach(row=>{
      row.querySelector('.remove').onclick=()=>row.remove();
      const entity=row.querySelector('.entity');
      const service=row.querySelector('.service');
      const pick=row.querySelector('.entity-pick');
      pick.onclick=()=>this.openEntityPicker(row);
      entity.onchange=()=>{pick.textContent=entity.value?this.stateName(entity.value):'Entität auswählen…';this.renderTargetRow(row);};
      service.onchange=()=>this.renderTargetRow(row,service.value);
      let storedData=null;try{storedData=JSON.parse(row.dataset.serviceData||'{}');}catch(e){}
      this.renderTargetRow(row,row.dataset.service||service.value,storedData);
      row.dataset.service='';
      row._serviceData=null;
    });
  }
  targetEditor(t) {
    const entity=t.entity_id||'';
    const options=this.entityOptions(entity,this._editorFilter||'*',this._editorAdvanced||false);
    const service=t.service||'';
    const serviceData=JSON.stringify(t.service_data||{});
    return '<div class="target-edit" data-service="'+esc(service)+'" data-service-data="'+esc(serviceData)+'"><button type="button" class="remove">Entfernen</button><label>Zielentität</label><button type="button" class="entity-pick">'+(entity?esc(this.stateName(entity)):'Entität auswählen…')+'</button><select class="entity" hidden><option value="">Entität auswählen…</option>'+options+'</select><label>Aktion</label><select class="service"></select><div class="value-area"></div></div>';
  }
}
customElements.define('zeitplan-card',ZeitplanCard);
class ZeitplanEntityButton extends HTMLElement {
  static getConfigElement(){return document.createElement('zeitplan-button-editor');}
  static getStubConfig(){return {entity:''};}
  setConfig(config){this.config=config||{};}
  set hass(hass){this._hass=hass;this.render();}
  render(){
    if(!this._hass||!this.config)return;
    const id=this.config.entity||'';
    const name=id?(this._hass.states[id]?.attributes?.friendly_name||id):'Bitte Entität im Karteneditor auswählen';
    this.innerHTML='<ha-card><div style="padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:8px"><span>'+esc(name)+'</span><button id="open" title="Zeitpläne anzeigen" '+(!id?'disabled':'')+'>◷</button></div><div id="panel" hidden></div></ha-card>';
    this.querySelector('#open').onclick=()=>{
      if(!id)return;
      const panel=this.querySelector('#panel');panel.hidden=!panel.hidden;
      if(!panel.hidden){panel.innerHTML='';const card=document.createElement('zeitplan-card');card.setConfig({title:'Zeitpläne',entity:id});panel.appendChild(card);card.hass=this._hass;}
    };
  }
}
customElements.define('zeitplan-button',ZeitplanEntityButton);

class ZeitplanCardEditor extends HTMLElement {
  setConfig(config) { this.config=config||{}; this.render(); }
  set hass(hass) { this._hass=hass; this.render(); }
  connectedCallback() { this.render(); }
  render() {
    if(!this._hass) return;
    this.innerHTML='<ha-form></ha-form>';
    const form=this.querySelector('ha-form');
    form.hass=this._hass;
    form.data={title:this.config?.title||'Zeitsteuerung',default_area:this.config?.default_area||''};
    form.schema=[
      {name:'title',label:'Titel',selector:{text:{}}},
      {name:'default_area',label:'Bereich beim Öffnen vorauswählen',selector:{area:{}}}
    ];
    form.computeLabel=schema=>schema.label||schema.name;
    form.addEventListener('value-changed',ev=>{
      ev.stopPropagation();
      const config={...this.config,title:ev.detail.value.title||'Zeitsteuerung',default_area:ev.detail.value.default_area||''};
      this.config=config;
      this.dispatchEvent(new CustomEvent('config-changed',{detail:{config},bubbles:true,composed:true}));
    });
  }
}
customElements.define('zeitplan-card-editor',ZeitplanCardEditor);

class ZeitplanButtonEditor extends HTMLElement {
  setConfig(config){this.config=config||{};this.render();}
  set hass(hass){this._hass=hass;this.render();}
  connectedCallback(){this.render();}
  render(){
    if(!this._hass)return;
    this.innerHTML='<ha-form></ha-form>';
    const form=this.querySelector('ha-form');
    form.hass=this._hass;
    form.data={entity:this.config?.entity||''};
    form.schema=[{name:'entity',label:'Entität für diese Zeitplan-Schaltfläche',required:true,selector:{entity:{}}}];
    form.computeLabel=(schema)=>schema.label||schema.name;
    form.addEventListener('value-changed',ev=>{
      ev.stopPropagation();
      const config={...this.config,entity:ev.detail.value.entity||''};
      this.config=config;
      this.dispatchEvent(new CustomEvent('config-changed',{detail:{config},bubbles:true,composed:true}));
    });
  }
}
customElements.define('zeitplan-button-editor',ZeitplanButtonEditor);
window.customCards=window.customCards||[];
window.customCards.push({type:'zeitplan-card',name:'Zeitplan',description:'Lokale Zeitplanverwaltung'});
window.customCards.push({type:'zeitplan-button',name:'Zeitplan-Schaltfläche',description:'Zeitpläne einer Entität'});
