// Browser equivalent of the research task's session and trial transitions.
// The transport durably commits the state and any delivery deltas together.
const SHORT_PREPARATION = 'guided-independent-v1';
const shortened = state => state.preparation_protocol === SHORT_PREPARATION;
import {COMMON_DIGEST,ASSIGNMENT_DIGESTS} from './roster.js?v=cb23d5fcc28b';
const CURRENT_PRACTICE_VERSION = '1.8.0';
const mainDesign = state => feedback(state) && state.cohort_id !== 'pilot';
const preparationVersion = state => mainDesign(state) ? CURRENT_PRACTICE_VERSION : '1.7.4';
async function verifyMainCommon(state,common) {
  if (!mainDesign(state)) return;
  expect(common.material_version === CURRENT_PRACTICE_VERSION && common.counts?.main === 551 &&
    await hash(common) === COMMON_DIGEST,422,'The study materials have changed. Please reload the study.');
}
function rowIntervalMs(state) {
  return (state.material_version ?? '0').localeCompare('1.7.4','en',{numeric:true}) >= 0 ? 750 : 1000;
}
function practiceMaterials(state) {
  if (!shortened(state)) return 'materials/legacy-preparation-1.6.1.json';
  // Sessions created with the original two-problem protocol have no material version.
  const version = state.preparation_material_version ?? '1.7.0';
  if (version === CURRENT_PRACTICE_VERSION) return 'materials/common.json';
  expect(['1.7.0','1.7.1','1.7.2','1.7.3','1.7.4'].includes(version), 422, 'Unknown practice material version.');
  return 'materials/legacy-preparation-' + version + '.json';
}
const SCALE = 'choice_confidence_percent_50_100_v1';
const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const feedback = state => state.study_id === 'feedback_overhypothesis';
const current = state => (state.phase === 'practice' ? state.practice : state.main)[state.position - 1];
const isAnswerEvent = event => ['suspicion_answered','final_question_answered'].includes(event.event_type);

function expect(value, status = 409, message = 'This step is unavailable.') {
  if (!value) throw Object.assign(new Error(message), {status, code:'invalid_study_transition'});
}

function shuffle(values) {
  const array = [...values];
  for (let n = array.length; n > 1; n--) {
    let draw;
    const limit = 2**32 - (2**32 % n);
    do { draw = crypto.getRandomValues(new Uint32Array(1))[0]; } while (draw >= limit);
    const j = draw % n;
    [array[n-1],array[j]] = [array[j],array[n-1]];
  }
  return array;
}

function audit(state, action, detail = {}) {
  state.audit.push({at:now(), action, ...detail});
}

export function createState(info, sessionId = uuid()) {
  return {
    schema:'device-pages-session-v1', study_id:info.study_id, cohort_id:info.cohort_id,
    build_version:info.buildVersion ?? info.build_version ?? info.task_build_version ?? 'pages-1', session_id:sessionId,
    participant_id:uuid(), withdrawal_code:uuid(),
    information_sheet_version:info.information_sheet_version ?? null,
    debrief_version:info.approved_debrief_version ?? null, consent_version:null,
    started_at:now(), consented_at:null, linked_at:null, assigned_at:null, ended_at:null, reason:null,
    module_layout_order:shuffle(['A','B','C']), choice_button_order:shuffle([0,1]),
    state:'eligibility', phase:null, position:null, status:'preparing', eligibility_answers:null,
    quiz_index:0, correction:null, questions:[], quiz_attempts:[], transitions:null,
    preparation_protocol:SHORT_PREPARATION, preparation_material_version:preparationVersion(info),
    practice_started:null, practice_finished:null, pilot_display_questions:null,
    practice:[], main:[], allocation_slot:null, assignment:null,
    entry_offset:info.conditionOffset ?? null,
    events:[], audit:[], delivery_cursor:0, delivery_audit_cursor:0,
  };
}

function planned(items) {
  return items.map((item,i) => {
    expect(item.position === i+1 && item.observation_rows.length === item.T, 422, 'Invalid trial material.');
    return {id:uuid(), item, evidence_token:uuid(), runtime_token:uuid(), query_token:null,
      rows_seen:0, evidence_elapsed_ms:0, choice:null, confidence:null, acknowledged:null,
      started_at:null, query_at:null, explanation_at:null, advanced_at:null, commit:null, receipt:null};
  });
}

