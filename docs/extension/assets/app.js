import {invitation} from './guard.js';
import {participantHash} from './entry.js';
import {el,button} from './response.js';
import {renderPages,helpContent} from './screens.js?v=cb23d5fcc28b';
import {Session,studyInfo} from './transport.js?v=cb23d5fcc28b';
import {TrialScreen,trialStates} from './trials.js?v=cb23d5fcc28b';

class Cancelled extends Error {}
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
const infoFor = text => typeof text === 'object' && text !== null ? Object.values(text).flatMap(infoFor) :
  typeof text === 'string' ? text.split(/\n\s*\n/).filter(Boolean) : [];

class ParticipantApp {
  constructor() {
    this.main=document.querySelector('#content');this.dialog=document.querySelector('#dialog');
    this.help=document.querySelector('#help');this.exit=document.querySelector('#exit');
    this.generation=0;this.pauseNumber=0;this.locked=false;this.timerToken=0;
    this.modalKind=null;this.lastInput=performance.now();
    this.help.onclick=()=>this.openHelp();
    this.exit.onclick=()=>this.openExit();
    this.dialog.oncancel=e=>{e.preventDefault();if(this.modalKind==='help' || this.modalKind==='exit')this.closeOverlay();};
    document.addEventListener('visibilitychange',()=>this.visibility('hidden'));
    window.addEventListener('blur',()=>this.visibility('focus'));window.addEventListener('focus',()=>this.visibility('focus'));
    window.addEventListener('pagehide',()=>{if(this.net?.data)this.net.save();});
    window.addEventListener('offline',()=>{if(this.running && this.net.info.cohort_id!=='engineering'){this.record('network_state_changed',{online:false});this.pause('network');}});
    window.addEventListener('online',()=>{if(this.running){this.record('network_state_changed',{online:true});this.net.sendOutstanding();}});
    window.addEventListener('resize',()=>{if(this.running && !this.usable())this.pause('technical');});
    for(const type of ['pointerdown','keydown','touchstart','wheel'])document.addEventListener(type,()=>{this.lastInput=performance.now();},{passive:true});
    setInterval(()=>{if(this.running && this.net.info.study_id==='feedback_overhypothesis' && performance.now()-this.lastInput>=600000)this.pause('inactive');},1000);
  }
  async init() {
    const url=new URL(location.href);
    const supplied=url.searchParams.get('PROLIFIC_PID');
    this.entryPromptKey='device-studies:entry-prompt:'+location.pathname;
    const revisiting=['reload','back_forward'].includes(performance.getEntriesByType('navigation')[0]?.type);
    if(!revisiting || supplied!==null)sessionStorage.setItem(this.entryPromptKey,'1');
    const params=new URLSearchParams(url.search);
    for (const name of ['PROLIFIC_PID','STUDY_ID','SESSION_ID']) url.searchParams.delete(name);
    history.replaceState(null,'',url);
    const info=await studyInfo();
    info.binding=await invitation(params, info.prolificStudyID, sessionStorage,
      'invitation:'+location.pathname+':'+info.buildVersion,participantHash);
    this.net=new Session(info);
    this.net.onDeliveryError=()=>{
      // Checkpoints remain in IndexedDB until DataPipe acknowledges them. If a
      // live upload stalls, invite a retry while the participant is still here.
      if(this.running && !this.outage){this.outage=true;this.pause('network');}
    };
    if(this.net.identity && !sessionStorage.getItem(this.entryPromptKey))return this.restore(false);
    this.net.detach();
    this.entry(supplied || '');
  }
  entry(prefill='',warning='') {
    this.clear('entry');this.progress('');this.heading('Investigating devices with three parts');
    this.p('You will see independent readings from devices with three lights. Each row shows which lights were on or off at the same moment. You will judge statements about how the parts of each device are connected.');
    const info=this.net.info;
    if(info.previewSlot) {
      this.p('Local preview · Assignment '+info.previewSlot+' of 512. No answers will be uploaded. Use fictional responses only.');
      this.help.hidden=this.exit.hidden=true;
      this.next('Start preview',async()=>{
        const cp=await this.net.open('preview'+String(info.previewSlot).padStart(17,'0'));
        sessionStorage.removeItem(this.entryPromptKey);
        if(['evidence','query_response'].includes(cp.state))await this.restore(false);
        else await this.show(cp);
      });
      return;
    }
    if(info.cohort_id==='engineering')this.p('This is a draft.');
    this.help.hidden=this.exit.hidden=true;
    this.main.append(el('label','Prolific ID',{for:'prolific-id'}));
    const field=el('input',null,{id:'prolific-id',type:'text',autocomplete:'off',
      autocapitalize:'none',spellcheck:'false','aria-describedby':'id-check'});
    field.value=prefill;
    const prompt=el('p','Check that your 24-character Prolific ID is correct. Use the same ID if you need to resume this study on this device.',{id:'id-check'});
    this.main.append(field,prompt);
    const go=this.next('Continue',async()=>{
      try{
        const cp=await this.net.open(field.value);
        sessionStorage.removeItem(this.entryPromptKey);
        if(['evidence','query_response'].includes(cp.state))await this.restore(false);
        else await this.show(cp);
      }catch(e){
        if(e.code==='lease_conflict')return this.otherTab(()=>this.entry(field.value));
        throw e;
      }
    });
    const valid=()=>/^[a-z0-9]{24}$/i.test(field.value.trim());
    go.disabled=!valid();
    field.oninput=()=>{go.disabled=!valid();this.status('');};
    field.onkeydown=e=>{if(e.key==='Enter' && !go.disabled)go.click();};
    this.status(warning);
  }
  get running(){return this.net?.lease && this.net?.checkpoint && !['complete','screenout','debrief','eligibility','consent','prolific_id'].includes(this.net.checkpoint.state);}
  usable(){return window.innerWidth>=210 && window.innerHeight>=155;}
  get foreground(){return !document.hidden && document.hasFocus() && this.usable() && (navigator.onLine || this.net?.info.cohort_id==='engineering');}
  get stopped(){return this.modalKind!==null || !this.foreground;}
  async restore(takeover) {
    let cp;
    try {cp=await this.net.resume(takeover);}
    catch(e) {
      if(e.code==='lease_conflict')return this.otherTab();
      throw e;
    }
    this.net.checkpoint=cp;
    await this.net.flush();
    cp=await this.net.request('current');
    if(['evidence','query_response'].includes(cp.state)) {
      this.net.event('pause_started',{reason:'reload'},cp.state);
      this.net.clock.pause();this.net.save();
      this.pause('reload');
    }
    await this.show(cp);
  }
  otherTab(retry=()=>this.restore(false)) {
    this.generation++;this.net.lease=false;this.net.clock.pause();this.locked=false;
    this.closeDialog();
    this.clear('paused');this.progress('');this.heading('Session open in another tab');this.p('Continue in the original tab, or close that tab and then resume here.');
    this.help.hidden=this.exit.hidden=true;
    this.next('Resume here',retry);
  }
  state(name) {
    const previous=this.main.dataset.screen;
    this.main.dataset.screen=name;
    if(this.net?.lease && this.net?.checkpoint && !['complete','screenout'].includes(this.net.checkpoint.state) && previous!==name)
      this.record('state_entered',{from_state:previous || null,to_state:name,reason:'screen displayed'});
  }
  clear(state) {this.generation++;delete this.main.dataset.guideStep;this.main.replaceChildren();this.state(state);}
  heading(text) {const h=el('h1',text,{tabindex:'-1'});this.main.append(h);h.focus({preventScroll:true});}
  p(text) {this.main.append(el('p',text));}
  paragraphs(text){infoFor(text).forEach(t=>this.p(t));}
  progress(text) {
    const label = document.querySelector('#progress');
    label.textContent = text || '';
    label.closest('header').hidden = !text;
  }
  next(label,fn) {const actions=el('div',null,{class:'actions'}),b=button(label,()=>this.act(fn),true);b.dataset.action='continue';actions.append(b);this.main.append(actions);return b;}
  status(text){const n=document.querySelector('#status');n.hidden=!text;n.textContent=text || '';}
  record(type,payload) {
    const net=this.net;
    const ev=net.event(type,payload,this.main.dataset.screen);
    // Queued events and their exact identities survive a network interruption.
    // Crucial boundaries additionally await an explicit flush before proceeding.
    if(!this.flushScheduled){
      this.flushScheduled=true;
      queueMicrotask(()=>{this.flushScheduled=false;net.flush().catch(e=>{
        if(e.code==='lease_conflict')this.otherTab();
        else if(!this.outage && this.running){this.outage=true;this.pause('network');}
      });});
    }
    return ev;
  }
  async move(route,body) {
    const gen=this.generation;
    await this.net.flush();
    const cp=await this.net.request(route,body);
    if(gen===this.generation)return this.show(cp);
  }
  local(){return this.show(this.net.checkpoint);}
  get pilotDraftKey(){return this.net.scope+':pilot-input:'+this.net.identity.session_id;}
  pilotQuestions(){
    this.heading('About the practice display');
    this.p('Both questions are optional. Please leave out names and contact details.');
    const answers=JSON.parse(sessionStorage.getItem(this.pilotDraftKey) || '{}');
    for(const [key,id,prompt] of [
      ['row_meaning','row-meaning','What does one row in the table represent?'],
      ['position_meaning','position-meaning','What, if anything, did the positions of the lights tell you?']
    ]){
      this.main.append(el('label',prompt,{for:id}));
      const field=el('textarea',null,{id,maxlength:'1000',rows:'3',autocomplete:'off'});
      field.value=answers[key] || '';
      answers[key]=field.value;
      field.oninput=()=>{
        answers[key]=field.value;
        sessionStorage.setItem(this.pilotDraftKey,JSON.stringify(answers));
      };
      this.main.append(field);
    }
    this.next('Continue',()=>this.move('step',{action:'pilot_display_questions',...answers}));
  }
  async finishSession(cp) {
    const net=this.net;
    if(cp.reason!=='completed' || cp.cohort_id==='engineering')return net.finishSending();

    const status=el('p','Saving your responses…',{role:'status'});
    this.main.append(status);
    this.p('Please keep this tab open. Your link back to Prolific will appear here when saving is complete.');

    // Read only the local queue. The indicator never controls delivery or the return link.
    let timer, finished=false;
    const update=async()=>{
      try {
        const left=await net.pendingUploads();
        if(finished || !status.isConnected)return;
        const text=left>1 ? 'Saving your responses. '+left+' uploads remaining.' : 'Finishing your upload…';
        if(status.textContent!==text)status.textContent=text;
        if(left>1)timer=setTimeout(update,3000);
      } catch {
        // If the count is unavailable, keep the general saving message.
      }
    };
    timer=setTimeout(update,2500);
    try {await net.finishSending();}
    finally {finished=true;clearTimeout(timer);}
  }

