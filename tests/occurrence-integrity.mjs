import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { compareReleaseVersions, incompatibleActions, REMOTE_WRITES } from '../api.js';
import { API_CONTRACT, classifyCompatibility, createCompatibilityView } from '../release-compatibility.js';
import { canQueueRetry } from '../sync-queue.js';
import { RECORD_STATUS } from '../core.js';

const source = await readFile(new URL('../backend/OccurrenceIntegrity20261130.gs', import.meta.url), 'utf8');
const normalize = value => String(value ?? '').trim().toUpperCase().normalize('NFD').replace(/\p{M}/gu, '');
const contract = '4600000001';
const BASE = 'CARAÚBAS';
const types = ['SUBSTITUIÇÃO DE TRAFO', 'SUBSTITUIÇÃO DE POSTE', 'SUBSTITUIÇÃO DE CONDUTOR', 'PODA', 'LINHA VIVA', 'OUTRO', 'CHAVES'];
const COL = { WIDTH: 51, ID: 1, OCCURRENCE_NUMBER: 5, TYPES: 6, PG_POST_REMOVED: 7, PG_POST_INSTALLED: 8,
  PG_CONDUCTOR_START: 9, PG_CONDUCTOR_END: 39, REMOVED_CODE: 10, REMOVED_CIA: 11, NEW_CODE: 12, NEW_CIA: 13,
  STATUS: 24, AUDIT: 29, BASE: 40, CONTRACT: 46, PG_KEY_REMOVED: 47, PG_KEY_INSTALLED: 49 };

function harness() {
  const properties = new Map();
  const context = vm.createContext({
    COL, TYPES: types, APP: { version: '2026.11.30.1', contract: API_CONTRACT }, BQ_MONITOR: { clientSchema: 1 },
    normalize_: normalize, contractForBase_: () => contract, dataRows_: rows => rows,
    bqVersion_: value => /^\d{4}\.\d{2}\.\d{2}\.\d{1,4}$/.test(value || '') ? value : '',
    safeJson_: (raw, fallback) => { try { return JSON.parse(raw || 'null') ?? fallback; } catch { return fallback; } },
    apiError_: (code, message, details) => Object.assign(new Error(message), { code, details }),
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => properties.get(key),
      setProperty: (key, value) => properties.set(key, value), deleteProperty: key => properties.delete(key) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) }
  });
  vm.runInContext(source, context);
  return { c: context, properties };
}

const row = ({ id = 'original', occurrenceNumber = '2026-11-0123', base = BASE, type = types[1], assets = ['00100', '00101'], status = 'PUBLICADA', audit = {} } = {}) => {
  const values = Array(COL.WIDTH).fill('');
  for (const [column, value] of Object.entries({ ID: id, OCCURRENCE_NUMBER: occurrenceNumber, BASE: base, CONTRACT: contract,
    TYPES: type, PG_POST_REMOVED: assets[0], PG_POST_INSTALLED: assets[1], STATUS: status, AUDIT: JSON.stringify(audit) })) values[COL[column] - 1] = value;
  return values;
};
const model = ({ occurrenceNumber = '2026 11 0123', base = BASE, type = types[1], assets = ['00100', '00101'], agreement = contract } = {}) => ({
  occurrenceNumber, base, contract: agreement, occurrenceTypes: [type], pgPostRemoved: assets[0], pgPostInstalled: assets[1]
});
const conflicting = error => error.code === 'OCCURRENCE_IDENTITY_CONFLICT';

test('números de calendário equivalentes mantêm os zeros do identificador', () => {
  const { c } = harness();
  for (const number of ['2026–11–0123', '2026 _ 11 _ 0123', ' 2026 - 11 - 0123 ']) {
    assert.equal(c.bqOccurrenceNumber_(number), '2026-11-0123');
  }
  assert.equal(c.bqOccurrenceNumber_('2026 9 0005'), '2026-09-0005');
  assert.notEqual(c.bqOccurrenceNumber_('000123'), c.bqOccurrenceNumber_(123));
  assert.notEqual(c.bqOccurrenceNumber_('2026110123'), c.bqOccurrenceNumber_('2026-11-0123'));
});

test('regra de identidade cruza pendências e publicadas sem confundir retry com outro UUID', () => {
  const { c } = harness();
  const work = c.bqWorkFromModel_(model());
  for (const status of ['PUBLICADA', 'APROVADA', 'AGUARDANDO_SUPERVISOR', 'CORRECAO_SOLICITADA', 'REPROVADA', 'DUPLICADA_ARQUIVADA']) {
    assert.throws(() => c.bqAssertOperationalIdentity_('new-id', work, [row({ status })], []), conflicting);
  }
  assert.throws(() => c.bqAssertOperationalIdentity_('new-id', work, [], [row()]), conflicting);
  assert.doesNotThrow(() => c.bqAssertOperationalIdentity_('original', work, [row()], [row()]));
});

