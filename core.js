export const APP_VERSION = '2026.11.30.1';
export const APP_BUILD = '2026-11-30-integridade-conferencia';

export const TEAM_GOAL = 6000;

export const OCCURRENCE_TYPES = Object.freeze([
  'SUBSTITUIÇÃO DE TRAFO',
  'SUBSTITUIÇÃO DE POSTE',
  'SUBSTITUIÇÃO DE CONDUTOR',
  'PODA',
  'LINHA VIVA',
  'CAVA & ROCHA',
  'OUTRO',
  'CHAVES'
]);

export const OCCURRENCE_FORM_VERSION = 1;
export const CHAVES_FIELDS = Object.freeze(['pgKeyRemoved', 'btoKeyRemoved', 'pgKeyInstalled', 'btoKeyInstalled']);
export function chavesRequired(record = {}) {
  return Number(record.formVersion) >= OCCURRENCE_FORM_VERSION && normalizeOccurrenceTypes(record.occurrenceTypes).includes('CHAVES');
}

export const OPERATION_BASES = Object.freeze([
  'ASSÚ', 'CAICÓ', 'CARAÚBAS', 'CURRAIS NOVOS', 'MOSSORÓ', 'PAU DOS FERROS'
]);

export const SERVICE_CONTRACTS = Object.freeze({
  CONTRACT_80938: '4600080938',
  CONTRACT_80939: '4600080939'
});

export const CONTRACT_BY_BASE = Object.freeze({
  'CARAÚBAS': SERVICE_CONTRACTS.CONTRACT_80938,
  'PAU DOS FERROS': SERVICE_CONTRACTS.CONTRACT_80938,
  'CURRAIS NOVOS': SERVICE_CONTRACTS.CONTRACT_80938,
  'CAICÓ': SERVICE_CONTRACTS.CONTRACT_80938,
  'MOSSORÓ': SERVICE_CONTRACTS.CONTRACT_80939,
  'ASSÚ': SERVICE_CONTRACTS.CONTRACT_80939
});

export function contractForBase(base) {
  return CONTRACT_BY_BASE[String(base || '').trim().toUpperCase()] || '';
}

function parseCatalogPrice(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  const text = String(value ?? '').replace(/R\$/gi, '').replace(/\s/g, '').trim();
  if (!text) return null;
  const normalized = text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text;
  const number = Number(normalized);
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : null;
}

export function contractValuesForService(service = {}) {
  const source = service?.contractValues && typeof service.contractValues === 'object' && !Array.isArray(service.contractValues)
    ? service.contractValues
    : {};
  return {
    [SERVICE_CONTRACTS.CONTRACT_80938]: parseCatalogPrice(source[SERVICE_CONTRACTS.CONTRACT_80938] ?? service.value4600080938),
    [SERVICE_CONTRACTS.CONTRACT_80939]: parseCatalogPrice(source[SERVICE_CONTRACTS.CONTRACT_80939] ?? service.value4600080939)
  };
}

export function serviceValueForContract(service, contract) {
  const value = contractValuesForService(service)[String(contract || '')];
  return Number.isFinite(value) ? value : null;
}

export function catalogServiceIdentity(service) {
  return JSON.stringify(['code', 'catalogText', 'unit', 'group'].map(field => String(service?.[field] ?? '').trim()));
}

export function priceServiceForContract(service = {}, contract = '') {
  const referenceValue = serviceValueForContract(service, contract);
  const quantity = parseServiceQuantity(service.quantity);
  return {
    ...service,
    contractValues: contractValuesForService(service),
    contract: String(contract || ''),
    referenceValue,
    totalValue: referenceValue == null || !Number.isFinite(quantity) ? null : Math.round(referenceValue * quantity * 100) / 100,
    pricingError: referenceValue == null ? `Serviço sem valor cadastrado para o contrato ${contract}.` : ''
  };
}

export function repriceServicesForBase(services, base) {
  const contract = contractForBase(base);
  const repriced = normalizeServices(services).map((service) => priceServiceForContract(service, contract));
  return {
    contract,
    services: repriced,
    missingCodes: repriced.filter((service) => service.referenceValue == null).map((service) => service.code || service.catalogKey || 'sem código')
  };
}

export const RECORD_STATUS = Object.freeze({
  DRAFT: 'RASCUNHO',
  PENDING: 'PENDENTE_ENVIO',
  SYNCING_DATA: 'SINCRONIZANDO_DADOS',
  SYNCING_PHOTOS: 'FOTOS_SENDO_SINCRONIZADAS',
  WAITING_SUPERVISOR: 'AGUARDANDO_SUPERVISOR',
  CORRECTION_REQUESTED: 'CORRECAO_SOLICITADA',
  REPLACED: 'SUBSTITUIDA_POR_NOVO_LANCAMENTO',
  ARCHIVED_DUPLICATE: 'DUPLICADA_ARQUIVADA',
  REJECTED: 'REPROVADA',
  APPROVED: 'APROVADA',
  PUBLISHED: 'PUBLICADA',
  ERROR: 'ERRO_SINCRONIZACAO'
});

const STATUS_META = Object.freeze({
  RASCUNHO: ['Rascunho', 'neutral'],
  PENDENTE_ENVIO: ['Pendente de envio', 'warning'],
  SINCRONIZANDO_DADOS: ['Sincronizando dados', 'info'],
  FOTOS_SENDO_SINCRONIZADAS: ['Fotos sendo sincronizadas', 'info'],
  AGUARDANDO_SUPERVISOR: ['Aguardando conferência do supervisor', 'warning'],
  CORRECAO_SOLICITADA: ['Correção solicitada', 'warning'],
  SUBSTITUIDA_POR_NOVO_LANCAMENTO: ['Substituída por novo lançamento', 'neutral'],
  DUPLICADA_ARQUIVADA: ['Duplicidade arquivada', 'neutral'],
  REPROVADA: ['Reprovada', 'danger'],
  APROVADA: ['Aprovada', 'success'],
  PUBLICADA: ['Publicada', 'success'],
  ERRO_SINCRONIZACAO: ['Erro de sincronização', 'danger']
});

export function statusLabel(status, photoCount) {
  if (status === RECORD_STATUS.SYNCING_PHOTOS && Number.isFinite(photoCount)) {
    return `Fotos sendo sincronizadas — ${photoCount}/5`;
  }
  return (STATUS_META[status] || [String(status || 'Sem status'), 'neutral'])[0];
}

export function statusTone(status) {
  return (STATUS_META[status] || ['', 'neutral'])[1];
}

export function correctedAfterResend(record) {
  if (!record?.recordId || record.status !== RECORD_STATUS.WAITING_SUPERVISOR) return false;
  const receipt = record.audit?.lastCorrectionSubmission;
  if (receipt && (receipt.phase !== 'COMPLETE' || !correctionReceiptHasChanges(record, true))) return false;
  const timeline = Array.isArray(record.audit?.timeline) ? record.audit.timeline : [];
  let correctionRequested = false; let resent = false;
  for (const event of timeline) {
    if (['CORRECAO_SOLICITADA', 'CORRECAO_FOTOS_SOLICITADA'].includes(event?.action)) { correctionRequested = true; resent = false; }
    if (event?.action === 'CORRECAO_REENVIADA' && correctionRequested) resent = true;
  }
  return resent;
}

const EDITABLE_CORRECTION_FIELDS = ['base', 'contract', 'team', 'crewLeader', 'occurrenceNumber', 'occurrenceTypes', 'otherOccurrenceType', 'pgPostRemoved', 'pgPostInstalled', 'pgConductorStart', 'pgConductorEnd', ...CHAVES_FIELDS, 'transformer', 'services', 'materials', 'totalServices', 'observation'];
export function correctionFields(record) {
  return Object.fromEntries(EDITABLE_CORRECTION_FIELDS.filter(key => Object.hasOwn(record || {}, key)).map(key => [key, record[key]]));
}

// Compare operational values, ignoring UI-only IDs and catalog search metadata.
export function correctionDataSnapshot(record = {}) {
  const text = value => String(value ?? '').trim();
  const result = {};
  const includeKeys = Number(record.formVersion) >= OCCURRENCE_FORM_VERSION || normalizeOccurrenceTypes(record.occurrenceTypes).includes('CHAVES') || CHAVES_FIELDS.some(key => text(record[key]));
  for (const key of EDITABLE_CORRECTION_FIELDS.filter(key => !['occurrenceTypes', 'transformer', 'services', 'materials', 'totalServices'].includes(key))) {
    if (!CHAVES_FIELDS.includes(key) || includeKeys) result[key] = text(record[key]);
  }
  result.occurrenceTypes = normalizeOccurrenceTypes(record.occurrenceTypes);
  result.transformer = Object.fromEntries(['removedCode', 'removedCia', 'removedBto', 'newCode', 'newCia', 'newBto'].map(key => [key, text(record.transformer?.[key])]));
  result.services = normalizeServices(record.services).map(service => ({ ...Object.fromEntries(['catalogKey', 'code', 'catalogText', 'unit', 'group', 'contract', 'origin'].map(key => [key, text(service[key])])), quantity: parseServiceQuantity(service.quantity), referenceValue: Number(service.referenceValue), totalValue: Number(service.totalValue) }));
  result.materials = normalizeMaterials(record.materials).map(material => ({ code: text(material.code), description: text(material.description), unit: text(material.unit), quantity: parseMaterialQuantity(material.quantity) }));
  result.totalServices = Math.round(Number(record.totalServices ?? occurrenceTotal(record.services)) * 100) / 100;
  return result;
}