  async show(cp) {
    this.net.checkpoint=cp;
    if(this.net.info.study_id!==cp.study_id || this.net.info.cohort_id!==cp.cohort_id)throw new Error('Wrong study checkpoint');
    if(['complete','screenout'].includes(cp.state)){
      this.clear('saving');this.progress('');this.heading('Finishing your session');
      this.help.hidden=this.exit.hidden=true;
      await this.finishSession(cp);
    }
    this.clear(cp.state);this.progress('');this.status('');
    this.help.hidden=!this.running;this.exit.hidden=['screenout','complete','debrief'].includes(cp.state);
    this.exit.textContent=this.running?'Exit and read the explanation':'Leave study';
    if(this.foreground && !this.modalKind)this.net.clock.resume();
    if(!this.foreground && this.running && !this.modalKind)this.pause(!navigator.onLine?'network':document.hidden?'hidden':'focus');
    if(cp.cohort_id==='pilot'){
      if(cp.state==='pilot_display_questions'){this.trial=null;return this.pilotQuestions();}
      sessionStorage.removeItem(this.pilotDraftKey);
    }
    if(trialStates.has(cp.state)){
      this.trial=new TrialScreen(this,cp);return this.trial.open();
    }
    this.trial=null;await renderPages(this,cp);
    if(cp.state==='debrief' && !this.net.data.debriefSeen){
      this.net.data.debriefSeen=true;
      this.record('debrief_presented',{debrief_version:this.net.info.approved_debrief_version || 'engineering'});
    }
    if(cp.state==='complete' || cp.state==='screenout')this.net.clock.pause();
  }
  async act(fn) {
    if(this.locked || this.modalKind)return;
    this.locked=true;
    try {await fn();}
    catch(e){if(!(e instanceof Cancelled))this.fail(e);}
    finally{this.locked=false;}
  }
  background(promise) {promise.catch(e=>{if(!(e instanceof Cancelled))this.fail(e);});}
  async active(gen=this.generation) {
    while(this.stopped){if(gen!==this.generation)throw new Cancelled();await sleep(45);}
    if(gen!==this.generation)throw new Cancelled();
  }
  async frame() {
    const gen=this.generation;await this.active(gen);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    await this.active(gen);
  }
  async waitVisible(ms,restartAfterPause=false) {
    const gen=this.generation;
    let epoch=this.pauseNumber,end=this.net.clock.time+ms;
    while(true) {
      await this.active(gen);
      if(restartAfterPause && epoch!==this.pauseNumber){epoch=this.pauseNumber;end=this.net.clock.time+ms;}
      const remaining=end-this.net.clock.time;
      if(remaining<=0)return;
      await sleep(Math.min(remaining,100));
    }
  }
  visibility(reason) {
    if(!this.net?.checkpoint)return;
    if(this.running) {
      this.record(reason==='hidden'?'visibility_changed':'focus_changed',reason==='hidden'?{visible:!document.hidden}:{focused:document.hasFocus()});
      if(!this.foreground)this.pause(reason);
    } else if(this.net.data) {
      if(this.foreground)this.net.clock.resume();else this.net.clock.pause();
    }
  }
  overlay(kind,title,content,actions) {
    this.modalKind=kind;
    this.dialog.replaceChildren(el('h2',title,{id:'dialog-title',tabindex:'-1'}),...content);
    const bar=el('div',null,{class:'actions'});bar.append(...actions);this.dialog.append(bar);
    if(!this.dialog.open)this.dialog.showModal();
    this.dialog.querySelector('h2').focus();
  }
  closeDialog(){if(this.dialog.open)this.dialog.close();this.modalKind=null;if(this.net)this.net.helpOpen=false;}
  pause(reason) {
    if(!this.net?.lease || !this.net.checkpoint)return;
    this.net.clock.pause();this.net.save();
    if(this.modalKind)return;
    this.pauseNumber++;
    const state=this.main.dataset.screen;
    if(this.running && reason!=='reload')this.record('pause_started',{reason});
    const descriptions={technical:'Increase the window size until the study controls fit.',network:'Reconnect to continue with the same problem.',inactive:'The study paused after a period of inactivity.',reload:'Your saved session is ready to resume.'};
    this.overlay('pause','Study paused',[el('p',descriptions[reason] || 'Return to this window, then continue when you are ready.')],[
      button('Continue',async()=>{
        if(!this.foreground)return;
        try {
          if(this.outage){await this.net.flush();await this.net.drain();this.outage=false;}
          this.closeDialog();this.net.clock.resume();this.lastInput=performance.now();
          if(this.running)this.record('resume_started',{resumed_from_state:state,checkpoint_id:this.net.checkpoint.trial_id || this.net.identity.session_id,already_visible_row_count:this.trial?.saved.rows || 0});
        }catch(e){this.fail(e);}
      },true),
      button('Exit and read the explanation',()=>this.openExit(true))
    ]);
  }
  openHelp() {
    if(this.modalKind || !this.running)return;
    this.net.clock.pause();this.pauseNumber++;this.net.helpOpen=true;
    this.record('help_opened',{help_page_id:'definitions-confidence'});
    this.overlay('help','Help',[helpContent()],[button('Continue',()=>this.closeOverlay(),true)]);
  }
  closeOverlay() {
    const kind=this.modalKind;
    if(kind==='help')this.record('help_closed',{help_page_id:'definitions-confidence'});
    this.closeDialog();
    if(this.foreground){this.net.clock.resume();(kind==='help'?this.help:this.exit).focus();}
    else this.pause('focus');
  }
  openExit(fromPause=false) {
    if(this.modalKind && !fromPause)return;
    const technical=Boolean(this.main.dataset.screen==='technical_hold' && this.net?.identity);
    const consented=this.running;
    this.net.clock.pause();this.pauseNumber++;
    const leave=button(consented?'Exit and read the explanation':'Leave study',async()=>{
      leave.disabled=true;
      try {
        // Resolve a pending transaction before ending; its response is immutable.
        const pending=this.net.data.pending;
        await this.net.flush();
        if(pending)await this.net.request('trials/'+encodeURIComponent(pending.trial_id)+'/response',pending);
        const cp=await this.net.request('end',{reason:technical?'technical':consented?'early_exit':'withdrawn'});
        this.net.data.pending=null;this.net.save();
        this.closeDialog();this.locked=false;await this.show(cp);
      }catch(e){this.fail(e);}
    });
    this.overlay('exit',consented?'Exit the problems?':'Leave this study?',[el('p',consented?'You can end the problems now and read the study explanation.':'You can leave before starting the problems.')],[
      button('Continue study',()=>this.closeOverlay(),true),leave
    ]);
  }
  fail(error) {
    if(error.code==='lease_conflict')return this.otherTab();
    if(error.entryStatus==='missing'){
      this.closeDialog();
      sessionStorage.setItem(this.entryPromptKey,'1');
      this.net.detach();
      return this.entry('',error.participantMessage);
    }
    this.closeDialog();this.net?.clock.pause();this.locked=false;
    if(!this.net){
      this.clear('technical_hold');this.progress('');this.heading('Study unavailable');
      this.help.hidden=this.exit.hidden=true;
      this.p(error.message || 'The study could not open.');
      this.next('Try again',()=>this.init());
      return;
    }
    const contact=this.net?.info?.technical_support_contact || this.net?.info?.research_contacts;
    const cp=this.net.checkpoint;
    if(error.code==='ROSTER_FULL' && cp?.state==='preparation_complete'){
      this.clear('technical_hold');this.progress('');this.heading('This recruitment wave is closed');
      this.help.hidden=this.exit.hidden=true;
      this.p('Thank you for completing the practice. There are no more places available in this wave.');
      this.p('Please read the study explanation, then return your submission on Prolific and message the research team about partial payment for your time.');
      this.next('Read the study explanation',()=>this.move('end',{reason:'technical'}));
      return;
    }
    if(cp?.state==='complete' && cp.reason==='completed' && cp.cohort_id!=='engineering') {
      this.clear('technical_hold');this.progress('');this.heading('Saving interrupted');
      this.help.hidden=this.exit.hidden=true;
      this.p('We could not confirm that your responses were saved. Please keep this tab open, check your connection and try again.');
      this.next('Retry saving',()=>this.restore(false));
      if(contact)this.paragraphs(contact);
      return;
    }
    this.clear('technical_hold');this.progress('');this.heading('Waiting to resume');
    this.help.hidden=true;
    if(error?.participantMessage)this.p(error.participantMessage);
    this.p(!navigator.onLine?'Reconnect to continue your session.':'The study could not complete the last step. Resume to check your saved place.');
    if(contact)this.paragraphs(contact);
    if(this.net?.lease && this.net?.checkpoint){this.exit.hidden=false;this.exit.textContent='End session due to a technical issue';}
    this.next('Resume session',async()=>{
      if(this.net?.identity && !sessionStorage.getItem(this.entryPromptKey))return this.restore(false);
      if(this.net)return this.entry();
      await this.init();
    });
  }
}
const app=new ParticipantApp();
app.init().catch(e=>app.fail(e));