function progress(state, t) {
  const practice = state.phase === 'practice', segmented = !practice && feedback(state);
  return {phase:state.phase, position:state.position,
    total:practice ? state.practice.length : state.main.length,
    part_position:segmented ? t.item.trial_stage : null, part_total:segmented ? t.item.stage_total : null};
}

function stage(state, t) {
  if (state.phase === 'practice') return 'Practice';
  return {induction:'Part 1',transfer:'Part 2',truthful:'Part 3'}[t.item.stage_id] ?? 'Main problems';
}

function fill(text, substitutions) {
  return text.replace(/\{(\w+)\}/g, (match, key) => substitutions[key] ?? match);
}

function intro(state,t) {
  const p = progress(state,t);
  if (state.state === 'break') {
    const copy = state.transitions.break;
    const paragraphs = [fill(copy.body,{completed:state.position-1,total:p.total})];
    if (feedback(state)) paragraphs.push(copy.feedback_only);
    return {heading:copy.heading, paragraphs:[...paragraphs, copy.closing], button:copy.button};
  }
  const copy = state.transitions.main_introduction;
  const messages = feedback(state) && (t.item.stage_id === 'truthful' ||
    (t.item.stage_id === 'induction' && state.assignment.feedback_policy !== 'no_feedback'));
  return {heading:stage(state,t), paragraphs:[fill(copy.body,{trial_count:p.part_total ?? p.total}),
    messages ? copy.evaluation : copy.no_evaluation], button:copy.button};
}

function debrief(state, info) {
  const copy = info.participantCopy.debrief;
  const paragraphs = [copy.introduction];
  if (feedback(state)) {
    if (state.assignment) {
      const policy = state.assignment.feedback_policy;
      paragraphs.push(copy.groups[policy]);
      const induction = state.main.filter(t => t.item.stage_id === 'induction');
      if (policy !== 'no_feedback' && induction.every(t => !t.receipt?.delivery_id || t.acknowledged !== null)) {
        paragraphs.push(fill(copy.counts,{
          affirmations:induction.filter(t => t.acknowledged === 1).length,
          contradictions:induction.filter(t => t.acknowledged === 0).length}));
      }
    } else paragraphs.push(copy.pre_assignment);
  }
  paragraphs.push(...copy.shared);
  if (state.cohort_id !== 'main') paragraphs.push(...(copy.pilot ?? []));
  if(state.linked_at){
    if(state.withdrawal_code) paragraphs.push(info.approved_withdrawal_process || copy.withdrawal);
    else paragraphs.push('If you would like your responses removed, contact Fletcher Scott or Dr Lauren Saling privately within seven days after reading this explanation. The research team can use your Prolific ID to find your responses. This will not reduce the payment you have earned.');
  }
  if (!info.research_contacts) paragraphs.push(...(copy.contacts ?? []));
  return {title:copy.title, paragraphs, withdrawal_code:state.linked_at ? state.withdrawal_code : null};
}

function receipt(t, replay) {
  if (!t.receipt) return undefined;
  if (!replay) return {...t.receipt};
  const copy = {...t.receipt,result:'already_committed'};
  if (copy.delivery_id) {
    copy.next_action = t.acknowledged !== null ? 'resume_after_acknowledged_feedback' : 'reconcile_delivery';
    copy.message_code = null;
    copy.message_text = null;
  }
  return copy;
}

