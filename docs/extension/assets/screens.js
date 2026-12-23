import {arrowExamples} from './tutorial.js?v=206067500c88';
import {el,button} from './response.js';
export {graphFigure} from './shapes.js';

const schedules = {
  feedback_overhypothesis: {main: '50 problems in two parts', breaks:'after problems 10, 20, 30 and 40'},
  causal_proposition: {main: '82 problems', breaks:'after problems 20, 40 and 60'}
};
const finalQuestions = [
  {
    "id": "strategy",
    "type": "textarea",
    "required": false,
    "prompt": "How did you decide whether the statements were true or false?"
  },
  {
    "id": "familiarity",
    "type": "textarea",
    "required": false,
    "prompt": "Have you done similar tasks or learned about causal diagrams before? You may describe this briefly."
  },
  {
    "id": "technical_difficulties",
    "type": "textarea",
    "required": false,
    "prompt": "Did you have any technical difficulties or find any part of the task unclear?"
  }
];
const definitions = [
  ['The circle directly affects the square.', 'The circle can change how likely the square is to be on without the effect having to pass through the triangle.'],
  ['The circle affects the square, either directly or through the triangle.', 'The effect can travel directly, through the triangle, or both ways.'],
  ['The circle directly affects the triangle, and the triangle directly affects the square.', 'Both connections must be present. The circle may also directly affect the square.'],
  ['The triangle directly affects both the circle and the square.', 'Two arrows start at the triangle, one to each of the other parts.'],
  ['Both the circle and the square directly affect the triangle.', 'Two arrows end at the triangle, one from each of the other parts.']
];

export function helpContent() {
  const node = el('div');
  node.append(el('h3','Reading the table'),
    el('p','Each row shows all three lights at the same moment. The readings are independent. Nothing carries over between rows. The order of the rows and the positions of the shapes give no clues about the connections. Each new problem uses a new device.'),
    arrowExamples('h3'),
    el('h3','What the statements mean'),
    el('p','A connection can make a light more or less likely to be on. One exception doesn’t rule it out. A part can affect another both directly and through a third part.'));
  const table = el('table',null,{class:'definitions'});
  table.append(el('caption','Examples of the five kinds of statement',{class:'sr-only'}));
  const head = table.createTHead().insertRow();
  for (const title of ['Statement','What it means']) head.append(el('th',title,{scope:'col'}));
  const body = table.createTBody();
  for (const [statement, meaning] of definitions) {
    const row = body.insertRow();
    row.append(el('th',statement,{scope:'row'}), el('td',meaning));
  }
  node.append(table,el('h3','Choosing an answer'),
    el('p','On main problems, aim to choose True or False within 20 seconds of seeing the statement. If you need longer, you can still answer. There is no time limit for rating your confidence.'),
    el('h3','Reporting confidence'),
    el('p','Give the chance that your chosen answer is correct. Choose 50% if True and False seem equally likely, and 100% if you are certain. If you change your answer, select your confidence again.'));
  return node;
}

