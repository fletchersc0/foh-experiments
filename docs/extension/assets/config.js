// Site-relative files are resolved by the entrypoint on Pages and on the local review server.
const STUDIES = {
  feedback_overhypothesis: 512,
  causal_proposition: 200
};

function requireText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing study setting: ' + name);
  return value.trim();
}

function checkHTTPS(value, name) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid study URL: ' + name); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid study URL: ' + name);
  return url.href;
}

function applyCopy(template, values) {
  if (Array.isArray(template)) return template.map(x => applyCopy(x, values)).filter(x => x !== '');
  if (template !== null && typeof template === 'object')
    return Object.fromEntries(Object.entries(template).map(([k, v]) => [k, applyCopy(v, values)]));
  if (typeof template !== 'string') return template;
  return template.replace(/\{\{([a-z_]+)\}\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error('Unknown participant text field: ' + key);
    return values[key];
  });
}

export async function loadStudyInfo(cohort, loadJSON) {
  if (cohort !== 'main') throw new Error('Unknown study cohort.');
  const [config, copies] = await Promise.all([loadJSON('site-config.json'), loadJSON('study-copy.json')]);
  if (config.study_id !== 'feedback_overhypothesis' || !Object.hasOwn(STUDIES,config.study_id) || config.conditionCount !== STUDIES[config.study_id])
    throw new Error('The configured study or number of allocation slots is invalid.');
  const rehearsal = cohort === 'engineering';
  const revised = config.study_id === 'feedback_overhypothesis';
  const phase = rehearsal ? (revised ? 'main' : 'pilot') : cohort;
  const release = config.cohorts?.[phase];
  if (!release || !copies[phase]) throw new Error('Missing study cohort configuration.');
  const strings = {payment_summary:'', compensation_procedure:''};
  if (!rehearsal) {
    if (config.cohorts.pilot?.open === true && config.cohorts.main?.open === true)
      throw new Error('Pilot and main collection share an allocation counter. Open only one cohort in site-config.json.');
    if (release.open !== true) throw new Error('This study is not currently open for participation.');
    if (revised) {
      if (phase !== 'main' || release.copy_version !== 'feedback-main-50-v1')
        throw new Error('This version of the study is closed.');
      if (config.buildVersion !== 'feedback-supplement-cb23d5fcc28b' || release.advertised_payment !== 4.5 ||
          release.payment_currency !== 'GBP' || release.advertised_duration_minutes !== 33)
        throw new Error('The study terms do not match the current release.');
      const researchID=requireText(config.experimentID,'experimentID');
      const restrictedID=requireText(config.linkageExperimentID,'linkageExperimentID');
      if (researchID === restrictedID)
        throw new Error('Separate restricted storage must be configured.');
      const paths = ['completion_redirect_url','no_consent_route','incompatible_device_route']
        .map(key => checkHTTPS(release[key],key));
      if (new Set(paths).size !== paths.length ||
          ['screenout_route','technical_failure_route','withdrawal_route'].some(key => release[key] != null))
        throw new Error('Check the completion and return settings before opening the study.');
      if (release.allocationRecovery != null)
        throw new Error('The counter cannot be overridden in this release.');
      if (config.releaseReady !== true || config.cohorts.pilot?.open !== false ||
          !/^[0-9a-f]{24}$/i.test(config.prolificStudyID || ''))
        throw new Error('The supplemental wave is closed.');
      if (release.conditionOffset !== 0 || !Array.isArray(release.slotMap) ||
          release.slotMap.length !== 39 || !release.slotMap.every((x,i)=>x===513+i))
        throw new Error('Unexpected supplemental roster.');
    }
    requireText(config.experimentID,'experimentID');
    if (!Number.isInteger(release.conditionOffset) || release.conditionOffset < 0 || release.conditionOffset >= config.conditionCount)
      throw new Error('The configured allocation offset is invalid.');
    const currency = requireText(release.payment_currency,'payment_currency').toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Invalid payment currency.');
    if (!Number.isFinite(release.advertised_duration_minutes) || release.advertised_duration_minutes <= 0 ||
        !Number.isFinite(release.advertised_payment) || release.advertised_payment <= 0)
      throw new Error('The study’s duration and payment have not been configured.');
    strings.payment_summary = `The study takes about ${release.advertised_duration_minutes} minutes. You will receive ${new Intl.NumberFormat('en-GB',{style:'currency',currency}).format(release.advertised_payment)} for completing it.`;
    strings.compensation_procedure = requireText(release.compensation_procedure,'compensation_procedure');
    checkHTTPS(release.completion_redirect_url, 'completion_redirect_url');
    for (const key of ['screenout_route','technical_failure_route','withdrawal_route']) {
      if (release[key]) checkHTTPS(release[key],key);
    }
  }
  const copy = applyCopy(copies[phase], strings);
  copy.picf.sections = copy.picf.sections.filter(section => section.paragraphs.length);
  const contacts = copy.debrief.contacts;
  const withdrawal = copy.picf.sections.find(s => s.heading === 'Can I stop or ask for my data to be removed?');
  const version = requireText(release.copy_version,'copy_version');
  const information = copy.picf.sections.map(s => [s.heading,...s.paragraphs].join('\n\n')).join('\n\n');
  const manualReturn = 'Return to Prolific and follow the instructions for returning your submission. If you need assistance, contact the research team through Prolific.';
  return {
    prolificStudyID:config.prolificStudyID, study_id:config.study_id, cohort_id:cohort, buildVersion:config.buildVersion, participantCopy:copy,
    experimentID:rehearsal ? '' : config.experimentID.trim(),
    linkageExperimentID:rehearsal ? '' : (config.linkageExperimentID?.trim() || config.experimentID.trim()),
    conditionCount:config.conditionCount, conditionOffset:release.conditionOffset, slotMap:release.slotMap,
    allocationRecovery:release.allocationRecovery,
    information_sheet_version:version, consent_text_version:version, approved_debrief_version:version,
    approved_information_text:information, approved_information_sheet_text:information,
    approved_consent_text:copy.picf.consent, approved_withdrawal_process:withdrawal.paragraphs.join('\n\n'),
    research_contacts:contacts.slice(0,-1).join('\n\n'), ethics_contact:contacts.at(-1),
    technical_support_contact:contacts[0], privacy_contact:contacts[0],
    advertised_duration_minutes:rehearsal ? null : release.advertised_duration_minutes,
    advertised_payment:rehearsal ? null : release.advertised_payment,
    payment_currency:release.payment_currency, compensation_procedure:strings.compensation_procedure,
    completion_redirect_url:rehearsal ? null : release.completion_redirect_url,
    no_consent_route:rehearsal || !release.no_consent_route ? null : checkHTTPS(release.no_consent_route),
    incompatible_device_route:rehearsal || !release.incompatible_device_route ? null : checkHTTPS(release.incompatible_device_route),
    screenout_route:rehearsal ? null : release.screenout_route || manualReturn,
    technical_failure_route:rehearsal ? null : release.technical_failure_route || manualReturn,
    withdrawal_route:rehearsal ? null : release.withdrawal_route || manualReturn
  };
}

// An open tab can outlive a recruitment wave. Check the public switch again
// before taking a new counter value, without touching any allocation service.
export async function checkWave(info, loadJSON) {
  if (info.study_id!=='feedback_overhypothesis' || info.cohort_id!=='main') return;
  const fresh = await loadStudyInfo('main', loadJSON);
  const keys=['prolificStudyID','study_id','buildVersion','experimentID','linkageExperimentID','conditionCount','conditionOffset',
    'consent_text_version','advertised_payment','advertised_duration_minutes','payment_currency','completion_redirect_url',
    'no_consent_route','incompatible_device_route'];
  if (keys.some(key=>fresh[key]!==info[key]))
    throw Object.assign(new Error('This recruitment wave is closed.'), {code:'ROSTER_FULL'});
}
