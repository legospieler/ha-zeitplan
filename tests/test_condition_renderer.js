const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'custom_components', 'zeitplan', 'www', 'zeitplan-card.js'),
  'utf8'
);

function extractMethod(name) {
  const marker = '  ' + name + '(';
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, 'method exists: ' + name);
  const open = source.indexOf('{', start);
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error('Unclosed method: ' + name);
}

const methods = [
  extractMethod('conditionLabel'),
  extractMethod('conditionBadgesForAutomation'),
];
const translations = {
  'condition.none': 'Keine Bedingung',
  'condition.advanced': 'Erweiterte Bedingung',
  'condition.and': 'Alle: {conditions}',
  'condition.or': 'Mindestens eine: {conditions}',
  'condition.home': 'ist zu Hause',
  'condition.away': 'ist abwesend',
  'condition.zone_any': 'in einer dieser Zonen: {zones}',
  'condition.zone_not': 'nicht in diesen Zonen: {zones}',
  'condition.binary_yes': 'muss eingeschaltet sein',
  'condition.binary_not': 'muss ausgeschaltet sein',
  'condition.any_home': 'Jemand ist zu Hause: {names}',
  'condition.all_home': 'Alle sind zu Hause: {names}',
  'condition.none_home': 'Niemand ist zu Hause: {names}',
  'badge.presence': 'Anwesenheit',
  'badge.binary': 'Geräte & Sensoren',
  'badge.calendar': 'Kalender',
  'badge.vacation': 'Urlaubsmodus',
  'badge.season': 'Saison',
};
const host = {
  data: {season_days: [{id: 'easter_monday', name: 'Ostermontag'}]},
  stateName(entityId) {
    const names = {
      'sensor.tasmota_energy_power_4': 'Waschmaschine Leistung',
      'sensor.tasmota_energy_power_5': 'Trockner Leistung',
      'input_boolean.waschmaschine_laeuft': 'Waschmaschine läuft',
      'input_boolean.trockner_laeuft': 'Trockner läuft',
    };
    return names[entityId] || entityId || 'Unbekannte Entität';
  },
  t(key, values = {}) {
    return (translations[key] || key).replace(/\\{([^}]+)\\}/g, (_, name) => values[name] ?? '');
  },
  presenceConditionInfo() { return null; },
};
const renderer = new Function('return ({' + methods.join(',') + '});')();
Object.assign(host, renderer);

const washingMachine = [
  {condition: 'numeric_state', entity_id: 'sensor.tasmota_energy_power_4', below: 1},
  {condition: 'state', entity_id: 'input_boolean.waschmaschine_laeuft', state: 'on'},
];
const washingLabel = host.conditionLabel(washingMachine);
assert.match(washingLabel, /Waschmaschine Leistung unter 1/);
assert.match(washingLabel, /Waschmaschine läuft hat den Zustand on/);

const dryer = [
  {condition: 'numeric_state', entity_id: 'sensor.tasmota_energy_power_5', below: 5},
  {condition: 'state', entity_id: 'input_boolean.trockner_laeuft', state: 'on'},
];
const dryerLabel = host.conditionLabel(dryer);
assert.match(dryerLabel, /Trockner Leistung unter 5/);
assert.match(dryerLabel, /Trockner läuft hat den Zustand on/);

const nestedChooseConditions = {
  condition: 'and',
  conditions: [
    {condition: 'numeric_state', entity_id: 'sensor.tasmota_energy_power_4', below: 1},
    {condition: 'state', entity_id: 'input_boolean.waschmaschine_laeuft', state: 'on'},
    {
      condition: 'or',
      conditions: [
        {condition: 'template', value_template: '{{ dauer > 0 and dauer <= 18000 }}'},
        {condition: 'template', value_template: '{{ dauer == 0 }}'},
      ],
    },
  ],
};
const nestedLabel = host.conditionLabel(nestedChooseConditions);
assert.match(nestedLabel, /Alle:/);
assert.match(nestedLabel, /Mindestens eine:/);
assert.match(nestedLabel, /dauer > 0 and dauer <= 18000/);

assert.match(host.conditionLabel({
  type: 'binary', entity_id: 'input_boolean.waschmaschine_laeuft', state: 'off',
}), /muss ausgeschaltet sein/);
assert.match(host.conditionLabel({
  type: 'numeric_state', entity_id: 'sensor.tasmota_energy_power_4', equal: 0,
}), /gleich 0/);
assert.match(host.conditionLabel({
  type: 'calendar', calendar_entity_id: 'calendar.family', calendar_match: 'title',
  calendar_title: 'Urlaub', invert: true,
}), /Kein Termin „Urlaub“ im Kalender calendar.family/);
assert.match(host.conditionLabel({
  type: 'vacation', vacation_mode: 'outside',
}), /outside/);
assert.match(host.conditionLabel({
  type: 'season', season: {
    start_anchor: 'fixed', start_date: '04-01',
    end_anchor: 'easter_monday', end_offset_days: 2,
  },
}), /01.04. bis Ostermontag \+2 Tage/);

const badges = host.conditionBadgesForAutomation({
  conditions: {
    operator: 'and',
    children: [
      {type: 'calendar', calendar_entity_id: 'calendar.family'},
      {type: 'vacation', vacation_mode: 'outside'},
      {type: 'season', season: {start_anchor: 'fixed', start_date: '04-01', end_anchor: 'fixed', end_date: '10-01'}},
    ],
  },
});
assert.match(badges, /📅/);
assert.match(badges, /🧳/);
assert.match(badges, /🌿/);

process.stdout.write('Condition renderer fixtures passed\\n');