export function correctionOriginalSnapshot(record = {}) {
  const snapshot = {
    data: correctionDataSnapshot(record),
    photoStates: normalizePhotoStates(record.photoStates).map(photo => ({
      photoIndex: photo.photoIndex, uploadKey: String(photo.uploadKey || ''),
      serverUrl: photo.serverUrl || (photo.photoIndex <= 5 ? record.photos?.[photo.photoIndex - 1] : photo.photoIndex === 6 ? record.transformerPhotos?.removed : record.transformerPhotos?.installed) || ''
    }))
  };
  const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
  return freeze(JSON.parse(JSON.stringify(snapshot)));
}

export function correctionDelta(original, current = {}) {
  const before = original?.data || correctionDataSnapshot({});
  const after = correctionDataSnapshot(current);
  const expectedPatch = {}, beforePatch = {}, photoPatch = {}, evidencePatch = {};
  for (const key of EDITABLE_CORRECTION_FIELDS) {
    const previous = CHAVES_FIELDS.includes(key) ? (before[key] ?? '') : before[key];
    const next = CHAVES_FIELDS.includes(key) ? (after[key] ?? '') : after[key];
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      expectedPatch[key] = next; beforePatch[key] = previous;
    }
  }
  for (const photo of normalizePhotoStates(current.photoStates)) {
    const previous = original?.photoStates?.[photo.photoIndex - 1] || {};
    if (photo.uploadKey && photo.uploadKey !== previous.uploadKey && (photo.localReady || photo.replacePending || (photo.confirmed && photo.serverUrl))) {
      (photo.photoIndex <= 5 ? photoPatch : evidencePatch)[photo.photoIndex] = { uploadKey: photo.uploadKey };
    }
  }
  return JSON.parse(JSON.stringify({ expectedPatch, beforePatch, photoPatch, evidencePatch }));
}

export function correctionReceiptHasChanges(record = {}, complete = false) {
  const receipt = record.audit?.lastCorrectionSubmission;
  if (!receipt) return false;
  const dataChanged = EDITABLE_CORRECTION_FIELDS.some(key => Object.hasOwn(receipt.expectedPatch || {}, key)
    && Object.hasOwn(receipt.beforePatch || {}, key)
    && JSON.stringify(correctionDataSnapshot({ [key]: receipt.expectedPatch[key] })[key]) !== JSON.stringify(correctionDataSnapshot({ [key]: receipt.beforePatch[key] })[key]));
  const declared = { ...(receipt.photoPatch || {}), ...(receipt.evidencePatch || {}) };
  const verified = index => {
    const photo = normalizePhotoStates(record.photoStates)[Number(index) - 1], entry = record.audit?.photoSubmissions?.[index];
    return entry?.phase === 'COMPLETE' && entry.requestedAt === receipt.requestedAt
      && Date.parse(entry.receivedAt) >= Date.parse(receipt.receivedAt) && entry.expectedUrl && entry.expectedUrl !== (entry.previousUrl || '')
      && photo?.confirmed && photo.uploadKey === entry.uploadKey && photo.serverUrl === entry.expectedUrl
      && (!declared[index] || declared[index].uploadKey === entry.uploadKey);
  };
  if (!complete) return dataChanged || Object.keys(declared).length > 0 || normalizeFailedIndexes(record.audit?.requestedPhotoIndexes).length > 0 || Object.keys(record.audit?.photoSubmissions || {}).some(verified);
  return (dataChanged || Object.keys(record.audit?.photoSubmissions || {}).some(verified)) && Object.keys(declared).every(verified);
}

export function correctionConfirmationMatches(submitted, state, complete = false) {
  const receipt = state?.record?.audit?.lastCorrectionSubmission;
  return state?.recordId === submitted?.recordId && receipt?.requestId === submitted?.correctionRequestId
    && receipt?.requestedAt === submitted?.correctionRequestedAt && Boolean(receipt?.dataVerifiedAt)
    && (complete ? receipt.phase === 'COMPLETE' : ['DATA_VERIFIED', 'COMPLETE'].includes(receipt.phase))
    && correctionReceiptHasChanges(state.record, complete)
    && JSON.stringify(correctionDataSnapshot(submitted)) === JSON.stringify(correctionDataSnapshot(state.record));
}

function dataCommitAmount(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return NaN;
    const cents = Math.round(value * 100);
    // A binary representation artifact is equivalent to its cent value.
    return Number.isSafeInteger(cents) && Math.abs(value - cents / 100) <= Number.EPSILON * value ? cents / 100 : value;
  }
  if (typeof value !== 'string') return NaN;
  const text = value.trim().replace(/^R\$\s*/, '');
  const grouped = /^\d{1,3}(?:\.\d{3})+,\d+$/.test(text);
  if (!grouped && !/^\d+(?:[.,]\d+)?$/.test(text)) return NaN;
  const number = Number((grouped ? text.replace(/\./g, '') : text).replace(',', '.'));
  return Number.isFinite(number) ? number : NaN;
}

function dataCommitSnapshot(record, local = false) {
  const snapshot = correctionDataSnapshot(record);
  for (const field of CHAVES_FIELDS) snapshot[field] ??= '';
  snapshot.occurrenceTypes.sort();
  snapshot.observation = snapshot.observation.replace(/\r\n?/g, '\n');
  normalizeServices(record.services).forEach((service, index) => {
    snapshot.services[index].referenceValue = dataCommitAmount(service.referenceValue);
    snapshot.services[index].totalValue = dataCommitAmount(service.totalValue);
  });
  for (const line of [...snapshot.services, ...snapshot.materials]) {
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) line.quantity = NaN;
  }
  snapshot.totalServices = dataCommitAmount(record.totalServices ?? (local ? occurrenceSnapshotTotal(record.services) : undefined));
  return snapshot;
}

// The field create receipt is compared independently of the correction fingerprint.
// Paths are generated here. Values are only used for the signed-in owner's review.
export function dataCommitDifferences(local = {}, server = {}) {
  const before = dataCommitSnapshot(local, true), after = dataCommitSnapshot(server);
  const differences = [];
  const compare = (field, localValue, serverValue) => {
    if (localValue !== serverValue) differences.push({ field, localValue, serverValue });
  };
  for (const field of Object.keys(before)) {
    if (['occurrenceTypes', 'transformer', 'services', 'materials'].includes(field)) continue;
    compare(field, before[field], after[field]);
  }
  compare('occurrenceTypes', before.occurrenceTypes.join(' | '), after.occurrenceTypes.join(' | '));
  if ([before, after].some(snapshot => snapshot.occurrenceTypes.includes('CHAVES') || CHAVES_FIELDS.some(field => snapshot[field]))) {
    compare('formVersion', Number(local.formVersion ?? 0), Number(server.formVersion ?? 0));
  }
  for (const field of Object.keys(before.transformer)) compare(`transformer.${field}`, before.transformer[field], after.transformer[field]);
  for (const key of ['services', 'materials']) {
    const left = before[key], right = after[key];
    if (!Array.isArray(local[key]) || !Array.isArray(server[key]) || local[key].length !== left.length || server[key].length !== right.length) {
      differences.push({ field: key });
      continue;
    }
    compare(`${key}.length`, left.length, right.length);
    const available = new Set(right.keys());
    const unmatched = left.map((line, index) => {
      const match = [...available].find(position => Object.keys(line).every(field => line[field] === right[position][field]));
      if (match === undefined) return index;
      available.delete(match);
      return -1;
    }).filter(index => index >= 0);
    for (const index of unmatched) {
      const line = left[index];
      const lineId = local[key][index].lineId;
      const match = [...available].find(position => lineId && lineId === server[key][position].lineId)
        ?? [...available].find(position => line.catalogKey && line.catalogKey === right[position].catalogKey)
        ?? [...available].find(position => line.code && line.code === right[position].code);
      const path = `${key}[${index + 1}]`;
      if (match === undefined) { compare(path, line.code || line.description, undefined); continue; }
      available.delete(match);
      for (const field of Object.keys(line)) compare(`${path}.${field}`, line[field], right[match][field]);
    }
    for (const index of available) compare(`${key}.server[${index + 1}]`, undefined, right[index].code || right[index].description);
  }
  return differences;
}

