import {circleComparison} from './circle-comparison.js?v=206067500c88';
import {el,ResponseState,renderResponse,SCALE_ID} from './response.js';
import {graphFigure,shapeText} from './shapes.js';
import {GuidedPractice,isGuidedExample,recordGuideView} from './tutorial.js?v=206067500c88';
import {observationDisplay} from './observation.js?v=206067500c88';

export const trialStates = new Set(['ready','evidence','query_response','post_response','practice_explanation']);

export class TrialScreen {
  constructor(app,cp) {
    this.app=app;this.net=app.net;this.cp=cp;this.id=cp.trial_id;
    this.rowIntervalMs=cp.row_interval_ms ?? 1000;
    if(this.net.data.trial?.id!==this.id) {
      this.net.data.trial={id:this.id,rows:0,choice:null,confidence:null,choiceRT:null,confidenceRT:null,
        evidenceStart:null,queryStart:null,wallQuery:null,paceWarning:false,paceTarget:false};
      this.net.save();
    }
    this.saved=this.net.data.trial;
    this.net.checkpoint=cp;
  }
  request(action,body) { return this.net.request('trials/'+encodeURIComponent(this.id)+'/'+action,body); }
  phase() { return this.evidence?.progress.phase || this.cp.phase; }
  progress(p,stage) {
    if(!p)return;
    const prefix=p.phase==='practice'?'Practice':(p.part_total && stage ? stage : '');
    this.app.progress((prefix?prefix+' · ':'')+'Problem '+(p.part_position || p.position)+' of '+(p.part_total || p.total));
  }
  async open() {
    const {app,cp,net}=this;
    if(cp.phase==='practice')this.progress(cp.progress,cp.stage_label);
    if(cp.state==='practice_explanation')return this.explain(cp.receipt);
    if(cp.state==='post_response')return this.after(cp.receipt,true);
    if(net.data.pending?.trial_id===this.id) {
      app.state('submit_pending');app.heading('Saving your response');
      return this.sendCommit();
    }
    const generation=app.generation;
    this.evidence=await this.request('evidence');
    if(generation!==app.generation)return;
    if(this.evidence.trial_id!==this.id || this.evidence.response_scale_id!==SCALE_ID ||
        this.evidence.observation_count!==this.evidence.observation_rows.length)throw new Error('Invalid current evidence');
    if(isGuidedExample(cp,this.evidence)) {
      this.guide=new GuidedPractice(this);
      this.saved.guided=true;
      this.saved.rows=cp.already_visible_row_count || 0;
      if(cp.state!=='ready' && this.saved.evidenceStart===null) {
        this.saved.evidenceStart=net.clock.time-(cp.evidence_elapsed_active_visible_ms || 0);
      }
      return this.guide.resume();
    }
    if(cp.state==='ready') {
      if(this.phase()==='main' && !cp.immediate_main_start) {
        // Sessions opened on an earlier build retain their original pause.
        app.state('neutral_transition');
        await app.waitVisible(500);
      }
      // A break, practice explanation or part introduction only reaches this
      // checkpoint after Continue. Start ordinary trials as soon as visible.
      await app.active(generation);
      return this.start();
    }
    // Authoritative progress is reconciled with the durable local event queue
    // before restoration. Never replace an interrupted trial with a new draw.
    this.saved.rows=cp.already_visible_row_count;
    if(this.saved.evidenceStart===null) {
      const elapsed=cp.evidence_elapsed_active_visible_ms ?? Math.max(0,(this.saved.rows-1)*this.rowIntervalMs);
      this.saved.evidenceStart=net.clock.time-elapsed;
    }
    this.renderEvidence();
    if(cp.state==='query_response')return this.query(true);
    await app.waitVisible(this.rowIntervalMs,true);
    await this.deliver();
  }
  renderEvidence() {
    const {app,saved,evidence}=this;
    if(this.phase()==='main')app.progress('');
    app.clear('evidence');app.heading('Independent readings');
    app.main.append(el('p','Each row is a separate reading of the same device.',{class:'observation-intro'}));
    this.display=observationDisplay(evidence.module_layout_order);
    for(let i=0;i<saved.rows;i++)this.display.append(evidence.observation_rows[i],false);
    app.main.append(this.display.element);
  }
  async start() {
    const {app,net,evidence,saved}=this;
    saved.evidenceStart=net.clock.time;
    this.renderEvidence();
    app.record('investigation_started',{evidence_release_token:evidence.evidence_release_token,observation_count:evidence.observation_count});
    return this.deliver();
  }
  async revealThrough(count) {
    const {app,net,evidence,saved}=this;
    while(saved.rows<count) {
      await app.active();
      this.display.append(evidence.observation_rows[saved.rows]);
      await app.frame(); // Timestamp the rendered row, not the timer request.
      saved.rows++;
      const elapsed=net.clock.time-saved.evidenceStart;
      app.record('observation_row_revealed',{row_index:saved.rows,evidence_elapsed_active_visible_ms:elapsed,frame_presented:true});
      await app.waitVisible(this.rowIntervalMs,true);
    }
  }
  async deliver() {
    await this.revealThrough(this.evidence.observation_count);
    return this.query(false);
  }
  async query(restored) {
    const {app,net,saved,evidence}=this;
    await net.flush();
    const q=await this.request('query-ready',{evidence_release_token:evidence.evidence_release_token,evidence_elapsed_active_visible_ms:net.clock.time-saved.evidenceStart});
    if(q.trial_id!==this.id || q.response_scale_id!==SCALE_ID)throw new Error('Invalid current question');
    await app.active();
    this.question=q;
    app.state('query_response');
    const judgement=el('div',null,{class:'judgement'});
    const section=el('section',null,{class:'statement'}),title=el('h2','Statement',{tabindex:'-1'});
    const claim=shapeText(q.proposition_text);
    section.append(title,el('p',claim,{class:'proposition'}));
    if(this.guide) {
      section.append(el('p','Could changing the circle make the square more or less likely to be on without the effect going through the triangle?',{class:'guided-definition'}));
    }
    judgement.append(section);app.main.append(judgement);
    title.focus({preventScroll:true});this.display.announce('Statement. '+claim);
    this.model=new ResponseState();
    if(restored) {
      const choice=saved.choice ?? this.cp.choice;
      if(choice===0 || choice===1) {
        this.model.choose(choice);
        const conf=saved.confidence ?? this.cp.confidence_percent;
        if(Number.isInteger(conf))this.model.selectConfidence(conf);
      }
    }
    this.control=renderResponse({model:this.model,order:q.choice_button_order,
      onChoice:(choice,previous,method)=>{
        if(this.paceNotice)this.paceNotice.textContent='';
        saved.choice=choice;saved.confidence=null;saved.confidenceRT=null;saved.choiceRT=this.elapsed();
        app.record('choice_changed',{previous_choice:previous,choice,input_method:method,confidence_reset:previous!==null});
      },
      onConfidence:(n,method)=>{
        saved.confidence=n;saved.confidenceRT=Math.max(0,this.elapsed()-(saved.choiceRT || 0));
        app.record('confidence_selected',{choice:this.model.choice,confidence_percent:n,input_method:method,active_selection:true});
      },onSubmit:()=>app.act(()=>this.commit())});
    // Input is enabled only after the visible query onset is recorded.
    this.control.inert=true;judgement.append(this.control);
    // Keep the evidence in place when the claim fits. On short screens, bring the
    // new statement into view before starting the response clock.
    const bounds = section.getBoundingClientRect();
    if(bounds.top < 0 || bounds.bottom > window.innerHeight) {
      const entirelyBelow = bounds.top >= window.innerHeight;
      const block = entirelyBelow || bounds.height > window.innerHeight ? 'start' : 'nearest';
      section.scrollIntoView({block, inline:'nearest', behavior:'instant'});
    }
    await app.frame();
    if(saved.queryStart===null) {
      saved.queryStart=net.clock.time-(restored ? (this.cp.query_elapsed_active_visible_ms || 0) : 0);
      saved.wallQuery=new Date().toISOString();
    }
    if(!restored || !saved.queryEvent) {
      saved.queryEvent=app.record('query_presented',{query_delivery_token:q.query_delivery_token,frame_presented:true}).event_id;
      net.save();
    }
    if(this.guide)recordGuideView(app,'judgement');
    this.control.inert=false;
    if(this.guide)this.control.querySelector('.actions').prepend(this.guide.navigation('judgement').firstElementChild);
    if(this.phase()==='main' && this.model.choice===null) {
      // A polite notice below the controls never moves the choice buttons or takes focus.
      this.paceNotice=el('div',null,{class:'small choice-pace',role:'status','aria-atomic':'true'});
      this.control.append(this.paceNotice);
      app.background(this.paceChoice());
    }
  }
  async paceChoice() {
    const {app,net,saved,model,paceNotice}=this, generation=app.generation;
    const undecided=()=>app.generation===generation && model.choice===null && !net.data.pending;
    const show=(flag,id,message)=>{
      paceNotice.textContent=message;
      // Restore a visible notice on reload without logging a second exposure.
      if(saved[flag])return;
      saved[flag]=true;
      app.record('reminder_presented',{reminder_id:id,query_elapsed_active_visible_ms:this.elapsed()});
    };
    // Timings are relative to the first painted statement, including on resume.
    // Neither reveal time nor time spent in Help or paused counts.
    const warningMs=15000, targetMs=20000;
    if(this.elapsed()<warningMs)await app.waitVisible(warningMs-this.elapsed());
    if(!undecided())return;
    const remaining=targetMs-this.elapsed();
    if(remaining>0) {
      const seconds=Math.ceil(remaining/1000);
      show('paceWarning','choice-warning-15s',
        'About '+seconds+(seconds===1?' second':' seconds')+' until the 20-second target.');
      await app.waitVisible(Math.max(0,targetMs-this.elapsed()));
    }
    if(undecided())show('paceTarget','choice-target-20s',
      'Please give your best judgement, even if you’re unsure.');
  }
  elapsed() {return Math.max(0,this.net.clock.time-(this.saved.queryStart ?? this.net.clock.time));}
  async commit() {
    const {app,net,model,saved}=this;
    if(net.data.pending)return;
    model.confirm();
    this.control.inert=true;
    const elapsed=this.elapsed(),key=crypto.randomUUID(),id=crypto.randomUUID();
    const value=model.selectedConfidence;
    const props={choice:model.choice,response_event_id:id,idempotency_key:key,confidence_percent:value};
    const event=net.event('response_submit_clicked',props,'query_response',this.id);
    net.data.pending={schema:'causal-browser-response-commit-v1',study_id:net.info.study_id,cohort_id:net.info.cohort_id,
      session_id:net.identity.session_id,trial_id:this.id,query_delivery_token:this.question.query_delivery_token,
      idempotency_key:key,response_event_id:id,client_instance_id:net.instance,page_instance_id:net.pageId,
      client_sequence:++net.data.sequence,commit_kind:'complete',choice:model.choice,
      confidence_percent:value,confidence_explicit_selection:true,confidence_confirmed:true,response_scale_id:SCALE_ID,
      clock:event.clock,rt:{choice_rt_ms:saved.choiceRT,confidence_rt_ms:saved.confidenceRT,
      submit_rt_ms:elapsed,response_active_visible_ms:elapsed}};
    net.save();
    app.clear('submit_pending');app.heading('Saving your response');
    return this.sendCommit();
  }
  async sendCommit() {
    const {net}=this;
    const body=net.data.pending,gen=this.app.generation;
    await net.flush();
    let receipt;
    try { receipt=await this.request('response',body); }
    catch(error) {
      if([400,422].includes(error.status)) {
        const current=await net.request('current');
        if(current.state==='query_response' && current.trial_id===this.id && !current.receipt) {
          // The server explicitly rejected this snapshot. A transport timeout
          // never takes this branch or discards the pending transaction.
          net.data.pending=null;net.save();
          await this.app.show(current);
          this.app.status('Check your answer and confidence, then submit again.');
          return;
        }
      }
      throw error;
    }
    if(gen!==this.app.generation)return;
    if(receipt.trial_id!==this.id || receipt.response_event_id!==body.response_event_id)throw new Error('Commit mismatch');
    net.data.pending=null;net.save();
    return this.after(receipt,false);
  }
  async explain(receipt) {
    const data=await this.request('practice-explanation');
    if(data.trial_id!==this.id || data.phase!=='practice')throw new Error('Invalid practice explanation');
    const {app}=this;
    const advance = () => app.move(this.net.trialURL('advance'),{commit_id:receipt?.commit_id || data.commit_id});
    if (this.cp.study_id === 'feedback_overhypothesis') {
      // Both choices lead to identical hypothetical examples, without a solution.
      const introduceNext = () => {
        app.clear('practice_explanation');
        if (this.cp.preparation_protocol === 'guided-independent-v1' && data.practice_position === 2) {
          app.heading('Practice complete');
          if (this.cp.cohort_id==='pilot') {
            app.p('Each of the 60 main problems uses a new machine.');
            app.p('On some main problems, you will receive feedback after you submit your answer and confidence.');
          } else {
            app.p('Each of the 50 main problems uses a new machine. Part 1 has 20 problems. Part 2 has 30.');
            app.p('You may see feedback after your answer and confidence rating in Part 1. You will work without feedback in Part 2.');
            app.p('You can take a break after problems 10, 20, 30 and 40.');
          }
          app.p('On each main problem, aim to choose your answer within 20 seconds of seeing the statement. You can still answer later. Take the time you need to rate your confidence.');
        } else {
          app.heading('Now try one on your own');
          app.p('Different connections can produce the same readings. Use all eight readings to make your best judgement, then say how sure you are.');
          if (data.practice_position === 1) recordGuideView(app, 'independent_intro', '2026-12-15.6');
        }
        app.next(data.continue_label,advance);
      };
      const compare = circleComparison(this, data, () => {
        this.saved.circleView = 'finished';
        this.net.save();
        introduceNext();
      });
      return compare && this.saved.circleView !== 'finished' ? compare() : introduceNext();
    }
    const guided = data.practice_position === 1 && (this.saved.guided || Boolean(data.alternative_graph));
    app.clear('practice_explanation');app.heading(guided?'Inside this practice machine':'Practice explanation');
    if(guided)app.main.dataset.guideStep='reveal';
    if(!guided)app.p('The statement about this machine is '+(data.truth?'true.':'false.'));
    const order = this.cp.module_layout_order;
    if (data.alternative_graph) {
      const comparison = el('div', null, {class:'practice-machines'});
      if (!guided) comparison.classList.add('independent-machines');
      for (const [label, graph] of [
        ['This practice machine', data.graph],
        ['Another possible machine', data.alternative_graph],
      ]) {
        const panel = el('section');
        panel.append(el('h2', label), graphFigure(graph, order));
        comparison.append(panel);
      }
      app.main.append(comparison);
    } else {
      app.main.append(graphFigure(data.graph, order));
    }
    for (const paragraph of data.explanation_text.split('\n\n')) {
      app.p(shapeText(paragraph));
    }
    if(guided) {
      app.p('Now try one on your own.');
      await app.frame();
      recordGuideView(app, 'reveal', data.alternative_graph ? '1.7.1' : '1.5.0');
    }
    if(this.cp.preparation_protocol === 'guided-independent-v1' && data.practice_position === 2) {
      app.p('The main study begins next. Each problem uses a new machine.');
      app.p('During the main problems you will judge the statements without seeing the machine’s connections or whether your answer was correct.');
    }
    app.next(data.continue_label,advance);
  }
  async after(receipt,resumed) {
    const {app,net,saved}=this;
    if(!receipt?.commit_id)throw new Error('Missing commit receipt');
    net.data.pending=null;net.save();
    if(receipt.next_action==='practice_explanation' || this.phase()==='practice')return this.explain(receipt);
    app.clear('post_response');
    const required=receipt.required_active_visible_ms || 0;
    if(required>0) {
      await app.active();
      const present=receipt.next_action==='present_feedback' && !resumed;
      const silent=receipt.next_action==='silent_interval';
      const acknowledged=receipt.next_action==='resume_after_acknowledged_feedback';
      // An issued message with unknown presentation is never painted a second time.
      // Resume the remaining interval as a neutral screen on full page reload.
      const msg=el('div',present ? receipt.message_text : '',{class:'message',role:'status'});
      app.main.append(msg);await app.frame();
      if(present) {
        const paint=app.record('feedback_painted',{delivery_id:receipt.delivery_id,message_code:receipt.message_code,frame_presented:true});
        saved.paint=paint.event_id;net.save();
      } else if(silent && !saved.intervalStarted) {
        app.record('silent_interval_started',{reason:receipt.suppression_reason==='incomplete_response' || saved.skipped?'incomplete_response':'policy',required_active_visible_ms:required});
      }
      const start=net.clock.time;
      saved.intervalStarted ??= start;net.save();
      const previouslyVisible=resumed ? (saved.intervalVisible || 0) : 0;
      await app.waitVisible(Math.max(0,required-previouslyVisible));
      const duration=previouslyVisible+(net.clock.time-start);
      let interval=saved.intervalEvent;
      if(!interval) {
        interval=app.record('post_response_interval_completed',{
          delivery_id:receipt.delivery_id ?? null,active_visible_duration_ms:duration,was_feedback_interval:present || acknowledged
        }).event_id;saved.intervalEvent=interval;net.save();
      }
      msg.replaceChildren();
      await net.flush();
      return app.move(net.trialURL('advance'),{commit_id:receipt.commit_id,interval_event_id:interval});
    }
    await app.move(net.trialURL('advance'),{commit_id:receipt.commit_id});
  }
}
