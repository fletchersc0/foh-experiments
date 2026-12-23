// Response state from the R5.1 component included in the frozen task handoff.
const SCALE_ID = 'choice_confidence_percent_50_100_v1';
class ResponseState {
  constructor() { this.reset(); }
  reset() { this.choice = null; this.selectedConfidence = null; this.confirmed = false; }
  choose(value) {
    if (this.confirmed) throw new Error('Committed response is locked until the next trial');
    if (value !== 0 && value !== 1) throw new TypeError('Choice must be 0 or 1');
    if (value !== this.choice) {
      this.choice = value;
      this.selectedConfidence = null;
      this.confirmed = false;
    }
  }
  selectConfidence(value) {
    if (this.confirmed) throw new Error('Committed response is locked until the next trial');
    if (this.choice === null) throw new Error('Choose True or False first');
    if (!Number.isInteger(value) || value < 50 || value > 100) {
      throw new RangeError('Confidence must be an integer from 50 to 100');
    }
    this.selectedConfidence = value;
    this.confirmed = false;
  }
  confirm() {
    if (this.confirmed) throw new Error('Response already committed');
    if (this.choice === null || this.selectedConfidence === null) {
      throw new Error('No confidence is accepted by default');
    }
    this.confirmed = true;
    return this.export();
  }
  export() {
    return {
      response_scale_id: SCALE_ID,
      choice: this.choice,
      confidence: this.confirmed ? this.selectedConfidence : null,
      confidence_confirmed: this.confirmed
    };
  }
}
export { ResponseState, SCALE_ID };

export function el(tag, text, attributes = {}) {
  const node = document.createElement(tag);
  if (text !== null && text !== undefined) node.textContent = text;
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

export function button(label, handler, primary = false) {
  const node = el('button', label, {type:'button'});
  if (primary) node.className = 'primary';
  node.addEventListener('click', handler);
  return node;
}

export function renderResponse({order, model, onChoice, onConfidence, onSubmit}) {
  const container = el('section', null, {class:'response', 'aria-label':'Your response'});
  const choices = el('div', null, {class:'choices', role:'group', 'aria-label':'Is the statement true or false?'});
  const confidence = el('div', null, {class:'confidence'});
  const label = el('label', 'How likely is it that the answer you just chose is correct?', {for:'confidence'});
  const range = el('input', null, {id:'confidence', type:'range', min:50, max:100, step:1, 'aria-describedby':'endpoints'});
  const value = el('output', '', {for:'confidence'});
  const endpoints = el('div', null, {id:'endpoints', class:'endpoints'});
  endpoints.append(el('span','50% — Equally likely to be correct or incorrect'),el('span','100% — Certainly correct'));
  confidence.append(label,value,range,endpoints);
  const actions = el('div', null, {class:'actions'});
  const submit = button('Submit', () => { if (!submit.disabled) onSubmit(); }, true);
  actions.append(submit);
  const options = order.map(bit => {
    const option = button(bit ? 'True' : 'False', e => {
      if (model.confirmed) return;
      const previous = model.choice;
      model.choose(bit);
      if (bit !== previous) onChoice(bit, previous, e.detail ? 'pointer' : 'keyboard');
      sync();
    });
    choices.append(option);
    return option;
  });
  function sync() {
    options.forEach((node,i) => node.setAttribute('aria-pressed',String(order[i] === model.choice)));
    confidence.hidden = model.choice === null;
    const c = model.selectedConfidence;
    range.value = c ?? 50;
    range.dataset.answered = String(c !== null);
    range.setAttribute('aria-valuenow', String(c ?? 50));
    range.setAttribute('aria-valuetext', c === null ? 'Not selected; choose a confidence from 50 to 100 percent' : c + '%');
    value.textContent = c === null ? 'Select your confidence' : c + '%';
    submit.disabled = model.choice === null || c === null || model.confirmed;
  }
  function select(n, method) {
    if (model.confirmed || model.choice === null) return;
    n = Math.max(50,Math.min(100,Math.round(n)));
    if (model.selectedConfidence !== n) {
      model.selectConfidence(n);
      onConfidence(n,method);
    }
    sync();
  }
  // Native input positions and pointer capture follow the browser's own range
  // geometry, including endpoint taps. A pointerup also accepts an untouched thumb.
  let pointer = false;
  range.addEventListener('pointerdown', () => { pointer = true; });
  range.addEventListener('pointercancel', () => { pointer = false; });
  range.addEventListener('pointerup', () => { if (pointer) select(Number(range.value),'pointer'); pointer = false; });
  range.addEventListener('input', () => select(Number(range.value), pointer ? 'pointer' : 'assistive'));
  range.addEventListener('keydown', e => {
    const steps = {ArrowUp:1,ArrowRight:1,ArrowDown:-1,ArrowLeft:-1,PageUp:10,PageDown:-10};
    let next;
    if (e.key === 'Home') next = 50;
    else if (e.key === 'End') next = 100;
    else if (e.key in steps) next = model.selectedConfidence === null ? 50 : model.selectedConfidence + steps[e.key];
    else if (e.key === 'Enter' || e.key === ' ') next = model.selectedConfidence ?? 50;
    else return;
    e.preventDefault();
    select(next,'keyboard');
  });
  sync();
  container.append(choices,confidence,actions);
  return container;
}