export function dataCommitMatches(record, state) {
  if (record?.correctionMode || record?.correctionRequestId) return correctionConfirmationMatches(record, state);
  if (!record?.recordId || state?.recordId !== record.recordId || state.record?.recordId !== record.recordId || !sameUser(record.user, state.record.user)) return false;
  const photos = normalizePhotoStates(record.photoStates);
  const expected = state.record.audit?.expectedPhotoIndexes;
  const lastIndex = normalizeOccurrenceTypes(record.occurrenceTypes).includes('SUBSTITUIÇÃO DE TRAFO') ? 7 : 5;
  const validPlan = Array.isArray(expected) && new Set(expected).size === expected.length
    && expected.every(index => Number.isInteger(index) && index >= 1 && index <= lastIndex)
    && expected.filter(index => index <= 5).length >= 3 && (lastIndex === 5 || [6, 7].every(index => expected.includes(index)))
    && photos.filter(photo => photo.localReady || photo.confirmed || photo.replacePending).every(photo => expected.includes(photo.photoIndex));
  const reviewed = [RECORD_STATUS.CORRECTION_REQUESTED, RECORD_STATUS.REJECTED, RECORD_STATUS.APPROVED, RECORD_STATUS.PUBLISHED].includes(state.status)
    && !photos.some(photo => photo.localReady || photo.replacePending);
  return (validPlan || reviewed) && !dataCommitDifferences(record, state.record).length;
}

export function confirmedEvidenceReady(record) {
  const states = normalizePhotoStates(record?.photoStates);
  return states.slice(0, 5).filter(photo => photo.confirmed && photo.serverUrl).length >= 3
    && (!normalizeOccurrenceTypes(record?.occurrenceTypes).includes('SUBSTITUIÇÃO DE TRAFO')
      || states.slice(5, 7).every(photo => photo.confirmed && photo.serverUrl))
    && normalizeArray(record?.audit?.expectedPhotoIndexes).every(index => states[Number(index) - 1]?.confirmed);
}

export function synchronizationFeedback(record = {}) {
  const phases = {
    saved: 'ALTERAÇÕES SALVAS NESTE APARELHO', sending: 'ENVIANDO ALTERAÇÕES',
    photos: 'SINCRONIZANDO FOTOS', confirming: 'AGUARDANDO CONFIRMAÇÃO',
    confirmed: record.fiscalCorrection || record.correctionRequestId ? 'CORREÇÃO REENVIADA' : 'ENVIO CONFIRMADO',
    error: 'ERRO — TENTAR NOVAMENTE'
  };
  const phase = record.syncPhase || (record.lastError ? 'error' : 'saved');
  const states = normalizePhotoStates(record.photoStates), applicable = normalizeOccurrenceTypes(record.occurrenceTypes).includes('SUBSTITUIÇÃO DE TRAFO') ? states : states.slice(0, 5);
  const confirmed = applicable.filter(photo => photo.confirmed).length;
  const pending = applicable.filter(photo => !photo.confirmed && (photo.localReady || photo.replacePending)).length;
  const progress = record.syncProgress || {};
  if (phase === 'confirmed' && progress.responseRecovered) return { phase, label: phases.confirmed, detail: 'Confirmação recuperada por releitura no servidor.' };
  const photoLabel = Number.isInteger(progress.photoIndex) && progress.photoIndex >= 1 && progress.photoIndex <= 7 ? `Foto ${progress.photoIndex}` : '';
  const progressLabels = { read_photo: 'lendo neste aparelho', encode_photo: 'preparando envio', upload_photo: 'enviando', confirm_photo: 'confirmando no servidor' };
  const progressDetail = photoLabel && progressLabels[progress.stage] ? `${progress.dataConfirmed ? 'Dados confirmados · ' : ''}${photoLabel}: ${progressLabels[progress.stage]}` : '';
  if (record.lastSyncError?.code === 'DATA_COMMIT_CONFLICT' && !record.correctionMode && !record.fiscalCorrection) {
    return { phase, label: 'DIVERGÊNCIA ENTRE RASCUNHO E SERVIDOR', detail: 'Revise os campos afetados. O rascunho e as fotos continuam neste aparelho.' };
  }
  const photosPending = dataCommitPendingPhotos(record);
  if (photosPending) return { phase, label: `DADOS CONFIRMADOS — ${photosPending} ${photosPending === 1 ? 'FOTO PENDENTE' : 'FOTOS PENDENTES'}`,
    detail: record.lastError || progressDetail || `${confirmed} confirmadas no servidor` };
  return { phase, label: phases[phase] || phases.saved,
    detail: phase === 'saved' ? 'Ainda não confirmadas no servidor.' : phase === 'photos' ? progressDetail || `${confirmed} confirmadas · ${pending} pendentes` : phase === 'confirming' ? 'Validando a persistência pelo UUID.' : record.lastError || '' };
}

export function dataCommitPendingPhotos(record = {}) {
  if (!record.syncProgress?.dataConfirmed || record.syncPhase === 'confirmed' || record.correctionMode || record.correctionRequestId || record.fiscalCorrection) return 0;
  const expected = normalizeArray(record.audit?.expectedPhotoIndexes);
  return normalizePhotoStates(record.photoStates).filter(photo => (!photo.confirmed || photo.replacePending)
    && (expected.includes(photo.photoIndex) || photo.localReady || photo.replacePending)).length;
}

// Persist/log only diagnostic metadata. Error objects can contain HTTP bodies,
// credentials or image data in details/cause; never copy them into the draft/log.
export function synchronizationDiagnostic(error, progress = {}) {
  const stages = ['prepare', 'read_data', 'submit_data', 'read_photo', 'encode_photo', 'upload_photo', 'confirm_photo', 'confirm_record', 'confirm_correction'];
  const types = ['TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'EvalError', 'URIError', 'NotReadableError', 'DataCloneError', 'QuotaExceededError', 'InvalidStateError'];
  const exception = types.find(type => error?.name === type || new RegExp(`\\b${type}\\b`).test(String(error?.message || ''))) || '';
  const code = /^[A-Z][A-Z0-9_]{1,63}$/.test(String(error?.code || '')) ? String(error.code) : exception ? exception.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase() : 'UNEXPECTED_ERROR';
  const issue = error?.details?.details?.catalogIssue;
  const catalogIssue = ['CATALOG_MISMATCH', 'SERVICE_PRICE_NOT_FOUND', 'INVALID_SERVICE', 'INVALID_QUANTITY'].includes(code)
    && Number.isSafeInteger(issue?.serviceIndex) && issue.serviceIndex > 0
    && ['INVALID_REFERENCE', 'INVALID_CONTRACT', 'NOT_FOUND', 'AMBIGUOUS', 'IDENTITY_CHANGED', 'CONTRACT_CHANGED',
      'PRICE_NOT_FOUND', 'INVALID_CATALOG_ENTRY', 'INVALID_QUANTITY', 'PRICE_CHANGED', 'TOTAL_CHANGED'].includes(issue.reason)
    ? { serviceIndex: issue.serviceIndex, reason: issue.reason } : null;
  return { stage: stages.includes(progress.stage) ? progress.stage : 'prepare', code, exception,
    photoIndex: Number.isInteger(progress.photoIndex) && progress.photoIndex >= 1 && progress.photoIndex <= 7 ? progress.photoIndex : 0,
    dataConfirmed: progress.dataConfirmed === true, ...(catalogIssue ? { catalogIssue } : {}) };
}

export function synchronizationFailureMessage(diagnostic, fallback = '') {
  if (['AUTH_REQUIRED', 'FORBIDDEN', 'FISCAL_ASSIGNMENT_CHANGED', 'FISCAL_CORRECTION_REQUIRED', 'SESSION_CHANGED', 'CORRECTION_DEADLINE_EXPIRED', 'RECORD_REMOVED'].includes(diagnostic.code)) return fallback;
  const messages = {
    CORRECTION_WRITE_FAILED: 'A gravação da correção foi interrompida. Tente sincronizar novamente. O rascunho foi preservado.',
    CORRECTION_PERSISTENCE_MISMATCH: 'A planilha devolveu dados diferentes dos enviados. A correção permanece pendente e o rascunho foi preservado.',
    CORRECTION_STATUS_UNCONFIRMED: 'Dados confirmados. A situação final da correção ainda precisa ser confirmada. Tente sincronizar novamente.',
    CORRECTION_UPDATE_CONFLICT: 'Os dados no servidor mudaram durante a correção. O rascunho foi preservado. Solicite a conferência do Supervisor.',
    PHOTO_WRITE_FAILED: 'A gravação da fotografia foi interrompida. Tente sincronizar novamente.',
    PHOTO_CONFIRMATION_PENDING: 'Ainda há fotografias pendentes de confirmação. Tente sincronizar novamente.'
  };
  if (messages[diagnostic.code]) return `${messages[diagnostic.code]} Referência: ${diagnostic.code}.`;
  const stageLabels = { read_photo: 'ler a foto neste aparelho', encode_photo: 'preparar a foto', upload_photo: 'enviar a foto', confirm_photo: 'confirmar a foto no servidor', confirm_correction: 'confirmar a correção no servidor' };
  const label = stageLabels[diagnostic.stage];
  if (!label) return fallback;
  return `${diagnostic.dataConfirmed ? 'Dados confirmados. ' : ''}${diagnostic.photoIndex ? `Foto ${diagnostic.photoIndex} pendente. ` : ''}Não foi possível ${label}. Tente novamente para retomar. O rascunho foi preservado. Referência: ${diagnostic.stage}/${diagnostic.code}.`;
}

export function openPhotoSyncRequest(record, recipient = '') {
  if (!record?.recordId || record.status !== RECORD_STATUS.SYNCING_PHOTOS) return null;
  const request = record.audit?.photoSyncRequest;
  if (!request || request.status !== 'OPEN' || request.reason !== 'FOTOS_PENDENTES') return null;
  if (record.user && !sameUser(record.user, request.recipient)) return null;
  if (recipient && !sameUser(request.recipient, recipient)) return null;
  return request;
}

// O login atual identifica a pessoa pelo nome, não pela equipe.
export function sameUser(left, right) {
  const key = (value) => normalizeText(value).replace(/\s+/g, ' ');
  return Boolean(key(left)) && key(left) === key(right);
}

export function normalizeTeamDirectory(entries) {
  if (!Array.isArray(entries) || !entries.length) throw new Error('Relação de equipes indisponível.');
  const byKey = new Map();
  for (const entry of entries) {
    const base = OPERATION_BASES.find((value) => normalizeText(value) === normalizeText(entry?.base));
    const team = String(entry?.team || '').trim();
    const crewLeader = String(entry?.crewLeader || '').trim();
    if (!base || !team || !crewLeader || ['EQUIPE', 'CHEFE DE TURMA'].includes(normalizeText(crewLeader))) throw new Error('Relação de equipes inválida.');
    const key = `${base}|${normalizeText(team)}`;
    const previous = byKey.get(key);
    if (previous && normalizeText(previous.crewLeader) !== normalizeText(crewLeader)) throw new Error('Equipe com chefes conflitantes no cadastro.');
    byKey.set(key, { base, team, crewLeader });
  }
  return [...byKey.values()];
}

export function teamsForBase(entries = [], base = '') {
  return entries.filter((entry) => normalizeText(entry.base) === normalizeText(base));
}

export function teamDirectoryEntry(entries = [], base = '', team = '') {
  return teamsForBase(entries, base).find((entry) => normalizeText(entry.team) === normalizeText(team)) || null;
}

export function occurrenceDate(record = {}) {
  const value = record.registeredAt || record.createdAt;
  return value ? operationalDate(value) : '';
}

export function dateInRange(date, { from = '', to = '' } = {}) {
  return validDateRange(from, to) && ((!from && !to) || Boolean(date)) && (!from || date >= from) && (!to || date <= to);
}

export function uniqueRecordsById(records = []) {
  const byId = new Map();
  for (const record of normalizeArray(records, 'records')) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    const recordId = String(record.recordId || '').trim();
    if (!recordId || byId.has(recordId)) continue;
    byId.set(recordId, record);
  }
  return [...byId.values()];
}

