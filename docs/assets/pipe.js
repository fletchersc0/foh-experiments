// The study owns the session/assignment and the checksummed final export. DataPipe
// receives immutable records, so reloads and network retries reuse the same names.
const API = 'https://pipe.jspsych.org/api/';
const MAX_REQUEST_MS = 18_000;
// The complete event history can exceed 2 MB, even with batched slider checkpoints.
const FINAL_UPLOAD_MS = 60_000;
const KEY = /^[a-zA-Z0-9_.-]{1,100}$/;
const encoder = new TextEncoder();

function requireKey(value, label) {
  if (typeof value !== 'string' || !KEY.test(value)) throw new Error('Invalid ' + label + '.');
  return value;
}

// Canonicalise ordinary JSON so content-addressed retries have identical bytes.
function canonical(value) {
  return JSON.stringify(value, (_key, item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
}

async function digest(value) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

function rejectIdentifiers(record) {
  if (!record || typeof record !== 'object') return;
  for (const [key,value] of Object.entries(record)) {
    if (['prolificid','prolificpid','withdrawalcode','participanthash','visittoken','entryhash','entryticket'].includes(key.replaceAll('_','').toLowerCase()) && value != null) {
      throw new Error('Private participant details must use the restricted record.');
    }
    if (value && typeof value === 'object') rejectIdentifiers(value);
  }
}

class PipeError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function post(endpoint, payload, timeoutMs = MAX_REQUEST_MS) {
  const response = await fetch(API + endpoint + '/', {
    method:'POST', credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
    signal:AbortSignal.timeout(timeoutMs)
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result || (result.error && response.status !== 202)) {
    const code = result?.error || 'INVALID_RESPONSE';
    throw new PipeError('DataPipe could not confirm this request (' + code + ').', response.status, code);
  }
  return {status:response.status, result};
}

function stageDestination(result) {
  const url = new URL(result.databaseURL);
  if (url.protocol !== 'https:' || url.username || url.password ||
      !(url.hostname.endsWith('.firebaseio.com') || url.hostname.endsWith('.firebasedatabase.app')) ||
      !/^[A-Za-z0-9_-]+$/.test(result.sessionId || '')) throw new Error('Unexpected staging service.');
  return {
    url:url.origin, id:result.sessionId,
    maxBytes:Number.isSafeInteger(result.maxTrialBytes) && result.maxTrialBytes > 0 ? result.maxTrialBytes : 16384,
    maxRows:Number.isSafeInteger(result.maxTrials) && result.maxTrials > 0 ? result.maxTrials : 1000
  };
}

export class PipeDelivery {
  constructor(info, sessionId) {
    this.info = info;
    this.study = requireKey(info.study_id,'study ID');
    this.cohort = requireKey(info.cohort_id,'cohort');
    this.sessionId = requireKey(sessionId,'session ID');
    this.live = this.cohort !== 'engineering';
    this.prefix = [this.study, this.cohort, this.sessionId].join('-');
    this.storageKey = 'device-study:datapipe:v1:' + this.prefix;
    this.queue = Promise.resolve();
    this.store = JSON.parse(localStorage.getItem(this.storageKey) || 'null') ||
      {files:{}, checkpoints:{}, nextSequence:0, assignment:null, staging:null};
    if (this.live && (!info.experimentID || !['pilot','main'].includes(this.cohort))) {
      throw new Error('Live data collection has not been configured.');
    }
    this.linkageID = info.linkageExperimentID || info.experimentID;
  }

  persist() {
    // Fail before making another external write if the durable receipt cannot be stored.
    localStorage.setItem(this.storageKey,JSON.stringify(this.store));
  }

  run(work) {
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }

  allocateSlot(count) {
    return this.run(async () => {
      if (!Number.isSafeInteger(count) || count < 1) throw new Error('Missing study roster.');
      const previous = this.store.assignment;
      if (previous?.slot && previous.count === count) return previous.slot;
      if (previous?.slot) throw new Error('The roster changed during this session.');
      if (!this.live) {
        const slot = this.info.previewSlot ?? 1;
        if (!Number.isInteger(slot) || slot < 1 || slot > count) throw new Error('Unknown preview slot.');
        this.store.assignment = {slot,count,source:'engineering'};
        this.persist();
        return slot;
      }
      const total = this.info.conditionCount;
      const offset = this.info.conditionOffset ?? 0;
      if (!Number.isSafeInteger(total) || total < count || !Number.isSafeInteger(offset) ||
          offset < 0 || offset >= total) throw new Error('Invalid condition settings.');
      let counter;
      if (previous?.received != null) {
        counter = previous.received;
      } else if (previous?.requested) {
        // This endpoint increments a global counter without a per-session request ID.
        // A lost acknowledgement cannot be retried without potentially consuming a second slot.
        const repair = this.info.allocationRecovery?.[this.sessionId];
        if (!Number.isInteger(repair) || repair < 0 || repair >= total) {
          throw new Error('We could not confirm your assignment. Contact the researcher through Prolific and quote session ' + this.sessionId + '.');
        }
        counter = repair;
      } else {
        this.store.assignment = {requested:true,count};
        this.persist();
        let reply;
        try {
          reply = await post('condition',{experimentID:this.info.experimentID});
        } catch (error) {
          // Only known rejections guarantee that the allocator never issued a slot.
          const rejected = ['CONDITION_ASSIGNMENT_NOT_ACTIVE','EXPERIMENT_NOT_FOUND','MISSING_PARAMETER'];
          if (rejected.includes(error.code)) {
            this.store.assignment = null;
            this.persist();
          }
          throw error;
        }
        counter = reply.result.condition;
        if (reply.status !== 200 || !Number.isSafeInteger(counter) || counter < 0 || counter >= total) {
          throw new Error('Unexpected condition from DataPipe. Contact the researcher and quote session ' + this.sessionId + '.');
        }
        this.store.assignment = {requested:true,count,received:counter};
        this.persist();
      }
      // The two Feedback waves use disjoint windows. Never wrap within a wave.
      const fixed = this.study === 'feedback_overhypothesis' && this.cohort === 'main';
      const rotated = fixed ? counter - offset : (counter - offset + total) % total;
      const map = this.info.slotMap;
      if ((fixed && (!Array.isArray(map) || !map.length || rotated < 0)) || (Array.isArray(map) && map.length && rotated >= map.length)) {
        throw Object.assign(new Error('All configured places in this recruitment wave have been assigned.'), {code:'ROSTER_FULL'});
      }
      const slot = Array.isArray(map) && map.length ? map[rotated] : 1 + rotated % count;
      if (!Number.isSafeInteger(slot) || slot < 1 || slot > count) {
        throw new Error('Invalid allocation slot in the study settings.');
      }
      this.store.assignment = {slot,count,counter,offset,source:'datapipe'};
      this.persist();
      return slot;
    });
  }

  wrap(kind, record, sequence) {
    return {schema:'pages-datapipe-v1',study_id:this.study,cohort_id:this.cohort,session_id:this.sessionId,
      kind,...(sequence === undefined ? {} : {sequence}),record};
  }

  async upload(experimentID, kind, json, stagedSession = null) {
    const sha = await digest(json);
    const old = this.store.files[kind];
    if (old && old.sha !== sha) throw new Error('This saved record has different contents on retry.');
    if (old?.receipt) return old.receipt;
    const nameFor = copy => {
      const suffix = copy ? '-recovery-' + copy : '';
      return [this.prefix,kind + suffix,sha].join('-') + '.json';
    };
    if (old?.experimentID && old.experimentID !== experimentID) {
      throw new Error('The data destination changed during this session.');
    }
    const entry = old || {sha,filename:nameFor(0),copy:0,experimentID,attempted:false};
    this.store.files[kind] = entry;
    if (!this.live) {
      entry.receipt = {status:'local',filename:entry.filename};
      this.persist();
      return entry.receipt;
    }
    let retrying = entry.attempted;
    for (;;) {
      entry.attempted = true;
      this.persist();
      const request = {experimentID,filename:entry.filename,data:json};
      if (stagedSession) request.sessionId = stagedSession;
      let result;
      try {
        result = await post('data',request,kind === 'final' ? FINAL_UPLOAD_MS : MAX_REQUEST_MS);
      } catch (error) {
        if (!retrying || !['FILE_EXISTS','OSF_FILE_EXISTS'].includes(error.code)) throw error;
        // DataPipe reserves even interrupted filenames for up to 15 minutes. A
        // 400 is not proof of delivery. A single recovery write carries the same
        // session, kind, sequence and hash; the importer deduplicates exact copies.
        // An accepted 201/202 never reaches this branch.
        entry.copy += 1;
        entry.filename = nameFor(entry.copy);
        entry.attempted = false;
        this.persist();
        retrying = false;
        continue;
      }
      if (result.status !== 201 && result.status !== 202) {
        throw new Error('DataPipe returned an unrecognised save receipt.');
      }
      entry.receipt = {status:result.status === 201 ? 'stored' : 'queued',filename:entry.filename};
      this.persist();
      return entry.receipt;
    }
  }

  saveLink(prolificID, withdrawalCode = null) {
    if (typeof prolificID !== 'string' || !prolificID.trim()) throw new Error('Enter a Prolific ID.');
    const record = {prolific_id:prolificID.trim(),withdrawal_code:withdrawalCode ?? null};
    return this.run(() => this.upload(this.linkageID,'link',canonical(this.wrap('link',record))));
  }

  savePrivate(key, record) {
    const kind = 'private-' + requireKey(key,'private record key');
    return this.run(() => this.upload(this.linkageID,kind,canonical(this.wrap(kind,record))));
  }

  async startStaging() {
    if (this.store.staging) return this.store.staging;
    try {
      const response = await post('session',{experimentID:this.info.experimentID,filename:this.prefix + '.json'});
      this.store.staging = stageDestination(response.result);
    } catch {
      // Older deployments, disabled streaming, privacy extensions and temporary
      // outages can use the ordinary, documented data endpoint instead.
      this.store.staging = {disabled:true};
    }
    this.persist();
    return this.store.staging;
  }

  checkpoint(key, record) {
    const kind = 'checkpoint-' + requireKey(key,'checkpoint key');
    rejectIdentifiers(record);
    return this.run(async () => {
      let mark = this.store.checkpoints[kind];
      if (!mark) {
        mark = {sequence:this.store.nextSequence++};
        this.store.checkpoints[kind] = mark;
        this.persist();
      }
      const json = canonical(this.wrap(kind,record,mark.sequence));
      const sha = await digest(json);
      if (mark.sha && mark.sha !== sha) throw new Error('A saved checkpoint changed.');
      if (mark.receipt) return mark.receipt;
      mark.sha = sha;
      this.persist();
      if (this.live && !mark.fallback) {
        const stage = await this.startStaging();
        if (!stage.disabled && mark.sequence < stage.maxRows && encoder.encode(json).byteLength <= stage.maxBytes) {
          try {
            const path = stage.url + '/staging/' + stage.id + '/trials/' + mark.sequence + '.json';
            const resp = await fetch(path,{
              method:'PUT',body:JSON.stringify(json),headers:{'Content-Type':'application/json'},
              credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(MAX_REQUEST_MS)
            });
            if (!resp.ok) throw new Error('Staging write declined.');
            mark.receipt = {status:'staged',sequence:mark.sequence};
            this.persist();
            return mark.receipt;
          } catch {
            // May already be written. The same immutable kind/sequence is used
            // in both paths so its recovered packet and its backup can be merged.
          }
        }
      }
      mark.fallback = true;
      this.persist();
      mark.receipt = await this.upload(this.info.experimentID,kind,json);
      this.persist();
      return mark.receipt;
    });
  }

  finish(record) {
    rejectIdentifiers(record);
    return this.run(async () => {
      const json = canonical(this.wrap('final',record));
      return this.upload(this.info.experimentID,'final',json,this.store.staging?.id);
    });
  }

  cleanup() {
    // Called only after the terminal receipt is durable and the outbox is empty.
    localStorage.removeItem(this.storageKey);
  }

  get allocationReceipt() {
    return this.store.assignment?.slot ? {...this.store.assignment} : null;
  }
}