export function checkpoint(state, info) {
  const immediateMainStart = state.state === 'ready' && state.phase === 'main' &&
    (state.material_version ?? '0').localeCompare('1.7.3','en',{numeric:true}) >= 0;
  const cp = {session_id:state.session_id, participant_id:state.participant_id, study_id:state.study_id,
    cohort_id:state.cohort_id, state:state.state, phase:state.phase, position:state.position,
    module_layout_order:state.module_layout_order, choice_button_order:state.choice_button_order,
    preparation_protocol:state.preparation_protocol ?? null,
    immediate_main_start:immediateMainStart,
    auto_start:immediateMainStart || (shortened(state) && state.phase==='main' && state.position===1),
    total:null, stage_label:null, trial_id:null, already_visible_row_count:0};
  const t = current(state);
  if (t) {
    Object.assign(cp,{trial_id:t.id, row_interval_ms:rowIntervalMs(state), progress:progress(state,t), stage_label:stage(state,t),
      already_visible_row_count:t.rows_seen, evidence_elapsed_active_visible_ms:t.evidence_elapsed_ms,
      choice:t.choice, confidence_percent:t.confidence, receipt:receipt(t,true)});
    cp.total = cp.progress.total;
    if (['part_intro','break'].includes(state.state)) cp.intro = intro(state,t);
    if (state.state === 'query_response') {
      const spans = new Map();
      for (const e of state.events) {
        if (e.trial_id !== t.id || e.state_id !== 'query_response') continue;
        const clock = e.clock.active_visible_ms, span = spans.get(e.page_instance_id);
        spans.set(e.page_instance_id,span ? [Math.min(span[0],clock),Math.max(span[1],clock)] : [clock,clock]);
      }
      cp.query_elapsed_active_visible_ms = [...spans.values()].reduce((sum,[lo,hi]) => sum+hi-lo,0);
    }
  }
  if (state.state === 'consent' && state.cohort_id === 'engineering') cp.draft_picf = info.participantCopy.picf;
  if (state.state === 'comprehension') {
    const q = state.questions[state.quiz_index];
    cp.question = {concept_index:state.quiz_index+1,stem:q.stem,options:q.options,
      attempt:1+state.quiz_attempts.filter(a => a.concept_index === state.quiz_index+1).length,correction:state.correction};
  }
  if (state.state === 'debrief' || (state.state==='screenout' && state.linked_at)) cp.debrief = debrief(state,info);
  if (state.state === 'final_questions' && info.questions) cp.questions = info.questions;
  if (['complete','screenout'].includes(state.state)) {
    const key = {completed:'completion_redirect_url',screenout:'screenout_route',technical:'technical_failure_route',
      expired:'technical_failure_route'}[state.reason] ?? 'withdrawal_route';
    const beforeConsent = state.state === 'screenout' && !state.linked_at;
    const exitURL = beforeConsent && (state.incompatible_device ? info.incompatible_device_route : info.no_consent_route);
    Object.assign(cp,{reason:state.reason,completion_receipt:state.session_id,completion_route:exitURL || info[key] || null,
      withdrawal_code:state.linked_at ? state.withdrawal_code : null});
  }
  return cp;
}

function finish(state, reason) {
  if (state.ended_at) return;
  if (reason === 'completed') {
    expect(state.assignment && state.main.every(t => t.advanced_at));
    if (mainDesign(state)) expect(state.main.length===50 && state.position===50 &&
      state.main.every(t=>t.commit && t.receipt && t.rows_seen===8 && t.interval_ms>=1499.5));
  }
  state.ended_at = now(); state.reason = reason; state.status = reason;
  state.state = reason === 'screenout' ? 'screenout' : reason === 'completed' ? 'complete' : 'debrief';
  audit(state,'session_ended',{reason});
}

function acceptEvents(state, body) {
  const batch = Array.isArray(body) ? body : body.events;
  expect(Array.isArray(batch) && batch.length <= 128,400);
  const existing = new Map(state.events.map(e => [e.event_id,e]));
  const t = current(state);
  for (const e of batch) {
    expect(e.session_id === state.session_id && e.study_id === state.study_id &&
      e.cohort_id === state.cohort_id && e.event_id,400);
    if (existing.has(e.event_id)) {
      expect(JSON.stringify(existing.get(e.event_id)) === JSON.stringify(e),409,'Event replay conflict.');
      continue;
    }
    const p = e.payload;
    if (e.trial_id === t?.id) {
      switch (e.event_type) {
        case 'investigation_started':
          expect(['ready','evidence'].includes(state.state) && p.evidence_release_token === t.evidence_token);
          t.started_at ??= now(); state.state='evidence'; break;
        case 'observation_row_revealed':
          expect(t.started_at && p.row_index >= 1 && p.row_index <= t.item.T);
          expect(p.row_index <= t.rows_seen+1);
          if (p.row_index === t.rows_seen+1) {
            expect(Number.isFinite(p.evidence_elapsed_active_visible_ms) &&
              (t.rows_seen === 0 || p.evidence_elapsed_active_visible_ms >= t.evidence_elapsed_ms+rowIntervalMs(state)-1));
            t.rows_seen=p.row_index;
            t.evidence_elapsed_ms=p.evidence_elapsed_active_visible_ms;
          }
          break;
        case 'choice_changed':
          expect(t.query_token && !t.commit && [0,1].includes(p.choice));
          if (t.choice !== p.choice) t.confidence=null;
          t.choice=p.choice; break;
        case 'confidence_selected':
          expect(t.query_token && !t.commit && p.choice === t.choice && Number.isInteger(p.confidence_percent)
            && p.confidence_percent >= 50 && p.confidence_percent <= 100 && p.active_selection);
          t.confidence=p.confidence_percent; break;
        case 'feedback_painted':
          expect(t.receipt?.delivery_id && t.receipt.delivery_id === p.delivery_id &&
            t.receipt.message_code === p.message_code);
          t.acknowledged=p.message_code; t.acknowledged_at ??= now(); break;
        case 'query_presented':
          expect(t.query_token && p.query_delivery_token === t.query_token);
          t.query_presented = true; break;
      }
    }
    state.events.push(e);
    existing.set(e.event_id,e);
  }
  return {accepted_event_ids:batch.map(e => e.event_id)};
}

