import { correctionConfirmationMatches } from './core.js?v=2026.11.30.1';
import { API_ENDPOINT, MATERIAL_CATALOG_SOURCE } from './config.js?v=2026.11.30.1';

export const REMOTE_WRITES = ['submitRecord', 'uploadPhoto', 'supervisorCorrectRecord', 'supervisorAction',
  'requestPhotoSyncBatch', 'approveBatch', 'saveFiscalAccount', 'changeFiscalMasterPassword', 'reassignFiscalCorrection'];
export const UPDATE_LOCK = 'ocorrencias-bq-release';
let operationalClient = null;
let compatibility = null;
let errorTimer = 0;
const clientErrors = new Map();
const reportable = new Set(['NETWORK_ERROR', 'TIMEOUT', 'HTTP_SERVER_ERROR', 'INVALID_SERVER_RESPONSE', 'INVALID_RECORD_STATE',
  'DATA_COMMIT_CONFLICT', 'LOCAL_PHOTO_READ_ERROR', 'LOCAL_PHOTO_MISSING', 'LOCAL_RECORD_CHANGED', 'PHOTO_PLAN_UNCONFIRMED',
  'CORRECTION_DATA_UNCONFIRMED', 'CORRECTION_DELTA_MISMATCH', 'PHOTO_CONFIRMATION_PENDING', 'PHOTO_SYNC_PENDING',
  'PUBLICATION_UNCONFIRMED', 'PDF_ERROR', 'EXCEL_ERROR', 'LOCAL_SYNC_ERROR', 'UPDATE_STARTED', 'UPDATE_CONFIRMED', 'UPDATE_INTERRUPTED']);
const metadata = () => operationalClient ? { clientVersion: operationalClient.version, clientContract: operationalClient.contract, clientSchema: operationalClient.schema } : {};

export function configureOperationalClient(client) { operationalClient = client; }
export function confirmedCompatibility() { return compatibility; }
export function monitoringAvailable() { return compatibility?.policy?.monitoring === 1; }

const releaseVersion = /^\d{4}\.\d{2}\.\d{2}\.\d{1,4}$/;
export function compareReleaseVersions(left, right) {
  if (!releaseVersion.test(left || '') || !releaseVersion.test(right || '')) return null;
  const referenced = right.split('.').map(Number);
  const parts = left.split('.').map(Number);
  for (let index = 0; index < parts.length; index++) {
    if (parts[index] !== referenced[index]) return Math.sign(parts[index] - referenced[index]);
  }
  return 0;
}

export function releaseRequiresUpdate(release, version) {
  const limit = compareReleaseVersions(release?.minimumSupportedVersion, release?.latestVersion);
  return release?.mandatoryUpdate === true && limit !== null && limit <= 0 &&
    compareReleaseVersions(version, release.minimumSupportedVersion) === -1;
}

export function incompatibleActions(policy, client) {
  if (policy?.schema !== 1 || !client || !Array.isArray(policy.acceptedContracts) || !Array.isArray(policy.localSchemas)) return [];
  if (releaseRequiresUpdate(policy.release, client.version)) return REMOTE_WRITES.slice();
  return REMOTE_WRITES.filter(action => {
    const contracts = policy.operationContracts?.[action];
    return !(Array.isArray(contracts) ? contracts : policy.acceptedContracts).includes(client.contract) || !policy.localSchemas.includes(client.schema);
  });
}

export function resetOperationalErrors() {
  clearTimeout(errorTimer); errorTimer = 0; clientErrors.clear();
}

export function reportOperationalError(action, code, recordId, { stage = '', correlationId = '', token = operationalClient?.getToken() } = {}) {
  if (!monitoringAvailable() || !token || token !== operationalClient?.getToken() || !reportable.has(code)) return;
  const key = [action, code, recordId, stage].join('|');
  if (!clientErrors.has(key) && clientErrors.size < 18) clientErrors.set(key, { action, code, recordId, stage, correlationId });
  if (!errorTimer) errorTimer = setTimeout(flushOperationalErrors, 5000);
}

export async function flushOperationalErrors() {
  clearTimeout(errorTimer); errorTimer = 0;
  const token = operationalClient?.getToken();
  if (!token || !monitoringAvailable() || !navigator.onLine || !clientErrors.size) return;
  const batch = [...clientErrors.entries()].slice(0, 6);
  batch.forEach(([key]) => clientErrors.delete(key));
  if (clientErrors.size) errorTimer = setTimeout(flushOperationalErrors, 5000);
  try { await apiRequest('reportClientErrors', { token, events: batch.map(([, event]) => event) }, { timeoutMs: 10000 }); }
  catch { /* Diagnostics do not retry or delay the original operation. */ }
}

