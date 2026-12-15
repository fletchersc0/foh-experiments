import {button, el} from './response.js';
import {observationDisplay} from './observation.js?v=20261215.9';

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

export function recordGuideView(app, step, version = '1.5.1') {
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
    const subset = this.rows.filter(row => row.A === on);
    const count = subset.filter(row => row.B).length;
    const summary = 'In ' + count + ' of these ' + subset.length + ' readings, the square was on.';
    return on ? 'Look at the highlighted rows. The circle was on in each of these readings. ' + summary
      : 'Now look at the rows where the circle was off. ' + summary
        + ' So the square was on more often when the circle was on, even though their lights sometimes differed.';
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
    const caption = comparing ? this.comparison(step === 'on') : captions[step];
    if (caption) app.main.append(el('p', caption, {class:comparing ? 'guided-copy guided-comparison' : 'guided-copy'}));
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
    if (step === 'judgement') return trial.query(released);
    await app.frame();
    recordGuideView(app, step);
    app.main.append(this.navigation(step));
  }
}