async function step(state, info, ctx, b) {
  if (b.action === 'answer' && state.quiz_attempts.some(a => a.attempt_id === b.attempt_id)) return;
  if (b.from_state && b.from_state !== state.state) return;
  switch (b.action) {
    case 'decline_entry': {
      expect(state.state === 'eligibility' && info.no_consent_route && info.incompatible_device_route);
      state.incompatible_device = b.incompatible_device === true;
      finish(state,'screenout');
      return;
    }
    case 'eligibility': {
      expect(state.state === 'eligibility');
      const fields=['adult','english','desktop'];
      state.eligibility_version='shared-three-v1';
      expect(fields.every(k => typeof b.answers?.[k] === 'boolean'),400);
      state.eligibility_answers=Object.fromEntries(fields.map(k => [k,b.answers[k]]));
      if (fields.every(k => b.answers[k])) state.state='consent'; else finish(state,'screenout');
      return;
    }
    case 'consent':
    case 'continue_draft': {
      expect(state.state === 'consent' && typeof b.agreed === 'boolean');
      const synthetic=state.cohort_id === 'engineering';
      expect(synthetic === (b.action === 'continue_draft'));
      if (!b.agreed) { finish(state,'screenout'); return; }
      if (!synthetic) {
        const consentVersion=info.consent_text_version;
        expect(b.consent_text_version && b.consent_text_version === consentVersion);
        // A previous session may be accepting this release's sheet for the first time.
        if (!shortened(state)) {
          state.preparation_protocol=SHORT_PREPARATION;
          state.preparation_material_version=preparationVersion(state);
        }
        state.information_sheet_version=consentVersion;
        state.consent_version=consentVersion; state.consented_at=now();
      } else if (!shortened(state)) {
        state.preparation_protocol=SHORT_PREPARATION;
        state.preparation_material_version=preparationVersion(state);
      }
      state.linked_at=now(); state.state='practice_intro'; return;
    }
    case 'instructions': {
      expect(state.state === 'instructions');
      state.state='practice_intro'; return;
    }
    case 'answer': {
      expect(state.state === 'comprehension' && !state.correction && b.attempt_id);
      const q=state.questions[state.quiz_index];
      expect(Number.isInteger(b.option) && b.option >= 0 && b.option < q.options.length,400);
      const correct=b.option === q.correct_option_zero_based, concept=state.quiz_index+1;
      const attempt=state.quiz_attempts.filter(a => a.concept_index === concept).length+1;
      state.quiz_attempts.push({concept_index:concept,attempt_index:attempt,option:b.option,passed:correct,
        attempt_id:b.attempt_id,at:now()});
      if (correct) {
        state.quiz_index++;
        if (state.quiz_index === state.questions.length) state.state=state.practice_finished ? 'preparation_complete' : 'practice_intro';
      } else if (attempt === 3) finish(state,'screenout');
      else state.correction=q.correction;
      return;
    }
    case 'pilot_display_questions':
      if (state.pilot_display_questions) return;
      expect(state.cohort_id === 'pilot' && state.state === 'pilot_display_questions');
      for (const answer of [b.row_meaning,b.position_meaning]) expect(typeof answer === 'string' && answer.length<=1000,400);
      state.pilot_display_questions={row_meaning:b.row_meaning,position_meaning:b.position_meaning,submitted_at:now()};
      state.position=2; state.state='ready'; return;
    case 'continue':
      switch (state.state) {
        case 'comprehension': expect(state.correction); state.correction=null; return;
        case 'part_intro': state.state='ready'; return;
        case 'break': state.state=feedback(state) && (state.position===21 || (!mainDesign(state) && state.position===51)) ? 'part_intro' : 'ready'; return;
        case 'suspicion': state.state='debrief'; return;
        case 'final_questions':
          if (feedback(state)) finish(state,'completed'); else state.state='debrief'; return;
        case 'debrief':
          if (state.ended_at) state.state='complete';
          else if (feedback(state)) state.state='final_questions';
          else finish(state,'completed');
          return;
      }
  }
  expect(false);
}