export class ApiError extends Error {
  constructor(message, code = 'API_ERROR', details = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.details = details;
  }
}

export function ambiguousMutationError(error) {
  return ['TIMEOUT', 'NETWORK_ERROR', 'HTTP_SERVER_ERROR', 'INVALID_SERVER_RESPONSE',
    'INVALID_RECORD_STATE', 'PUBLICATION_INTERRUPTED', 'PUBLICATION_INCOMPLETE',
    'PUBLICATION_UNCONFIRMED', 'PUBLISHED_RECONCILIATION_REQUIRED'].includes(error?.code);
}

export function publicationConfirmed(result, recordId) {
  const proof = result?.integrity;
  return result?.recordId === recordId && result?.record?.recordId === recordId
    && result.status === 'PUBLICADA' && result.record.status === 'PUBLICADA'
    && proof?.recordId === recordId && proof.state === 'INTEGRITY_OK' && proof.ok === true
    && proof.officialRows === 1 && proof.finalHistoryEvents === 1 && proof.pendingCopies === 0;
}

async function supervisorDecision(token, decision, recordId, reason, note, photoIssueIndexes) {
  try {
    const result = await apiRequest('supervisorAction', { token, decision, recordId, reason, note, photoIssueIndexes }, { timeoutMs: 60000 });
    if (decision === 'approve' && !publicationConfirmed(result, recordId)) throw new ApiError('A publicação ainda precisa ser confirmada. Tente novamente para reconciliar o mesmo UUID.', 'PUBLICATION_UNCONFIRMED');
    return result;
  } catch (error) {
    if (decision !== 'approve' || !ambiguousMutationError(error)) throw error;
    try {
      const state = await apiRequest('getRecordState', { token, recordId });
      if (publicationConfirmed(state, recordId)) return { ...state, reconciledResponse: true };
    } catch (readError) {
      if (['AUTH_REQUIRED', 'PUBLISHED_RECONCILIATION_CONFLICT'].includes(readError?.code)) throw readError;
    }
    throw error;
  }
}

export function endpointConfigured() {
  return /^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(API_ENDPOINT);
}

export async function parseResponse(response) {
  const text = await response.text();
  const unavailable = () => new ApiError('Servidor temporariamente indisponível. Tente novamente.', 'HTTP_SERVER_ERROR', { status: response.status });
  let data;
  try { data = JSON.parse(text); } catch {
    if (response.status >= 500) throw unavailable();
    throw new ApiError('O servidor retornou uma resposta inválida.', 'INVALID_SERVER_RESPONSE', { status: response.status, text: text.slice(0, 220) });
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    if (response.status >= 500) throw unavailable();
    throw new ApiError('O servidor retornou uma resposta inválida.', 'INVALID_SERVER_RESPONSE', { status: response.status, responseType: Array.isArray(data) ? 'array' : typeof data });
  }
  await operationalClient?.onPolicy?.(data);
  if (!response.ok || data.ok === false || data.success === false) {
    throw new ApiError(data.message || `Falha no servidor (${response.status}).`, data.error || (response.status >= 500 ? 'HTTP_SERVER_ERROR' : 'SERVER_ERROR'), { ...data, status: response.status });
  }
  if (data.ok !== true && data.success !== true) {
    throw new ApiError('O servidor retornou uma resposta incompleta. Tente novamente.', 'INVALID_SERVER_RESPONSE', { status: response.status });
  }
  return data;
}

export async function loadOccurrenceDataset(request, validate, { initial = false, isCurrent = () => true } = {}) {
  const transient = (error) => error instanceof ApiError && (
    ['TIMEOUT', 'NETWORK_ERROR', 'HTTP_SERVER_ERROR', 'SERVICE_UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE'].includes(error.code)
    || (error.code === 'SERVER_ERROR' && error.details?.status >= 500)
  );
  try {
    const result = await request();
    return isCurrent() ? validate(result) : null;
  } catch (error) {
    if (!isCurrent()) return null;
    if (!initial || !transient(error)) throw error;
  }
  await new Promise((resolve) => setTimeout(resolve, 600));
  if (!isCurrent()) return null;
  const result = await request();
  return isCurrent() ? validate(result) : null;
}

