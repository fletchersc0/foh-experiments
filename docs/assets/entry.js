// Only the private linkage upload receives the original ID, after consent.
// Both study sites consult the same live registry before displaying eligibility.
export function normalizeID(value) {
  const id=String(value ?? '').trim();
  if(!/^[a-z0-9]{24}$/i.test(id)) throw new Error('Enter a valid 24-character Prolific ID.');
  return id.toLowerCase();
}

export async function participantHash(id) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(normalizeID(id)));
  return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
}

const messages={
  busy:'A check for this ID is already in progress. Continue in your original session or try again later.',
  duplicate:'This ID has already been used to take part in one of these studies.',
  unavailable:'We could not check your ID. Please try again.',
  missing:'Enter the same Prolific ID to continue your saved session.'
};
export function entryError(code) {
  return Object.assign(new Error(messages[code]),{entryStatus:code,participantMessage:messages[code]});
}

async function localCheck(request) {
  // The public rehearsal uses only this browser and origin, isolated from recruitment.
  const key='device-studies:practice-check:v1:'+request.participantHash;
  return navigator.locks.request(key,()=>{
    const existing=JSON.parse(localStorage.getItem(key) || 'null');
    const owns=existing?.owner===request.visitToken && existing.study===request.study;
    const held=existing?.expires>Date.now();
    if(request.action==='release') {
      if(owns && existing.status==='reserved') localStorage.removeItem(key);
      return 'released';
    }
    if(existing?.status==='committed') return owns?'committed':'duplicate';
    if(held && !owns) return 'busy';
    if(request.action==='commit' && (!held || !owns)) return 'expired';
    const status=request.action==='reserve'?'reserved':'committed';
    localStorage.setItem(key,JSON.stringify({owner:request.visitToken,study:request.study,status,
      expires:status==='reserved'?Date.now()+3_600_000:null}));
    return status;
  });
}

async function check(info,ticket,action) {
  const body={action,participantHash:ticket.participantHash,visitToken:ticket.visitToken,
    study:info.study_id,cohort:info.cohort_id};
  if(info.cohort_id==='engineering') return localCheck(body);
  try {
    const response=await fetch(info.registryURL,{method:'POST',credentials:'omit',cache:'no-store',
      referrerPolicy:'no-referrer',headers:{'Content-Type':'text/plain;charset=UTF-8'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
    if(!response.ok) throw new Error();
    return (await response.json()).status;
  }catch { throw entryError('unavailable'); }
}

export async function entryCheck(info,ticket,action) {
  let status=await check(info,ticket,action);
  if(action==='commit' && status==='expired') {
    status=await check(info,ticket,'reserve');
    if(status==='reserved')status=await check(info,ticket,'commit');
  }
  if(action==='release' && (status==='released' || status==='expired')) return;
  if(action==='reserve' && status==='reserved') return;
  if((action==='commit' || action==='reserve') && status==='committed') return;
  throw entryError(status==='duplicate' || status==='busy' ? status : 'unavailable');
}
