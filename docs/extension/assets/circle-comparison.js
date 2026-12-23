import {button, el} from './response.js';
import {graphFigure} from './shapes.js';
import {observationDisplay} from './observation.js?v=206067500c88';
import {isGuidedExample, recordGuideView} from './tutorial.js?v=206067500c88';

// Revisit the committed guided problem, including after a reload. There are
// no new observations, answers or feedback events during this comparison.
export function circleComparison(trial, explanation, finish) {
  const {app, cp, net, saved} = trial;
  if (cp.preparation_protocol !== 'guided-independent-v1' || explanation.practice_position !== 1) return null;
  const planned = net.record?.practice?.[0];
  const item = trial.evidence ?? (planned?.id === trial.id ? planned.item : null);
  if (!item?.observation_rows || !isGuidedExample(cp, item)) return null;
  const rows = item.observation_rows;
  const order = cp.module_layout_order;
  const hypothetical = cp.study_id === 'feedback_overhypothesis';
  // In Feedback this is an illustration, never a revealed answer key.
  const first = hypothetical ? {edges:[{from:'A',to:'B'}]} : explanation.graph;
  if (first?.edges?.length !== 1 || first.edges[0].from !== 'A' || first.edges[0].to !== 'B') return null;

  return function openComparison() {
    app.clear('practice_explanation');
    app.heading('What if we’d only seen the circle off?');
    const title = app.main.querySelector('h1');
    const group = el('div',null,{class:'circle-comparison'});
    const machine = (label, graph) => {
      const panel = el('section');
      panel.append(el('h2',label), graphFigure(graph, order));
      return panel;
    };
    const display = observationDisplay(order);
    for (const row of rows) display.append(row, false);
    const table = display.element.querySelector('table');
    table.tHead.rows[0].prepend(el('th','Reading',{scope:'col'}));
    const entries = Array.from(table.tBodies[0].rows);
    entries.forEach((tr,i) => tr.prepend(el('th',rows[i].row_index,{scope:'row'})));
    group.append(machine(hypothetical ? 'One possible machine' : 'The practice machine', first),
      display.element, machine('Another possible machine', {edges:[]}));
    const copy = el('div',null,{class:'circle-copy','aria-live':'polite','aria-atomic':'true'});
    const actions = el('div',null,{class:'actions'});
    app.main.append(group,copy,actions);
    const next = button('', () => app.act(() => saved.circleView === 'circle_all' ? finish() : show(true)), true);
    next.dataset.action = 'continue';
    const back = button('Go back to the four readings', () => app.act(() => show(false)));
    back.dataset.action = 'circle-back';
    actions.append(back,next);

    async function show(all) {
      const step = all ? 'circle_all' : 'circle_off';
      saved.circleView = step;
      net.save();
      app.main.dataset.guideStep = step;
      title.textContent = all ? 'Now we can compare' : 'What if we’d only seen the circle off?';
      entries.forEach((tr,i) => { tr.hidden = !all && rows[i].A; });
      display.highlightRows(all ? row => row.A : null);
      table.setAttribute('aria-label', all ? 'All eight practice readings' : 'Practice readings with the circle off');
      if (all) {
        copy.replaceChildren(
          el('p','When the circle was on, the square was on 3 times out of 4. When the circle was off, the square was on just once out of 4.'),
          el('p', hypothetical
            ? 'We needed both kinds of readings to make that comparison. Either machine could still have produced these readings.'
            : 'The arrow was there all along. We needed both kinds of readings to make that comparison.'));
      } else {
        copy.replaceChildren(
          el('p','Either machine could have produced these four readings.'),
          el('p', hypothetical
            ? 'Look at the machine with the arrow. The circle can affect the square even if we only ever see the circle off.'
            : 'Look at the arrow in the practice machine. The circle can affect the square even if we only ever see the circle off.'));
      }
      back.hidden = !all;
      next.textContent = all ? (hypothetical ? 'Continue' : 'Try one on your own') : 'Show the other four readings';
      title.focus();
      await app.frame();
      recordGuideView(app, step, '2026-12-21.1');
    }
    return show(saved.circleView === 'circle_all');
  };
}
