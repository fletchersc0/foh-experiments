// This extension gets a separate, previously unused stream. The original roster is immutable.
export function mapCounter(info, count, counter) {
  const map=info.slotMap;
  if (info.conditionCount!==512 || info.conditionOffset!==0 || !Array.isArray(map) ||
      map.length<1 || map.length>39 || count!==512+map.length ||
      !map.every((slot,i)=>slot===513+i) || !Number.isSafeInteger(counter) ||
      counter<0 || counter>=map.length)
    throw Object.assign(new Error('No prepared supplemental place is available.'),{code:'ROSTER_FULL'});
  return map[counter];
}
export function verifyPrevious(info, receipt, count) {
  const slot=mapCounter(info,count,receipt.counter);
  if (receipt.slot!==slot || receipt.build!==info.buildVersion || receipt.count!==count ||
      receipt.source!=='datapipe' || receipt.wave!=='supplement' || receipt.offset!==0 ||
      receipt.global_base!==512 || receipt.counter_count!==512)
    throw new Error('The previous allocation could not be confirmed.');
  return slot;
}
// Called under the existing exclusive browser writer lock, after consent and practice.
// A second attempt on the same device must not draw again, even if the session was closed.
export function claimDraw(storage,scope,key,sid) {
  if (!/^[a-f0-9]{64}$/i.test(key||'') || !sid || !scope) throw new Error('Missing session information.');
  const name=scope+':supplement-claim:'+key, previous=storage.getItem(name);
  if (previous && previous!==sid)
    throw Object.assign(new Error('This place has already been assigned. Resume your original session or contact the research team through Prolific.'),{code:'ALREADY_ASSIGNED'});
  if (!previous) storage.setItem(name,sid);
  if (storage.getItem(name)!==sid) throw new Error('Could not confirm the local assignment record.');
}

// Bind an invitation to the Prolific study and browser session. No URL parameters go into coded data.
export async function invitation(raw,studyID,storage,key,hash) {
  const names=['PROLIFIC_PID','STUDY_ID','SESSION_ID'];
  if(!names.some(k=>raw.has(k))) {
    const saved=JSON.parse(storage.getItem(key)||'null');
    if (saved?.study===studyID && [saved.pid,saved.visit].every(x=>/^[0-9a-f]{64}$/.test(x))) return saved;
    throw new Error('Please open this study using your Prolific invitation.');
  }
  const [pid,study,sid]=names.map(k=>raw.get(k));
  if (!names.every(k=>raw.getAll(k).length===1) || study!==studyID ||
      !/^[a-z0-9]{24}$/i.test(pid||'') || !/^[a-z0-9]{24}$/i.test(sid||''))
    throw new Error('Please open this study using your Prolific invitation.');
  const binding={study,pid:await hash(pid),visit:await hash(sid)};
  storage.setItem(key,JSON.stringify(binding));
  return binding;
}