async function hash(value) {
  // Files can be downloaded with a different property order. Hash canonical JSON
  // so a custodian can verify the same receipt from the saved Drive bytes.
  const canonical=JSON.stringify(value, (_key,item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key,item[key]])) : item);
  const bytes=new TextEncoder().encode(canonical);
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),x => x.toString(16).padStart(2,'0')).join('');
}

async function trialRequest(state, tid, action, b) {
  const t=[...state.practice,...state.main].find(row => row.id === tid);
  expect(t,404);
  if (action === 'response' && t.commit) {
    // A lost acknowledgement can be retried after the person has already moved on.
    expect(b.response_event_id === t.commit.response_event_id && b.idempotency_key === t.commit.idempotency_key &&
      JSON.stringify(b) === JSON.stringify(t.commit),409,'The saved response differs from this submission.');
    return receipt(t,true);
  }
  if (action === 'advance' && t.advanced_at) {
    expect(b.commit_id === t.receipt.commit_id); return;
  }
  expect(!state.ended_at && t === current(state));
  const item=t.item;
  const pub={schema:'causal-browser-public-trial-v1',study_id:state.study_id,cohort_id:state.cohort_id,
    session_id:state.session_id,trial_id:t.id,runtime_trial_token:t.runtime_token,
    stage_label:stage(state,t),progress:progress(state,t),response_scale_id:SCALE,choice_button_order:state.choice_button_order};
  switch (action) {
    case 'evidence':
      expect(['ready','evidence','query_response'].includes(state.state));
      t.evidence_at ??= now();
      return {...pub,payload_kind:'observations',observation_count:item.T,observation_rows:item.observation_rows,
        module_layout_order:state.module_layout_order,evidence_release_token:t.evidence_token};
    case 'query-ready':
      expect(['evidence','query_response'].includes(state.state) && t.started_at && t.rows_seen === item.T
        && b.evidence_release_token === t.evidence_token);
      if (!t.query_token) {
        expect(b.evidence_elapsed_active_visible_ms >= t.evidence_elapsed_ms+rowIntervalMs(state)-1);
        t.query_token=uuid(); t.query_at=now(); state.state='query_response';
        audit(state,'query_released',{trial_id:t.id,query_delivery_token:t.query_token,
          evidence_elapsed_active_visible_ms:b.evidence_elapsed_active_visible_ms});
      }
      return {...pub,payload_kind:'query',query_delivery_token:t.query_token,proposition_text:item.proposition_text,
        choice_labels:{0:'False',1:'True'},confidence_prompt:'How likely is it that the answer you just chose is correct?',
        confidence_minimum:50,confidence_maximum:100,confidence_step:1,confidence_visual_initial_percent:50,
        confidence_default_response:null,submit_label:'Submit',allow_skip:false,
        skip_available_after_active_visible_ms:null};
    case 'response': {
      expect(state.state === 'query_response' && t.query_presented && t.query_token === b.query_delivery_token);
      expect(b.study_id===state.study_id && b.session_id===state.session_id && b.cohort_id===state.cohort_id &&
        b.trial_id === t.id && b.response_scale_id === SCALE && b.idempotency_key && b.response_event_id,400);
      const practice=state.phase === 'practice';
      expect(b.commit_kind === 'complete' && t.choice === b.choice,422);
      expect([0,1].includes(b.choice) && t.confidence !== null && t.confidence === b.confidence_percent &&
        b.confidence_confirmed && b.confidence_explicit_selection,422);
      const code=practice ? null : item.feedback_by_choice?.[b.choice] ?? null;
      const delivery=code === null ? null : uuid();
      const saved={schema_version:'causal-browser-response-receipt-v1',session_id:state.session_id,trial_id:t.id,
        commit_id:uuid(),response_event_id:b.response_event_id,
        submission_index:[...state.practice,...state.main].filter(r=>r.commit).length,
        committed_at_utc:now(),payload_sha256:await hash(b),result:'committed',
        next_action:practice ? 'practice_explanation' : delivery ? 'present_feedback' : 'silent_interval',
        delivery_id:delivery,message_code:code,message_text:code === null ? null : ['Incorrect','Correct'][code],
        required_active_visible_ms:practice ? null : feedback(state) ? 1500 : 0};
      t.commit=b; t.receipt=saved; state.state=practice ? 'practice_explanation' : 'post_response';
      audit(state,'response_committed',{trial_id:t.id,commit_id:saved.commit_id,
        response_event_id:b.response_event_id,submission_index:saved.submission_index});
      return receipt(t,false);
    }
    case 'feedback-ack': return acceptEvents(state,[b.event]);
    case 'practice-explanation':
      // The checkpoint and timestamp also cover a neutral transition. Feedback
      // practice must never return a solution, including on a resumed visit.
      expect(state.state === 'practice_explanation' && state.phase === 'practice' && t.receipt &&
        (feedback(state) || item.explanation));
      t.explanation_at ??= now();
      return {schema:'causal-browser-practice-explanation-v1',session_id:state.session_id,trial_id:t.id,phase:'practice',
        practice_position:item.position,commit_id:t.receipt.commit_id,...(feedback(state) ? {} : item.explanation),
        continue_label:shortened(state) && item.position===2 ? 'Start main study' : 'Continue'};
    case 'advance': {
      expect(t.receipt && b.commit_id === t.receipt.commit_id);
      const practice=state.phase === 'practice', i=state.position;
      expect(state.state === (practice ? 'practice_explanation' : 'post_response'));
      if (practice) expect(t.explanation_at);
      if (feedback(state) && !practice) {
        const interval=state.events.find(e=>e.event_id===b.interval_event_id && e.trial_id===tid &&
          e.event_type === 'post_response_interval_completed');
        expect(interval?.payload.active_visible_duration_ms>=1499.5);
        t.interval_ms=interval.payload.active_visible_duration_ms;
      }
      t.advanced_at=now();
      if (practice && !shortened(state) && i===1 && state.cohort_id === 'pilot') state.state='pilot_display_questions';
      else if (practice && i===state.practice.length) {
        state.practice_finished=t.advanced_at;
        state.state=shortened(state) || state.quiz_index === 8 ? 'preparation_complete' : 'comprehension';
      } else if (!practice && i===state.main.length) state.state=feedback(state) ? 'suspicion' : 'final_questions';
      else {
        const pause=!practice && (feedback(state) ? i%10 === 0 : [20,40,60].includes(i));
        state.position++; state.state=pause ? 'break' : 'ready';
      }
      return;
    }
    default: expect(false,404);
  }
}