export function mineNeedsAttention(record) {
  if (record?.status === RECORD_STATUS.CORRECTION_REQUESTED || record?.status === RECORD_STATUS.SYNCING_PHOTOS) return true;
  return record?.status === RECORD_STATUS.ERROR && (
    record.serverStatus === RECORD_STATUS.SYNCING_PHOTOS
    || (record.serverConfirmed && normalizePhotoStates(record.photoStates).some((photo) => photo.localReady && !photo.confirmed))
  );
}

export function supervisorDateWindow(mode, today = operationalDate()) {
  if (mode === 'today') return { from: today, to: today };
  if (mode === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  return { from: '', to: '' };
}

export function validDateRange(from, to) {
  const valid = (value) => !value || (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value);
  return valid(from) && valid(to) && (!from || !to || from <= to);
}

export function nextVisibleRecordId(beforeIds, currentId, afterIds) {
  const index = beforeIds.indexOf(currentId);
  if (index < 0) return '';
  const remaining = new Set(afterIds);
  return beforeIds.slice(index + 1).find((id) => remaining.has(id)) || '';
}

export function supervisorKpis(records = []) {
  const unique = uniqueRecordsById(records);
  const count = (...statuses) => unique.filter((record) => statuses.includes(correctionTiming(record).expired ? RECORD_STATUS.REJECTED : record.status)).length;
  const published = count(RECORD_STATUS.PUBLISHED, 'APROVADA_E_PUBLICADA');
  const waitingConference = count(RECORD_STATUS.WAITING_SUPERVISOR);
  const waitingCorrection = count(RECORD_STATUS.CORRECTION_REQUESTED);
  const rejected = count(RECORD_STATUS.REJECTED);
  const pendingSync = count(RECORD_STATUS.SYNCING_PHOTOS);
  return {
    published,
    waitingConference,
    waitingCorrection,
    rejected,
    pendingSync,
    pending: waitingCorrection + pendingSync
  };
}

export function normalizeText(value) {
  return String(value ?? '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function normalizeArray(value, label = 'valor') {
  if (Array.isArray(value)) return value;
  if (value == null || value === '') return [];
  globalThis.console?.warn?.(`[Contrato] ${label} deveria ser Array; usando [].`, { type: typeof value });
  return [];
}

export function normalizeServices(value, label = 'services') {
  return normalizeArray(value, label)
    .filter((service) => service && typeof service === 'object' && !Array.isArray(service));
}

export function parseServiceQuantity(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const text = String(value ?? '').trim();
  if (!/^\d+(?:[.,]\d*)?$/.test(text)) return NaN;
  return Number(text.replace(',', '.'));
}

export function serializeServicesForBackend(value) {
  return normalizeServices(value).map((service) => {
    const quantity = parseServiceQuantity(service.quantity);
    return { ...service, quantity: Number.isFinite(quantity) ? quantity : service.quantity };
  });
}

export function historicalServiceIndex(service, originalServices = [], recordId = '') {
  return normalizeServices(originalServices).findIndex((previous, index) => {
    const sameLine = previous.lineId
      ? Boolean(service?.lineId) && previous.lineId === service.lineId
      : (!service?.lineId || service.lineId === `historical:${recordId}:${index}`);
    return sameLine && ['catalogKey', 'code', 'catalogText', 'unit', 'group', 'origin', 'contract'].every((field) => String(previous[field] ?? '') === String(service?.[field] ?? ''))
      && Number(previous.referenceValue) === Number(service?.referenceValue);
  });
}

export function occurrenceSnapshotTotal(services, originalServices = [], recordId = '') {
  const total = normalizeServices(services).reduce((sum, service) => {
    const index = historicalServiceIndex(service, originalServices, recordId);
    const previous = index >= 0 ? originalServices[index] : null;
    const unchangedQuantity = previous && parseServiceQuantity(previous.quantity) === parseServiceQuantity(service.quantity);
    const lineTotal = unchangedQuantity ? Number(previous.totalValue) : Math.round(serviceTotal(service) * 100) / 100;
    return sum + (Number.isFinite(lineTotal) ? lineTotal : 0);
  }, 0);
  return Math.round(total * 100) / 100;
}

export function serviceSnapshotErrors(value) {
  if (!Array.isArray(value) || !value.length) return ['A ocorrência não possui um snapshot válido dos serviços.'];
  const errors = [];
  value.forEach((service, index) => {
    const quantity = parseServiceQuantity(service?.quantity);
    const unitValue = service?.referenceValue;
    const total = service?.totalValue;
    const validNumber = (number) => ['number', 'string'].includes(typeof number) && String(number).trim() !== '' && Number.isFinite(Number(number)) && Number(number) >= 0;
    if (!service || typeof service !== 'object' || Array.isArray(service) || !String(service.code || '').trim() || !String(service.catalogText || '').trim() || !(quantity > 0) || !validNumber(unitValue) || !validNumber(total)) {
      errors.push(`Snapshot histórico inválido no serviço ${index + 1}.`);
    }
  });
  return errors;
}

export function normalizeOccurrenceTypes(value) {
  let source = value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return [];
    if (text.startsWith('[')) {
      try { source = JSON.parse(text); }
      catch { source = text.split('|'); }
    } else source = text.split('|');
  }
  return [...new Set(normalizeArray(source, 'occurrenceTypes')
    .map((type) => String(type ?? '').trim())
    .filter(Boolean))];
}

const STRUCTURED_MATERIAL_PATTERN = /^\[MATERIAL:([^\]]+)\]\s*(.*?)\s*\[UNIDADE:([^\]]+)\]$/i;

export function parseMaterialQuantity(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const text = String(value ?? '').trim();
  if (!/^\d+(?:[.,]\d+)?$/.test(text)) return NaN;
  return Number(text.replace(',', '.'));
}

export function materialKey(value = {}) {
  const material = normalizeMaterial(value);
  if (!material.code || !material.description || !material.unit) return '';
  return [material.code, material.description, material.unit].map(normalizeText).join('|');
}

export function normalizeMaterial(value = {}) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  let code = String(source.code ?? source.codigo ?? source.materialCode ?? source.codigoMaterial ?? source['Código do Material'] ?? '').trim();
  let description = String(source.catalogDescription ?? source.descricao ?? source.textoBreve ?? source['Texto breve'] ?? source.text ?? source.description ?? source.material ?? source.MATERIAL ?? '').trim();
  let unit = String(source.unit ?? source.unidade ?? source.Unidade ?? '').trim();
  const encoded = description.match(STRUCTURED_MATERIAL_PATTERN);
  if (encoded) {
    code ||= encoded[1].trim();
    description = encoded[2].trim();
    unit ||= encoded[3].trim();
  }
  return {
    ...source,
    lineId: String(source.lineId || ''),
    code,
    description,
    unit,
    quantity: source.quantity ?? source.quantidade ?? source.QUANTIDADE ?? '',
    origin: source.origin || (code && unit ? 'Caderno de Obras' : 'Histórico')
  };
}