test('bases, contratos, números e serviços comprovadamente distintos podem coexistir', () => {
  const { c } = harness();
  for (const item of [model({ agreement: '4600000002' }), model({ base: 'MOSSORÓ' }), model({ occurrenceNumber: '2026-11-123' }),
    model({ type: 'LINHA VIVA' }), model({ assets: ['00200', '00201'] })]) {
    assert.doesNotThrow(() => c.bqAssertOperationalIdentity_('new-id', c.bqWorkFromModel_(item), [], [row()]));
  }
  assert.throws(() => c.bqAssertOperationalIdentity_('new-id', c.bqWorkFromModel_(model({ assets: ['00100', '00201'] })), [], [row()]), conflicting);
  assert.throws(() => c.bqAssertOperationalIdentity_('new-id', c.bqWorkFromModel_(model({ type: 'OUTRO' })), [], [row()]), conflicting);
});

test('status ou recibo de arquivamento preservam o bloqueio de reativação', () => {
  const { c } = harness();
  const archived = error => error.code === 'OCCURRENCE_DUPLICATE_ARCHIVED';
  assert.throws(() => c.bqAssertNotArchived_(row({ status: 'DUPLICADA_ARQUIVADA' })), archived);
  assert.throws(() => c.bqAssertNotArchived_(row({ status: 'AGUARDANDO_SUPERVISOR', audit: { duplicateArchive: { active: true } } })), archived);
  assert.doesNotThrow(() => c.bqAssertNotArchived_(row({ status: 'AGUARDANDO_SUPERVISOR', audit: { duplicateArchive: { active: false } } })));
  for (const code of ['OCCURRENCE_DUPLICATE_ARCHIVED', 'OCCURRENCE_IDENTITY_CONFLICT', 'OCCURRENCE_ALREADY_PUBLISHED']) {
    assert.equal(canQueueRetry({ lastSyncError: { code }, status: RECORD_STATUS.ERROR }), false);
  }
});

test('política numérica e negociada bloqueia todas as mutações críticas da versão antiga', () => {
  const { c, properties } = harness();
  assert.equal(compareReleaseVersions('2026.11.30.10', '2026.11.30.2'), 1);
  assert.equal(c.bqCompareVersion_('2026.11.30.10', '2026.11.30.2'), 1);
  const previous = c.bqClientReleasePolicy_();
  assert.equal(previous.latestVersion, '2026.11.26.3');
  assert.equal(previous.mandatoryUpdate, false);
  const release = { latestVersion: '2026.11.30.10', minimumSupportedVersion: '2026.11.30.2', mandatoryUpdate: true,
    buildId: 'tested', publishedAt: '2026-11-30T12:00:00Z', apiContract: API_CONTRACT, localSchema: 1 };
  properties.set('BQ_CLIENT_RELEASE_POLICY_V1', JSON.stringify(release));
  const official = c.bqClientReleasePolicy_();
  for (const version of [undefined, 'inválida', '2026.11.19.3', '2026.11.30.1']) {
    assert.throws(() => c.bqAssertClientRelease_({ clientVersion: version }, official), error => error.code === 'CLIENT_UPDATE_REQUIRED');
  }
  assert.doesNotThrow(() => c.bqAssertClientRelease_({ clientVersion: '2026.11.30.2' }, official));
  const compatibility = { schema: 1, acceptedContracts: [API_CONTRACT], localSchemas: [1], operationContracts: {}, release };
  const client = { version: '2026.11.19.3', contract: API_CONTRACT, schema: 1 };
  assert.deepEqual(incompatibleActions(compatibility, client), REMOTE_WRITES);
  assert.equal(classifyCompatibility({ client, backend: { compatibility }, assets: [client.version] }).state, 'ATUALIZAÇÃO NECESSÁRIA');
  assert.equal(classifyCompatibility({ client, backend: null, assets: [client.version] }).state, 'VERSÃO NÃO CONFIRMADA');
  assert.equal(c.desativarAtualizacaoObrigatoriaBQ().mandatoryUpdate, false);
});

test('reconexão ou novo worker solicita nova política mesmo com consulta em curso', async t => {
  const element = { addEventListener() {}, replaceChildren() {} };
  const dialog = { querySelector: () => element };
  const response = value => new Response(JSON.stringify(value), { status: 200 });
  const release = { latestVersion: '2026.11.30.9', minimumSupportedVersion: '2026.11.30.9', mandatoryUpdate: true };
  const health = policy => ({ ok: true, version: '2026.11.30.1', contract: API_CONTRACT, compatibility: {
    schema: 1, acceptedContracts: [API_CONTRACT], localSchemas: [1], operationContracts: {}, release: policy
  } });
  const before = Object.fromEntries(['fetch', 'navigator', 'document'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => Object.entries(before).forEach(([key, descriptor]) => {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }));
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  globalThis.document = { querySelector: () => dialog, querySelectorAll: () => [], createElement: () => ({}) };
  let calls = 0, finish;
  const initial = new Promise(resolve => { finish = resolve; });
  globalThis.fetch = url => {
    if (String(url).includes('release-info.json')) return Promise.resolve(response({ version: release.latestVersion, contract: API_CONTRACT }));
    return ++calls === 1 ? initial : Promise.resolve(response(health(release)));
  };
  const view = createCompatibilityView({ schema: 1, onUpdate() {} });
  const opening = view.check();
  const reconnect = view.check(true);
  const newWorker = view.check(true);
  finish(response(health(null)));
  assert.equal((await opening).mandatory, false);
  assert.equal((await reconnect).mandatory, true);
  assert.equal((await newWorker).mandatory, true);
  assert.equal(calls, 2);
});