export async function applyRequest(state, route, body = {}, ctx) {
  body ??= {};
  const {info}=ctx;
  // Give an expired feedback participant their debrief, including when they reopen
  // the tab after the application was closed overnight.
  if (feedback(state) && state.assigned_at && !state.ended_at &&
      Date.now()-Date.parse(state.assigned_at)>=86400000) finish(state,'expired');
  if (route === 'current' || route === 'resume') return checkpoint(state,info);
  if (route === 'events') return acceptEvents(state,body);
  if (route.startsWith('trials/')) {
    const [,tid,action]=route.split('/');
    const value=await trialRequest(state,decodeURIComponent(tid),action,body);
    return value ?? checkpoint(state,info);
  }
  switch(route) {
    case 'step': await step(state,info,ctx,body); break;
    case 'practice':
      if (!state.practice.length) {
        expect(state.state === 'practice_intro');
        // A visit that had consented to the longer protocol, then closed before
        // its practice plan was saved, still gets its original type of preparation.
        const common=await ctx.loadJSON(practiceMaterials(state));
        expect(common.study_id === state.study_id,422);
        await verifyMainCommon(state,common);
        if (shortened(state)) expect(common.practice.length === 2,422);
        else expect(common.quiz.length === 8 && common.practice.length === (feedback(state)?5:4),422);
        state.questions=shortened(state) ? [] : common.quiz;
        state.transitions=common.transitions; state.material_version=common.material_version;
        state.materials_manifest_sha256=common.materials_manifest_sha256;
        state.main_allocation_sha256=common.main_allocation_sha256;
        state.practice=planned(common.practice);
        state.phase='practice'; state.position=1; state.state='ready'; state.practice_started=now();
        audit(state,'practice_ledger_created',{practice_trial_count:state.practice.length});
      }
      break;
    case 'assignment':
      if (!state.assignment) {
        expect(state.state === 'preparation_complete' && state.practice_finished &&
          state.practice.length === (shortened(state) ? 2 : feedback(state) ? 5 : 4) &&
          state.practice.every(t=>t.commit && t.explanation_at && t.advanced_at) &&
          (shortened(state) || state.quiz_index===8));
        const common=await ctx.loadJSON(practiceMaterials(state));
        await verifyMainCommon(state,common);
        const cohort=state.cohort_id==='engineering' ? (mainDesign(state)?'main':'pilot') : state.cohort_id;
        if (mainDesign(state) && state.cohort_id==='main' && state.entry_offset!==info.conditionOffset)
          throw Object.assign(new Error('This recruitment wave is closed.'), {code:'ROSTER_FULL'});
        const count=common.counts[cohort];
        const slot=await ctx.allocateSlot(count);
        expect(Number.isInteger(slot) && slot>=513 && slot<=count,409,'No prepared assignment is available.');
        const material=await ctx.loadJSON('materials/'+cohort+'/'+slot+'.json');
        expect(material.assignment.cohort_id === cohort && material.assignment.allocation_slot===slot &&
          material.trials.length===(mainDesign(state)?50:feedback(state)?60:82),422,'The prepared assignment is invalid.');
        const materialHash=await hash(material);
        if(mainDesign(state)) {
          expect(materialHash===ASSIGNMENT_DIGESTS[slot-1],422,'This assignment belongs to a different release.');
          expect(material.trials.every((t,i)=>t.T===8 && t.position===i+1 &&
            t.stage_id===(i<20?'induction':'transfer') && t.stage_total===(i<20?20:30) &&
            t.trial_stage===(i<20?i+1:i-19) && (i<20 || t.feedback_by_choice.every(v=>v===null))),
            422,'Unexpected stage order or feedback.');
        }
        state.material_version=common.material_version;
        state.main=planned(material.trials); state.assignment=material.assignment; state.allocation_slot=slot;
        state.assigned_at=now(); state.assignment_id=uuid();
        state.assignment_sha256=materialHash;
        state.materials_manifest_sha256=common.materials_manifest_sha256;
        state.main_allocation_sha256=common.main_allocation_sha256;
        state.allocation_receipt=ctx.allocationReceipt?.() ?? null;
        state.phase='main'; state.position=1; state.state=shortened(state) ? 'ready' : 'part_intro'; state.status='assigned';
        audit(state,'assignment_created',{allocation_slot:slot,assignment_record_id:state.assignment_id,
          assignment_manifest_sha256:state.assignment_sha256,planned_trial_count:state.main.length});
      }
      break;
    case 'end':
      expect(['early_exit','withdrawn','technical','completed'].includes(body.reason),400);
      if (body.reason==='completed') expect(state.state===(feedback(state)?'final_questions':'debrief'));
      if (!state.ended_at && !state.linked_at && info.no_consent_route && body.reason==='withdrawn') {
        finish(state,'screenout');
      } else if (!state.ended_at) finish(state,body.reason);
      break;
    default: expect(false,404);
  }
  return checkpoint(state,info);
}