async function withTimeout(promiseFactory, timeoutMs, enforceDeadline = true) {
  const controller = new AbortController();
  let rejectDeadline;
  const deadline = enforceDeadline ? new Promise((_, reject) => { rejectDeadline = reject; }) : null;
  const timer = setTimeout(() => {
    rejectDeadline?.(new ApiError('Tempo de conexão esgotado. Tente novamente; os dados locais foram preservados.', 'TIMEOUT'));
    controller.abort();
  }, timeoutMs);
  try {
    const request = promiseFactory(controller.signal);
    return await (deadline ? Promise.race([request, deadline]) : request);
  }
  catch (error) {
    if (error?.name === 'AbortError') throw new ApiError('Tempo de conexão esgotado. O item foi mantido para nova tentativa.', 'TIMEOUT');
    if (error instanceof ApiError) throw error;
    throw new ApiError(navigator.onLine ? 'Não foi possível falar com o servidor.' : 'Sem internet. O item foi mantido neste aparelho.', 'NETWORK_ERROR', error);
  } finally { clearTimeout(timer); }
}

function assertEndpoint() {
  if (!endpointConfigured()) throw new ApiError('O endpoint do aplicativo ainda não foi configurado.', 'ENDPOINT_NOT_CONFIGURED');
}

export async function healthCheck() {
  assertEndpoint();
  const url = new URL(API_ENDPOINT);
  url.searchParams.set('action', 'health');
  url.searchParams.set('_', String(Date.now()));
  const result = await withTimeout(async (signal) => {
    const response = await fetch(url, { method: 'GET', redirect: 'follow', cache: 'no-store', signal });
    return parseResponse(response);
  }, 18000);
  compatibility = { version: result.version, contract: result.contract, policy: result.compatibility, at: Date.now() };
  return result;
}

export async function apiRequest(action, payload = {}, options = {}) {
  assertEndpoint();
  const integrityRepair = action === 'verifyPublishedIntegrity' && payload.repair === true;
  const remoteWrite = REMOTE_WRITES.includes(action) || integrityRepair;
  if (operationalClient && remoteWrite) {
    await operationalClient.beforeWrite?.();
    if (compatibility && Date.now() - compatibility.at < 300000 &&
        (incompatibleActions(compatibility.policy, operationalClient).includes(action) ||
          integrityRepair && releaseRequiresUpdate(compatibility.policy?.release, operationalClient.version))) {
      const release = compatibility.policy?.release;
      operationalClient.onUpdateRequired?.(release);
      throw new ApiError('Atualize o aplicativo antes desta operação. Os dados locais foram preservados.', 'CLIENT_UPDATE_REQUIRED', { release });
    }
  }
  const correlationId = operationalClient ? globalThis.crypto?.randomUUID?.() : undefined;
  const body = JSON.stringify({ ...payload, ...metadata(), action, correlationId });
  const send = () => withTimeout(async (signal) => {
    const response = await fetch(API_ENDPOINT, {
      method: 'POST',
      redirect: 'follow',
      cache: 'no-store',
      credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body,
      signal
    });
    const data = await parseResponse(response);
    if (['submitRecord', 'uploadPhoto', 'getRecordState'].includes(action)) {
      const recordId = payload.recordId || payload.record?.recordId;
      const states = data.photoStates;
      const indexes = new Set(Array.isArray(states) ? states.map(state => state?.photoIndex) : []);
      if (!recordId || data.recordId !== recordId || data.record?.recordId !== recordId
        || !['AGUARDANDO_SUPERVISOR', 'FOTOS_SENDO_SINCRONIZADAS', 'CORRECAO_SOLICITADA', 'REPROVADA', 'APROVADA', 'PUBLICADA'].includes(data.status)
        || !Array.isArray(states) || states.length !== 7 || indexes.size !== 7
        || states.some(state => !Number.isInteger(state?.photoIndex) || state.photoIndex < 1 || state.photoIndex > 7 || typeof state.confirmed !== 'boolean' || (state.confirmed && !String(state.url || state.serverUrl || '').trim()))) {
        throw new ApiError('O servidor não confirmou completamente esta ocorrência. Os dados locais foram preservados; tente novamente.', 'INVALID_RECORD_STATE');
      }
      if (action === 'submitRecord' && payload.record?.correctionRequestId && !correctionConfirmationMatches(payload.record, data)) {
        throw new ApiError('O servidor não confirmou os dados corrigidos. A edição permanece neste aparelho.', 'CORRECTION_DATA_UNCONFIRMED');
      }
      if (action === 'uploadPhoto' && !states.some(state => state.photoIndex === payload.photoIndex && state.confirmed && state.uploadKey === payload.uploadKey)) {
        throw new ApiError('O servidor ainda não confirmou esta foto. Ela continua guardada neste aparelho.', 'PHOTO_CONFIRMATION_PENDING');
      }
    }
    if (action === 'login' && (!String(data.token || '').trim() || typeof data.user !== 'string' || !data.user.trim() || data.role !== (payload.role === 'fiscal' ? 'fiscal' : payload.role === 'supervisor' ? 'supervisor' : 'field'))) {
      throw new ApiError('O servidor retornou uma sessão incompleta. Tente novamente.', 'INVALID_SESSION_RESPONSE');
    }
    return data;
  }, options.timeoutMs || 35000, options.enforceDeadline !== false);
  const request = operationalClient && remoteWrite && navigator.locks?.request
    ? navigator.locks.request(UPDATE_LOCK, { mode: 'shared' }, send) : send();
  if (!operationalClient || !payload.token || ['reportClientErrors', 'presenceHeartbeat', 'presenceEnd', 'supervisorMonitor', 'auditLocalDiscard'].includes(action)) return request;
  return request.catch(error => {
    if (error.code === 'CLIENT_UPDATE_REQUIRED') operationalClient.onUpdateRequired?.(error.details?.details?.release);
    // Server errors already have a server-side record. Report transport and local
    // confirmation failures only, without the message, payload or response body.
    if (error.details?.success !== false && error.details?.ok !== false) {
      reportOperationalError(action, error.code, payload.recordId || payload.record?.recordId,
        { correlationId, token: payload.token });
    }
    throw error;
  });
}