export function normalizeMaterials(value, label = 'materials') {
  return normalizeArray(value, label)
    .filter((material) => material && typeof material === 'object' && !Array.isArray(material))
    .map(normalizeMaterial);
}

export function isMaterialQuantityValid(value = {}) {
  const material = normalizeMaterial(value);
  const quantity = parseMaterialQuantity(material.quantity);
  if (!(quantity > 0)) return false;
  return normalizeText(material.unit) !== 'UN' || Number.isInteger(quantity);
}

export function encodeMaterialDescription(value = {}) {
  const material = normalizeMaterial(value);
  if (!material.code || !material.unit) return material.description;
  return `[MATERIAL:${material.code}] ${material.description} [UNIDADE:${material.unit}]`;
}

export function serializeMaterialsForBackend(value) {
  return normalizeMaterials(value).map((item) => {
    const quantity = parseMaterialQuantity(item.quantity);
    return {
      ...item,
      catalogDescription: item.description,
      description: encodeMaterialDescription(item),
      quantity: Number.isFinite(quantity) ? quantity : item.quantity
    };
  });
}

export function dedupeMaterialCatalog(value) {
  const grouped = new Map();
  for (const raw of normalizeArray(value, 'materialCatalog')) {
    const material = normalizeMaterial(raw);
    const key = materialKey(material);
    if (!key || normalizeText(material.code) === 'CODIGO DO MATERIAL' || grouped.has(key)) continue;
    grouped.set(key, { ...material, materialKey: key, origin: 'Caderno de Obras' });
  }
  return [...grouped.values()].sort((left, right) => String(left.code).localeCompare(String(right.code), 'pt-BR'));
}

export function searchMaterialCatalog(value, query, limit = 40) {
  const tokens = normalizeText(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  return dedupeMaterialCatalog(value)
    .filter((material) => {
      const searchable = normalizeText(`${material.code} ${material.description}`);
      return tokens.every((token) => searchable.includes(token));
    })
    .slice(0, Math.max(0, Number(limit) || 0));
}

// Preserve whether a remote collection was supplied before normalization fills
// missing arrays. This is private metadata and never enters storage/API payloads.
const occurrenceCollectionPresence = new WeakMap();

export function normalizeOccurrenceRecord(value, label = 'record') {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  if (source !== value && value != null && value !== '') globalThis.console?.warn?.(`[Contrato] ${label} deveria ser Object; usando objeto vazio.`, { type: typeof value });
  const record = {
    ...source,
    // Missing version is always historical; opening/editing never upgrades it.
    formVersion: Number(source.formVersion) || 0,
    ...Object.fromEntries(CHAVES_FIELDS.map(key => [key, String(source[key] ?? '')])),
    occurrenceTypes: normalizeOccurrenceTypes(source.occurrenceTypes),
    services: normalizeServices(source.services, `${label}.services`),
    materials: normalizeMaterials(source.materials, `${label}.materials`),
    photos: normalizePhotoUrls(source.photos, `${label}.photos`),
    photoStates: normalizePhotoStates(source.photoStates, `${label}.photoStates`),
    transformer: source.transformer && typeof source.transformer === 'object' && !Array.isArray(source.transformer) ? source.transformer : {},
    transformerPhotos: source.transformerPhotos && typeof source.transformerPhotos === 'object' && !Array.isArray(source.transformerPhotos) ? source.transformerPhotos : {}
  };
  const presence = occurrenceCollectionPresence.get(source) || Object.fromEntries(['services', 'materials'].map(key => [key,
    Object.hasOwn(source, key) && Array.isArray(source[key]) && (source[key].length === 0 || record[key].length > 0)]));
  occurrenceCollectionPresence.set(record, presence);
  return record;
}

export function normalizePhotoUrls(value, label = 'photos') {
  const normalized = Array(5).fill('');
  normalizeArray(value, label).forEach((entry, position) => {
    const isObject = entry && typeof entry === 'object' && !Array.isArray(entry);
    const index = Number(isObject ? (entry.photoIndex ?? entry.index ?? position + 1) : position + 1);
    if (!Number.isInteger(index) || index < 1 || index > 5) {
      globalThis.console?.warn?.(`[Fotos] ${label} contém índice inválido; entrada ignorada.`, { index });
      return;
    }
    const url = isObject ? (entry.serverUrl || entry.url || entry.src || '') : entry;
    normalized[index - 1] = typeof url === 'string' ? url : '';
  });
  return normalized;
}

export function normalizePhotoStates(value, label = 'photoStates') {
  const normalized = Array.from({ length: 7 }, (_, index) => ({ photoIndex: index + 1 }));
  normalizeArray(value, label).forEach((entry, position) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      globalThis.console?.warn?.(`[Fotos] ${label} contém estado inválido; entrada ignorada.`);
      return;
    }
    const index = Number(entry.photoIndex ?? entry.index ?? position + 1);
    if (!Number.isInteger(index) || index < 1 || index > 7) {
      globalThis.console?.warn?.(`[Fotos] ${label} contém índice inválido; entrada ignorada.`, { index });
      return;
    }
    normalized[index - 1] = { ...entry, photoIndex: index };
  });
  return normalized;
}

export function normalizeOccurrenceRecords(value, label = 'records') {
  return normalizeArray(value, label)
    .filter((record) => record && typeof record === 'object' && !Array.isArray(record))
    .map((record, index) => normalizeOccurrenceRecord(record, `${label}[${index}]`));
}

export function formatCurrency(value) {
  const number = Number(value);
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
    .format(Number.isFinite(number) ? number : 0);
}

export function formatNumber(value) {
  const number = parseServiceQuantity(value);
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 })
    .format(Number.isFinite(number) ? number : 0);
}

export function formatDateTime(value) {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(date);
}

export function generateUuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto?.getRandomValues?.(bytes);
  if (!bytes.some(Boolean)) {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}

export function serviceTotal(service) {
  const quantity = parseServiceQuantity(service?.quantity);
  const unitValue = Number(service?.referenceValue);
  return Number.isFinite(quantity) && Number.isFinite(unitValue) ? quantity * unitValue : 0;
}

export function occurrenceTotal(services = []) {
  return normalizeServices(services).reduce((total, service) => total + serviceTotal(service), 0);
}

export function operationalDate(value = new Date(), timeZone = 'America/Bahia') {
  if (typeof value === 'string') {
    const text = value.trim();
    // Uma data sem hora é um dia do calendário, não meia-noite em UTC.
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return validDateRange(text, text) ? text : '';
    const local = text.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}:\d{2}(?::\d{2})?))?$/);
    const calendar = local ? `${local[3]}-${local[2]}-${local[1]}` : text.match(/^(\d{4}-\d{2}-\d{2})[ T]/)?.[1];
    if (calendar && !validDateRange(calendar, calendar)) return '';
    if (local) value = `${local[3]}-${local[2]}-${local[1]}T${local[4] || '12:00:00'}-03:00`;
    else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(text)) value = `${text.replace(' ', 'T')}-03:00`;
    else value = text;
  }
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function normalizeTeamKey(value) {
  return normalizeText(value).replace(/[^A-Z0-9]/g, '');
}

export function dailyTeamKey(team, date = operationalDate()) {
  return `${date}|${normalizeTeamKey(team)}`;
}

export function dailyGoalProjection(totalSent = 0, currentOccurrence = 0, goal = TEAM_GOAL) {
  const sent = Math.max(0, Number(totalSent) || 0);
  const current = Math.max(0, Number(currentOccurrence) || 0);
  return {
    totalSent: sent,
    currentOccurrence: current,
    projectedTotal: sent + current,
    ...goalProgress(sent + current, goal)
  };
}

export function driveFileId(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const patterns = [
    /\/d\/([A-Za-z0-9_-]{20,})/,
    /[?&]id=([A-Za-z0-9_-]{20,})/,
    /\/thumbnail\?id=([A-Za-z0-9_-]{20,})/,
    /\/d\/([A-Za-z0-9_-]{20,})=/
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1];
  }
  return '';
}

export function normalizePhotoUrl(value, size = 1600) {
  const text = String(value || '').trim();
  if (!text || /^(blob:|data:)/i.test(text)) return text;
  const fileId = driveFileId(text);
  return fileId ? `https://drive.google.com/thumbnail?id=${fileId}&sz=w${Math.max(320, Number(size) || 1600)}` : text;
}

export function goalProgress(total, goal = TEAM_GOAL) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const safeGoal = Math.max(1, Number(goal) || TEAM_GOAL);
  const percentage = safeTotal / safeGoal * 100;
  return {
    total: safeTotal,
    goal: safeGoal,
    percentage,
    visualPercentage: Math.min(100, percentage),
    state: percentage > 100 ? 'superada' : percentage === 100 ? 'atingida' : 'abaixo',
    label: percentage > 100 ? 'META SUPERADA' : percentage === 100 ? 'META ATINGIDA' : 'ABAIXO DA META'
  };
}