// The public export contains all assigned rows, including untouched planned rows.
// Its stable position + cohort + allocation_slot identifies the private offline key.
function exportRow(t, phase) {
  const {position,stage_id,trial_stage,stage_total,T,observation_rows,proposition_text,item_id,source_trial_id}=t.item;
  return {trial_id:t.id,phase,position,stage_id,trial_stage,stage_total,T,observation_rows,proposition_text,item_id,source_trial_id,
    rows_seen:t.rows_seen,evidence_elapsed_ms:t.evidence_elapsed_ms,started_at:t.started_at,
    evidence_at:t.evidence_at ?? null,query_at:t.query_at,explanation_at:t.explanation_at,advanced_at:t.advanced_at,
    choice:t.choice,confidence_percent:t.confidence,query_token:t.query_token,evidence_token:t.evidence_token,
    runtime_token:t.runtime_token,commit:t.commit,receipt:t.receipt,acknowledged:t.acknowledged,
    acknowledged_at:t.acknowledged_at ?? null,interval_ms:t.interval_ms ?? null};
}

function exportEvent(e) {
  if (!isAnswerEvent(e)) return e;
  const {answer,...fields}=e.payload;
  return {...e,payload:{...fields,skipped:answer == null || answer === ''}};
}

function header(s) {
  let practiceSeconds=null;
  if (s.practice_finished) {
    const pilotTime=s.pilot_display_questions ? Date.parse(s.pilot_display_questions.submitted_at)-Date.parse(s.practice[0].advanced_at) : 0;
    practiceSeconds=Math.max(0,Date.parse(s.practice_finished)-Date.parse(s.practice_started)-pilotTime)/1000;
  }
  return {study_id:s.study_id,cohort_id:s.cohort_id,session_id:s.session_id,participant_id:s.participant_id,
    build_version:s.build_version,material_version:s.material_version ?? null,preparation_protocol:s.preparation_protocol ?? null,
    materials_manifest_sha256:s.materials_manifest_sha256 ?? null,main_allocation_sha256:s.main_allocation_sha256 ?? null,
    information_sheet_version:s.information_sheet_version,consent_version:s.consent_version,debrief_version:s.debrief_version,
    started_at:s.started_at,consented_at:s.consented_at,linked_at:s.linked_at,practice_started:s.practice_started,
    practice_finished:s.practice_finished,assigned_at:s.assigned_at,ended_at:s.ended_at,reason:s.reason,status:s.status,
    state:s.state,phase:s.phase,position:s.position,module_layout_order:s.module_layout_order,choice_button_order:s.choice_button_order,
    eligibility_answers:s.eligibility_answers,eligibility_version:s.eligibility_version ?? null,
    quiz_attempts:s.quiz_attempts,assignment:s.assignment,
    allocation_slot:s.allocation_slot,allocation_receipt:s.allocation_receipt ?? null,assignment_id:s.assignment_id ?? null,assignment_sha256:s.assignment_sha256 ?? null,
    preparation:{eligible:s.eligibility_answers ? Object.values(s.eligibility_answers).every(Boolean) : null,
      comprehension_required:!shortened(s),comprehension_passed:shortened(s) ? null : s.quiz_index===8,practice_seconds:practiceSeconds,
      pilot_questions_submitted_at:s.pilot_display_questions?.submitted_at ?? null}};
}

