import {el} from './response.js';
import {shapeNames, columnOrder, shapeIcon} from './shapes.js';

// Only the three lamp positions follow the session's layout permutation.
// Every ledger uses the same ordered column headings and source data keys.
export function observationDisplay(order) {
  if (!Array.isArray(order) || order.length !== 3 || !columnOrder.every(key => order.includes(key))) {
    throw new Error('Invalid part layout');
  }
  const element = el('div', null, {class:'observation-view'});
  const device = el('section', null, {'aria-label':'Current observation'});
  const number = el('h2', 'Machine', {class:'observation-number'});
  const face = el('div', null, {class:'device-face'});
  const lamps = new Map();
  for (const key of order) {
    const name = shapeNames[key];
    const lamp = el('div', null, {class:'module-lamp', role:'img', 'data-module':key,
      'aria-label':'The ' + name + ', awaiting a reading'});
    const reading = el('span', '', {class:'module-reading', 'aria-hidden':'true'});
    lamp.append(shapeIcon(key, true), reading);
    face.append(lamp);
    lamps.set(key, {lamp, reading});
  }
  device.append(number, face);

  const history = el('section', null, {'aria-label':'Observation history'});
  const table = el('table', null, {class:'evidence', 'aria-label':'Device observations'});
  const head = table.createTHead().insertRow();
  head.append(el('th', 'Reading', {scope:'col'}));
  for (const key of columnOrder) {
    const name = shapeNames[key];
    const th = el('th', null, {scope:'col', 'data-module':key});
    th.append(shapeIcon(key), el('span', name[0].toUpperCase() + name.slice(1), {class:'sr-only'}));
    head.append(th);
  }
  const rows = table.createTBody();
  const sources = [];
  history.append(el('h2', 'Observation history'), table);
  const status = el('div', '', {class:'sr-only', role:'status', 'aria-live':'polite', 'aria-atomic':'true'});
  element.append(device, history, status);

  function announce(message) { status.textContent = message; }

  function append(source, speak = true) {
    if (source.row_index !== rows.rows.length + 1 || columnOrder.some(key => typeof source[key] !== 'boolean')) {
      throw new Error('Invalid observation');
    }
    const title = 'Reading ' + source.row_index;
    const row = el('tr', null, {'data-index':source.row_index});
    row.append(el('th', String(source.row_index), {scope:'row'}));
    const readings = [];
    // Update all parts and their shared row in the same frame.
    for (const key of columnOrder) {
      const state = source[key] ? 'on' : 'off';
      const label = state.toUpperCase();
      const {lamp, reading} = lamps.get(key);
      lamp.dataset.state = state;
      lamp.setAttribute('aria-label', 'The ' + shapeNames[key] + ' is ' + state);
      reading.textContent = label;
      const cell = el('td', null, {'data-state':state, 'data-module':key});
      cell.append(el('span', label, {class:'ledger-state'}));
      row.append(cell);
      readings.push(shapeNames[key] + ' ' + state);
    }
    number.textContent = title;
    sources.push(source);
    rows.append(row);
    if (speak) announce(title + '. ' + readings.join(', ') + '.');
  }

  function highlightRows(predicate) {
    Array.from(rows.rows).forEach((row, i) => {
      row.classList.toggle('guide-row', Boolean(predicate && predicate(sources[i])));
    });
  }

  function highlightPart(key) {
    delete element.dataset.highlightPart;
    if (key && columnOrder.includes(key)) element.dataset.highlightPart = key;
  }

  function clearHighlight() {
    highlightRows(null);
    highlightPart(null);
  }

  return {element, append, announce, highlightRows, highlightPart, clearHighlight};
}
