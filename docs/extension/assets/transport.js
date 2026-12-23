import {claimDraw} from './guard.js';
import {loadStudyInfo,checkWave} from './config.js?v=cb23d5fcc28b';
import {createState,applyRequest,checkpoint,deliveryDelta,exportRecord,exportRestricted} from './engine.js?v=cb23d5fcc28b';
import {PipeDelivery} from './pipe.js?v=cb23d5fcc28b';
import {normalizeID,participantHash,missingID} from './entry.js';

const site = new URL('../', import.meta.url);

export async function loadJSON(path) {
  const url = new URL(path,site);
  const response = await fetch(url,{credentials:'omit',cache:'no-cache',referrerPolicy:'no-referrer'});
  if(!response.ok) throw new Error('Could not load '+path);
  return response.json();
}

export async function studyInfo() {
  const info = await loadStudyInfo(document.documentElement.dataset.cohort,loadJSON);
  if (info.cohort_id === 'engineering' && info.study_id === 'feedback_overhypothesis') {
    if (!['127.0.0.1','localhost','[::1]'].includes(location.hostname))
      throw new Error('The study preview is available locally only.');
    const slot = Number(new URL(location.href).searchParams.get('slot') ?? 1);
    if (!Number.isSafeInteger(slot) || slot < 1 || slot > 512) throw new Error('Invalid preview slot.');
    info.previewSlot = slot;
  }
  return info;
}

export class VisibleClock {
  constructor(start=0){this.elapsed=start;this.anchor=null;}
  get time(){return this.elapsed+(this.anchor===null?0:performance.now()-this.anchor);}
  pause(){this.elapsed=this.time;this.anchor=null;}
  resume(){if(this.anchor===null)this.anchor=performance.now();}
}

