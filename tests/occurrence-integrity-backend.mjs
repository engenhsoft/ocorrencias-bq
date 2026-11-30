import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { fixtureFactory, id, plain } from './chaves-fixtures.mjs';

const [backend, baseline] = await Promise.all(process.argv.slice(2, 4).map(file => readFile(file, 'utf8')));
assert.ok(backend && baseline, 'Informe os fontes privados candidato e anterior.');
const previous = await fixtureFactory(baseline);
const current = await fixtureFactory(backend);
const createUser = 'Campo Fixture';
const version = '2026.11.19.3';
const contract = '4600080938';

function fields(factory, type, assets = {}) {
  const h = factory();
  const { APP } = h.c.meta;
  const sheet = h.sheet(APP.catalogSheet);
  sheet.rows.splice(2, sheet.rows.length, ['0001', 'SERVIÇO PRINCIPAL', 'UD', 'GRUPO', '', '', '', '12,50', '15,20']);
  const transformers = new sheet.constructor(APP.transformerSheet);
  transformers.rows = [Array(15).fill('Fixture')];
  h.c.transformerSheet_ = () => transformers;
  h.c.requireSession_ = token => ({ role: token === 'supervisor' ? 'supervisor' : 'field', user: token === 'supervisor' ? 'Supervisor Fixture' : createUser });
  h.c.assertTeamDirectorySelection_ = () => {};
  const service = plain(h.c.searchCatalog_({ token: 'field', query: '0001', contract }).results[0]);
  const record = { recordId: id(1), user: createUser, base: 'CURRAIS NOVOS', contract, team: 'Equipe Fixture', crewLeader: 'Chefe Fixture',
    occurrenceNumber: '2026-11-00123', occurrenceTypes: [type], transformer: {},
    services: [{ ...service, lineId: 'line-0001', quantity: 2, totalValue: 25 }],
    materials: [{ lineId: 'material-1', code: '000123', description: 'Material Fixture', unit: 'UD', quantity: 1 }],
    observation: 'Original', expectedPhotoIndexes: [1, 2, 3], ...assets };
  if (type === 'SUBSTITUIÇÃO DE TRAFO') record.expectedPhotoIndexes = [1, 2, 3, 6, 7];
  const submit = input => h.c.submitRecord_({ token: 'field', record: input, clientVersion: version });
  const approve = recordId => h.c.supervisorAction_({ token: 'supervisor', recordId, decision: 'approve' });
  const upload = (recordId, photoIndex, data = 'aGVsbG8=') => h.c.uploadPhoto_({ token: 'field', recordId,
    photoIndex, uploadKey: id(100 + photoIndex), dataUrl: 'data:image/jpeg;base64,' + data });
  h.drive();
  return { h, record, submit, upload, approve, APP };
}

const patterns = [
  ['poste', 'SUBSTITUIÇÃO DE POSTE', { pgPostRemoved: '00111', pgPostInstalled: '00222' }],
  ['trafo', 'SUBSTITUIÇÃO DE TRAFO', { transformer: { removedCode: '987111', removedCia: '00011', removedBto: '00012',
    newCode: '987222', newCia: '00022', newBto: '00023' } }]
];

for (const [name, type, assets] of patterns) {
  test('reenvio de UUID diferente após publicação do mesmo ' + name, () => {
    for (const factory of [previous, current]) {
      const { h, record, submit, upload, approve, APP } = fields(factory, type, assets);
      const created = submit(record);
      assert.equal(created.status, 'FOTOS_SENDO_SINCRONIZADAS');
      for (const slot of record.expectedPhotoIndexes) upload(record.recordId, slot);
      const approved = approve(record.recordId);
      assert.equal(approved.status, 'PUBLICADA');
      const official = plain(h.sheet(APP.officialSheet).rows);
      const duplicate = { ...record, recordId: id(2), occurrenceNumber: '2026 11 00123',
        services: record.services.map(item => ({ ...item, quantity: 3, totalValue: 37.5 })) };
      if (factory === previous) {
        assert.equal(submit(duplicate).recordId, duplicate.recordId);
        assert.equal(h.sheet(APP.pendingSheet).getLastRow(), 2);
      } else {
        assert.throws(() => submit(duplicate), error => error.code === 'OCCURRENCE_IDENTITY_CONFLICT');
        assert.equal(h.sheet(APP.pendingSheet).getLastRow(), 1);
      }
      assert.deepEqual(plain(h.sheet(APP.officialSheet).rows), official);
    }
  });
}