export function validateOccurrence(record = {}, { historicalServices = false, originalServices = [], validationStage } = {}) {
  const errors = [];
  const types = normalizeOccurrenceTypes(record.occurrenceTypes);
  // Evidências da tela de fotos nunca participam da validação da etapa de dados.
  // Chamadas sem etapa preservam o contrato anterior dos demais fluxos.
  const photoErrors = () => {
    const pending = [];
    if ((validationStage === 'photos' || validationStage === 'final') && countReadyPhotoStates(record) < 3) pending.push('Adicione pelo menos 3 fotos da ocorrência.');
    if (types.includes('SUBSTITUIÇÃO DE TRAFO')) {
      if (!transformerPhotoReady(record, 'removed')) pending.push('Adicione a evidência do transformador retirado.');
      if (!transformerPhotoReady(record, 'installed')) pending.push('Adicione a evidência do transformador instalado.');
    }
    return pending;
  };
  if (validationStage === 'photos') return photoErrors();
  const services = normalizeServices(record.services);
  const materials = normalizeMaterials(record.materials, 'materials');
  const expectedContract = contractForBase(record.base);
  if (!OPERATION_BASES.includes(String(record.base || '').trim())) errors.push('Selecione a Sub-base.');
  else if (!historicalServices && (!record.contract || String(record.contract) !== expectedContract)) errors.push('O contrato da Sub-base está inválido. Selecione novamente a Sub-base.');
  if (!String(record.team || '').trim()) errors.push('Informe a equipe.');
  if (!String(record.crewLeader || '').trim()) errors.push('Informe o chefe de turma.');
  if (!String(record.occurrenceNumber || '').trim()) errors.push('Informe o Nº da ocorrência.');
  if (!types.length || types.some((type) => !OCCURRENCE_TYPES.includes(type))) errors.push('Selecione pelo menos um tipo da ocorrência.');
  if (types.includes('OUTRO') && !String(record.otherOccurrenceType || '').trim()) errors.push('Informe o tipo da ocorrência.');
  if (types.includes('SUBSTITUIÇÃO DE POSTE')) {
    if (!String(record.pgPostRemoved || '').trim()) errors.push('Informe o PG do poste retirado.');
    if (!String(record.pgPostInstalled || '').trim()) errors.push('Informe o PG do poste instalado.');
  }
  if (types.includes('SUBSTITUIÇÃO DE CONDUTOR')) {
    if (!String(record.pgConductorStart || '').trim()) errors.push('Informe o PG inicial da substituição do condutor.');
    if (!String(record.pgConductorEnd || '').trim()) errors.push('Informe o PG final da substituição do condutor.');
  }
  if (types.includes('CHAVES')) {
    CHAVES_FIELDS.forEach((key, index) => {
      const label = ['PG da chave retirada', 'BTO da chave retirada', 'PG da chave instalada', 'BTO da chave instalada'][index];
      const value = String(record[key] ?? '').trim();
      if (chavesRequired(record) && !value) errors.push(`Informe o ${label}.`);
      if (value.length > 80) errors.push(`O ${label} deve ter até 80 caracteres.`);
    });
  }
  if (types.includes('SUBSTITUIÇÃO DE TRAFO')) {
    if (!String(record.transformer?.removedCode || '').trim()) errors.push('Informe a série do transformador retirado ou 999999.');
    if (!String(record.transformer?.removedCia || '').trim()) errors.push('Informe a CIA do trafo retirado.');
    if (!String(record.transformer?.removedBto || '').trim()) errors.push('Informe o BTO do transformador retirado.');
    if (!String(record.transformer?.newCode || '').trim() || String(record.transformer?.newCode || '').trim() === '999999') errors.push('Informe uma série válida para o transformador instalado.');
    if (!String(record.transformer?.newCia || '').trim()) errors.push('Informe a CIA do trafo novo.');
    if (!String(record.transformer?.newBto || '').trim()) errors.push('Informe o BTO do transformador instalado.');
  }
  if (validationStage !== 'data') errors.push(...photoErrors());
  if (record.correctionMode && !types.includes('SUBSTITUIÇÃO DE TRAFO') && String(record.transformer?.newCode ?? '').trim() === '999999') errors.push('Informe uma série válida para o transformador instalado.');
  if (!services.length) errors.push('Adicione pelo menos um serviço da aba Emergência.');
  if (historicalServices) errors.push(...serviceSnapshotErrors(record.services));
  else services.forEach((service, index) => {
    if (historicalServiceIndex(service, originalServices, record.recordId) >= 0) {
      errors.push(...serviceSnapshotErrors([service]));
      if (!String(service.unit || '').trim() || !Object.values(SERVICE_CONTRACTS).includes(String(service.contract || ''))) errors.push(`Snapshot histórico inválido no serviço ${index + 1}.`);
      return;
    }
    if (!service?.catalogKey || !service?.code) errors.push(`Serviço ${index + 1} inválido.`);
    if (!(parseServiceQuantity(service?.quantity) > 0)) errors.push(`Informe uma QTD válida no serviço ${index + 1}.`);
    if (service?.referenceValue == null || !Number.isFinite(Number(service.referenceValue)) || String(service.contract || '') !== expectedContract) {
      errors.push(`Serviço sem valor cadastrado para o contrato ${expectedContract || 'da Sub-base'}.`);
    }
  });
  if (!materials.length) errors.push('Adicione pelo menos um material aplicado.');
  materials.forEach((material, index) => {
    if (!String(material?.description || '').trim()) errors.push(`Informe o material aplicado no item ${index + 1}.`);
    if (material.code && !material.unit) errors.push(`Unidade ausente no material ${index + 1}.`);
    if (!isMaterialQuantityValid(material)) {
      errors.push(normalizeText(material.unit) === 'UN'
        ? `Informe uma quantidade inteira positiva no material ${index + 1}.`
        : `Informe uma quantidade positiva no material ${index + 1}.`);
    }
  });
  return [...new Set(errors)];
}

export function countConfirmedPhotos(record) {
  const stateCount = normalizePhotoStates(record?.photoStates).slice(0, 5).filter((state) => state.confirmed).length;
  const urlCount = normalizePhotoUrls(record?.photos).filter(Boolean).length;
  return Math.max(stateCount, urlCount);
}

export function countReadyPhotoStates(record) {
  const stateCount = normalizePhotoStates(record?.photoStates).slice(0, 5)
    .filter((state) => state?.confirmed || state?.serverUrl || state?.localReady).length;
  const urlCount = normalizePhotoUrls(record?.photos).filter(Boolean).length;
  return Math.max(stateCount, urlCount);
}

export function transformerPhotoReady(record, kind) {
  const index = kind === 'removed' ? 6 : 7;
  const state = normalizePhotoStates(record?.photoStates)[index - 1];
  const url = kind === 'removed' ? record?.transformerPhotos?.removed : record?.transformerPhotos?.installed;
  return Boolean(state.confirmed || state.serverUrl || state.url || state.localReady || url);
}

export function requiredPhotoDeficit(record) {
  const general = Math.max(0, 3 - countReadyPhotoStates(record));
  if (!normalizeOccurrenceTypes(record?.occurrenceTypes).includes('SUBSTITUIÇÃO DE TRAFO')) return general;
  return general + (transformerPhotoReady(record, 'removed') ? 0 : 1) + (transformerPhotoReady(record, 'installed') ? 0 : 1);
}

export function countPendingPhotoUploads(record) {
  return normalizePhotoStates(record?.photoStates).slice(0, 7)
    .filter((state) => state && typeof state === 'object' && !Array.isArray(state))
    .filter((state) => Boolean(state.localReady) && (!state.confirmed || state.replacePending)).length;
}

export function normalizeFailedIndexes(value) {
  if (value == null || value === '') return [];

  let source;
  if (Array.isArray(value)) source = value;
  else if (value instanceof Set) source = [...value];
  else if (typeof value === 'number') source = [value];
  else if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return [];
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) source = parsed;
      else if (typeof parsed === 'number') source = [parsed];
      else {
        globalThis.console?.warn?.('[Supervisor] failedIndexes incompatível; usando [].', { type: typeof parsed });
        return [];
      }
    } catch {
      source = text.split(',').map((item) => item.trim()).filter(Boolean);
    }
  } else {
    globalThis.console?.warn?.('[Supervisor] failedIndexes incompatível; usando [].', { type: typeof value });
    return [];
  }

  const normalized = source
    .map(Number)
    .filter((index) => Number.isInteger(index) && index >= 1 && index <= 7);
  if (normalized.length !== source.length) {
    globalThis.console?.warn?.('[Supervisor] failedIndexes contém índices inválidos; valores incompatíveis foram ignorados.');
  }
  return normalized;
}