export function renderPages(app, cp) {
  const {net} = app, info = net.info, feedback = info.study_id === 'feedback_overhypothesis';
  const schedule = feedback && info.cohort_id==='pilot' ? {main:'60 problems in three parts',breaks:'after every ten problems'} : schedules[info.study_id];
  const go = (label, handler) => app.next(label,handler);
  const step = (action,extra={}) => app.move('step',{action,from_state:cp.state,...extra});
  const regularContinue = () => go('Continue',() => step('continue'));
  switch(cp.state) {
    case 'eligibility': {
      app.heading('Eligibility');
      app.p('To take part, all of the following must apply to you.');
      const items = [
        ['adult', 'I am 18 years of age or older.'],
        ['english', 'I can understand written English.'],
        ['desktop', 'I am using a desktop or laptop computer.']
      ];
      const list = el('ul');
      for (const [, statement] of items) list.append(el('li', statement));
      app.main.append(list);
      const answers = Object.fromEntries(items.map(([name]) => [name, true]));
      const confirm = go('I meet all of these requirements', () => step('eligibility', {answers}));
      // Prolific applies the demographic filters. Let people decline without
      // asking them to disclose which personal requirement they cannot confirm.
      if (info.no_consent_route && info.incompatible_device_route) {
        confirm.parentNode.append(
          button('I cannot confirm and decline to take part', () => app.act(() => step('decline_entry'))),
          button('I am using an incompatible device', () => app.act(() => step('decline_entry',{incompatible_device:true})))
        );
        return;
      }
      confirm.parentNode.append(button('I do not meet all of these requirements', () => app.act(() => {
        app.clear('eligibility');
        app.heading('Which requirements do you not meet?');
        const group = el('fieldset');
        group.append(el('legend', 'Select all statements that do not apply to you.'));
        app.main.append(group);
        const submit = go('Continue', () => step('eligibility', {answers}));
        submit.disabled = true;
        for (const [name, statement] of items) {
          const label = el('label', null, {class:'option'});
          const checkbox = el('input', null, {type:'checkbox', name});
          checkbox.onchange = () => {
            answers[name] = !checkbox.checked;
            submit.disabled = Object.values(answers).every(Boolean);
          };
          label.append(checkbox, statement);
          group.append(label);
        }
        submit.parentNode.append(button('Back', () => app.act(() => app.local())));
      })));
      return;
    }
    case 'consent': {
      const draft = info.cohort_id === 'engineering';
      const sheet=info.participantCopy.picf;
      app.heading(draft ? sheet.title : 'Information and consent');
      if(draft)app.p('This is a draft.');
      for(const section of sheet.sections){
        app.main.append(el('h2',section.heading));
        app.paragraphs(section.paragraphs);
      }
      app.paragraphs(sheet.consent);
      const label=el('label',null,{class:'option'}),check=el('input',null,{id:'agree',type:'checkbox'});
      label.append(check,'I have read the information and agree to take part.');
      app.main.append(label);
      const consent = agreed => draft ? step('continue_draft',{agreed}) :
        step('consent',{agreed,consent_text_version:info.consent_text_version});
      const agree=go('Agree and continue',()=>consent(true));
      agree.disabled=true;check.onchange=()=>{agree.disabled=!check.checked;};
      agree.parentNode.append(button('Decline',()=>app.act(()=>consent(false))));
      return;
    }
    case 'instructions':
      // Older interrupted entries may still point to this checkpoint.
      return step('instructions');
    case 'comprehension': {
      const q=cp.question;
      app.progress('Instruction check · '+q.concept_index+' of 8');
      if(q.correction) { app.heading('Review the explanation');app.p(q.correction);regularContinue();return; }
      app.heading('Check your understanding');app.p('Select one answer. Each question allows up to three attempts.');
      const group=el('fieldset'),legend=el('legend',q.stem);group.append(legend);
      let selected=null;const attempt_id=crypto.randomUUID();
      const submit=go('Submit',()=>step('answer',{option:selected,attempt_id}));submit.disabled=true;
      q.options.forEach((text,i)=> {
        const l=el('label',null,{class:'option'}),r=el('input',null,{type:'radio',name:'concept',value:i});
        r.onchange=()=>{selected=i;submit.disabled=false;};l.append(r,text);group.append(l);
      });
      app.main.insertBefore(group,submit.parentNode);return;
    }
    case 'practice_intro':
      return app.move('practice',{from_state:cp.state});
    case 'preparation_complete': {
      if (cp.preparation_protocol === 'guided-independent-v1') {
        // The final practice button starts the main study. This durable checkpoint
        // also recovers an interruption between acknowledging practice and allocation.
        return app.move('assignment',{idempotency_key:net.data.assignmentKey ||= crypto.randomUUID()});
      }
      app.heading('Ready for the main problems');
      app.p(`You will complete ${schedule.main}. Each uses a new machine whose connections can differ. You can take a break ${schedule.breaks}.`);
      if (feedback) app.p('On some problems you may see “Correct” or “Incorrect” after you submit your answer and confidence.');
      else app.p('During the main problems you will judge the statements without seeing the machine’s connections or whether your answer was correct.');
      app.p('On each main problem, aim to choose your answer within 20 seconds of seeing the statement. You can still answer later. Take the time you need to rate your confidence.');
      go('Continue',()=>app.move('assignment',{idempotency_key:net.data.assignmentKey ||= crypto.randomUUID()}));return;
    }
    case 'part_intro':
    case 'break': {
      const intro=cp.intro;
      const paused=cp.state==='break', n=cp.position-1;
      app.heading(intro.heading);
      app.paragraphs(intro.paragraphs);
      if(paused && net.data.breakId!==cp.trial_id) {
        net.data.breakId=cp.trial_id;net.data.breakTime=Date.now();
        app.record('break_started',{break_id:cp.trial_id,completed_main_trials:n,reason:feedback && (n===20 || (info.cohort_id==='pilot' && n===50))?'stage_boundary':'scheduled'});
      }
      go(intro.button || 'Continue',()=>{
        if(paused)app.record('break_ended',{break_id:cp.trial_id,elapsed_ms:Math.max(0,Date.now()-net.data.breakTime)});
        return step('continue');
      });return;
    }
    case 'suspicion':
    case 'final_questions': {
      const isSuspicion=cp.state==='suspicion';
      app.heading(isSuspicion?'Your experience':'Optional questions');
      let questions;
      if(isSuspicion)questions=[{id:'suspicion',prompt:info.cohort_id==='pilot' ?
        'Did you notice anything unusual about the feedback? Please describe it.' :
        'Did you notice anything unusual about the task or any feedback you received? Please describe it.'}];
      else if (feedback && !cp.questions?.length)
        questions=finalQuestions.filter(q=>q.id==='technical_difficulties');
      else questions=feedback ? (cp.questions || []) : finalQuestions;
      app.p(questions.length?'You can leave any question blank.':'You may continue to your completion receipt.');
      const fields=questions.map(q=>{
        const label=el('label',q.prompt,{for:'q-'+q.id});
        const area=el('textarea',null,{id:'q-'+q.id,maxlength:4000});app.main.append(label,area);
        return [q.id,area];
      });
      go('Continue',async()=>{
        for(const [id,f] of fields) {
          const answer=f.value.trim() || null;
          app.record(isSuspicion?'suspicion_answered':'final_question_answered',{question_id:id,answer,skipped:answer===null});
        }
        await net.flush();return step('continue');
      });return;
    }
    case 'debrief': {
      app.heading(cp.debrief.title);
      if (info.cohort_id === 'engineering') {
        app.p('This is a draft.');
      }
      app.paragraphs(cp.debrief.paragraphs);
      if(cp.debrief.withdrawal_code)app.p('Your withdrawal code: '+cp.debrief.withdrawal_code);
      if(info.research_contacts)app.paragraphs(info.research_contacts);
      if(info.ethics_contact)app.paragraphs(info.ethics_contact);
      regularContinue();return;
    }
    case 'complete':
    case 'screenout': {
      const done=cp.state==='complete';
      if (!done && cp.completion_route &&
          [info.no_consent_route,info.incompatible_device_route].includes(cp.completion_route)) {
        app.heading('Session ended');
        app.p(cp.completion_route === info.incompatible_device_route
          ? 'This study requires a desktop or laptop computer.'
          : 'You have chosen not to take part.');
        app.p('Please return to Prolific and follow the instructions to return your submission.');
        app.main.append(el('a','Return to Prolific',{class:'button',href:cp.completion_route,rel:'noreferrer'}));
        return;
      }
      if(info.previewSlot) {
        app.heading(done && cp.reason==='completed'?'Preview complete':'Preview ended');
        app.p('This local preview has ended. No responses were uploaded.');
        return;
      }
      app.heading(done && cp.reason==='completed'?'Participation complete':'Session ended');
      app.paragraphs(cp.intro?.paragraphs || cp.message || (done && cp.reason==='completed'?'Thank you. Your responses have been saved. Follow the instructions below to complete your participation.':'Thank you for your time. This session has ended.'));
      if(cp.debrief){
        app.main.append(el('h2',cp.debrief.title));app.paragraphs(cp.debrief.paragraphs);
        app.paragraphs(info.research_contacts);app.paragraphs(info.ethics_contact);
      }
      if(cp.withdrawal_code)app.p('Your withdrawal code: '+cp.withdrawal_code);
      if(cp.completion_code)app.p('Your completion code: '+cp.completion_code);
      if(cp.completion_receipt)app.p('Receipt: '+cp.completion_receipt);
      const completed=done && cp.reason==='completed';
      if(!completed && info.cohort_id==='main' && info.study_id==='feedback_overhypothesis'){
        app.p('Please return your submission on Prolific and message the research team there about partial payment for your time.');
        return;
      }
      if(completed && info.compensation_procedure)app.paragraphs(info.compensation_procedure);
      const route=cp.completion_route || (completed?info.completion_redirect_url:info.screenout_route);
      if(typeof route==='string'){
        let url; try {url=new URL(route);} catch {app.p(route);}
        if(url?.protocol==='https:')app.main.append(el('a',completed?'Complete participation':'Return to study platform',{class:'button',href:url.href,rel:'noreferrer'}));
      }
      return;
    }
    default: throw new Error('Unexpected study checkpoint');
  }
}