test('mesmo UUID, aprovação e bloqueio de dados divergentes', () => {
  const { h, record, submit, upload, approve, APP } = fields(current, 'PODA');
  submit(record);
  const count = h.sheet(APP.historySheet).getLastRow();
  assert.equal(submit(record).recordId, record.recordId);
  assert.equal(h.sheet(APP.historySheet).getLastRow(), count);
  for (const slot of record.expectedPhotoIndexes) upload(record.recordId, slot);
  const committed = approve(record.recordId);
  assert.equal(committed.status, 'PUBLICADA');
  const matchingDraft = { ...record, services: plain(committed.record.services), materials: plain(committed.record.materials) };
  assert.equal(submit(matchingDraft).status, 'PUBLICADA');
  assert.throws(() => submit({ ...record, observation: 'Divergente' }), error => error.code === 'DATA_COMMIT_CONFLICT');
  const samePhotos = Object.fromEntries(record.expectedPhotoIndexes.map(slot => [slot, id(100 + slot)]));
  assert.throws(() => submit({ ...matchingDraft, recordId: id(2), knownPhotoKeys: samePhotos }), error =>
    error.code === 'OCCURRENCE_ALREADY_PUBLISHED' && error.details.officialRecordId === record.recordId);
});

test('aprovação, lote, fotos e alterações bloqueiam cópias preexistentes', () => {
  const { h, record, submit, upload, approve, APP } = fields(current, 'SUBSTITUIÇÃO DE POSTE', patterns[0][2]);
  submit(record);
  for (const slot of record.expectedPhotoIndexes) upload(record.recordId, slot);
  const pendingSnapshot = plain(h.sheet(APP.pendingSheet).rows[1]);
  approve(record.recordId);
  const { COL } = h.c.meta;
  pendingSnapshot[COL.ID - 1] = id(2);
  h.sheet(APP.pendingSheet).appendRow(pendingSnapshot);
  const before = plain(h.sheet(APP.historySheet).rows);
  const conflict = error => error.code === 'OCCURRENCE_IDENTITY_CONFLICT';
  assert.throws(() => approve(id(2)), conflict);
  assert.throws(() => upload(id(2), 1), conflict);
  assert.throws(() => h.c.supervisorAction_({ token: 'supervisor', recordId: id(2), decision: 'request_correction', reason: 'Revisar' }), conflict);
  const batch = h.c.approveBatch_({ token: 'supervisor', recordIds: [id(2)] });
  assert.equal(batch.approvedCount, 0);
  assert.equal(batch.results[0].code, 'OCCURRENCE_IDENTITY_CONFLICT');
  assert.deepEqual(plain(h.sheet(APP.historySheet).rows), before);
});

test('versão antiga recebe erro estruturado e mantém as operações de leitura', () => {
  const { h, record, APP } = fields(current, 'PODA');
  h.c.ContentService = { MimeType: { JSON: 'application/json' }, createTextOutput(content) { return { content, setMimeType() { return this; } }; } };
  const post = payload => JSON.parse(h.c.doPost({ postData: { contents: JSON.stringify(payload) } }).content);
  h.c.PropertiesService.getScriptProperties().setProperty('BQ_CLIENT_RELEASE_POLICY_V1', JSON.stringify({
    latestVersion: APP.version, minimumSupportedVersion: APP.version, mandatoryUpdate: true,
    buildId: 'fixture', apiContract: APP.contract, localSchema: 1, publishedAt: '2026-11-30T11:00:00.000Z'
  }));
  for (const action of ['submitRecord', 'uploadPhoto', 'supervisorCorrectRecord', 'supervisorAction', 'approveBatch', 'verifyPublishedIntegrity']) {
    const result = post({ action, token: 'field', record, repair: true, clientVersion: version });
    assert.equal(result.error, 'CLIENT_UPDATE_REQUIRED');
    assert.equal(result.details.release.latestVersion, APP.version);
  }
  assert.notEqual(post({ action: 'listMine', token: 'field', clientVersion: version }).error, 'CLIENT_UPDATE_REQUIRED');
  assert.equal(h.sheet(APP.pendingSheet).getLastRow(), 1);
});