export function photoIssueIndexes(record, failedIndexes = []) {
  const failed = new Set(normalizeFailedIndexes(failedIndexes));
  const photos = normalizePhotoUrls(record?.photos);
  const states = normalizePhotoStates(record?.photoStates);
  const urls = Array.from({ length: 5 }, (_, index) => photos[index] || states[index].serverUrl || states[index].url || '');
  const validGeneral = urls.map((url, index) => Boolean(url) && !failed.has(index + 1));
  const issues = [];
  const missingGeneral = validGeneral.map((valid, index) => valid ? 0 : index + 1).filter(Boolean);
  issues.push(...missingGeneral.slice(0, Math.max(0, 3 - validGeneral.filter(Boolean).length)));
  if (normalizeOccurrenceTypes(record?.occurrenceTypes).includes('SUBSTITUIÇÃO DE TRAFO')) {
    if (!transformerPhotoReady(record, 'removed') || failed.has(6)) issues.push(6);
    if (!transformerPhotoReady(record, 'installed') || failed.has(7)) issues.push(7);
  }
  for (const index of failed) if (index >= 1 && index <= 5) issues.push(index);
  return [...new Set(issues)].sort((left, right) => left - right);
}

export function supervisorCorrectionChanges(before = {}, after = {}) {
  const changes = [];
  const add = (field, previousValue, newValue) => {
    const previous = typeof previousValue === 'string' ? previousValue : JSON.stringify(previousValue ?? '');
    const next = typeof newValue === 'string' ? newValue : JSON.stringify(newValue ?? '');
    if (previous !== next) changes.push({ field, previousValue: previous, newValue: next });
  };
  add('Sub-base', before.base, after.base);
  add('Contrato', before.contract, after.contract);
  add('Equipe', before.team, after.team);
  add('Chefe de turma', before.crewLeader, after.crewLeader);
  add('Nº da ocorrência', before.occurrenceNumber, after.occurrenceNumber);
  add('Tipo(s) da ocorrência', normalizeOccurrenceTypes(before.occurrenceTypes), normalizeOccurrenceTypes(after.occurrenceTypes));
  add('Tipo de ocorrência avulso', before.otherOccurrenceType, after.otherOccurrenceType);
  add('PG do poste retirado', before.pgPostRemoved, after.pgPostRemoved);
  add('PG do poste instalado', before.pgPostInstalled, after.pgPostInstalled);
  add('PG inicial do condutor', before.pgConductorStart, after.pgConductorStart);
  add('PG final do condutor', before.pgConductorEnd, after.pgConductorEnd);
  CHAVES_FIELDS.forEach((key, index) => add(['PG da chave retirada', 'BTO da chave retirada', 'PG da chave instalada', 'BTO da chave instalada'][index], String(before[key] ?? ''), String(after[key] ?? '')));
  add('Transformador retirado', before.transformer ? { code: before.transformer.removedCode, cia: before.transformer.removedCia, bto: before.transformer.removedBto } : {}, after.transformer ? { code: after.transformer.removedCode, cia: after.transformer.removedCia, bto: after.transformer.removedBto } : {});
  add('Transformador instalado', before.transformer ? { code: before.transformer.newCode, cia: before.transformer.newCia, bto: before.transformer.newBto } : {}, after.transformer ? { code: after.transformer.newCode, cia: after.transformer.newCia, bto: after.transformer.newBto } : {});
  add('Serviços selecionados', normalizeServices(before.services).map(({ catalogKey, code, quantity, referenceValue, contract }) => ({ catalogKey, code, quantity, referenceValue, contract })), normalizeServices(after.services).map(({ catalogKey, code, quantity, referenceValue, contract }) => ({ catalogKey, code, quantity, referenceValue, contract })));
  add('Total dos serviços', Math.round(occurrenceTotal(before.services) * 100) / 100, Math.round(occurrenceTotal(after.services) * 100) / 100);
  add('Materiais aplicados', normalizeMaterials(before.materials).map(({ code, description, unit, quantity }) => ({ code, description, unit, quantity })), normalizeMaterials(after.materials).map(({ code, description, unit, quantity }) => ({ code, description, unit, quantity })));
  add('Observação', before.observation, after.observation);
  return changes;
}

export function summarizeQueue(records = []) {
  records = normalizeArray(records, 'records');
  const pendingStatuses = new Set([
    RECORD_STATUS.PENDING,
    RECORD_STATUS.SYNCING_DATA,
    RECORD_STATUS.SYNCING_PHOTOS,
    RECORD_STATUS.ERROR
  ]);
  const pendingRecords = records.filter((record) => pendingStatuses.has(record.status));
  const pendingPhotos = pendingRecords.reduce((total, record) => total + countPendingPhotoUploads(record), 0);
  const syncingPhotos = records
    .filter((record) => record.status === RECORD_STATUS.SYNCING_PHOTOS)
    .reduce((total, record) => total + countPendingPhotoUploads(record), 0);
  return {
    pendingRecords,
    pendingPhotos,
    syncingPhotos,
    errors: records.filter((record) => record.status === RECORD_STATUS.ERROR || record.lastError).length
  };
}

export function reconcilePhotoStates(localRecord, serverState) {
  if (serverState?.recordId && serverState.recordId !== localRecord?.recordId
    || serverState?.record?.recordId && serverState.record.recordId !== localRecord?.recordId) {
    throw Object.assign(new Error('A confirmação pertence a outra ocorrência. Os dados locais foram preservados.'), { code: 'INVALID_RECORD_STATE' });
  }
  const authoritative = Boolean(serverState?.recordId || serverState?.record?.recordId);
  const serverStates = normalizePhotoStates(serverState?.photoStates, 'serverState.photoStates');
  const serverRecord = serverState?.record && typeof serverState.record === 'object' && !Array.isArray(serverState.record) ? serverState.record : {};
  const byIndex = new Map(serverStates
    .filter((state) => state.confirmed || state.serverUrl || state.url || state.uploadKey)
    .map((state) => [state.photoIndex, state]));
  const currentStates = normalizePhotoStates(localRecord?.photoStates, 'localRecord.photoStates');
  const localStates = Array.from({ length: 7 }, (_, index) => {
    const current = currentStates[index];
    const server = byIndex.get(index + 1);
    const matchingUpload = Boolean(current.uploadKey && server?.uploadKey === current.uploadKey && server.confirmed);
    if (current.replacePending && !matchingUpload) {
      return { ...current, photoIndex: index + 1, confirmed: false, localReady: Boolean(current.localReady), serverUrl: server?.url || current.serverUrl || '' };
    }
    if (current.localReady && server && (!current.uploadKey || server.uploadKey !== current.uploadKey)) {
      return { ...current, photoIndex: index + 1, confirmed: false, localReady: true, serverUrl: server.url || server.serverUrl || current.serverUrl || '' };
    }
    if (!server) {
      return { ...current, photoIndex: index + 1, confirmed: authoritative ? false : Boolean(current.confirmed), localReady: Boolean(current.localReady), serverUrl: authoritative ? '' : current.serverUrl || '' };
    }
    if (!server.confirmed) {
      return { ...current, photoIndex: index + 1, confirmed: false, localReady: Boolean(current.localReady), serverUrl: '' };
    }
    return { ...current, photoIndex: index + 1, confirmed: true, localReady: false, replacePending: false, uploadKey: server.uploadKey || current.uploadKey || '', serverUrl: server.url || server.serverUrl || '', error: '' };
  });
  return normalizeOccurrenceRecord({
    ...localRecord,
    ...serverRecord,
    ...(localRecord?.correctionMode ? correctionFields(localRecord) : {}),
    serverConfirmed: true,
    serverStatus: serverState?.status || localRecord?.serverStatus || '',
    status: serverState?.status || localRecord?.status,
    photoStates: localStates,
    photoCount: localStates.slice(0, 5).filter((state) => state.confirmed).length,
    updatedAt: new Date().toISOString()
  }, 'reconciledRecord');
}

export function dedupeCatalogResults(items) {
  const grouped = new Map();
  for (const item of normalizeArray(items, 'catalogResults')) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const values = contractValuesForService(item);
    const key = [item.code, item.catalogText, item.unit, item.group, values[SERVICE_CONTRACTS.CONTRACT_80938], values[SERVICE_CONTRACTS.CONTRACT_80939]].map(normalizeText).join('|');
    if (!grouped.has(key)) grouped.set(key, { ...item });
  }
  return [...grouped.values()];
}

export function mergeRecordCollections(localRecords, serverRecords) {
  const merged = new Map();
  for (const record of normalizeOccurrenceRecords(localRecords, 'localRecords')) {
    merged.set(record.recordId, { ...record });
  }
  for (const server of normalizeOccurrenceRecords(serverRecords, 'serverRecords')) {
    const existingLocal = merged.get(server.recordId);
    const local = existingLocal || normalizeOccurrenceRecord({}, 'localRecord');
    merged.set(server.recordId, {
      ...local,
      ...server,
      localStatus: local.status,
      status: server.status || local.status,
      occurrenceTypes: server.occurrenceTypes.length ? server.occurrenceTypes : local.occurrenceTypes,
      services: occurrenceCollectionPresence.get(server).services ? server.services : local.services,
      materials: occurrenceCollectionPresence.get(server).materials ? server.materials : local.materials,
      photoStates: existingLocal ? reconcilePhotoStates(local, { photoStates: server.photoStates }).photoStates : server.photoStates,
      photos: server.photos.length ? server.photos : local.photos,
      transformer: Object.keys(server.transformer).length ? server.transformer : local.transformer,
      transformerPhotos: Object.keys(server.transformerPhotos).length ? server.transformerPhotos : local.transformerPhotos,
      ...(local.correctionMode ? correctionFields(local) : {})
    });
  }
  return [...merged.values()].sort((a, b) => String(b.updatedAt || b.registeredAt || '').localeCompare(String(a.updatedAt || a.registeredAt || '')));
}