export function loadMaterialCatalog(options = {}) {
  const timeoutMs = options.timeoutMs || 25000;
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new ApiError('O catálogo de materiais não está disponível neste ambiente.', 'MATERIAL_CATALOG_UNAVAILABLE'));
      return;
    }
    const callbackName = `__ocbqMaterialCatalog_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const script = document.createElement('script');
    const url = new URL(`https://docs.google.com/spreadsheets/d/${MATERIAL_CATALOG_SOURCE.spreadsheetId}/gviz/tq`);
    url.searchParams.set('tqx', `out:json;responseHandler:${callbackName}`);
    url.searchParams.set('sheet', MATERIAL_CATALOG_SOURCE.sheetName);
    url.searchParams.set('range', MATERIAL_CATALOG_SOURCE.range);
    url.searchParams.set('tq', 'select A,B,C where A is not null');
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      script.remove();
      try { delete globalThis[callbackName]; } catch { globalThis[callbackName] = undefined; }
    };
    const finish = (handler) => {
      if (settled) return;
      settled = true;
      cleanup();
      handler();
    };
    globalThis[callbackName] = (response) => finish(() => {
      if (!response || response.status !== 'ok' || !Array.isArray(response.table?.rows)) {
        reject(new ApiError('Não foi possível carregar o Caderno de Materiais.', 'MATERIAL_CATALOG_ERROR', response));
        return;
      }
      const cellText = (cell) => String(cell?.f ?? cell?.v ?? '').trim();
      const rows = response.table.rows.map((row) => ({
        code: cellText(row?.c?.[0]),
        description: cellText(row?.c?.[1]),
        unit: cellText(row?.c?.[2]),
        origin: 'Caderno de Obras'
      }));
      resolve(rows);
    });
    script.onerror = () => finish(() => reject(new ApiError('Não foi possível carregar o Caderno de Materiais.', 'MATERIAL_CATALOG_ERROR')));
    const timer = setTimeout(() => finish(() => reject(new ApiError('Tempo esgotado ao carregar o Caderno de Materiais.', 'TIMEOUT'))), timeoutMs);
    script.src = url.toString();
    script.async = true;
    document.head.append(script);
  });
}