// Optional authenticated read-only fixture. Its UUIDs and data stay outside Git.
if (process.argv[4]) {
  const snapshot = JSON.parse(await readFile(process.argv[4], 'utf8'));
  const maintenance = await readFile(new URL('../maintenance/archive-duplicate-occurrences-20261130.gs', import.meta.url), 'utf8');
  const suite = await readFile(new URL('./publication-reconciliation.mjs', import.meta.url), 'utf8');
  const section = suite.slice(suite.indexOf('function sharedStore('), suite.indexOf('function assertComplete('));
  const make = vm.runInNewContext(section + '\nharness', { vm, assert, plain, createHash, backend: backend + '\n' + maintenance, UUID: id(1) });
  test('UUIDs reais: valida antes, arquiva, impede reenvio e restaura em memória', () => {
    const h = make();
    const { APP, COL } = h.meta, copyId = 'backup-restrito-fixture';
    const backup = new Map();
    for (const [key, rows] of Object.entries(snapshot.tables)) {
      h.add(key, rows);
      const original = h.sheet(key);
      const copied = new original.constructor(key, original.rows[0], h, null);
      copied.rows = plain(original.rows);
      backup.set(key, copied);
    }
    const open = h.c.SpreadsheetApp.openById;
    const actor = 'owner@example.test';
    h.c.SpreadsheetApp.openById = key => key === copyId ? { getSheetByName: name => backup.get(name) } : open(key);
    h.c.Session = { getEffectiveUser: () => ({ getEmail: () => actor }) };
    h.c.DriveApp = { Access: { PRIVATE: 'private' }, getFileById: key => key === copyId
      ? { getOwner: () => ({ getEmail: () => actor }), getSharingAccess: () => 'private', getEditors: () => [], getViewers: () => [] }
      : { isTrashed: () => !snapshot.photoFiles.includes(key) } };
    const before = plain(h.sheet(APP.officialSheet).rows);
    const verified = h.c.bqDuplicateArchive_(copyId, snapshot.cases, 'preview');
    assert.equal(verified.length, 2);
    assert.equal(h.writes.length, 0);
    for (const item of snapshot.cases) assert.throws(() => h.approve(item.duplicateId), error => error.code === 'OCCURRENCE_IDENTITY_CONFLICT');
    h.c.bqDuplicateArchive_(copyId, snapshot.cases, 'archive');
    const history = h.sheet(APP.historySheet).getLastRow();
    h.c.bqDuplicateArchive_(copyId, snapshot.cases, 'archive');
    assert.equal(h.sheet(APP.historySheet).getLastRow(), history);
    for (const item of snapshot.cases) {
      const row = h.rows(APP.pendingSheet).find(values => values[0] === item.duplicateId);
      assert.equal(row[COL.STATUS - 1], 'DUPLICADA_ARQUIVADA');
      assert.equal(JSON.parse(row[COL.AUDIT - 1]).duplicateArchive.originalId, item.originalId);
      assert.throws(() => h.approve(item.duplicateId), error => error.code === 'OCCURRENCE_DUPLICATE_ARCHIVED');
      assert.throws(() => h.c.getRecordState_({ token: 'supervisor', recordId: item.duplicateId }), error => error.code === 'OCCURRENCE_DUPLICATE_ARCHIVED');
    }
    const ids = h.c.listPending_({ token: 'supervisor' }).metricRecords.map(item => item.recordId);
    for (const item of snapshot.cases) assert.ok(!ids.includes(item.duplicateId) && ids.includes(item.originalId));
    h.c.bqDuplicateArchive_(copyId, snapshot.cases, 'restore');
    h.c.bqDuplicateArchive_(copyId, snapshot.cases, 'restore');
    for (const item of snapshot.cases) assert.equal(h.rows(APP.pendingSheet).find(values => values[0] === item.duplicateId)[COL.STATUS - 1], 'AGUARDANDO_SUPERVISOR');
    assert.deepEqual(plain(h.sheet(APP.officialSheet).rows), before);
    assert.deepEqual(plain(h.sheet(APP.servicesSheet).rows), plain(backup.get(APP.servicesSheet).rows));
    assert.deepEqual(plain(h.sheet(APP.materialsSheet).rows), plain(backup.get(APP.materialsSheet).rows));
  });
}
