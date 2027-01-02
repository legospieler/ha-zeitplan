/* Zeitplan Lovelace card – local Home Assistant websocket UI */
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function summarizeExecutionHistory(history) {
  const runs = new Map();
  for (const entry of history || []) {
    if (entry.event_type && entry.event_type !== 'execution') continue;
    const key = (entry.schedule_id || entry.name || 'unknown') + '|' + entry.at;
    if (!runs.has(key)) runs.set(key, {name:entry.name || 'Automation', at:entry.at, entries:[]});
    runs.get(key).entries.push(entry);
  }
  return [...runs.values()].map(run => {
    const statuses = run.entries.map(entry => entry.status);
    const executed = statuses.includes('executed');
    const incomplete = statuses.some(status => ['skipped','error','aborted','stopped','cooldown','limit','time_window'].includes(status));
    run.status = executed ? (incomplete ? 'partial' : 'executed') : 'skipped';
    return run;
  }).sort((a,b) => String(b.at).localeCompare(String(a.at)));
}
function executionHistoryHtml(runs) {
  if (!runs.length) return '<p class="muted">Noch keine Ausführungen protokolliert.</p>';
  const labels = {executed:'Ausgeführt',partial:'Teilweise ausgeführt',skipped:'Übersprungen'};
  return '<style>.history-runs{display:grid;gap:8px}.history-run{border:1px solid var(--divider-color);border-radius:10px;overflow:hidden}.history-run summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px;cursor:pointer;list-style:none}.history-run summary::-webkit-details-marker{display:none}.history-run-title{display:grid;gap:3px;min-width:0}.history-run-title small,.history-run-detail small{color:var(--secondary-text-color)}.history-run-status{font-size:12px;font-weight:600;white-space:nowrap}.history-run-status.executed{color:var(--success-color)}.history-run-status.partial{color:var(--warning-color)}.history-run-status.skipped{color:var(--secondary-text-color)}.history-run-details{padding:0 12px 12px;border-top:1px solid var(--divider-color)}.history-run-detail{display:grid;gap:3px;padding:9px 0;border-bottom:1px solid var(--divider-color)}.history-run-detail:last-child{border-bottom:0}</style><div class="history-runs">'+runs.map(run => {
    const details = run.entries.map(entry => {
      const status = entry.status === 'executed' ? 'Ausgeführt' : entry.status === 'error' ? 'Fehler' : entry.status === 'aborted' ? 'Abgebrochen' : 'Übersprungen';
      const historyStatusClass = h => ['error','conflict'].includes(h.status)?'is-critical':'';
      return '<div class="history-run-detail '+historyStatusClass(entry)+'"><b>'+esc(status)+'</b><small>'+esc(entry.message || entry.status)+'</small></div>';
    }).join('');
    return '<details class="history-run"><summary><span class="history-run-title"><b>'+esc(run.name)+'</b><small>'+esc(new Date(run.at).toLocaleString())+'</small></span><span class="history-status history-run-status '+run.status+'">'+labels[run.status]+'</span></summary><div class="history-run-details">'+details+'</div></details>';
  }).join('')+'</div>';
}
const DAYS = ['Mo','Di','Mi','Do','Fr','Sa','So'];
const CARD_HOST_SELECTOR = ':is(zeitplan-roles-card,zeitplan-groups-card,zeitplan-season-card,zeitplan-entities-card,zeitplan-calendar-card,zeitplan-schedules-card,zeitplan-history-card,zeitplan-automations-card)';

// Resolve the same picker dialog for every editor, including nested automation dialogs.
function getZeitplanEntityPickerDialog(host, parent = null) {
  return parent?.querySelector('#entityPicker') || host.querySelector('#entityPicker');
}

// Keep trigger and action-target pickers on the same group/access-filtered catalogue.
function getZeitplanSelectableEntities(data, showAllEntities = false) {
  return showAllEntities && data.all_entities_allowed
    ? (data.all_entities || [])
    : (data.predefined_entities || data.all_entities || []);
}

// Shared ZeitPlan entity picker used by target editors and automation triggers.
function openZeitplanEntityPicker(host, dialog, {
  current = '',
  currentValues = [],
  multiple = false,
  title,
  onSelect,
  initialFilters = {},
  presenceOnly = false,
  presenceAllEntities = false,
  presenceDomains = ['person', 'device_tracker'],
  includeUngrouped = false,
  requiredMessage,
} = {}) {
  if (!dialog) throw new Error('ZeitPlan entity picker dialog is missing');
  const categories = [
    ['*', host.t('picker.category.all'), []],
    ['light', host.t('picker.category.light'), ['light']],
    ['switch', host.t('picker.category.switch'), ['switch', 'input_boolean']],
    ['cover', host.t('picker.category.cover'), ['cover']],
    ['climate', host.t('picker.category.climate'), ['climate']],
    ['fan', host.t('picker.category.fan'), ['fan']],
    ['sensor', host.t('picker.category.sensor'), ['sensor', 'binary_sensor']],
    ['media_player', host.t('picker.category.media_player'), ['media_player']],
    ['other', host.t('picker.category.other'), []],
  ];
  const data = host.data || {};
  const option = (value, label) => '<option value="' + esc(value) + '">' + esc(label) + '</option>';
  dialog.classList.add('entity-picker-dialog');
  dialog.innerHTML =
    '<div class="editor-title"><div><h3>' + esc(title || host.t('picker.title')) +
    '</h3><p class="muted-note">' + esc(host.t('picker.description')) +
    '</p></div><button id="entity-pick-close" type="button">✕</button></div>' +
    '<details class="advanced-conditions entity-picker-filters"><summary><h4>' + esc(host.t('filter.title')) +
    '</h4></summary><div class="grid">' +
    '<div><label>' + esc(host.t('access.floor')) + '</label><select id="picker-floor">' +
    option('', host.t('picker.all_floors')) + option('__none__', host.t('picker.no_floor')) +
    (data.floors || []).map(item => option(item.floor_id, item.name)).join('') + '</select></div>' +
    '<div><label>' + esc(host.t('access.area')) + '</label><select id="picker-area">' +
    option('', host.t('picker.all_areas')) + option('__none__', host.t('picker.no_area')) +
    (data.areas || []).map(item => option(item.area_id, item.name)).join('') + '</select></div>' +
    '<div><label>' + esc(host.t('picker.entity_type')) + '</label><select id="picker-category">' +
    categories.map(item => option(item[0], item[1])).join('') + '</select></div>' +
    '<div><label>' + esc(host.t('picker.status')) + '</label><select id="picker-status">' +
    option('', host.t('picker.all_statuses')) + option('available', host.t('picker.available')) +
    option('unavailable', host.t('picker.unavailable')) + '</select></div>' +
    '<div><label>' + esc(host.t('picker.group')) + '</label><select id="picker-group">' +
    option('', host.t('picker.all_groups')) + option('__none__', host.t('filter.no_group')) +
    (data.groups || []).map(item => option(item.id, item.name)).join('') + '</select></div>' +
    '<div><label>' + esc(host.t('filter.label')) + '</label><select id="picker-label">' +
    option('', host.t('filter.all_labels')) + option('__none__', host.t('filter.no_label')) +
    (data.labels || []).map(item => option(item.label_id, item.name)).join('') + '</select></div>' +
    '</div></details><label>' + esc(host.t('picker.target')) +
    '</label><input id="picker-search" type="search" placeholder="' +
    esc(host.t('editor.search_entity')) + '">' +
    (data.all_entities_allowed && !presenceOnly ? '<label class="advanced-check"><input id="picker-show-all-entities" type="checkbox"> ' + esc(host.t('entities.show_all')) + '</label>' : '') +
    '<div id="picker-entity-list" class="entity-picker-list" role="listbox" aria-label="' +
    esc(host.t('picker.target')) + '"></div>' +
    '<p id="picker-selected-summary" class="entity-picker-selected-summary" hidden></p>' +
    '<div class="actions editor-actions"><button id="picker-confirm" type="button">' +
    esc(host.t('editor.select')) + '</button></div>';

  const get = id => dialog.querySelector('#picker-' + id);
  const floor = get('floor'), area = get('area'), category = get('category');
  const status = get('status'), group = get('group'), label = get('label');
  const entityList = dialog.querySelector('#picker-entity-list');
  const search = dialog.querySelector('#picker-search');
  const selected = new Set(multiple ? currentValues : [current].filter(Boolean));
  let browseFloor = null, browseArea = null, browseDevice = null;
  let showAllEntities = false;
  const collapsedRooms = new Set();
  const domainCategory = {
    light: 'light', switch: 'switch', input_boolean: 'switch', cover: 'cover',
    climate: 'climate', fan: 'fan', sensor: 'sensor', binary_sensor: 'sensor',
    media_player: 'media_player',
  };
  for (const [key, value] of Object.entries(initialFilters)) {
    const control = get(key === 'type' ? 'category' : key);
    const normalized = key === 'type' ? (domainCategory[value] || '*') : value;
    if (control && [...control.options].some(item => item.value === normalized)) control.value = normalized;
  }
  const applyFilters = () => {
    const areaId = area.value || '', floorId = floor.value || '';
    const groupId = group.value || '', labelId = label.value || '';
    const statusValue = status.value || '';
    // Person selection uses the dedicated location catalogue. The optional tracker picker
    // deliberately uses every entity exposed by Home Assistant.
    const allowed = presenceOnly
      ? (presenceAllEntities ? (data.all_entities || []) : (data.location_entities || []).map(item => item.entity_id))
      : (data.all_entities || []);
    const entityGroups = data.entity_groups || {};
    const entityLabels = data.entity_labels || {};
    const domains = categories.find(item => item[0] === category.value)?.[2] || [];
    const groupMatches = id => !groupId
      ? (showAllEntities || includeUngrouped || presenceOnly || !(data.groups || []).length || (entityGroups[id] || []).length > 0)
      : groupId === '__none__' ? (entityGroups[id] || []).length === 0
      : (entityGroups[id] || []).includes(groupId);
    const labelMatches = id => !labelId
      || (labelId === '__none__' ? (entityLabels[id] || []).length === 0 : (entityLabels[id] || []).includes(labelId));
    const selectable = allowed.filter(id => groupMatches(id) && labelMatches(id)
      && (!presenceOnly || ['person', 'device_tracker'].includes(id.split('.')[0]))
      && (!presenceOnly || presenceDomains.includes(id.split('.')[0])));
    const unavailable = ['unknown', 'unavailable', 'none', ''];
    const states = host.hass?.states || {};
    const areaNames = new Map((data.areas || []).map(item => [item.area_id, item.name]));
    const floorNames = new Map((data.floors || []).map(item => [item.floor_id, item.name]));
    const matching = selectable.filter(id => {
      const state = states[id], domain = id.split('.')[0];
      if (!state) return false;
      if (statusValue === 'available' && unavailable.includes(String(state.state || ''))) return false;
      if (statusValue === 'unavailable' && !unavailable.includes(String(state.state || ''))) return false;
      if (['zone', 'sun', 'persistent_notification'].includes(domain)) return false;
      if (domains.length && !domains.includes(domain)) return false;
      if (!presenceOnly && ['person', 'device_tracker'].includes(domain)) return false;
      if (areaId === '__none__' && data.entity_areas?.[id]) return false;
      if (areaId && areaId !== '__none__' && data.entity_areas?.[id] !== areaId) return false;
      if (floorId === '__none__' && data.entity_floors?.[id]) return false;
      if (floorId && floorId !== '__none__' && data.entity_floors?.[id] !== floorId) return false;
      if (category.value === 'other' && ['light', 'switch', 'input_boolean', 'cover', 'climate', 'fan', 'sensor', 'binary_sensor', 'media_player'].includes(domain)) return false;
      const term = (search.value || '').trim().toLocaleLowerCase();
      const name = state.attributes?.friendly_name || id;
      const areaName = areaNames.get(data.entity_areas?.[id]) || '';
      const floorName = floorNames.get(data.entity_floors?.[id]) || '';
      return !term || name.toLocaleLowerCase().includes(term) || id.toLocaleLowerCase().includes(term)
        || areaName.toLocaleLowerCase().includes(term) || floorName.toLocaleLowerCase().includes(term);
    });
    // Keep an existing selection while searching/filtering; the summary below makes
    // an out-of-view selection visible and prevents accidental loss.
    const floors = new Map();
    const noFloor = {name: host.t('picker.no_floor'), areas: new Map()};
    const catalogue = new Map((data.entities || []).map(item => [item.entity_id, item]));
    const addEntity = (floorKey, floorName, areaKey, areaName, id) => {
      const bucket = floorKey ? (floors.get(floorKey) || {name: floorName, areas: new Map()}) : noFloor;
      const room = bucket.areas.get(areaKey) || {name: areaName, devices: new Map()};
      const meta = catalogue.get(id) || {};
      const deviceId = meta.device_id || data.entity_devices?.[id]?.device_id || '__entity__:' + id;
      const deviceName = meta.device_name || data.entity_devices?.[id]?.name || meta.name || states[id]?.attributes?.friendly_name || id;
      const device = room.devices.get(deviceId) || {name: deviceName, manufacturer: meta.manufacturer || data.entity_devices?.[id]?.manufacturer || '', model: meta.model || data.entity_devices?.[id]?.model || '', entities: []};
      device.entities.push(id);
      room.devices.set(deviceId, device);
      bucket.areas.set(areaKey, room);
      if (floorKey) floors.set(floorKey, bucket);
    };
    for (const id of matching) {
      const areaIdForEntity = data.entity_areas?.[id] || '';
      const floorIdForEntity = data.entity_floors?.[id] || '';
      addEntity(floorIdForEntity, floorNames.get(floorIdForEntity) || host.t('picker.no_floor'),
        areaIdForEntity || '__no_area__', areaNames.get(areaIdForEntity) || host.t('picker.no_area'), id);
    }
    const orderedFloors = [...floors.entries()].sort((a,b) => a[1].name.localeCompare(b[1].name, undefined, {sensitivity:'base'}));
    if (noFloor.areas.size) orderedFloors.push(['__no_floor__', noFloor]);
    const currentFloor = browseFloor === null ? null : orderedFloors.find(([id]) => id === browseFloor);
    const currentArea = currentFloor && browseArea !== null ? currentFloor[1].areas.get(browseArea) : null;
    const currentDevice = currentArea && browseDevice !== null ? currentArea.devices.get(browseDevice) : null;
    const button = (kind, id, label, detail = '') =>
      '<button type="button" class="entity-picker-option entity-picker-nav entity-picker-' + kind + '" data-picker-' + kind + '="' + esc(id) + '">' +
      '<span>' + esc(label) + '</span>' + (detail ? '<small>' + esc(detail) + '</small>' : '') + '<span class="entity-picker-chevron" aria-hidden="true">›</span></button>';
    const entityRows = room => room.entities.sort((a,b) =>
      (states[a].attributes?.friendly_name || a).localeCompare(states[b].attributes?.friendly_name || b, undefined, {sensitivity:'base'}))
      .map(id => {
        const state = states[id], domain = id.split('.')[0];
        const name = state.attributes?.friendly_name || id;
        const unit = state.attributes?.unit_of_measurement || '';
        const value = String(state.state ?? '');
        const detail = unit ? value + ' ' + unit : value;
        const icons = {sensor:'mdi:thermometer', binary_sensor:'mdi:checkbox-marked-circle-outline', light:'mdi:lightbulb-outline',
          switch:'mdi:toggle-switch-outline', input_boolean:'mdi:toggle-switch-outline', cover:'mdi:blinds-horizontal',
          climate:'mdi:thermostat', fan:'mdi:fan', media_player:'mdi:play-circle-outline'};
        const icon = state.attributes?.icon || icons[domain] || 'mdi:bookmark-outline';
        return '<button type="button" role="option" aria-selected="' + selected.has(id) +
          '" aria-pressed="' + selected.has(id) + '" class="entity-picker-option entity-picker-entity ' + (selected.has(id) ? 'selected' : '') +
          '" data-entity-id="' + esc(id) + '"><ha-icon class="entity-picker-icon" icon="' + esc(icon) +
          '"></ha-icon><span class="entity-picker-entity-name">' + esc(name) + '</span><small class="entity-picker-state">' +
          esc(detail) + '</small><span class="entity-picker-radio" aria-hidden="true"></span></button>';
      }).join('');
    let html = '';
    if (browseFloor === null || !currentFloor) {
      browseFloor = null; browseArea = null; browseDevice = null;
      html = orderedFloors.map(([id, item]) => button('floor', id, item.name,
        item.areas.size + ' ' + host.t('picker.rooms') + ' · ' +
        [...item.areas.values()].reduce((sum, room) => sum + [...room.devices.values()].reduce((count, device) => count + device.entities.length, 0), 0) + ' ' + host.t('picker.entities'))).join('');
    } else if (browseArea === null || !currentArea) {
      browseArea = null; browseDevice = null;
      const [floorIdForView, floorForView] = currentFloor;
      html = '<button type="button" class="entity-picker-back" data-picker-back="floor">‹ ' + esc(host.t('picker.back')) + '</button>' +
        '<h4 class="entity-picker-breadcrumb">' + esc(floorForView.name) + '</h4>';
      html += [...floorForView.areas.entries()].sort((a,b) => a[1].name.localeCompare(b[1].name, undefined, {sensitivity:'base'}))
        .map(([roomId, room]) => button('area', roomId, room.name,
          room.devices.size + ' ' + host.t('picker.devices') + ' · ' + [...room.devices.values()].reduce((sum, device) => sum + device.entities.length, 0) + ' ' + host.t('picker.entities'))).join('');
    } else if (browseDevice === null || !currentDevice) {
      const [floorIdForView, floorForView] = currentFloor;
      html = '<button type="button" class="entity-picker-back" data-picker-back="area">‹ ' + esc(host.t('picker.back')) + '</button>' +
        '<h4 class="entity-picker-breadcrumb">' + esc(floorForView.name) + ' › ' + esc(currentArea.name) + '</h4>' +
        [...currentArea.devices.entries()].sort((a,b) => a[1].name.localeCompare(b[1].name, undefined, {sensitivity:'base'}))
          .map(([deviceId, device]) => button('device', deviceId, device.name,
            [device.manufacturer, device.model].filter(Boolean).join(' · ') || device.entities.length + ' ' + host.t('picker.entities'))).join('');
    } else {
      const [floorIdForView, floorForView] = currentFloor;
      html = '<button type="button" class="entity-picker-back" data-picker-back="device">‹ ' + esc(host.t('picker.back')) + '</button>' +
        '<h4 class="entity-picker-breadcrumb">' + esc(floorForView.name) + ' › ' + esc(currentArea.name) + ' › ' + esc(currentDevice.name) + '</h4>' +
        '<div class="entity-picker-room-entities">' + entityRows({entities: currentDevice.entities}) + '</div>';
    }
    entityList.innerHTML = html || '<p class="muted-note">' + esc(host.t('picker.no_matching_entities')) + '</p>';
    const selectedSummary = dialog.querySelector('#picker-selected-summary');
    if (selectedSummary) {
      const selectedNames = [...selected].map(id => states[id]?.attributes?.friendly_name || id);
      selectedSummary.textContent = selected.size ? (multiple ? selectedNames.join(', ') : host.t('picker.selected_entity') + ': ' + selectedNames[0]) : '';
      selectedSummary.hidden = !selected.size;
    }
    entityList.querySelectorAll('[data-picker-floor]').forEach(item => item.onclick = () => {
      browseFloor = item.dataset.pickerFloor; browseArea = null; browseDevice = null; applyFilters();
    });
    entityList.querySelectorAll('[data-picker-area]').forEach(item => item.onclick = () => {
      browseArea = item.dataset.pickerArea; browseDevice = null; applyFilters();
    });
    entityList.querySelector('[data-picker-back="floor"]')?.addEventListener('click', () => {
      browseFloor = null; browseArea = null; browseDevice = null; applyFilters();
    });
    entityList.querySelector('[data-picker-back="area"]')?.addEventListener('click', () => {
      browseArea = null; browseDevice = null; applyFilters();
    });
    entityList.querySelectorAll('[data-picker-device]').forEach(item => item.onclick = () => {
      browseDevice = item.dataset.pickerDevice; applyFilters();
    });
    entityList.querySelector('[data-picker-back="device"]')?.addEventListener('click', () => {
      browseDevice = null; applyFilters();
    });
    entityList.querySelectorAll('[data-entity-id]').forEach(item => item.onclick = () => {
      const id = item.dataset.entityId;
      if (multiple) {
        if (selected.has(id)) selected.delete(id); else selected.add(id);
      } else {
        selected.clear();
        selected.add(id);
      }
      entityList.querySelectorAll('[data-entity-id]').forEach(option => {
        const active = selected.has(option.dataset.entityId);
        option.classList.toggle('selected', active);
        option.setAttribute('aria-selected', String(active));
        option.setAttribute('aria-pressed', String(active));
      });
      if (selectedSummary) {
        const names = [...selected].map(value => states[value]?.attributes?.friendly_name || value);
        selectedSummary.textContent = selected.size ? (multiple ? names.join(', ') : host.t('picker.selected_entity') + ': ' + names[0]) : '';
        selectedSummary.hidden = !selected.size;
      }
    });
  };
  for (const control of [floor, area, category, status, group, label]) control.addEventListener('change', () => { browseFloor = null; browseArea = null; browseDevice = null; applyFilters(); });
  const showAllToggle = dialog.querySelector('#picker-show-all-entities');
  if (showAllToggle) showAllToggle.addEventListener('change', () => { showAllEntities = showAllToggle.checked; browseFloor = null; browseArea = null; browseDevice = null; applyFilters(); });
  search.addEventListener('input', () => { browseFloor = null; browseArea = null; browseDevice = null; applyFilters(); });
  dialog.querySelector('#entity-pick-close').onclick = () => dialog.close();
  dialog.querySelector('#picker-confirm').onclick = () => {
    const next = multiple ? [...selected] : ([...selected][0] || '');
    if (!selected.size) {
      alert(requiredMessage || host.t('editor.target_required'));
      return;
    }
    onSelect?.(next, {
      status: status.value, type: category.value, area: area.value,
      floor: floor.value, group: group.value, label: label.value,
    });
    dialog.close();
  };
  applyFilters();
  if (!dialog.open) dialog.showModal();
}


// Action-target picker: floor → room → controllable entity, with live Home Assistant states.
function openZeitplanActionEntityPicker(host, dialog, {
  current = '',
  currentValues = [],
  multiple = false,
  title,
  onSelect,
  includeReadOnly = false,
  excludeDomains = [],
  summaryMode = 'count',
  showAllEntities = false,
} = {}) {
  if (!dialog) throw new Error('ZeitPlan action entity picker dialog is missing');
  const data = host.data || {};
  const states = host._hass?.states || {};
  const selected = new Set(multiple ? currentValues : [current].filter(Boolean));
  const allowed = getZeitplanSelectableEntities(data, showAllEntities);
  const controllable = allowed.filter(id => {
    const state = states[id];
    if (!state) return false;
    const domain = id.split('.', 1)[0];
    if (excludeDomains.includes(domain)) return false;
    if (!includeReadOnly && ['sensor', 'binary_sensor', 'person', 'device_tracker', 'zone', 'sun', 'persistent_notification'].includes(domain)) return false;
    if (includeReadOnly) return true;
    try {
      return typeof host.targetActions === 'function' && host.targetActions(id).length > 0;
    } catch (_error) {
      return false;
    }
  });
  const floors = new Map((data.floors || []).map(item => [item.floor_id, item.name]));
  const areas = new Map((data.areas || []).map(item => [item.area_id, item.name]));
  const groups = new Map();
  for (const id of controllable) {
    const floorId = data.entity_floors?.[id] || '__no_floor__';
    const areaId = data.entity_areas?.[id] || '__no_area__';
    if (!groups.has(floorId)) groups.set(floorId, new Map());
    const rooms = groups.get(floorId);
    if (!rooms.has(areaId)) rooms.set(areaId, []);
    rooms.get(areaId).push(id);
  }
  const iconFor = domain => ({
    light:'mdi:lightbulb-outline',switch:'mdi:toggle-switch-outline',input_boolean:'mdi:toggle-switch-outline',
    cover:'mdi:blinds-horizontal',climate:'mdi:thermostat',fan:'mdi:fan',media_player:'mdi:play-circle-outline',
    number:'mdi:ray-vertex',input_number:'mdi:ray-vertex',select:'mdi:form-dropdown',input_select:'mdi:form-dropdown',
    input_text:'mdi:text',lock:'mdi:lock-outline',button:'mdi:gesture-tap-button',scene:'mdi:palette-outline',
    script:'mdi:script-text-outline'
  }[domain] || 'mdi:bookmark-outline');
  const stateText = state => {
    const raw = String(state?.state ?? '');
    const value = raw === 'on' ? host.t('entity.on') : raw === 'off' ? host.t('entity.off') : raw;
    const unit = state?.attributes?.unit_of_measurement || '';
    return unit ? value + ' ' + unit : value;
  };
  const entityRow = id => {
    const state = states[id], domain = id.split('.', 1)[0];
    const name = state.attributes?.friendly_name || id;
    const status = stateText(state);
    const checked = selected.has(id);
    return '<label class="zp-action-tree-entity" data-entity-id="' + esc(id) + '">' +
      '<input type="' + (multiple ? 'checkbox' : 'radio') + '" name="zp-action-entity" value="' + esc(id) + '" ' + (checked ? 'checked' : '') + '>' +
      '<ha-icon icon="' + esc(state.attributes?.icon || iconFor(domain)) + '"></ha-icon>' +
      '<span class="zp-action-tree-entity-copy"><b>' + esc(name) + '</b><small>' + esc(domain) + ' · ' + esc(status) + '</small></span>' +
      '<span class="zp-action-tree-check" aria-hidden="true"></span></label>';
  };
  const roomHtml = (roomId, ids) => {
    ids.sort((a,b) => (states[a].attributes?.friendly_name || a).localeCompare(states[b].attributes?.friendly_name || b, undefined, {sensitivity:'base'}));
    const roomName = roomId === '__no_area__' ? host.t('picker.no_area') : (areas.get(roomId) || roomId);
    return '<details class="zp-action-tree-room"><summary><span>' + esc(roomName) + '</span><small>' + ids.length + '</small></summary><div class="zp-action-tree-entities">' + ids.map(entityRow).join('') + '</div></details>';
  };
  const floorHtml = [...groups.entries()].sort((a,b) => {
    const an = a[0] === '__no_floor__' ? host.t('picker.no_floor') : floors.get(a[0]) || a[0];
    const bn = b[0] === '__no_floor__' ? host.t('picker.no_floor') : floors.get(b[0]) || b[0];
    return an.localeCompare(bn, undefined, {sensitivity:'base'});
  }).map(([floorId, rooms]) => {
    const name = floorId === '__no_floor__' ? host.t('picker.no_floor') : floors.get(floorId) || floorId;
    const count = [...rooms.values()].reduce((sum, ids) => sum + ids.length, 0);
    const roomRows = [...rooms.entries()].sort((a,b) => {
      const an = a[0] === '__no_area__' ? host.t('picker.no_area') : areas.get(a[0]) || a[0];
      const bn = b[0] === '__no_area__' ? host.t('picker.no_area') : areas.get(b[0]) || b[0];
      return an.localeCompare(bn, undefined, {sensitivity:'base'});
    }).map(([roomId, ids]) => roomHtml(roomId, ids)).join('');
    return '<details class="zp-action-tree-floor"><summary><b>' + esc(name) + '</b><small>' + count + ' ' + esc(host.t('picker.entities')) + '</small></summary><div class="zp-action-tree-rooms">' + roomRows + '</div></details>';
  }).join('');
  dialog.classList.add('entity-picker-dialog');
  dialog.innerHTML =
    '<div class="editor-title"><div><h3>' + esc(title || host.t('target.choose')) + '</h3><p class="muted-note">' +
    esc(multiple ? host.t('target.exclusion_picker_help') : host.t('target.action_picker_help')) + '</p></div><button id="zp-action-picker-close" type="button">✕</button></div>' +
    '<input id="zp-action-picker-search" type="search" placeholder="' + esc(host.t('editor.search_entity')) + '">' +
    (data.all_entities_allowed ? '<label class="advanced-check"><input id="zp-action-show-all-entities" type="checkbox" ' + (showAllEntities ? 'checked' : '') + '> ' + esc(host.t('entities.show_all')) + '</label>' : '') +
    '<div class="zp-action-entity-tree">' + (floorHtml || '<p class="muted-note">' + esc(host.t('picker.no_matching_entities')) + '</p>') + '</div>' +
    '<p class="entity-picker-selected-summary" id="zp-action-picker-summary"></p>' +
    '<div class="actions editor-actions"><button id="zp-action-picker-confirm" type="button">' + esc(host.t('editor.select')) + '</button></div>';
  const tree = dialog.querySelector('.zp-action-entity-tree');
  const summary = dialog.querySelector('#zp-action-picker-summary');
  const updateSummary = () => {
    summary.textContent = multiple
      ? (summaryMode === 'names'
        ? [...selected].map(id => states[id]?.attributes?.friendly_name || id).join(', ')
        : host.t('target.exclusions_selected', {count:selected.size}))
      : (selected.size ? host.t('picker.selected_entity') + ': ' + (states[[...selected][0]]?.attributes?.friendly_name || [...selected][0]) : '');
    tree.querySelectorAll('.zp-action-tree-entity').forEach(row => row.classList.toggle('selected', selected.has(row.dataset.entityId)));
  };
  tree.querySelectorAll('input').forEach(input => input.addEventListener('change', () => {
    if (multiple) {
      if (input.checked) selected.add(input.value); else selected.delete(input.value);
    } else {
      selected.clear();
      if (input.checked) selected.add(input.value);
    }
    updateSummary();
  }));
  const search = dialog.querySelector('#zp-action-picker-search');
  const showAllToggle = dialog.querySelector('#zp-action-show-all-entities');
  if (showAllToggle) showAllToggle.addEventListener('change', () => {
    const values = [...selected];
    openZeitplanActionEntityPicker(host, dialog, {
      current: multiple ? '' : (values[0] || current), currentValues: values, multiple, title, onSelect,
      includeReadOnly, excludeDomains, summaryMode, showAllEntities: showAllToggle.checked,
    });
  });
  search.addEventListener('input', () => {
    const term = search.value.trim().toLocaleLowerCase();
    tree.querySelectorAll('.zp-action-tree-entity').forEach(row => {
      row.hidden = !!term && !row.textContent.toLocaleLowerCase().includes(term);
    });
    tree.querySelectorAll('.zp-action-tree-room').forEach(room => {
      const visible = [...room.querySelectorAll('.zp-action-tree-entity')].some(row => !row.hidden);
      room.hidden = !visible;
      if (term && visible) room.open = true;
    });
    tree.querySelectorAll('.zp-action-tree-floor').forEach(floor => {
      const visible = [...floor.querySelectorAll('.zp-action-tree-entity')].some(row => !row.hidden);
      floor.hidden = !visible;
      if (term && visible) floor.open = true;
    });
  });
  dialog.querySelector('#zp-action-picker-close').onclick = () => dialog.close();
  dialog.querySelector('#zp-action-picker-confirm').onclick = () => {
    if (!multiple && !selected.size) {
      alert(host.t('automation.choose_action_entity'));
      return;
    }
    onSelect?.(multiple ? [...selected] : [...selected][0]);
    dialog.close();
  };
  updateSummary();
  if (!dialog.open) dialog.showModal();
}

// Track live card instances directly; Lovelace cards can live inside nested shadow roots.
const CARD_INSTANCES = new Set();

// Cards in the same Home Assistant frontend session share the same list response
// while a request is in flight. This prevents a dashboard containing several
// ZeitPlan cards from starting identical, expensive backend work in parallel.
const ZEITPLAN_LIST_REQUESTS = new WeakMap();
function requestZeitplanList(hass, message = {type: 'zeitplan/list'}) {
  const key = JSON.stringify(message);
  let pending = ZEITPLAN_LIST_REQUESTS.get(hass);
  if (!pending) {
    pending = new Map();
    ZEITPLAN_LIST_REQUESTS.set(hass, pending);
  }
  if (pending.has(key)) return pending.get(key);
  const request = Promise.resolve().then(() => hass.callWS(message));
  pending.set(key, request);
  const clear = () => {
    if (pending.get(key) === request) pending.delete(key);
    if (!pending.size) ZEITPLAN_LIST_REQUESTS.delete(hass);
  };
  request.then(clear, clear);
  return request;
}
async function refreshAllZeitplanCards() {
  const cards = [...CARD_INSTANCES].filter(card =>
    card.isConnected && card._hass && typeof card.refresh === 'function'
  );
  await Promise.allSettled(cards.map(card => card.refresh()));
}

const CARD_SUPPORTED_LOCALES = new Set(['de', 'en']);
const CARD_TRANSLATION_CACHE = new Map();
const CARD_MISSING_TRANSLATION_KEYS = new Set();

function loadCardTranslations(locale) {
  if (!CARD_TRANSLATION_CACHE.has(locale)) {
    const request = fetch(`/zeitplan/translations/${locale}.json`)
      .then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status} while loading ${locale} translations`);
        return response.json();
      })
      .then(messages => {
        if (!messages || typeof messages !== 'object' || Array.isArray(messages)) {
          throw new TypeError(`Invalid translation resource for locale ${locale}`);
        }
        return messages;
      })
      .catch(error => {
        CARD_TRANSLATION_CACHE.delete(locale);
        throw error;
      });
    CARD_TRANSLATION_CACHE.set(locale, request);
  }
  return CARD_TRANSLATION_CACHE.get(locale);
}


const CARD_STYLES = ".zp-home-editor.dialog{box-sizing:border-box;width:min(760px,calc(100vw - 28px));max-width:760px;max-height:min(92dvh,920px);padding:24px clamp(16px,3vw,28px) 20px;border:1px solid var(--zp-border-color);border-radius:28px;background:var(--zp-card-background);color:var(--zp-text-primary);box-shadow:0 24px 80px rgba(0,0,0,.22);overscroll-behavior:contain}.zp-home-editor.dialog::backdrop{background:rgba(15,18,24,.42);backdrop-filter:blur(5px)}.zp-home-editor .editor-title{align-items:center;padding:2px 0 18px;margin-bottom:16px;border-bottom:1px solid var(--zp-border-color)}.zp-home-editor .editor-title h3{font-size:clamp(21px,3vw,26px);font-weight:750;letter-spacing:-.035em;line-height:1.15}.zp-home-editor .editor-title .muted-note{font-size:13px;line-height:1.45;margin-top:7px}.zp-home-editor .editor-title>button{flex:0 0 36px;width:36px;height:36px;padding:0;border-radius:50%;background:var(--zp-card-background-secondary);font-size:17px}.zp-home-editor .editor-section{padding:18px;margin:14px 0;border:1px solid color-mix(in srgb,var(--zp-border-color) 75%,transparent);border-radius:20px;background:var(--zp-card-background-secondary)}.zp-home-editor .editor-section h4{font-size:16px;font-weight:700;letter-spacing:-.015em;margin:0 0 14px}.zp-home-editor label{font-size:13px;font-weight:600;color:var(--zp-text-primary);margin:12px 0 6px}.zp-home-editor input:not([type=checkbox]):not([type=radio]),.zp-home-editor select,.zp-home-editor textarea{box-sizing:border-box;min-height:44px;padding:10px 12px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background);color:var(--zp-text-primary);font-size:14px;transition:border-color .15s,box-shadow .15s}.zp-home-editor input:focus-visible,.zp-home-editor select:focus-visible,.zp-home-editor textarea:focus-visible,.zp-home-editor button:focus-visible{outline:2px solid var(--zp-primary-color);outline-offset:2px}.zp-home-editor .grid{gap:12px}.zp-home-editor .target-edit{padding:14px;margin:10px 0;border:1px solid var(--zp-border-color);border-radius:16px;background:var(--zp-card-background)}.zp-home-editor .target-edit .entity-pick{min-height:44px;border-radius:12px;background:var(--zp-card-background-secondary)}.zp-home-editor .repeat-presets{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.zp-home-editor .repeat-presets label{min-height:46px;justify-content:center;border-radius:13px;background:var(--zp-card-background);font-weight:600}.zp-home-editor .checks label{padding:8px 10px;border-radius:12px;background:var(--zp-card-background)}.zp-home-editor .advanced-conditions{padding:0 15px;border:1px solid var(--zp-border-color);border-radius:18px;background:var(--zp-card-background-secondary)}.zp-home-editor .advanced-conditions>summary{padding:16px 0;font-weight:700}.zp-home-editor .advanced-conditions .editor-section{background:var(--zp-card-background)}.zp-home-editor .editor-actions,.zp-home-editor .zp-event-footer{position:sticky;bottom:-20px;z-index:2;display:flex;justify-content:flex-end;gap:10px;margin:18px -4px -4px;padding:14px 4px 4px;background:linear-gradient(180deg,transparent,var(--zp-card-background) 22%);backdrop-filter:blur(12px)}.zp-home-editor .editor-actions button,.zp-home-editor .zp-event-footer button{min-height:44px;padding:10px 20px;border-radius:999px;font-size:14px;font-weight:650}.zp-home-editor #save,.zp-home-editor #event-save{background:var(--zp-primary-color);color:var(--zp-text-on-primary);border:0}.zp-home-editor #cancel-edit,.zp-home-editor #event-cancel{background:var(--zp-card-background-secondary);color:var(--zp-text-primary)}.zp-home-editor .zp-event-grid{gap:12px}.zp-home-editor #event-name{font-size:16px;font-weight:600}.zp-home-editor #event-selected-entities{margin:8px 0;padding:10px 12px;border-radius:12px;background:var(--zp-card-background);font-size:13px}.zp-home-editor #event-pick-entities{min-height:44px;padding:10px 14px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background);color:var(--zp-text-primary);text-align:left}.zp-home-editor #event-enabled{width:18px;height:18px;accent-color:var(--zp-primary-color);vertical-align:middle}.zp-home-editor .zp-state-control{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}.zp-home-editor .zp-state-control button{min-height:40px;padding:8px 13px;border:1px solid var(--zp-border-color);border-radius:999px;background:var(--zp-card-background);color:var(--zp-text-primary)}.zp-home-editor .zp-state-control button[aria-pressed=\"true\"]{border-color:var(--zp-primary-color);background:color-mix(in srgb,var(--zp-primary-color) 16%,var(--zp-card-background));font-weight:700}.zp-home-editor .zp-state-range{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:10px;width:100%}.zp-home-editor .zp-state-range input{width:100%;accent-color:var(--zp-primary-color)}.zp-home-editor .zp-state-range output{min-width:5ch;text-align:right;font-variant-numeric:tabular-nums}.zp-home-editor .zp-state-control input[type=number],.zp-home-editor .zp-state-control input[type=text]{width:100%}.zp-home-editor .presence-settings,.zp-home-editor .advanced-settings{border-radius:16px}@media(max-width:600px){.zp-home-editor.dialog{width:100vw;max-width:none;max-height:94dvh;margin:auto 0 0;padding:20px 16px max(16px,env(safe-area-inset-bottom));border-radius:26px 26px 0 0}.zp-home-editor .editor-section{padding:15px;margin:11px 0;border-radius:17px}.zp-home-editor .repeat-presets{grid-template-columns:1fr}.zp-home-editor .zp-event-grid{grid-template-columns:1fr}.zp-home-editor .editor-actions,.zp-home-editor .zp-event-footer{bottom:-16px}}@media(prefers-reduced-motion:reduce){.zp-home-editor *{scroll-behavior:auto!important;transition:none!important}}.history-status.is-critical{color:var(--zp-error-color);font-weight:700}.history-section{max-height:520px;overflow-y:auto;overscroll-behavior:contain;padding-right:4px}.live-condition{margin-top:14px;padding-top:12px;border-top:1px solid var(--zp-border-color)}.live-condition>p{margin:8px 0}.live-condition-row{display:flex;align-items:flex-start;gap:9px;padding:8px 10px;margin:5px 0;border:1px solid var(--zp-border-color);border-radius:9px;background:var(--zp-card-background-secondary);font-size:13px;line-height:1.4}.live-condition-icon{display:inline-grid;place-items:center;flex:0 0 20px;width:20px;height:20px;border-radius:50%;font-weight:800;font-size:13px}.live-condition-row.is-ok .live-condition-icon{color:var(--zp-success-color);background:color-mix(in srgb,var(--zp-success-color) 14%,transparent)}.live-condition-row.is-failed .live-condition-icon{color:var(--zp-error-color);background:color-mix(in srgb,var(--zp-error-color) 13%,transparent)}.live-condition-label{min-width:0;overflow-wrap:anywhere}:host{display:block;color:var(--zp-text-primary)}button,select,input{font:inherit}.toolbar,.filters{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:12px 14px}.toolbar button,.filters button,.actions button,.dialog button{border:0;border-radius:18px;padding:8px 12px;background:var(--zp-card-background-secondary);color:var(--zp-text-primary);cursor:pointer}.filters label{display:flex;gap:6px;align-items:center}.filters select{max-width:230px}.section{border-top:1px solid var(--zp-border-color);padding:12px 14px}.safety{padding:14px;background:color-mix(in srgb,var(--zp-warning-color) 18%,var(--zp-card-background));color:var(--zp-text-primary);color:var(--zp-text-primary);border-bottom:1px solid var(--zp-border-color)}.safety p{margin:6px 0}.section h3{font-size:15px;margin:0 0 8px}.item{padding:10px 0;border-bottom:1px solid var(--zp-border-color)}.head,.target{display:flex;justify-content:space-between;gap:8px;align-items:center}.name{font-weight:600}.muted,small{color:var(--zp-text-secondary);font-size:12px}.targets{display:grid;gap:5px;margin:8px 0}.target{font-size:13px}.actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.actions button{font-size:12px}.danger{color:var(--zp-error-color)!important}.dialog{box-sizing:border-box;width:min(760px,calc(100vw - 24px));max-width:760px;max-height:90vh;margin:auto;padding:18px;border:1px solid var(--zp-border-color);border-radius:18px;background:var(--zp-card-background);color:var(--zp-text-primary);overflow:auto}.dialog::backdrop{background:var(--ha-bottom-sheet-scrim-color,var(--mdc-dialog-scrim-color,rgba(0,0,0,.48)))}.detail-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.detail-head h3{margin:0 0 5px}.detail-info{padding:10px 0}.detail-info p{line-height:1.45}.detail-actions{padding:10px 0;border-top:1px solid var(--zp-border-color)}.detail-delete{display:flex;gap:8px;flex-wrap:wrap;border-top:1px solid var(--zp-border-color);padding-top:12px;margin-top:8px}.detail-delete .danger{color:var(--zp-error-color)!important}.dialog label{display:block;font-size:12px;margin:9px 0 4px;color:var(--zp-text-secondary)}.dialog input,.dialog select{box-sizing:border-box;width:100%;padding:8px;border:1px solid var(--zp-border-color);border-radius:8px;background:var(--zp-card-background);color:var(--zp-text-primary)}.grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}.checks{display:flex;gap:8px;flex-wrap:wrap}.checks label{display:flex;align-items:center;gap:3px}.checks input{width:auto}.target-edit{border:1px solid var(--zp-border-color);padding:10px;border-radius:9px;margin:8px 0}.label-domain-action{border:1px solid var(--zp-border-color);border-radius:8px;padding:10px;margin:8px 0}.label-domain-action textarea{width:100%;box-sizing:border-box;font-family:monospace}.label-domain-action input,.label-domain-action select{width:100%;box-sizing:border-box}.label-domain-action [hidden]{display:none}.presence-settings{border-top:1px solid var(--zp-border-color);border-bottom:1px solid var(--zp-border-color);padding:10px 0;margin:12px 0}.editor-title{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.editor-title h3{margin:0}.editor-title .muted-note{margin:4px 0 0}.editor-section{padding:14px 0;border-bottom:1px solid var(--zp-border-color)}.editor-section h4{font-size:15px;margin:0 0 10px}.advanced-conditions{margin:12px 0;border:1px solid var(--zp-border-color);border-radius:10px;padding:0 12px}.advanced-conditions>summary{cursor:pointer;list-style:none;padding:12px 0}.advanced-conditions>summary::-webkit-details-marker{display:none}.advanced-conditions>summary h4{display:inline-block;margin:0}.advanced-conditions[open]>summary{border-bottom:1px solid var(--zp-border-color)}.advanced-conditions>.editor-section:last-of-type{border-bottom:0}.secondary-action{margin-top:8px}.repeat-presets{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.repeat-presets label{display:flex;align-items:center;gap:7px;padding:10px;border:1px solid var(--zp-border-color);border-radius:9px;color:var(--zp-text-primary);font-size:13px}.repeat-presets input,.advanced-check input{width:auto}.repeat-presets input{accent-color:var(--zp-primary-color)}#customDays{margin-top:10px}#customDays[hidden],#onceDateField[hidden],#annualFixedField[hidden],#annualSeasonField[hidden],#annualModeField[hidden],#intervalWeeksField[hidden],#recurringValidityFields[hidden],#presencePeople[hidden],#sunOffsetField[hidden],#fixedTimeField[hidden]{display:none}.entity-picker-dialog{width:min(520px,calc(100vw - 24px))}.target-edit .entity-pick:not([hidden]){display:block;width:100%;text-align:left;border:1px solid var(--zp-border-color);border-radius:8px;padding:10px;background:var(--zp-card-background)}.season-date-fields{display:grid;grid-template-columns:minmax(70px,90px) minmax(90px,1fr);gap:8px;max-width:260px}.season-date-fields[hidden]{display:none}.season-date-fields>div{min-width:0}.season-date-fields input,.season-date-fields select{width:100%;box-sizing:border-box}.time-type-choices{display:grid;gap:0;margin:6px 0 12px}.time-type-choices label{display:flex;align-items:center;gap:12px;padding:12px 4px;border-bottom:1px solid var(--zp-border-color);cursor:pointer}.time-type-choices label:last-child{border-bottom:0}.time-type-choices input{width:18px;height:18px;accent-color:var(--zp-primary-color)}.time-type-choices label:has(input:checked){color:var(--zp-text-primary);font-weight:600}.time-type-choices label:has(input:checked)::before{content:'✓';color:var(--zp-primary-color);font-size:20px;order:2;margin-left:auto}.offset-control{display:flex;align-items:center;gap:10px}.offset-control input{max-width:110px}.offset-control span{font-size:12px;color:var(--zp-text-secondary)}.advanced-settings{margin:12px 0;border:1px solid var(--zp-border-color);border-radius:10px;padding:10px}.advanced-settings>summary{cursor:pointer;font-weight:600}.advanced-content{padding-top:8px}.advanced-content>.grid{margin-top:12px}.advanced-content>label{margin-top:12px}.presence-settings{margin:10px 0}.advanced-check{display:flex!important;align-items:center;gap:7px}.editor-actions{position:sticky;bottom:-18px;background:var(--zp-card-background);padding:12px 0 2px}.editor-actions{display:flex;justify-content:flex-end;gap:10px}.editor-actions #cancel-edit{background:color-mix(in srgb,var(--zp-error-color) 13%,var(--zp-card-background));color:var(--zp-error-color);border:1px solid color-mix(in srgb,var(--zp-error-color) 45%,var(--zp-border-color));font-weight:600;padding:11px 18px}.editor-actions #save{background:var(--zp-primary-color);color:var(--zp-text-on-primary);font-weight:600;padding:11px 18px}.editor-section .target-edit{background:var(--zp-card-background-secondary)}.presence-settings summary{cursor:pointer;font-weight:600}.presence-settings .presence-person{display:flex;align-items:center;gap:7px;margin:7px 0;color:var(--zp-text-primary);font-size:13px}.presence-settings .presence-person input{width:auto}.presence-advanced-zone{min-height:110px!important;padding:6px!important}.presence-advanced-zone option{padding:5px}.presence-settings .presence-person small{margin-left:auto}.target-edit button{float:right}.target-edit .value-area{clear:both}.muted-note{font-size:11px;color:var(--zp-text-secondary)}.calendar-loading{display:flex;align-items:center;gap:9px;padding:8px 0;color:var(--zp-text-secondary);font-size:12px}.calendar-loading[hidden]{display:none}.calendar-loading-spinner{width:14px;height:14px;border:2px solid var(--zp-border-color);border-top-color:var(--zp-primary-color);border-radius:50%;animation:zp-calendar-spin .8s linear infinite}@keyframes zp-calendar-spin{to{transform:rotate(360deg)}}.calendar-head,.calendar-nav,.calendar-views{display:flex;align-items:center;gap:6px}.calendar-head,.calendar-nav{justify-content:space-between}.calendar-nav{margin:10px 0}.calendar-nav strong{font-size:14px;text-align:center}.calendar-views button[aria-pressed=true]{background:var(--zp-primary-color);color:var(--zp-text-on-primary)}.cal-event{display:block;width:100%;text-align:left;border-radius:8px!important;margin:4px 0;padding:7px 9px!important;background:var(--zp-card-background-secondary)!important}.calendar-legend{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--secondary-text-color);margin:8px 0}.calendar-legend span{display:inline-flex;align-items:center;gap:5px}.calendar-legend span:before{content:'';display:inline-block;width:9px;height:9px;border-radius:2px}.armed-legend-time:before{background:var(--zp-info-color)}.armed-legend-presence:before{background:var(--zp-success-color)}.armed-legend-device:before{background:var(--zp-warning-color)}.cal-all-day-lane{border-bottom:1px solid var(--divider-color);padding:4px 0 8px;margin-bottom:8px}.cal-all-day-lane>strong{display:block;font-size:11px;color:var(--secondary-text-color);margin:2px 0 5px}.cal-event.armed-time{background:color-mix(in srgb,var(--zp-info-color) 22%,var(--zp-card-background))!important;border-left:4px solid var(--zp-info-color)!important}.cal-event.armed-presence{background:color-mix(in srgb,var(--zp-success-color) 22%,var(--zp-card-background))!important;border-left:4px solid var(--zp-success-color)!important}.cal-event.armed-device{background:color-mix(in srgb,var(--zp-warning-color) 22%,var(--zp-card-background))!important;border-left:4px solid var(--zp-warning-color)!important}.cal-event.all-day{font-weight:600}.cal-event-condition-badges{display:flex;flex-wrap:wrap;gap:3px;margin-top:4px}.cal-event-condition-badges .zp-condition-badge{display:inline-grid;place-items:center;width:22px;height:22px;padding:0;border-radius:6px;font-size:13px;background:rgba(0,0,0,.08)}.cal-event-condition-badges .zp-condition-badge>span:not([aria-hidden]){display:none}.cal-event.presence-home{background:color-mix(in srgb,var(--zp-success-color) 22%,var(--zp-card-background))!important;border-left:4px solid var(--zp-success-color)!important}.cal-event.presence-away{background:color-mix(in srgb,var(--zp-warning-color) 22%,var(--zp-card-background))!important;border-left:4px solid var(--zp-warning-color)!important}.cal-event.presence-always{background:color-mix(in srgb,var(--zp-info-color) 22%,var(--zp-card-background))!important;border-left:4px solid var(--zp-info-color)!important}.cal-event.disabled{background:color-mix(in srgb,var(--zp-disabled-color) 20%,var(--zp-card-background))!important;border-left:4px solid var(--zp-disabled-color)!important}.cal-dots i.presence-home{background:var(--zp-success-color)!important}.cal-dots i.presence-away{background:var(--zp-warning-color)!important}.cal-dots i.presence-always{background:var(--zp-info-color)!important}.cal-dots i.disabled{background:var(--zp-disabled-color)!important}.cal-status{display:inline-block;min-width:20px;font-weight:800;color:var(--zp-primary-color)}.cal-live{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;margin-right:3px;border-radius:50%;font-size:12px;font-weight:800}.cal-live.ok{color:var(--zp-success-color);background:color-mix(in srgb,var(--zp-success-color) 14%,transparent)}.cal-live.blocked{color:var(--zp-error-color);background:color-mix(in srgb,var(--zp-error-color) 12%,transparent)}.cal-live.unknown{color:var(--zp-warning-color);background:color-mix(in srgb,var(--zp-warning-color) 14%,transparent)}.cal-live.disabled{color:var(--zp-text-secondary);background:var(--zp-card-background-secondary)}.execution-row{padding:9px 0;border-bottom:1px solid var(--zp-border-color)}.execution-row b{display:block}.execution-row small{display:block;margin-top:3px;white-space:normal}.execution-status{color:var(--zp-primary-color)}.cal-event small{display:block}.cal-sun-time{display:inline-flex;align-items:center;gap:4px;vertical-align:middle}.cal-sun-time>span{font-weight:500;font-size:.9em}.cal-sun-time strong{font-weight:700}.cal-event.disabled{opacity:.5}.cal-event.excluded{opacity:.55;text-decoration:line-through;border:1px dashed var(--secondary-text-color)!important}.cal-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:5px}.cal-week-day{min-width:0;border:1px solid var(--zp-border-color);border-radius:8px;padding:6px 4px;min-height:100px}.cal-week-day.today,.cal-month-day.today{border-color:var(--zp-primary-color)}.cal-week-day>strong{display:block;text-align:center;font-size:12px}.cal-week-day .cal-event{font-size:11px;padding:5px!important}.cal-month{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:3px}.cal-month-label{text-align:center;color:var(--zp-text-secondary);font-size:11px;padding:4px}.cal-month-day{min-width:0;min-height:112px;border:1px solid var(--zp-border-color);border-radius:7px;padding:5px;background:var(--zp-card-background);color:var(--zp-text-primary);overflow:hidden}.cal-month-day>strong{display:block;text-align:right;font-size:12px;padding:0 3px 4px}.cal-month-day>strong button{border:0;background:transparent;color:inherit;padding:2px 4px;cursor:pointer}.cal-month-day.outside{opacity:.48}.cal-month-events{display:grid;gap:3px}.cal-month-day .cal-event{font-size:10px;line-height:1.25;padding:5px!important;margin:0;overflow-wrap:anywhere}.cal-month-day .cal-event small{font-size:9px;line-height:1.2}.cal-month-day .cal-status,.cal-month-day .cal-live{min-width:14px;height:14px;font-size:10px}.filters{align-items:flex-end}.filters label{flex-direction:column;align-items:flex-start;font-size:12px}.text-overview-row{padding:9px 0;border-bottom:1px solid var(--zp-border-color)}.text-overview-row>div{display:flex;align-items:center;gap:8px}.text-overview-row small{display:block;margin-top:3px}.overview-status{font-size:10px;padding:2px 7px;border-radius:10px;background:var(--zp-card-background-secondary)}.overview-status.enabled{color:var(--zp-success-color)}.overview-status.disabled{color:var(--zp-text-secondary)}.filters select{max-width:190px;min-width:120px}.cal-month{align-items:stretch}.cal-month-label{font-weight:600}.cal-month-day.today{border:2px solid var(--zp-primary-color)}.cal-dots i.live-ok{outline:2px solid var(--zp-success-color);outline-offset:1px}.cal-dots i.live-blocked{outline:2px solid var(--zp-error-color);outline-offset:1px}.cal-dots i.live-unknown{outline:2px dotted var(--zp-warning-color);outline-offset:1px}.cal-dots i.live-disabled{opacity:.35}@media(max-width:600px){.cal-week{grid-template-columns:1fr}.cal-week-day{min-height:0}.cal-week-day>strong{text-align:left}.calendar-head{align-items:flex-start;flex-direction:column}.calendar-views{width:100%}.calendar-views button{flex:1}}@media(max-width:500px){.grid{grid-template-columns:1fr}}/* Modern editor visual refresh – presentation only */ .dialog{width:min(700px,calc(100vw - 20px));max-height:min(92vh,920px);padding:22px;border:1px solid var(--zp-border-color);border-radius:22px;box-shadow:0 18px 60px rgba(0,0,0,.24)} .dialog::backdrop{background:var(--ha-bottom-sheet-scrim-color,var(--mdc-dialog-scrim-color,rgba(0,0,0,.58)));backdrop-filter:blur(3px)} .editor-title{align-items:center;padding:2px 2px 18px;margin-bottom:4px;border-bottom:1px solid var(--zp-border-color)} .editor-title h3{font-size:21px;font-weight:700;letter-spacing:-.35px} .editor-title .muted-note{font-size:13px;margin-top:5px} .editor-title>button{width:36px;height:36px;padding:0;border-radius:50%;font-size:17px;background:var(--zp-card-background-secondary)} .editor-section{margin:14px 0 0;padding:17px;border:1px solid var(--zp-border-color);border-radius:16px;background:var(--zp-card-background-secondary)} .editor-section h4{display:flex;align-items:center;gap:10px;margin:0 0 15px;font-size:15px;font-weight:700;letter-spacing:.1px} .editor-section h4::first-letter{color:var(--zp-primary-color)} .dialog label{display:block;margin:11px 0 6px;font-size:12px;font-weight:600;letter-spacing:.15px;color:var(--zp-text-secondary)} .dialog input:not([type=checkbox]):not([type=radio]),.dialog select{min-height:42px;padding:9px 12px;border:1px solid var(--zp-border-color);border-radius:11px;background:var(--zp-card-background);font-size:14px;transition:border-color .15s,box-shadow .15s} .dialog input:focus,.dialog select:focus{outline:none;border-color:var(--zp-primary-color);box-shadow:0 0 0 2px color-mix(in srgb,var(--zp-primary-color) 18%,transparent)} .grid{gap:12px} .offset-control{align-items:center} .offset-control input{max-width:125px} .target-edit{position:relative;margin:10px 0;padding:14px;border:1px solid var(--zp-border-color);border-radius:14px;background:var(--zp-card-background)!important;box-shadow:0 2px 8px rgba(0,0,0,.035)} .target-edit-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}.target-edit-head .remove{float:none}.target-edit .remove{float:right;margin:-3px -3px 4px 8px;padding:6px 10px;border-radius:9px;color:var(--zp-error-color);background:color-mix(in srgb,var(--zp-error-color) 9%,var(--zp-card-background));font-size:12px} .target-edit .entity-pick:not([hidden]){float:none;display:block;clear:both;width:100%;min-height:44px;padding:10px 12px;border-radius:11px;background:var(--zp-card-background);border:1px solid var(--zp-border-color);font-size:14px;text-align:left} .target-edit .value-area{padding-top:2px} .secondary-action{display:flex;align-items:center;justify-content:center;width:100%;min-height:42px;margin-top:12px;padding:10px 14px!important;border:1px dashed var(--zp-primary-color)!important;border-radius:12px!important;background:color-mix(in srgb,var(--zp-primary-color) 6%,var(--zp-card-background))!important;color:var(--zp-primary-color)!important;font-weight:650} .repeat-presets{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px} .repeat-presets label{min-height:44px;margin:0;padding:10px 12px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background);font-size:13px;font-weight:550;transition:border-color .15s,background .15s} .repeat-presets label:has(input:checked){border-color:var(--zp-primary-color);background:color-mix(in srgb,var(--zp-primary-color) 10%,var(--zp-card-background));color:var(--zp-text-primary)} .repeat-presets input{width:17px;height:17px;accent-color:var(--zp-primary-color)} #onceDateField{margin-top:12px;padding:12px;border-radius:12px;background:var(--zp-card-background)} #customDays{padding-top:4px} #customDays label{display:flex;align-items:center;justify-content:center;min-width:42px;min-height:38px;margin:3px;padding:7px 10px;border:1px solid var(--zp-border-color);border-radius:10px;background:var(--zp-card-background);color:var(--zp-text-primary)} #customDays input{accent-color:var(--zp-primary-color)} .advanced-settings{margin:14px 0 0;padding:14px 16px;border:1px solid var(--zp-border-color);border-radius:15px;background:var(--zp-card-background-secondary)} .advanced-settings>summary,.presence-settings summary{display:flex;align-items:center;min-height:28px;font-size:14px} .advanced-content{padding-top:12px} .presence-settings{padding:12px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background)} .presence-settings .presence-person{padding:7px 0;border-bottom:1px solid var(--zp-border-color)} .editor-actions{bottom:-22px;display:flex;justify-content:flex-end;gap:9px;margin:14px -22px -22px;padding:14px 22px 18px;border-top:1px solid var(--zp-border-color);background:var(--zp-card-background);box-shadow:0 -8px 18px rgba(0,0,0,.045)} .editor-actions #save{min-height:44px;padding:11px 22px;border-radius:12px;background:var(--zp-primary-color);color:var(--zp-text-on-primary);font-size:14px;font-weight:700;box-shadow:0 2px 8px color-mix(in srgb,var(--zp-primary-color) 25%,transparent)} .entity-picker-dialog{width:min(520px,calc(100vw - 20px))} .entity-picker-dialog .editor-title{margin-bottom:14px} .entity-picker-dialog .advanced-check{display:flex;align-items:center;gap:9px;padding:10px 12px;border:1px solid var(--zp-border-color);border-radius:11px;background:var(--zp-card-background-secondary);color:var(--zp-text-primary)} .entity-picker-dialog .advanced-check input{width:17px;height:17px;accent-color:var(--zp-primary-color)} .entity-picker-list{display:grid;gap:10px;max-height:52vh;overflow:auto;margin:12px 0}.entity-picker-floor>h4{margin:8px 0 5px;padding:7px 10px;border-radius:8px;background:var(--zp-card-background-secondary);font-size:14px}.entity-picker-room{padding:3px 0 7px 10px}.entity-picker-room h5{margin:6px 0;font-size:13px;color:var(--secondary-text-color)}.entity-picker-option{display:flex;width:100%;flex-direction:column;align-items:flex-start;gap:2px;padding:9px 11px;border:1px solid var(--zp-border-color);border-radius:9px;background:var(--zp-card-background);color:var(--primary-text-color);text-align:left;cursor:pointer}.entity-picker-option.selected{border-color:var(--primary-color);background:var(--zp-card-background-secondary)}.entity-picker-nav{min-height:54px;flex-direction:row;align-items:center;justify-content:space-between;padding:14px 15px;border-radius:14px;font-weight:650}.entity-picker-nav:after{content:\'›\';font-size:22px;color:var(--secondary-text-color)}.entity-picker-back{display:block;width:100%;padding:10px 12px;border:0;border-radius:10px;background:var(--zp-card-background-secondary);color:var(--primary-color);text-align:left;font-weight:650}.entity-picker-breadcrumb{margin:8px 2px;font-size:15px}.entity-picker-selected-summary{margin:10px 0;padding:10px 12px;border-radius:12px;background:var(--zp-card-background-secondary);color:var(--primary-text-color);font-size:14px}.entity-picker-room{padding:0;margin:0 0 18px}.entity-picker-room-title{display:flex;width:100%;align-items:center;justify-content:space-between;padding:8px 2px 10px;border:0;background:transparent;color:var(--primary-text-color);font-size:20px;font-weight:650;text-align:left;cursor:pointer}.entity-picker-room-entities{overflow:hidden;border-radius:22px;background:var(--card-background-color)}.entity-picker-entity{display:grid;grid-template-columns:42px minmax(0,1fr) auto 28px;align-items:center;gap:12px;min-height:68px;padding:10px 16px;border:0;border-bottom:1px solid var(--divider-color);border-radius:0;background:transparent}.entity-picker-entity:last-child{border-bottom:0}.entity-picker-entity.selected{background:var(--zp-card-background-secondary)}.entity-picker-icon{--mdc-icon-size:26px;color:var(--state-icon-color,var(--secondary-text-color))}.entity-picker-entity-name{font-size:16px}.entity-picker-state{color:var(--secondary-text-color);font-size:14px}.entity-picker-radio{width:20px;height:20px;border:2px solid var(--disabled-text-color);border-radius:50%}.entity-picker-entity.selected .entity-picker-radio{border:6px solid var(--primary-color)}.entity-picker-option small{color:var(--secondary-text-color);font-size:11px}.trigger-entity-option{display:flex;align-items:center;gap:10px;padding:9px 11px;border:1px solid var(--zp-border-color);border-radius:9px;background:var(--zp-card-background);cursor:pointer}.trigger-entity-option input{width:18px;height:18px;flex:0 0 auto;accent-color:var(--zp-primary-color)}.trigger-entity-option span{display:grid;gap:2px}.trigger-entity-option small{color:var(--secondary-text-color);font-size:11px}.entity-picker-dialog #trigger-picker-search{width:100%;margin:8px 0 12px} .dialog button:focus-visible{outline:2px solid var(--zp-primary-color);outline-offset:2px} @media(max-width:600px){.dialog{width:calc(100vw - 12px);max-height:94vh;padding:16px;border-radius:18px}.editor-section{padding:14px;border-radius:14px}.editor-actions{margin:14px -16px -16px;padding:12px 16px 14px}.repeat-presets{grid-template-columns:1fr 1fr}} @media(max-width:380px){.repeat-presets{grid-template-columns:1fr}.editor-title h3{font-size:19px}}.action-toolbar{display:flex;flex-direction:column;align-items:stretch;gap:4px}.action-toolbar .advanced-check{margin:0 0 4px}.action-choice:not([hidden]){display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}.action-choice-button{border:1px solid var(--zp-border-color);border-radius:8px;background:var(--zp-card-background-secondary);color:var(--zp-text-primary);padding:9px 12px;min-height:40px}.action-choice-button.selected{background:var(--zp-primary-color);border-color:var(--zp-primary-color);color:var(--zp-text-on-primary)}.range-value{display:flex;align-items:center;gap:12px}.range-value input[type=range]{flex:1;min-width:0;width:100%;accent-color:var(--zp-primary-color)}.range-value output{min-width:52px;text-align:right;font-weight:600;font-variant-numeric:tabular-nums}.value-area input[type=range]{padding:0}.grid>div{min-width:0}.dialog input[type=\"time\"],.dialog input[type=\"date\"]{display:block;box-sizing:border-box;width:100%;min-width:0;max-width:100%;padding:8px 6px;font-size:14px;-webkit-appearance:none;appearance:none}@media(max-width:600px){.grid{grid-template-columns:minmax(0,1fr)}.grid>div{min-width:0}.dialog input[type=\"time\"],.dialog input[type=\"date\"]{width:100%;max-width:100%;min-width:0;padding:8px 5px;font-size:14px}}:host([data-card-view=\"calendar\"]) .text-overview-section,:host([data-card-view=\"calendar\"]) .schedule-list-section,:host([data-card-view=\"calendar\"]) .upcoming-section,:host([data-card-view=\"calendar\"]) .history-section{display:none!important}:host([data-card-view=\"text\"]) .toolbar,:host([data-card-view=\"text\"]) .filters,:host([data-card-view=\"text\"]) .calendar,:host([data-card-view=\"text\"]) .schedule-list-section,:host([data-card-view=\"text\"]) .upcoming-section,:host([data-card-view=\"text\"]) .history-section{display:none!important}:host([data-card-view=\"schedules\"]) .calendar,:host([data-card-view=\"schedules\"]) .text-overview-section,:host([data-card-view=\"schedules\"]) .upcoming-section,:host([data-card-view=\"schedules\"]) .history-section{display:none!important}:host([data-card-view=\"upcoming\"]) .toolbar,:host([data-card-view=\"upcoming\"]) .filters,:host([data-card-view=\"upcoming\"]) .calendar,:host([data-card-view=\"upcoming\"]) .text-overview-section,:host([data-card-view=\"upcoming\"]) .schedule-list-section,:host([data-card-view=\"upcoming\"]) .history-section{display:none!important}:host([data-card-view=\"history\"]) .toolbar,:host([data-card-view=\"history\"]) .filters,:host([data-card-view=\"history\"]) .calendar,:host([data-card-view=\"history\"]) .text-overview-section,:host([data-card-view=\"history\"]) .schedule-list-section,:host([data-card-view=\"history\"]) .upcoming-section{display:none!important}".replaceAll(':host([', CARD_HOST_SELECTOR+'[').replaceAll(':host', CARD_HOST_SELECTOR);

const CARD_DESIGN_SYSTEM = `/* Theme-aware domain state colors and typography */\n:host .used-target-value.domain-light{--zp-target-state:var(--zp-state-light)}:host .used-target-value.domain-switch,:host .used-target-value.domain-input_boolean{--zp-target-state:var(--zp-state-switch)}:host .used-target-value.domain-cover{--zp-target-state:var(--zp-state-cover)}:host .used-target-value.domain-fan{--zp-target-state:var(--zp-state-fan)}:host .used-target-value.domain-media_player{--zp-target-state:var(--zp-state-media)}:host .used-target-value.domain-lock{--zp-target-state:var(--zp-state-lock)}:host .used-target-value.domain-light.target-off,:host .used-target-value.domain-switch.target-off,:host .used-target-value.domain-input_boolean.target-off{--zp-target-state:var(--zp-state-inactive)}:host .used-target-value.domain-lock.target-off{--zp-target-state:var(--zp-state-lock-open)}:host .used-target-value.domain-climate.hvac-heat{--zp-target-state:var(--zp-state-climate-heat)}:host .used-target-value.domain-climate.hvac-cool{--zp-target-state:var(--zp-state-climate-cool)}:host .used-target-value.domain-climate.hvac-auto{--zp-target-state:var(--zp-state-climate-auto)}:host .used-target-value.domain-climate.hvac-dry{--zp-target-state:var(--zp-state-climate-dry)}:host .used-target-value.domain-climate.hvac-fan_only{--zp-target-state:var(--zp-state-climate-fan)}:host .used-target-value.domain-climate.hvac-heat_cool{--zp-target-state:var(--zp-state-climate-heat-cool)}:host .used-target-value.domain-humidifier{--zp-target-state:var(--zp-state-humidifier)}:host .used-target-value.domain-vacuum{--zp-target-state:var(--zp-state-vacuum)}:host .used-target-value.domain-siren{--zp-target-state:var(--zp-state-siren)}:host .used-target-value.domain-valve{--zp-target-state:var(--zp-state-valve)}:host .used-target-value.domain-switch,:host .used-target-value.domain-input_boolean{--zp-target-state:var(--zp-state-switch)}:host .used-target-value.domain-cover{--zp-target-state:var(--zp-state-cover)}:host .used-target-value.domain-fan{--zp-target-state:var(--zp-state-fan)}:host .used-target-value.domain-media_player{--zp-target-state:var(--zp-state-media)}:host .used-target-value.domain-lock{--zp-target-state:var(--zp-state-lock)}:host .used-target-value.domain-climate{--zp-target-state:var(--zp-state-climate)}:host .used-target-value[class*="domain-"]{border-left-color:var(--zp-target-state,var(--zp-primary-color))}:host .used-target-value[class*="domain-"] .used-target-icon{color:var(--zp-target-state,var(--zp-primary-color));background:color-mix(in srgb,var(--zp-target-state,var(--zp-primary-color)) 14%,transparent)}:host button,:host input,:host select,:host textarea{font-family:var(--zp-font-body);font-size:var(--zp-font-size-s)}:host h1,:host h2,:host h3,:host h4{font-family:var(--zp-font-heading);line-height:var(--zp-line-height-condensed)}:host h1{font-size:var(--zp-font-size-2xl)}:host h2{font-size:var(--zp-font-size-xl)}:host .editor-title h3,:host .section h3{font-size:var(--zp-font-size-l)}:host .editor-section h4{font-size:var(--zp-font-size-m)}:host .muted,:host .muted-note,:host small{font-size:var(--zp-font-size-xs);line-height:var(--zp-line-height-normal)}:host h1,:host h2,:host h3,:host h4,:host .editor-title{font-family:var(--zp-font-heading);font-weight:var(--zp-font-weight-bold)}:host .muted,:host small,:host .muted-note{color:var(--zp-text-secondary)}
:host{display:block;color:var(--zp-text-primary);font-family:var(--zp-font-body);font-size:var(--zp-font-size-m);font-weight:var(--zp-font-weight-normal);line-height:var(--zp-line-height-normal);--zp-space:var(--ha-space-4,14px);--zp-radius:var(--ha-card-border-radius,var(--ha-border-radius-lg,12px));--zp-control-radius:var(--ha-border-radius-lg,18px);--zp-primary-color:var(--ha-color-fill-primary-loud-resting,var(--primary-color,#03a9f4));--zp-primary-soft:var(--ha-color-fill-primary-normal-resting,var(--primary-color,#03a9f4));--zp-success-color:var(--ha-color-fill-success-loud-resting,var(--success-color,#168447));--zp-warning-color:var(--ha-color-fill-warning-loud-resting,var(--warning-color,#b7791f));--zp-error-color:var(--ha-color-fill-danger-loud-resting,var(--error-color,#cf4545));--zp-info-color:var(--ha-color-fill-info-loud-resting,var(--info-color,var(--primary-color,#3979c6)));--zp-disabled-color:var(--ha-color-text-disabled,var(--disabled-text-color,var(--secondary-text-color,#8a8f98)));--zp-neutral-color:var(--ha-color-fill-neutral-normal-resting,var(--secondary-background-color,#e0e0e0));--zp-text-primary:var(--ha-color-text-primary,var(--primary-text-color,#212121));--zp-text-secondary:var(--ha-color-text-secondary,var(--secondary-text-color,#727272));--zp-text-on-primary:var(--ha-color-on-primary-loud,var(--text-primary-color,#fff));--zp-climate-color:var(--state-climate-heat-color,var(--warning-color,#df7138));--zp-state-climate-heat:var(--state-climate-heat-color,var(--zp-warning-color));--zp-state-climate-cool:var(--state-climate-cool-color,var(--zp-info-color));--zp-state-climate-auto:var(--state-climate-auto-color,var(--zp-success-color));--zp-state-climate-dry:var(--state-climate-dry-color,var(--zp-warning-color));--zp-state-climate-fan:var(--state-climate-fan_only-color,var(--zp-info-color));--zp-state-climate-heat-cool:var(--state-climate-heat_cool-color,var(--zp-warning-color));--zp-state-inactive:var(--state-inactive-color,var(--zp-disabled-color));--zp-state-lock-open:var(--state-lock-unlocked-color,var(--zp-error-color));--zp-state-humidifier:var(--state-humidifier-on-color,var(--zp-info-color));--zp-state-vacuum:var(--state-vacuum-active-color,var(--zp-info-color));--zp-state-siren:var(--state-siren-active-color,var(--zp-error-color));--zp-state-valve:var(--state-valve-active-color,var(--zp-info-color));--zp-state-light:var(--state-light-active-color,var(--zp-primary-color));--zp-state-switch:var(--state-switch-active-color,var(--zp-primary-color));--zp-state-cover:var(--state-cover-active-color,var(--zp-primary-color));--zp-state-fan:var(--state-fan-active-color,var(--zp-primary-color));--zp-state-media:var(--state-media_player-active-color,var(--zp-primary-color));--zp-state-lock:var(--state-lock-locked-color,var(--zp-success-color));--zp-state-climate:var(--state-climate-heat-color,var(--zp-warning-color));--zp-font-body:var(--ha-font-family-body,inherit);--zp-font-heading:var(--ha-font-family-heading,var(--ha-font-family-body,inherit));--zp-font-size-xs:var(--ha-font-size-xs,0.75rem);--zp-font-size-s:var(--ha-font-size-s,0.875rem);--zp-font-size-m:var(--ha-font-size-m,1rem);--zp-font-size-l:var(--ha-font-size-l,1.125rem);--zp-font-size-xl:var(--ha-font-size-xl,1.25rem);--zp-font-size-2xl:var(--ha-font-size-2xl,1.5rem);--zp-font-weight-normal:var(--ha-font-weight-body,var(--ha-font-weight-normal,400));--zp-font-weight-medium:var(--ha-font-weight-action,var(--ha-font-weight-medium,500));--zp-font-weight-bold:var(--ha-font-weight-heading,var(--ha-font-weight-bold,700));--zp-line-height-normal:var(--ha-line-height-normal,1.5);--zp-line-height-condensed:var(--ha-line-height-condensed,1.25);--zp-card-header-color:var(--ha-card-header-color,var(--zp-text-primary));--zp-card-header-font-family:var(--ha-card-header-font-family,var(--zp-font-heading));--zp-card-header-font-size:var(--ha-card-header-font-size,var(--zp-font-size-2xl));--zp-card-backdrop-filter:var(--ha-card-backdrop-filter,none);--zp-card-background:var(--ha-card-background,var(--card-background-color,#fff));--zp-card-background-secondary:var(--secondary-background-color,#f5f5f5);--zp-border-color:var(--ha-card-border-color,var(--divider-color,#e0e0e0));--zp-border-width:var(--ha-card-border-width,1px);--zp-card-shadow:var(--ha-card-box-shadow,var(--ha-box-shadow-s,none))}
:host .zp-condition-block{display:grid;gap:6px;margin-top:8px}:host .zp-condition-icons{display:flex;flex-wrap:wrap;gap:6px}:host .zp-condition-badge{display:inline-flex;align-items:center;gap:5px;padding:4px 8px;border:1px solid var(--zp-border-color);border-radius:999px;background:var(--zp-card-background-secondary);font-size:11px;font-weight:600;line-height:1.2}:host .zp-condition-badge>span:first-child{font-size:13px}:host .zp-schedule-meta{display:grid;grid-template-columns:minmax(118px,.8fr) minmax(0,1.4fr);gap:10px;align-items:stretch;margin:12px 0}
:host .zp-schedule-time{display:flex;align-items:center;gap:10px;min-width:0;padding:10px 12px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background-secondary)}
:host .zp-time-icon{display:grid;place-items:center;flex:0 0 34px;width:34px;height:34px;border-radius:10px;background:color-mix(in srgb,var(--zp-primary-color) 13%,transparent);color:var(--zp-primary-color);font-size:21px}
:host .zp-time-copy{display:flex;flex-direction:column;min-width:0;gap:2px}
:host .zp-time-copy small{font-size:10px;color:var(--zp-text-secondary)}
:host .zp-time-copy b{font-size:17px;line-height:1.2;overflow-wrap:anywhere}
:host .zp-schedule-repeat{display:flex;flex-direction:column;justify-content:center;gap:6px;min-width:0;padding:8px 10px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background-secondary)}
:host .zp-weekdays{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}
:host .zp-weekday{display:grid;place-items:center;min-width:0;min-height:27px;border:1px solid var(--zp-border-color);border-radius:7px;background:var(--zp-card-background);color:var(--zp-text-secondary);font-size:10px;font-weight:650}
:host .zp-weekday.active{border-color:color-mix(in srgb,var(--zp-success-color) 55%,var(--zp-border-color));background:color-mix(in srgb,var(--zp-success-color) 14%,var(--zp-card-background));color:var(--zp-success-color)}
:host .zp-repeat-label{font-size:10px;color:var(--zp-text-secondary);text-align:center}
:host .zp-weekdays.zp-once{display:flex;align-items:center}
:host .zp-once-date{display:inline-flex;align-items:center;min-height:27px;padding:0 9px;border-radius:8px;background:color-mix(in srgb,var(--zp-primary-color) 12%,var(--zp-card-background));color:var(--zp-text-primary);font-size:12px;font-weight:650}
@media(max-width:420px){:host .zp-schedule-meta{grid-template-columns:1fr;gap:7px}:host .zp-schedule-time{min-height:54px}:host .zp-schedule-repeat{padding:9px 10px}}

:host ha-card{overflow:hidden}
:host .zp-error{padding:16px}:host .used-target-value{display:flex;align-items:center;gap:10px;margin:7px 0;padding:9px 11px;border:1px solid var(--zp-border-color);border-left:4px solid var(--zp-primary-color);border-radius:10px;background:var(--zp-card-background-secondary)}:host .used-target-icon{display:grid;place-items:center;flex:0 0 30px;width:30px;height:30px;border-radius:8px;background:color-mix(in srgb,var(--zp-primary-color) 13%,transparent);font-size:16px;font-weight:800}:host .used-target-copy{display:flex;flex-direction:column;gap:2px;min-width:0}:host .used-target-copy small{font-size:9px;text-transform:uppercase;letter-spacing:.06em;color:var(--zp-text-secondary)}:host .used-target-copy b{font-size:14px;line-height:1.3;overflow-wrap:anywhere}:host .used-label-target{margin:7px 0}:host .used-label-heading{margin:0 0 5px 2px;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--zp-text-secondary)}:host .used-label-action-cards{display:grid;gap:5px}:host .used-label-action-card{margin:0;padding:7px 9px}:host .used-label-action-card .used-target-icon{font-size:17px}:host .used-target-value.on{border-left-color:var(--zp-success-color);background:color-mix(in srgb,var(--zp-success-color) 9%,var(--zp-card-background))}:host .used-target-value.on .used-target-icon{color:var(--zp-success-color)}:host .used-target-value.off{border-left-color:var(--zp-error-color);background:color-mix(in srgb,var(--zp-error-color) 9%,var(--zp-card-background))}:host .used-target-value.off .used-target-icon{color:var(--zp-error-color)}:host .used-target-value.light{border-left-color:var(--zp-warning-color);background:color-mix(in srgb,var(--zp-warning-color) 11%,var(--zp-card-background))}:host .used-target-value.light .used-target-icon{color:var(--zp-warning-color)}:host .used-target-value.climate{border-left-color:var(--zp-climate-color);background:color-mix(in srgb,var(--zp-climate-color) 10%,var(--zp-card-background))}:host .used-target-value.climate .used-target-icon{color:var(--zp-climate-color)}:host .used-target-value.cover,:host .used-target-value.fan,:host .used-target-value.media,:host .used-target-value.select,:host .used-target-value.numeric{border-left-color:var(--zp-info-color);background:color-mix(in srgb,var(--zp-info-color) 9%,var(--zp-card-background))}:host .used-target-value.cover .used-target-icon,:host .used-target-value.fan .used-target-icon,:host .used-target-value.media .used-target-icon,:host .used-target-value.select .used-target-icon,:host .used-target-value.numeric .used-target-icon{color:var(--zp-info-color)}
:host button,:host select,:host input,:host textarea{font:inherit}
:host button{min-height:36px;border:1px solid var(--zp-border-color);border-radius:var(--zp-control-radius);padding:8px 13px;background:var(--zp-card-background-secondary);color:var(--zp-text-primary);font-size:13px;font-weight:550;line-height:1.2;cursor:pointer;transition:background .15s,border-color .15s,opacity .15s}
:host button:hover:not(:disabled){border-color:var(--zp-primary-color);filter:brightness(.98)}
:host button:focus-visible,:host input:focus-visible,:host select:focus-visible,:host textarea:focus-visible{outline:2px solid var(--zp-primary-color);outline-offset:2px}
:host button:disabled{opacity:.45;cursor:not-allowed}
:host button.primary,:host .dialog .primary,:host #save,:host .season-settings button,:host .season-card-toolbar button{background:var(--zp-primary-color);border-color:var(--zp-primary-color);color:var(--zp-text-on-primary)}
:host button.danger,:host .danger{color:var(--zp-error-color)!important}
:host .toolbar,:host .filters{gap:8px;padding:12px var(--zp-space)}
:host .section{padding:14px var(--zp-space)}
:host .muted,:host .muted-note{color:var(--zp-text-secondary);line-height:1.45}
:host .dialog{box-sizing:border-box;width:min(700px,calc(100vw - 20px));max-width:700px;max-height:min(92vh,920px);margin:auto;padding:20px;border:1px solid var(--zp-border-color);border-radius:20px;background:var(--zp-card-background);color:var(--zp-text-primary);box-shadow:0 18px 60px rgba(0,0,0,.2);overflow:auto}
:host .dialog::backdrop{background:rgba(10,18,30,.55);backdrop-filter:blur(2px)}
:host .dialog input:not([type=checkbox]):not([type=radio]),:host .dialog select,:host .dialog textarea{min-height:40px;padding:9px 11px;border:1px solid var(--zp-border-color);border-radius:10px;background:var(--zp-card-background);color:var(--zp-text-primary)}
:host .access-body,:host .season-card-body,:host .used-entities-body{padding:var(--zp-space)}
:host .access-body section,:host .used-entity{border-color:var(--zp-border-color)}
:host .access-heading,:host .season-card-toolbar{gap:8px}
:host .season-settings,:host .group-selected-section,:host .group-available-section{border:1px solid var(--zp-border-color);border-radius:var(--zp-radius);background:var(--zp-card-background-secondary)}
:host .access-row,:host .season-preview-row,:host .season-day-row{border-color:var(--zp-border-color)}
@media(max-width:600px){:host .dialog{padding:16px;border-radius:16px}}
`.replaceAll(':host([', CARD_HOST_SELECTOR+'[').replaceAll(':host', CARD_HOST_SELECTOR);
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
  static getStubConfig() { return {title:'Zeitplan'}; }
  setConfig(config) { this.config = config || {}; this.dataset.cardView = this.config.card_view || 'combined'; const defaults=this.config.default_filters||{}; this._entityFilter=defaults.entity||this.config.entity||'*'; this._statusFilter=defaults.status||'*'; this._typeFilter=defaults.type||'*'; this._areaFilter=defaults.area||'*'; this._floorFilter=defaults.floor||'*'; this._groupFilter=defaults.group||'*'; this._labelFilter=defaults.label||'*'; this._filterChangesAllowed=this.config.allow_filter_changes!==false; this._usedEntityFilter=defaults.entity||'*'; this._usedStatusFilter=defaults.status||'*'; this._usedTypeFilter=defaults.type||'*'; this._usedAreaFilter=defaults.area||'*'; this._usedFloorFilter=defaults.floor||'*'; this._usedGroupFilter=defaults.group||'*'; this._usedLabelFilter=defaults.label||'*'; this._loaded = false; }
  getLocale() {
    const requested = this._hass?.locale?.language || this._hass?.language ||
      (typeof navigator !== 'undefined' ? navigator.language : 'en') || 'en';
    const language = String(requested).trim().replace('_', '-').split('-')[0].toLowerCase();
    return CARD_SUPPORTED_LOCALES.has(language) ? language : 'en';
  }
  async loadTranslations(locale = this.getLocale()) {
    const requestId = (this._translationRequestId || 0) + 1;
    this._translationRequestId = requestId;
    const fallbackPromise = loadCardTranslations('en').catch(error => {
      console?.warn?.('[ha-Zeitplan] English translations could not be loaded:', error);
      return {};
    });
    const localePromise = locale === 'en'
      ? fallbackPromise
      : loadCardTranslations(locale).catch(error => {
          console?.warn?.(`[ha-Zeitplan] ${locale} translations could not be loaded; using English fallback:`, error);
          return {};
        });
    const [fallback, localized] = await Promise.all([fallbackPromise, localePromise]);
    if (requestId !== this._translationRequestId || locale !== this._translationLocale) return;
    this._fallbackTranslations = fallback;
    this._translations = localized;
    this._translationsReady = true;
    // Translation readiness only changes presentation. Re-render existing data
    // instead of issuing a second full list request after the initial load.
    if (this._hass && this._loaded) {
      if (this.data) this.render();
      else this.refresh();
    }
  }
  t(key, params = {}) {
    const message = this._translations?.[key] ?? this._fallbackTranslations?.[key];
    if (typeof message !== 'string') {
      if (!CARD_MISSING_TRANSLATION_KEYS.has(key)) {
        CARD_MISSING_TRANSLATION_KEYS.add(key);
        console?.warn?.(`[ha-Zeitplan] Missing translation key: ${key}`);
      }
      return key;
    }
    return message.replace(/\{([a-zA-Z0-9_]+)\}/g, (placeholder, name) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : placeholder
    );
  }
  set hass(hass) {
    this._hass = hass;
    const locale = this.getLocale();
    if (locale !== this._translationLocale) {
      this._translationLocale = locale;
      this._translationsReady = false;
      this.loadTranslations(locale);
    }
    if (!this._loaded) { this._loaded = true; this._liveSignature = this.liveConditionSignature(); if ((this.config?.card_view || 'combined') === 'calendar') { this.data = this.data || {schedules: [], history: [], upcoming: [], armed_periods: [], calendar_events: []}; this._calendarLoading = true; this.render(); } this.refresh(); }
    else { const signature = this.liveConditionSignature(); if (signature !== this._liveSignature) { this._liveSignature = signature; this.refresh(); } }
  }
  connectedCallback() {
    CARD_INSTANCES.add(this);
    if (!this._resumeHandler) this._resumeHandler = () => this.handlePageResume();
    document.addEventListener('visibilitychange', this._resumeHandler);
    window.addEventListener('pageshow', this._resumeHandler);
    window.addEventListener('focus', this._resumeHandler);
    if (!this._liveRefreshTimer) this._liveRefreshTimer = setInterval(() => {
      if (this._loaded && this._hass) this.refresh();
    }, 60000);
    // Reuse the last successful response when Lovelace reconnects the card.
    // The visible calendar range is refreshed in the background; do not blank
    // the card while Home Assistant restores the dashboard.
    if (this._hasConnectedOnce && this._hass) {
      if (this.data) {
        if (typeof this.renderAutomations === 'function') this.renderAutomations();
        else this.render();
      }
      this.refresh();
    }
    this._hasConnectedOnce = true;
    if (this._calendarStartupRetryAttempt && this._hass) this.scheduleCalendarStartupRetry();
  }
  disconnectedCallback() {
    CARD_INSTANCES.delete(this);
    if (this._resumeHandler) {
      document.removeEventListener('visibilitychange', this._resumeHandler);
      window.removeEventListener('pageshow', this._resumeHandler);
      window.removeEventListener('focus', this._resumeHandler);
    }
    if (this._liveRefreshTimer) clearInterval(this._liveRefreshTimer);
    this._liveRefreshTimer = null;
    if (this._calendarStartupRetryTimer) clearTimeout(this._calendarStartupRetryTimer);
    this._calendarStartupRetryTimer = null;
  }
  handlePageResume() {
    if (!this.isConnected || !this._hass) return;
    if (document.visibilityState && document.visibilityState !== 'visible') return;
    if (this.data && !this.querySelector('dialog[open]')) this.render();
    this.refresh();
  }
  liveConditionSignature() {
    if (!this._hass) return '';
    const ids = new Set(['switch.zeitplan_urlaub', 'zone.home']);
    const visit = node => { if (!node || typeof node !== 'object') return; ['entity_id','zone_entity_id','calendar_entity_id'].forEach(key => { if (typeof node[key] === 'string') ids.add(node[key]); }); (node.children || []).forEach(visit); };
    (this.data?.schedules || []).forEach(schedule => visit(schedule.condition));
    return [...ids].sort().map(id => { const state = this._hass.states[id]; return JSON.stringify([id,state?.state,state?.attributes?.latitude,state?.attributes?.longitude]); }).join('|');
  }
  captureDisclosureState() {
    this._disclosureState=this._disclosureState||new Map();
    this.querySelectorAll('details[data-disclosure-key]').forEach(item=>{
      this._disclosureState.set(item.dataset.disclosureKey,item.open);
    });
  }
  restoreDisclosureState() {
    if(!this._disclosureState?.size)return;
    this.querySelectorAll('details[data-disclosure-key]').forEach(item=>{
      if(this._disclosureState.has(item.dataset.disclosureKey))item.open=this._disclosureState.get(item.dataset.disclosureKey);
    });
  }
  getCardSize() { return 8; }
  async ws(message) { return this._hass.callWS(message); }
  async refresh() {
    if (this._refreshing) {
      this._refreshQueued = true;
      return;
    }
    this._refreshing = true;
    this._refreshQueued = false;
    const calendarView = (this.config?.card_view || 'combined') === 'calendar';
    if (calendarView) { this._calendarLoading = true; const loading = this.querySelector('#calendar-loading'); if (loading) loading.hidden = false; }
    let requestHass = null;
    try {
      const hass = this._hass;
      requestHass = hass;
      if (!hass) return;
      const request = {type: 'zeitplan/list'};
      if ((this.config?.card_view || 'combined') === 'calendar') {
        const range = this.calendarRequestRange();
        request.calendar_start = range.start;
        request.calendar_end = range.end;
        request.calendar_only = true;
        this._calendarRangeKey = range.key;
      }
      this.data = await requestZeitplanList(hass, request);
      // A card can be rebound while a request is in flight. Never render data
      // fetched for the previous Home Assistant connection; queue a fresh
      // request for the current connection instead of waiting for manual reload.
      if (this._hass !== hass) {
        this._refreshQueued = true;
        return;
      }
      this._calendarLoading = false;
      if (this._calendarStartupRetryTimer) clearTimeout(this._calendarStartupRetryTimer);
      this._calendarStartupRetryTimer = null;
      this._calendarStartupRetryAttempt = 0;
      // Never replace the card DOM while an editor/detail dialog or native
      // entity-picker overlay is in use. HA state updates otherwise dismiss
      // the native picker on mobile Safari.
      if (this.querySelector('dialog[open]')) {
        this._pendingRender = true;
        return;
      }
      this._pendingRender = false;
      this.render();
    } catch(e) {
      if (requestHass && this._hass !== requestHass) {
        this._refreshQueued = true;
        return;
      }
      if (this.querySelector('dialog[open]')) {
        this._pendingRender = true;
        return;
      }
      const notReady = e?.code === 'not_loaded' ||
        /integration is (currently )?not loaded|zeitplan integration ist derzeit nicht geladen/i.test(String(e?.message || e));
      if ((this.config?.card_view || 'combined') === 'calendar' && notReady) {
        // The dashboard can be restored before ZeitPlan has finished setting up
        // its WebSocket handlers. Render an empty calendar immediately and
        // retry until the integration becomes available instead of showing an
        // error that remains until the next manual reload.
        this.data = this.data || {schedules: [], history: [], upcoming: [], armed_periods: [], calendar_events: []};
        this._calendarLoading = true;
        this._pendingRender = false;
        this.render();
        this.scheduleCalendarStartupRetry();
      } else {
        this._calendarLoading = false;
        this.innerHTML = '<ha-card><div style="padding:16px">'+this.t('error.integration_unavailable')+' '+esc(e.message)+'</div></ha-card>';
      }
    } finally {
      this._refreshing = false;
      if (this._refreshQueued && this.isConnected && this._hass) {
        this._refreshQueued = false;
        Promise.resolve().then(() => this.refresh());
      }
    }
  }
  scheduleCalendarStartupRetry() {
    if (this._calendarStartupRetryTimer || !this.isConnected || !this._hass) return;
    const delays = [1000, 2000, 5000, 10000, 15000];
    const delay = delays[Math.min(this._calendarStartupRetryAttempt || 0, delays.length - 1)];
    this._calendarStartupRetryAttempt = (this._calendarStartupRetryAttempt || 0) + 1;
    this._calendarStartupRetryTimer = setTimeout(() => {
      this._calendarStartupRetryTimer = null;
      if (this.isConnected && this._hass) this.refresh();
    }, delay);
  }
  sortSchedules(items) {
    const nextAt=new Map();
    for(const event of this.data?.upcoming||[]) {
      const timestamp=Date.parse(event.at);
      if(!Number.isFinite(timestamp)) continue;
      const previous=nextAt.get(event.schedule_id);
      if(previous===undefined||timestamp<previous) nextAt.set(event.schedule_id,timestamp);
    }
    return [...(items||[])].sort((a,b)=>{
      const enabled=Number(!!b.enabled)-Number(!!a.enabled);
      if(enabled) return enabled;
      const atA=nextAt.get(a.id)??Number.POSITIVE_INFINITY;
      const atB=nextAt.get(b.id)??Number.POSITIVE_INFINITY;
      if(atA!==atB) return atA-atB;
      return (a.name||'').localeCompare(b.name||'','de');
    });
  }
  stateName(id) { return this._hass.states[id]?.attributes?.friendly_name || id; }
  domainLabel(domain) { const key='component.'+domain+'.entity_component._.name';const localized=this._hass?.localize?.(key);return localized&&localized!==key?localized:domain; }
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
    const allowed=new Set(this.data?.all_entities||[]);
    return Object.keys(this._hass.states).filter(id=>{
      const domain=id.split('.')[0];
      if(['zone','sun','persistent_notification','person','device_tracker'].includes(domain)) return false;
      if(!allowed.has(id)) return false;
      if(category!=='*' && this.entityCategory(id)!==category) return false;
      if(areaId!=='*' && (this.data?.entity_areas||{})[id]!==areaId) return false;
      return advanced || predefined.includes(id) || id===selected;
    }).sort().map(id=>'<option value="'+esc(id)+'" '+(id===selected?'selected':'')+'>'+esc(this.stateName(id))+' · '+esc(id)+'</option>').join('');
  }
  filterEntitySelect(select, query) {
    if(!select) return;
    const term=(query||'').trim().toLocaleLowerCase(this.getLocale());
    [...select.options].forEach((option,index)=>{
      if(index===0&&option.value===''){option.hidden=false;return;}
      const text=(option.textContent+' '+option.value).toLocaleLowerCase(this.getLocale());
      option.hidden=!!term&&!text.includes(term);
    });
  }
  render() {
    this.captureDisclosureState();
    if(this.data?.access_configured===false) {
      this.innerHTML='<ha-card header="'+esc(this.config.title||this.t('schedule.title'))+'"><div style="padding:16px">'+this.t('access.profile_not_configured')+'</div></ha-card>';
      return;
    }
    const schedules=this.data?.schedules||[], hist=[...(this.data?.history||[])].reverse();
    const executionHistory=summarizeExecutionHistory(this.data?.history||[]);
    const safety=this.data?.engine_safety||{};
    const isAdmin=!!this.data?.access_profile?.admin;
    const permissions=this.data?.access_profile?.permissions||{};
    const canCreate=isAdmin||!!permissions.create,canEdit=isAdmin||!!permissions.edit,canDelete=isAdmin||!!permissions.delete,canToggle=isAdmin||!!permissions.toggle;
    this._accessPermissions={canCreate,canEdit,canDelete,canToggle};
    const entities=[...new Set(schedules.flatMap(s=>s.targets.map(t=>t.entity_id).filter(Boolean)))].sort();
    const selected=this._entityFilter||'*', status=this._statusFilter||'*', type=this._typeFilter||'*', area=this._areaFilter||'*', floor=this._floorFilter||'*', group=this._groupFilter||'*', label=this._labelFilter||'*';
    const matchesTargets=targets=>(targets||[]).some(target=>{if(target.label_id)return (selected==='*')&&(type==='*')&&(area==='*')&&(floor==='*')&&(group==='*')&&(label==='*'||label===target.label_id);const id=target.entity_id||'';const targetType=id.split('.')[0];const targetArea=(this.data?.entity_areas||{})[id]||'__none__';const targetFloor=(this.data?.entity_floors||{})[id]||'__none__';const targetGroups=(this.data?.entity_groups||{})[id]||[],targetLabels=(this.data?.entity_labels||{})[id]||[];return (selected==='*'||id===selected)&&(type==='*'||targetType===type)&&(area==='*'||targetArea===area)&&(floor==='*'||targetFloor===floor)&&(group==='*'||targetGroups.includes(group))&&(label==='*'||(label==='__none__'?!targetLabels.length:targetLabels.includes(label)));});
    const filtered=this.sortSchedules(schedules.filter(s=>matchesTargets(s.targets)&&(status==='*'||(status==='active'?s.enabled:!s.enabled))));
    const active=filtered.filter(s=>s.enabled).length;
    const textOverview=schedules.map(s=>{const next=(this.data?.upcoming||[]).find(e=>e.schedule_id===s.id);const targets=(s.targets||[]).map(t=>t.label_id?('Label: '+((this.data?.labels||[]).find(item=>item.label_id===t.label_id)?.name||t.label_id)):this.stateName(t.entity_id)).join(', ');return '<div class="text-overview-row"><div><b>'+esc(s.name)+'</b><span class="overview-status '+(s.enabled?'enabled':'disabled')+'">'+(s.enabled?this.t('ui.active'):this.t('ui.disabled'))+'</span></div><small>'+(next?'Nächster Termin: '+esc(new Date(next.at).toLocaleString(this.getLocale())):this.t('ui.no_preview'))+' · '+(s.targets||[]).length+' Ziel(e)</small><small>'+esc(targets)+'</small></div>';}).join('')||'<p class="muted">'+this.t('empty.no_schedules_created')+'</p>';
    const cardTitle=this.config.title||({calendar:this.t('navigation.calendar'),text:this.t('navigation.overview'),schedules:this.t('view.all_schedules'),upcoming:this.t('view.upcoming'),history:this.t('navigation.execution_log')}[this.config.card_view]||this.t('schedule.title'));
    const view=this.config.card_view||'combined';
    const showToolbar=true;
    const showFilters=['calendar','schedules','combined'].includes(view);
    const toolbarHtml=showToolbar?'<div class="toolbar">'+(['calendar','schedules','combined'].includes(view)&&canCreate?'<button id="add">＋ '+esc(this.t('wizard.title'))+'</button>':'')+'<button id="reload">↻ '+this.t('toolbar.refresh')+'</button></div>':'';
     const groupsList=this.data?.groups||[],labelList=this.data?.labels||[],locked=!this._filterChangesAllowed,disabled=locked?' disabled':'',labelFilterHtml=labelList.length?'<label>'+this.t('filter.label')+' <select id="label"'+disabled+'><option value="*">'+this.t('filter.all_labels')+'</option><option value="__none__" '+(label==='__none__'?'selected':'')+'>'+this.t('filter.no_label')+'</option>'+labelList.map(item=>'<option value="'+esc(item.label_id)+'" '+(item.label_id===label?'selected':'')+'>'+esc(item.name)+'</option>').join('')+'</select></label>':'',groupFilterHtml=groupsList.length>1?'<label>'+this.t('filter.group')+' <select id="group"'+disabled+'><option value="*">'+this.t('groups.all')+'</option>'+groupsList.map(item=>'<option value="'+esc(item.id)+'" '+(item.id===group?'selected':'')+'>'+esc(item.name)+'</option>').join('')+'</select></label>':'';const filtersHtml=showFilters?'<details class="filter-disclosure"><summary>'+this.t('filter.title')+'</summary><div class="filters"><label>'+this.t('filter.entity')+' <select id="entity"'+disabled+'><option value="*">'+this.t('filter.all_entities')+'</option>'+entities.map(id=>'<option value="'+esc(id)+'" '+(id===selected?'selected':'')+'>'+esc(this.stateName(id))+'</option>').join('')+'</select></label><label>'+this.t('filter.status')+' <select id="status"'+disabled+'><option value="*">'+this.t('filter.all')+'</option><option value="active" '+(status==='active'?'selected':'')+'>'+this.t('status.active')+'</option><option value="inactive" '+(status==='inactive'?'selected':'')+'>'+this.t('status.disabled')+'</option></select></label><label>'+this.t('filter.type')+' <select id="type"'+disabled+'><option value="*">'+this.t('filter.all_types')+'</option>'+[...new Set(entities.map(id=>id.split('.')[0]))].sort().map(value=>'<option value="'+esc(value)+'" '+(value===type?'selected':'')+'>'+esc(this.domainLabel(value))+'</option>').join('')+'</select></label><label>'+this.t('filter.area')+' <select id="area"'+disabled+'><option value="*">'+this.t('filter.all_areas')+'</option><option value="__none__" '+(area==='__none__'?'selected':'')+'>'+this.t('filter.no_area')+'</option>'+(this.data?.areas||[]).map(item=>'<option value="'+esc(item.area_id)+'" '+(item.area_id===area?'selected':'')+'>'+esc(item.name)+'</option>').join('')+'</select></label><label>'+this.t('filter.floor')+' <select id="floor"'+disabled+'><option value="*">'+this.t('filter.all_floors')+'</option><option value="__none__" '+(floor==='__none__'?'selected':'')+'>'+this.t('filter.no_floor')+'</option>'+(this.data?.floors||[]).map(item=>'<option value="'+esc(item.floor_id)+'" '+(item.floor_id===floor?'selected':'')+'>'+esc(item.name)+'</option>').join('')+'</select></label>'+groupFilterHtml+labelFilterHtml+'</div></details>':'';
    const calendarHtml=view==='calendar'?'<section class="section calendar"><div class="calendar-head"><h3>'+this.t('navigation.calendar')+'</h3><div class="calendar-views"><button data-view="day">'+this.t('calendar.day')+'</button><button data-view="week">'+this.t('calendar.week')+'</button><button data-view="month">'+this.t('calendar.month')+'</button></div></div><div class="calendar-legend"><span class="armed-legend-time">Zeit</span><span class="armed-legend-presence">Anwesenheit</span><span class="armed-legend-device">Geräte &amp; Sensoren</span></div><div id="calendar-loading" class="calendar-loading" role="status" aria-live="polite" '+(this._calendarLoading?'':'hidden')+'><span class="calendar-loading-spinner" aria-hidden="true"></span>'+esc(this.t('calendar.loading'))+'</div><div class="calendar-nav"><button id="cal-prev">‹</button><button id="cal-today">'+this.t('calendar.today')+'</button><strong id="cal-title"></strong><button id="cal-next">›</button></div><div id="calendar-body"></div></section>':'';
    const contentHtml=view==='calendar'?calendarHtml:view==='text'?'<section class="section text-overview-section"><div class="text-overview-list">'+textOverview+'</div></section>':view==='schedules'?'<div class="zp-deprecation-banner"><span class="zp-deprecation-icon">⚠</span><div><b>Diese Karte wird nicht mehr weiterentwickelt.</b><p>Bitte nutze stattdessen die <b>Automations-Karte</b> (zeitplan-automations-card). Für neue Dashboards diese Karte nicht mehr verwenden.</p></div></div><section class="section schedule-list-section"><style>.zp-schedule-accordion{display:block;margin:0 0 10px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background);overflow:hidden}.zp-schedule-accordion>summary{display:flex;align-items:center;gap:9px;padding:13px 14px;cursor:pointer;list-style:none;background:var(--zp-card-background-secondary)}.zp-schedule-accordion>summary::-webkit-details-marker{display:none}.zp-accordion-title{font-weight:650;min-width:0;flex:1;overflow-wrap:anywhere}.zp-accordion-meta{font-size:11px;color:var(--zp-text-secondary);white-space:nowrap}.zp-accordion-condition-icons{display:flex;align-items:center;gap:5px;flex-shrink:0}.zp-accordion-condition-icons .zp-condition-badge{display:inline-grid;place-items:center;width:27px;height:27px;padding:0;border-radius:8px;background:var(--zp-card-background)}.zp-accordion-condition-icons .zp-condition-badge>span:not([aria-hidden="true"]){display:none}.zp-accordion-chevron{font-size:19px;color:var(--zp-text-secondary);transition:transform .15s}.zp-schedule-accordion[open]>summary{border-bottom:1px solid var(--zp-border-color)}.zp-schedule-accordion[open] .zp-accordion-chevron{transform:rotate(180deg)}.zp-schedule-accordion-content{padding:10px 13px}.zp-schedule-accordion-content>.item{padding:0;border:0}.zp-schedule-accordion-content>.item>.head{display:none}.zp-schedule-accordion-content .muted-note:has(b:first-child){display:none}</style><div class="schedule-list">'+(filtered.length?filtered.map(s=>this.scheduleHtml(s,selected,false,true,true)).join(''):'<p class="muted">'+this.t('empty.no_schedules')+'</p>')+'</div></section>':view==='upcoming'?'<section class="section upcoming-section"><div class="upcoming-list">'+((this.data?.upcoming||[]).slice(0,40).map(e=>'<p>'+esc(new Date(e.at).toLocaleString())+' · '+esc(e.name)+' · '+e.targets.length+' Ziel(e)</p>').join('')||'<p class="muted">'+this.t('empty.no_occurrences')+'</p>')+'</div></section>':view==='history'?'<section class="section history-section">'+(isAdmin?'<div class="history-settings"><label>'+this.t('ui.retention')+' <select id="history-retention"><option value="7" '+(this.data?.history_retention_days===7?'selected':'')+'>7 Tage</option><option value="30" '+(this.data?.history_retention_days===30?'selected':'')+'>30 Tage</option><option value="90" '+(this.data?.history_retention_days===90?'selected':'')+'>90 Tage</option><option value="180" '+(this.data?.history_retention_days===180?'selected':'')+'>180 Tage</option><option value="365" '+(this.data?.history_retention_days===365?'selected':'')+'>365 Tage</option><option value="0" '+(this.data?.history_retention_days===0?'selected':'')+'>'+this.t('ui.unlimited')+'</option></select></label></div>':'')+executionHistoryHtml(executionHistory)+'</section>':'<section class="section text-overview-section"><div class="text-overview-list">'+textOverview+'</div></section><section class="section schedule-list-section"><div class="schedule-list">'+(filtered.length?filtered.map(s=>this.scheduleHtml(s,selected)).join(''):'<p class="muted">'+this.t('empty.no_schedules')+'</p>')+'</div></section><section class="section upcoming-section"><div class="upcoming-list">'+((this.data?.upcoming||[]).slice(0,40).map(e=>'<p>'+esc(new Date(e.at).toLocaleString())+' · '+esc(e.name)+' · '+e.targets.length+' Ziel(e)</p>').join('')||this.t('ui.no_occurrences'))+'</div></section>'+'<section class="section history-section">'+executionHistoryHtml(executionHistory)+'</section>';
    this.innerHTML='<ha-card header="'+esc(cardTitle)+'">'+(safety.paused?'<div class="safety"><b>⚠ '+this.t('status.execution_paused')+'</b><p>'+esc(safety.reason||this.t('ui.unknown_critical_error'))+'</p><small>Seit: '+esc(safety.since||'unbekannt')+' · Fehler: '+esc(safety.last_error||'')+'</small>'+(isAdmin?'<p><button id="safety-resume">'+this.t('safety.resume_after_review')+'</button></p>':'<p class="muted">'+this.t('safety.ask_admin_to_resume')+'</p>')+'</div>':'')+toolbarHtml+filtersHtml+contentHtml+'<dialog id="creation-wizard" class="dialog"></dialog><dialog id="dialog" class="dialog"></dialog><dialog id="event-dialog" class="dialog zp-event-dialog"></dialog><dialog id="entityPicker" class="dialog entity-picker-dialog"></dialog><style>'+CARD_STYLES+CARD_DESIGN_SYSTEM+'</style></ha-card>';
    this.restoreDisclosureState();
    const wizardStyle=document.createElement('style');wizardStyle.textContent=":host .zp-creation-wizard{width:min(520px,calc(100vw - 24px));border:1px solid var(--zp-border-color);border-radius:16px;padding:0;color:var(--primary-text-color);background:var(--card-background-color)}:host .zp-wizard-content{padding:18px}:host .zp-wizard-choices{display:grid;gap:10px}:host .zp-wizard-choices label{display:flex;align-items:flex-start;gap:10px;padding:13px;border:1px solid var(--zp-border-color);border-radius:12px;cursor:pointer}:host .zp-wizard-choices label:has(input:checked){border-color:var(--primary-color);background:var(--zp-card-background-secondary)}:host .zp-wizard-choices span{display:grid;gap:4px}:host .zp-wizard-choices small{color:var(--secondary-text-color)}:host .zp-wizard-category-list{display:grid;gap:8px}:host .zp-wizard-category{display:flex;align-items:center;gap:10px;padding:12px;border:1px solid var(--zp-border-color);border-radius:12px;cursor:pointer}:host .zp-wizard-category:has(input:checked){border-color:var(--primary-color);background:var(--zp-card-background-secondary)}:host .zp-wizard-category>span:last-child{display:grid;gap:3px}:host .zp-wizard-category small{color:var(--secondary-text-color)}:host .zp-wizard-category-icon{display:grid;place-items:center;flex:0 0 34px;height:34px;border-radius:10px;background:var(--zp-card-background-secondary);font-size:21px}:host #wizard-schedule-trigger,:host #wizard-event-trigger{display:grid;gap:10px}:host .zp-creation-wizard .zp-event-footer{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}";this.append(wizardStyle);
    const mainDialog=this.querySelector('#dialog');
    if(mainDialog) mainDialog.addEventListener('close',()=>{
      mainDialog.classList.remove('zp-home-editor');
      if(this._pendingRender && !this.querySelector('dialog[open]')) {
        this._pendingRender=false;
        this.render();
      }
    });
    const eventDialog=this.querySelector('#event-dialog');
    if(eventDialog) eventDialog.addEventListener('close',()=>{
      eventDialog.classList.remove('zp-home-editor');
      if(this._pendingRender && !this.querySelector('dialog[open]')) {
        this._pendingRender=false;
        this.render();
      }
    });
    const pickerDialog=this.querySelector('#entityPicker');
    if(pickerDialog) pickerDialog.addEventListener('close',()=>{
      if(this._pendingRender && !this.querySelector('dialog[open]')) {
        this._pendingRender=false;
        this.render();
      }
    });
    if(view==='calendar') { this._calendarDate=this._calendarDate||new Date();this._calendarView=this._calendarView||(window.matchMedia('(min-width: 1000px)').matches?'month':'week');this.renderCalendar(); }

    const reloadButton=this.querySelector('#reload');if(reloadButton)reloadButton.onclick=()=>this.refresh();
    const safetyResume=this.querySelector('#safety-resume');if(safetyResume)safetyResume.onclick=async()=>{if(confirm(this.t('confirm.resume'))){try{await this.ws({type:'zeitplan/safety_resume'});await this.refresh();}catch(e){alert(this.t('error.resume',{error:e.message}));}}};
    for(const [id,key] of [['entity','_entityFilter'],['status','_statusFilter'],['type','_typeFilter'],['area','_areaFilter'],['floor','_floorFilter'],['group','_groupFilter'],['label','_labelFilter']]){const control=this.querySelector('#'+id);if(control)control.onchange=e=>{this[key]=e.target.value;this.render();};}
    const historyRetention=this.querySelector('#history-retention');if(historyRetention)historyRetention.onchange=async e=>{try{await this.ws({type:'zeitplan/history_settings',retention_days:Number(e.target.value)});await this.refresh();}catch(err){alert(this.t('error.retention',{error:err.message}));await this.refresh();}};
    const addButton=this.querySelector('#add');if(addButton)addButton.onclick=()=>this.openCreationWizard();
    filtered.forEach(s=>{const el=this.querySelector('[data-id="'+CSS.escape(s.id)+'"]');if(!el)return;
      const toggle=el.querySelector('.toggle');if(toggle)toggle.onclick=async()=>{await this.ws({type:'zeitplan/toggle',schedule_id:s.id,enabled:!s.enabled});await this.refresh();};
      const edit=el.querySelector('.edit');if(edit)edit.onclick=()=>this.openEditor(s);
      const copy=el.querySelector('.copy');if(copy)copy.onclick=()=>{const clone=JSON.parse(JSON.stringify(s));clone.id=uid();clone.name+=' (Kopie)';this.openEditor(clone);};
      const remove=el.querySelector('.delete');if(remove)remove.onclick=async()=>{if(confirm(this.t('confirm.delete'))){await this.ws({type:'zeitplan/delete',schedule_id:s.id});await this.refresh();}};
    });
  }
  calendarRequestRange() {
    const date = new Date(this._calendarDate || new Date());
    let start, end;
    if ((this._calendarView || 'month') === 'day') {
      start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      end = new Date(start); end.setDate(end.getDate() + 1);
    } else if (this._calendarView === 'week') {
      start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
      end = new Date(start); end.setDate(end.getDate() + 7);
    } else {
      const first = new Date(date.getFullYear(), date.getMonth(), 1);
      start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7));
      end = new Date(start); end.setDate(end.getDate() + 42);
    }
    const toLocalIso = value => new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString();
    const startIso = toLocalIso(start), endIso = toLocalIso(end);
    return {start: startIso, end: endIso, key: startIso + '|' + endIso};
  }
  calendarKey(date) { return date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0'); }
  calendarDate(key) { const parts=key.split('-').map(Number);return new Date(parts[0],parts[1]-1,parts[2]); }
  weekdayShortLabels() {
    const monday = new Date(2024, 0, 1);
    return Array.from({length:7}, (_, index) => {
      const day = new Date(monday);
      day.setDate(monday.getDate() + index);
      return new Intl.DateTimeFormat(this.getLocale(), {weekday: "short"}).format(day);
    });
  }
  calendarTitle() { const d=this._calendarDate;if(this._calendarView==='month')return d.toLocaleDateString(this.getLocale(),{month:'long',year:'numeric'});if(this._calendarView==='week'){const s=new Date(d);s.setDate(s.getDate()-((s.getDay()+6)%7));const e=new Date(s);e.setDate(e.getDate()+6);return s.toLocaleDateString(this.getLocale(),{day:'2-digit',month:'short'})+' – '+e.toLocaleDateString(this.getLocale(),{day:'2-digit',month:'short',year:'numeric'});}return d.toLocaleDateString(this.getLocale(),{weekday:'long',day:'2-digit',month:'long',year:'numeric'}); }
  calendarEvents(date) {
    const dayStart=new Date(date.getFullYear(),date.getMonth(),date.getDate()),dayEnd=new Date(dayStart);dayEnd.setDate(dayEnd.getDate()+1);
    const status=this._statusFilter||'*';
    return (this.data?.armed_periods||[]).filter(period=>{
      const start=new Date(period.start),end=new Date(period.end);
      if(!(start<dayEnd&&end>dayStart))return false;
      if(status==='active'&&period.condition_snapshot)return true;
      if(status==='inactive')return false;
      return true;
    }).map(period=>({...period,_start:new Date(period.start),_end:new Date(period.end)}))
      .sort((a,b)=>a._start-b._start);
  }
  executionStatus(event) { const logs=event.execution_log||[];if(!logs.length)return new Date(event.at||event.start)<new Date()?'?':'◷';const statuses=logs.map(item=>item.status);if(statuses.includes('error')&&statuses.includes('executed'))return '✓!';if(statuses.includes('error'))return '!';if(statuses.includes('executed'))return statuses.some(status=>['skipped','aborted','stopped','cooldown','limit','time_window'].includes(status))?'✓!':'✓';if(statuses.some(status=>['skipped','aborted','stopped','cooldown','limit','time_window'].includes(status)))return '⊘';return '?'; }
  calendarConditionClass(event) { if(!event.enabled)return 'disabled';const types=new Set();const walk=node=>{if(!node||typeof node!=='object')return;if(node.type==='home'||node.type==='away')types.add(node.type);if(Array.isArray(node.children))node.children.forEach(walk);};walk(event.condition);if(types.has('home'))return 'presence-home';if(types.has('away'))return 'presence-away';return 'presence-always';}
  liveConditionClass(event) { const status=event.live_condition?.status;return status==='ok'?'live-ok':status==='blocked'?'live-blocked':status==='disabled'?'live-disabled':'live-unknown'; }
  liveConditionIcon(event) {
    const live=event.live_condition;
    if(!live||live.status==='unknown') return '<span class="cal-live unknown" title="'+this.t('calendar.live_unknown')+'">?</span>';
    if(live.status==='disabled') return '<span class="cal-live disabled" title="Zeitplan deaktiviert">⏸</span>';
    return live.ok ? '<span class="cal-live ok" title="Alle Bedingungen sind aktuell erfüllt">✓</span>' : '<span class="cal-live blocked" title="Mindestens eine Bedingung ist aktuell nicht erfüllt">✕</span>';
  }
  calendarSunIcon(type) { return type==='sunrise'||type==='sunset'?'☀️':''; }
  calendarSunIcon(type) { return type==='sunrise'||type==='sunset'?'☀️':''; }
  calendarEvent(event, calendarDate) {
    const start=event._start||new Date(event.start),end=event._end||new Date(event.end);
    const allDay=!!event.all_day;
    const time=allDay?'Ganztägig':start.toLocaleTimeString(this.getLocale(),{hour:'2-digit',minute:'2-digit'})+' – '+end.toLocaleTimeString(this.getLocale(),{hour:'2-digit',minute:'2-digit'});
    const sun=this.calendarSunIcon(event.time_type),offset=event.time_type==='fixed'?'':' ('+(event.offset>0?'+':'')+event.offset+' min)';
    const displayTime=sun?'<span class="cal-sun-time">'+sun+'<span>'+offset.trim()+'</span> <strong>'+time+'</strong></span>':time;
    const type=event.automation_type||'time';
    const colorClass=type==='presence'?'armed-presence':type==='devices_sensors'?'armed-device':'armed-time';
    const snapshot=event.condition_snapshot?'<small>Live-Bedingungen: aktueller Zustand als Momentaufnahme</small>':'';
    const execution=this.executionStatus(event);
    const executionLabels={'✓':'Ausgeführt','✓!':'Teilweise ausgeführt','!':'Fehler','⊘':'Übersprungen','?':'Ausführungsstatus unbekannt','◷':'Noch nicht ausgeführt'};
    const executionBadge='<span class="cal-status" role="img" aria-label="'+executionLabels[execution]+'" title="'+executionLabels[execution]+'">'+execution+'</span>';
    const owner=event.owner_kind==='automation'?(this.data?.automations||[]).find(a=>a.id===event.schedule_id):(this.data?.schedules||[]).find(s=>s.id===event.schedule_id);
    const condBadges=owner?(event.owner_kind==='automation'?this.conditionBadgesForAutomation(owner):this.conditionBadges(owner)):'';
    const condBadgesHtml=condBadges?'<span class="cal-event-condition-badges">'+condBadges+'</span>':'';
    return '<button class="cal-event '+colorClass+(allDay?' all-day':'')+'" data-armed-period="'+esc(event.schedule_id)+'" data-armed-kind="'+esc(event.owner_kind||'')+'" data-armed-start="'+esc(event.start)+'" data-armed-date="'+esc(calendarDate||this.calendarKey(start))+'"><b>'+executionBadge+' '+time+' · '+esc(event.name)+'</b>'+condBadgesHtml+snapshot+'</button>';
  }
  showArmedPeriodDetails(event, selectedDate) {
    const ownerKind=event.owner_kind||((this.data?.automations||[]).some(item=>item.id===event.schedule_id)?'automation':'schedule');
    if(ownerKind==='schedule') {
      const schedule=(this.data?.schedules||[]).find(item=>item.id===event.schedule_id);
      if(schedule) {
        this.openDetails(schedule,selectedDate||this.calendarKey(new Date(event.start)),event.start);
        return;
      }
    }
    const automation=(this.data?.automations||[]).find(item=>item.id===event.schedule_id);
    if(automation) {
      this.showAutomationPeriodDetails(event,automation,selectedDate);
      return;
    }
    const d=this.querySelector('#dialog');
    const start=new Date(event.start),end=new Date(event.end);
    const fmt=value=>value.toLocaleString(this.getLocale(),{dateStyle:'medium',timeStyle:'short'});
    d.innerHTML='<div class="detail-head"><div><h3>'+esc(event.name)+'</h3></div><button id="detail-close" aria-label="'+this.t('common.close')+'">✕</button></div><div class="detail-info"><p><b>Scharf von:</b><br>'+esc(fmt(start))+'</p><p><b>Bis:</b><br>'+esc(fmt(end))+'</p><p class="muted">Die zugehörige Definition ist in den aktuell geladenen Daten nicht verfügbar.</p></div>';
    if(!d.open)d.showModal();
    d.querySelector('#detail-close').onclick=()=>d.close();
  }
  showAutomationPeriodDetails(period,automation,selectedDate) {
    const d=this.querySelector('#dialog');
    const start=new Date(period.start),end=new Date(period.end);
    const fmt=value=>value.toLocaleString(this.getLocale(),{dateStyle:'medium',timeStyle:'short'});
    const triggerEventLabels={arrival:'Ankunft',departure:'Abwesenheit',first_arrival:'Erste Ankunft',last_departure:'Letzter Weggang',zone_change:'Zonenwechsel',enter_zone:'Zone betreten',leave_zone:'Zone verlassen',any_arrival:'Jemand kommt nach Hause',any_departure:'Alle verlassen das Zuhause'};
    const triggerRows=(automation.triggers||[]).map((trigger,index)=>{
      const config=trigger.config||{},type=trigger.type;
      const entityIds=config.entity_ids||[config.entity_id].filter(Boolean);
      const entities=entityIds.map(id=>this.stateName(id)).join(', ');
      const typeLabel=type==='state'?this.t('automation.trigger_state'):type==='numeric_state'?this.t('automation.trigger_sensor'):type==='presence'?this.t('automation.trigger_presence'):type;
      let detail=entities;
      if(type==='state') detail+=(config.from!==undefined||config.to!==undefined?' · '+(config.from??'*')+' → '+(config.to??'*'):'');
      if(type==='numeric_state') detail+=' · '+(config.above!==undefined?'über '+config.above:'')+(config.above!==undefined&&config.below!==undefined?' und ':'')+(config.below!==undefined?'unter '+config.below:'');
      if(type==='presence') detail+=(config.event?' · '+(triggerEventLabels[config.event]||config.event):'')+((config.zone_entity_ids||[]).length?' · Zonen: '+config.zone_entity_ids.map(id=>this.stateName(id)).join(', '):'');
      const weekdays=Array.isArray(config.weekdays)&&config.weekdays.length?config.weekdays.map(day=>DAYS[day]).filter(Boolean).join(', '):'';
      if(weekdays)detail+=' · '+weekdays;
      return '<div class="execution-row"><b>'+esc((index+1)+'. '+typeLabel)+'</b><small>'+esc(detail||'Keine weiteren Angaben')+'</small></div>';
    }).join('');
    const actionRows=(automation.actions||[]).map((action,index)=>{
      const config=action.config||{},target=config.target||(config.entity_id?{entity_id:config.entity_id,service:(config.domain||'homeassistant')+'.'+(config.service||'turn_on'),service_data:config.service_data||{}}:null);
      return '<div class="execution-row"><b>'+esc((index+1)+'. '+(action.type==='service'?'Aktion':action.type))+'</b>'+(target?this.targetValueHtml(target):'<small>'+esc(action.type)+'</small>')+(config.continue_on_error?'<small>Bei Fehlern fortfahren</small>':'')+'</div>';
    }).join('');
    const conditionRoot=automation.conditions;
    const conditionText=conditionRoot?this.conditionLabel(conditionRoot):'';
    const conditionCard=conditionText?'<div class="used-event-condition-card"><span class="used-event-condition-icon" aria-hidden="true">◇</span><span>'+esc(conditionText)+'</span></div>':'<p class="used-event-empty">Keine zusätzlichen Bedingungen</p>';
    const execution=automation.execution||{},window=execution.time_window;
    const executionRows=[
      window?'<p><b>Ausführungszeit:</b><br>'+esc(window.start)+' – '+esc(window.end)+'</p>':'<p><b>Ausführungszeit:</b><br>Ganztägig innerhalb der konfigurierten Wochentage</p>',
      execution.max_runs?'<p><b>Ausführungslimit:</b><br>'+esc(execution.max_runs)+' pro '+esc(execution.period||'Zeitraum')+'</p>':'',
      execution.cooldown_seconds?'<p><b>Abkühlzeit:</b><br>'+esc(execution.cooldown_seconds)+' Sekunden</p>':''
    ].join('');
    const type=period.automation_type==='presence'?'Anwesenheit':period.automation_type==='devices_sensors'?'Geräte & Sensoren':'Ereignis';
    const occurrenceDate=selectedDate||this.calendarKey(start),occurrenceDay=this.calendarDate(occurrenceDate),excluded=(automation.excluded_dates||[]).includes(occurrenceDate),dateLabel=occurrenceDay.toLocaleDateString(this.getLocale(),{weekday:'long',day:'2-digit',month:'long',year:'numeric'}),p=this._accessPermissions||{};
    const detailActions=(p.canToggle?'<button id="detail-toggle">'+(automation.enabled?this.t('schedule.disable'):this.t('schedule.enable'))+'</button>':'')+(p.canCreate?'<button id="detail-copy">Kopieren</button>':'')+(p.canEdit?'<button id="detail-edit">Bearbeiten</button>':'');
    const detailChanges=(p.canEdit?(excluded?'<button id="detail-restore-day">Termin wieder aktivieren</button>':'<button id="detail-delete-day" class="danger">Termin aussetzen</button>'):'')+(p.canDelete?'<button id="detail-delete-series" class="danger">Automation löschen</button>':'');
    d.innerHTML='<div class="detail-head"><div><h3>'+esc(automation.name||period.name)+'</h3><span class="muted">'+(automation.enabled?'● Aktiv':'○ Deaktiviert')+' · '+type+'</span></div><button id="detail-close" aria-label="'+this.t('common.close')+'">✕</button></div><div class="detail-info"><p><b>Dieser Termin:</b><br>'+esc(dateLabel)+(period.all_day?' · Ganztägig':' · '+esc(fmt(start))+' – '+esc(fmt(end)))+(excluded?' · <b>'+this.t('detail.skipped')+'</b>':'')+'</p><b>Auslöser</b>'+(triggerRows||'<p class="muted">Keine Auslöser konfiguriert.</p>')+'<section class="used-event-section"><h5><span>◇</span>'+esc(this.t('detail.conditions'))+'</h5><div class="used-event-condition-list">'+conditionCard+'</div></section><b>Aktionen</b>'+(actionRows||'<p class="muted">Keine Aktionen konfiguriert.</p>')+executionRows+(period.condition_snapshot?'<p class="muted-note">Dynamische Bedingungen werden mit dem aktuellen Zustand ausgewertet und bei der tatsächlichen Ausführung erneut geprüft.</p>':'')+'</div>'+(detailActions?'<div class="actions detail-actions">'+detailActions+'</div>':'')+(detailChanges?'<div class="detail-delete">'+detailChanges+'</div>':'');
    if(!d.open)d.showModal();
    d.querySelector('#detail-close').onclick=()=>d.close();
    const detailToggle=d.querySelector('#detail-toggle');if(detailToggle)detailToggle.onclick=async()=>{try{await this.ws({type:'zeitplan/automation/toggle',automation_id:automation.id,enabled:!automation.enabled});d.close();await this.refresh();}catch(e){alert(this.t('error.toggle',{error:e.message}));}};
    const detailCopy=d.querySelector('#detail-copy');if(detailCopy)detailCopy.onclick=()=>{const copy=JSON.parse(JSON.stringify(automation));copy.id=uid();copy.name+=' (Kopie)';copy.excluded_dates=[];d.close();this.openEventEditor(copy);};
    const detailEdit=d.querySelector('#detail-edit');if(detailEdit)detailEdit.onclick=()=>{d.close();this.openEventEditor(automation);};
    const deleteDay=d.querySelector('#detail-delete-day');if(deleteDay)deleteDay.onclick=async()=>{if(!confirm(this.t('confirm.exclude',{date:dateLabel})))return;try{await this.ws({type:'zeitplan/automation/exclude_occurrence',automation_id:automation.id,date:occurrenceDate});d.close();await this.refresh();}catch(e){alert(this.t('error.exclude',{error:e.message}));}};
    const restoreDay=d.querySelector('#detail-restore-day');if(restoreDay)restoreDay.onclick=async()=>{try{await this.ws({type:'zeitplan/automation/include_occurrence',automation_id:automation.id,date:occurrenceDate});d.close();await this.refresh();}catch(e){alert(this.t('error.restore',{error:e.message}));}};
    const deleteSeries=d.querySelector('#detail-delete-series');if(deleteSeries)deleteSeries.onclick=async()=>{if(!confirm(this.t('confirm.series',{name:automation.name})))return;try{await this.ws({type:'zeitplan/automation/delete',automation_id:automation.id});d.close();await this.refresh();}catch(e){alert(this.t('error.delete',{error:e.message}));}};
  }
  renderCalendar() {
    const loading=this.querySelector('#calendar-loading');if(loading)loading.hidden=!this._calendarLoading;
    const d=new Date(this._calendarDate),today=this.calendarKey(new Date()),view=this._calendarView,body=this.querySelector('#calendar-body');
    const range = this.calendarRequestRange();
    if (this._calendarRangeKey && this._calendarRangeKey !== range.key) {
      this.data = {...(this.data || {}), armed_periods: [], calendar_events: []};
      this._calendarRangeKey = range.key;
      this.renderCalendarEmptyRange?.();
      this.refresh();
    }
    this.querySelector('#cal-title').textContent=this.calendarTitle();
    this.querySelectorAll('[data-view]').forEach(button=>{button.setAttribute('aria-pressed',String(button.dataset.view===view));button.onclick=()=>{this._calendarView=button.dataset.view;this.renderCalendar();};});
    this.querySelector('#cal-prev').onclick=()=>this.shiftCalendar(-1);this.querySelector('#cal-next').onclick=()=>this.shiftCalendar(1);this.querySelector('#cal-today').onclick=()=>{this._calendarDate=new Date();this.renderCalendar();};
    if(view==='day'){const events=this.calendarEvents(d),allDay=events.filter(e=>e.all_day),timed=events.filter(e=>!e.all_day);body.innerHTML=(allDay.length?'<div class="cal-all-day-lane"><strong>Ganztägig scharf</strong>'+allDay.map(e=>this.calendarEvent(e,this.calendarKey(d))).join('')+'</div>':'')+(timed.length?'<div class="cal-timed-lane">'+timed.map(e=>this.calendarEvent(e,this.calendarKey(d))).join('')+'</div>':'')+(!events.length&&!this._calendarLoading?'<p class="muted">Keine scharfen Automationen an diesem Tag.</p>':'');}
    else if(view==='week'){const start=new Date(d);start.setDate(start.getDate()-((start.getDay()+6)%7));body.innerHTML='<div class="cal-week">'+Array.from({length:7},(_,i)=>{const day=new Date(start);day.setDate(start.getDate()+i);const key=this.calendarKey(day),events=this.calendarEvents(day);const allDay=events.filter(e=>e.all_day),timed=events.filter(e=>!e.all_day);return '<div class="cal-week-day '+(key===today?'today':'')+'"><strong><button data-cal-date="'+key+'">'+DAYS[i]+' '+day.getDate()+'.</button></strong>'+(allDay.length?'<div class="cal-all-day-lane">'+allDay.map(e=>this.calendarEvent(e,key)).join('')+'</div>':'')+(timed.length?'<div class="cal-timed-lane">'+timed.map(e=>this.calendarEvent(e,key)).join('')+'</div>':'')+(!events.length?'<span class="muted">–</span>':'')+'</div>';}).join('')+'</div>';}
    else {const first=new Date(d.getFullYear(),d.getMonth(),1),offset=(first.getDay()+6)%7,start=new Date(first);start.setDate(1-offset);const labels=this.weekdayShortLabels().map(day=>'<div class="cal-month-label">'+day+'</div>').join('');const cells=Array.from({length:42},(_,i)=>{const day=new Date(start);day.setDate(start.getDate()+i);const key=this.calendarKey(day),events=this.calendarEvents(day);return '<div class="cal-month-day '+(day.getMonth()===d.getMonth()?'':'outside')+' '+(key===today?'today':'')+'"><strong><button data-cal-date="'+key+'">'+day.getDate()+'</button></strong><div class="cal-month-events">'+(events.length?events.map(event=>this.calendarEvent(event,key)).join(''):'<span class="muted">–</span>')+'</div></div>';}).join('');body.innerHTML='<div class="cal-month">'+labels+cells+'</div>';}
    body.querySelectorAll('[data-cal-date]').forEach(button=>button.onclick=()=>{this._calendarDate=this.calendarDate(button.dataset.calDate);this._calendarView='day';this.renderCalendar();});
    body.querySelectorAll('[data-armed-period]').forEach(button=>button.onclick=()=>{const event=(this.data?.armed_periods||[]).find(item=>item.schedule_id===button.dataset.armedPeriod&&item.start===button.dataset.armedStart&&(!button.dataset.armedKind||item.owner_kind===button.dataset.armedKind));if(event)this.showArmedPeriodDetails(event,button.dataset.armedDate);});
  }
  shiftCalendar(direction) { const d=new Date(this._calendarDate);if(this._calendarView==='month')d.setMonth(d.getMonth()+direction);else if(this._calendarView==='week')d.setDate(d.getDate()+7*direction);else d.setDate(d.getDate()+direction);this._calendarDate=d;this.renderCalendar(); }
  presenceEntities() {
    const all=this.data?.location_entities||[];
    return all.filter(item=>item.entity_id?.startsWith('person.')).slice().sort((a,b)=>(a.name||a.entity_id).localeCompare(b.name||b.entity_id,'de'));
  }
  presenceAdvancedEntities() {
    const all=this.data?.location_entities||[];
    return all.filter(item=>item.domain==='person'||item.domain==='device_tracker').slice().sort((a,b)=>(a.name||a.entity_id).localeCompare(b.name||b.entity_id,'de'));
  }
  presenceAndLeaves(node) {
    if(!node) return [];
    if(node.operator==='and') return (node.children||[]).flatMap(child=>this.presenceAndLeaves(child));
    return [node];
  }
  presenceAdvancedInfo(node) {
    if(!node) return null;
    const leaves=this.presenceAndLeaves(node).filter(item=>item?.type==='zone');
    if(!leaves.length||!leaves.every(item=>typeof item.entity_id==='string'&&(typeof item.zone_entity_id==='string'||Array.isArray(item.zone_entity_ids)))) return null;
    return leaves.map(item=>({entity_id:item.entity_id,zone_entity_ids:Array.isArray(item.zone_entity_ids)?item.zone_entity_ids.slice():(item.zone_entity_id?[item.zone_entity_id]:[]),invert:!!item.invert}));
  }
  presenceConditionInfo(node) {
    if(!node) return null;
    const groups=this.presenceAndLeaves(node);
    const presenceGroups=groups.filter(item=>item&&(['home','away'].includes(item.type)||(item.operator==='or'&&(item.children||[]).length>0&&(item.children||[]).every(child=>child&&['home','away'].includes(child.type)&&typeof child.entity_id==='string'))));
    if(!presenceGroups.length) return null;
    const types=new Set(presenceGroups.flatMap(item=>item.operator==='or'?(item.children||[]).map(child=>child.type):[item.type]));
    if(types.size!==1) return null;
    const type=[...types][0];
    const ids=[...new Set(presenceGroups.flatMap(item=>item.operator==='or'?(item.children||[]).map(child=>child.entity_id):[item.entity_id]))];
    if(!ids.length||ids.some(id=>typeof id!=='string')) return null;
    if(presenceGroups.length===1&&presenceGroups[0].operator==='or') {
      if(type==='home') return {mode:'any_home',entityIds:ids};
      return null;
    }
    if(type==='home') return {mode:ids.length===1?'any_home':'all_home',entityIds:ids};
    return {mode:'none_home',entityIds:ids};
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
  findConditionType(node, type) {
    if(!node) return null;
    if(node.type===type) return node;
    if(node.operator==='and'||node.operator==='or') {
      for(const child of node.children||[]) { const found=this.findConditionType(child,type); if(found)return found; }
    }
    return null;
  }
  removeConditionTypes(node, types) {
    if(!node) return null;
    if(types.includes(node.type)) return null;
    if(node.operator==='and'||node.operator==='or') {
      const children=(node.children||[]).map(child=>this.removeConditionTypes(child,types)).filter(Boolean);
      if(!children.length)return null;
      if(children.length===1)return children[0];
      return {...node,children};
    }
    return node;
  }
  binaryConditionEntities() {
    return Object.keys(this._hass?.states||{}).filter(id=>['input_boolean','binary_sensor'].includes(id.split('.')[0])).sort().map(entity_id=>({entity_id,name:this.stateName(entity_id)}));
  }
  conditionLabel(node) {
    if(!node) return this.t('condition.none');
    if(Array.isArray(node)) return node.map(child=>this.conditionLabel(child)).filter(Boolean).join('; ')||this.t('condition.none');
    if(typeof node!=='object') return this.t('condition.advanced');
    const info=this.presenceConditionInfo(node);
    if(info) {
      const names=info.entityIds.map(id=>this.stateName(id)).join(', ');
      return this.t(info.mode==='any_home'?'condition.any_home':info.mode==='all_home'?'condition.all_home':'condition.none_home',{names});
    }
    const operator=node.operator||(['and','or'].includes(node.condition)?node.condition:['and','or'].includes(node.type)?node.type:null);
    const children=Array.isArray(node.children)?node.children:Array.isArray(node.conditions)?node.conditions:[];
    if(operator==='and'||operator==='or') {
      const labels=children.map(child=>this.conditionLabel(child)).filter(Boolean);
      return labels.length?this.t(operator==='and'?'condition.and':'condition.or',{conditions:labels.join('; ')}):this.t('condition.advanced');
    }
    const type=node.type||node.condition||'';
    if(type==='home'||type==='away') return this.stateName(node.entity_id)+' '+(type==='home'?this.t('condition.home'):this.t('condition.away'));
    if(type==='zone') {
      const zones=Array.isArray(node.zone_entity_ids)&&node.zone_entity_ids.length?node.zone_entity_ids:[node.zone_entity_id].filter(Boolean);
      return this.stateName(node.entity_id)+' '+this.t(node.invert?'condition.zone_not':'condition.zone_any',{zones:zones.map(id=>this.stateName(id)).join(', ')});
    }
    if(type==='state') return this.stateName(node.entity_id)+' hat den Zustand '+(node.state??this.t('condition.advanced'));
    if(type==='numeric_state') {
      const bounds=[];
      if(node.above!==undefined) bounds.push('über '+node.above);
      if(node.below!==undefined) bounds.push('unter '+node.below);
      if(node.equal!==undefined) bounds.push('gleich '+node.equal);
      return this.stateName(node.entity_id)+' '+(bounds.join(' und ')||this.t('condition.advanced'));
    }
    if(type==='template') return 'Template: '+(node.value_template||node.template||this.t('condition.advanced'));
    if(type==='time') {
      const detail=(node.after?'ab '+node.after:'')+(node.before?(node.after?' · ':'')+'bis '+node.before:'');
      return detail?'Zeitfenster '+detail:this.t('condition.advanced');
    }
    if(type==='sun') {
      const detail=(node.after?'nach '+node.after:'')+(node.before?(node.after?' · ':'')+'vor '+node.before:'');
      return detail?'Sonnenstand '+detail:this.t('condition.advanced');
    }
    if(type==='calendar') return (node.invert?'Kein ':'')+(node.calendar_match==='title'?'Termin „'+node.calendar_title+'“':'Termin')+' im Kalender '+this.stateName(node.calendar_entity_id)+' (zum Ausführungszeitpunkt)';
    if(type==='vacation') return node.vacation_mode==='outside'?this.t('editor.only_outside_vacation'):this.t('editor.only_during_vacation');
    if(type==='binary') {
      const inverted=!!node.invert||node.state==='off';
      return this.stateName(node.entity_id)+' '+this.t(inverted?'condition.binary_not':'condition.binary_yes');
    }
    if(type==='season') {
      const season=node.season||{};
      const days=this.data?.season_days||[];
      const endpoint=side=>{
        const anchor=season[side+'_anchor'];
        if(anchor==='fixed') {
          const value=season[side+'_date'];
          return value?String(value).split('-').reverse().join('.'):this.t('condition.advanced');
        }
        const name=days.find(day=>day.id===anchor)?.name||anchor||this.t('condition.advanced');
        const offset=Number(season[side+'_offset_days']||0);
        return name+(offset?(offset>0?' +':' ')+offset+' Tage':'');
      };
      return 'Saisonzeitraum '+endpoint('start')+' bis '+endpoint('end')+((node.invert||season.invert)?' · außerhalb des Zeitraums':' · innerhalb des Zeitraums');
    }
    return this.t('condition.advanced');
  }

  conditionBadgesForAutomation(automation) {
    const types=new Set();
    const visit=node=>{
      if(!node||typeof node!=='object') return;
      if(Array.isArray(node)) { node.forEach(visit); return; }
      const operator=node.operator||(['and','or'].includes(node.condition)?node.condition:['and','or'].includes(node.type)?node.type:null);
      if(operator==='and'||operator==='or') {
        (Array.isArray(node.children)?node.children:Array.isArray(node.conditions)?node.conditions:[]).forEach(visit);
        return;
      }
      const type=node.type||node.condition||'';
      if(['state','numeric_state','template','binary'].includes(type)) types.add('external');
      else if(['zone','home','away'].includes(type)) types.add('presence');
      else if(type==='time'||type==='sun') types.add('time');
      else if(type==='calendar') types.add('calendar');
      else if(type==='vacation') types.add('vacation');
      else if(type==='season') types.add('season');
      (Array.isArray(node.children)?node.children:Array.isArray(node.conditions)?node.conditions:[]).forEach(visit);
    };
    visit(automation?.conditions);
    const map=[
      ['presence','🏠',this.t('badge.presence')],
      ['time','🕐','Zeitfenster'],
      ['external','🔗',this.t('badge.binary')],
      ['calendar','📅',this.t('badge.calendar')],
      ['vacation','🧳',this.t('badge.vacation')],
      ['season','🌿',this.t('badge.season')]
    ];
    return map.filter(([key])=>types.has(key)).map(([,icon,label])=>'<span class="zp-condition-badge" title="'+label+'" aria-label="'+label+'"><span aria-hidden="true">'+icon+'</span><span>'+label+'</span></span>').join('');
  }

  conditionBadges(schedule) {
    const types=new Set();
    const visit=node=>{
      if(!node||typeof node!=='object') return;
      if(node.operator==='and'||node.operator==='or') { (node.children||[]).forEach(visit); return; }
      if(['home','away','zone'].includes(node.type)) types.add('presence');
      else if(node.type==='vacation') types.add('vacation');
      else if(node.type==='calendar') types.add('calendar');
      else if(['state','binary'].includes(node.type)) types.add('external');
    };
    visit(schedule?.condition);
    if(schedule?.season) types.add('season');
    const badges=[['presence','🏠',this.t('badge.presence')],['vacation','🧳',this.t('badge.vacation')],['external','🔗',this.t('badge.binary')],['calendar','📅',this.t('badge.calendar')],['season','🌿',this.t('badge.season')]];
    return badges.filter(([key])=>types.has(key)).map(([,icon,label])=>'<span class="zp-condition-badge" title="'+label+'" aria-label="'+label+'"><span aria-hidden="true">'+icon+'</span><span>'+label+'</span></span>').join('');
  }
  targetValueHtml(target) {
    const entityId=target.entity_id||'',domain=entityId.split('.')[0],service=target.service||'',data=target.service_data||{};
    if(target.label_id){const label=(this.data?.labels||[]).find(item=>item.label_id===target.label_id);const configured=Object.entries(target.label_actions||{}).sort(([a],[b])=>a.localeCompare(b,'de'));const domainIcons={climate:'🌡️',light:'💡',switch:'🔌',input_boolean:'🔘',cover:'🪟',fan:'🌀',media_player:'🔊',lock:'🔒',scene:'🎬',script:'📜',button:'🔘',number:'🔢',input_number:'🔢',select:'📋',input_select:'📋',input_text:'✏️'};const cards=configured.length?configured.map(([actionDomain,action])=>{const title=action?.action==='none'?this.t('target.no_action'):(action?.value_label||action?.service||'—');return '<div class="used-target-value used-label-action-card neutral"><span class="used-target-icon" aria-hidden="true">'+(domainIcons[actionDomain]||'⚙️')+'</span><span class="used-target-copy"><small>'+esc(actionDomain)+'</small><b>'+esc(title)+'</b></span></div>';}).join(''):'<div class="used-target-value used-label-action-card neutral"><span class="used-target-icon" aria-hidden="true">🏷️</span><span class="used-target-copy"><small>Aktion</small><b>'+esc(service==='homeassistant.turn_off'?this.t('entity.off'):this.t('entity.on'))+'</b></span></div>';return '<div class="used-label-target"><div class="used-label-heading">Label: '+esc(label?.name||target.label_id)+'</div><div class="used-label-action-cards">'+cards+'</div></div>';}
    const value=key=>data[key]!==undefined&&data[key]!==null?data[key]:null;
    let label=target.value_label||service,kind='neutral',icon='◆';
    if(service.endsWith('.turn_on')){label=this.t('entity.on');kind='on';icon=domain==='light'?'☀':'●';}
    else if(service.endsWith('.turn_off')){label=this.t('entity.off');kind='off';icon='○';}
    if(domain==='light'&&value('brightness_pct')!==null){label='EIN · Helligkeit '+value('brightness_pct')+' %';kind='light';icon='☀';}
    if(domain==='climate'){
      if(service==='climate.set_temperature'&&value('temperature')!==null){label='Solltemperatur '+value('temperature')+' °C';kind='climate';icon='♨';}
      else if(service==='climate.set_hvac_mode'&&value('hvac_mode')!==null){label='Betriebsart: '+value('hvac_mode');kind='climate';icon='♨';}
    }
    if(domain==='cover'){
      if(service==='cover.open_cover'){label=this.t('entity.open');kind='cover';icon='↥';}
      else if(service==='cover.close_cover'){label=this.t('entity.close');kind='off';icon='↧';}
      else if(service==='cover.stop_cover'){label=this.t('entity.stop');kind='neutral';icon='Ⅱ';}
      else if(service==='cover.set_cover_position'&&value('position')!==null){label='Position '+value('position')+' %';kind='cover';icon='↕';}
    }
    if(domain==='fan'){
      if(service==='fan.set_percentage'&&value('percentage')!==null){label='Drehzahl '+value('percentage')+' %';kind='fan';icon='◉';}
      else if(service==='fan.set_preset_mode'&&value('preset_mode')!==null){label='Modus: '+value('preset_mode');kind='fan';icon='◉';}
    }
    if(domain==='media_player'&&service==='media_player.volume_set'&&value('volume_level')!==null){label='Lautstärke '+Math.round(Number(value('volume_level'))*100)+' %';kind='media';icon='♪';}
    if(domain==='lock'){
      if(service==='lock.lock'){label=this.t('entity.locked');kind='on';icon='🔒';}
      else if(service==='lock.unlock'){label=this.t('entity.unlocked');kind='off';icon='🔓';}
    }
    if(['number','input_number'].includes(domain)&&value('value')!==null){label='Sollwert '+value('value');kind='numeric';icon='↗';}
    if(['select','input_select'].includes(domain)&&value('option')!==null){label='Auswahl: '+value('option');kind='select';icon='◆';}
    if(domain==='input_text'&&value('value')!==null){label='Text: '+value('value');kind='select';icon='✎';}
    const hvacMode=String(value('hvac_mode')||'').toLowerCase().replace(/[^a-z0-9_-]/g,'');const stateClasses=' domain-'+domain+' target-'+kind+(hvacMode?' hvac-'+hvacMode:'');return '<div class="used-target-value '+kind+stateClasses+'"><span class="used-target-icon" aria-hidden="true">'+icon+'</span><span class="used-target-copy"><small>'+esc(this.stateName(entityId))+'</small><b>'+esc(label)+'</b></span></div>';
  }
  liveConditionHtml(schedule) {
    if(!schedule?.condition&&!schedule?.season) return '';
    const events=(this.data?.calendar_events||[])
      .filter(item=>item.schedule_id===schedule.id&&!item.deleted&&item.at&&Number.isFinite(new Date(item.at).getTime()))
      .sort((a,b)=>new Date(a.at)-new Date(b.at));
    const now=Date.now();
    const event=events.find(item=>new Date(item.at).getTime()>=now)||events[events.length-1];
    const live=event?.live_condition;
    const status=live?.status==='disabled'?'⏸ '+this.t('detail.schedule_disabled')
      :live?.status==='unknown'?'? '+this.t('detail.check_unavailable')
      :live?.ok===true?'✓ '+this.t('detail.all_met_now')
      :live?'✕ '+this.t('detail.not_met_now')
      :'? Für diesen Termin liegt noch keine aktuelle Bedingungsprüfung vor';
    const rows=(live?.details||[]).map(item=>'<div class="live-condition-row '+(item.ok?'is-ok':'is-failed')+'"><span class="live-condition-icon" aria-hidden="true">'+(item.ok?'✓':'✕')+'</span><span class="live-condition-label">'+esc(item.label)+'</span></div>').join('');
    const timing=event?.at?' <span class="muted-note">· Prüfung für '+esc(new Date(event.at).toLocaleString(this.getLocale()))+'</span>':'';
    return '<section class="live-condition"><p><b>'+status+'</b>'+timing+'</p>'+(rows||'<p class="muted-note">Für diesen Zeitplan liegen noch keine einzelnen Prüfergebnisse vor.</p>')+'</section>';
  }
  scheduleHtml(s,filter='*',showDetails=false,showLiveCondition=false,accordion=false) {
    const targets=(s.targets||[]).filter(t=>filter==='*'||t.entity_id===filter||t.label_id===filter);
    const p=this._accessPermissions||{};
    const actions=(p.canToggle?'<button class="toggle">'+(s.enabled?this.t('schedule.disable'):this.t('schedule.enable'))+'</button>':'')+(p.canEdit?'<button class="edit">Bearbeiten</button>':'')+(p.canCreate?'<button class="copy">Kopieren</button>':'')+(p.canDelete?'<button class="delete danger">Löschen</button>':'');
    const weekdayIndexes=Array.isArray(s.weekdays)?s.weekdays:[];
    const repeatLabel=this.t('schedule.repeat',{count:s.interval_weeks||1});
    const annualSeasonDay=(this.data?.season_days||[]).find(item=>item.id===s.season_day_id);
    const annualPreview=(this.data?.season_preview||[]).find(item=>item.id===s.season_day_id);
    const annualDisplay=s.annual_mode==='fixed'&&s.annual_date?s.annual_date.split('-').reverse().join('.'):annualSeasonDay?.name||s.season_day_id||this.t('schedule.annual');
    const weekdayHtml=s.repeat_type==='once'
      ? '<div class="zp-weekdays zp-once"><span class="zp-once-date">▣ '+esc(s.start_date||this.t('schedule.open_date'))+'</span></div>'
      : s.repeat_type==='annual'
        ? '<div class="zp-weekdays zp-once"><span class="zp-once-date">↻ '+esc(annualDisplay)+'</span></div><span class="zp-repeat-label">'+esc(this.t('schedule.annual'))+(s.annual_mode==='fixed'?'':annualPreview?.date?' · '+esc(annualPreview.date):'')+'</span>'
        : '<div class="zp-weekdays">'+this.weekdayShortLabels().map((day,index)=>'<span class="zp-weekday'+(weekdayIndexes.includes(index)?' active':'')+'">'+day+'</span>').join('')+'</div><span class="zp-repeat-label">'+esc(repeatLabel)+'</span>';
    const validity='Gültig: ab '+(s.start_date||'—')+(s.end_date?' bis '+s.end_date:' · ohne Enddatum');
    const season=s.season;
    const anchorName=id=>(this.data?.season_days||[]).find(day=>day.id===id)?.name||id;
    const seasonText=season?((season.start_anchor==='fixed'?(season.start_date||'01-01').split('-').reverse().join('.') : anchorName(season.start_anchor))+(Number(season.start_offset_days||0)?' '+(season.start_offset_days>0?'+':'')+season.start_offset_days+' Tage':'')+' bis '+(season.end_anchor==='fixed'?(season.end_date||'12-31').split('-').reverse().join('.') : anchorName(season.end_anchor))+(Number(season.end_offset_days||0)?' '+(season.end_offset_days>0?'+':'')+season.end_offset_days+' Tage':'')+(season.invert?' · außerhalb des Zeitraums':' · innerhalb des Zeitraums')):'';
    const timeIcon=s.time_type==='fixed'?'◷':s.time_type==='sunset'?'☾':'☀';
    const timeLabel=s.time_type==='fixed'?this.t('editor.time'):s.time_type==='sunset'?this.t('schedule.sunset'):this.t('schedule.sunrise');
    const timeValue=s.time_type==='fixed'?(s.time||'—'):(timeLabel+' '+(Number(s.offset)>0?'+':'')+(s.offset||0)+' Min.');
    const condition=s.condition?this.conditionLabel(s.condition):this.t('schedule.no_conditions');
    const conditionBadges=this.conditionBadges(s);
    const otherTargets=showDetails?(s.targets||[]).filter(t=>t.entity_id!==filter&&t.label_id!==filter):[];
    const otherTargetsHtml=otherTargets.length?'<details class="used-other-targets"><summary><span>'+otherTargets.length+' weitere Entitäten</span><span class="used-other-chevron" aria-hidden="true">⌄</span></summary><div class="used-other-targets-list">'+otherTargets.map(t=>this.targetValueHtml(t)).join('')+'</div></details>':'';
    const content='<section class="item" data-id="'+esc(s.id)+'"><div class="head"><span class="name">'+esc(s.name)+'</span><span class="muted">'+(s.enabled?'● Aktiv':'○ Deaktiviert')+'</span></div><div class="zp-schedule-meta"><div class="zp-schedule-time"><span class="zp-time-icon" aria-hidden="true">'+timeIcon+'</span><span class="zp-time-copy"><small>'+esc(timeLabel)+'</small><b>'+esc(timeValue)+'</b></span></div><div class="zp-schedule-repeat">'+weekdayHtml+'</div></div>'+(showDetails?'<div class="used-target-slot">'+targets.map(t=>this.targetValueHtml(t)).join('')+'</div>':'')+otherTargetsHtml+'<div class="muted">'+esc(validity)+'</div><div class="targets">'+targets.map(t=>'<div class="target">'+this.targetValueHtml(t)+'</div>').join('')+'</div><div class="zp-condition-block">'+(conditionBadges?'<div class="zp-condition-icons">'+conditionBadges+'</div>':'')+(showLiveCondition?this.liveConditionHtml(s):'<div class="muted-note"><b>Bedingungen:</b> '+esc(condition)+'</div>')+'</div>'+(seasonText?'<div class="muted-note"><b>Saison / Zeitraum:</b> '+esc(seasonText)+'</div>':'')+'<div class="muted-note">'+(s.targets.length>1?'Gemeinsamer Zeitplan · '+s.targets.length+' Entitäten':'Einzelne Zielentität')+'</div>'+(actions?'<div class="actions">'+actions+'</div>':'')+'</section>';
    if(!accordion) return content;
    const iconBadges=conditionBadges?'<span class="zp-accordion-condition-icons">'+conditionBadges+'</span>':'';
    return '<details class="zp-schedule-accordion" data-disclosure-key="schedule:'+esc(s.id)+'"><summary><span class="zp-accordion-title">'+esc(s.name)+'</span><span class="zp-accordion-meta">'+(s.enabled?'● Aktiv':'○ Deaktiviert')+'</span>'+iconBadges+'<span class="zp-accordion-chevron" aria-hidden="true">⌄</span></summary><div class="zp-schedule-accordion-content">'+content+'</div></details>'
  }
  openExecutionDetails(event, schedule) {
    const d=this.querySelector('#dialog');
    const date=this.calendarDate(this.calendarKey(new Date(event.at)));
    const dateLabel=date.toLocaleDateString(this.getLocale(),{weekday:'long',day:'2-digit',month:'long',year:'numeric'});
    const status=this.executionStatus(event);
    const statusLabel=status==='✓'?this.t('ui.executed'):status==='⊘'?this.t('ui.skipped'):status==='!'?this.t('ui.error'):status==='✓!'?this.t('detail.partial'):this.t('execution.not_logged');
    const logs=event.execution_log||[];
    const rows=logs.map(item=>{const icon=item.status==='executed'?'✓':item.status==='error'?'!':'⊘';const label=item.status==='executed'?this.t('execution.success'):item.status==='error'?this.t('ui.error'):this.t('ui.skipped');return '<div class="execution-row"><b>'+icon+' '+label+'</b><small>'+esc(item.message||this.t('execution.no_details'))+'</small></div>';}).join('');
    const executedAt=logs.length?logs.map(item=>new Date(item.at).toLocaleTimeString(this.getLocale(),{hour:'2-digit',minute:'2-digit',second:'2-digit'})).filter((v,i,a)=>a.indexOf(v)===i).join(', '):'';
    d.innerHTML='<div class="detail-head"><div><h3>'+esc(event.name)+'</h3><span class="muted">'+(event.deleted?this.t('execution.deleted'):this.t('execution.log'))+'</span></div><button id="detail-close" aria-label="'+this.t('common.close')+'">✕</button></div><div class="detail-info"><p><b>'+this.t('detail.past')+'</b><br>'+esc(dateLabel)+' · '+esc(new Date(event.at).toLocaleTimeString(this.getLocale(),{hour:'2-digit',minute:'2-digit'}))+'</p><p><b>'+this.t('detail.exec_status')+'</b><br><strong class="execution-status">'+status+' '+statusLabel+'</strong></p>'+(executedAt?'<p><b>'+this.t('detail.logged_at')+'</b><br>'+esc(executedAt)+'</p>':'')+'<b>'+this.t('execution.results')+'</b>'+(rows||'<p class="muted">'+this.t('execution.no_proof')+'</p>')+'</div><div class="actions detail-actions">'+(schedule?'<button id="detail-open-schedule">'+this.t('execution.open')+'</button>':'<span class="muted">'+this.t('execution.schedule_deleted')+'</span>')+'</div>';
    if(!d.open)d.showModal();
    d.querySelector('#detail-close').onclick=()=>d.close();
    const open=schedule?d.querySelector('#detail-open-schedule'):null;
    if(open)open.onclick=()=>{d.close();this.openDetails(schedule,this.calendarKey(new Date(event.at)),event.at);};
  }
  openDetails(schedule, occurrenceDate, occurrenceAt=null) {
    const d=this.querySelector('#dialog');
    const date=this.calendarDate(occurrenceDate);
    const excluded=(schedule.excluded_dates||[]).includes(occurrenceDate);
    const occurrenceTime=occurrenceAt?new Date(occurrenceAt).toLocaleTimeString(this.getLocale(),{hour:'2-digit',minute:'2-digit'}):'';
    const sun=schedule.time_type==='sunrise'?'🌅 ':schedule.time_type==='sunset'?'🌇 ':'';
    const dateLabel=date.toLocaleDateString(this.getLocale(),{weekday:'long',day:'2-digit',month:'long',year:'numeric'});
    const offset=schedule.time_type==='fixed'?'':' ('+(schedule.offset>0?'+':'')+schedule.offset+' min)';
    const timeLabel=schedule.time_type==='fixed'?schedule.time:sun+(occurrenceTime||(schedule.time_type==='sunrise'?this.t('schedule.sunrise'):this.t('schedule.sunset')))+offset;
    const weekdays=this.weekdayShortLabels().filter((day,index)=>(schedule.weekdays||[]).includes(index)).join(', ');
     const annualDay=(this.data?.season_days||[]).find(item=>item.id===schedule.season_day_id);
     const annualName=schedule.annual_mode==='fixed'&&schedule.annual_date?schedule.annual_date.split('-').reverse().join('.'):annualDay?.name||schedule.season_day_id||'';
     const repeatLabel=schedule.repeat_type==='once'?this.t('schedule.once_on',{date:schedule.start_date||occurrenceDate}):schedule.repeat_type==='annual'?this.t('schedule.annual_day',{name:annualName}):weekdays+' · alle '+(schedule.interval_weeks||1)+' Woche(n)';
    const targets=schedule.targets.map(target=>'<div class="target">'+this.targetValueHtml(target)+'</div>').join('');
    const liveEvent=(this.data?.calendar_events||[]).find(item=>item.schedule_id===schedule.id&&!item.deleted&&(!occurrenceAt||item.at===occurrenceAt));
    const live=liveEvent?.live_condition;
    const liveRows=(live?.details||[]).map(item=>'<div class="live-condition-row '+(item.ok?'is-ok':'is-failed')+'"><span class="live-condition-icon" aria-hidden="true">'+(item.ok?'✓':'✕')+'</span><span class="live-condition-label">'+esc(item.label)+'</span></div>').join('');
    const liveLabel=live?.status==='disabled'?'⏸ '+this.t('detail.schedule_disabled'):live?.status==='unknown'?'? '+this.t('detail.check_unavailable'):live?.ok?'✓ '+this.t('detail.all_met'):'✕ '+this.t('detail.not_met');
    const liveSection='<section class="live-condition"><p><strong>'+liveLabel+'</strong></p>'+(liveRows||'<p class="muted">'+this.t('detail.no_info')+'</p>')+'<p class="muted-note">'+this.t('detail.entry_preview_note')+'</p><button id="detail-live-refresh">'+this.t('detail.refresh_card')+'</button></section>';
    const p=this._accessPermissions||{};
    const detailActions=(p.canToggle?'<button id="detail-toggle">'+(schedule.enabled?this.t('schedule.disable'):this.t('schedule.enable'))+'</button>':'')+(p.canCreate?'<button id="detail-copy">Kopieren</button>':'')+(p.canEdit?'<button id="detail-edit">Bearbeiten</button>':'');
    const detailChanges=(p.canEdit?(excluded?'<button id="detail-restore-day">'+this.t('detail.restore_action')+'</button>':'<button id="detail-delete-day" class="danger">'+this.t('detail.exclude_action')+'</button>'):'')+(p.canDelete?'<button id="detail-delete-series" class="danger">'+this.t('detail.delete_action')+'</button>':'');
    d.innerHTML='<div class="detail-head"><div><h3>'+esc(schedule.name)+'</h3><span class="muted">'+(schedule.enabled?'● '+this.t('detail.active'):'○ '+this.t('detail.inactive'))+'</span></div><button id="detail-close" aria-label="'+this.t('common.close')+'">✕</button></div><div class="detail-info"><p><b>'+this.t('detail.this_occurrence')+'</b><br>'+esc(dateLabel)+' · '+esc(timeLabel)+(excluded?' · <b>'+this.t('detail.skipped')+'</b>':'')+'</p><p><b>'+this.t('detail.repeat_card')+'</b><br>'+esc(weekdays)+' · '+this.t('detail.every_weeks',{count:schedule.interval_weeks})+'</p><p><b>'+this.t('detail.validity_card')+'</b><br>'+this.t('detail.from')+' '+esc(schedule.start_date)+(schedule.end_date?' '+this.t('detail.until_label')+' '+esc(schedule.end_date):' · '+this.t('detail.no_end_label'))+'</p><p><b>'+this.t('detail.conditions')+'</b><br>'+esc(this.conditionLabel(schedule.condition))+'</p>'+(schedule.season?'<p><b>'+this.t('detail.season')+'</b><br>'+esc((schedule.season.start_anchor==='fixed'?schedule.season.start_date:schedule.season.start_anchor)+' bis '+(schedule.season.end_anchor==='fixed'?schedule.season.end_date:schedule.season.end_anchor)+(schedule.season.invert?' · '+this.t('detail.outside'):' · '+this.t('detail.inside')))+'</p>':'')+'<b>'+this.t('detail.targets')+'</b><div class="targets">'+targets+'</div>'+liveSection+'</div>'+(detailActions?'<div class="actions detail-actions">'+detailActions+'</div>':'')+(detailChanges?'<div class="detail-delete">'+detailChanges+'</div>':'')+(p.canEdit?'':'<p class="muted-note">'+this.t('detail.read_only')+'</p>')+'<p class="muted-note">'+(excluded?this.t('detail.excluded'):this.t('detail.exclude_hint'))+'</p>';
    if(!d.open)d.showModal();
    d.querySelector('#detail-close').onclick=()=>d.close();
    const liveRefresh=d.querySelector('#detail-live-refresh');if(liveRefresh)liveRefresh.onclick=async()=>{try{await this.refresh();this.openDetails(schedule,occurrenceDate,occurrenceAt);}catch(e){alert(this.t('error.condition_refresh',{error:e.message}));}};
    const detailToggle=d.querySelector('#detail-toggle');if(detailToggle)detailToggle.onclick=async()=>{try{await this.ws({type:'zeitplan/toggle',schedule_id:schedule.id,enabled:!schedule.enabled});d.close();await this.refresh();}catch(e){alert(this.t('error.toggle',{error:e.message}));}};
    const detailCopy=d.querySelector('#detail-copy');if(detailCopy)detailCopy.onclick=()=>{const copy=JSON.parse(JSON.stringify(schedule));copy.id=uid();copy.name+=this.t('copy.suffix');d.close();this.openEditor(copy);};
    const detailEdit=d.querySelector('#detail-edit');if(detailEdit)detailEdit.onclick=()=>{d.close();this.openEditor(schedule);};
    const deleteDay=d.querySelector('#detail-delete-day');if(deleteDay)deleteDay.onclick=async()=>{if(!confirm(this.t('confirm.exclude',{date:dateLabel})))return;try{await this.ws({type:'zeitplan/exclude_occurrence',schedule_id:schedule.id,date:occurrenceDate});d.close();await this.refresh();}catch(e){alert(this.t('error.exclude',{error:e.message}));}};
    const restoreDay=d.querySelector('#detail-restore-day');if(restoreDay)restoreDay.onclick=async()=>{try{await this.ws({type:'zeitplan/include_occurrence',schedule_id:schedule.id,date:occurrenceDate});d.close();await this.refresh();}catch(e){alert(this.t('error.restore',{error:e.message}));}};
    const deleteSeries=d.querySelector('#detail-delete-series');if(deleteSeries)deleteSeries.onclick=async()=>{if(!confirm(this.t('confirm.series',{name:schedule.name})))return;try{await this.ws({type:'zeitplan/delete',schedule_id:schedule.id});d.close();await this.refresh();}catch(e){alert(this.t('error.delete',{error:e.message}));}};
  }
  openSeasonDays(editing) {
    const d=this.querySelector("#dialog");
    const settings=this.data?.season_settings||{christian_enabled:true,islamic_enabled:false,german_enabled:false};
    const days=(this.data?.season_days||[]).filter(item=>
      item.calendar==="custom"||
      (item.calendar==="christian"&&settings.christian_enabled)||
      (item.calendar==="islamic"&&settings.islamic_enabled)||
      (item.calendar==="german"&&settings.german_enabled)
    );
    const weekdays=["monday","tuesday","wednesday","thursday","friday","saturday","sunday"].map(day=>this.t("weekday."+day));
    const monthOptions=Array.from({length:12},(_,i)=>`<option value="${i+1}">${new Date(2024,i,1).toLocaleDateString(this.getLocale(),{month:"long"})}</option>`).join("");
    const hijriMonths=["Muharram","Safar","Rabi al-awwal","Rabi al-thani","Dschumada al-ula","Dschumada al-akhira","Radschab","Schaʿban","Ramadan","Schawwal","Dhu l-qaʿda","Dhu l-hiddscha"];
    const list=days.map(item=>`<div class="season-day-row"><span><b>${esc(item.name)}</b><small>${this.t("season.calendar."+(item.calendar||"christian"))} · ${this.t("season.kind."+item.kind)}</small></span><span>${item.protected?`<small>${this.t("common.protected")}</small>`:`<button type="button" data-season-edit="${esc(item.id)}">${this.t("common.edit")}</button><button type="button" data-season-delete="${esc(item.id)}">${this.t("common.delete")}</button>`}</span></div>`).join("");
    d.innerHTML=`<div class="editor-title"><div><h3>${this.t("season.days")}</h3><p class="muted-note">${this.t("season.days_description")}</p></div><button id="season-close" type="button">✕</button></div><div class="season-day-list">${list}</div><hr><h4 id="season-form-title">${this.t("season.create_day")}</h4><div class="grid"><div><label>${this.t("common.name")}</label><input id="sd-name" maxlength="80" placeholder="${this.t("season.name_placeholder")}"></div><div><label>${this.t("season.calendar")}</label><select id="sd-calendar"><option value="custom">${this.t("season.calendar.custom")}</option><option value="christian">${this.t("season.calendar.christian")}</option><option value="islamic">${this.t("season.calendar.islamic")}</option><option value="german">${this.t("season.calendar.german")}</option></select></div><div><label>${this.t("season.calculation_type")}</label><select id="sd-kind"><option value="easter_offset">${this.t("season.kind.easter_offset")}</option><option value="advent_offset">${this.t("season.kind.advent_offset")}</option><option value="fixed">${this.t("editor.fixed_date_annual")}</option><option value="weekday_nth">${this.t("season.kind.weekday_nth")}</option><option value="weekday_before">${this.t("season.kind.weekday_before")}</option><option value="weekday_after">${this.t("season.kind.weekday_after")}</option><option value="hijri_date">${this.t("season.kind.hijri_date")}</option></select></div></div><div id="sd-fields"></div><div class="actions"><button id="sd-save" type="button">${this.t("season.save_day")}</button><button id="sd-reset" type="button" class="secondary-action">${this.t("season.create_day")}</button></div>`;
    let current=null;
    const fields=d.querySelector("#sd-fields");
    const renderFields=()=>{
      const kind=d.querySelector("#sd-kind").value;
      const calendar=d.querySelector("#sd-calendar");
      if(kind==="hijri_date"){calendar.value="islamic";calendar.disabled=true;}else{calendar.disabled=false;}
      if(kind==="easter_offset"||kind==="advent_offset")fields.innerHTML=`<label>${this.t("season.day_offset")}</label><input id="sd-offset" type="number" min="-366" max="366" step="1" value="${current?.offset??0}"><p class="muted-note">${this.t("season.offset_help")}</p>`;
      else if(kind==="hijri_date")fields.innerHTML=`<div class="grid"><div><label>${this.t("season.hijri_month")}</label><select id="sd-hijri-month">${hijriMonths.map((x,i)=>`<option value="${i+1}">${i+1} – ${x}</option>`).join("")}</select></div><div><label>${this.t("season.day_of_month")}</label><input id="sd-hijri-day" type="number" min="1" max="30" value="${current?.hijri_day??1}"></div></div><p class="muted-note">${this.t("season.hijri_help")}</p>`;
      else if(kind==="fixed")fields.innerHTML=`<div class="grid"><div><label>${this.t("season.month")}</label><select id="sd-month">${monthOptions}</select></div><div><label>${this.t("season.day")}</label><input id="sd-day" type="number" min="1" max="31" value="${current?.day??1}"></div></div>`;
      else if(kind==="weekday_nth")fields.innerHTML=`<div class="grid"><div><label>${this.t("season.month")}</label><select id="sd-month">${monthOptions}</select></div><div><label>${this.t("season.weekday")}</label><select id="sd-weekday">${weekdays.map((x,i)=>`<option value="${i}">${x}</option>`).join("")}</select></div><div><label>${this.t("season.occurrence")}</label><select id="sd-occurrence"><option value="1">${this.t("season.first")}</option><option value="2">${this.t("season.second")}</option><option value="3">${this.t("season.third")}</option><option value="4">${this.t("season.fourth")}</option><option value="5">${this.t("season.fifth")}</option><option value="-1">${this.t("season.last")}</option></select></div></div>`;
      else if(kind==="weekday_before"||kind==="weekday_after")fields.innerHTML=`<div class="grid"><div><label>${this.t("season.month")}</label><select id="sd-month">${monthOptions}</select></div><div><label>${this.t("season.reference_day")}</label><input id="sd-day" type="number" min="1" max="31" value="${current?.day??23}"></div><div><label>${this.t(kind==="weekday_before"?"season.weekday_before":"season.weekday_after")}</label><select id="sd-weekday">${weekdays.map((x,i)=>`<option value="${i}">${x}</option>`).join("")}</select></div></div>`;
      if(current){if(d.querySelector("#sd-month"))d.querySelector("#sd-month").value=current.month||1;if(d.querySelector("#sd-day"))d.querySelector("#sd-day").value=current.day||1;if(d.querySelector("#sd-weekday"))d.querySelector("#sd-weekday").value=current.weekday??0;if(d.querySelector("#sd-occurrence"))d.querySelector("#sd-occurrence").value=current.occurrence||1;if(d.querySelector("#sd-hijri-month"))d.querySelector("#sd-hijri-month").value=current.hijri_month||1;}
    };
    const reset=()=>{current=null;d.querySelector("#sd-name").value="";d.querySelector("#sd-calendar").value="custom";d.querySelector("#sd-kind").value="easter_offset";d.querySelector("#season-form-title").textContent=this.t("season.create_day");renderFields();};
    const load=item=>{current=item;d.querySelector("#sd-name").value=item.name;d.querySelector("#sd-calendar").value=item.calendar||"christian";d.querySelector("#sd-kind").value=item.kind;d.querySelector("#season-form-title").textContent=this.t("season.edit_day");renderFields();};
    d.querySelector("#sd-kind").onchange=renderFields;renderFields();
    d.querySelector("#season-close").onclick=()=>d.close();d.querySelector("#sd-reset").onclick=reset;
    d.querySelectorAll("[data-season-edit]").forEach(b=>b.onclick=()=>load(days.find(x=>x.id===b.dataset.seasonEdit)));
    d.querySelectorAll("[data-season-delete]").forEach(b=>b.onclick=async()=>{const item=days.find(x=>x.id===b.dataset.seasonDelete);if(!item||!confirm(this.t("season.confirm_delete",{name:item.name})))return;try{await this.ws({type:"zeitplan/season_day_delete",season_day_id:item.id});await this.refresh();this.openSeasonDays();}catch(e){alert(this.t("error.delete_failed",{error:e.message}));}});
    d.querySelector("#sd-save").onclick=async()=>{try{
      const name=d.querySelector("#sd-name").value.trim();if(!name)throw new Error(this.t("validation.name_required"));
      const kind=d.querySelector("#sd-kind").value;let slug="custom_"+(name.normalize("NFD").replace(/[\\u0300-\\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g,"_").replace(/^_|_$/g,"").slice(0,40)||"saison_tag");
      if(!current&&(this.data?.season_days||[]).some(x=>x.id===slug)){let n=2;while((this.data?.season_days||[]).some(x=>x.id===slug+"_"+n))n++;slug=slug+"_"+n;}
      const item={id:current?.id||slug,name,kind,calendar:kind==="hijri_date"?"islamic":d.querySelector("#sd-calendar").value};
      if(kind==="easter_offset"||kind==="advent_offset")item.offset=Number(d.querySelector("#sd-offset").value||0);
      else if(kind==="hijri_date"){item.hijri_month=Number(d.querySelector("#sd-hijri-month").value);item.hijri_day=Number(d.querySelector("#sd-hijri-day").value);}
      else{item.month=Number(d.querySelector("#sd-month").value);if(kind==="fixed"||kind==="weekday_before"||kind==="weekday_after")item.day=Number(d.querySelector("#sd-day").value);if(kind==="weekday_nth"||kind==="weekday_before"||kind==="weekday_after")item.weekday=Number(d.querySelector("#sd-weekday").value);if(kind==="weekday_nth")item.occurrence=Number(d.querySelector("#sd-occurrence").value);}
      await this.ws({type:"zeitplan/season_day_save",item});await this.refresh();this.openSeasonDays();
    }catch(e){alert(this.t("error.save_failed",{error:e.message}));}};
    if(!d.open)d.showModal();
  }
  seasonAnchorOptions(selected) {
    const days=this.data?.season_days||[];
    const settings=this.data?.season_settings||{christian_enabled:true,islamic_enabled:false,german_enabled:false};
    const options=days.filter(item=>item.calendar==='custom'||(item.calendar==='christian'&&settings.christian_enabled)||(item.calendar==='islamic'&&settings.islamic_enabled)||(item.calendar==='german'&&settings.german_enabled)||item.id===selected);
    return '<option value="fixed" '+(selected==='fixed'?'selected':'')+'>'+this.t('editor.fixed_date_annual')+'</option>'+options.map(item=>{const enabled=item.calendar==='custom'||(item.calendar==='christian'&&settings.christian_enabled)||(item.calendar==='islamic'&&settings.islamic_enabled)||(item.calendar==='german'&&settings.german_enabled);return '<option value="'+esc(item.id)+'" '+(selected===item.id?'selected':'')+'>'+esc(item.name)+(!enabled?' · '+this.t('editor.calendar_disabled'):'')+'</option>';}).join('');
  }
  weekdayLabels() { return ['mon','tue','wed','thu','fri','sat','sun'].map(day => this.t('weekday.'+day)); }
  openCreationWizard() {
    // One shared entry point: show the three supported trigger families directly.
    const previous=this.querySelector('#creation-wizard');
    if(previous)previous.remove();
    const dialog=document.createElement('dialog');
    dialog.id='creation-wizard';
    dialog.className='dialog zp-creation-wizard';
    const choices=[
      ['time','◷','wizard.category_time','wizard.category_time_hint'],
      ['presence','⌖','wizard.category_presence','wizard.category_presence_hint'],
      ['device','◉','wizard.category_device','wizard.category_device_hint'],
    ];
    dialog.innerHTML='<form method="dialog" class="zp-wizard-content">'+
      '<div class="editor-title"><div><h3>'+esc(this.t('wizard.title'))+'</h3>'+
      '<p class="muted-note">'+esc(this.t('wizard.intro'))+'</p></div>'+
      '<button value="cancel" aria-label="'+esc(this.t('common.close'))+'">✕</button></div>'+
      '<section class="editor-section"><h4>'+esc(this.t('wizard.what'))+'</h4>'+
      '<div class="zp-wizard-choices">'+choices.map(([kind,icon,label,hint])=>
        '<button type="button" class="zp-wizard-choice" data-create-kind="'+kind+'"><span class="zp-wizard-choice-icon" aria-hidden="true">'+icon+'</span><span><b>'+esc(this.t(label))+'</b><small>'+esc(this.t(hint))+'</small></span><span class="zp-wizard-choice-chevron" aria-hidden="true">›</span></button>'
      ).join('')+
      '</div></section>'+
      '<div class="zp-event-footer"><button value="cancel">'+esc(this.t('common.cancel'))+'</button></div></form>';
    const wizardStyle=document.createElement('style');
    wizardStyle.textContent='.zp-wizard-choices{display:grid;gap:10px}.zp-wizard-choice{display:flex;align-items:center;gap:12px;text-align:left;padding:14px;border:1px solid var(--divider-color);border-radius:14px;background:var(--card-background-color);color:var(--primary-text-color);cursor:pointer}.zp-wizard-choice:focus-visible,.zp-wizard-choice:hover{border-color:var(--primary-color);background:var(--zp-card-background-secondary)}.zp-wizard-choice>span:nth-child(2){display:grid;gap:4px;flex:1}.zp-wizard-choice small{color:var(--secondary-text-color);font-size:12px}.zp-wizard-choice-icon{display:grid;place-items:center;flex:0 0 38px;height:38px;border-radius:11px;background:var(--zp-card-background-secondary);font-size:23px}.zp-wizard-choice-chevron{font-size:22px;color:var(--secondary-text-color)}';
    dialog.append(wizardStyle);
    this.append(dialog);
    dialog.querySelectorAll('[data-create-kind]').forEach(button=>button.addEventListener('click',()=>{
      const selected=button.dataset.createKind;
      dialog.close();
      dialog.remove();
      if(selected==='time')this.openEditor();
      else if(selected==='presence')this.openEventEditor(null,'presence');
      else if(selected==='device')this.openEventEditor(null,'device');
    }));
    dialog.showModal();
  }
  setupAppleHomeAutomationEditor(dialog, sections) {
    const hideTriggerKindPicker=dialog.dataset.hideTriggerKindPicker==='true';
    dialog.classList.add('zp-automation-home-editor');
    const [trigger,second,third,fourth,fifth,sixth,seventh]=sections;
    const roles=sections.length>6
      ?[[trigger,'when'],[second,'when-config'],[third,'targets'],[fourth,'do'],[fifth,'schedule'],[sixth,'name'],[seventh,'conditions']]
      :[[trigger,'when'],[second,'targets'],[third,'do'],[fourth,'schedule'],[fifth,'name'],[sixth,'conditions']];
    roles.forEach(([section,role])=>{
      if(!section)return;
      section.dataset.homeRole=role;
      section.classList.add('zp-home-section');
    });
    const triggerType=dialog.querySelector('#event-trigger-type');
    if(triggerType&&hideTriggerKindPicker){
      triggerType.previousElementSibling?.classList.add('zp-visually-hidden');
      triggerType.classList.add('zp-visually-hidden');
    }
    if(triggerType&&!hideTriggerKindPicker&&!dialog.querySelector('.zp-trigger-kind-picker')){
      triggerType.previousElementSibling?.classList.add('zp-visually-hidden');
      const picker=document.createElement('div');
      picker.className='zp-trigger-kind-picker';
      picker.setAttribute('role','group');
      picker.setAttribute('aria-label',this.t('automation.trigger_type'));
      [['state','◉',this.t('automation.trigger_state')],['presence','⌖',this.t('automation.trigger_presence')]].forEach(([value,icon,label])=>{
        const button=document.createElement('button');
        button.type='button';
        button.dataset.triggerKind=value;
        button.innerHTML='<span aria-hidden="true">'+icon+'</span><span>'+esc(label)+'</span>';
        button.setAttribute('aria-pressed',String(triggerType.value===value));
        button.addEventListener('click',()=>{
          triggerType.value=value;
          triggerType.dispatchEvent(new Event('change',{bubbles:true}));
          picker.querySelectorAll('button').forEach(item=>item.setAttribute('aria-pressed',String(item.dataset.triggerKind===value)));
        });
        picker.append(button);
      });
      triggerType.classList.add('zp-visually-hidden');
      triggerType.insertAdjacentElement('afterend',picker);
      triggerType.addEventListener('change',()=>{
        picker.querySelectorAll('button').forEach(item=>item.setAttribute('aria-pressed',String(item.dataset.triggerKind===triggerType.value)));
      });
    }
    const nameInput=dialog.querySelector('#event-name');
    if(nameInput){nameInput.placeholder=this.t('automation.name');nameInput.previousElementSibling?.classList.add('zp-visually-hidden');}
    const style=document.createElement('style');
    style.textContent=`
      .zp-automation-home-editor .editor-title{padding-bottom:18px;margin-bottom:16px}
      .zp-automation-home-editor .editor-title h3{font-size:clamp(24px,4vw,30px);letter-spacing:-.045em}
      .zp-automation-home-editor .editor-title .muted-note{max-width:38ch;font-size:14px}
      .zp-automation-home-editor .zp-home-section{position:relative;padding:18px 0;margin:0;border:0;border-bottom:1px solid var(--zp-border-color);border-radius:0;background:transparent}
      .zp-automation-home-editor .zp-home-section h4{display:flex;align-items:center;gap:9px;margin:0 0 15px;font-size:18px;font-weight:750;letter-spacing:-.025em}
      .zp-automation-home-editor label{margin:14px 0 7px;font-size:13px;font-weight:650}
      .zp-automation-home-editor .zp-trigger-kind-picker{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin:6px 0 16px}
      .zp-automation-home-editor .zp-trigger-kind-picker button{display:flex;align-items:center;gap:10px;min-height:54px;padding:11px 13px;border:1px solid var(--zp-border-color);border-radius:15px;background:var(--zp-card-background);color:var(--zp-text-primary);text-align:left;font-weight:650}
      .zp-automation-home-editor .zp-trigger-kind-picker button[aria-pressed="true"]{border-color:var(--zp-primary-color);background:color-mix(in srgb,var(--zp-primary-color) 12%,var(--zp-card-background));box-shadow:inset 0 0 0 1px var(--zp-primary-color)}
      .zp-automation-home-editor .zp-trigger-kind-picker button span:first-child{font-size:20px;color:var(--zp-primary-color)}
      .zp-automation-home-editor .zp-visually-hidden{position:absolute!important;width:1px!important;height:1px!important;padding:0!important;margin:-1px!important;overflow:hidden!important;clip:rect(0,0,0,0)!important;white-space:nowrap!important;border:0!important}
      .zp-automation-home-editor #event-pick-entities:not([hidden]){width:100%;display:flex;align-items:center;justify-content:space-between;min-height:54px;padding:13px 15px;border-radius:15px;font-weight:650}
      .zp-automation-home-editor #event-selected-entities{margin:7px 0 0;padding:0;background:transparent}
      .zp-automation-home-editor .target-edit{padding:14px;margin:10px 0;border-radius:16px}
      .zp-automation-home-editor #event-weekdays{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:7px}
      .zp-automation-home-editor #event-weekdays label{display:flex;align-items:center;justify-content:center;min-height:43px;margin:0;padding:7px 2px;border:1px solid var(--zp-border-color);border-radius:13px;background:var(--zp-card-background);font-size:12px}
      .zp-automation-home-editor #event-weekdays label:has(input:checked){border-color:var(--zp-primary-color);background:color-mix(in srgb,var(--zp-primary-color) 14%,var(--zp-card-background))}
      .zp-automation-home-editor #event-weekdays input{accent-color:var(--zp-primary-color)}
      .zp-automation-home-editor [data-home-role="conditions"]{padding:0 14px;border:1px solid var(--zp-border-color);border-radius:16px;background:var(--zp-card-background-secondary)}
      .zp-automation-home-editor [data-home-role="conditions"]>summary{padding:16px 0}
      .zp-automation-home-editor .zp-automation-presets{margin:10px 0;padding:0;border:0}
      .zp-automation-home-editor .zp-automation-presets>summary{display:inline-flex;align-items:center;min-height:38px;padding:7px 12px;border-radius:999px;background:var(--zp-card-background-secondary);font-size:13px;font-weight:650;cursor:pointer}
      .zp-automation-home-editor .zp-automation-preset-list{display:flex;flex-wrap:wrap;gap:7px;margin-top:10px}
      .zp-automation-home-editor .zp-automation-preset-list button{min-height:36px;padding:7px 11px;border:1px solid var(--zp-border-color);border-radius:999px;background:var(--zp-card-background);font-size:12px}
      .zp-automation-home-editor #event-live-summary{margin:12px 0;padding:12px 14px;border-radius:14px;background:var(--zp-card-background-secondary);font-size:13px;line-height:1.5}
      .zp-automation-home-editor .zp-event-footer{position:sticky;bottom:-20px;z-index:3;padding:14px 0 max(8px,env(safe-area-inset-bottom));background:linear-gradient(180deg,transparent,var(--zp-card-background) 24%);backdrop-filter:blur(14px)}
      .zp-automation-home-editor #event-save{min-width:120px}
      @media(max-width:600px){
        .zp-automation-home-editor.dialog{padding:22px 18px max(18px,env(safe-area-inset-bottom));}
        .zp-automation-home-editor #event-weekdays{gap:4px}
        .zp-automation-home-editor #event-weekdays label{font-size:11px}
        .zp-automation-home-editor .zp-trigger-kind-picker button{justify-content:center;flex-direction:column;gap:4px;padding:9px 5px}
      }
    `;
    dialog.append(style);
  }
  setupGuidedSteps(dialog, sections) {
    const steps=sections.filter(Boolean);
    if(steps.length<2)return;
    const progress=document.createElement('div');
    progress.className='zp-guided-progress';
    progress.style.cssText='display:grid;gap:8px;margin:12px 0 16px;color:var(--secondary-text-color);font-size:13px';
    const progressText=document.createElement('span');
    const progressTrack=document.createElement('div');
    progressTrack.className='zp-guided-progress-track';
    progressTrack.style.cssText='height:5px;overflow:hidden;border-radius:99px;background:var(--divider-color,rgba(127,127,127,.25))';
    const progressFill=document.createElement('div');
    progressFill.className='zp-guided-progress-fill';
    progressFill.style.cssText='height:100%;border-radius:99px;background:var(--primary-color);transition:width .18s ease';
    progressTrack.append(progressFill);
    progress.append(progressText,progressTrack);
    const navigation=document.createElement('div');
    navigation.className='zp-guided-navigation';
    navigation.style.cssText='display:flex;justify-content:space-between;gap:10px;margin:14px 0';
    const back=document.createElement('button');
    back.type='button';back.className='secondary-action';back.textContent=this.t('wizard.back');
    const next=document.createElement('button');
    next.type='button';next.className='primary';next.textContent=this.t('wizard.next');
    navigation.append(back,next);
    const title=dialog.querySelector('.editor-title');
    title?.after(progress);
    const footer=dialog.querySelector('.editor-actions,.zp-event-footer');
    dialog.append(navigation);
    navigation.style.cssText='position:sticky;bottom:0;z-index:6;display:flex;justify-content:space-between;gap:10px;margin:14px -4px -4px;padding:12px 4px max(8px,env(safe-area-inset-bottom));background:linear-gradient(180deg,transparent,var(--zp-card-background) 24%);backdrop-filter:blur(14px)';
    let active=0;
    const showStep=index=>{
      active=Math.max(0,Math.min(steps.length-1,index));
      steps.forEach((section,i)=>{section.hidden=i!==active;section.style.display=i===active?'':'none';section.dataset.guidedStep=String(i+1);});
      progressText.textContent=this.t('wizard.step_progress',{current:active+1,total:steps.length});
      progressFill.style.width=((active+1)/steps.length*100)+'%';
      back.hidden=active===0;
      next.hidden=active===steps.length-1;
      if(footer)footer.style.display=active===steps.length-1?'':'none';
      if(active===steps.length-1)footer?.scrollIntoView?.({block:'nearest'});
    };
    back.onclick=()=>showStep(active-1);
    next.onclick=()=>showStep(active+1);
    showStep(0);
  }
  openEditor(existing) {
    const defaultEntity=this.config.entity||'', domain=defaultEntity.split('.')[0];
    const defaultService=({cover:'cover.set_cover_position',light:'light.turn_on',climate:'climate.set_temperature',switch:'switch.turn_on',fan:'fan.set_percentage',number:'number.set_value',input_number:'input_number.set_value'}[domain]||'homeassistant.turn_on');
    const s=existing?JSON.parse(JSON.stringify(existing)):{id:uid(),name:defaultEntity?this.stateName(defaultEntity):'',enabled:true,targets:defaultEntity?[{entity_id:defaultEntity,service:defaultService,service_data:{},value_label:defaultService}]:[],time_type:'fixed',time:'07:00',offset:0,interval_weeks:1,weekdays:[0,1,2,3,4,5,6],start_date:new Date().toLocaleDateString('en-CA'),end_date:null,entity_enabled:{},condition:null};
    this._editorFilter='*';this._editorAdvanced=false;
    const d=this.querySelector('#dialog');
    d.classList.add('zp-home-editor');
    const days=s.weekdays||[0,1,2,3,4,5,6];
    const repeatType=s.repeat_type==='once'?'once':'weekly';
    const annualMode=s.annual_mode||(s.season_day_id?'season':'fixed');
    const annualDateInput=s.annual_date?(String(s.start_date||new Date().toLocaleDateString('en-CA')).slice(0,4)+'-'+s.annual_date):s.start_date;
    const seasonPreview=this.data?.season_preview||[];
    const seasonCatalogue=this.data?.season_days||[];
    const seasonDayName=id=>seasonCatalogue.find(item=>item.id===id)?.name||id;
    const seasonDateLabel=value=>{if(!value)return '';const [year,month,day]=value.split('-');return day+'.'+month+'.'+year;};
    const annualSeasonOptions='<option value="">'+this.t('editor.select_season_day')+'</option>'+seasonPreview.map(item=>'<option value="'+esc(item.id)+'" '+(item.id===s.season_day_id?'selected':'')+'>'+esc(item.name)+' · '+esc(seasonDateLabel(item.date))+'</option>').join('')+(s.season_day_id&&!seasonPreview.some(item=>item.id===s.season_day_id)?'<option value="'+esc(s.season_day_id)+'" selected>'+esc(seasonDayName(s.season_day_id))+'</option>':'');
    const onceSeasonOptions='<option value="">'+this.t('editor.once_season_day')+'</option>'+seasonPreview.map(item=>'<option value="'+esc(item.date)+'">'+esc(item.name)+' · '+esc(seasonDateLabel(item.date))+'</option>').join('');
    const selectedInterval=Math.max(1,Math.min(52,Number(s.interval_weeks)||1));
     const intervalOptions=Array.from({length:52},(_,i)=>'<option value="'+(i+1)+'" '+(selectedInterval===i+1?'selected':'')+'>'+(i===0?this.t('editor.every_week'):this.t('editor.every_n_weeks',{count:i+1}))+'</option>').join('');
    d.innerHTML='<div class="editor-title"><div><h3>'+(existing?this.t('editor.edit_schedule'):this.t('editor.create_schedule'))+'</h3><p class="muted-note">'+this.t('editor.intro')+'</p></div><button id="cancel" type="button" aria-label="'+this.t('common.close')+'">✕</button></div>'+
      '<div id="schedule-summary" class="zp-live-summary" aria-live="polite"></div>'+
      '<section class="editor-section"><h4>'+this.t('editor.step_when')+'</h4><div><label>'+this.t('editor.trigger')+'</label><div id="timeTypeChoices" class="time-type-choices"><label><input type="radio" name="timeType" value="sunrise"><span>'+this.t('editor.at_sunrise')+'</span></label><label><input type="radio" name="timeType" value="sunset"><span>'+this.t('editor.at_sunset')+'</span></label><label><input type="radio" name="timeType" value="fixed"><span>'+this.t('editor.at_time')+'</span></label></div><select id="type" hidden><option value="fixed">'+this.t('editor.at_time')+'</option><option value="sunrise">'+this.t('editor.at_sunrise')+'</option><option value="sunset">'+this.t('editor.at_sunset')+'</option></select></div><div class="grid"><div id="fixedTimeField"><label>'+this.t('editor.time')+'</label><input id="time" type="time" value="'+esc(s.time)+'"></div></div><div id="sunOffsetField"><label>'+this.t('editor.sun_offset')+'</label><div class="offset-control"><input id="offset" type="number" min="-120" max="120" step="5" value="'+(s.offset||0)+'"><span>'+this.t('editor.minutes_range')+'</span></div></div><div class="schedule-repeat-settings"><h4>'+this.t('editor.execution_mode')+'</h4><div class="repeat-presets"><label><input type="radio" name="repeat" value="weekly" '+(repeatType==='weekly'?'checked':'')+'> '+this.t('editor.repeat')+'</label><label><input type="radio" name="repeat" value="once" '+(repeatType==='once'?'checked':'')+'> '+this.t('editor.once')+'</label></div><div id="customDays" class="checks">'+this.weekdayLabels().map((x,i)=>'<label><input type="checkbox" data-day="'+i+'" '+(days.includes(i)?'checked':'')+'>'+x+'</label>').join('')+'</div><div id="onceDateField"><label>'+this.t('editor.execute_on')+'</label><input id="onceDate" type="date" value="'+esc(s.start_date)+'"></div></div></section>'+
      '<section class="editor-section schedule-target-selection"><h4>'+this.t('automation.step_targets')+'</h4><p class="muted-note">'+this.t('automation.target_selection_help')+'</p><div id="schedule-target-tree" class="zp-target-selection-tree"></div></section>'+
       '<section class="editor-section schedule-action-settings"><h4>'+this.t('automation.step_actions')+'</h4><div id="targets">'+s.targets.map(t=>this.targetEditor(t)).join('')+'</div></section>'+


       '<section class="editor-section"><h4>'+this.t('editor.step_name')+'</h4><label>'+this.t('editor.schedule_name')+'</label><input id="name" value="'+esc(s.name)+'"></section>'+       '<details class="advanced-conditions" '+(s.condition||s.season?'open':'')+'><summary><h4>'+this.t('editor.optional_conditions')+'</h4></summary>'+       '<section class="editor-section"><h4>'+this.t('editor.step_presence')+'</h4><label class="advanced-check"><input id="presenceEnabled" type="checkbox"> '+this.t('editor.consider_presence')+'</label><div id="presenceFields"><p class="muted-note">'+this.t('editor.presence_explanation')+'</p><label>'+this.t('editor.execute_when')+'</label><select id="presenceMode"><option value="none">'+this.t('editor.presence_any')+'</option><option value="any_home">'+this.t('editor.presence_any_home')+'</option><option value="all_home">'+this.t('editor.presence_all_home')+'</option><option value="none_home">'+this.t('editor.presence_none_home')+'</option><option value="advanced">'+this.t('editor.presence_advanced')+'</option>'+'</select><div id="presencePeople"><label>'+this.t('editor.which_people')+'</label><input id="presenceSearch" type="search" placeholder="'+this.t('editor.search_person')+'"><div id="presencePersonList" class="presence-person-list"></div><p class="muted-note">'+this.t('editor.ha_people_only')+'</p></div><div id="presenceAdvanced" hidden><label>'+this.t('editor.custom_person_device_conditions')+'</label><div id="presenceAdvancedRows"></div><button id="addPresenceRow" type="button" class="secondary-action">'+'＋ '+this.t('editor.add_condition')+'</button><p class="muted-note">'+this.t('editor.presence_advanced_help')+'</p></div></div></section>'+
       '<section class="editor-section"><h4>'+this.t('editor.step_vacation')+'</h4><label>'+this.t('editor.vacation_condition')+'</label><select id="vacationMode"><option value="none">'+this.t('editor.no_vacation_condition')+'</option><option value="during">'+this.t('editor.only_during_vacation')+'</option><option value="outside">'+this.t('editor.only_outside_vacation')+'</option></select><p class="muted-note">'+this.t('editor.vacation_help')+'</p></section>'+
       '<section class="editor-section"><h4>'+this.t('editor.step_binary')+'</h4><label class="advanced-check"><input id="binaryEnabled" type="checkbox"> '+this.t('editor.consider_binary')+'</label><div id="binaryFields"><select id="binaryEntity"><option value="">'+this.t('editor.select_condition_entity')+'</option>'+((this.data?.all_entities||[]).filter(id=>['input_boolean','binary_sensor'].includes(id.split('.')[0])).map(id=>'<option value="'+esc(id)+'">'+esc(this.stateName(id))+' · '+esc(id)+'</option>').join(''))+'</select><label>'+this.t('editor.execute_when')+'</label><select id="binaryWhen"><option value="on">'+this.t('editor.entity_is_on')+'</option><option value="off">'+this.t('editor.entity_is_not_on')+'</option></select><p class="muted-note">'+this.t('editor.binary_help')+'</p></div></section>'+
       '<section class="editor-section calendar-settings"><h4>'+this.t('editor.step_calendar')+'</h4><label class="advanced-check"><input id="calendarEnabled" type="checkbox"> '+this.t('editor.consider_calendar')+'</label><div id="calendarFields"><select id="calendarEntity"><option value="">'+this.t('editor.select_calendar')+'</option>'+((this.data?.calendar_entities||[]).map(item=>'<option value="'+esc(item.entity_id)+'">'+esc(item.name)+' · '+esc(item.entity_id)+'</option>').join(''))+'</select><label>'+this.t('editor.event_check')+'</label><select id="calendarMatch"><option value="any">'+this.t('editor.any_event')+'</option><option value="title">'+this.t('editor.event_title_contains')+'</option></select><input id="calendarTitle" type="text" placeholder="'+this.t('editor.search_event_title')+'"><label class="advanced-check"><input id="calendarInvert" type="checkbox"> '+this.t('editor.invert_event')+'</label><p class="muted-note">'+this.t('editor.calendar_help')+'</p></div></section>'+       '<section class="editor-section season-settings"><h4>'+this.t('editor.step_season')+'</h4><label class="advanced-check"><input id="seasonEnabled" type="checkbox"> '+this.t('editor.consider_season')+'</label><div id="seasonFields"><label>'+this.t('editor.start')+'</label><select id="seasonStartAnchor">'+this.seasonAnchorOptions(s.season?.start_anchor||"fixed") + '</select><div id="seasonStartPreview" class="muted-note season-anchor-preview" hidden></div><div id="seasonStartDate" class="season-date-fields"><div><label for="seasonStartDay">'+this.t('editor.day')+'</label><input id="seasonStartDay" type="number" inputmode="numeric" min="1" max="31" step="1" placeholder="'+this.t('editor.day_placeholder')+'" value="1"></div><div><label for="seasonStartMonth">'+this.t('editor.month')+'</label><select id="seasonStartMonth" aria-label="'+this.t('editor.month')+'">'+Array.from({length:12},(_,i)=>'<option value="'+(i+1)+'" '+(i===0?'selected':'')+'>'+new Date(2024,i,1).toLocaleDateString(this.getLocale(),{month:'long'})+'</option>').join('')+'</select></div></div><label id="seasonStartOffsetLabel">'+this.t('editor.offset_start')+'</label><input id="seasonStartOffset" type="number" min="-366" max="366" step="1" value="0"><label>'+this.t('editor.end')+'</label><select id="seasonEndAnchor">'+this.seasonAnchorOptions(s.season?.end_anchor||"fixed") + '</select><div id="seasonEndPreview" class="muted-note season-anchor-preview" hidden></div><div id="seasonEndDate" class="season-date-fields"><div><label for="seasonEndDay">'+this.t('editor.day')+'</label><input id="seasonEndDay" type="number" inputmode="numeric" min="1" max="31" step="1" placeholder="'+this.t('editor.day_placeholder')+'" value="31"></div><div><label for="seasonEndMonth">'+this.t('editor.month')+'</label><select id="seasonEndMonth" aria-label="'+this.t('editor.month')+'">'+Array.from({length:12},(_,i)=>'<option value="'+(i+1)+'">'+new Date(2024,i,1).toLocaleDateString(this.getLocale(),{month:'long'})+'</option>').join('')+'</select></div></div><label id="seasonEndOffsetLabel">'+this.t('editor.offset_end')+'</label><input id="seasonEndOffset" type="number" min="-366" max="366" step="1" value="0"><label class="advanced-check"><input id="seasonInvert" type="checkbox"> '+this.t('editor.invert_season')+'</label><p class="muted-note">'+this.t('editor.season_help')+'</p></div></section></details>'+

       '<div class="actions editor-actions"><button id="cancel-edit" class="danger" type="button">'+this.t('common.cancel')+'</button><button id="save" type="button">'+this.t('common.save')+'</button></div>'
    this.setupGuidedSteps(d,[...d.querySelectorAll(':scope > section.editor-section'),d.querySelector(':scope > details.advanced-conditions')]);
    d.querySelector('#type').value=s.time_type;
    d.querySelectorAll('[name="timeType"]').forEach(input=>{input.checked=input.value===s.time_type;input.addEventListener('change',()=>{d.querySelector('#type').value=input.value;updateTimeFields();});});
    const updateTimeFields=()=>{const fixed=d.querySelector('#type').value==='fixed';d.querySelector('#fixedTimeField').hidden=!fixed;d.querySelector('#sunOffsetField').hidden=fixed;};
    d.querySelector('#type').onchange=updateTimeFields;updateTimeFields();
    const updateRepeat=()=>{const once=d.querySelector('[name="repeat"]:checked')?.value==='once';d.querySelector('#customDays').hidden=once;d.querySelector('#onceDateField').hidden=!once;};
    d.querySelectorAll('[name="repeat"]').forEach(input=>input.onchange=updateRepeat);updateRepeat();
    const existingCalendar=this.findCalendarCondition(s.condition);
    const existingVacation=this.findConditionType(s.condition,'vacation');
    const existingBinary=this.findConditionType(s.condition,'binary');
    const baseCondition=this.removeConditionTypes(s.condition,['calendar','vacation','binary']);
    const season=s.season||null;
    const seasonEnabled=d.querySelector('#seasonEnabled');
    seasonEnabled.checked=!!season;
    if(season) {
      d.querySelector('#seasonStartAnchor').value=season.start_anchor||'first_advent';
      const [startMonth,startDay]=(season.start_date||'01-01').split('-');
      d.querySelector('#seasonStartDay').value=Number(startDay)||1;
      d.querySelector('#seasonStartMonth').value=Number(startMonth)||1;
      d.querySelector('#seasonStartOffset').value=season.start_offset_days??0;
      d.querySelector('#seasonEndAnchor').value=season.end_anchor||'epiphany';
      const [endMonth,endDay]=(season.end_date||'12-31').split('-');
      d.querySelector('#seasonEndDay').value=Number(endDay)||31;
      d.querySelector('#seasonEndMonth').value=Number(endMonth)||12;
      d.querySelector('#seasonEndOffset').value=season.end_offset_days??0;
      d.querySelector('#seasonInvert').checked=!!season.invert;
    }
    const updateSeasonFields=()=>{
      d.querySelector('#seasonFields').hidden=!seasonEnabled.checked;
      const startFixed=d.querySelector('#seasonStartAnchor').value==='fixed';
      const endFixed=d.querySelector('#seasonEndAnchor').value==='fixed';
      d.querySelector('#seasonStartDate').hidden=!startFixed;
      d.querySelector('#seasonEndDate').hidden=!endFixed;
      const previewById=new Map((this.data?.season_preview||[]).map(item=>[item.id,item.date]));
      const formatPreview=(anchor)=>{const value=previewById.get(anchor);if(!value)return '';const [year,month,day]=value.split('-');return this.t('editor.next_occurrence',{date:day+'.'+month+'.'+year});};
      for(const [side,anchor,fixed] of [['Start',d.querySelector('#seasonStartAnchor').value,startFixed],['End',d.querySelector('#seasonEndAnchor').value,endFixed]]){
        const preview=d.querySelector('#season'+side+'Preview');
        const dateText=fixed?'':formatPreview(anchor);
        preview.textContent=dateText;
        preview.hidden=!dateText;
      }
      d.querySelector('#seasonStartOffsetLabel').hidden=startFixed;
      d.querySelector('#seasonStartOffset').hidden=startFixed;
      d.querySelector('#seasonEndOffsetLabel').hidden=endFixed;
      d.querySelector('#seasonEndOffset').hidden=endFixed;
    };
    seasonEnabled.onchange=updateSeasonFields;
    d.querySelector('#seasonStartAnchor').onchange=updateSeasonFields;
    d.querySelector('#seasonEndAnchor').onchange=updateSeasonFields;
    updateSeasonFields();
    d.querySelector('#vacationMode').value=existingVacation?.vacation_mode||'none';
    const binaryEnabled=d.querySelector('#binaryEnabled');
    const binaryEntity=d.querySelector('#binaryEntity');
    const calendarEntity=d.querySelector('#calendarEntity');
    binaryEnabled.checked=!!existingBinary;
    if(existingBinary) {
      binaryEntity.value=existingBinary.entity_id||'';
      d.querySelector('#binaryWhen').value=(existingBinary.state==='off'||existingBinary.invert)?'off':'on';
    }
    const updateBinaryFields=()=>{d.querySelector('#binaryFields').hidden=!binaryEnabled.checked;};
    binaryEntity.hass=this._hass;
    binaryEntity.includeDomains=['input_boolean','binary_sensor'];
    binaryEntity.value=existingBinary?.entity_id||'';
    binaryEntity.addEventListener('value-changed',ev=>{binaryEntity.value=ev.detail?.value||'';});
    calendarEntity.hass=this._hass;
    calendarEntity.includeDomains=['calendar'];
    calendarEntity.value=existingCalendar?.calendar_entity_id||'';
    calendarEntity.addEventListener('value-changed',ev=>{calendarEntity.value=ev.detail?.value||'';});
    const existingPresence=this.presenceConditionInfo(baseCondition);
    const existingAdvancedPresence=this.presenceAdvancedInfo(baseCondition);
    const presenceSearch=d.querySelector('#presenceSearch');
    const presenceList=d.querySelector('#presencePersonList');
    const selectedPresenceIds=new Set(existingPresence?.entityIds||[]);
    const renderPresenceList=()=>{
      const term=(presenceSearch.value||'').trim().toLocaleLowerCase(this.getLocale());
      const people=this.presenceEntities().filter(item=>(item.name+' '+item.entity_id).toLocaleLowerCase(this.getLocale()).includes(term));
      presenceList.innerHTML=people.length?people.map(item=>'<label class="presence-person"><input type="checkbox" class="presence-person-check" value="'+esc(item.entity_id)+'" '+(selectedPresenceIds.has(item.entity_id)?'checked':'')+'><span>'+esc(item.name||item.entity_id)+'</span></label>').join(''):'<p class="muted-note">Keine passenden Personen gefunden.</p>';
      presenceList.querySelectorAll('.presence-person-check').forEach(input=>input.onchange=()=>{if(input.checked)selectedPresenceIds.add(input.value);else selectedPresenceIds.delete(input.value);});
    };
    presenceSearch.oninput=renderPresenceList;
    renderPresenceList();
    const advancedRows=d.querySelector('#presenceAdvancedRows');
    const advancedPresenceRows=(existingAdvancedPresence||[{entity_id:'',zone_entity_id:(this.data?.zones||[]).find(z=>z.entity_id==='zone.home')?.entity_id||this.data?.zones?.[0]?.entity_id||'',invert:false}]).map(item=>({...item}));
    const renderAdvancedPresenceRows=()=>{
      const entities=this.presenceAdvancedEntities();
      const zones=this.data?.zones||[];
      const entityOptions='<option value="">'+this.t('editor.select_entity')+'</option>'+entities.map(item=>'<option value="'+esc(item.entity_id)+'">'+esc(item.name||item.entity_id)+' ('+esc(item.entity_id)+')</option>').join('');
      const zoneOptions=zones.map(item=>'<option value="'+esc(item.entity_id)+'">'+esc(item.name||item.entity_id)+'</option>').join('');
      advancedRows.innerHTML=advancedPresenceRows.map((item,index)=>'<div class="target-edit presence-advanced-row" data-index="'+index+'"><label>'+this.t('editor.person_or_device')+'</label><select class="presence-advanced-entity">'+entityOptions+'</select><label>'+this.t('editor.zones_multi_select')+'</label><select class="presence-advanced-zone" multiple size="'+Math.min(5,Math.max(3,zones.length))+'">'+zoneOptions+'</select><small class="muted-note">'+this.t('editor.zone_multi_select_help')+'</small><label>'+this.t('editor.location_condition')+'</label><select class="presence-advanced-match"><option value="inside">'+this.t('editor.must_be_in_zone')+'</option><option value="outside">'+this.t('editor.must_be_outside_zones')+'</option></select><button type="button" class="remove danger">'+this.t('common.remove')+'</button></div>').join('');
      advancedRows.querySelectorAll('.presence-advanced-row').forEach(row=>{
        const index=Number(row.dataset.index),item=advancedPresenceRows[index];
        row.querySelector('.presence-advanced-entity').value=item.entity_id||'';
        const zoneSelect=row.querySelector('.presence-advanced-zone');
        const selectedZones=Array.isArray(item.zone_entity_ids)?item.zone_entity_ids:(item.zone_entity_id?[item.zone_entity_id]:[]);
        [...zoneSelect.options].forEach(option=>option.selected=selectedZones.includes(option.value));
        row.querySelector('.presence-advanced-match').value=item.invert?'outside':'inside';
        row.querySelector('.presence-advanced-entity').onchange=ev=>{item.entity_id=ev.target.value;};
        zoneSelect.onchange=()=>{item.zone_entity_ids=[...zoneSelect.selectedOptions].map(option=>option.value);item.zone_entity_id=item.zone_entity_ids[0]||'';};
        row.querySelector('.presence-advanced-match').onchange=ev=>{item.invert=ev.target.value==='outside';};
        row.querySelector('.remove').onclick=()=>{advancedPresenceRows.splice(index,1);renderAdvancedPresenceRows();};
      });
    };
    d.querySelector('#addPresenceRow').onclick=()=>{advancedPresenceRows.push({entity_id:'',zone_entity_ids:(this.data?.zones||[]).filter(z=>z.entity_id==='zone.home').map(z=>z.entity_id),invert:false});renderAdvancedPresenceRows();};
    renderAdvancedPresenceRows();
    binaryEnabled.onchange=updateBinaryFields;updateBinaryFields();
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
    const presenceMode=d.querySelector('#presenceMode');
    const presenceEnabled=d.querySelector('#presenceEnabled');
    presenceEnabled.checked=!!existingPresence||!!existingAdvancedPresence;
    const updatePresenceEnabled=()=>{d.querySelector('#presenceFields').hidden=!presenceEnabled.checked;};
    presenceEnabled.onchange=updatePresenceEnabled;
    updatePresenceEnabled();
    presenceMode.value=existingPresence?.mode||(existingAdvancedPresence?'advanced':'none');
    const updatePresenceFields=()=>{const mode=presenceMode.value;d.querySelector('#presencePeople').hidden=!['any_home','all_home','none_home'].includes(mode);d.querySelector('#presenceAdvanced').hidden=mode!=='advanced';};
    presenceMode.onchange=updatePresenceFields;updatePresenceFields();
this.bindActionStepRows(d,row=>{const entityId=row.dataset.entity||'',labelId=row.dataset.labelId||'';row.remove();const selector=labelId?'[data-schedule-label="'+CSS.escape(labelId)+'"]':'[data-schedule-entity="'+CSS.escape(entityId)+'"]';const checkbox=d.querySelector(selector);if(checkbox)checkbox.checked=false;this.renumberTargets(d);this.updateSuggestedScheduleName(d);});
    this.setupScheduleTargetSelection(d,s);
    const updateScheduleSummary=()=>{
      const type=d.querySelector('#type')?.value||'fixed';
      const time=type==='fixed'?d.querySelector('#time')?.value||'07:00':this.t(type==='sunrise'?'editor.at_sunrise':'editor.at_sunset');
      const repeat=d.querySelector('[name="repeat"]:checked')?.value||'weekly';
      const selectedDays=[...d.querySelectorAll('[data-day]:checked')].map(input=>input.parentElement.textContent.trim());
      const targetCount=d.querySelectorAll('#targets > .target-edit').length;
      const conditionCount=Number(d.querySelector('#presenceEnabled')?.checked||false)+Number((d.querySelector('#vacationMode')?.value||'none')!=='none')+Number(d.querySelector('#binaryEnabled')?.checked||false)+Number(d.querySelector('#calendarEnabled')?.checked||false)+Number(d.querySelector('#seasonEnabled')?.checked||false);
      const summary=d.querySelector('#schedule-summary');
      if(summary)summary.textContent=this.t('editor.summary_schedule',{time,days:repeat==='weekly'?(selectedDays.join(', ')||this.t('editor.no_days')):this.t(repeat==='once'?'editor.once':'editor.repeat'),targets:targetCount,actionSummary:this.actionSummary(d),conditions:conditionCount,conditionText:conditionCount?this.t('editor.conditions_active',{count:conditionCount}):this.t('editor.no_conditions')});
    };
    d.addEventListener('change',updateScheduleSummary);
    d.addEventListener('input',updateScheduleSummary);
    d.addEventListener('click',updateScheduleSummary);
    updateScheduleSummary();
    const nameInput=d.querySelector('#name');
    nameInput.dataset.manuallyEdited='false';
    nameInput.oninput=()=>{nameInput.dataset.manuallyEdited='true';};
    d.querySelector('#cancel').onclick=()=>d.close();
    d.querySelector('#cancel-edit').onclick=()=>d.close();
    d.querySelector('#save').onclick=async()=>{try{
      const targets=[...d.querySelectorAll('#targets > .target-edit')].map(row=>{
        const label_id=row.dataset.labelId||'';
        const entity_id=row.dataset.entity||'';
        if(label_id){
          const label_actions=this.readLabelDomainActions(row);
          const entity_overrides=this.readLabelEntityOverrides(row);
          const excluded_entity_ids=this.readLabelExcludedEntityIds(row); return {label_id,service:'homeassistant.turn_on',service_data:{},label_actions,excluded_entity_ids,entity_overrides,value_label:this.t('target.label_actions')};
        }
        const service=row.querySelector('.service').value;
        const action=this.targetActions(entity_id).find(item=>item.service===service);
        if(!action)return null;
        const field=action.field;let service_data={};let value_label=action.label;
        if(field){
          Object.assign(service_data,this.readActionFieldValues(row,field));
          if(field.type==='fields')value_label=action.label;
          else if(field.type!=='json')value_label=field.label+': '+Object.values(service_data).join(', ');
        }
        return {entity_id,service,service_data,value_label};
      }).filter(x=>(x&&x.entity_id)||(x&&x.label_id));
      if(!targets.length) throw new Error(this.t('validation.target_required'));
      const presenceMode=d.querySelector('#presenceEnabled').checked?d.querySelector('#presenceMode').value:'none';
      const conditionWithoutPresence=this.removeConditionTypes(baseCondition,['home','away','zone']);
      let condition=presenceMode==='none'?conditionWithoutPresence:baseCondition;
      if(['any_home','all_home','none_home'].includes(presenceMode)){
        const entityIds=[...selectedPresenceIds];
        if(!entityIds.length) throw new Error(this.t('validation.person_required'));
        const type=presenceMode==='none_home'?'away':'home',leaves=entityIds.map(entity_id=>({type,entity_id}));
        const presenceNode=leaves.length===1?leaves[0]:{operator:presenceMode==='any_home'?'or':'and',children:leaves};
        condition=conditionWithoutPresence?{operator:'and',children:[conditionWithoutPresence,presenceNode]}:presenceNode;
      } else if(presenceMode==='advanced'){
        if(!advancedPresenceRows.length) throw new Error(this.t('validation.advanced_presence_required'));
        const seenAny=new Set(),seenInside=new Set();
        const leaves=advancedPresenceRows.map(item=>{
          if(!item.entity_id) throw new Error(this.t('validation.person_device_required'));
          const zoneIds=Array.isArray(item.zone_entity_ids)?item.zone_entity_ids:(item.zone_entity_id?[item.zone_entity_id]:[]);
          if(!zoneIds.length) throw new Error(this.t('validation.zone_required'));
          const invert=!!item.invert;
          if(!invert&&seenAny.has(item.entity_id)) throw new Error(this.t('validation.duplicate_inside_zone'));
          if(invert&&seenInside.has(item.entity_id)) throw new Error(this.t('validation.duplicate_person_device'));
          seenAny.add(item.entity_id);
          if(!invert) seenInside.add(item.entity_id);
          return {type:'zone',entity_id:item.entity_id,zone_entity_ids:zoneIds,invert};
        });
        const presenceNode=leaves.length===1?leaves[0]:{operator:'and',children:leaves};
        condition=conditionWithoutPresence?{operator:'and',children:[conditionWithoutPresence,presenceNode]}:presenceNode;
      }
      const calendarEntityId=d.querySelector('#calendarEnabled').checked?(d.querySelector('#calendarEntity').value||''):'';
      if(d.querySelector('#calendarEnabled').checked&&!calendarEntityId) throw new Error(this.t('validation.calendar_required'));
      if(calendarEntityId) {
        const match=d.querySelector('#calendarMatch').value;
        const title=d.querySelector('#calendarTitle').value.trim();
        if(match==='title'&&!title) throw new Error(this.t('validation.calendar_search_required'));
        const calendarCondition={type:'calendar',calendar_entity_id:calendarEntityId,calendar_match:match,calendar_title:title,invert:d.querySelector('#calendarInvert').checked};
        condition=condition?{operator:'and',children:[condition,calendarCondition]}:calendarCondition;
      }
      const vacationMode=d.querySelector('#vacationMode').value;
      if(vacationMode!=='none') {
        const vacationCondition={type:'vacation',vacation_mode:vacationMode};
        condition=condition?{operator:'and',children:[condition,vacationCondition]}:vacationCondition;
      }
      if(d.querySelector('#binaryEnabled').checked) {
        const entity_id=d.querySelector('#binaryEntity').value||'';
        if(!entity_id) throw new Error(this.t('validation.binary_entity_required'));
        const binaryCondition={type:'binary',entity_id,state:'on',invert:d.querySelector('#binaryWhen').value==='off'};
        condition=condition?{operator:'and',children:[condition,binaryCondition]}:binaryCondition;
      }
      const repeat=d.querySelector('[name="repeat"]:checked')?.value||'weekly';
      const weekdays=repeat==='weekly'?[...d.querySelectorAll('[data-day]:checked')].map(x=>Number(x.dataset.day)):[];
      if(repeat==='weekly'&&!weekdays.length) throw new Error(this.t('validation.weekday_required'));
      const startDate=repeat==='once'?d.querySelector('#onceDate').value:(s.start_date||new Date().toLocaleDateString('en-CA'));
      if(!startDate) throw new Error(this.t('validation.execution_date_required'));
      let season=null;
      if(d.querySelector('#seasonEnabled').checked) {
        const startAnchor=d.querySelector('#seasonStartAnchor').value;
        const endAnchor=d.querySelector('#seasonEndAnchor').value;
        const readSeasonDate=(prefix,label)=>{
          const day=Number(d.querySelector('#'+prefix+'Day').value);
          const month=Number(d.querySelector('#'+prefix+'Month').value);
          const maxDay=new Date(Date.UTC(2000,month,0)).getUTCDate();
          if(!Number.isInteger(day)||!Number.isInteger(month)||month<1||month>12||day<1||day>maxDay) throw new Error(this.t('validation.season_date_invalid',{label}));
          return String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
        };
        const startDateValue=startAnchor==='fixed'?readSeasonDate('seasonStart','den Beginn'):'',
          endDateValue=endAnchor==='fixed'?readSeasonDate('seasonEnd','das Ende'):'';
        season={enabled:true,start_anchor:startAnchor,start_date:startAnchor==='fixed'?startDateValue:null,start_offset_days:startAnchor==='fixed'?0:Number(d.querySelector('#seasonStartOffset').value||0),end_anchor:endAnchor,end_date:endAnchor==='fixed'?endDateValue:null,end_offset_days:endAnchor==='fixed'?0:Number(d.querySelector('#seasonEndOffset').value||0),invert:d.querySelector('#seasonInvert').checked};
      }
      const firstLabel=(this.data?.labels||[]).find(item=>item.label_id===targets[0]?.label_id);const item={...s,name:d.querySelector('#name').value.trim()||(targets[0]?.label_id?(firstLabel?.name||targets[0].label_id):this.stateName(targets[0]?.entity_id)),targets,time_type:d.querySelector('#type').value,time:d.querySelector('#time').value,offset:Number(d.querySelector('#offset').value||0),repeat_type:repeat,annual_mode:null,annual_date:null,season_day_id:null,interval_weeks:1,weekdays,start_date:startDate,end_date:null,condition,season};
      await this.ws({type:'zeitplan/save',schedule:item});d.close();await refreshAllZeitplanCards();
    }catch(e){alert(this.t('error.save_failed',{error:e.message}));}};
    if(!d.open)d.showModal();
  }
  setupScheduleTargetSelection(dialog, schedule) {
    const tree=dialog.querySelector('#schedule-target-tree');
    if(!tree)return;
    const available=getZeitplanSelectableEntities(this.data||{},tree.dataset.showAll==='true').map(id=>{
      const state=this._hass?.states?.[id],domain=id.split('.')[0];
      return {id,domain,name:state?.attributes?.friendly_name||id,
        floor:this.data?.entity_floors?.[id]||'__no_floor__',
        area:this.data?.entity_areas?.[id]||'__no_area__',
        state:state?.state||''};
    }).filter(item=>this.targetActions(item.id).length>0);
    const floors=new Map();
    available.forEach(item=>{
      if(!floors.has(item.floor))floors.set(item.floor,new Map());
      const rooms=floors.get(item.floor);
      if(!rooms.has(item.area))rooms.set(item.area,[]);
      rooms.get(item.area).push(item);
    });
    const floorNames=new Map((this.data?.floors||[]).map(item=>[item.floor_id,item.name]));
    const areaNames=new Map((this.data?.areas||[]).map(item=>[item.area_id,item.name]));
    const selectedEntities=new Set((schedule.targets||[]).map(target=>target.entity_id).filter(Boolean));
    const selectedLabels=new Set((schedule.targets||[]).map(target=>target.label_id).filter(Boolean));
    const floorHtml=[...floors.entries()].sort((a,b)=>a[0]==='__no_floor__'?1:b[0]==='__no_floor__'?-1:(floorNames.get(a[0])||a[0]).localeCompare(floorNames.get(b[0])||b[0],this.getLocale())).map(([floorId,rooms])=>{
      const floorName=floorId==='__no_floor__'?this.t('picker.no_floor'):floorNames.get(floorId)||floorId;
      const roomHtml=[...rooms.entries()].sort((a,b)=>(areaNames.get(a[0])||this.t('picker.no_area')).localeCompare(areaNames.get(b[0])||this.t('picker.no_area'),this.getLocale())).map(([areaId,items])=>{
        const roomName=areaId==='__no_area__'?this.t('picker.no_area'):areaNames.get(areaId)||areaId;
        const sorted=items.sort((a,b)=>a.name.localeCompare(b.name,this.getLocale()));
        return '<details class="zp-target-selection-room"><summary class="zp-target-selection-room-head"><b>'+esc(roomName)+'</b><small>'+sorted.length+'</small></summary><div class="zp-target-selection-entities">'+sorted.map(item=>'<label class="zp-target-selection-entity"><input type="checkbox" data-schedule-entity="'+esc(item.id)+'" '+(selectedEntities.has(item.id)?'checked':'')+'><span>'+esc(item.name)+'</span><small>'+esc(item.domain)+' · '+esc(item.state)+'</small></label>').join('')+'</div></details>';
      }).join('');
      return '<details class="zp-target-selection-floor" open><summary><b>'+esc(floorName)+'</b><small>'+[...rooms.values()].reduce((count,items)=>count+items.length,0)+'</small></summary><div class="zp-target-selection-rooms">'+roomHtml+'</div></details>';
    }).join('');
    const canSelectLabels=!!(this.data?.access_profile?.admin||this.data?.access_profile?.unrestricted);
    const labels=canSelectLabels?(this.data?.labels||[]):[];
    const labelsHtml=labels.map(label=>{
      const count=Object.values(this.data?.entity_labels||{}).filter(ids=>Array.isArray(ids)&&ids.includes(label.label_id)).length;
      return '<label class="zp-target-selection-entity"><input type="checkbox" data-schedule-label="'+esc(label.label_id)+'" '+(selectedLabels.has(label.label_id)?'checked':'')+'><span>'+esc(label.name)+'</span><small>'+count+' '+esc(this.t('picker.entities'))+'</small></label>';
    }).join('');
    const ungroupedScheduleEntities=(this.data?.all_entities||[]).filter(id=>!(this.data?.predefined_entities||[]).includes(id)).map(id=>{const state=this._hass?.states?.[id],domain=id.split('.')[0];return {id,domain,name:state?.attributes?.friendly_name||id,floor:this.data?.entity_floors?.[id]||'__no_floor__',area:this.data?.entity_areas?.[id]||'__no_area__',state:state?.state||''};}).filter(item=>this.targetActions(item.id).length>0);
    const showAllControl=this.data?.all_entities_allowed?'<label class="advanced-check"><input type="checkbox" data-schedule-show-all> '+esc(this.t('entities.show_all'))+'</label>':'';
    const ungroupedHtml=ungroupedScheduleEntities.map(item=>'<label class="zp-target-selection-entity"><input type="checkbox" data-schedule-entity="'+esc(item.id)+'" '+(selectedEntities.has(item.id)?'checked':'')+'><span>'+esc(item.name)+'</span><small>'+esc(item.domain)+' · '+esc(item.state)+'</small></label>').join('');
    tree.innerHTML=showAllControl+floorHtml+(this.data?.all_entities_allowed?'<details class="zp-target-selection-floor zp-ungrouped-entities"><summary><b>'+esc(this.t('entities.show_all'))+'</b><small>'+ungroupedScheduleEntities.length+'</small></summary><div class="zp-target-selection-entities">'+ungroupedHtml+'</div></details>':'')+(canSelectLabels?'<details class="zp-target-selection-floor" open><summary><b>Labels</b><small>'+labels.length+'</small></summary><div class="zp-target-selection-entities">'+(labelsHtml||'<p class="muted-note">'+esc(this.t('target.no_label_members'))+'</p>')+'</div></details>':'')||'<p class="muted-note">'+esc(this.t('picker.no_matching_entities'))+'</p>';
    const syncTargets=()=>{
      const entityIds=[...tree.querySelectorAll('[data-schedule-entity]:checked')].map(input=>input.dataset.scheduleEntity);
      const labelIds=[...tree.querySelectorAll('[data-schedule-label]:checked')].map(input=>input.dataset.scheduleLabel);
      const targetContainer=dialog.querySelector('#targets');
      const currentRows=[...targetContainer.querySelectorAll(':scope > .target-edit')];
      currentRows.forEach(row=>{
        const entityId=row.dataset.entity||'',labelId=row.dataset.labelId||'';
        if((entityId&&!entityIds.includes(entityId))||(labelId&&!labelIds.includes(labelId))||(!entityId&&!labelId))row.remove();
      });
      const currentEntities=new Set([...targetContainer.querySelectorAll(':scope > .target-edit')].map(row=>row.dataset.entity).filter(Boolean));
      const currentLabels=new Set([...targetContainer.querySelectorAll(':scope > .target-edit')].map(row=>row.dataset.labelId).filter(Boolean));
      entityIds.forEach(id=>{
        if(currentEntities.has(id))return;
        const actions=this.targetActions(id),domain=id.split('.')[0],state=this._hass?.states?.[id]?.state;
        const stateService=state==='on'?domain+'.turn_on':state==='off'?domain+'.turn_off':state==='open'?'cover.open_cover':state==='closed'?'cover.close_cover':null;
        const action=actions.find(item=>item.service===stateService)||actions[0];
        let serviceData={};
        if(action?.field){
          if(action.field.type==='fields')serviceData=Object.fromEntries(action.field.fields.filter(field=>field.defaultValue!==undefined).map(field=>[field.key,field.defaultValue]));
          else if(action.field.defaultValue!==undefined)serviceData={[action.field.key]:action.field.defaultValue};
        }
        targetContainer.insertAdjacentHTML('beforeend',this.targetEditor({entity_id:id,service:action?.service||'homeassistant.turn_on',service_data:serviceData}));
      });
      labelIds.forEach(id=>{
        if(currentLabels.has(id))return;
        targetContainer.insertAdjacentHTML('beforeend',this.targetEditor({label_id:id,service:'homeassistant.turn_on',service_data:{},label_actions:{},excluded_entity_ids:[]}));
      });
      this.bindActionStepRows(dialog,row=>{const entityId=row.dataset.entity||'',labelId=row.dataset.labelId||'';row.remove();const selector=labelId?'[data-schedule-label="'+CSS.escape(labelId)+'"]':'[data-schedule-entity="'+CSS.escape(entityId)+'"]';const checkbox=tree.querySelector(selector);if(checkbox)checkbox.checked=false;this.renumberTargets(dialog);this.updateSuggestedScheduleName(dialog);});
    };
    tree.querySelectorAll('[data-schedule-entity],[data-schedule-label]').forEach(input=>input.addEventListener('change',syncTargets));
    const showAllSchedule=tree.querySelector('[data-schedule-show-all]');if(showAllSchedule){const ungrouped=tree.querySelector('.zp-ungrouped-entities');if(ungrouped)ungrouped.hidden=true;showAllSchedule.onchange=()=>{if(ungrouped)ungrouped.hidden=!showAllSchedule.checked;};}
    this.bindActionStepRows(dialog,row=>{const entityId=row.dataset.entity||'',labelId=row.dataset.labelId||'';row.remove();const selector=labelId?'[data-schedule-label="'+CSS.escape(labelId)+'"]':'[data-schedule-entity="'+CSS.escape(entityId)+'"]';const checkbox=tree.querySelector(selector);if(checkbox)checkbox.checked=false;this.renumberTargets(dialog);this.updateSuggestedScheduleName(dialog);});
  }
  targetEditor(t) {
    const domain=(t.entity_id||'').split('.')[0],service=t.service||({cover:'cover.set_cover_position',light:'light.turn_on',climate:'climate.set_temperature',switch:'switch.turn_on',fan:'fan.set_percentage',number:'number.set_value',input_number:'input_number.set_value'}[domain]||'homeassistant.turn_on');
    const value=t.service_data?.position??t.service_data?.brightness_pct??t.service_data?.temperature??t.service_data?.percentage??t.service_data?.value??100;
    const serviceData=JSON.stringify(t.service_data||{});
    return '<div class="target-edit" data-entity="'+esc(t.entity_id||'')+'" data-service="'+esc(service)+'" data-service-data="'+esc(serviceData)+'"><button type="button" class="remove">'+this.t('common.remove')+'</button><ha-entity-picker class="entity" label="'+this.t('entity.target')+'" placeholder="'+this.t('editor.select_entity')+'" show-entity-id></ha-entity-picker><label>'+this.t('editor.action')+'</label><select class="service"></select><div class="value-area"><input class="value" type="number" step="any" value="'+esc(value)+'"></div></div>';
  }
  targetActionsPreset(entityId, includeGeneric = true) {
    const domain=(entityId||'').split('.')[0];
    const attrs=this._hass.states[entityId]?.attributes||{};
    const number=(service,label,key,min,max,step,defaultValue)=>({service,label,field:{type:'number',label,key,min,max,step,defaultValue}});
    const plain=(service,label)=>({service,label});
    const choice=(service,label,key,options,defaultValue)=>({service,label,field:{type:'select',label,key,options,defaultValue}});
    if(domain==='light') {
      // Home Assistant reports ['onoff'] for lights that only support switching.
      // Brightness and color-capable modes can use the brightness percentage action.
      const supportedModes=attrs.supported_color_modes;
      const supportsBrightness=Array.isArray(supportedModes)&&supportedModes.length
        ? supportedModes.some(mode=>mode!=='onoff')
        : attrs.brightness!=null||(Number(attrs.supported_features||0)&1)!==0;
      return supportsBrightness
        ? [
            number('light.turn_on',this.t('action.turn_on_brightness'),'brightness_pct',1,100,1,attrs.brightness_pct??(attrs.brightness!=null?Math.round(Number(attrs.brightness)/255*100):100)),
            plain('light.turn_off',this.t('action.turn_off'))
          ]
        : [
            plain('light.turn_on',this.t('action.turn_on')),
            plain('light.turn_off',this.t('action.turn_off'))
          ];
    }
    if(domain==='switch'||domain==='input_boolean') return [
      plain(domain+'.turn_on',this.t('action.turn_on')),plain(domain+'.turn_off',this.t('action.turn_off'))
    ];
    if(domain==='cover') return [
      plain('cover.open_cover',this.t('action.open')),plain('cover.close_cover',this.t('action.close')),plain('cover.stop_cover',this.t('action.stop')),
      number('cover.set_cover_position',this.t('action.set_position'),'position',0,100,1,attrs.current_position??0)
    ];
    if(domain==='climate') {
      const result=[];
      const min=Number(attrs.min_temp??5),max=Number(attrs.max_temp??35),step=Number(attrs.target_temp_step??0.5);
      result.push(number('climate.set_temperature',this.t('action.set_temperature'),'temperature',min,max,step,attrs.temperature??attrs.current_temperature??20));
      if(Array.isArray(attrs.hvac_modes)&&attrs.hvac_modes.length) result.push(choice('climate.set_hvac_mode',this.t('action.set_hvac_mode'),'hvac_mode',attrs.hvac_modes,attrs.hvac_mode||attrs.hvac_modes[0]));
      result.push(plain('climate.turn_off',this.t('action.turn_off')));
      return result;
    }
    if(domain==='fan') {
      const result=[plain('fan.turn_on',this.t('action.turn_on')),plain('fan.turn_off',this.t('action.turn_off')),number('fan.set_percentage',this.t('action.set_speed'),'percentage',1,100,1,attrs.percentage??100)];
      if(Array.isArray(attrs.preset_modes)&&attrs.preset_modes.length) result.push(choice('fan.set_preset_mode',this.t('action.set_preset_mode'),'preset_mode',attrs.preset_modes,attrs.preset_mode||attrs.preset_modes[0]));
      return result;
    }
    if(domain==='media_player') return [
      plain('media_player.turn_on',this.t('action.turn_on')),plain('media_player.turn_off',this.t('action.turn_off')),
      plain('media_player.media_play_pause',this.t('action.play_pause')),
      number('media_player.volume_set',this.t('action.set_volume'),'volume_level',0,1,0.01,attrs.volume_level??0.5)
    ];
    if(domain==='number'||domain==='input_number') return [
      number(domain+'.set_value',this.t('action.set_value'),'value',Number(attrs.min??0),Number(attrs.max??100),Number(attrs.step??1),Number(this._hass.states[entityId]?.state??attrs.min??0))
    ];
    if(domain==='select'||domain==='input_select') {
      const options=attrs.options||[];
      return options.length?[choice(domain+'.select_option',this.t('action.select_option'),'option',options,this._hass.states[entityId]?.state||options[0])]:[];
    }
    if(domain==='input_text') return [{service:'input_text.set_value',label:this.t('action.set_text'),field:{type:'text',label:this.t('action.text_value'),key:'value',defaultValue:this._hass.states[entityId]?.state||''}}];
    if(domain==='lock') return [plain('lock.lock',this.t('action.lock')),plain('lock.unlock',this.t('action.unlock'))];
    if(domain==='button') return [plain('button.press',this.t('action.press_button'))];
    if(domain==='scene') return [plain('scene.turn_on',this.t('action.activate_scene'))];
    if(domain==='script') return [plain('script.turn_on',this.t('action.run_script'))];
    if(domain==='sensor'||domain==='binary_sensor') return [];
    return includeGeneric
      ? [plain('homeassistant.turn_on',this.t('action.turn_on')),plain('homeassistant.turn_off',this.t('action.turn_off'))]
      : [];
  }
  targetActions(entityId, includeGeneric = true) {
    // Keep the normal editor focused on curated, device-appropriate actions.
    // Integration-specific services (for example Samsung TV "Set Art Mode")
    // belong to advanced service tooling, not the everyday Step 3 controls.
    const registered=this._hass?.services||{};
    return this.targetActionsPreset(entityId,includeGeneric).filter(item=>{
      const [domain,name]=item.service.split('.',2);
      return Boolean(registered[domain]?.[name]);
    });
  }
  actionSummary(container) {
    const rows=[...container.querySelectorAll('#targets > .target-edit')];
    if(!rows.length)return this.t('editor.no_actions');
    return rows.map(row=>{
      const labelId=row.dataset.labelId||'';
      if(labelId){
        const label=(this.data?.labels||[]).find(item=>item.label_id===labelId);
        const configured=[...row.querySelectorAll('.label-domain-action')].filter(panel=>panel.querySelector('.service')?.value!=='__none__').length;
        return (label?.name||labelId)+': '+this.t('editor.label_actions_count',{count:configured});
      }
      const entityId=row.dataset.entity||'';
      const name=entityId?this.stateName(entityId):this.t('target.choose');
      const service=row.querySelector('.service')?.value||'';
      const action=entityId?this.targetActions(entityId).find(item=>item.service===service):null;
      const field=action?.field;
      const control=row.querySelector('.value');
      let value='';
      if(field&&field.type!=='json'&&field.type!=='fields'&&control?.value!==undefined&&control.value!==''){
        value=' ('+control.value+(field.key==='temperature'?' °C':field.key==='brightness_pct'||field.key==='position'||field.key==='percentage'?' %':'')+')';
      } else if(field?.type==='fields'){
        const values=this.readActionFieldValues(row,field);
        const first=Object.values(values)[0];
        if(first!==undefined)value=' ('+String(Array.isArray(first)?first.join(', '):first)+')';
      }
      return name+': '+(action?.label||service||this.t('target.choose_first'))+value;
    }).join('; ');
  }
  actionSelectorHtml(field, stored, className='value') {
    const selector=field.selector||{},type=field.selectorType||'text',value=stored??field.defaultValue??'';
    const common=' class="'+className+'" data-action-field="'+esc(field.key)+'" data-action-type="'+esc(type)+'"';
    let control='';
    if(type==='boolean'){
      control='<input'+common+' type="checkbox" '+(value===true?'checked':'')+'>';
    } else if(type==='number'){
      const min=selector.min,max=selector.max,step=selector.step??1,mode=selector.mode||'box';
      if(mode==='slider'&&Number.isFinite(Number(min))&&Number.isFinite(Number(max))){
        control='<div class="range-value"><input'+common+' type="range" min="'+esc(min)+'" max="'+esc(max)+'" step="'+esc(step)+'" value="'+esc(value!==''?value:min)+'"><output>'+esc(value!==''?value:min)+'</output></div>';
      } else {
        control='<input'+common+' type="number" '+(min!==undefined?'min="'+esc(min)+'"':'')+' '+(max!==undefined?'max="'+esc(max)+'"':'')+' step="'+esc(step)+'" value="'+esc(value)+'">';
      }
    } else if(type==='select'){
      const options=(field.options||selector.options||[]).map(option=>{
        const optionValue=typeof option==='object'?option.value:option;
        const label=typeof option==='object'?(option.label||option.name||option.value):option;
        return '<option value="'+esc(optionValue)+'" '+((Array.isArray(value)?value.includes(optionValue):String(optionValue)===String(value))?'selected':'')+'>'+esc(label)+'</option>';
      }).join('');
      control='<select'+common+(selector.multiple?' multiple':'')+'>'+options+'</select>';
    } else if(type==='entity'){
      const domains=selector.domain?(Array.isArray(selector.domain)?selector.domain:[selector.domain]):[];
      const entities=(this.data?.all_entities||[]).filter(id=>!domains.length||domains.includes(id.split('.')[0]));
      const selected=Array.isArray(value)?value:[value].filter(Boolean);
      control='<select'+common+(selector.multiple?' multiple':'')+'>'+entities.map(id=>'<option value="'+esc(id)+'" '+(selected.includes(id)?'selected':'')+'>'+esc(this.stateName(id))+' · '+esc(id)+'</option>').join('')+'</select>';
    } else if(type==='time'||type==='date'||type==='datetime'){
      control='<input'+common+' type="'+(type==='datetime'?'datetime-local':type)+'" value="'+esc(value)+'">';
    } else if(type==='text'){
      const textType=['email','url','password','number'].includes(selector.type)?selector.type:'text';
      const textValue=Array.isArray(value)?value.join('\\n'):value;
      control=selector.multiple||selector.multiline
        ?'<textarea'+common+' rows="3">'+esc(textValue)+'</textarea>'
        :'<input'+common+' type="'+textType+'" value="'+esc(textValue)+'" '+(selector.suffix?'data-suffix="'+esc(selector.suffix)+'"':'')+'>';
    } else if(type==='duration'){
      const parts=[['days','target.duration_days'],['hours','target.duration_hours'],['minutes','target.duration_minutes'],['seconds','target.duration_seconds']];
      const duration=value&&typeof value==='object'?value:{};
      control='<div class="duration-fields">'+parts.map(([part,labelKey])=>'<label>'+esc(this.t(labelKey))+'<input'+common+' data-duration-part="'+part+'" type="number" min="0" max="999" step="1" value="'+esc(duration[part]??0)+'"></label>').join('')+'</div>';
    } else if(type==='color_rgb'){
      const rgb=Array.isArray(value)?value:[255,255,255];
      const hex='#'+rgb.map(part=>Math.max(0,Math.min(255,Number(part)||0)).toString(16).padStart(2,'0')).join('');
      control='<input'+common+' type="color" value="'+hex+'">';
    } else if(type==='duration'){
      control='<input'+common+' type="text" placeholder="HH:MM:SS" value="'+esc(typeof value==='object'?JSON.stringify(value):value)+'">';
    } else {
      control='<input'+common+' type="text" value="'+esc(value)+'">';
    }
    const required=field.required?' <span aria-hidden="true">*</span>':'';
    const description=field.description?'<small class="muted-note">'+esc(field.description)+'</small>':'';
    return '<div class="action-field"><label>'+esc(field.label)+required+'</label>'+control+description+'</div>';
  }
  actionFieldHtml(field, stored, className='value') {
    if(field.type==='fields')return field.fields.map(item=>this.actionSelectorHtml(item,stored?.[item.key],className)).join('');
    let control='';
    if(field.type==='json'){
      const json=JSON.stringify(stored??field.defaultValue??{},null,2);
      control='<textarea class="'+className+'" rows="4" spellcheck="false">'+esc(json)+'</textarea><small>'+esc(field.label)+'</small>';
    } else if(field.type==='select'){
      control='<select class="'+className+'">'+field.options.map(option=>'<option value="'+esc(option)+'" '+(String(option)===String(stored)?'selected':'')+'>'+esc(option)+'</option>').join('')+'</select>';
    } else if(field.type==='text'){
      control='<input class="'+className+'" type="text" value="'+esc(stored??'')+'">';
    } else {
      const min=Number(field.min),max=Number(field.max),step=Number(field.step)||1;
      const useRange=Number.isFinite(min)&&Number.isFinite(max)&&max>min&&(max-min)<=10000;
      if(useRange){
        control='<div class="range-value"><input class="'+className+'" type="range" min="'+esc(min)+'" max="'+esc(max)+'" step="'+esc(step)+'" value="'+esc(stored??field.defaultValue??min)+'"><output>'+esc(stored??field.defaultValue??min)+'</output></div>';
      } else {
        control='<input class="'+className+'" type="number" min="'+esc(field.min)+'" max="'+esc(field.max)+'" step="'+esc(field.step)+'" value="'+esc(stored??'')+'">';
      }
    }
    return '<label>'+esc(field.label)+'</label>'+control;
  }
  readActionFieldValues(container, field, className='value') {
    if(field.type!=='fields'){
      const control=container.querySelector('.'+className);
      let value=control?.value;
      if(field.type==='number'&&value!==undefined)value=Number(value);
      if(field.type==='json'){
        try{const parsed=JSON.parse(value||'{}');if(!parsed||Array.isArray(parsed)||typeof parsed!=='object')throw new Error('invalid');return parsed;}
        catch(e){throw new Error(this.t('target.action_parameters_invalid'));}
      }
      return value===undefined?{}:{[field.key]:value};
    }
    const result={};
    field.fields.forEach(item=>{
      const control=[...container.querySelectorAll('[data-action-field]')].find(input=>input.dataset.actionField===item.key);
      if(!control)return;
      let value;
      if(item.selectorType==='duration'){
        value={};
        container.querySelectorAll('[data-duration-part]').forEach(input=>{value[input.dataset.durationPart]=Number(input.value||0);});
      } else if(control.type==='checkbox')value=control.checked;
      else if(control instanceof HTMLSelectElement&&control.multiple)value=[...control.selectedOptions].map(option=>option.value);
      else if(item.selectorType==='text'&&item.selector?.multiple&&control.tagName==='TEXTAREA')value=control.value.split('\\n').map(part=>part.trim()).filter(Boolean);
      else value=control.value;
      if(item.required&&(value===undefined||value===null||value===''||(Array.isArray(value)&&!value.length)))throw new Error(this.t('target.field_required',{field:item.label}));
      if(value===''&&!item.required)return;
      if(item.selectorType==='number')value=Number(value);
      if(item.selectorType==='color_rgb'&&typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value))value=value.slice(1).match(/.{2}/g).map(part=>parseInt(part,16));
      result[item.key]=value;
    });
    return result;
  }
  bindActionField(container, field, className='value') {
    const ranges=container.querySelectorAll('input[type="range"]');
    ranges.forEach(range=>{
      const output=range.parentElement.querySelector('output');
      const update=()=>{output.textContent=range.value;};
      range.addEventListener('input',update);update();
    });
  }
  renderLabelActionEditor(panel, entityId, stored={}, allowNone=false){
    const actionArea=panel.querySelector('.action-choice'),valueArea=panel.querySelector('.value-area'),serviceSelect=panel.querySelector('.service'),noneButton=panel.querySelector('.label-no-action');
    const actions=this.targetActions(entityId);
    const render=(service,oldData=null)=>{
      serviceSelect.innerHTML=(allowNone?'<option value="__none__">'+this.t('target.no_action')+'</option>':'')+actions.map(action=>'<option value="'+esc(action.service)+'">'+esc(action.label)+'</option>').join('');
      const noAction=service==='__none__'&&allowNone;
      const selected=noAction?null:(actions.find(action=>action.service===service)||actions[0]);
      serviceSelect.value=noAction?'__none__':selected?.service||'';
      actionArea.hidden=false;
      valueArea.hidden=noAction;
      noneButton?.classList.toggle('selected',noAction);
      if(!selected&&!noAction){
        actionArea.innerHTML='';
        valueArea.innerHTML='<p class="muted-note">'+this.t('editor.entity_not_controllable')+'</p>';
        return;
      }
      // Keep action choices available while "Nicht schalten" is active so the
      // user can switch back without closing and reopening the editor.
      actionArea.innerHTML=(actions.length>1||noAction)?actions.map(action=>'<button type="button" class="action-choice-button '+(action.service===selected?.service?'selected':'')+'" data-service="'+esc(action.service)+'">'+esc(action.label.replace(' · Helligkeit','').replace(' einstellen',''))+'</button>').join(''):'';
      actionArea.querySelectorAll('button').forEach(button=>button.onclick=()=>{
        const current=actions.find(action=>action.service===serviceSelect.value);
        const data=current?.field?this.readActionFieldValues(valueArea,current.field,'label-value'):{};
        render(button.dataset.service,data);
      });
      if(noAction)return;
      const field=selected.field;
      if(!field){valueArea.innerHTML='';return;}
      const data=oldData||{};
      const value=field.type==='fields'?data:(data[field.key]!==undefined?data[field.key]:field.defaultValue);
      valueArea.innerHTML=this.actionFieldHtml(field,value,'label-value');
      this.bindActionField(valueArea,field,'label-value');
    };
    if(noneButton)noneButton.onclick=()=>render('__none__');
    render(stored.action==='none'?'__none__':stored.service,stored.service_data||{});
  }
  readLabelActionEditor(panel, entityId, allowNone=false){
    const service=panel.querySelector('.service')?.value||'';
    if(allowNone&&service==='__none__')return null;
    const action=this.targetActions(entityId).find(item=>item.service===service);
    if(!action)throw new Error(this.t('automation.choose_action_entity'));
    let service_data={},value_label=action.label;
    if(action.field){
      Object.assign(service_data,this.readActionFieldValues(panel.querySelector('.value-area'),action.field,'label-value'));
      if(action.field.type!=='fields'&&action.field.type!=='json')value_label=action.field.label+': '+Object.values(service_data).join(', ');
    }
    return {service,service_data,value_label};
  }
  renderLabelActions(row) {
    const container=row.querySelector('.label-actions');if(!container)return;
    const labelId=row.dataset.labelId||'';
    if(!labelId){container.hidden=true;container.innerHTML='';return;}
    container.hidden=false;
    let saved={};try{saved=JSON.parse(row.dataset.labelActions||'{}');}catch(_error){}
    let overrides={};try{overrides=JSON.parse(row.dataset.entityOverrides||'{}');}catch(_error){}
    let excluded=[];try{excluded=JSON.parse(row.dataset.excludedEntityIds||'[]');}catch(_error){}
    const members=Object.entries(this.data?.entity_labels||{}).filter(([id,labels])=>Array.isArray(labels)&&labels.includes(labelId)&&this._hass.states[id]).sort(([x],[y])=>x.localeCompare(y));
    const byDomain=new Map();for(const [id] of members){const domain=id.split('.',1)[0];if(!byDomain.has(domain))byDomain.set(domain,id);}
    const domains=[...byDomain.keys()].sort();
    const defaults=!domains.length?'<p class="muted-note">'+this.t('target.no_label_members')+'</p>':'<p class="muted-note">'+this.t('target.label_action_help')+'</p>'+domains.map(domain=>{
      const id=byDomain.get(domain),stored=saved[domain]||{};
      return '<div class="label-domain-action" data-domain="'+esc(domain)+'" data-entity="'+esc(id)+'"><label>'+this.t('target.action_for_domain',{domain})+'</label><div class="label-action-editor"><div class="action-choice"></div><select class="service" hidden></select><div class="value-area"></div><button type="button" class="label-no-action secondary-action">'+this.t('target.no_action')+'</button></div></div>';
    }).join('');
    const rows=members.map(([id])=>{
      const state=this._hass.states[id],name=state?.attributes?.friendly_name||id,o=overrides[id]||{};
      const mode=excluded.includes(id)||o.mode==='skip'?'skip':o.mode==='custom'?'custom':'default';
      return '<div class="label-entity-override" data-override-entity="'+esc(id)+'"><div class="label-entity-heading"><b>'+esc(name)+'</b><small>'+esc(id)+'</small></div><label>'+this.t('target.entity_action_mode')+'</label><select class="label-entity-mode"><option value="default" '+(mode==='default'?'selected':'')+'>'+this.t('target.entity_action_default')+'</option><option value="skip" '+(mode==='skip'?'selected':'')+'>'+this.t('target.entity_action_skip')+'</option><option value="custom" '+(mode==='custom'?'selected':'')+'>'+this.t('target.entity_action_custom')+'</option></select><div class="label-entity-custom" '+(mode==='custom'?'':'hidden')+'><div class="label-action-editor"><div class="action-choice"></div><select class="service" hidden></select><div class="value-area"></div></div></div></div>';
    }).join('');
    container.innerHTML=defaults+'<details class="label-details"><summary>'+this.t('target.label_details')+' · '+members.length+'</summary><p class="muted-note">'+this.t('target.entity_overrides_help')+'</p><section class="label-entity-overrides">'+(rows||'<p class="muted-note">'+this.t('target.no_label_members')+'</p>')+'</section></details>';
    container.querySelectorAll('.label-domain-action').forEach(panel=>this.renderLabelActionEditor(panel.querySelector('.label-action-editor'),panel.dataset.entity,saved[panel.dataset.domain]||{},true));
    container.querySelectorAll('.label-entity-override').forEach(panel=>{
      const id=panel.dataset.overrideEntity,o=overrides[id]||{},mode=panel.querySelector('.label-entity-mode'),custom=panel.querySelector('.label-entity-custom');
      this.renderLabelActionEditor(custom.querySelector('.label-action-editor'),id,o.mode==='custom'?o:{});
      mode.onchange=()=>{custom.hidden=mode.value!=='custom';};
    });
  }
  readLabelDomainActions(row){
    const result={};
    row.querySelectorAll('.label-domain-action').forEach(panel=>{
      const action=this.readLabelActionEditor(panel.querySelector('.label-action-editor'),panel.dataset.entity,true);
      result[panel.dataset.domain]=action||{action:'none'};
    });
    return result;
  }
  readLabelEntityOverrides(row){
    const result={};
    row.querySelectorAll('.label-entity-override').forEach(panel=>{
      const id=panel.dataset.overrideEntity,mode=panel.querySelector('.label-entity-mode')?.value||'default';
      if(mode==='default')return;
      if(mode==='skip'){result[id]={mode:'skip'};return;}
      const action=this.readLabelActionEditor(panel.querySelector('.label-action-editor'),id,false);
      result[id]={mode:'custom',...action};
    });
    return result;
  }
  readLabelExcludedEntityIds(row){
    return [...row.querySelectorAll('.label-entity-override')].filter(panel=>panel.querySelector('.label-entity-mode')?.value==='skip').map(panel=>panel.dataset.overrideEntity);
  }
  renderTargetRow(row, preferredService=null, oldData=null) {
    const entity=row.dataset.entity||'';
    const serviceSelect=row.querySelector('.service');
    const actionArea=row.querySelector('.action-choice');
    const valueArea=row.querySelector('.value-area');
    if(row.dataset.labelId){
      serviceSelect.hidden=true;
      actionArea.hidden=true;
      row.querySelector('.action-choice-label')?.setAttribute('hidden','');
      valueArea.hidden=true;
      this.renderLabelActions(row);
      return;
    }
    serviceSelect.hidden=true;
    actionArea.hidden=false;
    valueArea.hidden=false;
    const labelActions=row.querySelector('.label-actions');
    if(labelActions){labelActions.hidden=true;labelActions.innerHTML='';}
    if(!entity){
      actionArea.innerHTML='<p class="muted-note">'+this.t('target.choose_first')+'</p>';
      row.querySelector('.action-choice-label')?.setAttribute('hidden','');
      valueArea.innerHTML='';
      serviceSelect.disabled=true;
      return;
    }
    row.querySelector('.action-choice-label')?.removeAttribute('hidden');
    const actions=this.targetActions(entity);
    const previous=preferredService||serviceSelect.value;
    serviceSelect.innerHTML=actions.map(action=>'<option value="'+esc(action.service)+'">'+esc(action.label)+'</option>').join('');
    const selected=actions.find(action=>action.service===previous)||actions[0];
    if(!selected){
      actionArea.innerHTML='';
      valueArea.innerHTML='<div class="muted-note">'+this.t('editor.entity_not_controllable')+'</div>';
      serviceSelect.disabled=true;
      return;
    }
    serviceSelect.disabled=false;
    serviceSelect.value=selected.service;
    actionArea.innerHTML=actions.length>1?actions.map(action=>'<button type="button" class="action-choice-button '+(action.service===selected.service?'selected':'')+'" data-service="'+esc(action.service)+'">'+esc(action.label.replace(' · Helligkeit','').replace(' einstellen',''))+'</button>').join(''):'';
    actionArea.querySelectorAll('button').forEach(button=>button.onclick=()=>{
      const currentAction=actions.find(action=>action.service===serviceSelect.value);
      const current=currentAction?.field?this.readActionFieldValues(valueArea,currentAction.field):{};
      this.renderTargetRow(row,button.dataset.service,current);
      this.updateSuggestedScheduleName();
    });
    const field=selected.field;
    if(!field){valueArea.innerHTML='';return;}
    const stored=oldData&&oldData[field.key]!==undefined?oldData[field.key]:field.defaultValue;
    valueArea.innerHTML=this.actionFieldHtml(field,stored);
    this.bindActionField(valueArea,field);
  }
  updateSuggestedScheduleName(container=this){
    const nameInput=container.querySelector('#name');
    // Preserve a name already assigned to this schedule; only suggest a target name when empty.
    if(!nameInput||nameInput.dataset.manuallyEdited==='true'||nameInput.value.trim())return;
    const firstTarget=container.querySelector('#targets > .target-edit');
    const entityId=firstTarget?.dataset.entity||'';
    const labelId=firstTarget?.dataset.labelId||'';
    const label=(this.data?.labels||[]).find(item=>item.label_id===labelId);
    nameInput.value=labelId?(label?.name||labelId):entityId?this.stateName(entityId):'';
  }
  bindTargets(container=this){
    container.querySelectorAll('#targets > .target-edit').forEach(row=>{
      row.querySelector('.remove').onclick=()=>{row.remove();this.renumberTargets(container);this.updateSuggestedScheduleName(container);};
      const service=row.querySelector('.service');
      const button=row.querySelector('.entity-pick');
      const kind=row.querySelector('.target-kind');
      const labelSelect=row.querySelector('.label-pick');
      button.onclick=()=>this.openTargetPicker(row);
      const updateKind=()=>{
        const byLabel=kind.value==='label';
        row.dataset.labelId=byLabel?(labelSelect.value||''):'';
        button.hidden=byLabel;
        labelSelect.hidden=!byLabel;
        if(byLabel)row.dataset.entity='';
        this.renderTargetRow(row,service.value);
        this.updateSuggestedScheduleName();
        this.renumberTargets(row.closest('#targets')||this);
      };
      kind.onchange=updateKind;
      labelSelect.onchange=()=>{row.dataset.labelId=labelSelect.value;row.dataset.labelActions='{}';row.dataset.excludedEntityIds='[]';row.dataset.entityOverrides='{}';this.renderTargetRow(row);this.updateSuggestedScheduleName();this.renumberTargets(row.closest('#targets')||this);};
      service.onchange=()=>{this.renderTargetRow(row,service.value);this.updateSuggestedScheduleName();};
      if(kind) { kind.value=row.dataset.labelId?'label':'entity'; updateKind(); }
      let storedData=null;try{storedData=JSON.parse(row.dataset.serviceData||'{}');}catch(e){}
      this.renderTargetRow(row,row.dataset.service||service.value,storedData);
      row.dataset.service='';
      row._serviceData=null;
    });
    this.renumberTargets(container);
  }
  renumberTargets(container=this){
    container.querySelectorAll('#targets > .target-edit').forEach(row=>{
      const entityId=row.dataset.entity||'';
      const labelId=row.dataset.labelId||'';
      const label=(this.data?.labels||[]).find(item=>item.label_id===labelId);
      const name=labelId?(label?.name||labelId):entityId?this.stateName(entityId):this.t('editor.select_entity');
      const heading=row.querySelector('.target-number');
      if(heading)heading.textContent=name;
    });
  }
  openTargetPicker(row){
    const dialog=getZeitplanEntityPickerDialog(this,row.closest('dialog'));
    openZeitplanActionEntityPicker(this,dialog,{
      current:row.dataset.entity||'',
      title:this.t('target.choose'),
      onSelect:next=>{
        row.dataset.entity=next;
        row.querySelector('.entity-pick').textContent=this.stateName(next)+' · '+next;
        this.renderTargetRow(row);
        this.updateSuggestedScheduleName();
        this.renumberTargets(row.closest('#targets')||this);
      },
    });
  }
  bindActionStepRows(container,onRemove){
    this.bindTargets(container);
    container.querySelectorAll('#targets > .target-edit').forEach(row=>{
      const kind=row.querySelector('.target-kind');
      if(kind){kind.hidden=true;if(kind.previousElementSibling)kind.previousElementSibling.hidden=true;}
      const entityPicker=row.querySelector('.entity-pick');if(entityPicker)entityPicker.hidden=true;
      const labelPicker=row.querySelector('.label-pick');if(labelPicker)labelPicker.hidden=true;
      const remove=row.querySelector('.remove');
      if(remove){remove.hidden=false;remove.onclick=()=>onRemove?.(row);}
    });
    this.renumberTargets(container);
  }
  targetEditor(t) {
    const entity=t.entity_id||'',labelId=t.label_id||'';
    const service=t.service||(labelId?'homeassistant.turn_on':'');
    const serviceData=JSON.stringify(t.service_data||{});
    const labelActions=JSON.stringify(t.label_actions||{});
    const excludedEntityIds=JSON.stringify(t.excluded_entity_ids||[]);
    const entityOverrides=JSON.stringify(t.entity_overrides||{});
    const labelOptions='<option value="">'+this.t('target.choose_label')+'</option>'+(this.data?.labels||[]).map(item=>'<option value="'+esc(item.label_id)+'" '+(item.label_id===labelId?'selected':'')+'>'+esc(item.name)+'</option>').join('');
    const isAdmin=!!(this.data?.access_profile?.admin||this.data?.access_profile?.unrestricted);
    const kindOptions='<option value="entity" '+(!labelId?'selected':'')+'>'+this.t('target.kind_entity')+'</option>'+(isAdmin?'<option value="label" '+(labelId?'selected':'')+'>'+this.t('target.kind_label')+'</option>':'');
    return '<div class="target-edit" data-entity="'+esc(entity)+'" data-label-id="'+esc(labelId)+'" data-label-actions="'+esc(labelActions)+'" data-entity-overrides="'+esc(entityOverrides)+'" data-excluded-entity-ids="'+esc(excludedEntityIds)+'" data-service="'+esc(service)+'" data-service-data="'+esc(serviceData)+'"><div class="target-edit-head"><button type="button" class="remove" aria-label="'+this.t('target.action_remove')+'">'+this.t('common.remove')+'</button><b class="target-number">'+this.t('target.action')+'</b></div><label>'+this.t('target.kind')+'</label><select class="target-kind">'+kindOptions+'</select><button type="button" class="entity-pick" '+(labelId?'hidden':'')+'>'+(entity?esc(this.stateName(entity))+' · '+esc(entity):this.t('target.choose'))+'</button><select class="label-pick" '+(labelId?'':'hidden')+'>'+labelOptions+'</select><div class="action-choice-label" hidden>'+this.t('target.what_should_happen')+'</div><div class="action-choice"></div><select class="service" hidden></select><div class="value-area"></div><div class="label-actions" hidden></div></div>';
  }
  openTriggerEntityPicker(parent,selectedValues,triggerType,onUpdate,initialFilters,onFiltersChange){
    const dialog=getZeitplanEntityPickerDialog(this,parent);
    const presence=triggerType==='presence';
    if(presence){
      openZeitplanEntityPicker(this,dialog,{
        current:[...selectedValues][0]||'',
        currentValues:[...selectedValues],
        multiple:false,
        title:this.t('picker.title'),
        presenceOnly:true,
        initialFilters:{
          status:initialFilters?.status||'',
          type:initialFilters?.type||'',
          area:initialFilters?.area||'',
          floor:initialFilters?.floor||'',
          group:initialFilters?.group||'',
          label:initialFilters?.label||'',
        },
        requiredMessage:this.t('automation.choose_entity'),
        onSelect:(entity,filters)=>{
          selectedValues.clear();
          (Array.isArray(entity)?entity:[entity]).forEach(id=>selectedValues.add(id));
          onFiltersChange({
            status:filters.status,type:filters.type,area:filters.area,
            floor:filters.floor,group:filters.group,label:filters.label,
          });
          onUpdate();
        },
      });
      return;
    }
    openZeitplanActionEntityPicker(this,dialog,{
      currentValues:[...selectedValues],
      multiple:true,
      title:this.t('picker.title'),
      includeReadOnly:true,
      summaryMode:'names',
      excludeDomains:['person','device_tracker','zone','sun','persistent_notification'],
      onSelect:entities=>{
        selectedValues.clear();
        entities.forEach(id=>selectedValues.add(id));
        onFiltersChange({status:'',type:'',area:'',floor:'',group:'',label:''});
        onUpdate();
      },
    });
  }
  openPresenceTrackerPicker(parent,selectedValues,onUpdate,initialFilters={}) {
    const dialog=getZeitplanEntityPickerDialog(this,parent);
    openZeitplanEntityPicker(this,dialog,{
      title:this.t('automation.add_tracker'),
      presenceOnly:true,
      presenceAllEntities:true,
      presenceDomains:['device_tracker'],
      initialFilters,
      onSelect:(entity,filters)=>{
        selectedValues.add(entity);
        Object.assign(initialFilters,filters);
        onUpdate();
      },
    });
  }
  openEventEditor(item=null,preset=null) {
    const dialog=this.querySelector('#event-dialog'),current=item?JSON.parse(JSON.stringify(item)):null;
    dialog.classList.add('zp-home-editor');
    const trigger=current?.triggers?.[0]||{id:uid(),type:preset==='presence'?'presence':'state',config:{}},c=trigger.config||{};
    const rawActions=current?.actions?.length?current.actions:[];
    const actionTarget=action=>{
      const config=action.config||{};
      if(config.target)return config.target;
      if(config.entity_id)return {entity_id:config.entity_id,service:(config.domain||'homeassistant')+'.'+(config.service||'turn_on'),service_data:config.service_data||{}};
      return {entity_id:'',service:'homeassistant.turn_on',service_data:{}};
    };
    const selectedEntityIds=c.entity_ids||[c.entity_id].filter(Boolean);
    const selectedZoneIds=c.zone_entity_ids||[c.zone_entity_id].filter(Boolean);
    const triggerFilters=c.filters||{};
    const filterOptions=(items,key,label)=>'<option value="">'+esc(this.t('automation.filter_any'))+'</option>'+items.map(item=>'<option value="'+esc(item[key])+'">'+esc(item.name)+'</option>').join('');
    const entityOptions=getZeitplanSelectableEntities(this.data||{}).map(id=>{
      const state=this._hass.states[id],domain=id.split('.')[0],groups=this.data?.entity_groups?.[id]||[],labels=this.data?.entity_labels?.[id]||[];
      const status=!state||['unknown','unavailable','none',''].includes(String(state.state||''))?'unavailable':'available';
      return {id,name:state?.attributes?.friendly_name||id,domain,status,area:this.data?.entity_areas?.[id]||'',floor:this.data?.entity_floors?.[id]||'',groups,labels};
    });
    const allEntityOptions=(this.data?.all_entities||[]).map(id=>{const state=this._hass.states[id],domain=id.split('.')[0],groups=this.data?.entity_groups?.[id]||[],labels=this.data?.entity_labels?.[id]||[],status=!state||['unknown','unavailable','none',''].includes(String(state.state||''))?'unavailable':'available';return {id,name:state?.attributes?.friendly_name||id,domain,status,area:this.data?.entity_areas?.[id]||'',floor:this.data?.entity_floors?.[id]||'',groups,labels};});
    let showAllTriggerEntities=false;
    const eventChoices=[['arrival','automation.arrival'],['departure','automation.departure'],['first_arrival','automation.first_arrival'],['last_departure','automation.last_departure'],['zone_change','automation.zone_change']];if(['enter_zone','leave_zone'].includes(c.event))eventChoices.push([c.event,c.event==='enter_zone'?'automation.enter_zone':'automation.leave_zone']);if(['any_arrival','any_departure'].includes(c.event))eventChoices.push([c.event,c.event==='any_arrival'?'automation.any_arrival':'automation.any_departure']);const eventOptions=eventChoices.map(x=>'<option value="'+x[0]+'" '+(c.event===x[0]?'selected':'')+'>'+esc(this.t(x[1]))+'</option>').join('');
    const existingConditions=current?.conditions||null;
    const existingPresence=this.presenceConditionInfo(existingConditions);
    const existingAdvancedPresence=this.presenceAdvancedInfo(existingConditions);
    const existingVacation=this.findConditionType(existingConditions,'vacation');
    const existingBinary=this.findConditionType(existingConditions,'binary');
    const existingCalendar=this.findCalendarCondition(existingConditions);
    const existingSeason=this.findConditionType(existingConditions,'season');
    const baseConditions=this.removeConditionTypes(existingConditions,['home','away','zone','vacation','binary','calendar','season']);
    const conditionEditorHtml='<details class="advanced-conditions" id="event-conditions" '+(existingConditions?'open':'')+'><summary><h4>'+esc(this.t('editor.advanced_conditions'))+'</h4></summary>'+
      '<section class="editor-section"><h4>'+esc(this.t('editor.step_presence'))+'</h4><label class="advanced-check"><input id="event-presence-enabled" type="checkbox" '+(existingPresence||existingAdvancedPresence?'checked':'')+'> '+esc(this.t('editor.consider_presence'))+'</label><div id="event-presence-condition-fields"><label>'+esc(this.t('editor.execute_when'))+'</label><select id="event-presence-mode"><option value="none">'+esc(this.t('editor.presence_any'))+'</option><option value="any_home">'+esc(this.t('editor.presence_any_home'))+'</option><option value="all_home">'+esc(this.t('editor.presence_all_home'))+'</option><option value="none_home">'+esc(this.t('editor.presence_none_home'))+'</option><option value="advanced">'+esc(this.t('editor.presence_advanced'))+'</option></select><div id="event-presence-people"><label>'+esc(this.t('editor.which_people'))+'</label><input id="event-presence-search" type="search" placeholder="'+esc(this.t('editor.search_person'))+'"><div id="event-presence-list"></div><p class="muted-note">'+esc(this.t('editor.ha_people_only'))+'</p></div><div id="event-presence-advanced" hidden><div id="event-presence-rows"></div><button id="event-add-presence-row" type="button" class="secondary-action">＋ '+esc(this.t('editor.add_condition'))+'</button><p class="muted-note">'+esc(this.t('editor.presence_advanced_help'))+'</p></div></div></section>'+
      '<section class="editor-section"><h4>'+esc(this.t('editor.step_vacation'))+'</h4><label>'+esc(this.t('editor.vacation_condition'))+'</label><select id="event-vacation"><option value="none">'+esc(this.t('editor.no_vacation_condition'))+'</option><option value="during">'+esc(this.t('editor.only_during_vacation'))+'</option><option value="outside">'+esc(this.t('editor.only_outside_vacation'))+'</option></select><p class="muted-note">'+esc(this.t('editor.vacation_help'))+'</p></section>'+
      '<section class="editor-section"><h4>'+esc(this.t('editor.step_binary'))+'</h4><label class="advanced-check"><input id="event-binary-enabled" type="checkbox" '+(existingBinary?'checked':'')+'> '+esc(this.t('editor.consider_binary'))+'</label><div id="event-binary-fields"><select id="event-binary-entity"><option value="">'+esc(this.t('editor.select_condition_entity'))+'</option>'+this.binaryConditionEntities().map(item=>'<option value="'+esc(item.entity_id)+'">'+esc(item.name)+' · '+esc(item.entity_id)+'</option>').join('')+'</select><label>'+esc(this.t('editor.execute_when'))+'</label><select id="event-binary-when"><option value="on">'+esc(this.t('editor.entity_is_on'))+'</option><option value="off">'+esc(this.t('editor.entity_is_not_on'))+'</option></select><p class="muted-note">'+esc(this.t('editor.binary_help'))+'</p></div></section>'+
      '<section class="editor-section"><h4>'+esc(this.t('editor.step_calendar'))+'</h4><label class="advanced-check"><input id="event-calendar-enabled" type="checkbox" '+(existingCalendar?'checked':'')+'> '+esc(this.t('editor.consider_calendar'))+'</label><div id="event-calendar-fields"><select id="event-calendar-entity"><option value="">'+esc(this.t('editor.select_calendar'))+'</option>'+((this.data?.calendar_entities||[]).map(item=>'<option value="'+esc(item.entity_id)+'">'+esc(item.name)+' · '+esc(item.entity_id)+'</option>').join(''))+'</select><label>'+esc(this.t('editor.event_check'))+'</label><select id="event-calendar-match"><option value="any">'+esc(this.t('editor.any_event'))+'</option><option value="title">'+esc(this.t('editor.event_title_contains'))+'</option></select><input id="event-calendar-title" type="text" placeholder="'+esc(this.t('editor.search_event_title'))+'"><label class="advanced-check"><input id="event-calendar-invert" type="checkbox"> '+esc(this.t('editor.invert_event'))+'</label><p class="muted-note">'+esc(this.t('editor.calendar_help'))+'</p></div></section>'+
      '<section class="editor-section"><h4>'+esc(this.t('editor.step_season'))+'</h4><label class="advanced-check"><input id="event-season-enabled" type="checkbox" '+(existingSeason?'checked':'')+'> '+esc(this.t('editor.consider_season'))+'</label><div id="event-season-fields"><label>'+esc(this.t('editor.start'))+'</label><select id="event-season-start">'+this.seasonAnchorOptions(existingSeason?.season?.start_anchor||'fixed')+'</select><div class="season-date-fields" id="event-season-start-date"><div><label>'+esc(this.t('editor.day'))+'</label><input id="event-season-start-day" type="number" min="1" max="31"></div><div><label>'+esc(this.t('editor.month'))+'</label><select id="event-season-start-month">'+Array.from({length:12},(_,i)=>'<option value="'+(i+1)+'">'+new Date(2024,i,1).toLocaleDateString(this.getLocale(),{month:'long'})+'</option>').join('')+'</select></div></div><label id="event-season-start-offset-label">'+esc(this.t('editor.offset_start'))+'</label><input id="event-season-start-offset" type="number" min="-366" max="366" value="0"><label>'+esc(this.t('editor.end'))+'</label><select id="event-season-end">'+this.seasonAnchorOptions(existingSeason?.season?.end_anchor||'fixed')+'</select><div class="season-date-fields" id="event-season-end-date"><div><label>'+esc(this.t('editor.day'))+'</label><input id="event-season-end-day" type="number" min="1" max="31"></div><div><label>'+esc(this.t('editor.month'))+'</label><select id="event-season-end-month">'+Array.from({length:12},(_,i)=>'<option value="'+(i+1)+'">'+new Date(2024,i,1).toLocaleDateString(this.getLocale(),{month:'long'})+'</option>').join('')+'</select></div></div><label id="event-season-end-offset-label">'+esc(this.t('editor.offset_end'))+'</label><input id="event-season-end-offset" type="number" min="-366" max="366" value="0"><label class="advanced-check"><input id="event-season-invert" type="checkbox"> '+esc(this.t('editor.invert_season'))+'</label><p class="muted-note">'+esc(this.t('editor.season_help'))+'</p></div></section></details>';
    const currentExecution=current?.execution||{};
    const actionRows=rawActions.map(action=>this.targetEditor(actionTarget(action)).replace('class="target-edit"','class="target-edit" data-action-id="'+esc(action.id||uid())+'" data-continue-on-error="'+(action.config?.continue_on_error?'true':'false')+'"')).join('');
    dialog.innerHTML='<div class="editor-title"><div><h3>'+esc(current?this.t('automation.edit_title'):this.t('automation.new_title'))+'</h3><p class="muted-note">'+esc(this.t('automation.event_help'))+'</p></div><button id="event-close">✕</button></div><label>'+esc(this.t('automation.name'))+'</label><input id="event-name" maxlength="100" value="'+esc(current?.name||'')+'"><label>'+esc(this.t('automation.trigger_type'))+'</label><select id="event-trigger-type"><option value="state">'+esc(this.t('automation.trigger_state'))+'</option><option value="presence">'+esc(this.t('automation.trigger_presence'))+'</option></select><button type="button" id="event-pick-entities" class="entity-pick">'+esc(this.t('editor.select_entity'))+'</button><div id="event-selected-entities" class="muted-note"></div><div id="event-entity-configs" class="zp-trigger-entity-configs"></div><details class="advanced-conditions" id="event-advanced-selection" hidden><select id="event-selection-mode" hidden><option value="simple">'+esc(this.t('automation.selection_simple'))+'</option><option value="advanced">'+esc(this.t('automation.selection_advanced'))+'</option></select></details><div id="event-state-fields"><div class="zp-event-grid"><div><label>'+esc(this.t('automation.attribute'))+'</label><select id="event-attribute"><option value="">'+esc(this.t('automation.entity_state'))+'</option></select></div></div><div class="zp-event-grid"><div><label>'+esc(this.t('automation.from_state'))+'</label><input id="event-from" value="'+esc(c.from||'')+'"></div><div><label>'+esc(this.t('automation.to_state'))+'</label><input id="event-to" value="'+esc(c.to||'')+'"></div></div></div><div id="event-numeric-fields"><div class="zp-event-grid"><div><label>'+esc(this.t('automation.threshold_direction'))+'</label><select id="event-direction"><option value="above">'+esc(this.t('automation.above'))+'</option><option value="below">'+esc(this.t('automation.below'))+'</option></select></div><div><label>'+esc(this.t('automation.threshold'))+'</label><input id="event-threshold" type="number" step="any" value="'+esc(c.above??c.below??'')+'"></div></div><label>'+esc(this.t('automation.hysteresis'))+'</label><input id="event-hysteresis" type="number" min="0" step="any" value="'+esc(c.hysteresis??0)+'"></div><div id="event-presence-fields"><label>'+esc(this.t('automation.presence_event'))+'</label><select id="event-presence">'+eventOptions+'</select><div id="event-household-people" hidden><label>'+esc(this.t('automation.presence_people'))+'</label><input id="event-household-search" type="search" placeholder="'+esc(this.t('automation.search_person'))+'"><div id="event-household-list"></div><p class="muted-note">'+esc(this.t('automation.presence_people_help'))+'</p></div><div id="event-presence-trackers" hidden><label>'+esc(this.t('automation.presence_trackers'))+'</label><div id="event-presence-tracker-list"></div><div id="event-presence-extra-trackers"></div><button id="event-add-presence-tracker" type="button" class="secondary-action">＋ '+esc(this.t('automation.add_tracker'))+'</button><p class="muted-note">'+esc(this.t('automation.presence_trackers_help'))+'</p></div><label>'+esc(this.t('automation.zone_entity'))+'</label><select id="event-zone" multiple size="4">'+(this.data?.zones||[]).map(zone=>'<option value="'+esc(zone.entity_id)+'">'+esc(zone.name)+' ('+esc(zone.entity_id)+')</option>').join('')+'</select></div><section class="editor-section"><h4>'+esc(this.t('editor.step_actions'))+'</h4><div id="targets">'+actionRows+'</div><label><input id="event-enabled" type="checkbox" '+(current?.enabled!==false?'checked':'')+'> '+esc(this.t('automation.enabled'))+'</label></section>'+conditionEditorHtml+'<div class="zp-event-footer"><button id="event-cancel">'+esc(this.t('common.cancel'))+'</button><button class="primary" id="event-save">'+esc(this.t('automation.save'))+'</button></div>';
    // Four numbered steps; the expandable conditions area follows without
    // a number because its own subsections are already numbered.
    const eventTitle=dialog.querySelector('.editor-title');
    eventTitle?.insertAdjacentHTML('afterend','<div id="event-live-summary" class="zp-live-summary" aria-live="polite"></div>');
    const actionSection=dialog.querySelector('#targets')?.closest('section.editor-section');
    const conditionsSection=dialog.querySelector('#event-conditions');
    const triggerType=dialog.querySelector('#event-trigger-type');
    const triggerStart=triggerType?.previousElementSibling;
    const nameInput=dialog.querySelector('#event-name');
    const nameLabel=nameInput?.previousElementSibling;
    const enabledLabel=dialog.querySelector('#event-enabled')?.closest('label');
    let triggerSection,triggerConfigSection,weekdaysSection,nameSection;
    if(eventTitle&&actionSection&&conditionsSection&&triggerStart&&nameInput&&nameLabel){
      const triggerNodes=[];
      for(let node=triggerStart;node&&node!==actionSection;){
        const next=node.nextSibling;
        triggerNodes.push(node);
        node=next;
      }
      triggerSection=dialog.ownerDocument.createElement('section');
      triggerSection.className='editor-section';
      const triggerHeading=dialog.ownerDocument.createElement('h4');
      triggerHeading.textContent=this.t('automation.step_trigger');
      triggerSection.append(triggerHeading,...triggerNodes);
      weekdaysSection=dialog.ownerDocument.createElement('section');
      weekdaysSection.className='editor-section';
      weekdaysSection.id='event-weekdays-section';
      const weekdaysHeading=dialog.ownerDocument.createElement('h4');
      weekdaysHeading.textContent=this.t('automation.step_weekdays');
      const weekdayNames=[['mon','automation.weekday.mon'],['tue','automation.weekday.tue'],['wed','automation.weekday.wed'],['thu','automation.weekday.thu'],['fri','automation.weekday.fri'],['sat','automation.weekday.sat'],['sun','automation.weekday.sun']];
      const configuredWeekdays=Array.isArray(c.weekdays)?c.weekdays:[0,1,2,3,4,5,6];
      const weekdaysGrid=dialog.ownerDocument.createElement('div');
      weekdaysGrid.className='zp-weekdays';
      weekdaysGrid.id='event-weekdays';
      weekdayNames.forEach(([day,labelKey],index)=>{
        const label=dialog.ownerDocument.createElement('label');
        label.className='advanced-check';
        const checkbox=dialog.ownerDocument.createElement('input');
        checkbox.type='checkbox';
        checkbox.value=String(index);
        checkbox.checked=configuredWeekdays.includes(index);
        label.append(checkbox,dialog.ownerDocument.createTextNode(' '+this.t(labelKey)));
        weekdaysGrid.append(label);
      });
      weekdaysSection.append(weekdaysHeading,weekdaysGrid);
      weekdaysSection.insertAdjacentHTML('beforeend','<div class="zp-quickstart"><button type="button" data-event-days="every">'+esc(this.t('editor.days_every'))+'</button><button type="button" data-event-days="weekdays">'+esc(this.t('editor.days_weekdays'))+'</button><button type="button" data-event-days="weekend">'+esc(this.t('editor.days_weekend'))+'</button></div>');
      const executionSettingsSection=dialog.ownerDocument.createElement('section');
      executionSettingsSection.className='editor-section execution-policy';
      const executionLimitHtml='<details class="advanced-settings"><summary>'+esc(this.t('automation.execution_limit'))+'</summary><div class="advanced-content"><label class="advanced-check"><input id="event-limit-enabled" type="checkbox" '+(currentExecution.max_runs?'checked':'')+'> '+esc(this.t('automation.limit_enabled'))+'</label><div class="zp-event-grid"><div><label>'+esc(this.t('automation.limit_count'))+'</label><input id="event-limit-count" type="number" min="1" max="100000" step="1" value="'+esc(currentExecution.max_runs||1)+'"></div><div><label>'+esc(this.t('automation.limit_period'))+'</label><select id="event-limit-period"><option value="minute" '+(currentExecution.period==='minute'?'selected':'')+'>'+esc(this.t('automation.period_minute'))+'</option><option value="hour" '+(currentExecution.period==='hour'?'selected':'')+'>'+esc(this.t('automation.period_hour'))+'</option><option value="day" '+(currentExecution.period==='day'?'selected':'')+'>'+esc(this.t('automation.period_day'))+'</option><option value="month" '+(currentExecution.period==='month'?'selected':'')+'>'+esc(this.t('automation.period_month'))+'</option></select></div></div><p class="muted-note">'+esc(this.t('automation.limit_help'))+'</p></div></details>';
      executionSettingsSection.innerHTML='<h4>'+esc(this.t('automation.execution_settings'))+'</h4>'+executionLimitHtml+'<details class="advanced-settings"><summary>'+esc(this.t('automation.time_window'))+'</summary><div class="advanced-content"><label class="advanced-check"><input id="event-time-window-enabled" type="checkbox" '+(currentExecution.time_window?'checked':'')+'> '+esc(this.t('automation.time_window_enabled'))+'</label><div id="event-time-window-fields" class="zp-event-grid" '+(currentExecution.time_window?'':'hidden')+'><div><label>'+esc(this.t('automation.time_window_start'))+'</label><input id="event-time-window-start" type="time" value="'+esc(currentExecution.time_window?.start||'08:00')+'"></div><div><label>'+esc(this.t('automation.time_window_end'))+'</label><input id="event-time-window-end" type="time" value="'+esc(currentExecution.time_window?.end||'18:00')+'"></div></div><p class="muted-note">'+esc(this.t('automation.time_window_help'))+'</p></div></details>';
      weekdaysSection.append(executionSettingsSection);
      nameSection=dialog.ownerDocument.createElement('section');
      nameSection.className='editor-section';
      const nameHeading=dialog.ownerDocument.createElement('h4');
      nameHeading.textContent=this.t('automation.step_name');
      nameSection.append(nameHeading,nameLabel,nameInput);
      if(enabledLabel)nameSection.append(enabledLabel);
      actionSection.querySelector('h4').textContent=this.t('automation.step_actions');
      conditionsSection.querySelector('summary h4').textContent=this.t('editor.optional_conditions');
      eventTitle.after(triggerSection);
      triggerSection.after(actionSection);
      actionSection.after(weekdaysSection);
      weekdaysSection.after(nameSection);
      nameSection.after(conditionsSection);
    }
    const type=dialog.querySelector('#event-trigger-type'),modeSelect=dialog.querySelector('#event-selection-mode');
    // Older numeric-state automations now use the same transition editor.
    type.value=trigger.type==='numeric_state'?'state':trigger.type;
    modeSelect.value='simple';
    const deviceTriggerWizard=trigger.type!=='presence';
    if(deviceTriggerWizard){
      const configContainer=triggerSection.querySelector('#event-entity-configs');
      // Per-entity trigger conditions are a dedicated guided step directly
      // after entity selection, rather than appearing below the picker.
      triggerConfigSection=dialog.ownerDocument.createElement('section');
      triggerConfigSection.className='editor-section trigger-entity-conditions';
      triggerConfigSection.id='event-trigger-entity-conditions';
      const conditionsHeading=dialog.ownerDocument.createElement('h4');
      conditionsHeading.textContent='Bedingungen der Auslöseeinheiten';
      triggerConfigSection.append(conditionsHeading);
      if(configContainer)triggerConfigSection.append(configContainer);
      const triggerPickerButton=triggerSection.querySelector('#event-pick-entities');
      if(triggerPickerButton){
        triggerPickerButton.hidden=true;
        const triggerTree=dialog.ownerDocument.createElement('div');
        triggerTree.id='event-trigger-selection-tree';
        triggerTree.className='zp-target-selection-tree';
        triggerPickerButton.after(triggerTree);
      }
      triggerSection.querySelector('#event-state-fields')?.setAttribute('hidden','');
      triggerSection.querySelector('#event-numeric-fields')?.setAttribute('hidden','');
      triggerSection.querySelector('#event-presence-fields')?.setAttribute('hidden','');
      triggerSection.querySelector('#event-advanced-selection')?.setAttribute('hidden','');
    }
    const targetSelectionSection=dialog.ownerDocument.createElement('section');
    targetSelectionSection.className='editor-section automation-target-selection';
    targetSelectionSection.id='event-target-selection';
    targetSelectionSection.innerHTML='<h4>'+esc(this.t('automation.step_targets'))+'</h4><p class="muted-note">'+esc(this.t('automation.target_selection_help'))+'</p><div class="zp-target-selection-tree"></div>';
    actionSection.before(targetSelectionSection);
    actionSection.querySelector('h4').textContent=this.t('automation.step_actions');
    if(triggerConfigSection)triggerSection.after(triggerConfigSection);
    const guidedSections=[triggerSection,...(triggerConfigSection?[triggerConfigSection]:[]),targetSelectionSection,actionSection,weekdaysSection,nameSection,conditionsSection];
    dialog.dataset.hideTriggerKindPicker='true';
    this.setupAppleHomeAutomationEditor(dialog,[triggerSection,...(triggerConfigSection?[triggerConfigSection]:[]),targetSelectionSection,actionSection,weekdaysSection,nameSection,conditionsSection]);
    this.setupGuidedSteps(dialog,guidedSections);
    dialog.querySelector('#event-direction').value=c.above!==undefined?'above':'below';
    dialog.querySelector('#event-presence').value=c.event||'arrival';
    const updateEventSummary=()=>{
      const triggerKind=type.value==='presence'?dialog.querySelector('#event-presence').selectedOptions[0]?.textContent||'':this.t('automation.trigger_state');
      const selectedCount=selectedEntityValues.size;
      const selectedDays=[...dialog.querySelectorAll('#event-weekdays input:checked')].map(input=>input.parentElement.textContent.trim());
      const daySummary=selectedDays.length===7?this.t('editor.every_day'):selectedDays.length?selectedDays.join(', '):this.t('editor.no_days');
      const actionCount=dialog.querySelectorAll('#targets > .target-edit').length;
      const conditionCount=Number(dialog.querySelector('#event-presence-enabled')?.checked||false)+Number((dialog.querySelector('#event-vacation')?.value||'none')!=='none')+Number(dialog.querySelector('#event-binary-enabled')?.checked||false)+Number(dialog.querySelector('#event-calendar-enabled')?.checked||false)+Number(dialog.querySelector('#event-season-enabled')?.checked||false);
      const summary=dialog.querySelector('#event-live-summary');
      if(summary)summary.textContent=this.t('editor.summary_event',{trigger:triggerKind,entities:selectedCount,days:daySummary,actions:actionCount,actionSummary:this.actionSummary(dialog),conditionText:conditionCount?this.t('editor.conditions_active',{count:conditionCount}):this.t('editor.no_conditions')});
    };
    dialog.querySelectorAll('[data-event-days]').forEach(button=>button.onclick=()=>{
      const preset=button.dataset.eventDays;
      dialog.querySelectorAll('#event-weekdays input').forEach(input=>{
        const day=Number(input.value);
        input.checked=preset==='every'||(preset==='weekdays'&&day<5)||(preset==='weekend'&&day>=5);
      });
      updateEventSummary();
    });
    dialog.addEventListener('change',event=>{if(event.target?.id==='event-time-window-enabled')dialog.querySelector('#event-time-window-fields').hidden=!event.target.checked;updateEventSummary();});
    dialog.addEventListener('input',updateEventSummary);
    dialog.addEventListener('click',updateEventSummary);
    const selectedEntityValues=new Set(selectedEntityIds),entityZones=JSON.parse(JSON.stringify(c.entity_zones||{})),triggerFilterValues={status:triggerFilters.status||'',type:triggerFilters.type||'',area:triggerFilters.area||'',floor:triggerFilters.floor||'',group:triggerFilters.group||'',label:triggerFilters.label||''};
    updateEventSummary();
    const stateChoices=id=>{
      const state=this._hass.states[id],domain=id.split('.')[0],attrs=state?.attributes||{};
      const declaredOptions=[attrs.options,attrs.state_options,attrs.states].find(options=>Array.isArray(options)&&options.length>0);
      if(declaredOptions)return [...new Set(declaredOptions.filter(value=>value!==null&&value!==undefined&&String(value).trim()!=='').map(value=>String(value)))];
      const choices={light:['on','off'],switch:['on','off'],input_boolean:['on','off'],fan:['on','off'],automation:['on','off'],script:['on','off'],humidifier:['on','off'],siren:['on','off'],water_heater:['on','off'],media_player:['playing','paused','idle','off','on','buffering'],cover:['open','closed','opening','closing'],lock:['locked','unlocked','locking','unlocking','jammed'],person:['home','not_home'],device_tracker:['home','not_home'],vacuum:['cleaning','docked','idle','paused','returning','error'],binary_sensor:['on','off']};
      if(domain==='climate')return [...new Set(['off',...(attrs.hvac_modes||[])])];
      if(['input_select','select'].includes(domain)&&Array.isArray(attrs.options))return attrs.options;
      if(domain==='binary_sensor')return ['on','off'];
      return choices[domain]||[];
    };
    const attributeChoices=()=>{
      const ids=[...selectedEntityValues];
      if(!ids.length)return [];
      const sets=ids.map(id=>Object.keys(this._hass.states[id]?.attributes||{}));
      return sets[0].filter(key=>sets.every(keys=>keys.includes(key))).sort();
    };
    const selectedAttribute=()=>dialog.querySelector('#event-attribute')?.value||'';
    const renderStateFields=()=>{
      const previousValue=id=>{
        const control=dialog.querySelector('#'+id);
        if(!control)return c[id==='event-from'?'from':'to']??'';
        if(control.matches('input'))return control.value??'';
        if(control.dataset.selected==='true')return control.dataset.value??'';
        return control.querySelector('input')?.value??'';
      };
      const previousFrom=previousValue('event-from'),previousTo=previousValue('event-to');
      const selected=[...selectedEntityValues],entityId=selected.length===1?selected[0]:'';
      const entityState=entityId?this._hass.states[entityId]:null,attrs=entityState?.attributes||{},attribute=selectedAttribute();
      const rawCurrent=attribute?attrs[attribute]:entityState?.state;
      const currentNumber=typeof rawCurrent==='number'&&Number.isFinite(rawCurrent)?rawCurrent:(typeof rawCurrent==='string'&&rawCurrent.trim()!==''?Number(rawCurrent):NaN);
      const numeric=rawCurrent!==null&&rawCurrent!==undefined&&Number.isFinite(currentNumber)&&!['unknown','unavailable'].includes(String(rawCurrent));
      const min=attribute==='brightness'?0:(attribute==='percentage'?0:Number(attribute?attrs[attribute+'_min']:attrs.min));
      const max=attribute==='brightness'?255:(attribute==='percentage'?100:Number(attribute?attrs[attribute+'_max']:attrs.max));
      const hasBounds=numeric&&(attribute?Number.isFinite(min)&&Number.isFinite(max):attrs.min!==undefined&&attrs.min!==null&&attrs.max!==undefined&&attrs.max!==null)&&Number.isFinite(min)&&Number.isFinite(max)&&max>min;
      const declaredStep=Number(attribute?attrs[attribute+'_step']:attrs.step);
      const decimals=value=>{const fraction=String(value??'').toLowerCase().split('e')[0].split('.')[1]||'';return fraction.length;};
      const step=Number.isFinite(declaredStep)&&declaredStep>0?declaredStep:Math.pow(10,-Math.min(6,Math.max(decimals(rawCurrent),decimals(attrs.min),decimals(attrs.max))));
      const candidateValues=attribute?[]:selected.map(stateChoices);
      const values=candidateValues.length?candidateValues[0].filter(value=>candidateValues.every(options=>options.includes(value))):[];
      const stateLabels={on:this.t('automation.state_value.on'),off:this.t('automation.state_value.off'),playing:this.t('automation.state_value.playing'),paused:this.t('automation.state_value.paused'),idle:this.t('automation.state_value.idle'),buffering:this.t('automation.state_value.buffering'),open:this.t('automation.state_value.open'),closed:this.t('automation.state_value.closed'),opening:this.t('automation.state_value.opening'),closing:this.t('automation.state_value.closing'),locked:this.t('automation.state_value.locked'),unlocked:this.t('automation.state_value.unlocked'),home:this.t('automation.state_value.home'),not_home:this.t('automation.state_value.not_home')};
      const renderControl=(id,value)=>{
        const label=id==='event-from'?this.t('automation.from_state'):this.t('automation.to_state');
        const choices=[...values];if(value&&!choices.includes(value))choices.unshift(value);
        const selectedValue=value!==''&&value!==null&&value!==undefined,wrapper=dialog.querySelector('#'+id).parentElement;
        if(numeric&&hasBounds){
          const sliderValue=selectedValue?Number(value):Math.min(max,Math.max(min,currentNumber));
          wrapper.innerHTML='<label>'+esc(label)+'</label><div id="'+id+'" class="zp-state-control" data-selected="'+(selectedValue?'true':'false')+'" data-value="'+(selectedValue?esc(value):'')+'"><div class="zp-state-range"><input type="range" min="'+esc(min)+'" max="'+esc(max)+'" step="'+esc(step)+'" value="'+esc(sliderValue)+'"><output>'+esc(sliderValue)+'</output></div><button type="button" data-clear-state aria-pressed="'+(!selectedValue?'true':'false')+'">'+esc(this.t('automation.no_state_filter'))+'</button></div>';
          const control=wrapper.querySelector('#'+id),range=control.querySelector('input[type=range]'),output=control.querySelector('output');
          range.addEventListener('input',()=>{control.dataset.selected='true';control.dataset.value=range.value;output.value=range.value;output.textContent=range.value;control.querySelector('[data-clear-state]').setAttribute('aria-pressed','false');});
          control.querySelector('[data-clear-state]').onclick=()=>{control.dataset.selected='false';control.dataset.value='';control.querySelector('[data-clear-state]').setAttribute('aria-pressed','true');};
        }else if(numeric){
          wrapper.innerHTML='<label>'+esc(label)+'</label><div id="'+id+'" class="zp-state-control" data-selected="'+(selectedValue?'true':'false')+'" data-value="'+(selectedValue?esc(value):'')+'"><input type="number" step="any" value="'+(selectedValue?esc(value):'')+'" placeholder="'+esc(this.t('automation.enter_state'))+'"><button type="button" data-clear-state aria-pressed="'+(!selectedValue?'true':'false')+'">'+esc(this.t('automation.no_state_filter'))+'</button></div>';
          const control=wrapper.querySelector('#'+id),input=control.querySelector('input'),clear=control.querySelector('[data-clear-state]');
          input.addEventListener('input',()=>{const selected=input.value.trim()!=='';control.dataset.selected=selected?'true':'false';control.dataset.value=input.value;clear.setAttribute('aria-pressed',String(!selected));});
          clear.onclick=()=>{input.value='';control.dataset.selected='false';control.dataset.value='';clear.setAttribute('aria-pressed','true');};
        }else if(choices.length){
          const buttons=[{value:'',label:this.t('automation.no_state_filter')},...choices.map(option=>({value:String(option),label:stateLabels[option]||option}))];
          wrapper.innerHTML='<label>'+esc(label)+'</label><div id="'+id+'" class="zp-state-control" data-selected="'+(selectedValue?'true':'false')+'" data-value="'+(selectedValue?esc(value):'')+'">'+buttons.map(option=>'<button type="button" data-state-value="'+esc(option.value)+'" aria-pressed="'+(option.value===''?!selectedValue:(String(option.value)===String(value)&&selectedValue)?'true':'false')+'">'+esc(option.label)+'</button>').join('')+'</div>';
          const control=wrapper.querySelector('#'+id);
          control.querySelectorAll('[data-state-value]').forEach(button=>button.onclick=()=>{control.dataset.value=button.dataset.stateValue;control.dataset.selected=button.dataset.stateValue!==''?'true':'false';control.querySelectorAll('[data-state-value]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));});
        }else{
          wrapper.innerHTML='<label>'+esc(label)+'</label><div id="'+id+'" class="zp-state-control" data-selected="'+(selectedValue?'true':'false')+'" data-value="'+(selectedValue?esc(value):'')+'"><input type="text" value="'+(selectedValue?esc(value):'')+'" placeholder="'+esc(this.t('automation.enter_state'))+'"><button type="button" data-clear-state aria-pressed="'+(!selectedValue?'true':'false')+'">'+esc(this.t('automation.no_state_filter'))+'</button></div>';
          const control=wrapper.querySelector('#'+id),input=control.querySelector('input'),clear=control.querySelector('[data-clear-state]');
          input.addEventListener('input',()=>{const selected=input.value.trim()!=='';control.dataset.selected=selected?'true':'false';control.dataset.value=input.value;clear.setAttribute('aria-pressed',String(!selected));});
          clear.onclick=()=>{input.value='';control.dataset.selected='false';control.dataset.value='';clear.setAttribute('aria-pressed','true');};
        }
      };
      renderControl('event-from',previousFrom);renderControl('event-to',previousTo);
    };
    const entityTriggerConfigs=JSON.parse(JSON.stringify(c.entity_configs||{}));
    Object.keys(entityTriggerConfigs).forEach(id=>{
      if(!Array.isArray(entityTriggerConfigs[id]))entityTriggerConfigs[id]=[entityTriggerConfigs[id]];
    });
    const triggerAttributeOptions=(state,numericOnly=false)=>{
      const attrs=state?.attributes||{};
      return Object.entries(attrs).filter(([key,value])=>!['friendly_name','icon','entity_picture','supported_features','supported_color_modes','device_class','unit_of_measurement','attribution','assumed_state','restored'].includes(key)
        &&(!numericOnly||(typeof value==='number'&&Number.isFinite(value)))).map(([key])=>key);
    };
    const renderEntityTriggerConfigs=()=>{
      const container=dialog.querySelector('#event-entity-configs');
      if(!container)return;
      // Presence selections are people/trackers, not device-state trigger entities.
      const isPresenceTrigger=type.value==='presence';
      if(!dialog.querySelector('#zp-trigger-config-style')){
        const style=dialog.ownerDocument.createElement('style');style.id='zp-trigger-config-style';
        style.textContent='.zp-trigger-entity-configs{display:grid;gap:14px;margin-top:12px}.zp-trigger-entity-config{border:1px solid var(--divider-color);border-radius:16px;padding:14px;display:grid;gap:12px}.zp-trigger-entity-heading{display:flex;align-items:center;justify-content:space-between;gap:10px}.zp-trigger-entity-heading>div{display:grid;gap:3px}.zp-trigger-entity-heading small{color:var(--secondary-text-color);font-size:11px}.zp-trigger-current-state{font-size:12px;color:var(--secondary-text-color);white-space:nowrap}.zp-trigger-control{display:grid;gap:9px;padding:12px;border-radius:12px;background:var(--zp-card-background-secondary)}.zp-trigger-control-title{display:flex;align-items:center;justify-content:space-between;gap:12px;font-weight:650}.zp-trigger-control-row{display:flex;align-items:center;justify-content:space-between;gap:12px}.zp-trigger-control-row label{margin:0}.zp-trigger-control-row input[type=checkbox]{width:18px;height:18px;accent-color:var(--primary-color);flex:0 0 auto}.zp-trigger-control-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.zp-trigger-control ha-slider{width:100%;display:block}.zp-trigger-control[hidden]{display:none}';
        dialog.append(style);
      }
      const ids=isPresenceTrigger?[]:[...selectedEntityValues];
      ids.forEach(id=>{
        if(entityTriggerConfigs[id]?.length)return;
        const oldKind=trigger.type==='numeric_state'?'numeric_state':'state';
        const raw=this._hass.states[id]?.state;
        const numeric=oldKind==='numeric_state'||(raw!==undefined&&raw!==null&&String(raw).trim()!==''&&!['unknown','unavailable'].includes(String(raw))&&Number.isFinite(Number(raw)));
        const config={type:numeric?'numeric_state':'state'};
        if(oldKind==='numeric_state'&&c.above!==undefined)Object.assign(config,{above:c.above,hysteresis:c.hysteresis||0});
        else if(oldKind==='numeric_state'&&c.below!==undefined)Object.assign(config,{below:c.below,hysteresis:c.hysteresis||0});
        else if(oldKind==='state'){if(c.from!==undefined)config.from=c.from;if(c.to!==undefined)config.to=c.to;if(c.attribute)config.attribute=c.attribute;}
        entityTriggerConfigs[id]=[config];
      });
      Object.keys(entityTriggerConfigs).forEach(id=>{if(!selectedEntityValues.has(id))delete entityTriggerConfigs[id];});
      const ruleHtml=(id,rules)=>{
        const state=this._hass.states[id],attrs=state?.attributes||{},domain=id.split('.')[0];
        const stateRules=rules.filter(rule=>(rule.type||'state')==='state'&&!rule.attribute&&!rule.changed);
        const onRule=stateRules.some(rule=>rule.to==='on');
        const offRule=stateRules.some(rule=>rule.to==='off');
        const brightnessRule=rules.find(rule=>rule.type==='numeric_state'&&rule.attribute==='brightness');
        const brightnessChanged=rules.some(rule=>rule.type==='state'&&rule.attribute==='brightness'&&rule.changed===true);
        const colorChanged=rules.some(rule=>rule.type==='state'&&rule.attribute==='hs_color'&&rule.changed===true);
        const colorRule=rules.find(rule=>rule.type==='state'&&rule.attribute==='hs_color'&&typeof rule.to==='string');
        const colorTempAttribute=attrs.color_temp_kelvin!==undefined?'color_temp_kelvin':'color_temp';
        const colorTempChanged=rules.some(rule=>rule.type==='state'&&rule.attribute===colorTempAttribute&&rule.changed===true);
        const colorTempRule=rules.find(rule=>rule.type==='numeric_state'&&rule.attribute===colorTempAttribute);
        const numericRule=rules.find(rule=>rule.type==='numeric_state'&&rule.attribute!=='brightness'&&rule.attribute!==colorTempAttribute);
        const isBinary=['light','switch','input_boolean','binary_sensor'].includes(domain);
        const colorModes=Array.isArray(attrs.supported_color_modes)?attrs.supported_color_modes:[];
        const hasBrightness=domain==='light'&&(attrs.brightness!=null||colorModes.some(mode=>mode!=='onoff')||(Number(attrs.supported_features||0)&1)!==0);
        const hasColor=domain==='light'&&(colorModes.some(mode=>['hs','rgb','rgbw','rgbww','xy'].includes(mode))||Array.isArray(attrs.hs_color));
        const hasColorTemp=domain==='light'&&(colorModes.includes('color_temp')||attrs.color_temp_kelvin!==undefined||attrs.color_temp!==undefined);
        const colorTempMin=Number(attrs.min_color_temp_kelvin||(attrs.max_mireds?1000000/attrs.max_mireds:2000));
        const colorTempMax=Number(attrs.max_color_temp_kelvin||(attrs.min_mireds?1000000/attrs.min_mireds:6500));
        const currentColor=Array.isArray(attrs.hs_color)?attrs.hs_color:[0,1];
        let savedColor=[0,1];try{if(colorRule?.to)savedColor=JSON.parse(colorRule.to);}catch(_){savedColor=currentColor;}
        const numericAttrs=triggerAttributeOptions(state,true);
        const raw=state?.state;
        const mainNumeric=raw!==undefined&&raw!==null&&raw!==''&&!['unknown','unavailable'].includes(String(raw))&&Number.isFinite(Number(raw));
        const numericOptions=numericAttrs.filter(key=>key!=='brightness');
        const selectedAttribute=numericRule?.attribute||'';
        const direction=rule=>rule?.above!==undefined?'above':rule?.below!==undefined?'below':rule?.equal!==undefined?'equal':'above';
        const threshold=rule=>rule?.[direction(rule)]??'';
        const stateControl=isBinary?'<section class="zp-trigger-control"><div class="zp-trigger-control-title">'+esc(this.t('automation.trigger_state_controls'))+'</div>'+
          '<div class="zp-trigger-control-row"><label>'+esc(this.t('automation.trigger_when_on'))+'</label><input type="checkbox" data-trigger-state="on" '+(onRule?'checked':'')+'></div>'+
          '<div class="zp-trigger-control-row"><label>'+esc(this.t('automation.trigger_when_off'))+'</label><input type="checkbox" data-trigger-state="off" '+(offRule?'checked':'')+'</div></section>':'';
        const brightnessPct=brightnessRule?(threshold(brightnessRule)/255*100):(attrs.brightness!=null?Number(attrs.brightness)/255*100:50);
        const brightnessControl=hasBrightness?'<section class="zp-trigger-control"><div class="zp-trigger-control-row"><label>'+esc(this.t('automation.trigger_brightness_change'))+'</label><input type="checkbox" data-trigger-brightness-changed '+(brightnessChanged?'checked':'')+'></div><div class="zp-trigger-control-row"><label>'+esc(this.t('automation.trigger_brightness_target'))+'</label><input type="checkbox" data-trigger-brightness-enabled '+(brightnessRule?'checked':'')+'></div><div data-trigger-brightness-fields '+(brightnessRule?'':'hidden')+'><div class="zp-trigger-control-title"><span>'+esc(this.t('automation.trigger_brightness_threshold'))+'</span><output data-trigger-brightness-output>'+Math.round(brightnessPct)+' %</output></div><ha-control-slider label="'+esc(this.t('automation.trigger_brightness_threshold'))+'" unit="%" data-trigger-brightness min="1" max="100" step="1" value="'+esc(Math.max(1,Math.min(100,Math.round(brightnessPct))))+'"></ha-control-slider><select data-trigger-brightness-direction><option value="above" '+(brightnessRule&&direction(brightnessRule)==='above'?'selected':'')+'>'+esc(this.t('automation.trigger_rises_above'))+'</option><option value="below" '+(brightnessRule&&direction(brightnessRule)==='below'?'selected':'')+'>'+esc(this.t('automation.trigger_falls_below'))+'</option></select></div></section>':'';
        const colorControl=hasColor?'<section class="zp-trigger-control"><div class="zp-trigger-control-row"><label>'+esc(this.t('automation.trigger_color_change'))+'</label><input type="checkbox" data-trigger-color-changed '+(colorChanged?'checked':'')+'></div><div class="zp-trigger-control-row"><label>'+esc(this.t('automation.trigger_color_target'))+'</label><input type="checkbox" data-trigger-color-enabled '+(colorRule?'checked':'')+'></div><div data-trigger-color-fields '+(colorRule?'':'hidden')+'><ha-hs-color-picker data-trigger-color-picker value="'+esc(JSON.stringify(savedColor||currentColor))+'"></ha-hs-color-picker></div></section>':'';
        const colorTempValue=colorTempRule?(colorTempAttribute==='color_temp'?1000000/threshold(colorTempRule):threshold(colorTempRule)):(colorTempAttribute==='color_temp'&&attrs.color_temp?1000000/Number(attrs.color_temp):Number(attrs.color_temp_kelvin||Math.round((colorTempMin+colorTempMax)/2)));
        const colorTempControl=hasColorTemp?'<section class="zp-trigger-control"><div class="zp-trigger-control-row"><label>'+esc(this.t('automation.trigger_color_temp_change'))+'</label><input type="checkbox" data-trigger-color-temp-changed '+(colorTempChanged?'checked':'')+'></div><div class="zp-trigger-control-row"><label>'+esc(this.t('automation.trigger_color_temp_target'))+'</label><input type="checkbox" data-trigger-color-temp-enabled '+(colorTempRule?'checked':'')+'></div><div data-trigger-color-temp-fields '+(colorTempRule?'':'hidden')+'><div class="zp-trigger-control-title"><span>'+esc(this.t('automation.trigger_color_temp'))+'</span><output data-trigger-color-temp-output>'+Math.round(colorTempValue)+' K</output></div><ha-control-slider label="'+esc(this.t('automation.trigger_color_temp'))+'" unit="K" data-trigger-color-temp data-attribute="'+esc(colorTempAttribute)+'" min="'+esc(colorTempMin)+'" max="'+esc(colorTempMax)+'" step="50" value="'+esc(Math.max(colorTempMin,Math.min(colorTempMax,colorTempValue)))+'"></ha-control-slider><select data-trigger-color-temp-direction><option value="above" '+(colorTempRule&&direction(colorTempRule)==='above'?'selected':'')+'>'+esc(this.t('automation.trigger_rises_above'))+'</option><option value="below" '+(colorTempRule&&direction(colorTempRule)==='below'?'selected':'')+'>'+esc(this.t('automation.trigger_falls_below'))+'</option></select></div></section>':'';
        const numericEnabled=Boolean(numericRule);
        const numericValue=numericRule?threshold(numericRule):Number(raw||0);
        const numericControl=(numericOptions.length||mainNumeric||['sensor','number','input_number','counter'].includes(domain))?'<section class="zp-trigger-control"><div class="zp-trigger-control-row"><label>'+esc(this.t('automation.trigger_watch_value'))+'</label><input type="checkbox" data-trigger-numeric-enabled '+(numericEnabled?'checked':'')+'></div><div data-trigger-numeric-fields '+(numericEnabled?'':'hidden')+'>'+(numericOptions.length?'<label>'+esc(this.t('automation.trigger_property'))+'</label><select data-trigger-numeric-attribute><option value="">'+esc(this.t('automation.trigger_entity_value'))+'</option>'+numericOptions.map(key=>'<option value="'+esc(key)+'" '+(selectedAttribute===key?'selected':'')+'>'+esc(key)+'</option>').join('')+'</select>':'')+'<div class="zp-trigger-control-grid"><div><label>'+esc(this.t('automation.trigger_condition'))+'</label><select data-trigger-numeric-direction><option value="above" '+(numericRule&&direction(numericRule)==='above'?'selected':'')+'>'+esc(this.t('automation.trigger_rises_above'))+'</option><option value="below" '+(numericRule&&direction(numericRule)==='below'?'selected':'')+'>'+esc(this.t('automation.trigger_falls_below'))+'</option><option value="equal" '+(numericRule&&direction(numericRule)==='equal'?'selected':'')+'>'+esc(this.t('automation.equal'))+'</option></select></div><div><label>'+esc(this.t('automation.trigger_value'))+'</label><input data-trigger-numeric-value type="number" step="any" value="'+esc(numericValue)+'"></div></div></div></section>':'';
        const name=state?.attributes?.friendly_name||id,current=state?String(state.state??''):'';
        return '<article class="zp-trigger-entity-config" data-trigger-config-entity="'+esc(id)+'"><div class="zp-trigger-entity-heading"><div><b>'+esc(name)+'</b><small>'+esc(id)+'</small></div><span class="zp-trigger-current-state">'+esc(current)+(attrs.unit_of_measurement?' '+esc(attrs.unit_of_measurement):'')+'</span></div>'+stateControl+brightnessControl+colorControl+colorTempControl+numericControl+'<p class="muted-note">'+esc(this.t('automation.trigger_control_hint'))+'</p></article>';
      };
      container.innerHTML=ids.map(id=>ruleHtml(id,entityTriggerConfigs[id]||[])).join('');
      container.querySelectorAll('[data-trigger-config-entity]').forEach(row=>{
        const toggle=(selector,fields)=>{const control=row.querySelector(selector),panel=row.querySelector(fields);if(control&&panel)control.addEventListener('change',()=>{panel.hidden=!control.checked;});};
        toggle('[data-trigger-brightness-enabled]','[data-trigger-brightness-fields]');
        toggle('[data-trigger-color-enabled]','[data-trigger-color-fields]');
        toggle('[data-trigger-color-temp-enabled]','[data-trigger-color-temp-fields]');
        toggle('[data-trigger-numeric-enabled]','[data-trigger-numeric-fields]');
        const colorPicker=row.querySelector('[data-trigger-color-picker]');
        if(colorPicker){
          colorPicker.value=JSON.parse(colorPicker.getAttribute('value')||'null')||[0,1];
          colorPicker.addEventListener('value-changed',event=>{if(Array.isArray(event.detail?.value))row.dataset.triggerColorValue=JSON.stringify(event.detail.value);});
        }
        const colorTempSlider=row.querySelector('[data-trigger-color-temp]');
        if(colorTempSlider){
          const output=row.querySelector('[data-trigger-color-temp-output]');
          const update=()=>{output.textContent=Math.round(Number(colorTempSlider.value)||0)+' K';};
          colorTempSlider.addEventListener('slider-moved',event=>{output.textContent=Math.round(Number(event.detail?.value??colorTempSlider.value)||0)+' K';});colorTempSlider.addEventListener('value-changed',update);
        }
        const slider=row.querySelector('[data-trigger-brightness]');
        if(slider){
          const output=row.querySelector('[data-trigger-brightness-output]');
          const update=()=>{output.textContent=Math.round(Number(slider.value)||0)+' %';};
          slider.addEventListener('slider-moved',event=>{output.textContent=Math.round(Number(event.detail?.value??slider.value)||0)+' %';});slider.addEventListener('value-changed',update);
        }
      });
    };
    const readEntityTriggerConfigs=(validate=true)=>{
      const result={};
      dialog.querySelectorAll('[data-trigger-config-entity]').forEach(row=>{
        const id=row.dataset.triggerConfigEntity,rules=[];
        row.querySelectorAll('[data-trigger-state]').forEach(control=>{
          if(control.checked)rules.push({type:'state',to:control.dataset.triggerState});
        });
        const brightnessChanged=row.querySelector('[data-trigger-brightness-changed]');
        if(brightnessChanged?.checked)rules.push({type:'state',attribute:'brightness',changed:true});
        const brightnessEnabled=row.querySelector('[data-trigger-brightness-enabled]');
        if(brightnessEnabled?.checked){
          const pct=Number(row.querySelector('[data-trigger-brightness]').value),direction=row.querySelector('[data-trigger-brightness-direction]').value;
          if(validate&&(!Number.isFinite(pct)||pct<1||pct>100))throw new Error(this.t('automation.threshold_required'));
          rules.push({type:'numeric_state',attribute:'brightness',[direction]:Math.round(pct*255/100),hysteresis:0});
        }
        const colorChanged=row.querySelector('[data-trigger-color-changed]');
        if(colorChanged?.checked)rules.push({type:'state',attribute:'hs_color',changed:true});
        const colorEnabled=row.querySelector('[data-trigger-color-enabled]');
        if(colorEnabled?.checked){
          const picker=row.querySelector('[data-trigger-color-picker]');
          let value;try{value=JSON.parse(row.dataset.triggerColorValue||picker?.getAttribute('value')||'null');}catch(_){value=null;}
          if(validate&&(!Array.isArray(value)||value.length!==2||!value.every(item=>Number.isFinite(Number(item)))))throw new Error(this.t('automation.trigger_rule_required'));
          if(Array.isArray(value)&&value.length===2)rules.push({type:'state',attribute:'hs_color',to:JSON.stringify(value.map(Number))});
        }
        const colorTempChanged=row.querySelector('[data-trigger-color-temp-changed]');
        const colorTempAttribute=row.querySelector('[data-trigger-color-temp]')?.dataset.attribute||'color_temp_kelvin';
        if(colorTempChanged?.checked)rules.push({type:'state',attribute:colorTempAttribute,changed:true});
        const colorTempEnabled=row.querySelector('[data-trigger-color-temp-enabled]');
        if(colorTempEnabled?.checked){
          const slider=row.querySelector('[data-trigger-color-temp]'),value=Number(slider?.value),direction=row.querySelector('[data-trigger-color-temp-direction]')?.value||'above';
          if(validate&&(!Number.isFinite(value)||value<=0))throw new Error(this.t('automation.threshold_required'));
          if(Number.isFinite(value)&&value>0){const legacy=colorTempAttribute==='color_temp';const stored=legacy?1000000/value:value;const storedDirection=legacy?(direction==='above'?'below':'above'):direction;rules.push({type:'numeric_state',attribute:colorTempAttribute,[storedDirection]:stored,hysteresis:0});}
        }
        const numericEnabled=row.querySelector('[data-trigger-numeric-enabled]');
        if(numericEnabled?.checked){
          const raw=row.querySelector('[data-trigger-numeric-value]').value,threshold=Number(raw),direction=row.querySelector('[data-trigger-numeric-direction]').value,attribute=row.querySelector('[data-trigger-numeric-attribute]')?.value||'';
          if(validate&&(!raw.trim()||!Number.isFinite(threshold)))throw new Error(this.t('automation.threshold_required'));
          if(raw.trim()&&Number.isFinite(threshold))rules.push({type:'numeric_state',[direction]:threshold,...(attribute?{attribute}:{}),hysteresis:0});
        }
        if(validate&&!rules.length)throw new Error(this.t('automation.trigger_rule_required'));
        result[id]=rules;
      });
      return result;
    };
    const renderTriggerSelectionTree=()=>{
      const tree=dialog.querySelector('#event-trigger-selection-tree');
      if(!tree)return;
      // Preserve the user's expanded/collapsed navigation state when the tree is
      // rebuilt after an entity checkbox changes. New floors and rooms start closed.
      const expandedFloors=new Map([...tree.querySelectorAll('details.zp-target-selection-floor')].map(node=>[node.dataset.floorId,node.open]));
      const expandedRooms=new Map([...tree.querySelectorAll('details.zp-target-selection-room')].map(node=>[node.dataset.roomKey,node.open]));
      const available=(showAllTriggerEntities?allEntityOptions:entityOptions).filter(item=>!['person','device_tracker','zone','sun','persistent_notification'].includes(item.domain));
      const floors=new Map();
      available.forEach(item=>{
        const floor=item.floor||'__no_floor__',area=item.area||'__no_area__';
        if(!floors.has(floor))floors.set(floor,new Map());
        if(!floors.get(floor).has(area))floors.get(floor).set(area,[]);
        floors.get(floor).get(area).push(item);
      });
      const floorNames=new Map((this.data?.floors||[]).map(item=>[item.floor_id,item.name]));
      const areaNames=new Map((this.data?.areas||[]).map(item=>[item.area_id,item.name]));
      tree.innerHTML=(this.data?.all_entities_allowed?'<label class="advanced-check"><input type="checkbox" data-trigger-show-all '+(showAllTriggerEntities?'checked':'')+'> '+esc(this.t('entities.show_all'))+'</label>':'')+[...floors.entries()].sort((a,b)=>a[0]==='__no_floor__'?1:b[0]==='__no_floor__'?-1:(floorNames.get(a[0])||a[0]).localeCompare(floorNames.get(b[0])||b[0],this.getLocale())).map(([floor,rooms])=>{
        const floorName=floor==='__no_floor__'?this.t('picker.no_floor'):floorNames.get(floor)||floor;
        const selectedFloorCount=[...rooms.values()].reduce((count,items)=>count+items.filter(item=>selectedEntityValues.has(item.id)).length,0),floorHasSelection=selectedFloorCount>0;
        const roomHtml=[...rooms.entries()].sort((a,b)=>(areaNames.get(a[0])||this.t('picker.no_area')).localeCompare(areaNames.get(b[0])||this.t('picker.no_area'),this.getLocale())).map(([area,items])=>{
          const roomName=area==='__no_area__'?this.t('picker.no_area'):areaNames.get(area)||area;
          const roomKey=floor+'::'+area,selectedRoomCount=items.filter(item=>selectedEntityValues.has(item.id)).length,roomHasSelection=selectedRoomCount>0;
          return '<details class="zp-target-selection-room'+(roomHasSelection?' has-selected-entity':'')+'" data-room-key="'+esc(roomKey)+'" '+(expandedRooms.get(roomKey)?'open':'')+'><summary class="zp-target-selection-room-head"><b>'+esc(roomName)+'</b>'+(selectedRoomCount?'<small>'+selectedRoomCount+'</small>':'')+'</summary><div class="zp-target-selection-entities">'+items.sort((a,b)=>a.name.localeCompare(b.name,this.getLocale())).map(item=>'<label class="zp-target-selection-entity"><input type="checkbox" data-trigger-entity="'+esc(item.id)+'" '+(selectedEntityValues.has(item.id)?'checked':'')+'><span>'+esc(item.name)+'</span><small>'+esc(item.domain)+' · '+esc(this._hass.states[item.id]?.state||'')+'</small></label>').join('')+'</div></details>';
        }).join('');
        return '<details class="zp-target-selection-floor'+(floorHasSelection?' has-selected-entity':'')+'" data-floor-id="'+esc(floor)+'" '+(expandedFloors.get(floor)?'open':'')+'><summary><b>'+esc(floorName)+'</b>'+(selectedFloorCount?'<small>'+selectedFloorCount+'</small>':'')+'</summary><div class="zp-target-selection-rooms">'+roomHtml+'</div></details>';
      }).join('')||'<p class="muted-note">'+esc(this.t('automation.choose_entity'))+'</p>';
      const showAllToggle=tree.querySelector('[data-trigger-show-all]');if(showAllToggle)showAllToggle.onchange=()=>{showAllTriggerEntities=showAllToggle.checked;renderTriggerSelectionTree();};
      tree.querySelectorAll('[data-trigger-entity]').forEach(input=>input.onchange=()=>{
        if(input.checked)selectedEntityValues.add(input.dataset.triggerEntity);else selectedEntityValues.delete(input.dataset.triggerEntity);
        updateTriggerSelection();
      });
    };
    const updateTriggerSelection=()=>{
      renderTriggerSelectionTree();
      renderEntityTriggerConfigs();
      const attributeSelect=dialog.querySelector('#event-attribute'),previousAttribute=attributeSelect.value||c.attribute||'';
      const availableAttributes=attributeChoices();
      attributeSelect.innerHTML='<option value="">'+esc(this.t('automation.entity_state'))+'</option>'+availableAttributes.map(key=>'<option value="'+esc(key)+'">'+esc(key)+'</option>').join('');
      attributeSelect.value=availableAttributes.includes(previousAttribute)?previousAttribute:'';
      attributeSelect.disabled=!availableAttributes.length;
      const values=[...selectedEntityValues];
      dialog.querySelector('#event-selected-entities').textContent=values.length?values.map(id=>entityOptions.find(item=>item.id===id)?.name||id).join(', '):this.t('automation.choose_entity');
      const selectedNames=values.map(id=>entityOptions.find(item=>item.id===id)?.name||id);
      const showSensorNames=['state','numeric_state'].includes(type.value)&&values.length===1&&values[0].startsWith('sensor.');
      dialog.querySelector('#event-pick-entities').textContent=showSensorNames?selectedNames.join(', '):this.t('automation.trigger_entities');
      renderStateFields();
      updateEventSummary();
    };
    const arrivalAbsenceEvents=['arrival','departure','first_arrival','last_departure','zone_change','any_arrival','any_departure'];
    const zoneControls=(entityId)=>{if(dialog.querySelector('#event-presence').value!=='zone_change'||!selectedEntityValues.has(entityId))return '';const zones=this.data?.zones||[],settings=entityZones[entityId]||{arrival_zone_entity_id:'',leave_zone_entity_id:''};const options=key=>'<option value="">'+esc(this.t('automation.any_zone'))+'</option>'+zones.map(zone=>'<option value="'+esc(zone.entity_id)+'" '+(settings[key]===zone.entity_id?'selected':'')+'>'+esc(zone.name||zone.entity_id)+'</option>').join('');return '<div class="zp-presence-zone-settings" data-presence-zone-entity="'+esc(entityId)+'"><label>'+esc(this.t('automation.arrival_zone'))+'</label><select data-presence-arrival-zone>'+options('arrival_zone_entity_id')+'</select><label>'+esc(this.t('automation.leave_zone'))+'</label><select data-presence-leave-zone>'+options('leave_zone_entity_id')+'</select></div>';};
    const bindZoneControls=list=>list.querySelectorAll('[data-presence-zone-entity]').forEach(row=>{const id=row.dataset.presenceZoneEntity;entityZones[id]=entityZones[id]||{arrival_zone_entity_id:'',leave_zone_entity_id:''};row.querySelector('[data-presence-arrival-zone]').onchange=event=>entityZones[id].arrival_zone_entity_id=event.target.value;row.querySelector('[data-presence-leave-zone]').onchange=event=>entityZones[id].leave_zone_entity_id=event.target.value;});
    const renderHouseholdPeople=()=>{const term=(dialog.querySelector('#event-household-search').value||'').trim().toLocaleLowerCase(this.getLocale());const people=(this.data?.location_entities||[]).filter(item=>item.domain==='person').filter(item=>((item.name||item.entity_id)+' '+item.entity_id).toLocaleLowerCase(this.getLocale()).includes(term)).sort((a,b)=>(a.name||a.entity_id).localeCompare(b.name||b.entity_id,this.getLocale()));const list=dialog.querySelector('#event-household-list');list.innerHTML=people.length?people.map(item=>'<div class="zp-presence-member"><label class="presence-person"><input type="checkbox" class="event-household-person" value="'+esc(item.entity_id)+'" '+(selectedEntityValues.has(item.entity_id)?'checked':'')+'><span>'+esc(item.name||item.entity_id)+'</span></label>'+zoneControls(item.entity_id)+'</div>').join(''):'<p class="muted-note">'+esc(this.t('editor.ha_people_only'))+'</p>';list.querySelectorAll('.event-household-person').forEach(input=>input.onchange=()=>{if(input.checked)selectedEntityValues.add(input.value);else selectedEntityValues.delete(input.value);renderHouseholdPeople();renderPresenceTrackers();updateTriggerSelection();});bindZoneControls(list);};
    const renderPresenceTrackers=()=>{const trackers=(this.data?.location_entities||[]).filter(item=>item.domain==='device_tracker').sort((a,b)=>(a.name||a.entity_id).localeCompare(b.name||b.entity_id,this.getLocale()));const list=dialog.querySelector('#event-presence-tracker-list');const floors=new Map();trackers.forEach(item=>{const meta=entityOptions.find(option=>option.id===item.entity_id)||{},floor=meta.floor||'__no_floor__',area=meta.area||'__no_area__';if(!floors.has(floor))floors.set(floor,new Map());if(!floors.get(floor).has(area))floors.get(floor).set(area,[]);floors.get(floor).get(area).push(item);});const floorNames=new Map((this.data?.floors||[]).map(item=>[item.floor_id,item.name])),areaNames=new Map((this.data?.areas||[]).map(item=>[item.area_id,item.name]));const html=[...floors.entries()].sort((a,b)=>(floorNames.get(a[0])||this.t('picker.no_floor')).localeCompare(floorNames.get(b[0])||this.t('picker.no_floor'),this.getLocale())).map(([floor,rooms])=>'<details class="zp-target-selection-floor"><summary><b>'+esc(floor==='__no_floor__'?this.t('picker.no_floor'):floorNames.get(floor)||floor)+'</b></summary><div class="zp-target-selection-rooms">'+[...rooms.entries()].sort((a,b)=>(areaNames.get(a[0])||this.t('picker.no_area')).localeCompare(areaNames.get(b[0])||this.t('picker.no_area'),this.getLocale())).map(([area,items])=>'<details class="zp-target-selection-room"><summary>'+esc(area==='__no_area__'?this.t('picker.no_area'):areaNames.get(area)||area)+'</summary>'+items.map(item=>'<div class="zp-presence-member"><label class="presence-person"><input type="checkbox" class="event-presence-tracker" value="'+esc(item.entity_id)+'" '+(selectedEntityValues.has(item.entity_id)?'checked':'')+'><span>'+esc(item.name||item.entity_id)+'</span></label>'+zoneControls(item.entity_id)+'</div>').join('')+'</details>').join('')+'</div></details>').join('');list.innerHTML=html||'<p class="muted-note">'+esc(this.t('automation.no_trackers'))+'</p>';list.querySelectorAll('.event-presence-tracker').forEach(input=>input.onchange=()=>{if(input.checked)selectedEntityValues.add(input.value);else selectedEntityValues.delete(input.value);renderPresenceTrackers();renderHouseholdPeople();updateTriggerSelection();});bindZoneControls(list);const definedIds=new Set(trackers.map(item=>item.entity_id));const extras=[...selectedEntityValues].filter(id=>id.startsWith('device_tracker.')&&!definedIds.has(id)).map(id=>entityOptions.find(option=>option.id===id)||{id,name:id});const extraList=dialog.querySelector('#event-presence-extra-trackers');extraList.innerHTML=extras.map(item=>'<div class="zp-presence-member"><label class="presence-person"><input type="checkbox" class="event-presence-extra-tracker" value="'+esc(item.id)+'" checked><span>'+esc(item.name||item.id)+'</span></label>'+zoneControls(item.id)+'</div>').join('');extraList.querySelectorAll('.event-presence-extra-tracker').forEach(input=>input.onchange=()=>{if(input.checked)selectedEntityValues.add(input.value);else selectedEntityValues.delete(input.value);renderPresenceTrackers();updateTriggerSelection();});bindZoneControls(extraList);};
    dialog.querySelector('#event-household-search').oninput=()=>{renderHouseholdPeople();renderPresenceTrackers();};
    const show=()=>{const v=type.value,event=dialog.querySelector('#event-presence').value,numericWizard=dialog.dataset.wizardNumeric==='true',presenceSelection=v==='presence';if(triggerConfigSection)triggerConfigSection.hidden=presenceSelection;const triggerSelectionTree=dialog.querySelector('#event-trigger-selection-tree');if(triggerSelectionTree)triggerSelectionTree.hidden=presenceSelection;dialog.querySelector('#event-state-fields').hidden=true;dialog.querySelector('#event-numeric-fields').hidden=true;dialog.querySelector('#event-entity-configs').hidden=presenceSelection;dialog.querySelector('#event-presence-fields').hidden=!presenceSelection;dialog.querySelector('#event-household-people').hidden=!presenceSelection;dialog.querySelector('#event-presence-trackers').hidden=!presenceSelection;dialog.querySelector('#event-pick-entities').hidden=deviceTriggerWizard||presenceSelection;dialog.querySelector('#event-selected-entities').hidden=presenceSelection;dialog.querySelector('#event-zone').hidden=true;if(presenceSelection){for(const id of [...selectedEntityValues])if(!id.startsWith('person.')&&!id.startsWith('device_tracker.'))selectedEntityValues.delete(id);renderHouseholdPeople();renderPresenceTrackers();}updateTriggerSelection();};
    type.onchange=show;modeSelect.onchange=show;dialog.querySelector('#event-presence').onchange=show;
    dialog.querySelector('#event-attribute').onchange=()=>renderStateFields();
    dialog.querySelector('#event-pick-entities').onclick=()=>this.openTriggerEntityPicker(dialog,selectedEntityValues,type.value,updateTriggerSelection,triggerFilterValues,values=>Object.assign(triggerFilterValues,values));
    dialog.querySelector('#event-add-presence-tracker').onclick=()=>this.openPresenceTrackerPicker(dialog,selectedEntityValues,()=>{renderPresenceTrackers();updateTriggerSelection();},triggerFilterValues);
    show();
    [...dialog.querySelector('#event-zone').options].forEach(option=>option.selected=selectedZoneIds.includes(option.value));
    const eventPresenceEnabled=dialog.querySelector('#event-presence-enabled');
    const eventPresenceMode=dialog.querySelector('#event-presence-mode');
    const eventPresencePeople=dialog.querySelector('#event-presence-people');
    const eventPresenceAdvanced=dialog.querySelector('#event-presence-advanced');
    const eventPresenceSearch=dialog.querySelector('#event-presence-search');
    const eventPresenceList=dialog.querySelector('#event-presence-list');
    const selectedEventPeople=new Set(existingPresence?.entityIds||[]);
    const eventAdvancedRows=(existingAdvancedPresence||[{entity_id:'',zone_entity_ids:(this.data?.zones||[]).filter(z=>z.entity_id==='zone.home').map(z=>z.entity_id),invert:false}]).map(item=>({...item}));
    eventPresenceMode.value=existingPresence?.mode||(existingAdvancedPresence?'advanced':'none');
    const renderEventPeople=()=>{
      const term=(eventPresenceSearch.value||'').trim().toLocaleLowerCase(this.getLocale());
      const people=this.presenceEntities().filter(item=>(item.name+' '+item.entity_id).toLocaleLowerCase(this.getLocale()).includes(term));
      eventPresenceList.innerHTML=people.length?people.map(item=>'<label class="presence-person"><input type="checkbox" class="event-presence-person" value="'+esc(item.entity_id)+'" '+(selectedEventPeople.has(item.entity_id)?'checked':'')+'><span>'+esc(item.name||item.entity_id)+'</span></label>').join(''):'<p class="muted-note">'+esc(this.t('editor.ha_people_only'))+'</p>';
      eventPresenceList.querySelectorAll('.event-presence-person').forEach(input=>input.onchange=()=>{if(input.checked)selectedEventPeople.add(input.value);else selectedEventPeople.delete(input.value);});
    };
    eventPresenceSearch.oninput=renderEventPeople;renderEventPeople();
    const renderEventAdvancedRows=()=>{
      const entities=this.presenceAdvancedEntities(),zones=this.data?.zones||[];
      const entityOptions='<option value="">'+esc(this.t('editor.select_entity'))+'</option>'+entities.map(item=>'<option value="'+esc(item.entity_id)+'">'+esc(item.name||item.entity_id)+' ('+esc(item.entity_id)+')</option>').join('');
      const zoneOptions=zones.map(item=>'<option value="'+esc(item.entity_id)+'">'+esc(item.name||item.entity_id)+'</option>').join('');
      dialog.querySelector('#event-presence-rows').innerHTML=eventAdvancedRows.map((item,index)=>'<div class="target-edit event-presence-row" data-index="'+index+'"><label>'+esc(this.t('editor.person_or_device'))+'</label><select class="event-presence-entity">'+entityOptions+'</select><label>'+esc(this.t('editor.zones_multi_select'))+'</label><select class="event-presence-zone" multiple size="'+Math.min(5,Math.max(3,zones.length))+'">'+zoneOptions+'</select><small class="muted-note">'+esc(this.t('editor.zone_multi_select_help'))+'</small><label>'+esc(this.t('editor.location_condition'))+'</label><select class="event-presence-match"><option value="inside">'+esc(this.t('editor.must_be_in_zone'))+'</option><option value="outside">'+esc(this.t('editor.must_be_outside_zones'))+'</option></select><button type="button" class="remove danger">'+esc(this.t('common.remove'))+'</button></div>').join('');
      dialog.querySelectorAll('.event-presence-row').forEach(row=>{
        const item=eventAdvancedRows[Number(row.dataset.index)],entity=row.querySelector('.event-presence-entity'),zone=row.querySelector('.event-presence-zone'),match=row.querySelector('.event-presence-match');
        entity.value=item.entity_id||'';const selectedZones=item.zone_entity_ids||[];
        [...zone.options].forEach(option=>option.selected=selectedZones.includes(option.value));
        match.value=item.invert?'outside':'inside';
        entity.onchange=()=>item.entity_id=entity.value;
        zone.onchange=()=>item.zone_entity_ids=[...zone.selectedOptions].map(option=>option.value);
        match.onchange=()=>item.invert=match.value==='outside';
        row.querySelector('.remove').onclick=()=>{eventAdvancedRows.splice(Number(row.dataset.index),1);renderEventAdvancedRows();};
      });
    };
    renderEventAdvancedRows();
    dialog.querySelector('#event-add-presence-row').onclick=()=>{eventAdvancedRows.push({entity_id:'',zone_entity_ids:[],invert:false});renderEventAdvancedRows();};
    const updateEventPresence=()=>{
      const enabled=eventPresenceEnabled.checked,mode=eventPresenceMode.value;
      dialog.querySelector('#event-presence-condition-fields').hidden=!enabled;
      eventPresencePeople.hidden=!enabled||!['any_home','all_home','none_home'].includes(mode);
      eventPresenceAdvanced.hidden=!enabled||mode!=='advanced';
    };
    eventPresenceEnabled.onchange=updateEventPresence;eventPresenceMode.onchange=updateEventPresence;updateEventPresence();
    dialog.querySelector('#event-vacation').value=existingVacation?.vacation_mode||'none';
    const eventBinaryEnabled=dialog.querySelector('#event-binary-enabled'),eventBinaryFields=dialog.querySelector('#event-binary-fields');
    dialog.querySelector('#event-binary-entity').value=existingBinary?.entity_id||'';
    dialog.querySelector('#event-binary-when').value=(existingBinary?.state==='off'||existingBinary?.invert)?'off':'on';
    const updateEventBinary=()=>eventBinaryFields.hidden=!eventBinaryEnabled.checked;
    eventBinaryEnabled.onchange=updateEventBinary;updateEventBinary();
    const eventCalendarEnabled=dialog.querySelector('#event-calendar-enabled'),eventCalendarFields=dialog.querySelector('#event-calendar-fields');
    dialog.querySelector('#event-calendar-entity').value=existingCalendar?.calendar_entity_id||'';
    dialog.querySelector('#event-calendar-match').value=existingCalendar?.calendar_match||'any';
    dialog.querySelector('#event-calendar-title').value=existingCalendar?.calendar_title||'';
    dialog.querySelector('#event-calendar-invert').checked=!!existingCalendar?.invert;
    const updateEventCalendar=()=>{eventCalendarFields.hidden=!eventCalendarEnabled.checked;dialog.querySelector('#event-calendar-title').hidden=dialog.querySelector('#event-calendar-match').value!=='title';};
    eventCalendarEnabled.onchange=updateEventCalendar;dialog.querySelector('#event-calendar-match').onchange=updateEventCalendar;updateEventCalendar();
    const eventSeasonEnabled=dialog.querySelector('#event-season-enabled'),eventSeasonFields=dialog.querySelector('#event-season-fields'),seasonConfig=existingSeason?.season||{};
    dialog.querySelector('#event-season-start').value=seasonConfig.start_anchor||'fixed';
    dialog.querySelector('#event-season-end').value=seasonConfig.end_anchor||'fixed';
    const setSeasonDate=(side,value,defaultMonth,defaultDay)=>{
      const [month,day]=(value||String(defaultMonth).padStart(2,'0')+'-'+String(defaultDay).padStart(2,'0')).split('-');
      dialog.querySelector('#event-season-'+side+'-month').value=String(Number(month)||defaultMonth);
      dialog.querySelector('#event-season-'+side+'-day').value=String(Number(day)||defaultDay);
    };
    setSeasonDate('start',seasonConfig.start_date,1,1);setSeasonDate('end',seasonConfig.end_date,12,31);
    dialog.querySelector('#event-season-start-offset').value=seasonConfig.start_offset_days??0;
    dialog.querySelector('#event-season-end-offset').value=seasonConfig.end_offset_days??0;
    dialog.querySelector('#event-season-invert').checked=!!existingSeason?.invert||!!seasonConfig.invert;
    const updateEventSeason=()=>{
      const enabled=eventSeasonEnabled.checked;eventSeasonFields.hidden=!enabled;
      for(const side of ['start','end']){
        const fixed=dialog.querySelector('#event-season-'+side).value==='fixed';
        dialog.querySelector('#event-season-'+side+'-date').hidden=!fixed;
        dialog.querySelector('#event-season-'+side+'-offset-label').hidden=fixed;
        dialog.querySelector('#event-season-'+side+'-offset').hidden=fixed;
      }
    };
    eventSeasonEnabled.onchange=updateEventSeason;dialog.querySelector('#event-season-start').onchange=updateEventSeason;dialog.querySelector('#event-season-end').onchange=updateEventSeason;updateEventSeason();
    const buildEventConditions=()=>{
      const nodes=[];
      if(baseConditions)nodes.push(baseConditions);
      if(eventPresenceEnabled.checked){
        const mode=eventPresenceMode.value;
        if(['any_home','all_home','none_home'].includes(mode)){
          const ids=[...selectedEventPeople];if(!ids.length)throw new Error(this.t('validation.person_required'));
          const kind=mode==='none_home'?'away':'home',leaves=ids.map(entity_id=>({type:kind,entity_id}));
          nodes.push(leaves.length===1?leaves[0]:{operator:mode==='any_home'?'or':'and',children:leaves});
        }else if(mode==='advanced'){
          if(!eventAdvancedRows.length)throw new Error(this.t('validation.advanced_presence_required'));
          const seenInside=new Set(),leaves=eventAdvancedRows.map(item=>{
            if(!item.entity_id)throw new Error(this.t('validation.person_device_required'));
            const zoneIds=item.zone_entity_ids||[];if(!zoneIds.length)throw new Error(this.t('validation.zone_required'));
            if(!item.invert&&seenInside.has(item.entity_id))throw new Error(this.t('validation.duplicate_inside_zone'));
            if(!item.invert)seenInside.add(item.entity_id);
            return {type:'zone',entity_id:item.entity_id,zone_entity_ids:zoneIds,invert:!!item.invert};
          });
          nodes.push(leaves.length===1?leaves[0]:{operator:'and',children:leaves});
        }
      }
      const vacation=dialog.querySelector('#event-vacation').value;
      if(vacation!=='none')nodes.push({type:'vacation',vacation_mode:vacation});
      if(eventBinaryEnabled.checked){
        const entity_id=dialog.querySelector('#event-binary-entity').value;if(!entity_id)throw new Error(this.t('validation.binary_entity_required'));
        nodes.push({type:'binary',entity_id,state:'on',invert:dialog.querySelector('#event-binary-when').value==='off'});
      }
      if(eventCalendarEnabled.checked){
        const calendar_entity_id=dialog.querySelector('#event-calendar-entity').value;if(!calendar_entity_id)throw new Error(this.t('validation.calendar_required'));
        const calendar_match=dialog.querySelector('#event-calendar-match').value,calendar_title=dialog.querySelector('#event-calendar-title').value.trim();
        if(calendar_match==='title'&&!calendar_title)throw new Error(this.t('validation.calendar_search_required'));
        nodes.push({type:'calendar',calendar_entity_id,calendar_match,calendar_title,invert:dialog.querySelector('#event-calendar-invert').checked});
      }
      if(eventSeasonEnabled.checked){
        const readDate=side=>{
          const month=Number(dialog.querySelector('#event-season-'+side+'-month').value),day=Number(dialog.querySelector('#event-season-'+side+'-day').value);
          const maxDay=new Date(Date.UTC(2000,month,0)).getUTCDate();
          if(!Number.isInteger(month)||!Number.isInteger(day)||month<1||month>12||day<1||day>maxDay)throw new Error(this.t('validation.season_date_invalid',{label:side}));
          return String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0');
        };
        const start_anchor=dialog.querySelector('#event-season-start').value,end_anchor=dialog.querySelector('#event-season-end').value;
        const season={enabled:true,start_anchor,start_date:start_anchor==='fixed'?readDate('start'):null,start_offset_days:start_anchor==='fixed'?0:Number(dialog.querySelector('#event-season-start-offset').value||0),end_anchor,end_date:end_anchor==='fixed'?readDate('end'):null,end_offset_days:end_anchor==='fixed'?0:Number(dialog.querySelector('#event-season-end-offset').value||0),invert:false};
        nodes.push({type:'season',season,invert:dialog.querySelector('#event-season-invert').checked});
      }
      return nodes.length===0?null:nodes.length===1?nodes[0]:{operator:'and',children:nodes};
    };
    const bindActionRows=()=>this.bindActionStepRows(dialog,row=>{row.remove();refreshTargetSelection();updateEventSummary();});
    const refreshTargetSelection=()=>{
      const keys=new Set([...dialog.querySelectorAll('#targets > .target-edit')].map(row=>row.dataset.labelId?'label:'+row.dataset.labelId:'entity:'+row.dataset.entity));
      dialog.querySelectorAll('[data-target-entity]').forEach(input=>input.checked=keys.has('entity:'+input.dataset.targetEntity));
      dialog.querySelectorAll('[data-target-label]').forEach(input=>input.checked=keys.has('label:'+input.dataset.targetLabel));
    };
    const addSelectedTarget=(kind,value)=>{
      const exists=[...dialog.querySelectorAll('#targets > .target-edit')].some(row=>(kind==='label'?row.dataset.labelId===value:!row.dataset.labelId&&row.dataset.entity===value));
      if(exists)return;
      const target=kind==='label'?{label_id:value}:{entity_id:value};
      dialog.querySelector('#targets').insertAdjacentHTML('beforeend',this.targetEditor(target));
      const added=dialog.querySelector('#targets > .target-edit:last-child');added.dataset.actionId=uid();added.dataset.continueOnError='false';
      bindActionRows();
    };
    const selectionTree=targetSelectionSection.querySelector('.zp-target-selection-tree');
    const controllableTargets=entityOptions.filter(item=>this.targetActions(item.id).length>0);
    const floorGroups=new Map();
    controllableTargets.forEach(item=>{
      const floorId=item.floor||'__no_floor__',areaId=item.area||'__no_area__';
      if(!floorGroups.has(floorId))floorGroups.set(floorId,new Map());
      const rooms=floorGroups.get(floorId);
      if(!rooms.has(areaId))rooms.set(areaId,[]);
      rooms.get(areaId).push(item);
    });
    const floorNames=new Map((this.data?.floors||[]).map(item=>[item.floor_id,item.name]));
    const areaNames=new Map((this.data?.areas||[]).map(item=>[item.area_id,item.name]));
    const selectedEntities=new Set(rawActions.map(action=>actionTarget(action).entity_id).filter(Boolean));
    const selectedLabels=new Set(rawActions.map(action=>actionTarget(action).label_id).filter(Boolean));
    const floorHtml=[...floorGroups.entries()].sort((a,b)=>a[0]==='__no_floor__'?1:b[0]==='__no_floor__'?-1:(floorNames.get(a[0])||a[0]).localeCompare(floorNames.get(b[0])||b[0],this.getLocale())).map(([floorId,rooms])=>{
      const floorName=floorId==='__no_floor__'?this.t('picker.no_floor'):floorNames.get(floorId)||floorId;
      const roomHtml=[...rooms.entries()].sort((a,b)=>(areaNames.get(a[0])||this.t('picker.no_area')).localeCompare(areaNames.get(b[0])||this.t('picker.no_area'),this.getLocale())).map(([areaId,items])=>{
        const roomName=areaId==='__no_area__'?this.t('picker.no_area'):areaNames.get(areaId)||areaId;
        return '<details class="zp-target-selection-room"><summary class="zp-target-selection-room-head"><b>'+esc(roomName)+'</b><small>'+items.length+'</small></summary><div class="zp-target-selection-entities">'+items.sort((a,b)=>a.name.localeCompare(b.name,this.getLocale())).map(item=>'<label class="zp-target-selection-entity"><input type="checkbox" data-target-entity="'+esc(item.id)+'" '+(selectedEntities.has(item.id)?'checked':'')+'><span>'+esc(item.name)+'</span><small>'+esc(item.domain)+' · '+esc(this._hass.states[item.id]?.state||'')+'</small></label>').join('')+'</div></details>';
      }).join('');
      return '<details class="zp-target-selection-floor" open><summary><b>'+esc(floorName)+'</b><small>'+[...rooms.values()].reduce((n,items)=>n+items.length,0)+'</small></summary><div class="zp-target-selection-rooms">'+roomHtml+'</div></details>';
    }).join('');
    const canSelectLabels=!!(this.data?.access_profile?.admin||this.data?.access_profile?.unrestricted);
    const availableLabels=canSelectLabels?(this.data?.labels||[]):[];
    const labelsHtml=availableLabels.map(label=>'<label class="zp-target-selection-entity"><input type="checkbox" data-target-label="'+esc(label.label_id)+'" '+(selectedLabels.has(label.label_id)?'checked':'')+'><span>'+esc(label.name)+'</span><small>'+Object.values(this.data?.entity_labels||{}).filter(ids=>Array.isArray(ids)&&ids.includes(label.label_id)).length+' '+esc(this.t('picker.entities'))+'</small></label>').join('');
    const ungroupedTargets=(this.data?.all_entities||[]).filter(id=>!(this.data?.predefined_entities||[]).includes(id)).map(id=>{const state=this._hass.states[id],domain=id.split('.')[0],groups=this.data?.entity_groups?.[id]||[],labels=this.data?.entity_labels?.[id]||[];return {id,name:state?.attributes?.friendly_name||id,domain,status:!state||['unknown','unavailable','none',''].includes(String(state.state||''))?'unavailable':'available',area:this.data?.entity_areas?.[id]||'',floor:this.data?.entity_floors?.[id]||'',groups,labels};}).filter(item=>this.targetActions(item.id).length>0);
    const showAllControl=this.data?.all_entities_allowed?'<label class="advanced-check"><input type="checkbox" data-target-show-all> '+esc(this.t('entities.show_all'))+'</label>':'';
    const ungroupedHtml=ungroupedTargets.map(item=>'<label class="zp-target-selection-entity"><input type="checkbox" data-target-entity="'+esc(item.id)+'" '+(selectedEntities.has(item.id)?'checked':'')+'><span>'+esc(item.name)+'</span><small>'+esc(item.domain)+' · '+esc(this._hass.states[item.id]?.state||'')+'</small></label>').join('');
    selectionTree.innerHTML=showAllControl+floorHtml+(this.data?.all_entities_allowed?'<details class="zp-target-selection-floor zp-ungrouped-entities"><summary><b>'+esc(this.t('entities.show_all'))+'</b><small>'+ungroupedTargets.length+'</small></summary><div class="zp-target-selection-entities">'+ungroupedHtml+'</div></details>':'')+(canSelectLabels?'<details class="zp-target-selection-floor zp-target-selection-labels" open><summary><b>'+esc(this.t('automation.target_labels_floor'))+'</b><small>'+availableLabels.length+'</small></summary><div class="zp-target-selection-entities">'+(labelsHtml||'<p class="muted-note">'+esc(this.t('target.no_label_members'))+'</p>')+'</div></details>':'');
    selectionTree.querySelectorAll('[data-target-entity]').forEach(input=>input.onchange=()=>{if(input.checked)addSelectedTarget('entity',input.dataset.targetEntity);else{const row=[...dialog.querySelectorAll('#targets > .target-edit')].find(item=>!item.dataset.labelId&&item.dataset.entity===input.dataset.targetEntity);row?.remove();this.renumberTargets(dialog);updateEventSummary();}});
    const showAllTargets=selectionTree.querySelector('[data-target-show-all]');if(showAllTargets){const ungrouped=selectionTree.querySelector('.zp-ungrouped-entities');if(ungrouped)ungrouped.hidden=true;showAllTargets.onchange=()=>{if(ungrouped)ungrouped.hidden=!showAllTargets.checked;};}
    selectionTree.querySelectorAll('[data-target-label]').forEach(input=>input.onchange=()=>{if(input.checked)addSelectedTarget('label',input.dataset.targetLabel);else{const row=[...dialog.querySelectorAll('#targets > .target-edit')].find(item=>item.dataset.labelId===input.dataset.targetLabel);row?.remove();this.renumberTargets(dialog);updateEventSummary();}});
    bindActionRows();
    dialog.querySelector('#event-close').onclick=()=>dialog.close();dialog.querySelector('#event-cancel').onclick=()=>dialog.close();
    dialog.querySelector('#event-save').onclick=async()=>{
      try{
        const enteredName=dialog.querySelector('#event-name').value.trim(),kind=dialog.dataset.wizardNumeric==='true'?'numeric_state':(type.value==='numeric_state'?'state':type.value),entities=[...selectedEntityValues];
        if(kind==='presence'){const people=entities.filter(id=>id.startsWith('person.')),trackers=entities.filter(id=>id.startsWith('device_tracker.'));entities.splice(0,entities.length,...people,...trackers);}
        if(!entities.length)throw new Error(this.t('automation.choose_entity'));
        
        const cfg={entity_id:entities[0],entity_ids:entities,selection_mode:modeSelect.value,filters:{...triggerFilterValues},weekdays:[...dialog.querySelectorAll('#event-weekdays input:checked')].map(input=>Number(input.value))};
        if(!cfg.weekdays.length)throw new Error(this.t('automation.weekday_required'));
        const triggerEntityState=this._hass.states[entities[0]],autoName=this.t('automation.auto_name')+' '+(triggerEntityState?.attributes?.friendly_name||entities[0]);
        const name=enteredName||autoName;
        if(kind!=='presence')cfg.entity_configs=readEntityTriggerConfigs();
        if(kind==='presence'){cfg.event=dialog.querySelector('#event-presence').value;if(cfg.event==='zone_change'){cfg.entity_zones={};entities.forEach(id=>{const settings=entityZones[id]||{arrival_zone_entity_id:'',leave_zone_entity_id:''};cfg.entity_zones[id]={arrival_zone_entity_id:settings.arrival_zone_entity_id||'',leave_zone_entity_id:settings.leave_zone_entity_id||''};});}else if(['enter_zone','leave_zone'].includes(cfg.event)){const zones=[...dialog.querySelector('#event-zone').selectedOptions].map(option=>option.value);if(!zones.length)throw new Error(this.t('automation.zone_required'));cfg.zone_entity_id=zones[0];cfg.zone_entity_ids=zones;}}
        const actions=[...dialog.querySelectorAll('#targets > .target-edit')].map(row=>{
          const label_id=row.dataset.labelId||'',entity_id=row.dataset.entity||'';
          if(label_id){
            const label_actions=this.readLabelDomainActions(row);
            const entity_overrides=this.readLabelEntityOverrides(row);
            const excluded_entity_ids=this.readLabelExcludedEntityIds(row);return {id:row.dataset.actionId||uid(),type:'service',config:{target:{label_id,service:'homeassistant.turn_on',service_data:{},label_actions,excluded_entity_ids,entity_overrides},continue_on_error:row.dataset.continueOnError==='true'}};
          }
          if(!entity_id)throw new Error(this.t('automation.choose_action_entity'));
          const service=row.querySelector('.service').value,action=this.targetActions(entity_id).find(item=>item.service===service);
          if(!action)throw new Error(this.t('automation.choose_action_entity'));
          const service_data={},field=action.field;let value_label=action.label;
          if(field){Object.assign(service_data,this.readActionFieldValues(row,field));if(field.type!=='fields'&&field.type!=='json')value_label=field.label+': '+Object.values(service_data).join(', ');}
          return {id:row.dataset.actionId||uid(),type:'service',config:{target:{entity_id,service,service_data,value_label},continue_on_error:row.dataset.continueOnError==='true'}};
        });
        if(!actions.length)throw new Error(this.t('validation.target_required'));
        const conditions=buildEventConditions();
        const execution={};if(dialog.querySelector('#event-limit-enabled').checked){const maxRuns=Number(dialog.querySelector('#event-limit-count').value);if(!Number.isInteger(maxRuns)||maxRuns<1||maxRuns>100000)throw new Error(this.t('automation.limit_invalid'));execution.max_runs=maxRuns;execution.period=dialog.querySelector('#event-limit-period').value;}if(dialog.querySelector('#event-time-window-enabled').checked){const start=dialog.querySelector('#event-time-window-start').value,end=dialog.querySelector('#event-time-window-end').value;if(!start||!end||start===end)throw new Error(this.t('automation.time_window_invalid'));execution.time_window={start,end};}
        const payload={schema_version:1,id:current?.id||uid(),name,type:'event',enabled:dialog.querySelector('#event-enabled').checked,start_date:current?.start_date||new Date().toLocaleDateString("en-CA"),excluded_dates:current?.excluded_dates||[],triggers:[{id:trigger.id||uid(),type:kind,config:cfg}],conditions,actions,source:current?.source||{},execution};
        await this.ws({type:'zeitplan/automation/save',automation:payload});dialog.close();await this.refreshAll();
      }catch(error){alert(this.t('automation.save_error',{error:error.message}));}
    };
    if(!dialog.open)dialog.showModal();
  }

  async refreshAll(){await refreshAllZeitplanCards();}
}


class ZeitplanAccessCard extends HTMLElement {
  setConfig(config) { this.config=config||{}; }
  getLocale() {
    const requested=this._hass?.locale?.language||this._hass?.language||(typeof navigator!=="undefined"?navigator.language:"en")||"en";
    const language=String(requested).trim().replace("_","-").split("-")[0].toLowerCase();
    return CARD_SUPPORTED_LOCALES.has(language)?language:"en";
  }
  async loadTranslations(locale=this.getLocale()) {
    const requestId=(this._translationRequestId||0)+1;this._translationRequestId=requestId;
    const fallbackPromise=loadCardTranslations("en").catch(error=>{console?.warn?.("[ha-Zeitplan] English translations could not be loaded:",error);return {};});
    const localePromise=locale==="en"?fallbackPromise:loadCardTranslations(locale).catch(error=>{console?.warn?.("[ha-Zeitplan] "+locale+" translations could not be loaded; using English fallback:",error);return {};});
    const [fallback,localized]=await Promise.all([fallbackPromise,localePromise]);
    if(requestId!==this._translationRequestId||locale!==this._translationLocale)return;
    this._fallbackTranslations=fallback;this._translations=localized;this._translationsReady=true;
    if(this._hass&&this._loaded)this.refresh();
  }
  t(key,params={}) {
    const message=this._translations?.[key]??this._fallbackTranslations?.[key];
    if(typeof message!=="string"){if(!CARD_MISSING_TRANSLATION_KEYS.has(key)){CARD_MISSING_TRANSLATION_KEYS.add(key);console?.warn?.("[ha-Zeitplan] Missing translation key:",key);}return key;}
    return message.replace(/\{([a-zA-Z0-9_]+)\}/g,(placeholder,name)=>Object.prototype.hasOwnProperty.call(params,name)?String(params[name]):placeholder);
  }
  set hass(hass) {
    this._hass=hass;
    const locale=this.getLocale();
    if(locale!==this._translationLocale){this._translationLocale=locale;this._translationsReady=false;this.loadTranslations(locale);}
    if(!this._loaded){this._loaded=true;this.refresh();}
  }
  connectedCallback(){CARD_INSTANCES.add(this);if(!this._accessRefreshTimer)this._accessRefreshTimer=setInterval(()=>{if(this._loaded&&this._hass)this.refresh();},60000);}
  disconnectedCallback(){CARD_INSTANCES.delete(this);if(this._accessRefreshTimer)clearInterval(this._accessRefreshTimer);this._accessRefreshTimer=null;}
  async ws(message){return this._hass.callWS(message);}
  async refresh(){
    try{
      this.data=await this.ws({type:'zeitplan/access_list'});
      if(this.querySelector('dialog[open]')){this._pendingRender=true;return;}
      this._pendingRender=false;
      this.render();
    }catch(error){
      if(this.querySelector('dialog[open]')){this._pendingRender=true;return;}
      this.innerHTML='<ha-card header="'+esc(this.config?.title||'Zeitplan – Verwaltung')+'"><div class="zp-error">'+this.t('access.unavailable',{error:esc(error.message)})+'</div><style>'+CARD_DESIGN_SYSTEM+'</style></ha-card>';
    }
  }
  selectedChecks(id){return [...this.querySelectorAll('#'+id+' input[type="checkbox"]:checked')].map(input=>input.value);}
  checkboxOptions(items,idKey,labelKey,selected){
    const set=new Set(selected||[]);
    return items.map(item=>'<label class="access-check"><input type="checkbox" value="'+esc(item[idKey])+'" '+(set.has(item[idKey])?'checked':'')+'><span>'+esc(item[labelKey])+'</span></label>').join('')||'<span class="muted">'+this.t('access.no_entries')+'</span>';
  }
  checkboxValues(values,selected){
    const set=new Set(selected||[]);
    return values.map(value=>'<label class="access-check"><input type="checkbox" value="'+esc(value)+'" '+(set.has(value)?'checked':'')+'><span>'+esc(value)+'</span></label>').join('')||'<span class="muted">'+this.t('access.no_entries')+'</span>';
  }
  checkSection(title,id,content){
    return '<div class="scope-section"><div class="scope-head"><b>'+title+'</b><span><button type="button" data-check-all="'+id+'">'+this.t('access.select_all')+'</button><button type="button" data-check-none="'+id+'">'+this.t('access.clear_selection')+'</button></span></div><div id="'+id+'" class="access-checks">'+content+'</div></div>';
  }
  bindCheckButtons(root=this){
    root.querySelectorAll('[data-check-all]').forEach(button=>button.onclick=()=>{
      root.querySelectorAll('#'+button.dataset.checkAll+' input[type="checkbox"]').forEach(input=>input.checked=true);
    });
    root.querySelectorAll('[data-check-none]').forEach(button=>button.onclick=()=>{
      root.querySelectorAll('#'+button.dataset.checkNone+' input[type="checkbox"]').forEach(input=>input.checked=false);
    });
  }
  multiOptions(items,idKey,labelKey,selected=[]){
    const set=new Set(selected||[]);
    return items.map(item=>'<option value="'+esc(item[idKey])+'" '+(set.has(item[idKey])?'selected':'')+'>'+esc(item[labelKey])+'</option>').join('');
  }
  async saveAccess(next){
    const profileUsers=next.profiles??(Array.isArray(next.users)?{}:(next.users||{}));
    const payload={groups:next.groups||[],entity_groups:next.entity_groups||{},users:profileUsers,roles:next.roles||[],attendance_device_trackers:next.attendance_device_trackers??null};
    await this.ws({type:'zeitplan/access_save',access_control:payload});
    await this.refresh();
  }
  render(){
    const profiles=this.data.profiles||{}, roles=this.data.roles||[];
    const users=(this.data.users||[]).filter(user=>!user.is_admin&&!user.system_generated&&!['home assistant cast','home assistant content'].includes((user.name||'').trim().toLowerCase()));
    const enabled=this.data.roles_enabled!==false;
    const roleRows=roles.map(role=>{
      const assigned=users.filter(user=>(profiles[user.id]?.roles||[]).includes(role.id)).length;
      const rights=Object.entries(role.permissions||{}).filter(([,v])=>v).map(([key])=>({view:this.t('access.permission.view'),create:this.t('access.permission.create'),edit:this.t('common.edit'),delete:this.t('common.delete'),toggle:this.t('access.permission.toggle')}[key]||key)).join(' · ')||'Keine '+this.t('access.functions')+' freigegeben';
      const scope=[(role.groups||[]).length?this.t('access.count_groups',{count:role.groups.length}):this.t('access.none_groups'),(role.floors||[]).length?this.t('access.count_floors',{count:role.floors.length}):this.t('access.none_floors'),(role.areas||[]).length?this.t('access.count_areas',{count:role.areas.length}):this.t('access.none_areas'),(role.types||[]).length?this.t('access.count_types',{count:role.types.length}):this.t('access.none_types')].join(' · ');
      const targetModes=[role.allow_entity_targets!==false?this.t('access.allow_individual_actions'):this.t('access.deny_individual_actions'),role.allow_label_targets?this.t('access.label_grants_count',{count:(role.labels||[]).length}):this.t('access.deny_label_actions')].join(' · ');
      return '<div class="access-row"><div><b>'+esc(role.name)+'</b><small>'+this.t('access.assigned_users',{count:assigned})+' · '+esc(rights)+'<br>'+esc(targetModes)+'<br>'+esc(scope)+'<br>'+esc(role.description||this.t('access.no_description'))+'</small></div><button data-edit-role="'+esc(role.id)+'">'+this.t('common.edit')+'</button><button class="danger" data-delete-role="'+esc(role.id)+'">'+this.t('common.delete')+'</button></div>';
    }).join('');
    const userRows=users.map(user=>{
      const assigned=(profiles[user.id]?.roles||[]).map(id=>roles.find(role=>role.id===id)).filter(Boolean);
      const rights=assigned.flatMap(role=>Object.entries(role.permissions||{}).filter(([,v])=>v).map(([key])=>({view:this.t('access.permission.view'),create:this.t('access.permission.create'),edit:this.t('common.edit'),delete:this.t('common.delete'),toggle:this.t('access.permission.toggle')}[key]||key)));
      const uniqueRights=[...new Set(rights)];
      const roleText=assigned.length?assigned.map(role=>role.name).join(', '):this.t('access.no_role');
      const roleScope=assigned.map(role=>role.name+': '+[(role.allow_entity_targets!==false?this.t('access.allow_individual_actions'):this.t('access.deny_individual_actions'),role.allow_label_targets?this.t('access.label_grants_count',{count:(role.labels||[]).length}):this.t('access.deny_label_actions'))].concat([(role.groups||[]).length?(role.groups||[]).length+' Gruppen':'keine Gruppen',(role.floors||[]).length?(role.floors||[]).length+' Etagen':'keine Etagen',(role.areas||[]).length?(role.areas||[]).length+' Bereiche':'keine Bereiche',(role.types||[]).length?(role.types||[]).length+' Typen':'keine Typen']).join(', ')).join(' · ');
      return '<tr><td><b>'+esc(user.name)+'</b></td><td>'+esc(roleText)+'</td><td>'+esc(assigned.length?roleScope:this.t('access.no_entity_grants'))+'</td><td>'+esc(uniqueRights.length?uniqueRights.join(' · '):'Keine '+this.t('access.functions')+'')+'</td><td><button data-edit-user="'+esc(user.id)+'">'+this.t('common.edit')+'</button></td></tr>';
    }).join('');
    this.innerHTML='<ha-card header="'+this.t('access.roles_title')+'"><div class="access-body"><div class="access-heading"><span class="muted">'+this.t('access.roles_subtitle')+'</span><button id="access-reload">↻ '+this.t('access.reload')+'</button></div><section><h3>'+this.t('access.rights_management')+'</h3><label class="role-toggle"><input id="roles-enabled" type="checkbox" '+(enabled?'checked':'')+'> '+this.t('access.enable_role_restrictions')+'</label><p class="muted">'+(enabled?'Aktiv: '+this.t('access.roles_active_help')+'':'Inaktiv: '+this.t('access.roles_inactive_help')+'')+'</p></section><section><div class="access-heading"><h3>'+this.t('access.roles')+'</h3><button id="new-role">＋ '+this.t('access.create_role')+'</button></div><p class="muted">'+this.t('access.roles_description')+'</p>'+(roleRows||'<p class="muted">'+this.t('access.no_roles')+'</p>')+'</section><section><h3>'+this.t('access.user_overview')+'</h3><p class="muted">'+this.t('access.user_overview_help')+'</p><div class="access-table-wrap"><table class="access-table"><thead><tr><th>Benutzer</th><th>Rollen</th><th>'+this.t('access.entity_scope')+'</th><th>'+this.t('access.functions')+'</th><th></th></tr></thead><tbody>'+(userRows||'<tr><td colspan="5" class="muted">'+this.t('access.no_regular_users')+'</td></tr>')+'</tbody></table></div></section></div><dialog id="access-dialog" class="dialog"></dialog><style>:host{display:block;color:var(--zp-text-primary)}.access-body{padding:14px}.access-body section{padding:12px 0;border-bottom:1px solid var(--zp-border-color)}.access-body h3{margin:0 0 10px;font-size:16px}.access-heading,.access-row{display:flex;align-items:center;gap:8px;justify-content:space-between}.access-row{padding:10px 0;border-bottom:1px solid var(--zp-border-color)}.access-row>div{flex:1;min-width:0}.access-row small{display:block;color:var(--zp-text-secondary);font-size:11px;line-height:1.5}.access-body button,.dialog button{border:0;border-radius:18px;padding:8px 12px;background:var(--zp-card-background-secondary);color:var(--zp-text-primary);cursor:pointer}.access-body .danger,.dialog .danger{color:var(--zp-error-color)}.role-toggle{display:flex!important;align-items:center;gap:10px;color:var(--zp-text-primary)!important;font-size:14px!important}.role-toggle input{width:20px;height:20px;accent-color:var(--zp-primary-color)}.access-body label,.dialog label{display:block;margin:10px 0 5px;color:var(--zp-text-secondary);font-size:12px}.access-table-wrap{overflow-x:auto}.access-table{width:100%;border-collapse:collapse;font-size:12px}.access-table th,.access-table td{text-align:left;vertical-align:top;padding:9px 7px;border-bottom:1px solid var(--zp-border-color)}.access-table th{color:var(--zp-text-secondary);font-weight:600}.access-table td button{white-space:nowrap}.access-checks{max-height:160px;overflow:auto;border:1px solid var(--zp-border-color);border-radius:8px;padding:7px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px}.access-check{display:flex!important;align-items:center;gap:7px;margin:0!important;padding:5px;border-radius:6px;color:var(--zp-text-primary)!important;cursor:pointer}.access-check input{width:16px;height:16px;margin:0;accent-color:var(--zp-primary-color)}.scope-section{margin:12px 0}.scope-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;font-size:12px}.scope-head span{display:flex;gap:5px}.scope-head button{font-size:11px;padding:5px 9px}.scope-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}.permission-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}.permission-grid label{display:flex;align-items:center;gap:8px;padding:8px;border:1px solid var(--zp-border-color);border-radius:8px;color:var(--zp-text-primary)}.permission-grid input{width:auto}.muted{color:var(--zp-text-secondary);font-size:12px}.dialog{box-sizing:border-box;width:min(760px,calc(100vw - 20px));max-height:90vh;margin:auto;padding:18px;border:1px solid var(--zp-border-color);border-radius:18px;background:var(--zp-card-background);color:var(--zp-text-primary);overflow:auto}.dialog::backdrop{background:var(--ha-bottom-sheet-scrim-color,var(--mdc-dialog-scrim-color,rgba(0,0,0,.48)))}.dialog h3{margin-top:0}.dialog-actions{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:16px}.dialog .primary{background:var(--zp-primary-color);color:var(--zp-text-on-primary)}@media(max-width:650px){.scope-grid{grid-template-columns:1fr}.access-table{min-width:650px}.access-checks{grid-template-columns:1fr 1fr}}</style><style>'+CARD_DESIGN_SYSTEM+'</style></ha-card>';
    this.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('close',()=>{if(this._pendingRender&&!this.querySelector('dialog[open]')){this._pendingRender=false;this.render();}}));
    this.querySelector('#access-reload').onclick=()=>this.refresh();
    this.querySelector('#roles-enabled').onchange=async event=>{
      const control=event.currentTarget;control.disabled=true;
      try{await this.ws({type:'zeitplan/access_settings_save',roles_enabled:control.checked});await this.refresh();}
      catch(error){control.checked=!control.checked;control.disabled=false;alert(this.t('access.role_feature_save_failed',{error:error.message}));}
    };
    this.querySelector('#new-role').onclick=()=>this.openRole(null);
    this.querySelectorAll('[data-edit-role]').forEach(button=>button.onclick=()=>this.openRole(button.dataset.editRole));
    this.querySelectorAll('[data-delete-role]').forEach(button=>button.onclick=async()=>{
      const id=button.dataset.deleteRole,role=roles.find(item=>item.id===id);
      if(!confirm(this.t('access.confirm_delete_role',{name:role.name})))return;
      const next=JSON.parse(JSON.stringify(this.data));
      next.roles=(next.roles||[]).filter(item=>item.id!==id);
      Object.values(next.profiles||{}).forEach(profile=>profile.roles=(profile.roles||[]).filter(value=>value!==id));
      try{await this.saveAccess({...next,users:next.profiles});}catch(error){alert(this.t('access.role_delete_failed',{error:error.message}));}
    });
    this.querySelectorAll('[data-edit-user]').forEach(button=>button.onclick=()=>this.openUser(button.dataset.editUser));
  }
  renderGroups(){
    const groups=this.data.groups||[];
    const groupRows=groups.map(group=>{
      const count=Object.values(this.data.entity_groups||{}).filter(ids=>ids.includes(group.id)).length;
      return '<div class="access-row"><div><b>'+esc(group.name)+'</b><small>'+this.t('access.entity_count',{count})+' · '+esc(group.description||this.t('access.no_description'))+'</small></div><button data-edit-group="'+esc(group.id)+'">'+this.t('common.edit')+'</button><button class="danger" data-delete-group="'+esc(group.id)+'">'+this.t('common.delete')+'</button></div>';
    }).join('');
    const trackerList=this.data.attendance_device_trackers;
    const trackerStatus=trackerList===null||trackerList===undefined?this.t('access.trackers_all_available'):this.t('access.trackers_selected',{selected:trackerList.length,total:(this.data.device_trackers||[]).length});
    this.innerHTML='<ha-card header="'+this.t('access.groups_title')+'"><div class="access-body"><div class="access-heading"><span class="muted">'+this.t('access.groups_subtitle')+'</span><button id="group-reload">↻ '+this.t('access.reload')+'</button></div><section><div class="access-heading"><h3>'+this.t('access.entity_groups')+'</h3><button id="new-group">＋ '+this.t('access.create_group')+'</button></div><p class="muted">'+this.t('access.groups_description')+'</p>'+(groupRows||'<p class="muted">'+this.t('access.no_groups')+'</p>')+'</section><section><div class="access-heading"><h3>'+this.t('access.devices_for_presence')+'</h3><button id="attendance-edit">'+this.t('access.configure_device_list')+'</button></div><p class="muted">'+esc(trackerStatus)+'</p><p class="muted">'+this.t('access.device_list_help')+'</p>'+(trackerList!==null&&trackerList!==undefined?'<button id="attendance-reset" class="danger">'+this.t('access.use_all_trackers')+'</button>':'')+'</section></div><dialog id="group-dialog" class="dialog"></dialog><dialog id="attendance-dialog" class="dialog"></dialog><style>:host{display:block;color:var(--zp-text-primary)}.access-body{padding:14px}.access-body section{padding:12px 0;border-bottom:1px solid var(--zp-border-color)}.access-body h3{margin:0 0 10px;font-size:16px}.access-heading,.access-row{display:flex;align-items:center;gap:8px;justify-content:space-between}.access-row{padding:10px 0;border-bottom:1px solid var(--zp-border-color)}.access-row>div{flex:1;min-width:0}.access-row small{display:block;color:var(--zp-text-secondary);font-size:11px;line-height:1.5}.access-body button,.dialog button{border:0;border-radius:18px;padding:8px 12px;background:var(--zp-card-background-secondary);color:var(--zp-text-primary);cursor:pointer}.access-body .danger,.dialog .danger{color:var(--zp-error-color)}.muted{color:var(--zp-text-secondary);font-size:12px}.dialog{box-sizing:border-box;width:min(760px,calc(100vw - 20px));max-height:90vh;margin:auto;padding:18px;border:1px solid var(--zp-border-color);border-radius:18px;background:var(--zp-card-background);color:var(--zp-text-primary);overflow:auto}.dialog::backdrop{background:var(--ha-bottom-sheet-scrim-color,var(--mdc-dialog-scrim-color,rgba(0,0,0,.48)))}.dialog h3{margin-top:0}.dialog label{display:block;margin:9px 0 4px;font-size:12px;color:var(--zp-text-secondary)}.dialog input,.dialog select{box-sizing:border-box;width:100%;padding:8px;border:1px solid var(--zp-border-color);border-radius:8px;background:var(--zp-card-background);color:var(--zp-text-primary)}.group-filters{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}.entity-checks{max-height:300px;overflow:auto;border:1px solid var(--zp-border-color);border-radius:8px;padding:8px}.entity-check{display:flex!important;gap:8px;align-items:center;margin:0!important;padding:6px;border-bottom:1px solid var(--zp-border-color)}.entity-check input{width:18px!important}.entity-check small{display:block;color:var(--zp-text-secondary)}.group-selected-section,.group-available-section{margin:14px 0;padding:12px;border:1px solid var(--zp-border-color);border-radius:10px}.group-list-heading{display:flex;align-items:center;justify-content:space-between;gap:8px}.group-count{font-size:12px;color:var(--zp-text-secondary);white-space:nowrap}.group-selected-list{display:grid;gap:6px;max-height:260px;overflow:auto}.group-selected-item{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px;border-radius:8px;background:var(--zp-card-background-secondary)}.group-entity-info{min-width:0;overflow-wrap:anywhere}.group-entity-info b{display:block;font-size:13px}.group-entity-info small{display:block;color:var(--zp-text-secondary);font-size:11px}.group-remove-entity{flex:none;color:var(--zp-error-color)!important}.group-empty{padding:10px}.group-selected-section .actions,.group-available-section .actions{margin-top:8px}.dialog button:disabled{opacity:.45;cursor:default}.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}@media(max-width:600px){.group-filters{grid-template-columns:1fr}}</style><style>'+CARD_DESIGN_SYSTEM+'</style></ha-card>';
    this.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('close',()=>{if(this._pendingRender&&!this.querySelector('dialog[open]')){this._pendingRender=false;this.render();}}));
    this.querySelector('#group-reload').onclick=()=>this.refresh();
    this.querySelector('#new-group').onclick=()=>this.openGroup(null);
    this.querySelector('#attendance-edit').onclick=()=>this.openAttendanceDevices();
    const reset=this.querySelector('#attendance-reset');
    if(reset)reset.onclick=async()=>{if(!confirm(''+this.t('access.confirm_reset_trackers')+''))return;try{await this.saveAccess({...this.data,attendance_device_trackers:null});}catch(error){alert(this.t('access.reset_failed',{error:error.message}));}};
    this.querySelectorAll('[data-edit-group]').forEach(button=>button.onclick=()=>this.openGroup(button.dataset.editGroup));
    this.querySelectorAll('[data-delete-group]').forEach(button=>button.onclick=async()=>{
      const id=button.dataset.deleteGroup,group=groups.find(item=>item.id===id);
      if(!confirm(this.t('access.confirm_delete_group',{name:group.name})))return;
      const next=JSON.parse(JSON.stringify(this.data));
      next.groups=next.groups.filter(item=>item.id!==id);
      Object.keys(next.entity_groups).forEach(entity=>{next.entity_groups[entity]=next.entity_groups[entity].filter(value=>value!==id);if(!next.entity_groups[entity].length)delete next.entity_groups[entity];});
      (next.roles||[]).forEach(role=>role.groups=(role.groups||[]).filter(value=>value!==id));
      try{await this.saveAccess({...next,users:next.profiles||{}});}catch(error){alert(this.t('access.group_delete_failed',{error:error.message}));}
    });
  }
  openRole(roleId){
    const roles=this.data.roles||[];
    const existing=roles.find(item=>item.id===roleId);
    const role=existing?JSON.parse(JSON.stringify(existing)):{id:uid(),name:'',description:'',groups:[],floors:[],areas:[],types:[],allow_entity_targets:true,allow_label_targets:false,labels:[],permissions:{view:true,create:false,edit:false,delete:false,toggle:false}};
    const dialog=this.querySelector('#access-dialog');
    const permissions=[['view',this.t('access.permission.view_schedules')],['create',this.t('access.permission.create_schedules')],['edit',this.t('access.permission.edit_schedules')],['delete',this.t('access.permission.delete_schedules')],['toggle',this.t('access.permission.toggle_schedules')]];
    dialog.innerHTML='<h3>'+(existing?''+this.t('access.edit_role')+'':''+this.t('access.new_role')+'')+'</h3><label>'+this.t('access.role_name')+'</label><input id="role-name" maxlength="80" value="'+esc(role.name)+'" placeholder="'+this.t('access.role_placeholder')+'"><label>'+this.t('common.description')+'</label><input id="role-description" maxlength="200" value="'+esc(role.description||'')+'" placeholder="'+this.t('access.role_description_placeholder')+'"><h4>'+this.t('access.target_modes')+'</h4><p class="muted">'+this.t('access.target_modes_help')+'</p><div class="permission-grid"><label><input id="role-allow-entity-targets" type="checkbox" '+(role.allow_entity_targets!==false?'checked':'')+'> '+this.t('access.allow_individual_actions')+'</label><label><input id="role-allow-label-targets" type="checkbox" '+(role.allow_label_targets?'checked':'')+'> '+this.t('access.allow_label_actions')+'</label></div><div id="role-label-grants" class="scope-section" '+(role.allow_label_targets?'':'hidden')+'>'+this.checkSection(this.t('access.label_grants'),'role-labels',this.checkboxOptions(this.data.labels||[],'label_id','name',role.labels))+'<p class="muted">'+this.t('access.label_grants_help')+'</p></div><div id="role-entity-scope" '+(role.allow_entity_targets===false?'hidden':'')+'><h4>'+this.t('access.entity_access')+'</h4><p class="muted">'+this.t('access.entity_access_help')+'</p><div class="scope-grid">'+this.checkSection(this.t('access.groups'),'role-groups',this.checkboxOptions(this.data.groups||[],'id','name',role.groups))+this.checkSection(this.t('access.floor_plural'),'role-floors',this.checkboxOptions([{floor_id:'__none__',name:''+this.t('access.no_floor')+''},...(this.data.floors||[])],'floor_id','name',role.floors))+this.checkSection(this.t('access.area_plural'),'role-areas',this.checkboxOptions([{area_id:'__none__',name:''+this.t('access.no_area')+''},...(this.data.areas||[])],'area_id','name',role.areas))+this.checkSection(this.t('access.entity_types'),'role-types',this.checkboxValues(this.data.types||[],role.types))+'</div></div><h4>'+this.t('access.permissions')+'</h4><div class="permission-grid">'+permissions.map(([key,label])=>'<label><input type="checkbox" data-permission="'+key+'" '+(role.permissions?.[key]?'checked':'')+'> '+label+'</label>').join('')+'</div><div class="dialog-actions"><button id="role-cancel">'+this.t('common.cancel')+'</button><button id="role-save" class="primary">'+this.t('access.save_role')+'</button></div>';
    this.bindCheckButtons(dialog);
    dialog.querySelector('#role-allow-label-targets').onchange=event=>{dialog.querySelector('#role-label-grants').hidden=!event.currentTarget.checked;};
    dialog.querySelector('#role-allow-entity-targets').onchange=event=>{dialog.querySelector('#role-entity-scope').hidden=!event.currentTarget.checked;};
    dialog.querySelector('#role-cancel').onclick=()=>dialog.close();
    dialog.querySelector('#role-save').onclick=async()=>{
      try{
        const name=dialog.querySelector('#role-name').value.trim();if(!name)throw new Error(''+this.t('access.role_name_required')+'');
        const next=JSON.parse(JSON.stringify(this.data));next.roles=next.roles||[];
        const allowEntityTargets=dialog.querySelector('#role-allow-entity-targets').checked;
        const value={id:role.id,name,description:dialog.querySelector('#role-description').value.trim(),allow_entity_targets:dialog.querySelector('#role-allow-entity-targets').checked,allow_label_targets:dialog.querySelector('#role-allow-label-targets').checked,labels:this.selectedChecks('role-labels'),groups:allowEntityTargets?this.selectedChecks('role-groups'):(role.groups||[]),floors:allowEntityTargets?this.selectedChecks('role-floors'):(role.floors||[]),areas:allowEntityTargets?this.selectedChecks('role-areas'):(role.areas||[]),types:allowEntityTargets?this.selectedChecks('role-types'):(role.types||[]),permissions:Object.fromEntries(permissions.map(([key])=>[key,!!dialog.querySelector('[data-permission="'+key+'"]').checked]))};
        const index=next.roles.findIndex(item=>item.id===role.id);if(index>=0)next.roles[index]=value;else next.roles.push(value);
        await this.saveAccess({...next,users:next.profiles||next.users});
        dialog.close();
      }catch(error){alert(this.t('access.role_save_failed',{error:error.message}));}
    };
    if(!dialog.open)dialog.showModal();
  }
  openUser(userId){
    const user=(this.data.users||[]).find(item=>item.id===userId);if(!user)return;
    const profile=(this.data.profiles||{})[userId]||{roles:[]};
    const assigned=(profile.roles||[]).map(id=>(this.data.roles||[]).find(role=>role.id===id)).filter(Boolean);
    const union=key=>[...new Set(assigned.flatMap(role=>role[key]||[]))].sort();
    const effective={groups:union('groups'),floors:union('floors'),areas:union('areas'),types:union('types')};
    const permissions=[['view',this.t('access.permission.view_schedules')],['create',this.t('access.permission.create_schedules')],['edit',this.t('access.permission.edit_schedules')],['delete',this.t('access.permission.delete_schedules')],['toggle',this.t('access.permission.toggle_schedules')]];
    const hasPermission=key=>assigned.some(role=>!!role.permissions?.[key]);
    const dialog=this.querySelector('#access-dialog');
    const roleChecks=(this.data.roles||[]).map(role=>'<label class="access-check"><input type="checkbox" value="'+esc(role.id)+'" '+((profile.roles||[]).includes(role.id)?'checked':'')+'><span>'+esc(role.name)+'</span></label>').join('')||'<span class="muted">'+this.t('access.no_roles')+'</span>';
    dialog.innerHTML='<h3>'+this.t('access.user_prefix')+''+esc(user.name)+'</h3><p class="muted">'+this.t('access.user_permissions_help')+'</p>'+this.checkSection(''+this.t('access.assigned_roles')+'','user-roles',roleChecks)+'<h4>'+this.t('access.inherited_entity_permissions')+'</h4><div class="scope-grid">'+this.checkSection(this.t('access.groups'),'user-groups',this.checkboxOptions(this.data.groups||[],'id','name',effective.groups))+this.checkSection(this.t('access.floor_plural'),'user-floors',this.checkboxOptions([{floor_id:'__none__',name:''+this.t('access.no_floor')+''},...(this.data.floors||[])],'floor_id','name',effective.floors))+this.checkSection(this.t('access.area_plural'),'user-areas',this.checkboxOptions([{area_id:'__none__',name:''+this.t('access.no_area')+''},...(this.data.areas||[])],'area_id','name',effective.areas))+this.checkSection(this.t('access.entity_types'),'user-types',this.checkboxValues(this.data.types||[],effective.types))+'</div><h4>'+this.t('access.inherited_function_permissions')+'</h4><div class="permission-grid">'+permissions.map(([key,label])=>'<label><input type="checkbox" disabled '+(hasPermission(key)?'checked':'')+'> '+label+'</label>').join('')+'</div><div class="dialog-actions"><button id="user-cancel">'+this.t('common.cancel')+'</button><button id="user-save" class="primary">'+this.t('access.save_role_assignment')+'</button></div>';
    ['user-groups','user-floors','user-areas','user-types'].forEach(id=>dialog.querySelectorAll('#'+id+' input').forEach(input=>input.disabled=true));
    dialog.querySelectorAll('[data-check-all],[data-check-none]').forEach(button=>button.disabled=true);
    dialog.querySelector('#user-cancel').onclick=()=>dialog.close();
    dialog.querySelector('#user-save').onclick=async()=>{
      try{const next=JSON.parse(JSON.stringify(this.data));next.profiles=next.profiles||{};next.profiles[userId]={roles:this.selectedChecks('user-roles')};await this.saveAccess({...next,users:next.profiles});dialog.close();}
      catch(error){alert(this.t('access.role_assignment_failed',{error:error.message}));}
    };
    if(!dialog.open)dialog.showModal();
  }
  openAttendanceDevices(){
    const dialog=this.querySelector('#attendance-dialog');
    const available=(this.data.device_trackers||[]).slice().sort((a,b)=>(a.name||a.entity_id).localeCompare(b.name||b.entity_id,'de'));
    const configured=this.data.attendance_device_trackers;
    const availableIds=new Set(available.map(item=>item.entity_id));
    const selected=new Set(configured===null||configured===undefined?available.map(item=>item.entity_id):configured.filter(id=>availableIds.has(id)));
    dialog.innerHTML='<h3>'+this.t('access.devices_for_presence')+'</h3><p class="muted">'+this.t('access.tracker_dialog_help')+'</p><label>'+this.t('access.search_devices')+'</label><input id="attendance-search" type="search" placeholder="'+this.t('access.search_placeholder')+'"><div class="group-list-heading"><b>'+this.t('access.selected_devices')+'</b><span id="attendance-count" class="group-count"></span></div><div id="attendance-devices" class="entity-checks"></div><div class="actions"><button id="attendance-all" type="button">'+this.t('access.select_filtered')+'</button><button id="attendance-none" type="button">'+this.t('access.clear_selection')+'</button></div><div class="actions"><button id="attendance-cancel">'+this.t('common.cancel')+'</button><button id="attendance-save">'+this.t('access.save_list')+'</button></div>';
    const render=()=>{
      const term=dialog.querySelector('#attendance-search').value.trim().toLocaleLowerCase(this.getLocale());
      const items=available.filter(item=>(item.name+' '+item.entity_id).toLocaleLowerCase(this.getLocale()).includes(term));
      dialog.querySelector('#attendance-count').textContent=this.t('access.selected_count',{count:selected.size});
      dialog.querySelector('#attendance-devices').innerHTML=items.map(item=>'<label class="entity-check"><input type="checkbox" data-attendance-device="'+esc(item.entity_id)+'" '+(selected.has(item.entity_id)?'checked':'')+'><span>'+esc(item.name)+'<small>'+esc(item.entity_id)+'</small></span></label>').join('')||'<p class="muted">'+this.t('access.no_matching_trackers')+'</p>';
      dialog.querySelectorAll('[data-attendance-device]').forEach(control=>control.onchange=()=>{if(control.checked)selected.add(control.dataset.attendanceDevice);else selected.delete(control.dataset.attendanceDevice);dialog.querySelector('#attendance-count').textContent=this.t('access.selected_count',{count:selected.size});});
      dialog.querySelector('#attendance-all').disabled=!items.length;
    };
    dialog.querySelector('#attendance-search').oninput=render;
    dialog.querySelector('#attendance-all').onclick=()=>{const term=dialog.querySelector('#attendance-search').value.trim().toLocaleLowerCase(this.getLocale());available.filter(item=>(item.name+' '+item.entity_id).toLocaleLowerCase(this.getLocale()).includes(term)).forEach(item=>selected.add(item.entity_id));render();};
    dialog.querySelector('#attendance-none').onclick=()=>{selected.clear();render();};
    dialog.querySelector('#attendance-cancel').onclick=()=>dialog.close();
    dialog.querySelector('#attendance-save').onclick=async()=>{try{await this.saveAccess({...this.data,attendance_device_trackers:[...selected]});dialog.close();}catch(error){alert(this.t('access.tracker_save_failed',{error:error.message}));}};
    render();if(!dialog.open)dialog.showModal();
  }
  openGroup(groupId){
    const existing=(this.data.groups||[]).find(item=>item.id===groupId);
    const group=existing||{id:uid(),name:'',description:''};
    const dialog=this.querySelector('#group-dialog');
    const selected=new Set(Object.entries(this.data.entity_groups||{}).filter(([,ids])=>ids.includes(group.id)).map(([entity])=>entity));
     dialog.innerHTML='<h3>'+(existing?''+this.t('access.edit_group')+'':''+this.t('access.new_group')+'')+'</h3><label>'+this.t('access.group_name')+'</label><input id="group-name" maxlength="80" value="'+esc(group.name)+'"><label>'+this.t('common.description')+'</label><input id="group-description" maxlength="200" value="'+esc(group.description||'')+'"><div class="group-filters"><div><label>'+this.t('access.label')+'</label><select id="group-label"><option value="*">'+this.t('filter.all_labels')+'</option><option value="__none__">'+this.t('filter.no_label')+'</option>'+(this.data.labels||[]).map(item=>'<option value="'+esc(item.label_id)+'">'+esc(item.name)+'</option>').join('')+'</select></div><div><label>'+this.t('access.floor')+'</label><select id="group-floor"><option value="*">'+this.t('access.all_floors')+'</option><option value="__none__">'+this.t('access.no_floor')+'</option>'+this.multiOptions(this.data.floors||[],'floor_id','name',[])+'</select></div><div><label>'+this.t('access.area')+'</label><select id="group-area"><option value="*">'+this.t('access.all_areas')+'</option><option value="__none__">'+this.t('access.no_area')+'</option>'+this.multiOptions(this.data.areas||[],'area_id','name',[])+'</select></div><div><label>'+this.t('access.type')+'</label><select id="group-type"><option value="*">'+this.t('access.all_types')+'</option>'+(this.data.types||[]).map(type=>'<option value="'+esc(type)+'">'+esc(type)+'</option>').join('')+'</select></div></div><section class="group-selected-section"><div class="group-list-heading"><b>'+this.t('access.already_in_group')+'</b><span id="group-selected-count" class="group-count">0 Entitäten</span></div><p class="muted">'+this.t('access.group_members_help')+'</p><div id="group-selected" class="group-selected-list"></div><div class="actions"><button id="group-clear-selected" type="button">'+this.t('access.remove_all_assignments')+'</button></div></section><section class="group-available-section"><div class="group-list-heading"><b>'+this.t('access.add_more_entities')+'</b><span id="group-available-count" class="group-count"></span></div><label>'+this.t('access.search_entities')+'</label><input id="group-search" type="search" placeholder="'+this.t('access.search_placeholder')+'"><div id="group-entities" class="entity-checks"></div><div class="actions"><button id="group-add-visible" type="button">'+this.t('access.add_all_filtered')+'</button></div></section><div class="actions"><button id="group-cancel">'+this.t('common.cancel')+'</button><button id="group-save">'+this.t('access.save_group')+'</button></div>';
    const entityById=new Map((this.data.entities||[]).map(item=>[item.entity_id,item]));
    const renderEntities=()=>{
      const floor=dialog.querySelector('#group-floor').value,area=dialog.querySelector('#group-area').value,type=dialog.querySelector('#group-type').value,label=dialog.querySelector('#group-label').value,term=dialog.querySelector('#group-search').value.trim().toLocaleLowerCase(this.getLocale());
      const selectedItems=[...selected].map(id=>entityById.get(id)||{entity_id:id,name:id,domain:id.split('.')[0],area_id:null,floor_id:null}).sort((a,b)=>(a.name||a.entity_id).localeCompare(b.name||b.entity_id,'de'));
      dialog.querySelector('#group-selected-count').textContent=this.t('access.entity_count',{count:selectedItems.length});
      dialog.querySelector('#group-selected').innerHTML=selectedItems.map(item=>'<div class="group-selected-item"><span class="group-entity-info"><b>'+esc(item.name)+'</b><small>'+esc(item.entity_id)+' · '+esc(item.domain)+'</small></span><button type="button" class="group-remove-entity" data-remove-entity="'+esc(item.entity_id)+'" aria-label="'+this.t('access.remove_group')+'">'+this.t('common.remove')+'</button></div>').join('')||'<p class="muted group-empty">'+this.t('access.no_entities_assigned')+'</p>';
      dialog.querySelectorAll('[data-remove-entity]').forEach(button=>button.onclick=()=>{selected.delete(button.dataset.removeEntity);renderEntities();});
      const items=(this.data.entities||[]).filter(item=>!selected.has(item.entity_id)&&(floor==='*'||(floor==='__none__'?!item.floor_id:item.floor_id===floor))&&(area==='*'||(area==='__none__'?!item.area_id:item.area_id===area))&&(type==='*'||item.domain===type)&&(label==='*'||(label==='__none__'?!item.labels?.length:(item.labels||[]).includes(label)))&&(!term||(item.name+' '+item.entity_id).toLocaleLowerCase(this.getLocale()).includes(term)));
      dialog.querySelector('#group-available-count').textContent=this.t('access.available_count',{count:items.length});
      dialog.querySelector('#group-entities').innerHTML=items.map(item=>'<label class="entity-check"><input type="checkbox" data-add-entity="'+esc(item.entity_id)+'"><span>'+esc(item.name)+'<small>'+esc(item.entity_id)+' · '+esc(item.domain)+'</small></span></label>').join('')||'<p class="muted">'+this.t('access.no_more_matching_entities')+'</p>';
      dialog.querySelectorAll('[data-add-entity]').forEach(control=>control.onchange=()=>{if(control.checked){selected.add(control.dataset.addEntity);renderEntities();}});
      dialog.querySelector('#group-add-visible').disabled=!items.length;
      dialog.querySelector('#group-add-visible').textContent=items.length?this.t('access.add_filtered_count',{count:items.length}):''+this.t('access.no_matches_to_add')+'';
      dialog.querySelector('#group-clear-selected').disabled=!selected.size;
    };
    ['group-floor','group-area','group-type','group-label','group-search'].forEach(id=>dialog.querySelector('#'+id).addEventListener(id==='group-search'?'input':'change',renderEntities));
    dialog.querySelector('#group-add-visible').onclick=()=>{
      const floor=dialog.querySelector('#group-floor').value,area=dialog.querySelector('#group-area').value,type=dialog.querySelector('#group-type').value,label=dialog.querySelector('#group-label').value,term=dialog.querySelector('#group-search').value.trim().toLocaleLowerCase(this.getLocale());
      (this.data.entities||[]).filter(item=>!selected.has(item.entity_id)&&(floor==='*'||(floor==='__none__'?!item.floor_id:item.floor_id===floor))&&(area==='*'||(area==='__none__'?!item.area_id:item.area_id===area))&&(type==='*'||item.domain===type)&&(label==='*'||(label==='__none__'?!item.labels?.length:(item.labels||[]).includes(label)))&&(!term||(item.name+' '+item.entity_id).toLocaleLowerCase(this.getLocale()).includes(term))).forEach(item=>selected.add(item.entity_id));
      renderEntities();
    };
    dialog.querySelector('#group-clear-selected').onclick=()=>{if(!selected.size)return;if(!confirm(''+this.t('access.confirm_remove_all_entities')+''))return;selected.clear();renderEntities();};
    renderEntities();
    ['group-floor','group-area','group-type','group-search'].forEach(id=>this.querySelector('#'+id).addEventListener(id==='group-search'?'input':'change',renderEntities));
    renderEntities();
    dialog.querySelector('#group-cancel').onclick=()=>dialog.close();
    dialog.querySelector('#group-save').onclick=async()=>{
      try{
        const name=dialog.querySelector('#group-name').value.trim();if(!name)throw new Error('Bitte einen '+this.t('access.group_name')+'n eingeben.');
        const next=JSON.parse(JSON.stringify(this.data));
        const idx=next.groups.findIndex(item=>item.id===group.id);
        const value={id:group.id,name,description:dialog.querySelector('#group-description').value.trim()};
        if(idx>=0)next.groups[idx]=value;else next.groups.push(value);
        Object.keys(next.entity_groups).forEach(entity=>{next.entity_groups[entity]=next.entity_groups[entity].filter(id=>id!==group.id);if(!next.entity_groups[entity].length)delete next.entity_groups[entity];});
        selected.forEach(entity=>{next.entity_groups[entity]=[...new Set([...(next.entity_groups[entity]||[]),group.id])];});
        await this.ws({type:'zeitplan/access_save',access_control:{groups:next.groups,entity_groups:next.entity_groups,users:next.profiles||{},roles:next.roles||[],attendance_device_trackers:next.attendance_device_trackers??null}});
        dialog.close();await this.refresh();
      }catch(error){alert(''+this.t('access.group_save_failed')+''+error.message);}
    };
    if(!dialog.open)dialog.showModal();
  }
}

class ZeitplanRolesCard extends ZeitplanAccessCard {
  static getConfigElement() { return document.createElement('zeitplan-card-editor'); }
  static getStubConfig() { return {title:'Zeitplan – Verwaltung – Rollen und Benutzer'}; }
  setConfig(config) { super.setConfig({...config,title:config?.title||'Zeitplan – Verwaltung – Rollen und Benutzer'}); }
}
if(!customElements.get('zeitplan-roles-card'))customElements.define('zeitplan-roles-card',ZeitplanRolesCard);
class ZeitplanGroupsCard extends ZeitplanAccessCard {
  static getConfigElement() { return document.createElement('zeitplan-card-editor'); }
  static getStubConfig() { return {title:'Zeitplan – Verwaltung – Gruppen'}; }
  setConfig(config) { super.setConfig({...config,title:config?.title||'Zeitplan – Verwaltung – Gruppen'}); }
  render(){ this.renderGroups(); }
}
if(!customElements.get('zeitplan-groups-card'))customElements.define('zeitplan-groups-card',ZeitplanGroupsCard);

class ZeitplanSeasonCard extends ZeitplanCard {
  static getConfigElement() { return document.createElement('zeitplan-card-editor'); }
  static getStubConfig() { return {title:'Zeitplan – Verwaltung – Saisonale Tage'}; }
  setConfig(config) { super.setConfig({...config,title:config?.title||'Zeitplan – Verwaltung – Saisonale Tage'}); }
  async refresh() {
    try {
      this.data=await this.ws({type:"zeitplan/list"});
      if(this.querySelector('dialog[open]')) { this._pendingRender=true; return; }
      this._pendingRender=false;
      this.render();
    } catch(e) {
      this.innerHTML='<ha-card><div style="padding:16px">'+this.t('season.unavailable')+' '+esc(e.message)+'</div></ha-card>';
    }
  }
  render() {
    const settings=this.data?.season_settings||{christian_enabled:true,islamic_enabled:false,german_enabled:false,islamic_convention:"umm_al_qura",islamic_offset:0};
    const preview=this.data?.season_preview||[];
    const allDays=this.data?.season_days||[];
    const days=allDays.filter(item=>item.calendar==='custom'||(item.calendar==='christian'&&settings.christian_enabled)||(item.calendar==='islamic'&&settings.islamic_enabled)||(item.calendar==='german'&&settings.german_enabled));
    const isAdmin=!!this.data?.access_profile?.admin;
    const conventionOptions=[["umm_al_qura","Umm al-Qura"],["diyanet","Diyanet (Näherung)"],["tabular","Islamisch-tabellarisch"]];
    this.innerHTML='<ha-card header="'+this.t('season.days')+'"><div class="season-card-body"><p class="muted-note">'+this.t('season.calendar_description')+'</p><section class="season-settings"><label><input id="christian-enabled" type="checkbox" '+(settings.christian_enabled?'checked':'')+'> '+this.t('season.calendar.christian')+'</label><label><input id="islamic-enabled" type="checkbox" '+(settings.islamic_enabled?'checked':'')+'> '+this.t('season.calendar.islamic')+'</label><label><input id="german-enabled" type="checkbox" '+(settings.german_enabled?'checked':'')+'> '+this.t('season.calendar.german')+'</label><div id="islamic-options" '+(!settings.islamic_enabled?'hidden':'')+'><label>'+this.t('season.islamic_calculation')+'</label><select id="islamic-convention">'+conventionOptions.map(([v,n])=>'<option value="'+v+'" '+(settings.islamic_convention===v?'selected':'')+'>'+n+'</option>').join('')+'</select><label>'+this.t('season.day_correction')+'</label><select id="islamic-offset">'+[-2,-1,0,1,2].map(n=>'<option value="'+n+'" '+(settings.islamic_offset===n?'selected':'')+'>'+((n>0?'+':'')+n)+' '+this.t('season.days_unit')+'</option>').join('')+'</select><p class="muted-note">'+this.t('season.diyanet_note')+'</p></div><button id="save-season-settings" type="button" '+(isAdmin?'':'disabled')+'>'+this.t('season.save_settings')+'</button></section><div class="season-card-toolbar"><b>'+this.t('season.days')+'</b><span><button id="season-reload" type="button">↻ '+this.t('toolbar.refresh')+'</button><button id="manage-season-days" type="button" '+(isAdmin?'':'disabled')+'>'+this.t('season.manage_days')+'</button></span></div><div class="season-preview">'+(preview.length?preview.slice(0,30).map(x=>'<div class="season-preview-row"><span>'+esc(x.name)+'</span><b>'+new Date(x.date+'T12:00:00').toLocaleDateString(this.getLocale())+'</b></div>').join(''):'<p class="muted-note">'+this.t('season.no_upcoming_days')+'</p>')+'</div><p class="muted-note">'+this.t('season.summary',{total:days.length,christian:days.filter(x=>x.calendar==='christian').length,islamic:days.filter(x=>x.calendar==='islamic').length,german:days.filter(x=>x.calendar==='german').length})+'</p></div><dialog id="dialog" class="dialog"></dialog><style>:host{display:block;color:var(--zp-text-primary)}.season-card-body{padding:14px}.season-settings{padding:12px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background-secondary)}.season-settings label{display:flex;align-items:center;gap:8px;margin:9px 0;font-size:13px}.season-settings input[type=checkbox]{width:18px;height:18px;accent-color:var(--zp-primary-color)}.season-settings select{width:100%;box-sizing:border-box;padding:9px;border:1px solid var(--zp-border-color);border-radius:9px;background:var(--zp-card-background);color:var(--zp-text-primary)}.season-settings button,.season-card-toolbar button{border:0;border-radius:18px;padding:9px 13px;background:var(--zp-primary-color);color:var(--zp-text-on-primary);cursor:pointer;margin-top:8px}.season-card-toolbar{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:16px;padding:8px 0;border-bottom:1px solid var(--zp-border-color)}.season-card-toolbar>span{display:flex;gap:7px;flex-wrap:wrap}.season-preview-row,.season-day-row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:9px 2px;border-bottom:1px solid var(--zp-border-color)}.season-day-row small{display:block;color:var(--zp-text-secondary);font-size:11px}.season-day-row button{margin-left:5px}.muted-note{color:var(--zp-text-secondary);font-size:12px;line-height:1.45}.dialog{box-sizing:border-box;width:min(760px,calc(100vw - 20px));max-height:92vh;margin:auto;padding:18px;border:1px solid var(--zp-border-color);border-radius:18px;background:var(--zp-card-background);color:var(--zp-text-primary);overflow:auto}.dialog::backdrop{background:var(--ha-bottom-sheet-scrim-color,var(--mdc-dialog-scrim-color,rgba(0,0,0,.48)))}.dialog label{display:block;margin:9px 0 4px;font-size:12px;color:var(--zp-text-secondary)}.dialog input,.dialog select{box-sizing:border-box;width:100%;padding:8px;border:1px solid var(--zp-border-color);border-radius:8px;background:var(--zp-card-background);color:var(--zp-text-primary)}.dialog button{border:0;border-radius:18px;padding:8px 12px;background:var(--zp-card-background-secondary);color:var(--zp-text-primary);cursor:pointer}.editor-title{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.editor-title h3{margin:0}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.season-day-list{max-height:260px;overflow:auto}.season-day-row{align-items:center}.season-day-row span:first-child{min-width:0}.season-day-row button{font-size:11px}.season-day-row button[data-season-delete]{color:var(--zp-error-color)}#sd-fields{margin-top:8px}@media(max-width:520px){.grid{grid-template-columns:1fr}.season-day-row{align-items:flex-start;flex-direction:column}.season-day-row span:last-child{display:flex;gap:6px}.season-card-toolbar{align-items:flex-start;flex-direction:column}.season-card-toolbar>span{width:100%}.season-card-toolbar>span button{flex:1}}</style><style>'+CARD_DESIGN_SYSTEM+'</style></ha-card>';
    this.querySelector('#islamic-enabled').onchange=ev=>{this.querySelector('#islamic-options').hidden=!ev.target.checked;};
    this.querySelector('#save-season-settings').onclick=async()=>{
      try{
        const next={christian_enabled:this.querySelector('#christian-enabled').checked,islamic_enabled:this.querySelector('#islamic-enabled').checked,german_enabled:this.querySelector('#german-enabled').checked,islamic_convention:this.querySelector('#islamic-convention').value,islamic_offset:Number(this.querySelector('#islamic-offset').value)};
        await this.ws({type:'zeitplan/season_settings_save',settings:next});await this.refresh();
      }catch(e){alert(this.t('error.save_failed',{error:e.message}));}
    };
    this.querySelector('#season-reload').onclick=()=>this.refresh();
    this.querySelector('#manage-season-days').onclick=()=>this.openSeasonDays();
    this.querySelector('#dialog').addEventListener('close',()=>{this.querySelector('#dialog').classList.remove('zp-home-editor');if(this._pendingRender){this._pendingRender=false;this.render();}});
  }
}
if(!customElements.get('zeitplan-season-card'))customElements.define('zeitplan-season-card',ZeitplanSeasonCard);

class ZeitplanCalendarCard extends ZeitplanCard { static getConfigElement() { return document.createElement('zeitplan-card-editor'); } static getStubConfig() { return {title:'Zeitplan – Kalender',grid_options:{columns:'full'}}; } setConfig(config) { super.setConfig({...config,title:config?.title||'Zeitplan – Kalender',card_view:'calendar'}); } }

class ZeitplanEntitiesCard extends ZeitplanCard {
  static getConfigElement() { return document.createElement('zeitplan-card-editor'); }
  static getStubConfig() { return {title:'Zeitplan – Übersicht – Verwendete Entitäten'}; }
  setConfig(config) { super.setConfig({...config,title:config?.title||'Zeitplan – Übersicht – Verwendete Entitäten',card_view:'entities'}); }
  async refresh() {
    try { this.data=await this.ws({type:'zeitplan/list'}); this.automations=[]; if(this.data?.access_profile?.admin||this.data?.access_profile?.permissions?.view){try{this.automations=await this.ws({type:'zeitplan/automation/list'});}catch(error){this.automations=[];}} if(this.querySelector('dialog[open]')){this._pendingRender=true;return;} this._pendingRender=false;this.render(); }
    catch(error){if(this.querySelector('dialog[open]')){this._pendingRender=true;return;}this.innerHTML='<ha-card><div style="padding:16px">'+this.t('error.integration_unavailable')+' '+esc(error.message)+'</div></ha-card>';}
  }
  render() {
    this.captureDisclosureState();
    if(this.data?.access_configured===false) {
      this.innerHTML='<ha-card header="'+esc(this.config.title||this.t('entities.title'))+'"><div style="padding:16px">'+this.t('access.profile_not_configured')+'</div></ha-card>';
      return;
    }
    const schedules=this.data?.schedules||[];
    const profile=this.data?.access_profile||{},permissions=profile.permissions||{};
    const entityFilter=this._usedEntityFilter||'*',statusFilter=this._usedStatusFilter||'*',typeFilter=this._usedTypeFilter||'*',areaFilter=this._usedAreaFilter||'*',floorFilter=this._usedFloorFilter||'*',groupFilter=this._usedGroupFilter||'*',labelFilter=this._usedLabelFilter||'*',locked=!this._filterChangesAllowed,disabled=locked?' disabled':'';
    this._accessPermissions={canCreate:!!(profile.admin||permissions.create),canEdit:!!(profile.admin||permissions.edit),canDelete:!!(profile.admin||permissions.delete),canToggle:!!(profile.admin||permissions.toggle)};
    const groups=new Map(),automationTargets=new Map(),automationTriggers=new Map();
    const effectiveEntityLabels=this.data?.entity_labels||{};
    const labelNames=new Map((this.data?.labels||[]).map(item=>[item.label_id,item.name]));
    const labelExceptionForEntity=(target,entityId)=>{
      const override=(target.entity_overrides||{})[entityId];
      if(override?.mode==='skip'||(target.excluded_entity_ids||[]).includes(entityId))return {mode:'skip'};
      return override?.mode==='custom'?override:null;
    };
    const labelExceptionHtml=(target,entityId)=>{
      const assignedLabels=effectiveEntityLabels[entityId]||[];
      if(!target?.label_id||!assignedLabels.includes(target.label_id))return '';
      const exception=labelExceptionForEntity(target,entityId);
      if(!exception)return '';
      if(exception.mode==='skip')return '<div class="used-label-exception"><b>'+this.t('entities.exception')+'</b><span>'+this.t('entities.not_switched')+'</span></div>';
      return '<div class="used-label-exception"><b>'+this.t('entities.individual_action')+'</b>'+this.targetValueHtml({entity_id:entityId,service:exception.service||'',service_data:exception.service_data||{},value_label:exception.value_label||exception.service||'Aktion'})+'</div>';
    };
    const addScheduleForEntity=(entityId,schedule)=>{
      if(!entityId)return;
      if(!groups.has(entityId))groups.set(entityId,[]);
      if(!groups.get(entityId).some(item=>item.id===schedule.id))groups.get(entityId).push(schedule);
    };
    schedules.forEach(schedule=>(schedule.targets||[]).forEach(target=>{
      if(target.entity_id)addScheduleForEntity(target.entity_id,schedule);
      if(target.label_id){
        Object.entries(effectiveEntityLabels).forEach(([entityId,assignedLabels])=>{
          if((assignedLabels||[]).includes(target.label_id))addScheduleForEntity(entityId,schedule);
        });
      }
    }));
    const addAutomationUsage=(map,entityId,automation)=>{if(!entityId)return;if(!map.has(entityId))map.set(entityId,[]);if(!map.get(entityId).some(item=>item.id===automation.id))map.get(entityId).push(automation);};
    (this.automations||[]).forEach(automation=>{
      (automation.actions||[]).forEach(action=>{const target=action.config?.target||{};const legacyEntityId=action.config?.entity_id;if(target.entity_id)addAutomationUsage(automationTargets,target.entity_id,automation);else if(legacyEntityId)addAutomationUsage(automationTargets,legacyEntityId,automation);if(target.label_id)Object.entries(effectiveEntityLabels).forEach(([entityId,assigned])=>{if((assigned||[]).includes(target.label_id))addAutomationUsage(automationTargets,entityId,automation);});});
      (automation.triggers||[]).forEach(trigger=>{const c=trigger.config||{};[c.entity_id,...(c.entity_ids||[]),c.zone_entity_id,...(c.zone_entity_ids||[])].filter(id=>typeof id==='string'&&id.includes('.')).forEach(id=>addAutomationUsage(automationTriggers,id,automation));});
    });
    const labelScheduleHint=(schedule,entityId)=>{
      const domain=entityId.split('.')[0];
      const hints=(schedule.targets||[]).filter(target=>target.label_id&&(effectiveEntityLabels[entityId]||[]).includes(target.label_id)).map(target=>{
        const action=(target.label_actions||{})[domain];
        const actionText=!action?'Aktion über Label':(action.action==='none'?'Keine Aktion':(action.value_label||action.service||'Aktion konfiguriert'));
        return '<div class="used-label-schedule-hint"><span class="used-label-schedule-icon" aria-hidden="true">🏷</span><span><b>Label-Zeitplan: '+esc(labelNames.get(target.label_id)||target.label_id)+'</b><small>'+esc(actionText)+' · über Label</small></span></div>'+labelExceptionHtml(target,entityId);
      }).join('');
      return hints;
    };
    const targetValueHtml=(target)=>{
      const entityId=target.entity_id||'',domain=entityId.split('.')[0],service=target.service||'',data=target.service_data||{};
      const value=(key)=>data[key]!==undefined&&data[key]!==null?data[key]:null;
      let label=target.value_label||service,kind='neutral',icon='◆';
      if(['light','switch','input_boolean'].includes(domain)||service.endsWith('.turn_on')||service.endsWith('.turn_off')){
        if(service.endsWith('.turn_on')){label=this.t('entity.on');kind='on';icon=domain==='light'?'☀':'●';}
        else if(service.endsWith('.turn_off')){label=this.t('entity.off');kind='off';icon='○';}
      }
      if(domain==='light'&&value('brightness_pct')!==null){label='EIN · Helligkeit '+value('brightness_pct')+' %';kind='light';icon='☀';}
      if(domain==='climate'){
        if(service==='climate.set_temperature'&&value('temperature')!==null){label='Solltemperatur '+value('temperature')+' °C';kind='climate';icon='♨';}
        else if(service==='climate.set_hvac_mode'&&value('hvac_mode')!==null){label='Betriebsart: '+value('hvac_mode');kind='climate';icon='♨';}
        else if(service==='climate.turn_off'){label=this.t('entity.off');kind='off';icon='○';}
      }
      if(domain==='cover'){
        if(service==='cover.open_cover'){label=this.t('entity.open');kind='cover';icon='↥';}
        else if(service==='cover.close_cover'){label=this.t('entity.close');kind='off';icon='↧';}
        else if(service==='cover.stop_cover'){label=this.t('entity.stop');kind='neutral';icon='Ⅱ';}
        else if(service==='cover.set_cover_position'&&value('position')!==null){label='Position '+value('position')+' %';kind='cover';icon='↕';}
      }
      if(domain==='fan'){
        if(service==='fan.turn_on'){label=this.t('entity.on');kind='on';icon='◉';}
        else if(service==='fan.turn_off'){label=this.t('entity.off');kind='off';icon='○';}
        else if(service==='fan.set_percentage'&&value('percentage')!==null){label='Drehzahl '+value('percentage')+' %';kind='fan';icon='◉';}
        else if(service==='fan.set_preset_mode'&&value('preset_mode')!==null){label='Modus: '+value('preset_mode');kind='fan';icon='◉';}
      }
      if(domain==='media_player'){
        if(service==='media_player.turn_on'){label=this.t('entity.on');kind='on';icon='▶';}
        else if(service==='media_player.turn_off'){label=this.t('entity.off');kind='off';icon='○';}
        else if(service==='media_player.media_play_pause'){label=this.t('entity.play_pause');kind='media';icon='Ⅱ';}
        else if(service==='media_player.volume_set'&&value('volume_level')!==null){label='Lautstärke '+Math.round(Number(value('volume_level'))*100)+' %';kind='media';icon='♪';}
      }
      if(domain==='lock'){
        if(service==='lock.lock'){label=this.t('entity.locked');kind='on';icon='🔒';}
        else if(service==='lock.unlock'){label=this.t('entity.unlocked');kind='off';icon='🔓';}
      }
      if(['number','input_number'].includes(domain)&&value('value')!==null){label='Sollwert '+value('value');kind='numeric';icon='↗';}
      if(['select','input_select'].includes(domain)&&value('option')!==null){label='Auswahl: '+value('option');kind='select';icon='◆';}
      if(domain==='input_text'&&value('value')!==null){label='Text: '+value('value');kind='select';icon='✎';}
      if(domain==='scene'||domain==='script'||domain==='button'){kind='select';icon='◆';}
      const hvacMode=String(value('hvac_mode')||'').toLowerCase().replace(/[^a-z0-9_-]/g,'');const stateClasses=' domain-'+domain+' target-'+kind+(hvacMode?' hvac-'+hvacMode:'');return '<div class="used-target-value '+kind+stateClasses+'"><span class="used-target-icon" aria-hidden="true">'+icon+'</span><span class="used-target-copy"><small>'+esc(this.stateName(entityId))+'</small><b>'+esc(label)+'</b></span></div>';
    };
    const groupOptions=(this.data?.groups||[]).length>1?'<label>'+this.t('filter.group')+' <select id="used-group"'+disabled+'><option value="*">'+this.t('filter.all_groups')+'</option>'+(this.data.groups||[]).map(item=>'<option value="'+esc(item.id)+'" '+(item.id===groupFilter?'selected':'')+'>'+esc(item.name)+'</option>').join('')+'</select></label>':'';
    const usedEntities=[...new Set([...groups.keys(),...automationTargets.keys(),...automationTriggers.keys()])].sort((a,b)=>this.stateName(a).localeCompare(this.stateName(b),'de'));
    const usedLabelOptions=(this.data?.labels||[]).length?'<label>'+this.t('filter.label')+' <select id="used-label"'+disabled+'><option value="*">'+this.t('filter.all_labels')+'</option><option value="__none__" '+(labelFilter==='__none__'?'selected':'')+'>'+this.t('filter.no_label')+'</option>'+(this.data.labels||[]).map(item=>'<option value="'+esc(item.label_id)+'" '+(labelFilter===item.label_id?'selected':'')+'>'+esc(item.name)+'</option>').join('')+'</select></label>':'';const usedFilters='<details class="filter-disclosure"><summary>'+this.t('filter.title')+'</summary><div class="filters"><label>'+this.t('filter.entity')+' <select id="used-entity"'+disabled+'><option value="*">'+this.t('filter.all_entities')+'</option>'+usedEntities.map(id=>'<option value="'+esc(id)+'" '+(id===entityFilter?'selected':'')+'>'+esc(this.stateName(id))+'</option>').join('')+'</select></label><label>'+this.t('filter.status')+' <select id="used-status"'+disabled+'><option value="*">'+this.t('filter.all')+'</option><option value="active" '+(statusFilter==='active'?'selected':'')+'>'+this.t('status.active')+'</option><option value="inactive" '+(statusFilter==='inactive'?'selected':'')+'>'+this.t('entities.status_disabled')+'</option></select></label><label>'+this.t('filter.type')+' <select id="used-type"'+disabled+'><option value="*">'+this.t('filter.all_types')+'</option>'+[...new Set(usedEntities.map(id=>id.split('.')[0]))].sort().map(v=>'<option value="'+esc(v)+'" '+(v===typeFilter?'selected':'')+'>'+this.domainLabel(v)+'</option>').join('')+'</select></label><label>'+this.t('filter.area')+' <select id="used-area"'+disabled+'><option value="*">'+this.t('filter.all_areas')+'</option><option value="__none__" '+(areaFilter==='__none__'?'selected':'')+'>'+this.t('filter.no_area')+'</option>'+(this.data?.areas||[]).map(item=>'<option value="'+esc(item.area_id)+'" '+(item.area_id===areaFilter?'selected':'')+'>'+esc(item.name)+'</option>').join('')+'</select></label><label>'+this.t('filter.floor')+' <select id="used-floor"'+disabled+'><option value="*">'+this.t('filter.all_floors')+'</option><option value="__none__" '+(floorFilter==='__none__'?'selected':'')+'>'+this.t('filter.no_floor')+'</option>'+(this.data?.floors||[]).map(item=>'<option value="'+esc(item.floor_id)+'" '+(item.floor_id===floorFilter?'selected':'')+'>'+esc(item.name)+'</option>').join('')+'</select></label>'+groupOptions+usedLabelOptions+'</div></details>';
    const rows=usedEntities.filter(entityId=>{const domain=entityId.split('.')[0],area=(this.data?.entity_areas||{})[entityId]||'__none__',floor=(this.data?.entity_floors||{})[entityId]||'__none__',assigned=(this.data?.entity_groups||{})[entityId]||[];const labels=(this.data?.entity_labels||{})[entityId]||[];return (entityFilter==='*'||entityId===entityFilter)&&(typeFilter==='*'||domain===typeFilter)&&(areaFilter==='*'||area===areaFilter)&&(floorFilter==='*'||floor===floorFilter)&&(groupFilter==='*'||assigned.includes(groupFilter))&&(labelFilter==='*'||(labelFilter==='__none__'?!labels.length:labels.includes(labelFilter)));}).map(entityId=>{
      const items=(groups.get(entityId)||[]).filter(x=>statusFilter==='*'||(statusFilter==='active'?x.enabled:!x.enabled)),targets=(automationTargets.get(entityId)||[]).filter(x=>statusFilter==='*'||(statusFilter==='active'?x.enabled:!x.enabled)),triggers=(automationTriggers.get(entityId)||[]).filter(x=>statusFilter==='*'||(statusFilter==='active'?x.enabled:!x.enabled));
      if(!items.length&&!targets.length&&!triggers.length)return '';
      const ordered=this.sortSchedules(items);
      const scheduleCards=ordered.map(schedule=>{const badges=this.conditionBadges(schedule);const icons=badges?'<span class="used-series-condition-icons">'+badges+'</span>':'';const labelHint=labelScheduleHint(schedule,entityId);return '<details class="used-entity-series" data-disclosure-key="used-series:'+esc(entityId)+':'+esc(schedule.id)+'"><summary><span class="used-series-title"><b>'+esc(schedule.name)+'</b><small>'+(schedule.enabled?'● '+this.t('detail.active'):'○ '+this.t('detail.inactive'))+'</small></span>'+icons+'<span class="used-series-chevron" aria-hidden="true">⌄</span></summary><div class="used-series-content">'+labelHint+this.scheduleHtml(schedule,entityId,true,true)+'</div></details>';}).join('');
      const automationDetailHtml=(automation)=>{
        const triggerCards=(automation.triggers||[]).map(trigger=>{
          const c=trigger.config||{},type=trigger.type||'';
          const ids=[...new Set([...(c.entity_ids||[]),c.entity_id].filter(id=>typeof id==='string'&&id.includes('.')))];
          const weekdayNames=this.weekdayShortLabels();
          const weekdayHtml=Array.isArray(c.weekdays)?'<div class="used-event-weekdays">'+weekdayNames.map((day,index)=>'<span class="'+(c.weekdays.includes(index)?'active':'')+'">'+esc(day)+'</span>').join('')+'</div>':'';
          const entityChip=id=>'<span class="used-event-entity-chip"><span class="used-event-entity-icon">'+(id.startsWith('person.')?'👤':id.startsWith('device_tracker.')?'📱':'◉')+'</span><span>'+esc(this.stateName(id))+'</span></span>';
          if(type==='presence'){
            const events={arrival:['Ankunft','⌂'],departure:['Abfahrt','↗'],any_arrival:['Jede Ankunft','⌂'],any_departure:['Jede Abfahrt','↗'],first_arrival:['Erste Person kommt nach Hause','①'],last_departure:['Letzte Person geht','②'],enter_zone:['Zone betreten','⊕'],leave_zone:['Zone verlassen','⊖'],zone_change:['Zonenwechsel','⇄']};
            const event=events[c.event]||[c.event||'Anwesenheitsereignis','⌖'];
            const zones=[...(c.zone_entity_ids||[]),c.zone_entity_id].filter((id,index,all)=>id&&all.indexOf(id)===index);
            const zoneRows=zones.length?'<div class="used-event-subrow"><small>Betroffene Zonen</small><div class="used-event-chip-list">'+zones.map(id=>'<span class="used-event-zone-chip">⌖ '+esc(this.stateName(id))+'</span>').join('')+'</div></div>':'';
            const perEntityZones=c.event==='zone_change'?Object.entries(c.entity_zones||{}).map(([id,z])=>'<div class="used-event-zone-mapping"><b>'+esc(this.stateName(id))+'</b><span>Ankunft: '+esc(z.arrival_zone_entity_id?this.stateName(z.arrival_zone_entity_id):'beliebige Zone')+'</span><span>Abfahrt: '+esc(z.leave_zone_entity_id?this.stateName(z.leave_zone_entity_id):'beliebige Zone')+'</span></div>').join(''):'';
            return '<article class="used-event-trigger-card presence"><div class="used-event-trigger-heading"><span class="used-event-trigger-icon">'+event[1]+'</span><span><small>ANWESENHEITSEREIGNIS</small><b>'+esc(event[0])+'</b></span></div><div class="used-event-chip-list">'+ids.map(entityChip).join('')+'</div>'+zoneRows+(perEntityZones?'<div class="used-event-subrow"><small>Zonen je Person</small>'+perEntityZones+'</div>':'')+weekdayHtml+'</article>';
          }
          const entityRows=ids.map(id=>{
            const raw=Object.entries(c.entity_configs||{}).find(([entityId])=>entityId===id)?.[1]??c;
            const rules=(Array.isArray(raw)?raw:[raw]).filter(Boolean).map(rule=>{
              const attribute=rule.attribute?' · Attribut: '+rule.attribute:'';
              const descriptions=[];
              if(rule.type==='numeric_state'||type==='numeric_state')descriptions.push(rule.above!==undefined?'Wert über '+rule.above:rule.below!==undefined?'Wert unter '+rule.below:rule.equal!==undefined?'Wert gleich '+rule.equal:'Numerische Änderung');
              else if(rule.changed)descriptions.push('Jede Zustandsänderung');
              else if(rule.from!==undefined&&rule.to!==undefined)descriptions.push(rule.from+' → '+rule.to);
              else if(rule.to!==undefined)descriptions.push('Wechselt zu „'+rule.to+'“');
              else if(rule.from!==undefined)descriptions.push('Wechselt von „'+rule.from+'“');
              else descriptions.push('Zustandsänderung');
              if(rule.hysteresis)descriptions.push('Hysterese '+rule.hysteresis);
              return '<span class="used-event-rule-chip">'+esc(descriptions.join(' · ')+attribute)+'</span>';
            }).join('');
            return '<div class="used-event-entity-rule"><div class="used-event-entity-name">'+entityChip(id)+'</div><div class="used-event-rule-list">'+(rules||'<span class="used-event-rule-chip">Zustandsänderung</span>')+'</div></div>';
          }).join('');
          const triggerTitle=type==='numeric_state'?'Sensorwert':type==='state'?'Gerätezustand':type||'Auslöser';
          return '<article class="used-event-trigger-card device"><div class="used-event-trigger-heading"><span class="used-event-trigger-icon">'+(type==='numeric_state'?'↗':'◉')+'</span><span><small>GERÄTE- & SENSOR-AUSLÖSER</small><b>'+esc(triggerTitle)+'</b></span></div><div class="used-event-entity-rules">'+entityRows+'</div>'+weekdayHtml+'</article>';
        }).join('');
        const actionCards=(automation.actions||[]).map((action,index)=>{
          const cfg=action.config||{},target=cfg.target||(cfg.entity_id?{entity_id:cfg.entity_id,service:(cfg.domain||'homeassistant')+'.'+(cfg.service||'turn_on'),service_data:cfg.service_data||{}}:null)||{};
          const entityIds=[...(Array.isArray(target.entity_ids)?target.entity_ids:[]),target.entity_id].filter((id,i,all)=>typeof id==='string'&&all.indexOf(id)===i);
          const targetHtml=target.label_id?this.targetValueHtml({label_id:target.label_id,label_actions:target.label_actions,service:target.service})+labelExceptionHtml(target,entityId):entityIds.length?entityIds.map(id=>this.targetValueHtml({entity_id:id,service:target.service||cfg.service||'',service_data:target.service_data||cfg.service_data||{},value_label:target.value_label})).join(''):'<div class="used-event-action-fallback">'+esc(target.service||cfg.service||action.type||'Aktion')+'</div>';
          return '<div class="used-event-action-card"><span class="used-event-step">'+(index+1)+'</span><div class="used-event-action-content"><small>AKTION</small>'+targetHtml+(cfg.continue_on_error?'<span class="used-event-action-note">Bei Fehlern fortfahren</span>':'')+'</div></div>';
        }).join('');
        const conditionRoot=automation.conditions;
        const conditionText=conditionRoot?this.conditionLabel(conditionRoot):'';
        const conditionCards=conditionText?'<div class="used-event-condition-card"><span class="used-event-condition-icon">◇</span><span>'+esc(conditionText)+'</span></div>':'';
        const execution=automation.execution||{},window=execution.time_window;
        const executionBits=[window?'Zeitfenster '+window.start+'–'+window.end:'',execution.cooldown_seconds?'Pause '+execution.cooldown_seconds+' s':'',execution.max_runs?'Max. '+execution.max_runs+' / '+(execution.period||'Zeitraum'):''].filter(Boolean);
        const executionHtml=executionBits.length?'<div class="used-event-execution">'+executionBits.map(bit=>'<span>'+esc(bit)+'</span>').join('')+'</div>':'';
        return '<div class="used-series-content used-automation-details used-event-details"><section class="used-event-section"><h5><span>⌖</span> Auslöser</h5><div class="used-event-trigger-list">'+triggerCards+'</div></section><section class="used-event-section"><h5><span>⚡</span> Aktionen</h5><div class="used-event-action-list">'+(actionCards||'<p class="used-event-empty">Keine Aktionen hinterlegt</p>')+'</div></section><section class="used-event-section"><h5><span>◇</span> Bedingungen</h5><div class="used-event-condition-list">'+(conditionCards||'<p class="used-event-empty">Keine zusätzlichen Bedingungen</p>')+'</div></section>'+executionHtml+'</div>';
      };
      const automationCards=list=>list.slice().sort((a,b)=>(a.name||'').localeCompare(b.name||'','de')).map(automation=>{
        const badges=this.conditionBadgesForAutomation(automation);
        const icons=badges?'<span class="used-series-condition-icons">'+badges+'</span>':'';
        const presence=(automation.triggers||[]).some(trigger=>trigger.type==='presence');
        const kind=presence?'Anwesenheit':'Geräte & Sensoren';
        return '<details class="used-entity-series used-automation-series '+(presence?'is-presence':'is-device')+'" data-disclosure-key="used-automation:'+esc(entityId)+':'+esc(automation.id)+'"><summary><span class="used-series-title"><b>'+esc(automation.name)+'</b><small>'+(automation.enabled?'● Aktiv':'○ Deaktiviert')+'</small></span><span class="used-event-kind-pill">'+kind+'</span>'+icons+'<span class="used-series-chevron" aria-hidden="true">⌄</span></summary>'+automationDetailHtml(automation)+'</details>';
      }).join('');
      const targetCards=scheduleCards+automationCards(targets);
      const triggerCards=automationCards(triggers);
      const section=(key,label,content,count)=>count?'<details class="used-automation-group" data-disclosure-key="'+key+':'+esc(entityId)+'"><summary>'+label+' ('+count+')</summary><div>'+content+'</div></details>':'';
      const targetCount=items.length+targets.length,triggerCount=triggers.length,total=targetCount+triggerCount;
      const exceptionCount=items.reduce((count,schedule)=>count+(schedule.targets||[]).filter(target=>target.label_id&&(effectiveEntityLabels[entityId]||[]).includes(target.label_id)&&labelExceptionForEntity(target,entityId)).length,0)+targets.reduce((count,automation)=>count+(automation.actions||[]).filter(action=>{const target=action.config?.target||{};return target.label_id&&(effectiveEntityLabels[entityId]||[]).includes(target.label_id)&&labelExceptionForEntity(target,entityId);}).length,0);
      const exceptionBadge=exceptionCount?'<span class="used-entity-exception-badge">'+exceptionCount+' '+(exceptionCount===1?this.t('entities.exception'):this.t('entities.exceptions'))+'</span>':'';
      return '<details class="used-entity" data-disclosure-key="used-entity:'+esc(entityId)+'"><summary><div class="used-entity-title"><b>'+esc(this.stateName(entityId))+'</b><small>'+esc(entityId)+'</small></div><span class="used-entity-summary-meta">'+exceptionBadge+'<span class="used-entity-count">'+total+' '+this.t('entities.usages')+'</span><span class="used-entity-chevron" aria-hidden="true">⌄</span></span></summary><div class="used-entity-content">'+section('used-target',this.t('entities.automation_target'),targetCards,targetCount)+section('used-trigger',this.t('entities.automation_trigger'),triggerCards,triggerCount)+'</div></details>';
    }).join('');
    const css=':host{display:block;color:var(--zp-text-primary)}.used-entities-body{padding:12px 14px}.used-entity{display:block;margin:0 0 11px;border:1px solid var(--zp-border-color);border-radius:14px;background:var(--zp-card-background);overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.07)}.used-entity>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 15px;cursor:pointer;list-style:none;background:var(--zp-card-background-secondary)}.used-entity>summary::-webkit-details-marker,.used-entity-series>summary::-webkit-details-marker{display:none}.used-entity-title{display:flex;flex-direction:column;min-width:0;gap:3px}.used-entity-title b{display:block;font-size:15px}.used-entity-title small{display:block;color:var(--zp-text-secondary);font-size:11px;overflow-wrap:anywhere}.used-entity-summary-meta{display:flex;align-items:center;gap:10px;flex-shrink:0}.used-entity-count,.used-entity-status{white-space:nowrap;font-size:11px;color:var(--zp-text-secondary)}.used-entity-exception-badge{white-space:nowrap;padding:4px 7px;border-radius:999px;background:var(--warning-color,rgba(230,160,40,.16));color:var(--primary-text-color);font-size:10px;font-weight:750}.used-label-exception{display:flex;flex-wrap:wrap;align-items:center;gap:7px;margin-top:6px;padding:7px 9px;border:1px solid var(--warning-color,rgba(230,160,40,.4));border-radius:9px;background:var(--zp-card-background-secondary);font-size:11px}.used-label-exception>b{color:var(--zp-text-secondary);font-size:10px;text-transform:uppercase;letter-spacing:.04em}.used-label-exception .used-target-value{margin:0;flex:1;min-width:180px}.used-entity-chevron,.used-series-chevron{font-size:20px;line-height:1;color:var(--zp-text-secondary);transition:transform .15s ease}.used-entity[open]>summary{border-bottom:1px solid var(--zp-border-color)}.used-entity[open] .used-entity-chevron,.used-entity-series[open] .used-series-chevron{transform:rotate(180deg)}.used-entity-content{display:flex;flex-direction:column;gap:9px;padding:11px}.used-automation-group{border:1px solid var(--zp-border-color);border-radius:10px;overflow:hidden}.used-automation-group>summary{padding:10px 12px;cursor:pointer;font-size:12px;font-weight:700;background:var(--zp-card-background-secondary)}.used-automation-group>div{padding:8px 12px}.used-automation-item{display:flex;justify-content:space-between;gap:8px;padding:7px 0;border-bottom:1px solid var(--zp-border-color);font-size:13px}.used-automation-item:last-child{border-bottom:0}.used-automation-item small{white-space:nowrap;color:var(--zp-text-secondary)}.used-automation-details{display:grid;gap:10px}.used-event-details{padding:14px;gap:16px;background:var(--zp-card-background)}.used-event-section{display:grid;gap:9px}.used-event-section h5{display:flex;align-items:center;gap:8px;margin:0;font-size:12px;font-weight:750;letter-spacing:.045em;text-transform:uppercase;color:var(--zp-text-secondary)}.used-event-section h5>span{display:grid;place-items:center;width:25px;height:25px;border-radius:8px;background:var(--zp-card-background-secondary);font-size:15px;color:var(--primary-color)}.used-event-kind-pill{flex-shrink:0;padding:4px 8px;border-radius:999px;background:var(--zp-card-background-secondary);color:var(--zp-text-secondary);font-size:10px;font-weight:700}.used-event-trigger-list,.used-event-action-list,.used-event-condition-list{display:grid;gap:8px}.used-event-trigger-card{display:grid;gap:10px;padding:12px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background-secondary)}.used-event-trigger-heading{display:flex;align-items:center;gap:10px}.used-event-trigger-icon{display:grid;place-items:center;flex:0 0 34px;height:34px;border-radius:10px;background:var(--zp-card-background);font-size:19px;color:var(--primary-color)}.used-event-trigger-heading>span:last-child{display:grid;gap:2px}.used-event-trigger-heading small,.used-event-action-content>small{font-size:9px;font-weight:750;letter-spacing:.07em;color:var(--zp-text-secondary)}.used-event-trigger-heading b{font-size:13px}.used-event-chip-list,.used-event-rule-list,.used-event-weekdays{display:flex;flex-wrap:wrap;gap:6px}.used-event-entity-chip,.used-event-zone-chip,.used-event-rule-chip,.used-event-execution>span{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:6px 9px;border:1px solid var(--zp-border-color);border-radius:8px;background:var(--zp-card-background);font-size:11px;overflow-wrap:anywhere}.used-event-entity-icon{font-size:13px}.used-event-weekdays{padding-top:2px}.used-event-weekdays span{display:grid;place-items:center;min-width:28px;height:25px;padding:0 5px;border-radius:7px;background:var(--zp-card-background);color:var(--zp-text-secondary);font-size:10px}.used-event-weekdays span.active{background:var(--primary-color);color:var(--text-primary-color,#fff);font-weight:750}.used-event-subrow{display:grid;gap:6px}.used-event-subrow>small{font-size:10px;font-weight:700;color:var(--zp-text-secondary)}.used-event-zone-mapping{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:4px 10px;padding:8px 10px;border-radius:9px;background:var(--zp-card-background);font-size:11px}.used-event-zone-mapping b{grid-column:1/-1}.used-event-entity-rules{display:grid;gap:9px}.used-event-entity-rule{display:grid;gap:6px;padding-top:8px;border-top:1px solid var(--zp-border-color)}.used-event-entity-rule:first-child{padding-top:0;border-top:0}.used-event-rule-chip{line-height:1.35}.used-event-action-card{display:flex;align-items:flex-start;gap:9px;padding:10px;border:1px solid var(--zp-border-color);border-radius:11px;background:var(--zp-card-background-secondary)}.used-event-step{display:grid;place-items:center;flex:0 0 23px;height:23px;border-radius:7px;background:var(--zp-card-background);font-size:11px;font-weight:750;color:var(--zp-text-secondary)}.used-event-action-content{display:grid;gap:6px;min-width:0;flex:1}.used-event-action-content .used-target-value{width:100%;box-sizing:border-box}.used-event-action-content .used-label-target{width:100%}.used-event-action-fallback,.used-event-condition-card{padding:9px 11px;border:1px solid var(--zp-border-color);border-radius:9px;background:var(--zp-card-background-secondary);font-size:12px}.used-event-condition-card{display:flex;align-items:flex-start;gap:9px;line-height:1.45}.used-event-condition-icon{font-size:17px;color:var(--primary-color)}.used-event-empty{margin:0;padding:8px 10px;color:var(--zp-text-secondary);font-size:12px}.used-event-execution{display:flex;flex-wrap:wrap;gap:6px;padding-top:2px}.used-automation-detail-group{display:grid;gap:7px}.used-automation-detail-row{display:grid;gap:4px;padding:8px 10px;border:1px solid var(--zp-border-color);border-radius:9px;background:var(--zp-card-background-secondary)}.used-automation-detail-row>small{font-size:10px;color:var(--zp-text-secondary);text-transform:uppercase;letter-spacing:.04em}.used-automation-detail-row>b{font-size:13px;overflow-wrap:anywhere}.used-automation-detail-row .used-target-value{margin:0}.used-automation-details{display:grid;gap:10px}.used-automation-detail-group{display:grid;gap:7px}.used-automation-detail-row{display:grid;gap:4px;padding:8px 10px;border:1px solid var(--zp-border-color);border-radius:9px;background:var(--zp-card-background-secondary)}.used-automation-detail-row>small{font-size:10px;color:var(--zp-text-secondary);text-transform:uppercase;letter-spacing:.04em}.used-automation-detail-row>b{font-size:13px;overflow-wrap:anywhere}.used-automation-detail-row .used-target-value{margin:0}.used-label-schedule-hint{display:flex;align-items:center;gap:9px;margin:0 0 9px;padding:9px 11px;border:1px solid color-mix(in srgb,var(--zp-info-color) 35%,var(--zp-border-color));border-left:3px solid var(--zp-info-color);border-radius:9px;background:color-mix(in srgb,var(--zp-info-color) 7%,var(--zp-card-background));font-size:12px}.used-label-schedule-icon{display:grid;place-items:center;flex:0 0 27px;height:27px;border-radius:8px;background:color-mix(in srgb,var(--zp-info-color) 14%,transparent)}.used-label-schedule-hint>span:last-child{display:flex;flex-direction:column;gap:2px;min-width:0}.used-label-schedule-hint b{font-size:12px}.used-label-schedule-hint small{font-size:11px;color:var(--zp-text-secondary);overflow-wrap:anywhere}.used-entity-series{display:block;border:1px solid var(--zp-border-color);border-radius:11px;background:var(--zp-card-background);overflow:hidden}.used-entity-series>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 12px;cursor:pointer;list-style:none;background:var(--zp-card-background-secondary)}.used-series-title{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}.used-series-condition-icons{display:flex;align-items:center;gap:5px;flex-shrink:0}.used-series-condition-icons .zp-condition-badge{display:inline-grid;place-items:center;width:27px;height:27px;padding:0;border-radius:8px;background:var(--zp-card-background)}.used-series-condition-icons .zp-condition-badge>span:not([aria-hidden="true"]){display:none}.used-series-title b{font-size:13px;overflow-wrap:anywhere}.used-series-title small{font-size:11px;color:var(--zp-text-secondary)}.used-entity-series[open]>summary{border-bottom:1px solid var(--zp-border-color)}.used-series-content{padding:11px 12px}.used-series-content>.item>.head{display:none}.used-entity-series{margin:10px 0 0 10px;padding:10px 0 2px 12px;border-left:2px solid var(--zp-border-color)}.used-other-targets{margin:9px 0 0;border:1px solid var(--zp-border-color);border-radius:11px;background:var(--zp-card-background-secondary);overflow:hidden}.used-other-targets>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;cursor:pointer;list-style:none;font-size:12px;font-weight:650;color:var(--zp-text-primary)}.used-other-targets>summary::-webkit-details-marker{display:none}.used-other-chevron{font-size:18px;transition:transform .15s ease}.used-other-targets[open] .used-other-chevron{transform:rotate(180deg)}.used-other-targets-list{display:flex;flex-direction:column;gap:7px;padding:0 10px 10px;border-top:1px solid var(--zp-border-color)}.used-other-targets-list .used-target-value{margin:7px 0 0}@media(max-width:600px){.used-entity-series{margin-left:0;padding-left:0;border-left:0}.used-target-value{width:100%;box-sizing:border-box}}.used-target-slot{display:flex;flex-direction:column;gap:7px;margin:9px 0 10px}.used-target-slot .used-target-value{margin:0}.used-target-value{display:flex;box-sizing:border-box;width:100%;min-width:0;align-items:center;gap:11px;margin:0 0 10px;padding:11px 13px;border:1px solid var(--zp-border-color);border-left:4px solid var(--zp-primary-color);border-radius:11px;background:var(--zp-card-background-secondary)}.used-target-icon{display:grid;place-items:center;flex:0 0 32px;width:32px;height:32px;border-radius:9px;background:color-mix(in srgb,var(--zp-primary-color) 13%,transparent);font-size:17px;font-weight:800}.used-target-copy{display:flex;flex-direction:column;gap:2px;min-width:0}.used-target-copy small{font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--zp-text-secondary)}.used-target-copy b{font-size:15px;line-height:1.3;overflow-wrap:anywhere}.used-target-value.on{border-left-color:var(--zp-success-color);background:color-mix(in srgb,var(--zp-success-color) 9%,var(--zp-card-background))}.used-target-value.on .used-target-icon{color:var(--zp-success-color);background:color-mix(in srgb,var(--zp-success-color) 16%,transparent)}.used-target-value.off{border-left-color:var(--zp-error-color);background:color-mix(in srgb,var(--zp-error-color) 9%,var(--zp-card-background))}.used-target-value.off .used-target-icon{color:var(--zp-error-color);background:color-mix(in srgb,var(--zp-error-color) 16%,transparent)}.used-target-value.light{border-left-color:var(--zp-warning-color);background:color-mix(in srgb,var(--zp-warning-color) 11%,var(--zp-card-background))}.used-target-value.light .used-target-icon{color:var(--zp-warning-color);background:color-mix(in srgb,var(--zp-warning-color) 18%,transparent)}.used-target-value.climate{border-left-color:var(--zp-climate-color);background:color-mix(in srgb,var(--zp-climate-color) 10%,var(--zp-card-background))}.used-target-value.climate .used-target-icon{color:var(--zp-climate-color);background:color-mix(in srgb,var(--zp-climate-color) 17%,transparent)}.used-target-value.cover,.used-target-value.fan,.used-target-value.media,.used-target-value.select,.used-target-value.numeric{border-left-color:var(--zp-info-color);background:color-mix(in srgb,var(--zp-info-color) 9%,var(--zp-card-background))}.used-target-value.cover .used-target-icon,.used-target-value.fan .used-target-icon,.used-target-value.media .used-target-icon,.used-target-value.select .used-target-icon,.used-target-value.numeric .used-target-icon{color:var(--zp-info-color);background:color-mix(in srgb,var(--zp-info-color) 16%,transparent)}.used-entity-series .item{border:0;padding:0}.used-entity-series .targets{display:none}.used-entity-series .head{align-items:flex-start}.used-entity-series .actions{margin-top:10px}.used-entity-series-head{align-items:flex-start}.used-entity-series-head b{font-size:13px}.used-entity-status.enabled{color:var(--zp-success-color)}.used-entity-open{flex-shrink:0;border:0;border-radius:16px;padding:7px 10px;background:var(--zp-primary-color);color:var(--zp-text-on-primary);font-size:11px;cursor:pointer}.used-entity-meta,.used-entity-condition{margin-top:6px;font-size:12px;line-height:1.45;overflow-wrap:anywhere}.used-entity-meta{color:var(--zp-text-secondary)}.used-entity-condition{color:var(--zp-text-primary)}.used-entity-condition b{font-weight:650}';    const toolbar='<div class="toolbar">'+(this._accessPermissions.canCreate?'<button id="add">'+this.t('entities.add')+'</button>':'')+'<button id="reload">↻ '+this.t('toolbar.refresh')+'</button></div>';
    // ── Etage/Bereich-Gruppierung der Entitäten ──
    const entityFloors = this.data?.entity_floors || {};
    const entityAreas  = this.data?.entity_areas  || {};
    const floorNames   = new Map((this.data?.floors||[]).map(f=>[f.floor_id,f.name]));
    const areaNames    = new Map((this.data?.areas||[]).map(a=>[a.area_id,a.name]));
    // Gefilterte Entitäten nach Etage → Bereich gruppieren
    const filteredEntities=usedEntities.filter(entityId=>{const domain=entityId.split('.')[0],area=(this.data?.entity_areas||{})[entityId]||'__none__',floor=(this.data?.entity_floors||{})[entityId]||'__none__',assigned=(this.data?.entity_groups||{})[entityId]||[];const labels=(this.data?.entity_labels||{})[entityId]||[];return (entityFilter==='*'||entityId===entityFilter)&&(typeFilter==='*'||domain===typeFilter)&&(areaFilter==='*'||area===areaFilter)&&(floorFilter==='*'||floor===floorFilter)&&(groupFilter==='*'||assigned.includes(groupFilter))&&(labelFilter==='*'||(labelFilter==='__none__'?!labels.length:labels.includes(labelFilter)));});
    // Prüfen ob Etagen/Bereiche vorhanden → dann gruppiert, sonst flach
    const hasGrouping = filteredEntities.some(id => entityFloors[id] || entityAreas[id]);
    let bodyHtml;
    if (!hasGrouping) {
      bodyHtml = rows || '<p class="muted">'+this.t('entities.empty')+'</p>';
    } else {
      // Nach Etage gruppieren
      const floorMap = new Map();
      filteredEntities.forEach(entityId => {
        const floorId = entityFloors[entityId] || '__no_floor__';
        const areaId  = entityAreas[entityId]  || '__no_area__';
        if (!floorMap.has(floorId)) floorMap.set(floorId, new Map());
        const areaMap = floorMap.get(floorId);
        if (!areaMap.has(areaId)) areaMap.set(areaId, []);
        areaMap.get(areaId).push(entityId);
      });
      // Etagen sortieren: bekannte zuerst, __no_floor__ ans Ende
      const floorEntries = [...floorMap.entries()].sort((a,b)=>{
        if(a[0]==='__no_floor__') return 1; if(b[0]==='__no_floor__') return -1; return 0;
      });
      bodyHtml = floorEntries.map(([floorId, areaMap])=>{
        const floorLabel = floorId==='__no_floor__' ? this.t('filter.no_floor') : (floorNames.get(floorId)||floorId);
        const areaEntries = [...areaMap.entries()].sort((a,b)=>{
          if(a[0]==='__no_area__') return 1; if(b[0]==='__no_area__') return -1; return 0;
        });
        const areaHtml = areaEntries.map(([areaId, entityIds])=>{
          const areaLabel = areaId==='__no_area__' ? this.t('filter.no_area') : (areaNames.get(areaId)||areaId);
          // Einzelne Entity-Rows aus dem bereits berechneten rows-String extrahieren geht nicht —
          // daher rows inline neu erzeugen für diese entityIds
          const entityRowsHtml = entityIds.map(entityId=>{
            const items=(groups.get(entityId)||[]).filter(x=>statusFilter==='*'||(statusFilter==='active'?x.enabled:!x.enabled)),targets=(automationTargets.get(entityId)||[]).filter(x=>statusFilter==='*'||(statusFilter==='active'?x.enabled:!x.enabled)),triggers=(automationTriggers.get(entityId)||[]).filter(x=>statusFilter==='*'||(statusFilter==='active'?x.enabled:!x.enabled));
            if(!items.length&&!targets.length&&!triggers.length)return '';
            const ordered=this.sortSchedules(items);
            const scheduleCards=ordered.map(schedule=>{const badges=this.conditionBadges(schedule);const icons=badges?'<span class="used-series-condition-icons">'+badges+'</span>':'';const labelHint=labelScheduleHint(schedule,entityId);return '<details class="used-entity-series" data-disclosure-key="used-series:'+esc(entityId)+':'+esc(schedule.id)+'"><summary><span class="used-series-title"><b>'+esc(schedule.name)+'</b><small>'+(schedule.enabled?'● '+this.t('detail.active'):'○ '+this.t('detail.inactive'))+'</small></span>'+icons+'<span class="used-series-chevron" aria-hidden="true">⌄</span></summary><div class="used-series-content">'+labelHint+this.scheduleHtml(schedule,entityId,true,true)+'</div></details>';}).join('');
            const automationDetailHtml=(automation)=>{const triggerCards=(automation.triggers||[]).map(trigger=>{const c=trigger.config||{},type=trigger.type||'';const ids=[...new Set([...(c.entity_ids||[]),c.entity_id].filter(id=>typeof id==='string'&&id.includes('.')))];const weekdayNames=this.weekdayShortLabels();const weekdayHtml=Array.isArray(c.weekdays)?'<div class="used-event-weekdays">'+weekdayNames.map((day,index)=>'<span class="'+(c.weekdays.includes(index)?'active':'')+'">'+esc(day)+'</span>').join('')+'</div>':'';const entityChip=id=>'<span class="used-event-entity-chip"><span class="used-event-entity-icon">'+(id.startsWith('person.')?'👤':id.startsWith('device_tracker.')?'📱':'◉')+'</span><span>'+esc(this.stateName(id))+'</span></span>';if(type==='presence'){const events={arrival:['Ankunft','⌂'],departure:['Abfahrt','↗'],any_arrival:['Jede Ankunft','⌂'],any_departure:['Jede Abfahrt','↗'],first_arrival:['Erste Person kommt nach Hause','①'],last_departure:['Letzte Person geht','②'],enter_zone:['Zone betreten','⊕'],leave_zone:['Zone verlassen','⊖'],zone_change:['Zonenwechsel','⇄']};const event=events[c.event]||[c.event||'Anwesenheitsereignis','⌖'];const zones=[...(c.zone_entity_ids||[]),c.zone_entity_id].filter((id,index,all)=>id&&all.indexOf(id)===index);const zoneRows=zones.length?'<div class="used-event-subrow"><small>Betroffene Zonen</small><div class="used-event-chip-list">'+zones.map(id=>'<span class="used-event-zone-chip">⌖ '+esc(this.stateName(id))+'</span>').join('')+'</div></div>':'';const perEntityZones=c.event==='zone_change'?Object.entries(c.entity_zones||{}).map(([id,z])=>'<div class="used-event-zone-mapping"><b>'+esc(this.stateName(id))+'</b><span>Ankunft: '+esc(z.arrival_zone_entity_id?this.stateName(z.arrival_zone_entity_id):'beliebige Zone')+'</span><span>Abfahrt: '+esc(z.leave_zone_entity_id?this.stateName(z.leave_zone_entity_id):'beliebige Zone')+'</span></div>').join(''):' ';return '<article class="used-event-trigger-card presence"><div class="used-event-trigger-heading"><span class="used-event-trigger-icon">'+event[1]+'</span><span><small>ANWESENHEITSEREIGNIS</small><b>'+esc(event[0])+'</b></span></div><div class="used-event-chip-list">'+ids.map(entityChip).join('')+'</div>'+zoneRows+(perEntityZones?'<div class="used-event-subrow"><small>Zonen je Person</small>'+perEntityZones+'</div>':'')+weekdayHtml+'</article>';}const entityRows=ids.map(id=>{const raw=Object.entries(c.entity_configs||{}).find(([entityId])=>entityId===id)?.[1]??c;const rules=(Array.isArray(raw)?raw:[raw]).filter(Boolean).map(rule=>{const attribute=rule.attribute?' · Attribut: '+rule.attribute:'';let description='';if(rule.type==='numeric_state'||type==='numeric_state')description=rule.above!==undefined?'Wert über '+rule.above:rule.below!==undefined?'Wert unter '+rule.below:rule.equal!==undefined?'Wert gleich '+rule.equal:'Numerische Änderung';else if(rule.changed)description='Jede Zustandsänderung';else if(rule.from!==undefined&&rule.to!==undefined)description=rule.from+' → '+rule.to;else if(rule.to!==undefined)description='Wechselt zu „'+rule.to+'"';else if(rule.from!==undefined)description='Wechselt von „'+rule.from+'"';else description='Zustandsänderung';if(rule.hysteresis)description+=' · Hysterese '+rule.hysteresis;return '<span class="used-event-rule-chip">'+esc(description+attribute)+'</span>';}).join('');return '<div class="used-event-entity-rule"><div class="used-event-entity-name">'+entityChip(id)+'</div><div class="used-event-rule-list">'+(rules||'<span class="used-event-rule-chip">Zustandsänderung</span>')+'</div></div>';}).join('');const triggerTitle=type==='numeric_state'?'Sensorwert':type==='state'?'Gerätezustand':type||'Auslöser';return '<article class="used-event-trigger-card device"><div class="used-event-trigger-heading"><span class="used-event-trigger-icon">'+(type==='numeric_state'?'↗':'◉')+'</span><span><small>GERÄTE- & SENSOR-AUSLÖSER</small><b>'+esc(triggerTitle)+'</b></span></div><div class="used-event-entity-rules">'+entityRows+'</div>'+weekdayHtml+'</article>';}).join('');const actionCards=(automation.actions||[]).map((action,index)=>{const cfg=action.config||{},target=cfg.target||(cfg.entity_id?{entity_id:cfg.entity_id,service:(cfg.domain||'homeassistant')+'.'+(cfg.service||'turn_on'),service_data:cfg.service_data||{}}:null)||{};const entityIds=[...(Array.isArray(target.entity_ids)?target.entity_ids:[]),target.entity_id].filter((id,i,all)=>typeof id==='string'&&all.indexOf(id)===i);const targetHtml=target.label_id?this.targetValueHtml({label_id:target.label_id,label_actions:target.label_actions,service:target.service})+labelExceptionHtml(target,entityId):entityIds.length?entityIds.map(id=>this.targetValueHtml({entity_id:id,service:target.service||cfg.service||'',service_data:target.service_data||cfg.service_data||{},value_label:target.value_label})).join(''):'<div class="used-event-action-fallback">'+esc(target.service||cfg.service||action.type||'Aktion')+'</div>';return '<div class="used-event-action-card"><span class="used-event-step">'+(index+1)+'</span><div class="used-event-action-content"><small>AKTION</small>'+targetHtml+(cfg.continue_on_error?'<span class="used-event-action-note">Bei Fehlern fortfahren</span>':'')+'</div></div>';}).join('');const haCondListA=Array.isArray(automation.conditions)?automation.conditions:(automation.conditions?[automation.conditions]:[]);const conditionTypeLabelsA={state:'Zustand',numeric_state:'Zahlenwert',template:'Template',zone:'Zone',home:'Zuhause',away:'Abwesend',time:'Zeitfenster',sun:'Sonnenstand',binary:'Binärsensor'};const conditionCards=haCondListA.length?haCondListA.map((c,ci)=>{const t=c.condition||c.type||'?';const lbl=conditionTypeLabelsA[t]||t;const ent=c.entity_id?(' · '+this.stateName(c.entity_id)):'';const st=c.state!==undefined?' = '+c.state:'';const ab=c.above!==undefined?' > '+c.above:'';const bl=c.below!==undefined?' < '+c.below:'';return '<div class="used-event-condition-card"><span class="used-event-condition-icon">◇</span><span>'+(ci+1)+'. '+esc(lbl+ent+st+ab+bl)+'</span></div>';}).join(''):'';
const execution=automation.execution||{},window=execution.time_window;const executionBits=[window?'Zeitfenster '+window.start+'–'+window.end:'',execution.cooldown_seconds?'Pause '+execution.cooldown_seconds+' s':'',execution.max_runs?'Max. '+execution.max_runs+' / '+(execution.period||'Zeitraum'):''].filter(Boolean);const executionHtml=executionBits.length?'<div class="used-event-execution">'+executionBits.map(bit=>'<span>'+esc(bit)+'</span>').join('')+'</div>':'';return '<div class="used-series-content used-automation-details used-event-details"><section class="used-event-section"><h5><span>⌖</span> Auslöser</h5><div class="used-event-trigger-list">'+triggerCards+'</div></section><section class="used-event-section"><h5><span>⚡</span> Aktionen</h5><div class="used-event-action-list">'+(actionCards||'<p class="used-event-empty">Keine Aktionen hinterlegt</p>')+'</div></section><section class="used-event-section"><h5><span>◇</span> Bedingungen</h5><div class="used-event-condition-list">'+(conditionCards||'<p class="used-event-empty">Keine zusätzlichen Bedingungen</p>')+'</div></section>'+executionHtml+'</div>';};
            const automationCards=list=>list.slice().sort((a,b)=>(a.name||'').localeCompare(b.name||'','de')).map(automation=>{const badges=this.conditionBadgesForAutomation(automation);const icons=badges?'<span class="used-series-condition-icons">'+badges+'</span>':'';const presence=(automation.triggers||[]).some(trigger=>trigger.type==='presence');const kind=presence?'Anwesenheit':'Geräte & Sensoren';return '<details class="used-entity-series used-automation-series '+(presence?'is-presence':'is-device')+'" data-disclosure-key="used-automation:'+esc(entityId)+':'+esc(automation.id)+'"><summary><span class="used-series-title"><b>'+esc(automation.name)+'</b><small>'+(automation.enabled?'● Aktiv':'○ Deaktiviert')+'</small></span><span class="used-event-kind-pill">'+kind+'</span>'+icons+'<span class="used-series-chevron" aria-hidden="true">⌄</span></summary>'+automationDetailHtml(automation)+'</details>';}).join('');
            const targetCards=scheduleCards+automationCards(targets);const triggerCards2=automationCards(triggers);
            const section=(key,label,content,count)=>count?'<details class="used-automation-group" data-disclosure-key="'+key+':'+esc(entityId)+'"><summary>'+label+' ('+count+')</summary><div>'+content+'</div></details>':'';
            const targetCount=items.length+targets.length,triggerCount=triggers.length,total=targetCount+triggerCount;
            const exceptionCount=items.reduce((count,schedule)=>count+(schedule.targets||[]).filter(target=>target.label_id&&(effectiveEntityLabels[entityId]||[]).includes(target.label_id)&&labelExceptionForEntity(target,entityId)).length,0)+targets.reduce((count,automation)=>count+(automation.actions||[]).filter(action=>{const target=action.config?.target||{};return target.label_id&&(effectiveEntityLabels[entityId]||[]).includes(target.label_id)&&labelExceptionForEntity(target,entityId);}).length,0);
            const exceptionBadge=exceptionCount?'<span class="used-entity-exception-badge">'+exceptionCount+' '+(exceptionCount===1?this.t('entities.exception'):this.t('entities.exceptions'))+'</span>':'';
            return '<details class="used-entity" data-disclosure-key="used-entity:'+esc(entityId)+'"><summary><div class="used-entity-title"><b>'+esc(this.stateName(entityId))+'</b><small>'+esc(entityId)+'</small></div><span class="used-entity-summary-meta">'+exceptionBadge+'<span class="used-entity-count">'+total+' '+this.t('entities.usages')+'</span><span class="used-entity-chevron" aria-hidden="true">⌄</span></span></summary><div class="used-entity-content">'+section('used-target',this.t('entities.automation_target'),targetCards,targetCount)+section('used-trigger',this.t('entities.automation_trigger'),triggerCards2,triggerCount)+'</div></details>';
          }).filter(Boolean).join('');
          if (!entityRowsHtml) return '';
          return '<div class="used-entities-area"><div class="used-entities-area-label">'+esc(areaLabel)+'</div>'+entityRowsHtml+'</div>';
        }).filter(Boolean).join('');
        if (!areaHtml) return '';
        return '<details class="used-entities-floor" open data-disclosure-key="used-floor-group:'+esc(floorId)+'"><summary><span class="used-entities-floor-label">'+esc(floorLabel)+'</span><span class="used-entities-floor-chevron" aria-hidden="true">⌄</span></summary>'+areaHtml+'</details>';
      }).filter(Boolean).join('') || '<p class="muted">'+this.t('entities.empty')+'</p>';
    }
    // ── CSS für Floor/Area-Gruppierung ──
    const groupCss='.used-entities-floor{display:block;margin:0 0 12px;border:1px solid var(--zp-border-color);border-radius:14px;overflow:hidden;background:var(--zp-card-background)}.used-entities-floor>summary{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;cursor:pointer;list-style:none;background:var(--zp-card-background-secondary)}.used-entities-floor>summary::-webkit-details-marker{display:none}.used-entities-floor[open]>summary{border-bottom:1px solid var(--zp-border-color)}.used-entities-floor-label{font-size:13px;font-weight:700}.used-entities-floor-chevron{font-size:18px;color:var(--zp-text-secondary);transition:transform .15s}.used-entities-floor[open] .used-entities-floor-chevron{transform:rotate(180deg)}.used-entities-area{padding:8px 12px 4px}.used-entities-area-label{font-size:11px;font-weight:600;color:var(--zp-text-secondary);text-transform:uppercase;letter-spacing:.04em;padding:4px 2px 6px}';
    this.innerHTML='<ha-card header="'+esc(this.config.title||this.t('entities.title'))+'">'+toolbar+usedFilters+'<div class="used-entities-body">'+bodyHtml+'</div><dialog id="dialog" class="dialog"></dialog><dialog id="entityPicker" class="dialog entity-picker-dialog"></dialog><style>'+groupCss+css+CARD_STYLES+CARD_DESIGN_SYSTEM+'</style></ha-card>';
    this.restoreDisclosureState();
    this.querySelector('#reload').onclick=()=>this.refresh();
    for(const [id,key] of [['used-entity','_usedEntityFilter'],['used-status','_usedStatusFilter'],['used-type','_usedTypeFilter'],['used-area','_usedAreaFilter'],['used-floor','_usedFloorFilter'],['used-group','_usedGroupFilter'],['used-label','_usedLabelFilter']]){const control=this.querySelector('#'+id);if(control)control.onchange=e=>{this[key]=e.target.value;this.render();};}
    const addButton=this.querySelector('#add');if(addButton)addButton.onclick=()=>this.openEditor();
    this.querySelectorAll('.used-entity-series .item').forEach(el=>{
      const schedule=schedules.find(item=>item.id===el.dataset.id);if(!schedule)return;
      const toggle=el.querySelector('.toggle');if(toggle)toggle.onclick=async()=>{await this.ws({type:'zeitplan/toggle',schedule_id:schedule.id,enabled:!schedule.enabled});await this.refresh();};
      const edit=el.querySelector('.edit');if(edit)edit.onclick=()=>this.openEditor(schedule);
      const copy=el.querySelector('.copy');if(copy)copy.onclick=()=>{const clone=JSON.parse(JSON.stringify(schedule));clone.id=uid();clone.name+=' (Kopie)';this.openEditor(clone);};
      const remove=el.querySelector('.delete');if(remove)remove.onclick=async()=>{if(confirm(this.t('confirm.delete'))){await this.ws({type:'zeitplan/delete',schedule_id:schedule.id});await this.refresh();}};
    });
    const dialog=this.querySelector('#dialog');
    dialog.addEventListener('close',()=>{if(this._pendingRender){this._pendingRender=false;this.render();}});
  }
}
if(!customElements.get('zeitplan-entities-card'))customElements.define('zeitplan-entities-card',ZeitplanEntitiesCard);

class ZeitplanSchedulesCard extends ZeitplanCard { static getConfigElement() { return document.createElement('zeitplan-card-editor'); } setConfig(config) { super.setConfig({...config,title:config?.title||'Zeitplan – Übersicht – Alle Zeitpläne',card_view:'schedules'}); } }
class ZeitplanHistoryCard extends ZeitplanCard { static getConfigElement() { return document.createElement('zeitplan-card-editor'); } static getStubConfig() { return {title:'Zeitplan – Übersicht – Ausführungsprotokoll'}; } setConfig(config) { super.setConfig({...config,title:config?.title||'Zeitplan – Übersicht – Ausführungsprotokoll',card_view:'history'}); } }
if(!customElements.get('zeitplan-calendar-card'))customElements.define('zeitplan-calendar-card',ZeitplanCalendarCard);
if(!customElements.get('zeitplan-schedules-card'))customElements.define('zeitplan-schedules-card',ZeitplanSchedulesCard);
if(!customElements.get('zeitplan-history-card'))customElements.define('zeitplan-history-card',ZeitplanHistoryCard);

class ZeitplanCardEditor extends HTMLElement {
  setConfig(config) { this.config=config||{}; this.render(); }
  set hass(hass) {
    this._hass=hass;
    const locale=this.getLocale(),form=this.querySelector('ha-form');
    if(form&&locale===this._editorLocale){form.hass=hass;return;}
    this.render();
  }
  getLocale() {
    const requested=this._hass?.locale?.language||this._hass?.language||(typeof navigator!=="undefined"?navigator.language:"en")||"en";
    const language=String(requested).trim().replace("_","-").split("-")[0].toLowerCase();
    return CARD_SUPPORTED_LOCALES.has(language)?language:"en";
  }
  connectedCallback() { this.render(); }
  async render() {
    if(!this._hass) return;
    const locale=this.getLocale(),requestId=(this._editorRequestId||0)+1;
    this._editorRequestId=requestId;this._editorLocale=locale;
    const [fallback,localized]=await Promise.all([loadCardTranslations("en").catch(()=>({})),locale==="en"?loadCardTranslations("en").catch(()=>({})):loadCardTranslations(locale).catch(()=>({}))]);
    if(requestId!==this._editorRequestId)return;
    const t=key=>localized[key]??fallback[key]??key;
    this.innerHTML='<ha-form></ha-form>';
    const form=this.querySelector('ha-form');form.hass=this._hass;
    const configType=this.config?.type||'';const cardView=this.config?.card_view||(configType.includes('zeitplan-calendar-card')?'calendar':configType.includes('zeitplan-schedules-card')?'schedules':configType.includes('zeitplan-entities-card')?'entities':'combined');
    let filterData={};try{filterData=await this._hass.callWS({type:'zeitplan/list'});}catch(error){console?.warn?.('[ha-Zeitplan] Could not load filter options for card editor',error);}
    const options=(items,value,label)=>[{value:'*',label:t('filter.all')},...items.map(item=>({value:item[value],label:item[label]}))];
    const entityOptions=options((filterData.all_entities||[]).map(id=>({entity_id:id,name:this._hass.states[id]?.attributes?.friendly_name||id})),'entity_id','name');
    const areaOptions=[{value:'*',label:t('filter.all_areas')},{value:'__none__',label:t('filter.no_area')},...(filterData.areas||[]).map(item=>({value:item.area_id,label:item.name}))],floorOptions=[{value:'*',label:t('filter.all_floors')},{value:'__none__',label:t('filter.no_floor')},...(filterData.floors||[]).map(item=>({value:item.floor_id,label:item.name}))],groupOptions=[{value:'*',label:t('filter.all_groups')},...(filterData.groups||[]).map(item=>({value:item.id,label:item.name}))],labelOptions=[{value:'*',label:t('filter.all_labels')},{value:'__none__',label:t('filter.no_label')},...(filterData.labels||[]).map(item=>({value:item.label_id,label:item.name}))];
    const domainOptions=[{value:'*',label:t('filter.all')},...[...new Set((filterData.all_entities||[]).map(id=>id.split('.')[0]))].sort().map(value=>{const key='component.'+value+'.entity_component._.name',localized=this._hass.localize?.(key);return {value,label:localized&&localized!==key?localized:(t('domain.'+value)!=='domain.'+value?t('domain.'+value):value)};})];
    const defaults=this.config?.default_filters||{};
    form.data={title:this.config?.title||'Zeitplan',filter_entity:defaults.entity||'*',filter_status:defaults.status||'*',filter_type:defaults.type||'*',filter_area:defaults.area||'*',filter_floor:defaults.floor||'*',filter_group:defaults.group||'*',filter_label:defaults.label||'*',allow_filter_changes:this.config?.allow_filter_changes!==false};
    form.schema=[{name:'title',label:t('editor.config_title'),selector:{text:{}}}];
    if(['calendar','schedules','entities'].includes(cardView))form.schema.push({type:'expandable',name:'filter_settings',flatten:true,icon:'mdi:filter-variant',label:t('filter.configuration'),schema:[{name:'filter_entity',label:t('filter.entity'),selector:{select:{options:entityOptions,mode:'dropdown'}}},{name:'filter_status',label:t('filter.status'),selector:{select:{options:[{value:'*',label:t('filter.all')},{value:'active',label:t('status.active')},{value:'inactive',label:t('status.disabled')}],mode:'dropdown'}}},{name:'filter_type',label:t('filter.type'),selector:{select:{options:domainOptions,mode:'dropdown'}}},{name:'filter_area',label:t('filter.area'),selector:{select:{options:areaOptions,mode:'dropdown'}}},{name:'filter_floor',label:t('filter.floor'),selector:{select:{options:floorOptions,mode:'dropdown'}}},{name:'filter_group',label:t('filter.group'),selector:{select:{options:groupOptions,mode:'dropdown'}}},{name:'filter_label',label:t('filter.label'),selector:{select:{options:labelOptions,mode:'dropdown'}}},{name:'allow_filter_changes',label:t('filter.allow_changes'),selector:{boolean:{}}}]});
    form.computeLabel=schema=>schema.label||schema.name;
    form.addEventListener('value-changed',ev=>{ev.stopPropagation();const value=ev.detail.value,config={...this.config,title:value.title||'Zeitplan'};if(['calendar','schedules','entities'].includes(cardView)){config.default_filters={entity:value.filter_entity||'*',status:value.filter_status||'*',type:value.filter_type||'*',area:value.filter_area||'*',floor:value.filter_floor||'*',group:value.filter_group||'*',label:value.filter_label||'*'};config.allow_filter_changes=value.allow_filter_changes!==false;}this.config=config;this.dispatchEvent(new CustomEvent('config-changed',{detail:{config},bubbles:true,composed:true}));});
  }
}
if(!customElements.get('zeitplan-card-editor'))customElements.define('zeitplan-card-editor',ZeitplanCardEditor);

class ZeitplanAutomationsCard extends ZeitplanCard {
  static getConfigElement() { return document.createElement('zeitplan-card-editor'); }
  static getStubConfig() { return {title:'Zeitplan – Automationen'}; }
  async refresh() {
    try {
      const result=await Promise.all([this.ws({type:'zeitplan/list'}),this.ws({type:'zeitplan/automation/list'})]);
      this.data=result[0];this.automations=result[1]||[];
      const profile=this.data?.access_profile||{},permissions=profile.permissions||{},isAdmin=profile.admin||false;
      this._accessPermissions={canCreate:isAdmin||!!permissions.create,canEdit:isAdmin||!!permissions.edit,canDelete:isAdmin||!!permissions.delete,canToggle:isAdmin||!!permissions.toggle};
      if(this.querySelector('dialog[open]')){this._pendingRender=true;return;}
      this._pendingRender=false;this.renderAutomations();
    } catch(error) {
      this.innerHTML='<ha-card><div class="zp-error">'+esc(this.t('automation.admin_required'))+'</div></ha-card>';
    }
  }
  buildTargetFloorHtml(targets) {
    if (!targets || !targets.length) return '';
    const data = this.data || {};
    const entityFloors = data.entity_floors || {};
    const entityAreas  = data.entity_areas  || {};
    const floorNames = new Map((data.floors || []).map(f => [f.floor_id, f.name]));
    const areaNames  = new Map((data.areas  || []).map(a => [a.area_id,  a.name]));
    const states = this._hass?.states || {};
    // Gruppieren
    const floorGroups = new Map();
    targets.forEach(t => {
      const id      = t.entity_id || null;
      const floorId = (id ? entityFloors[id] : null) || '__no_floor__';
      const areaId  = (id ? entityAreas[id]  : null) || '__no_area__';
      if (!floorGroups.has(floorId)) floorGroups.set(floorId, new Map());
      const areaMap = floorGroups.get(floorId);
      if (!areaMap.has(areaId)) areaMap.set(areaId, []);
      areaMap.get(areaId).push(t);
    });
    // Fallback: alle ungroupiert → flache Liste wie bisher
    const isFlat = floorGroups.size === 1 && floorGroups.has('__no_floor__');
    if (isFlat) return '<div class="targets">'+targets.map(t=>'<div class="target">'+this.targetValueHtml(t)+'</div>').join('')+'</div>';
    // Gruppierte Darstellung
    const floorEntries = [...floorGroups.entries()].sort((a,b)=>{
      if(a[0]==='__no_floor__') return 1; if(b[0]==='__no_floor__') return -1; return 0;
    });
    return floorEntries.map(([floorId,areaMap])=>{
      const floorLabel = floorId==='__no_floor__' ? '' : (floorNames.get(floorId)||floorId);
      const areaEntries = [...areaMap.entries()].sort((a,b)=>{
        if(a[0]==='__no_area__') return 1; if(b[0]==='__no_area__') return -1; return 0;
      });
      const areaHtml = areaEntries.map(([areaId,ts])=>{
        const areaLabel = areaId==='__no_area__' ? '' : (areaNames.get(areaId)||areaId);
        const entitiesHtml = ts.map(t=>{
          const name = t.entity_id
            ? (states[t.entity_id]?.attributes?.friendly_name || t.entity_id)
            : (t.label_id ? '🏷 '+esc(t.label_id) : '?');
          return '<div class="zp-target-group-entity"><span class="zp-tg-name">'+esc(name)+'</span><span class="zp-tg-action">'+this.targetValueHtml(t)+'</span></div>';
        }).join('');
        return '<div class="zp-target-group-area">'+(areaLabel?'<div class="zp-target-group-area-label">'+esc(areaLabel)+'</div>':'')+'<div class="zp-target-group-entities">'+entitiesHtml+'</div></div>';
      }).join('');
      if (!floorLabel) return areaHtml;
      return '<details class="zp-target-group-floor" open><summary>'+esc(floorLabel)+'</summary>'+areaHtml+'</details>';
    }).join('');
  }
  renderAutomations() {
    const schedules=this.data?.schedules||[], automations=this.automations||[];
    const p=this._accessPermissions||{};

    // ── Zeitgesteuerte Automationen: Akkordeon wie scheduleHtml() ──
    const scheduleRows=schedules.map(s=>{
      const timeIcon=s.time_type==='fixed'?'◷':s.time_type==='sunset'?'☾':'☀';
      const timeLabel=s.time_type==='fixed'?this.t('editor.time'):s.time_type==='sunset'?this.t('schedule.sunset'):this.t('schedule.sunrise');
      const timeValue=s.time_type==='fixed'?(s.time||'—'):(timeLabel+' '+(Number(s.offset)>0?'+':'')+(s.offset||0)+' Min.');
      const weekdayIndexes=Array.isArray(s.weekdays)?s.weekdays:[];
      const repeatLabel=this.t('schedule.repeat',{count:s.interval_weeks||1});
      const annualSeasonDay=(this.data?.season_days||[]).find(d=>d.id===s.season_day_id);
      const annualPreview=(this.data?.season_preview||[]).find(d=>d.id===s.season_day_id);
      const annualDisplay=s.annual_mode==='fixed'&&s.annual_date?s.annual_date.split('-').reverse().join('.'):annualSeasonDay?.name||s.season_day_id||this.t('schedule.annual');
      const weekdayHtml=s.repeat_type==='once'
        ?'<div class="zp-weekdays zp-once"><span class="zp-once-date">▣ '+esc(s.start_date||this.t('schedule.open_date'))+'</span></div>'
        :s.repeat_type==='annual'
          ?'<div class="zp-weekdays zp-once"><span class="zp-once-date">↻ '+esc(annualDisplay)+'</span></div><span class="zp-repeat-label">'+esc(this.t('schedule.annual'))+(s.annual_mode==='fixed'?'':annualPreview?.date?' · '+esc(annualPreview.date):'')+'</span>'
          :'<div class="zp-weekdays">'+this.weekdayShortLabels().map((day,i)=>'<span class="zp-weekday'+(weekdayIndexes.includes(i)?' active':'')+'" >'+day+'</span>').join('')+'</div><span class="zp-repeat-label">'+esc(repeatLabel)+'</span>';
      const next=(this.data?.upcoming||[]).find(e=>e.schedule_id===s.id);
      const nextHtml=next?'<div class="muted-note">⏭ '+esc(new Date(next.at).toLocaleString(this.getLocale()))+'</div>':'';
      const targets=(s.targets||[]);
      const targetsHtml=this.buildTargetFloorHtml(targets);
      const conditionBadges=this.conditionBadges(s);
      const actions=(p.canToggle?'<button class="toggle" data-toggle-schedule="'+esc(s.id)+'">'+(s.enabled?this.t('schedule.disable'):this.t('schedule.enable'))+'</button>':'')+(p.canEdit?'<button data-edit-schedule="'+esc(s.id)+'">'+esc(this.t('automation.edit'))+'</button>':'')+(p.canDelete?'<button class="danger" data-delete-schedule="'+esc(s.id)+'">'+esc(this.t('automation.delete'))+'</button>':'');
      const content='<section class="item" data-id="'+esc(s.id)+'"><div class="head"><span class="name">'+esc(s.name)+'</span><span class="muted">'+(s.enabled?'● Aktiv':'○ Deaktiviert')+'</span></div><div class="zp-schedule-meta"><div class="zp-schedule-time"><span class="zp-time-icon" aria-hidden="true">'+timeIcon+'</span><span class="zp-time-copy"><small>'+esc(timeLabel)+'</small><b>'+esc(timeValue)+'</b></span></div><div class="zp-schedule-repeat">'+weekdayHtml+'</div></div>'+targetsHtml+(conditionBadges?'<div class="zp-condition-icons">'+conditionBadges+'</div>':'')+nextHtml+(actions?'<div class="actions">'+actions+'</div>':'')+'</section>';
      const iconBadges=conditionBadges?'<span class="zp-accordion-condition-icons">'+conditionBadges+'</span>':'';
      return '<details class="zp-schedule-accordion" data-disclosure-key="sched:'+esc(s.id)+'"><summary><span class="zp-accordion-title">'+esc(s.name)+'</span><span class="zp-accordion-meta">'+(s.enabled?'● Aktiv':'○ Deaktiviert')+'</span>'+iconBadges+'<span class="zp-accordion-chevron" aria-hidden="true">⌄</span></summary><div class="zp-schedule-accordion-content">'+content+'</div></details>';
    }).join('');

    // ── Ereignis-Automationen: kompaktes Akkordeon mit Auslöser, Ziele, Status ──
    const eventRows=automations.map(item=>{
      const trigger=(item.triggers||[])[0]||{},c=trigger.config||{};
      const triggerLabels={state:this.t('automation.trigger_state'),numeric_state:this.t('automation.trigger_sensor'),presence:this.t('automation.trigger_presence')};
      const triggerIcon={state:'🔗',numeric_state:'📊',presence:'🏠'}[trigger.type]||'⚡';
      const triggerDetail=trigger.type==='state'?(c.entity_id+' · '+(c.from||'*')+' → '+(c.to||'*')):trigger.type==='numeric_state'?(c.entity_id+' · '+(c.above!==undefined?'>'+c.above:'<'+c.below)):trigger.type==='presence'?(c.entity_id+' · '+c.event):trigger.type;
      const targets=(item.targets||[]);
      const conditionBadges=this.conditionBadges(item);
      const actions=(p.canToggle?'<button data-toggle-automation="'+esc(item.id)+'">'+(item.enabled?this.t('schedule.disable'):this.t('schedule.enable'))+'</button>':'')+(p.canEdit?'<button data-edit-automation="'+esc(item.id)+'">'+esc(this.t('automation.edit'))+'</button>':'')+(p.canDelete?'<button class="danger" data-delete-automation="'+esc(item.id)+'">'+esc(this.t('automation.delete'))+'</button>':'');
      // ── Detailansicht analog zu EntitiesCard ──
      const eventTriggerCards=(item.triggers||[]).map(tr=>{
        const c=tr.config||{},type=tr.type||'';
        const ids=[...new Set([...(c.entity_ids||[]),c.entity_id].filter(id=>typeof id==='string'&&id.includes('.')))];
        const weekdayNames=this.weekdayShortLabels();
        const weekdayHtml=Array.isArray(c.weekdays)?'<div class="used-event-weekdays">'+weekdayNames.map((day,idx)=>'<span class="'+(c.weekdays.includes(idx)?'active':'')+'" >'+day+'</span>').join('')+'</div>':'';
        const entityChip=id=>'<span class="used-event-entity-chip"><span class="used-event-entity-icon">'+(id.startsWith('person.')?'👤':id.startsWith('device_tracker.')?'📱':'◉')+'</span><span>'+esc(this.stateName(id))+'</span></span>';
        if(type==='presence'){
          const presenceEvents={arrival:['Ankunft','⌂'],departure:['Abfahrt','↗'],any_arrival:['Jede Ankunft','⌂'],any_departure:['Jede Abfahrt','↗'],first_arrival:['Erste Person kommt nach Hause','①'],last_departure:['Letzte Person geht','②'],enter_zone:['Zone betreten','⊕'],leave_zone:['Zone verlassen','⊖'],zone_change:['Zonenwechsel','⇄']};
          const ev=presenceEvents[c.event]||[c.event||'Anwesenheitsereignis','⌖'];
          const zones=[...(c.zone_entity_ids||[]),c.zone_entity_id].filter((id,i,all)=>id&&all.indexOf(id)===i);
          const zoneRows=zones.length?'<div class="used-event-subrow"><small>Betroffene Zonen</small><div class="used-event-chip-list">'+zones.map(id=>'<span class="used-event-zone-chip">⌖ '+esc(this.stateName(id))+'</span>').join('')+'</div></div>':'';
          const perEntityZones=c.event==='zone_change'?Object.entries(c.entity_zones||{}).map(([id,z])=>'<div class="used-event-zone-mapping"><b>'+esc(this.stateName(id))+'</b><span>Ankunft: '+esc(z.arrival_zone_entity_id?this.stateName(z.arrival_zone_entity_id):'beliebige Zone')+'</span><span>Abfahrt: '+esc(z.leave_zone_entity_id?this.stateName(z.leave_zone_entity_id):'beliebige Zone')+'</span></div>').join(''):'';
          return '<article class="used-event-trigger-card presence"><div class="used-event-trigger-heading"><span class="used-event-trigger-icon">'+ev[1]+'</span><span><small>ANWESENHEITSEREIGNIS</small><b>'+esc(ev[0])+'</b></span></div><div class="used-event-chip-list">'+ids.map(entityChip).join('')+'</div>'+zoneRows+(perEntityZones?'<div class="used-event-subrow"><small>Zonen je Person</small>'+perEntityZones+'</div>':'')+weekdayHtml+'</article>';
        }
        const entityRows=ids.map(id=>{
          const raw=Object.entries(c.entity_configs||{}).find(([eid])=>eid===id)?.[1]??c;
          const rules=(Array.isArray(raw)?raw:[raw]).filter(Boolean).map(rule=>{
            const attribute=rule.attribute?' · Attribut: '+rule.attribute:'';
            let description='';
            if(rule.type==='numeric_state'||type==='numeric_state')description=rule.above!==undefined?'Wert über '+rule.above:rule.below!==undefined?'Wert unter '+rule.below:rule.equal!==undefined?'Wert gleich '+rule.equal:'Numerische Änderung';
            else if(rule.changed)description='Jede Zustandsänderung';
            else if(rule.from!==undefined&&rule.to!==undefined)description=rule.from+' → '+rule.to;
            else if(rule.to!==undefined)description='Wechselt zu „'+rule.to+'"';
            else if(rule.from!==undefined)description='Wechselt von „'+rule.from+'"';
            else description='Zustandsänderung';
            if(rule.hysteresis)description+=' · Hysterese '+rule.hysteresis;
            return '<span class="used-event-rule-chip">'+esc(description+attribute)+'</span>';
          }).join('');
          return '<div class="used-event-entity-rule"><div class="used-event-entity-name">'+entityChip(id)+'</div><div class="used-event-rule-list">'+(rules||'<span class="used-event-rule-chip">Zustandsänderung</span>')+'</div></div>';
        }).join('');
        const triggerTitle=type==='numeric_state'?'Sensorwert':type==='state'?'Gerätezustand':type||'Auslöser';
        return '<article class="used-event-trigger-card device"><div class="used-event-trigger-heading"><span class="used-event-trigger-icon">'+(type==='numeric_state'?'↗':'◉')+'</span><span><small>GERÄTE- & SENSOR-AUSLÖSER</small><b>'+esc(triggerTitle)+'</b></span></div><div class="used-event-entity-rules">'+entityRows+'</div>'+weekdayHtml+'</article>';
      }).join('');
      const eventActionCards=(item.actions||[]).map((action,idx)=>{
        const cfg=action.config||{},tgt=cfg.target||(cfg.entity_id?{entity_id:cfg.entity_id,service:(cfg.domain||'homeassistant')+'.'+(cfg.service||'turn_on'),service_data:cfg.service_data||{}}:null)||{};
        const entityIds=[...(Array.isArray(tgt.entity_ids)?tgt.entity_ids:[]),tgt.entity_id].filter((id,i,all)=>typeof id==='string'&&all.indexOf(id)===i);
        const targetHtml=tgt.label_id?this.targetValueHtml({label_id:tgt.label_id,label_actions:tgt.label_actions,service:tgt.service}):entityIds.length?entityIds.map(id=>this.targetValueHtml({entity_id:id,service:tgt.service||cfg.service||'',service_data:tgt.service_data||cfg.service_data||{},value_label:tgt.value_label})).join(''):'<div class="used-event-action-fallback">'+esc(tgt.service||cfg.service||action.type||'Aktion')+'</div>';
        return '<div class="used-event-action-card"><span class="used-event-step">'+(idx+1)+'</span><div class="used-event-action-content"><small>AKTION</small>'+targetHtml+'</div></div>';
      }).join('');
      const haCondListD=Array.isArray(item.conditions)?item.conditions:(item.conditions?[item.conditions]:[]);
      const conditionTypeLabelsD={state:'Zustand',numeric_state:'Zahlenwert',template:'Template',zone:'Zone',home:'Zuhause',away:'Abwesend',time:'Zeitfenster',sun:'Sonnenstand',binary:'Binärsensor'};
      const eventConditionCards=haCondListD.length?haCondListD.map((c,ci)=>{const t=c.condition||c.type||'?';const lbl=conditionTypeLabelsD[t]||t;const ent=c.entity_id?(' · '+this.stateName(c.entity_id)):'';const st=c.state!==undefined?' = '+c.state:'';const ab=c.above!==undefined?' > '+c.above:'';const bl=c.below!==undefined?' < '+c.below:'';return '<div class="used-event-condition-card"><span class="used-event-condition-icon">◇</span><span>'+(ci+1)+'. '+esc(lbl+ent+st+ab+bl)+'</span></div>';}).join(''):'';
      const eventExecution=item.execution||{},evtWindow=eventExecution.time_window;
      const eventExecutionBits=[evtWindow?'Zeitfenster '+evtWindow.start+'–'+evtWindow.end:'',eventExecution.cooldown_seconds?'Pause '+eventExecution.cooldown_seconds+' s':'',eventExecution.max_runs?'Max. '+eventExecution.max_runs+' / '+(eventExecution.period||'Zeitraum'):''].filter(Boolean);
      const eventExecutionHtml=eventExecutionBits.length?'<div class="used-event-execution">'+eventExecutionBits.map(b=>'<span>'+esc(b)+'</span>').join('')+'</div>':'';
      const content='<div class="used-series-content used-automation-details used-event-details">'
        +'<section class="used-event-section"><h5><span>⌖</span> '+esc(this.t('automation.step_trigger'))+'</h5><div class="used-event-trigger-list">'+(eventTriggerCards||'<p class="used-event-empty">—</p>')+'</div></section>'
        +'<section class="used-event-section"><h5><span>⚡</span> '+esc(this.t('automation.step_actions'))+'</h5><div class="used-event-action-list">'+(eventActionCards||'<p class="used-event-empty">Keine Aktionen hinterlegt</p>')+'</div></section>'
        +'<section class="used-event-section"><h5><span>◇</span> '+esc(this.t('automation.conditions'))+'</h5><div class="used-event-condition-list">'+(eventConditionCards||'<p class="used-event-empty">Keine zusätzlichen Bedingungen</p>')+'</div></section>'
        +eventExecutionHtml
        +(actions?'<div class="actions zp-event-detail-actions">'+actions+'</div>':'')
        +'</div>';
      const iconBadges=conditionBadges?'<span class="zp-accordion-condition-icons">'+conditionBadges+'</span>':'';
      return '<details class="zp-schedule-accordion" data-disclosure-key="auto:'+esc(item.id)+'"><summary><span class="zp-accordion-title">'+esc(item.name)+'</span><span class="zp-accordion-meta">'+(item.enabled?'● Aktiv':'○ Deaktiviert')+'</span>'+iconBadges+'<span class="zp-accordion-chevron" aria-hidden="true">⌄</span></summary><div class="zp-schedule-accordion-content">'+content+'</div></details>';
    }).join('');
    this.innerHTML='<ha-card><header class="zp-automation-head"><div><h2>'+esc(this.config?.title||this.t('automation.title'))+'</h2><p>'+esc(this.t('automation.description'))+'</p></div><div class="zp-automation-actions"><button id="automation-reload">'+esc(this.t('automation.reload'))+'</button><button class="primary" id="automation-create">＋ '+esc(this.t('wizard.title'))+'</button></div></header><section class="zp-automation-section"><div class="zp-automation-section-head"><h3>'+esc(this.t('automation.time_section'))+'</h3></div>'+(scheduleRows||'<p class="muted">'+esc(this.t('automation.empty_time'))+'</p>')+'</section><section class="zp-automation-section"><div class="zp-automation-section-head"><h3>'+esc(this.t('automation.event_section'))+'</h3></div>'+(eventRows||'<p class="muted">'+esc(this.t('automation.empty_event'))+'</p>')+'</section><dialog id="dialog" class="dialog"></dialog><dialog id="entityPicker" class="dialog entity-picker-dialog"></dialog><dialog id="event-dialog" class="dialog zp-event-dialog"></dialog></ha-card>';
    const style=document.createElement('style');
    style.textContent=(":host .zp-creation-wizard{width:min(520px,calc(100vw - 24px));border:1px solid var(--zp-border-color);border-radius:16px;padding:0;color:var(--primary-text-color);background:var(--card-background-color)}:host .zp-wizard-content{padding:18px}:host .zp-wizard-choices{display:grid;gap:10px}:host .zp-wizard-choices label{display:flex;align-items:flex-start;gap:10px;padding:13px;border:1px solid var(--zp-border-color);border-radius:12px;cursor:pointer}:host .zp-wizard-choices label:has(input:checked){border-color:var(--primary-color);background:var(--zp-card-background-secondary)}:host .zp-wizard-choices span{display:grid;gap:4px}:host .zp-wizard-choices small{color:var(--secondary-text-color)}:host .zp-wizard-category-list{display:grid;gap:8px}:host .zp-wizard-category{display:flex;align-items:center;gap:10px;padding:12px;border:1px solid var(--zp-border-color);border-radius:12px;cursor:pointer}:host .zp-wizard-category:has(input:checked){border-color:var(--primary-color);background:var(--zp-card-background-secondary)}:host .zp-wizard-category>span:last-child{display:grid;gap:3px}:host .zp-wizard-category small{color:var(--secondary-text-color)}:host .zp-wizard-category-icon{display:grid;place-items:center;flex:0 0 34px;height:34px;border-radius:10px;background:var(--zp-card-background-secondary);font-size:21px}:host #wizard-schedule-trigger,:host #wizard-event-trigger{display:grid;gap:10px}:host .zp-creation-wizard .zp-event-footer{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}"+CARD_STYLES+CARD_DESIGN_SYSTEM+`:host .zp-target-group-floor{margin:6px 0 2px;border:1px solid var(--zp-border-color);border-radius:10px;overflow:hidden}:host .zp-target-group-floor>summary{display:flex;align-items:center;gap:8px;padding:8px 12px;cursor:pointer;list-style:none;background:var(--zp-card-background-secondary);font-size:12px;font-weight:600}:host .zp-target-group-floor>summary::-webkit-details-marker{display:none}:host .zp-target-group-floor>summary::before{content:'›';font-size:16px;transition:transform .15s;flex-shrink:0}:host .zp-target-group-floor[open]>summary::before{transform:rotate(90deg)}:host .zp-target-group-area{border-top:1px solid var(--zp-border-color);padding:4px 10px 6px 10px}:host .zp-target-group-area-label{font-size:11px;font-weight:600;color:var(--zp-text-secondary);padding:4px 0 2px;letter-spacing:.03em}:host .zp-target-group-entities{display:grid;gap:4px}:host .zp-target-group-entity{display:flex;align-items:center;gap:8px;padding:5px 4px;font-size:12px}:host .zp-target-group-entity .zp-tg-name{flex:1;min-width:0;overflow-wrap:anywhere}:host .zp-target-group-entity .zp-tg-action{color:var(--zp-text-secondary);font-size:11px;white-space:nowrap}`+':host .zp-event-detail-actions{padding:10px 14px 4px;display:flex;gap:6px;flex-wrap:wrap;border-top:1px solid var(--zp-border-color)}'
      +':host .used-event-details{padding:14px;gap:16px;background:var(--zp-card-background)}'
      +':host .used-event-section{display:grid;gap:9px}'
      +':host .used-event-section h5{display:flex;align-items:center;gap:8px;margin:0;font-size:12px;font-weight:750;letter-spacing:.045em;text-transform:uppercase;color:var(--zp-text-secondary)}'
      +':host .used-event-section h5>span{display:grid;place-items:center;width:25px;height:25px;border-radius:8px;background:var(--zp-card-background-secondary);font-size:15px;color:var(--primary-color)}'
      +':host .used-event-trigger-list,:host .used-event-action-list,:host .used-event-condition-list{display:grid;gap:8px}'
      +':host .used-event-trigger-card{display:grid;gap:10px;padding:12px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background-secondary)}'
      +':host .used-event-trigger-heading{display:flex;align-items:center;gap:10px}'
      +':host .used-event-trigger-icon{display:grid;place-items:center;flex:0 0 34px;height:34px;border-radius:10px;background:var(--zp-card-background);font-size:19px;color:var(--primary-color)}'
      +':host .used-event-trigger-heading>span:last-child{display:grid;gap:2px}'
      +':host .used-event-trigger-heading small{font-size:9px;font-weight:750;letter-spacing:.07em;color:var(--zp-text-secondary)}'
      +':host .used-event-trigger-heading b{font-size:13px}'
      +':host .used-event-chip-list,:host .used-event-rule-list,:host .used-event-weekdays{display:flex;flex-wrap:wrap;gap:6px}'
      +':host .used-event-entity-chip,:host .used-event-zone-chip,:host .used-event-rule-chip,:host .used-event-execution>span{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:6px 9px;border:1px solid var(--zp-border-color);border-radius:8px;background:var(--zp-card-background);font-size:11px;overflow-wrap:anywhere}'
      +':host .used-event-entity-icon{font-size:13px}'
      +':host .used-event-weekdays span{display:grid;place-items:center;min-width:28px;height:25px;padding:0 5px;border-radius:7px;background:var(--zp-card-background);color:var(--zp-text-secondary);font-size:10px}'
      +':host .used-event-weekdays span.active{background:var(--primary-color);color:var(--text-primary-color,#fff);font-weight:750}'
      +':host .used-event-subrow{display:grid;gap:6px}'
      +':host .used-event-subrow>small{font-size:10px;font-weight:700;color:var(--zp-text-secondary)}'
      +':host .used-event-entity-rules{display:grid;gap:9px}'
      +':host .used-event-entity-rule{display:grid;gap:6px;padding-top:8px;border-top:1px solid var(--zp-border-color)}'
      +':host .used-event-entity-rule:first-child{padding-top:0;border-top:0}'
      +':host .used-event-action-card{display:flex;align-items:flex-start;gap:9px;padding:10px;border:1px solid var(--zp-border-color);border-radius:11px;background:var(--zp-card-background-secondary)}'
      +':host .used-event-step{display:grid;place-items:center;flex:0 0 23px;height:23px;border-radius:7px;background:var(--zp-card-background);font-size:11px;font-weight:750;color:var(--zp-text-secondary)}'
      +':host .used-event-action-content{display:grid;gap:6px;min-width:0;flex:1}'
      +':host .used-event-action-content>small{font-size:9px;font-weight:750;letter-spacing:.07em;color:var(--zp-text-secondary)}'
      +':host .used-event-action-fallback,:host .used-event-condition-card{padding:9px 11px;border:1px solid var(--zp-border-color);border-radius:9px;background:var(--zp-card-background-secondary);font-size:12px}'
      +':host .used-event-condition-card{display:flex;align-items:flex-start;gap:9px;line-height:1.45}'
      +':host .used-event-condition-icon{font-size:17px;color:var(--primary-color)}'
      +':host .used-event-empty{margin:0;padding:8px 10px;color:var(--zp-text-secondary);font-size:12px}'
      +':host .used-event-execution{display:flex;flex-wrap:wrap;gap:6px;padding-top:2px}'
      +':host .used-event-zone-mapping{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:4px 10px;padding:8px 10px;border-radius:9px;background:var(--zp-card-background);font-size:11px}'
      +':host .used-event-zone-mapping b{grid-column:1/-1}'
      +':host .used-automation-details{display:grid;gap:10px}'
      +':host .zp-schedule-accordion-content .used-event-details{border-top:1px solid var(--zp-border-color)}'
      +':host .zp-action-entity-tree{display:grid;gap:8px;margin:12px 0;max-height:52vh;overflow:auto}:host .zp-action-tree-floor,:host .zp-action-tree-room{border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background);overflow:hidden}:host .zp-action-tree-floor>summary,:host .zp-action-tree-room>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px;cursor:pointer;list-style:none}:host .zp-action-tree-floor>summary::-webkit-details-marker,:host .zp-action-tree-room>summary::-webkit-details-marker{display:none}:host .zp-action-tree-floor>summary:before,:host .zp-action-tree-room>summary:before{content:\'›\';font-size:20px;transition:transform .15s}:host .zp-action-tree-floor[open]>summary:before,:host .zp-action-tree-room[open]>summary:before{transform:rotate(90deg)}:host .zp-action-tree-floor>summary small,:host .zp-action-tree-room>summary small{color:var(--zp-text-secondary)}:host .zp-action-tree-rooms{display:grid;gap:7px;padding:0 8px 8px 18px}:host .zp-action-tree-entities{display:grid;gap:5px;padding:0 8px 8px 16px}:host .zp-action-tree-entity{display:flex;align-items:center;gap:9px;padding:9px;border-radius:10px;background:var(--zp-card-background-secondary);cursor:pointer}:host .zp-action-tree-entity input{width:18px;height:18px;flex:0 0 18px;accent-color:var(--zp-primary-color)}:host .zp-action-tree-entity ha-icon{flex:0 0 20px;color:var(--zp-text-secondary)}:host .zp-action-tree-entity-copy{display:grid;gap:2px;min-width:0;flex:1}:host .zp-action-tree-entity-copy b{font-size:13px}:host .zp-action-tree-entity-copy small{font-size:11px;color:var(--zp-text-secondary);overflow-wrap:anywhere}:host .zp-action-tree-entity.selected{outline:1px solid var(--zp-primary-color)}:host .zp-target-selection-tree{display:grid;gap:10px}:host .zp-target-selection-tree[hidden]{display:none!important}:host .zp-target-selection-floor{border:1px solid var(--zp-border-color);border-radius:12px;overflow:hidden}:host .zp-target-selection-floor.has-selected-entity>summary b,:host .zp-target-selection-room.has-selected-entity>.zp-target-selection-room-head b{color:var(--zp-primary-color);font-weight:700}:host .zp-target-selection-floor>summary{display:flex;justify-content:space-between;align-items:center;padding:12px;cursor:pointer;list-style:none}:host .zp-target-selection-floor>summary::-webkit-details-marker{display:none}:host .zp-target-selection-floor>summary small{color:var(--zp-text-secondary)}:host .zp-target-selection-rooms{display:grid;gap:8px;padding:0 10px 10px}:host .zp-target-selection-room{border-top:1px solid var(--zp-border-color);padding-top:8px}:host .zp-target-selection-room-head{display:flex;align-items:center;gap:9px;padding:8px 2px;cursor:pointer;list-style:none}:host .zp-target-selection-room-head::-webkit-details-marker{display:none}:host .zp-target-selection-room-head:before{content:\'›\';font-size:20px;transition:transform .15s}:host .zp-target-selection-room[open]>.zp-target-selection-room-head:before{transform:rotate(90deg)}:host .zp-target-selection-room-head small{margin-left:auto;color:var(--zp-text-secondary)}:host .zp-target-selection-entity input{width:18px;height:18px;accent-color:var(--zp-primary-color)}:host .zp-target-selection-room-head small{margin-left:auto;color:var(--zp-text-secondary)}:host .zp-target-selection-entities{display:grid;gap:4px;padding:4px 0 4px 22px}:host .zp-target-selection-entity{display:flex;align-items:center;gap:9px;padding:8px;border-radius:9px;background:var(--zp-card-background-secondary);cursor:pointer}:host .zp-target-selection-entity span{flex:1;min-width:0}:host .zp-target-selection-entity small{color:var(--zp-text-secondary);font-size:11px}:host .zp-target-selection-labels .zp-target-selection-entities{padding:10px}:host .label-actions{display:block;width:100%;min-width:0}.label-domain-action{display:block;width:100%;min-width:0;box-sizing:border-box}.label-action-editor{display:flex;flex-direction:column;align-items:stretch;min-width:0}.label-action-editor .action-choice{display:flex;flex-wrap:wrap;gap:8px;min-width:0}.label-action-editor .value-area{width:100%;min-width:0}.label-no-action{display:block;width:100%;max-width:100%;box-sizing:border-box;margin:8px 0 0;position:static}.label-details{clear:both;position:relative;display:block;width:100%;min-width:0;box-sizing:border-box;margin:16px 0 0;padding:12px;border:1px solid var(--zp-border-color);border-radius:12px;background:var(--zp-card-background-secondary)}.label-details>summary{cursor:pointer;font-weight:600;min-height:36px;display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;line-height:1.35;overflow-wrap:anywhere;list-style:none}.label-details>summary::-webkit-details-marker{display:none}.label-details>.muted-note{margin:8px 0 12px}.label-entity-overrides{display:grid;gap:10px}.label-entity-override{border:1px solid var(--zp-border-color);border-radius:10px;padding:10px;background:var(--card-background-color)}.label-entity-heading{display:grid;gap:2px;margin-bottom:8px}.label-entity-heading small{color:var(--zp-text-secondary);font-size:11px;overflow-wrap:anywhere}.label-entity-override>.label-entity-custom{margin-top:10px}.label-domain-action{padding:10px 0;border-bottom:1px solid var(--zp-border-color)}.label-domain-action>label{font-weight:600}.label-action-editor{margin-top:6px}.label-no-action{margin-top:6px}.label-no-action.selected{border-color:var(--zp-primary-color);background:var(--zp-primary-color);color:var(--zp-text-on-primary)}'+':host .zp-automation-head,:host .zp-automation-section-head,:host .zp-automation-row,:host .zp-automation-actions{display:flex;align-items:center;justify-content:space-between;gap:10px}:host .zp-automation-head{padding:18px var(--zp-space);border-bottom:1px solid var(--zp-border-color)}:host .zp-automation-head h2{margin:0;font-size:19px}:host .zp-automation-head p{margin:5px 0 0;color:var(--zp-text-secondary);font-size:13px}:host .zp-automation-section{padding:14px var(--zp-space);border-bottom:1px solid var(--zp-border-color)}:host .zp-automation-section-head{margin-bottom:10px}:host .zp-automation-section-head h3{margin:0;font-size:15px}:host .zp-automation-row{padding:11px 0;border-top:1px solid var(--zp-border-color)}:host .zp-automation-row>div:first-child{display:grid;gap:4px;min-width:0}:host .zp-automation-row small{color:var(--zp-text-secondary);font-size:12px;overflow-wrap:anywhere}:host .zp-automation-actions{justify-content:flex-end;flex-wrap:wrap}:host .zp-event-dialog{width:min(640px,calc(100vw - 24px))}:host .zp-event-dialog label{display:block;margin:12px 0 5px;font-size:12px;font-weight:600;color:var(--zp-text-secondary)}:host .zp-event-dialog input,:host .zp-event-dialog select,:host .zp-event-dialog textarea{box-sizing:border-box;width:100%;min-height:40px;padding:8px 10px;border:1px solid var(--zp-border-color);border-radius:9px;background:var(--zp-card-background);color:var(--zp-text-primary)}:host .zp-event-dialog .zp-event-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}:host .zp-event-dialog .zp-event-footer{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}:host .zp-event-dialog .target-edit{display:grid;gap:7px;padding:12px;margin:9px 0;border:1px solid var(--zp-border-color);border-radius:10px}:host .zp-event-dialog .target-edit-head,:host .zp-event-dialog .zp-action-order{display:flex;align-items:center;justify-content:space-between;gap:6px}:host .zp-event-dialog .zp-action-order button{min-width:32px;padding:4px}@media(max-width:520px){:host .zp-automation-row{align-items:flex-start;flex-direction:column}:host .zp-event-dialog .zp-event-grid{grid-template-columns:1fr}}').replaceAll(':host([',CARD_HOST_SELECTOR+'[').replaceAll(':host',CARD_HOST_SELECTOR);
    this.append(style);
    this.querySelector('#automation-reload').onclick=()=>this.refresh();
    this.querySelector('#automation-create').onclick=()=>this.openCreationWizard();
    this.querySelectorAll('[data-edit-schedule]').forEach(b=>b.onclick=()=>this.openEditor(schedules.find(x=>x.id===b.dataset.editSchedule)));
    this.querySelectorAll('[data-edit-automation]').forEach(b=>b.onclick=()=>this.openEventEditor(automations.find(x=>x.id===b.dataset.editAutomation)));
    this.querySelectorAll('[data-delete-automation]').forEach(b=>b.onclick=async()=>{const item=automations.find(x=>x.id===b.dataset.deleteAutomation);if(!item||!confirm(this.t('automation.confirm_delete',{name:item.name})))return;try{await this.ws({type:'zeitplan/automation/delete',automation_id:item.id});await this.refreshAll();}catch(e){alert(this.t('automation.save_error',{error:e.message}));}});
    this.querySelectorAll('[data-toggle-automation]').forEach(b=>b.onclick=async()=>{const item=automations.find(x=>x.id===b.dataset.toggleAutomation);if(!item)return;try{await this.ws({type:'zeitplan/automation/toggle',automation_id:item.id,enabled:!item.enabled});await this.refresh();}catch(e){alert(this.t('error.toggle',{error:e.message}));}});
    this.querySelector('#dialog').addEventListener('close',()=>{if(this._pendingRender){this._pendingRender=false;this.refresh();}});
  }
  async refreshAll(){await refreshAllZeitplanCards();await this.refresh();}
}
if(!customElements.get('zeitplan-automations-card'))customElements.define('zeitplan-automations-card',ZeitplanAutomationsCard);
window.customCards=window.customCards||[];
window.customCards.push({type:'zeitplan-calendar-card',name:'Zeitplan – Kalender',description:'Hauptkarte: zentrale Kalenderansicht zum Anzeigen, Erstellen und Verwalten deiner Zeitpläne.'});
window.customCards.push({type:'zeitplan-entities-card',name:'Zeitplan – Übersicht – Verwendete Entitäten',description:'Übersicht: zeigt Automationen nach Ziel- und Auslöser-Entitäten mit aufklappbaren Details.'});
window.customCards.push({type:'zeitplan-schedules-card',name:'Zeitplan – Übersicht – Alle Zeitpläne',description:'Übersicht: zeigt alle Zeitpläne mit Details und ermöglicht Filtern, Erstellen und Bearbeiten.',preview:false,hidden:true});
window.customCards.push({type:'zeitplan-history-card',name:'Zeitplan – Übersicht – Ausführungsprotokoll',description:'Übersicht: dokumentiert vergangene Ausführungen, Ergebnisse und Status.'});
window.customCards.push({type:'zeitplan-season-card',name:'Zeitplan – Verwaltung – Saisonale Tage',description:'Verwaltung: konfiguriert Kalenderquellen und pflegt saisonale sowie eigene Kalendertage.'});

window.customCards.push({type:'zeitplan-roles-card',name:'Zeitplan – Verwaltung – Rollen und Benutzer',description:'Verwaltung: ordnet Benutzerrollen zu und verwaltet die dazugehörigen Berechtigungen.'});
window.customCards.push({type:'zeitplan-groups-card',name:'Zeitplan – Verwaltung – Gruppen',description:'Verwaltung: erstellt Gruppen und ordnet Home-Assistant-Entitäten zu.'});


window.customCards.push({type:'zeitplan-automations-card',name:'Zeitplan – Automationen',description:'Gemeinsame Verwaltung zeitgesteuerter und ereignisbasierter Automationen mit Editor.'});