export const api = Object.freeze({
  login: (user, password, role) => apiRequest('login', { user, password, role }),
  supervisorMonitor: (token, section, parameters = {}) => apiRequest('supervisorMonitor', { ...parameters, token, section }, { timeoutMs: 45000 }),
  presenceHeartbeat: (token, context) => apiRequest('presenceHeartbeat', { ...context, token }, { timeoutMs: 10000 }),
  presenceEnd: token => apiRequest('presenceEnd', { token }, { timeoutMs: 10000 }),
  auditLocalDiscard: (token, recordId) => apiRequest('auditLocalDiscard', { token, recordId }, { timeoutMs: 10000 }),
  getOperationalSummary: (token) => apiRequest('getOperationalSummary', { token }, { timeoutMs: 60000 }),
  listFiscalCorrections: token => apiRequest('listFiscalCorrections', { token }, { timeoutMs: 60000 }),
  openFiscalCorrection: (token, recordId, fiscalCorrection) => apiRequest('openFiscalCorrection', { token, recordId, fiscalCorrection }),
  reassignFiscalCorrection: (token, assignment) => apiRequest('reassignFiscalCorrection', { token, ...assignment }),
  listFiscalAccounts: token => apiRequest('listFiscalAccounts', { token }),
  saveFiscalAccount: (token, account) => apiRequest('saveFiscalAccount', { ...account, token }),
  changeFiscalMasterPassword: (token, currentPassword, newPassword) => apiRequest('changeFiscalMasterPassword', { token, currentPassword, newPassword }),
  listFiscalRecords: (token, filters = {}, offset = 0) => apiRequest('listFiscalRecords', { token, filters, offset }, { timeoutMs: 60000 }),
  getOccurrenceDocument: (token, recordId, detail = false) => apiRequest('getOccurrenceDocument', { token, recordId, detail }, { timeoutMs: 60000 }),
  getDocumentPhoto: (token, recordId, photoIndex) => apiRequest('getDocumentPhoto', { token, recordId, photoIndex }, { timeoutMs: 60000 }),
  searchCatalog: (token, query, limit = 25, contract = '') => apiRequest('searchCatalog', { token, query, limit, contract }),
  getTeamDirectory: (token) => apiRequest('getTeamDirectory', { token }),
  submitRecord: (token, record, clientVersion, clientFlow) => apiRequest('submitRecord', { token, record, clientVersion, clientFlow }),
  uploadPhoto: (token, photo, options = {}) => apiRequest('uploadPhoto', {
    token,
    recordId: photo.recordId,
    photoIndex: photo.photoIndex,
    uploadKey: photo.uploadKey,
    mimeType: photo.mimeType,
    fileName: photo.fileName,
    dataUrl: photo.dataUrl,
    replace: Boolean(options.replace),
    ...(options.fiscalCorrection ? { fiscalCorrection: options.fiscalCorrection } : {})
  }, { timeoutMs: 60000 }),
  getRecordState: (token, recordId, fiscalCorrection) => apiRequest('getRecordState', { token, recordId, ...(fiscalCorrection ? { fiscalCorrection } : {}) }),
  getDailyTeamProduction: (token, team, date, recordId = '') => apiRequest('getDailyTeamProduction', { token, team, date, recordId }),
  listMine: (token) => apiRequest('listMine', { token }, { timeoutMs: 60000 }),
  listPending: (token) => apiRequest('listPending', { token }, { timeoutMs: 60000, enforceDeadline: true }),
  listPublishedRecords: (token, recordIds) => apiRequest('listPublishedRecords', { token, recordIds }),
  supervisorCorrectRecord: (token, record) => apiRequest('supervisorCorrectRecord', { token, record }, { timeoutMs: 60000 }),
  supervisorAction: (token, decision, recordId, reason = '', note = '', photoIssueIndexes = []) => supervisorDecision(token, decision, recordId, reason, note, photoIssueIndexes),
  requestPhotoSyncBatch: (token, recordIds) => apiRequest('requestPhotoSyncBatch', { token, recordIds }, { timeoutMs: 60000 }),
  approveBatch: (token, recordIds = [], all = false, note = '') => apiRequest('approveBatch', { token, recordIds, all, note }, { timeoutMs: 60000 })
});

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    if (!blob || typeof blob.size !== 'number' || typeof blob.slice !== 'function' || blob.size === 0) {
      reject(new ApiError('A foto local não pôde ser lida. O rascunho foi preservado.', 'LOCAL_PHOTO_INVALID'));
      return;
    }
    const reader = new FileReader();
    let settled = false;
    const finish = (handler) => { if (settled) return; settled = true; clearTimeout(timer); handler(); };
    const timer = setTimeout(() => {
      finish(() => reject(new ApiError('Não foi possível ler a foto no tempo esperado. Ela continua guardada neste aparelho.', 'LOCAL_PHOTO_READ_TIMEOUT')));
      try { reader.abort(); } catch { /* A leitura já pode ter terminado. */ }
    }, 12000);
    reader.onload = () => finish(() => resolve(String(reader.result)));
    reader.onerror = () => finish(() => reject(new ApiError('Não foi possível ler a foto neste aparelho. O rascunho foi preservado.', 'LOCAL_PHOTO_READ_ERROR')));
    reader.onabort = () => finish(() => reject(new ApiError('Leitura da foto interrompida. Tente novamente.', 'LOCAL_PHOTO_READ_ABORTED')));
    try { reader.readAsDataURL(blob); }
    catch { finish(() => reject(new ApiError('Não foi possível iniciar a leitura da foto. O rascunho foi preservado.', 'LOCAL_PHOTO_READ_ERROR'))); }
  });
}