export function safeJsonParse(value, fallback = null) {
  try { return JSON.parse(value); } catch { return fallback; }
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
  })[char]);
}

export function tokenExpiry(token) {
  try {
    const payload = token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    const padded = payload + '='.repeat((4 - payload.length % 4) % 4);
    return Number(JSON.parse(atob(padded)).exp) || 0;
  } catch {
    return 0;
  }
}

// This checks cached-session consistency only. Signature, expiry and permissions
// remain authoritative on the server; never repair an identity from token text.
export function sessionIdentityMatches(value) {
  try {
    const parts = String(value?.token || '').split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1] || !['field', 'supervisor', 'fiscal'].includes(value?.role)) return false;
    const body = parts[0].replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(body + '='.repeat((4 - body.length % 4) % 4));
    const payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, char => char.charCodeAt(0))));
    return payload.role === value.role && sameUser(payload.user, value.user);
  } catch { return false; }
}


export const CORRECTION_EXPIRED_MESSAGE = 'Prazo de correção encerrado. Esta ocorrência ultrapassou o limite de 3 dias. Será necessário realizar um novo lançamento.';
const duration = 72 * 3600000;
let offset = 0, serverAnchor = null, monotonicAnchor = 0;
try { offset = Number(localStorage.getItem('occbq-server-clock-offset')) || 0; } catch { /* Browser storage may be unavailable. */ }
export function observeServerClock(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return;
  offset = time - Date.now(); serverAnchor = time; monotonicAnchor = performance.now();
  try { localStorage.setItem('occbq-server-clock-offset', String(offset)); } catch { /* Server remains authoritative. */ }
}
export const correctionNow = () => serverAnchor == null ? Date.now() + offset : serverAnchor + performance.now() - monotonicAnchor;
export const correctionDate = value => value ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Fortaleza', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : 'Data não comprovada';
export function waitDuration(ms) {
  if (!Number.isFinite(ms)) return 'Sem comprovação';
  const minutes = Math.max(0, Math.floor(ms / 60000));
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}
export function correctionTiming(record, now = correctionNow()) {
  const request = record?.audit?.lastCorrectionRequest, proof = record?.correctionDeadline;
  const requestedAt = proof?.requestedAt || (request?.supervisor && (request.reason || request.note) ? request.requestedAt : '');
  const start = Date.parse(requestedAt);
  const receipt = record?.audit?.lastCorrectionSubmission;
  const complete = receipt?.phase === 'COMPLETE' && receipt.requestedAt === (request?.lastRequestedAt || request?.requestedAt);
  const replaced = proof?.replacementRecordId || request?.replacementRecordId || record?.status === 'SUBSTITUIDA_POR_NOVO_LANCAMENTO';
  const open = (record?.correctionMode ? record?.serverStatus : record?.status) === RECORD_STATUS.CORRECTION_REQUESTED && !complete && !replaced;
  const responsible = proof?.responsible || (request?.routingVersion === 'FISCAL_ASSIGNED' ? request.assignedFiscal || 'Aguardando atribuição' : record?.user || 'Sem responsável comprovado');
  if (!Number.isFinite(start)) return { known: false, open, responsible, status: 'Data de solicitação não comprovada', tone: 'unknown' };
  const due = start + duration, remaining = due - now, elapsed = Math.max(0, now - start);
  const expired = !complete && !replaced && (open && remaining <= 0 && proof?.status !== 'RECONCILIACAO_TEMPESTIVA' || proof?.status === 'FORA_DO_PRAZO_DE_CORRECAO' || Boolean(request?.autoRejectedAt && request?.deadlineStatus === 'FORA_DO_PRAZO_DE_CORRECAO'));
  return { known: true, open, responsible, start, due, elapsed, remaining, expired,
    tone: expired ? 'danger' : remaining <= 24 * 3600000 ? 'warning' : 'success',
    status: proof?.status === 'RECONCILIACAO_TEMPESTIVA' ? 'Recebida no prazo — aguardando confirmação final' : replaced ? 'Substituída por novo lançamento' : complete ? request?.deadlineSchema === 1 || proof?.status === 'CORRIGIDA_DENTRO_DO_PRAZO' ? 'Corrigida dentro do prazo' : 'Correção concluída anteriormente' : expired ? 'FORA DO PRAZO DE CORREÇÃO' : remaining <= 24 * 3600000 ? 'Prazo próximo do vencimento' : 'Aguardando correção — dentro do prazo' };
}
export function correctionDeadlineMarkup(record, { allowReplacement = true, now = correctionNow() } = {}) {
  const t = correctionTiming(record, now), e = escapeHtml;
  if (!t.open && !record?.audit?.lastCorrectionRequest && !record?.correctionDeadline) return '';
  return `<section class="correction-deadline correction-deadline--${t.tone}" data-deadline-record="${e(record.recordId)}"><strong>${e(t.status)}</strong><dl class="monitor-facts"><div><dt>Fiscal responsável</dt><dd>${e(t.responsible)}</dd></div><div><dt>Solicitação · Fortaleza</dt><dd>${e(t.known ? correctionDate(t.start) : 'Data não comprovada')}</dd></div>${t.known ? `<div><dt>Prazo final · Fortaleza</dt><dd>${e(correctionDate(t.due))}</dd></div><div><dt>Tempo transcorrido</dt><dd>${e(waitDuration(t.elapsed))}</dd></div><div><dt>${t.expired ? 'Tempo de atraso' : 'Tempo restante'}</dt><dd>${e(waitDuration(Math.abs(t.remaining)))}</dd></div>` : ''}</dl>${t.expired ? `<p>${CORRECTION_EXPIRED_MESSAGE}</p>${allowReplacement ? `<button class="button button--warning button--small" type="button" data-replace-occurrence="${e(record.recordId)}">Iniciar novo lançamento</button>` : ''}` : ''}</section>`;
}
export function buildCorrectionOverview(records, now = correctionNow()) {
  const unique = new Map();
  for (const record of records) if (record?.recordId && (!unique.has(record.recordId) || String(record.updatedAt || '') > String(unique.get(record.recordId).updatedAt || ''))) unique.set(record.recordId, record);
  const groups = new Map(), totals = { total: 0, within: 0, expired: 0, unknown: 0, meanMs: null };
  const waits = [];
  for (const record of unique.values()) {
    const timing = correctionTiming(record, now);
    if (!timing.open || timing.expired) continue;
    const label = timing.responsible, key = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
    if (!groups.has(key)) groups.set(key, { label, total: 0, within: 0, expired: 0, unknown: 0, records: [] });
    const group = groups.get(key), category = !timing.known ? 'unknown' : timing.expired ? 'expired' : 'within';
    totals.total++; totals[category]++; group.total++; group[category]++; group.records.push({ record, timing });
    if (timing.known) waits.push(timing.elapsed);
  }
  totals.meanMs = waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : null;
  return { ...totals, groups: [...groups.values()].sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, 'pt-BR')) };
}
export function correctionOverviewMarkup(records, now = correctionNow()) {
  const data = buildCorrectionOverview(records, now), e = escapeHtml, max = Math.max(1, ...data.groups.map(g => g.total));
  const kpis = [['Total de OCs pendentes', data.total]];
  return `<div class="supervisor-kpis">${kpis.map(([label, value]) => `<article class="supervisor-kpi"><span>${label}</span><strong>${e(value)}</strong></article>`).join('')}</div><p class="insight-note">Verde: mais de 24 h restantes. Amarelo: até 24 h. Ao completar 72 h, a OC é reprovada e sai das pendências; o registro é preservado. Selecione o fiscal para detalhar. Horário de Fortaleza.</p>${data.unknown ? `<p>${data.unknown} pendência(s) sem data comprovada, exibida(s) em cinza, sem vencimento presumido.</p>` : ''}<div class="correction-bars" aria-label="Quantidade de pendências por fiscal">${data.groups.map(group => `<details class="correction-group"><summary><span>${e(group.label)}</span><span class="correction-bar" aria-hidden="true" style="width:${group.total / max * 100}%"><span class="correction-bar__within" style="flex:${group.within}"></span><span class="correction-bar__expired" style="flex:${group.expired}"></span><span class="correction-bar__unknown" style="flex:${group.unknown}"></span></span><span>${group.total} pendente(s)${group.unknown ? ` · ${group.unknown} sem data` : ''}</span></summary>${group.records.sort((a,b) => (b.timing.elapsed || 0) - (a.timing.elapsed || 0)).map(({record}) => `<article class="record-card"><h4>OC ${e(record.occurrenceNumber || 'sem número')}</h4><p>${e(record.team)} · ${e(record.base || 'Base não informada')}${record.subBase ? ` · ${e(record.subBase)}` : ''}</p>${correctionDeadlineMarkup(record, { now })}<button class="button button--ghost button--small" type="button" data-review-record="${e(record.recordId)}">Abrir ocorrência</button></article>`).join('')}</details>`).join('') || '<p class="insight-empty">Nenhuma ocorrência aguardando correção.</p>'}</div>`;
}