export function exportRecord(s) {
  return {schema:'device-pages-export-v1',...header(s),practice:s.practice.map(t=>exportRow(t,'practice')),
    trials:s.main.map(t=>exportRow(t,'main')),events:s.events.map(exportEvent),audit:s.audit};
}

export function exportRestricted(s) {
  return {study_id:s.study_id,cohort_id:s.cohort_id,session_id:s.session_id,participant_id:s.participant_id,
    withdrawal_code:s.withdrawal_code,pilot_display_questions:s.pilot_display_questions,
    questions:s.events.filter(isAnswerEvent).map(e=>({event_id:e.event_id,event_type:e.event_type,
      at:e.clock?.client_wall_time_utc, ...e.payload}))};
}

// The caller advances the cursors only when this delta and the browser state
// are stored atomically in its outbox. A network retry sends the same record.
export function deliveryDelta(s,route,body={},result={}) {
  if (!s.linked_at) return null;
  const cursor=s.delivery_cursor ?? 0, auditCursor=s.delivery_audit_cursor ?? 0;
  const events=s.events.slice(cursor);
  const revisions=s.delivery_revision ?? 0;
  const changedRows=new Set();
  if (route==='events' || route.endsWith('/feedback-ack')) {
    // Keep every slider event in the local journal and the final export.
    // A slider movement alone must not queue a network save. Returning null
    // leaves delivery_cursor in place, so the next checkpoint includes the
    // pending events, normally together with the confirmed response.
    const changed=events.filter(e=>['investigation_started','choice_changed',
      'query_presented','feedback_painted','suspicion_answered','final_question_answered'].includes(e.event_type));
    if (!changed.length) return null;
    for (const e of changed) if (e.trial_id) changedRows.add(e.trial_id);
  } else if (route.startsWith('trials/')) {
    const [,tid,action]=route.split('/');
    if (!['response','advance'].includes(action)) return null;
    changedRows.add(decodeURIComponent(tid));
  } else if (!['step','assignment','practice','end'].includes(route)) {
    if (s.reason!=='expired' || !['current','resume'].includes(route) || s.expiry_delivered) return null;
  }
  const allPractice=route==='practice', allMain=route==='assignment';
  const record={schema:'device-pages-delta-v1',...header(s),revision:revisions+1,
    event_cursor:s.events.length,audit_cursor:s.audit.length,
    practice:s.practice.filter(t=>allPractice || changedRows.has(t.id)).map(t=>exportRow(t,'practice')),
    trials:s.main.filter(t=>allMain || changedRows.has(t.id)).map(t=>exportRow(t,'main')),
    events:events.map(exportEvent),audit:s.audit.slice(auditCursor)};
  return {key:'revision-'+String(record.revision).padStart(6,'0'),record};
}
