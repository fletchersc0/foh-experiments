import {el} from './response.js';

// These are display names for the existing study variables. Trial data keeps its
// original keys, even when the session assigns a different position to a part.
export const shapeNames = Object.freeze({A:'circle', B:'square', C:'triangle'});
export const columnOrder = Object.freeze(['A','B','C']);

// A resumed older session can contain the original fixed claim/reason wording.
// Restrict the ambiguous 'A' token to the grammatical roles in those banks so
// that ordinary articles such as 'A connection' are never renamed.
export function shapeText(text) {
  return text.replace(/\b[ABC]\b/g, (part, offset) => {
    const after = text.slice(offset + 1);
    if (part === 'A' && !/^(?:\s*[,.;:!?→>]|$|\s+(?:and|to|through|directly|affects?|has|have|is|would)\b)/.test(after)) return part;
    const start = offset === 0 || /[.!?]\s+$/.test(text.slice(0, offset));
    return (start ? 'The ' : 'the ') + shapeNames[part];
  }).replace(/(?<=\w)>(?=the )/g, ' → ');
}

function svgElement(name, attributes) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

function outline(part) {
  const attrs = {class:'part-outline', fill:'none', stroke:'currentColor', 'stroke-width':2};
  switch (part) {
    case 'A': return svgElement('circle', {...attrs, cx:24, cy:24, r:19});
    case 'B': return svgElement('rect', {...attrs, x:6, y:6, width:36, height:36});
    case 'C': return svgElement('polygon', {...attrs, points:'24,3 45,42 3,42'});
    default: throw new Error('Unknown device part');
  }
}

export function shapeIcon(part, withLight = false) {
  const icon = svgElement('svg', {viewBox:'0 0 48 48', class:'shape-icon', 'aria-hidden':'true', focusable:'false'});
  icon.append(outline(part));
  if (withLight) icon.append(svgElement('circle', {class:'indicator', cx:24, cy:27, r:6.5}));
  return icon;
}

// The graph is only supplied after a practice response has been committed.
export function graphFigure(graph, order) {
  const figure = el('figure');
  const svg = svgElement('svg', {viewBox:'0 0 300 164', class:'practice-graph', 'aria-hidden':'true'});
  const defs = svgElement('defs', {});
  const markerId = 'arrow-' + crypto.randomUUID();
  const marker = svgElement('marker', {id:markerId, viewBox:'0 0 10 10', refX:9, refY:5,
    markerWidth:7, markerHeight:7, orient:'auto', markerUnits:'strokeWidth'});
  marker.append(svgElement('path', {d:'M 0 0 L 10 5 L 0 10 Z', fill:'currentColor'}));
  defs.append(marker);
  svg.append(defs);

  const positions = [[150,32], [42,128], [258,128]];
  for (const edge of graph.edges) {
    const [startX, startY] = positions[order.indexOf(edge.from)];
    const [endX, endY] = positions[order.indexOf(edge.to)];
    const length = Math.hypot(endX - startX, endY - startY);
    const dx = (endX - startX) / length, dy = (endY - startY) / length;
    const line = svgElement('line', {x1:startX + 28 * dx, y1:startY + 28 * dy,
      x2:endX - 28 * dx, y2:endY - 28 * dy, stroke:'currentColor', 'stroke-width':2.5,
      pathLength:1, 'marker-end':'url(#' + markerId + ')'});
    svg.append(line);
  }
  order.forEach((part, index) => {
    const [x, y] = positions[index];
    const node = svgElement('g', {transform:'translate(' + (x - 24) + ' ' + (y - 24) + ')'});
    node.append(outline(part));
    svg.append(node);
  });

  const caption = graph.edges.map(({from, to}) =>
    'The ' + shapeNames[from] + ' directly affects the ' + shapeNames[to] + '.').join(' ');
  figure.append(svg, el('figcaption', caption || 'There are no connections.'));
  return figure;
}