function complete(tx) {
  return new Promise((resolve,reject)=>{
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error || new Error('Could not save this session on this device.'));
    tx.onerror=()=>{}; // The transaction abort reports the definitive outcome.
  });
}
function result(req) {
  return new Promise((resolve,reject)=>{
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
function database(scope) {
  const request=indexedDB.open(scope,1);
  request.onupgradeneeded=()=>{
    const db=request.result;
    db.createObjectStore('sessions');
    db.createObjectStore('events');
    const jobs=db.createObjectStore('outbox',{autoIncrement:true});
    jobs.createIndex('session','session');
  };
  return result(request);
}
const emptyJournal=()=>({sequence:0,events:[],trial:null,instruction:0,demo:0,pending:null,active:0});
const terminal=state=>['complete','screenout'].includes(state);

export class Session {
  constructor(info) {
    this.info=info;
    this.pageId=crypto.randomUUID();
    this.scope='pages-device-study:'+info.buildVersion+':'+info.experimentID+':'+info.linkageExperimentID+':'+info.prolificStudyID+':'+site.pathname+':'+info.study_id+':'+info.cohort_id;
    // A rehearsal or a previous 60-problem build must never resume into the new main protocol.
    if (info.study_id==='feedback_overhypothesis' && info.cohort_id!=='pilot')
      this.scope+=':feedback-main-50-v1'+(info.previewSlot ? ':'+info.previewSlot : '');
    // One local session can resume after a closed tab. A completed return page
    // is retained only in that tab until it is closed or a new run is started.
    const sid=sessionStorage.getItem(this.scope+':this-tab');
    this.identity=sid?{session_id:sid}:null;
    this.instance=sessionStorage.getItem(this.scope+':writer') || crypto.randomUUID();
    sessionStorage.setItem(this.scope+':writer',this.instance);
    this.clock=new VisibleClock();
    this.operations=Promise.resolve();
    this.lease=false;
    this.checkpoint=null;
    this.helpOpen=false;
  }

  async claim() {
    if(this.lease)return;
    if(!navigator.locks)throw new Error('This study needs a current desktop browser with secure local storage.');
    const claimed=await new Promise((resolve,reject)=>{
      navigator.locks.request(this.scope+':writer-lock',{ifAvailable:true},async lock=>{
        resolve(Boolean(lock));
        if(lock)await new Promise(release=>{this.releaseLock=release;});
      }).catch(reject);
    });
    if(!claimed)throw Object.assign(new Error('Open in another tab'),{code:'lease_conflict'});
    this.lease=true;
    this.db ||= await database(this.scope);
  }

  detach(){
    if(this.identity)sessionStorage.removeItem(this.privateIDKey);
    sessionStorage.removeItem(this.scope+':this-tab');
    this.identity=null;this.record=null;this.checkpoint=null;this.data=null;
    this.terminalReceipt=null;this.pipe=null;
    this.unlock();
  }

  attach(sid) {
    this.identity={session_id:sid};
    sessionStorage.setItem(this.scope+':this-tab',sid);
    this.pipe=new PipeDelivery(this.info,sid);
    this.data=JSON.parse(localStorage.getItem(this.journalKey) || 'null') || emptyJournal();
    this.clock=new VisibleClock(this.data.active);
    this.ctx={info:this.info,sessionId:sid,loadJSON,allocateSlot:async count=>{
      if (!this.pipe.store.assignment) await checkWave(this.info,loadJSON);
      claimDraw(localStorage, this.scope+':person', this.record.entry_hash, sid);
      claimDraw(localStorage, this.scope+':visit', this.info.binding.visit, sid);
      return this.pipe.allocateSlot(count);
    },
      allocationReceipt:()=>this.pipe.allocationReceipt};
  }
  get journalKey(){return this.scope+':journal:'+this.identity.session_id;}
  save(){
    if(!this.data || !this.lease || this.terminalReceipt)return;
    this.data.active=this.clock.time;
    localStorage.setItem(this.journalKey,JSON.stringify(this.data));
  }

  entryKey(hash){return this.scope+':entry:'+hash;}
  get privateIDKey(){return this.scope+':private-id:'+this.identity.session_id;}
  unlock(){
    this.lease=false;this.releaseLock?.();this.releaseLock=null;
  }
  forgetEntry(hash,sid){
    if(!hash)return;
    const key=this.entryKey(hash);
    if(JSON.parse(localStorage.getItem(key) || 'null')?.sid===sid)localStorage.removeItem(key);
  }
  async open(value) {
    const pid=normalizeID(value), hash=await participantHash(pid);
    await this.claim();
    if (hash!==this.info.binding.pid) throw new Error('Enter the Prolific ID from your original invitation.');
    const key=this.entryKey(hash);
    const visit=JSON.parse(localStorage.getItem(key) || 'null');
    if(visit){
      const run=await result(this.db.transaction('sessions').objectStore('sessions').get(visit.sid));
      if(run?.entry_hash===hash){
        this.attach(visit.sid);
        if(!run.linked_at && !run.ended_at)sessionStorage.setItem(this.privateIDKey,pid);
        return this.resume();
      }
    }
    const sid=crypto.randomUUID();
    this.attach(sid);
    sessionStorage.setItem(this.privateIDKey,pid);
    this.record=createState(this.info,sid);
    this.record.entry_hash=hash;
    this.record.invitation_hash=this.info.binding.visit;
    this.eventCount=0;
    await this.persist([]);
    localStorage.setItem(key,JSON.stringify({sid}));
    return checkpoint(this.record,this.info);
  }

  async reload() {
    const sid=this.identity.session_id;
    const tx=this.db.transaction(['sessions','events']);
    const state=tx.objectStore('sessions').get(sid);
    const events=tx.objectStore('events').getAll(IDBKeyRange.bound([sid,0],[sid,Infinity]));
    const [run,history]=await Promise.all([result(state),result(events)]);
    if(!run)throw new Error('Saved session is missing.');
    if(run.closed_checkpoint){this.terminalReceipt=run.closed_checkpoint;this.record=null;return;}
    run.events=history;
    this.eventCount=history.length;
    this.record=run;
  }

  async resume() {
    await this.claim();
    if(!this.identity)throw missingID();
    if(!this.pipe)this.attach(this.identity.session_id);
    await this.reload();
    if(this.terminalReceipt)return this.terminalReceipt;
    const run = this.record;
    if (run.entry_hash!==this.info.binding.pid || run.invitation_hash!==this.info.binding.visit ||
        run.build_version!==this.info.buildVersion) throw new Error('Please return to your original Prolific session.');
    if(!run.ended_at && ['eligibility','consent','prolific_id'].includes(run.state)){
      const pid=sessionStorage.getItem(this.privateIDKey);
      if(!pid || await participantHash(pid)!==run.entry_hash)throw missingID();
    }
    const previousBuild = run.last_resume_build_version ?? run.build_version;
    if (previousBuild !== this.info.buildVersion) {
      // Saved preparation, questions and main material belong to this visit's protocol.
      // Keep them intact when an unfinished participant returns after a deployment.
      run.audit.push({at:new Date().toISOString(), action:'study_build_changed',
        previous_build:previousBuild, current_build:this.info.buildVersion,
        state:run.state, phase:run.phase, position:run.position});
      run.last_resume_build_version = this.info.buildVersion;
      await this.persist([]);
    }
    // ID linkage can have been queued before a refresh. Retry with the exact
    // original file and ensure it exists before the participant proceeds.
    await this.drain(true);
    this.sendOutstanding();
    return checkpoint(this.record,this.info);
  }

  async persist(jobs) {
    const sid=this.identity.session_id, state=this.record;
    const {events=[],...snapshot}=state;
    const tx=this.db.transaction(['sessions','events','outbox'],'readwrite');
    const done=complete(tx);
    tx.objectStore('sessions').put(snapshot,sid);
    for(let i=this.eventCount;i<events.length;i++)tx.objectStore('events').put(events[i],[sid,i]);
    for(const job of jobs)tx.objectStore('outbox').add({session:sid,...job});
    await done;
    this.eventCount=events.length;
  }

  request(route,body) {
    const apply=()=>this.apply(route,body);
    const job=this.operations.then(apply,apply);
    this.operations=job.catch(()=>{});
    return job;
  }

  async apply(route,body) {
    if(route==='current' && this.terminalReceipt)return this.terminalReceipt;
    if(!this.lease)throw Object.assign(new Error('Session is in another tab'),{code:'lease_conflict'});
    const prior=this.record.state;
    const live=this.info.cohort_id!=='engineering';
    const consentVersion=this.info.consent_text_version;
    const accepting=prior==='consent' && route==='step' && body?.agreed===true &&
      (!body.from_state || body.from_state===prior) &&
      (live ? body.action==='consent' && body.consent_text_version===consentVersion :
        body.action==='continue_draft');
    const pid=accepting ? sessionStorage.getItem(this.privateIDKey) : null;
    if(accepting && (!pid || await participantHash(pid)!==this.record.entry_hash))throw missingID();
    try {
      const response=await applyRequest(this.record,route,body,this.ctx);
      const jobs=[];
      // Persist consent and the private ID linkage in one local transaction.
      if(accepting && live)jobs.push({op:'link',pid,withdrawal_code:this.record.withdrawal_code});
      if(live && this.record.linked_at) {
        const delta=deliveryDelta(this.record,route,body,response);
        if(delta){
          jobs.push({op:'checkpoint',key:delta.key,value:delta.record});
          this.record.delivery_cursor=delta.record.event_cursor;
          this.record.delivery_audit_cursor=delta.record.audit_cursor;
          this.record.delivery_revision=delta.record.revision;
          if(this.record.reason==='expired')this.record.expiry_delivered=true;
        }
        if(route==='step' && ['pilot_display_questions','suspicion','final_questions'].includes(prior)){
          jobs.push({op:'private',key:prior,value:exportRestricted(this.record)});
        }
        if(!terminal(prior) && terminal(this.record.state)){
          jobs.push({op:'private',key:'responses',value:exportRestricted(this.record)});
          jobs.push({op:'finish',value:exportRecord(this.record)});
        }
      }
      await this.persist(jobs);
      if(accepting || (this.record.ended_at && !this.record.linked_at)){
        sessionStorage.removeItem(this.privateIDKey);
        if(!accepting)this.forgetEntry(this.record.entry_hash,this.identity.session_id);
      }
      if(jobs.length && !accepting)this.sendOutstanding();
      if(accepting && live){await this.drain(true);this.sendOutstanding();}
      return response;
    }catch(error){
      await this.reload();
      throw error;
    }
  }

  sendOutstanding() {
    this.drain().catch(error=>this.onDeliveryError?.(error));
  }

  // With one tab holding the session's Web Lock, overlapping deliveries cannot
  // race. A closed tab may leave an already-accepted job outstanding: PipeDelivery
  // retries that job with the same identity and immutable request.
  async drain(linkOnly=false) {
    if(!this.db || !this.pipe)return;
    if(this.draining){await this.draining;if(!linkOnly)return this.drain();return;}
    const sid=this.identity.session_id;
    const send=async()=>{
      for(;;) {
        const tx=this.db.transaction('outbox');
        const cursor=await result(tx.objectStore('outbox').index('session').openCursor(IDBKeyRange.only(sid)));
        if(!cursor || (linkOnly && cursor.value.op!=='link'))return;
        const job=cursor.value,key=cursor.primaryKey;
        if(job.op==='link')await this.pipe.saveLink(job.pid,job.withdrawal_code);
        else if(job.op==='checkpoint')await this.pipe.checkpoint(job.key,job.value);
        else if(job.op==='private')await this.pipe.savePrivate(job.key,job.value);
        else if(job.op==='finish')await this.pipe.finish(job.value);
        else throw new Error('Unknown saved delivery.');
        const remove=this.db.transaction('outbox','readwrite'), done=complete(remove);
        remove.objectStore('outbox').delete(key);await done;
      }
    };
    this.draining=send();
    try{await this.draining;}finally{this.draining=null;}
  }
  // A read-only count for the saving screen, scoped to the current session.
  async pendingUploads() {
    const pending=this.db.transaction('outbox').objectStore('outbox').index('session');
    return result(pending.count(IDBKeyRange.only(this.identity.session_id)));
  }

  async finishSending() {
    if(!this.terminalReceipt){
      await this.flush();
      await this.drain();
      const cp=checkpoint(this.record,this.info);
      const {session_id,study_id,cohort_id,state,reason,completion_route,completion_receipt}=cp;
      const receipt={session_id,study_id,cohort_id,state,reason,completion_route,completion_receipt,
        withdrawal_code:cp.withdrawal_code ?? null, debrief:cp.debrief ?? null};
      // A shared computer should not retain trial responses, pilot comments or
      // a participant's ID after all required research and linkage files arrive.
      const tx=this.db.transaction(['sessions','events'],'readwrite'), done=complete(tx);
      tx.objectStore('sessions').put({closed_checkpoint:receipt},session_id);
      tx.objectStore('events').delete(IDBKeyRange.bound([session_id,0],[session_id,Infinity]));
      await done;
      this.forgetEntry(this.record.entry_hash,session_id);
      this.terminalReceipt=receipt;this.record=null;
    }
    const sid=this.identity.session_id;
    this.pipe?.cleanup?.();
    localStorage.removeItem(this.journalKey);
    sessionStorage.removeItem(this.scope+':pilot-input:'+sid);
    if(localStorage.getItem(this.scope+':active')===sid)localStorage.removeItem(this.scope+':active');
    sessionStorage.removeItem(this.privateIDKey);
    this.data=null;this.unlock();
  }
  trialURL(action){return 'trials/'+encodeURIComponent(this.checkpoint.trial_id)+'/'+action;}
  stamp(){
    return {client_wall_time_utc:new Date().toISOString(),client_monotonic_ms:performance.now(),
      active_visible_ms:this.clock.time,document_visible:!document.hidden,window_focused:document.hasFocus(),help_open:this.helpOpen};
  }
  event(type,payload,state,trialId=this.checkpoint?.trial_id || null,eventId=crypto.randomUUID()) {
    if(!this.lease)throw Object.assign(new Error('Open in another tab'),{code:'lease_conflict'});
    const ev={schema:'causal-browser-event-v1',event_id:eventId,study_id:this.info.study_id,cohort_id:this.info.cohort_id,
      session_id:this.identity.session_id,trial_id:trialId,client_instance_id:this.instance,page_instance_id:this.pageId,
      origin:'client',client_sequence:++this.data.sequence,clock:this.stamp(),state_id:state,event_type:type,payload};
    this.data.events.push(ev);
    this.save();
    return ev;
  }
  async flush() {
    if(!this.data || this.terminalReceipt)return;
    if(this.flushing){await this.flushing;if(this.data.events.length)return this.flush();return;}
    const run=async()=>{
      while(this.data.events.length){
        const batch=this.data.events.slice(0,64);
        await this.request('events',{events:batch});
        this.data.events.splice(0,batch.length);
        this.save();
      }
    };
    this.flushing=run();
    try{await this.flushing;}finally{this.flushing=null;}
  }
}
