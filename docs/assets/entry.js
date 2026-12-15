// Only the private linkage upload receives the original ID, after consent.
// Prolific handles exclusions. This hash identifies an unfinished session only on this device.
export function normalizeID(value) {
  const id=String(value ?? '').trim();
  if(!/^[a-z0-9]{24}$/i.test(id)) throw new Error('Enter a valid 24-character Prolific ID.');
  return id.toLowerCase();
}

export async function participantHash(id) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(normalizeID(id)));
  return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export function missingID() {
  const message='Enter the same Prolific ID to continue your saved session.';
  return Object.assign(new Error(message),{entryStatus:'missing',participantMessage:message});
}
