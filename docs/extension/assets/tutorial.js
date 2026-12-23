import {shapeIcon} from './shapes.js';
import {button, el} from './response.js';
import {observationDisplay} from './observation.js?v=cb23d5fcc28b';

// Older rehearsals retain their original practice materials. Guide only the
// worked example whose sequence and comparison the tutorial actually describes.
export function isGuidedExample(checkpoint, evidence) {
  if (checkpoint.phase !== 'practice' || checkpoint.position !== 1) return false;
  const rows = evidence.observation_rows;
  return rows.length === 8 && rows.slice(0, 2).every(row => !row.A && !row.B)
    && rows.filter(row => row.A).length === 4
    && rows.filter(row => row.A && row.B).length === 3
    && rows.filter(row => !row.A && row.B).length === 1;
}

export function recordGuideView(app, step, version = '1.6.0') {
  app.record('instruction_page_viewed', {page_id:'guided_practice.' + step, page_version:version});
}

const steps = ['welcome', 'first', 'second', 'watch', 'on', 'off', 'judgement'];
const captions = {
  welcome: 'This device has three lights, one for each shape. We’ll show you readings from the same device, one row at a time. Each reading is independent. Nothing carries over from one reading to another.',
  first: 'Each row shows all three lights at the same moment. Look at the square column. In this reading the square was off.',
  second: 'The circle was off in both readings. The order of the rows gives you no clues about which part affects which.',
  watch: 'Here are the other readings from this device. All the rows will stay on screen while you decide.',
};
const forward = {
  welcome: ['Show a reading', 'first'],
  first: ['Show another reading', 'second'],
  second: ['Show remaining readings', 'watch'],
  on: ['Compare with circle off', 'off'],
  off: ['Make your judgement', 'judgement'],
};
const previous = {first:'welcome', second:'first', on:'second', off:'on', judgement:'off'};

// Generic examples use a different pair of endpoints from both practice claims.
// Keep the two endpoints fixed so only the direction or the intervening part changes.
export function arrowExamples(heading = 'h2') {
  const key=el('section',null,{class:'arrow-examples','aria-label':'How to read arrows'});
  key.append(el(heading,'How to read arrows'),
    el('p','In these examples from other devices, each arrow points from the cause to the part it affects.'));
  const examples=[
    ['direct','Direct','The triangle affects the square without going through the circle.'],
    ['reverse','Reverse direction','The square directly affects the triangle.'],
    ['indirect','Indirect only','The triangle affects the square only through the circle.']
  ];
  for(const [kind,label,description] of examples) {
    const row=el('div',null,{class:'arrow-example'});
    const diagram=el('span',null,{class:'arrow-path','aria-hidden':'true'});
    const line=()=>el('span',null,{class:kind==='reverse'?'example-link reverse':'example-link'});
    diagram.append(shapeIcon('C'),line());
    if(kind==='indirect')diagram.append(shapeIcon('A'),line());
    diagram.append(shapeIcon('B'));
    const text=el('div');
    text.append(el('strong',label),el('span',description));
    row.append(diagram,text);
    key.append(row);
  }
  return key;
}

export class GuidedPractice {
  constructor(trial) {
    this.trial = trial;
    this.app = trial.app;
    this.rows = trial.evidence.observation_rows;
  }

  async resume() {
    const {cp, saved} = this.trial;
    if (cp.state === 'ready') return this.show('welcome');
    let step = saved.guideStep;
    if (cp.state === 'query_response' && !steps.includes(step)) step = 'judgement';
    if (!steps.includes(step)) step = saved.rows <= 1 ? 'first' : saved.rows === 2 ? 'second' : 'watch';
    // Treat the authoritative row count as a lower bound on time already
    // delivered. Allow a fresh full interval before any new reveal after reload.
    if (saved.rows > 0 && cp.state === 'evidence') await this.app.waitVisible(this.trial.rowIntervalMs, true);
    return this.show(step);
  }

  navigation(step) {
    const nav = el('div', null, {class:'actions guided-actions'});
    if (previous[step]) {
      const back = button('Back', () => this.app.act(() => this.show(previous[step])));
      back.dataset.action = 'guide-back';
      nav.append(back);
    }
    if (forward[step]) {
      const [label, next] = forward[step];
      const advance = button(label, () => this.app.act(() => this.show(next, next === 'watch')), true);
      advance.dataset.action = 'guide-next';
      nav.append(advance);
    }
    return nav;
  }

  comparison(on) {
    const group = state => this.rows.filter(row => row.A === state);
    const fraction = rows => rows.filter(row => row.B).length + ' of ' + rows.length;
    const panel = el('div',null,{class:'guided-copy guided-comparison'});
    panel.append(el('h2',on ? 'When the circle was on' : 'When the circle was off'));
    if(on) {
      panel.append(
        el('p','The square was on in ' + fraction(group(true)) + ' highlighted readings. In the outlined row, the circle was on but the square was off.'),
        el('p','One part can make another light more or less likely to be on. A single exception doesn’t rule out a connection.')
      );
    } else {
      panel.append(
        el('p','The square was on in ' + fraction(group(false)) + ' readings, compared with ' + fraction(group(true)) + ' when the circle was on. That pattern alone can’t tell you which part affects which.'),
        arrowExamples()
      );
    }
    return panel;
  }

  async show(step, replay = false) {
    const {app, trial, rows} = this;
    const {net, evidence, saved} = trial;
    saved.guideStep = step;
    net.save();
    // Going Back is a view of previously presented readings. It never rewinds
    // authoritative progress or records another exposure/answer.
    const released = Boolean(saved.queryEvent) || trial.cp.state === 'query_response';
    app.clear(released ? 'query_response' : step === 'welcome' && saved.evidenceStart == null ? 'ready' : 'evidence');
    app.main.dataset.guideStep = step;
    app.heading(step === 'welcome' ? 'Let’s try one together' : 'Guided practice');
    const comparing = step === 'on' || step === 'off';
    if (comparing) app.main.append(this.comparison(step === 'on'));
    else if (captions[step]) app.main.append(el('p',captions[step],{class:'guided-copy'}));
    const display = observationDisplay(evidence.module_layout_order);
    trial.display = display;
    app.main.append(display.element);
    const count = {welcome:0, first:1, second:2}[step] ?? rows.length;
    if (step === 'watch') {
      await app.frame();
      recordGuideView(app, step);
    }
    const delivered = Math.min(saved.rows, count);
    for (let i = 0; i < delivered; i++) {
      if (replay && i >= 2) await app.waitVisible(trial.rowIntervalMs, true);
      display.append(rows[i], replay && i >= 2);
    }
    if (count > saved.rows) {
      if (saved.evidenceStart == null) {
        saved.evidenceStart = net.clock.time;
        app.record('investigation_started', {evidence_release_token:evidence.evidence_release_token,
          observation_count:evidence.observation_count});
      }
      await trial.revealThrough(count);
    }
    if (step === 'first') {
      display.highlightPart('B');
      display.highlightRows(row => row.row_index === 1);
    }
    if (step === 'second') display.highlightPart('A');
    if (step === 'watch') return this.show('on');
    if (comparing) display.highlightRows(row => row.A === (step === 'on'));
    if (step === 'on') {
      const exception = rows.findIndex(row => row.A && !row.B);
      if (exception !== -1) display.element.querySelector('tbody').rows[exception].classList.add('guide-exception');
    }
    if (step === 'judgement') return trial.query(released);
    await app.frame();
    recordGuideView(app, step);
    app.main.append(this.navigation(step));
  }
}
