import {el} from './response.js';
import {shapeNames, columnOrder, shapeIcon} from './shapes.js';

// Columns identify parts. The saved device layout is still used in practice explanations.
// Preserve the assigned evidence order, including duplicate readings.
export function observationDisplay(order) {
  if (!Array.isArray(order) || order.length !== 3 || !columnOrder.every(key => order.includes(key))) {
    throw new Error('Invalid part layout');
  }
  const element = el('div', null, {class:'observation-view'});
  const panel = el('section', null, {'aria-label':'Readings'});
  const table = el('table', null, {class:'evidence', 'aria-label':'Independent readings from the same device'});
  const head = table.createTHead().insertRow();
  for (const key of columnOrder) {
    const name = shapeNames[key];
    const th = el('th', null, {scope:'col', 'data-module':key});
    th.append(shapeIcon(key), el('span', name[0].toUpperCase() + name.slice(1), {class:'shape-name'}));
    head.append(th);
  }
  const rows = table.createTBody();
  const sources = [];
  panel.append(el('h2', 'Readings'), table);
  const status = el('div', '', {class:'sr-only', role:'status', 'aria-live':'polite', 'aria-atomic':'true'});
  element.append(panel, status);

  function announce(message) { status.textContent = message; }

  function append(source, speak = true) {
    if (source.row_index !== rows.rows.length + 1 || columnOrder.some(key => typeof source[key] !== 'boolean')) {
      throw new Error('Invalid observation');
    }
    const title = 'Reading ' + source.row_index;
    const row = el('tr', null, {'data-index':source.row_index});
    const readings = [];
    // Construct the entire row before displaying any of the three values.
    for (const key of columnOrder) {
      const state = source[key] ? 'on' : 'off';
      const label = state.toUpperCase();
      const cell = el('td', null, {'data-state':state, 'data-module':key});
      cell.append(el('span', label, {class:'ledger-state'}));
      row.append(cell);
      readings.push(shapeNames[key] + ' ' + state);
    }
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
