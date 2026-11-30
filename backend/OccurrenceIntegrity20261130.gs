const BQ_DUPLICATE_ARCHIVED = 'DUPLICADA_ARQUIVADA';
const BQ_RELEASE_POLICY_PROPERTY = 'BQ_CLIENT_RELEASE_POLICY_V1';
const BQ_PAGES_ORIGIN = 'https://engenhsoft.github.io/ocorrencias-bq/';
const BQ_OFFICIAL_HEALTH = 'https://script.google.com/macros/s/AKfycbyq_gRMEPzN7xImFqrx-g2mrZt1PCcC4_8RFOinhqONsnpyj6_OmauIPeXe7NGrA31f/exec?action=health';

function bqOccurrenceNumber_(value) {
  const text = String(value == null ? '' : value).trim().toUpperCase().replace(/[\u2010-\u2015\u2212]/g, '-');
  const calendarNumber = text.match(/^(\d{4})[\s_\-]+(0?[1-9]|1[0-2])[\s_\-]+(\d+)$/);
  if (calendarNumber) return [calendarNumber[1], calendarNumber[2].padStart(2, '0'), calendarNumber[3]].join('-');
  return text.replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ');
}

function bqOperationKey_(number, base, contract) {
  const occurrence = bqOccurrenceNumber_(number);
  const canonicalBase = normalize_(base).trim().replace(/\s+/g, ' ');
  const canonicalContract = String(contract == null ? '' : contract).trim();
  return occurrence && canonicalBase && canonicalContract ? JSON.stringify([occurrence, canonicalBase, canonicalContract]) : '';
}

function bqWorkIdentity_(number, base, contract, types, assets) {
  const workTypes = types.map(normalize_).filter(Boolean);
  const identifiers = assets.map(function (item) {
    return item.map(function (value) { return String(value == null ? '' : value).trim().toUpperCase(); });
  });
  return { key: bqOperationKey_(number, base, contract), types: workTypes, assets: identifiers };
}

function bqWorkFromModel_(model) {
  const trafo = model.transformer || {};
  return bqWorkIdentity_(model.occurrenceNumber, model.base, model.contract, model.occurrenceTypes || [], [
    [trafo.removedCode, trafo.removedCia, trafo.newCode, trafo.newCia],
    [model.pgPostRemoved, model.pgPostInstalled], [model.pgConductorStart, model.pgConductorEnd],
    [model.pgKeyRemoved, model.pgKeyInstalled]
  ]);
}

function bqWorkFromRow_(row) {
  const base = row[COL.BASE - 1];
  return bqWorkIdentity_(row[COL.OCCURRENCE_NUMBER - 1], base, row[COL.CONTRACT - 1] || contractForBase_(base),
    String(row[COL.TYPES - 1] || '').split(' | ').filter(Boolean), [
      [COL.REMOVED_CODE, COL.REMOVED_CIA, COL.NEW_CODE, COL.NEW_CIA],
      [COL.PG_POST_REMOVED, COL.PG_POST_INSTALLED], [COL.PG_CONDUCTOR_START, COL.PG_CONDUCTOR_END],
      [COL.PG_KEY_REMOVED, COL.PG_KEY_INSTALLED]
    ].map(function (columns) { return columns.map(function (column) { return row[column - 1]; }); }));
}

function bqKnownAsset_(id) { return Boolean(id) && !/^(?:0+|9{6}|N\/?A|SEM|-)$/i.test(id); }

function bqDistinctScope_(one, other) {
  const concrete = TYPES.map(normalize_).filter(function (type) { return type !== 'OUTRO'; });
  if (![one, other].every(function (work) {
    return work.types.length && work.types.every(function (type) { return concrete.includes(type); });
  })) return false;
  const shared = one.types.filter(function (type) { return other.types.includes(type); });
  if (!shared.length) return true;
  const anchored = ['SUBSTITUICAO DE TRAFO', 'SUBSTITUICAO DE POSTE', 'SUBSTITUICAO DE CONDUTOR', 'CHAVES'];
  return shared.every(function (type) {
    const index = anchored.indexOf(type);
    if (index < 0) return false;
    const left = one.assets[index], right = other.assets[index];
    return left.every(bqKnownAsset_) && right.every(bqKnownAsset_) && left.every(function (id) { return !right.includes(id); });
  });
}

function bqIsArchived_(row) {
  if (row[COL.STATUS - 1] === BQ_DUPLICATE_ARCHIVED) return true;
  const audit = String(row[COL.AUDIT - 1] || '');
  return audit.includes('"duplicateArchive"') && safeJson_(audit, {}).duplicateArchive?.active === true;
}

function bqAssertNotArchived_(row) {
  if (row && bqIsArchived_(row)) {
    throw apiError_('OCCURRENCE_DUPLICATE_ARCHIVED', 'Este lançamento foi arquivado como duplicado. As evidências locais permanecem disponíveis para conferência.',
      { recordId: String(row[COL.ID - 1]) });
  }
}

// Run with the same script lock as the mutation. A row and a competing
// operational identity must never be checked under separate locks.
function bqAssertOperationalIdentity_(recordId, work, pending, official, onMatch) {
  if (!work.key) return;
  for (const sheet of [official, pending]) {
    const rows = dataRows_(sheet, COL.WIDTH);
    const matches = rows.filter(function (row) {
      const id = String(row[COL.ID - 1] || '');
      if (!id || id === recordId) return false;
      if (bqOperationKey_(row[COL.OCCURRENCE_NUMBER - 1], row[COL.BASE - 1], row[COL.CONTRACT - 1] || contractForBase_(row[COL.BASE - 1])) !== work.key) return false;
      return !bqDistinctScope_(work, bqWorkFromRow_(row));
    });
    if (matches.length) {
      if (onMatch && sheet === official && matches.length === 1) onMatch(matches[0]);
      throw apiError_('OCCURRENCE_IDENTITY_CONFLICT', 'Já existe uma ocorrência com a mesma identidade operacional. Os dados e fotos deste envio foram preservados para revisão.',
        { recordId: recordId, reviewRequired: true });
    }
  }
}

function bqPublishedRetryMatches_(submitted, officialRecord, values) {
  const audit = safeJson_(values[COL.AUDIT - 1], {});
  const original = Object.assign(correctionDataFromValues_(values), { services: officialRecord.services, materials: officialRecord.materials });
  if (submitted.correctionRequestId) {
    const receipt = audit.lastCorrectionSubmission;
    if (!receipt || receipt.phase !== 'COMPLETE' || receipt.requestId !== submitted.correctionRequestId ||
        receipt.requestedAt !== submitted.correctionRequestedAt || !correctionReceiptHasChanges_(values, receipt, true)) return false;
  }
  try {
    const incoming = validateAndNormalizeRecord_(submitted, { serviceMode: 'snapshot', original: original });
    if (submitted.contract != null && String(submitted.contract).trim() !== original.contract ||
        submitted.totalServices != null && Number(submitted.totalServices) !== Number(original.totalServices)) return false;
    const comparable = function (record) {
      const data = correctionModelData_(record);
      data.occurrenceNumber = bqOccurrenceNumber_(data.occurrenceNumber);
      data.services = data.services.map(function (item) { return publicationJson_([item.code, item.catalogKey,
        item.catalogText, item.unit, item.group, Number(item.quantity), Number(item.referenceValue), Number(item.totalValue)]); }).sort();
      data.materials = data.materials.map(function (item) {
        const material = normalizeMaterial_(item);
        return publicationJson_([material.code, material.description, material.unit, Number(material.quantity)]);
      }).sort();
      return publicationJson_(data);
    };
    return comparable(incoming) === comparable(original);
  } catch (error) { return false; }
}

function bqConfirmPublishedRetry_(submitted, officialRecord, values) {
  if (!bqPublishedRetryMatches_(submitted, officialRecord, values)) {
    throw apiError_('DATA_COMMIT_CONFLICT', 'Os dados enviados diferem da publicação. Consulte a ocorrência publicada. Rascunhos e fotos foram preservados.');
  }
  verifyPublishedIntegrity_(officialRecord.recordId, { repair: false });
}

function bqResolvePublishedMatch_(auth, submitted, row) {
  const originalId = String(row[COL.ID - 1]);
  if (auth.role !== 'field' || !sameUser_(row[COL.USER - 1], auth.user) || row[COL.STATUS - 1] !== STATUS.PUBLISHED) return;
  const submittedKeys = submitted.knownPhotoKeys;
  const expected = normalizePhotoIndexes_(submitted.expectedPhotoIndexes);
  if (!submittedKeys || !expected.length || expected.length !== Object.keys(submittedKeys).length || !expected.every(function (slot) {
    const key = bqUuid_(submittedKeys[slot]);
    return key && key === String(row[photoUploadKeyColumn_(slot) - 1]) && Boolean(row[photoUrlColumn_(slot) - 1]);
  })) return;
  const record = recordFromValuesAt_(row);
  if (!bqPublishedRetryMatches_(Object.assign({}, submitted, { recordId: originalId }), record, row)) return;
  try {
    if (verifyPublishedIntegrity_(originalId, { repair: false }).pendingCopies !== 0) return;
  } catch (error) { return; }
  throw apiError_('OCCURRENCE_ALREADY_PUBLISHED', 'A publicação equivalente foi confirmada. Consulte o registro oficial. Os dados locais foram preservados.',
    { recordId: submitted.recordId, officialRecordId: originalId, officialStatus: STATUS.PUBLISHED });
}

function bqReleaseDefault_() {
  return { latestVersion: '2026.11.26.3', minimumSupportedVersion: null, mandatoryUpdate: false,
    buildId: '2026-11-26-hotfix-publicacao', publishedAt: null, apiContract: APP.contract, localSchema: BQ_MONITOR.clientSchema };
}

function bqCompareVersion_(left, right) {
  const one = bqVersion_(left), other = bqVersion_(right);
  if (!one || !other) return null;
  const a = one.split('.').map(Number), b = other.split('.').map(Number);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return Math.sign(a[i] - b[i]);
  return 0;
}

function bqClientReleasePolicy_() {
  const fallback = bqReleaseDefault_();
  const raw = PropertiesService.getScriptProperties().getProperty(BQ_RELEASE_POLICY_PROPERTY);
  if (!raw) return fallback;
  const policy = safeJson_(raw, null);
  if (!policy || !bqVersion_(policy.latestVersion) || !bqVersion_(policy.minimumSupportedVersion) ||
      bqCompareVersion_(policy.minimumSupportedVersion, policy.latestVersion) > 0 || policy.mandatoryUpdate !== true ||
      policy.apiContract !== APP.contract || policy.localSchema !== BQ_MONITOR.clientSchema ||
      typeof policy.buildId !== 'string' || !Number.isFinite(Date.parse(policy.publishedAt))) return fallback;
  return policy;
}

function bqAssertClientRelease_(payload, release) {
  if (!release?.mandatoryUpdate) return;
  const meetsMinimum = bqCompareVersion_(payload.clientVersion, release.minimumSupportedVersion);
  if (meetsMinimum === null || meetsMinimum < 0) {
    throw apiError_('CLIENT_UPDATE_REQUIRED', 'Atualize o aplicativo para continuar utilizando as funções online. Rascunhos e fotos continuam guardados neste aparelho.', { release: release });
  }
}

// Executar no editor do deployment oficial após validar a release no Pages.
// O próprio editor revalida a disponibilidade do shell antes de ativar a regra.
function ativarAtualizacaoObrigatoriaBQ() {
  const stamp = String(Date.now());
  const healthResponse = UrlFetchApp.fetch(BQ_OFFICIAL_HEALTH + '&_=' + stamp, { muteHttpExceptions: true });
  const health = safeJson_(healthResponse.getContentText(), null);
  if (healthResponse.getResponseCode() !== 200 || !health?.ok || health.version !== APP.version || health.contract !== APP.contract) {
    throw Error('O deployment oficial ainda não confirmou esta versão do backend.');
  }
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const fetchRelease = function (resource) { return UrlFetchApp.fetch(BQ_PAGES_ORIGIN + resource + (resource.includes('?') ? '&' : '?') + 'check=' + stamp, {
      muteHttpExceptions: true, headers: { 'Cache-Control': 'no-cache' }
    }); };
    const releaseResponse = fetchRelease('release-info.json');
    const release = safeJson_(releaseResponse.getContentText(), null);
    if (releaseResponse.getResponseCode() !== 200 || !release || !bqVersion_(release.version) ||
        release.version !== APP.version || release.contract !== APP.contract || release.localSchema !== BQ_MONITOR.clientSchema ||
        !/^[a-z0-9-]{1,80}$/.test(release.buildId || '')) throw Error('A release compatível ainda não está disponível.');
    const worker = fetchRelease('service-worker.js');
    const workerSource = worker.getContentText();
    if (worker.getResponseCode() !== 200 || !workerSource.includes("WORKER_VERSION = '" + release.version + "'")) throw Error('Service Worker da release ainda indisponível.');
    const shell = workerSource.match(/const APP_SHELL = \[([^]*?)\n\];/)?.[1];
    if (!shell) throw Error('Shell da release não identificado.');
    const assets = Array.from(shell.matchAll(/(versioned\()?['"]\.\/([^'"]*)['"]/g)).map(function (item) {
      return item[2] + (item[1] ? '?v=' + release.version : '');
    });
    if (!assets.includes('index.html') || !assets.includes('app.js?v=' + release.version) || !assets.includes('manifest.webmanifest?v=' + release.version)) throw Error('Shell incompleto.');
    const responses = UrlFetchApp.fetchAll(assets.map(function (asset) {
      return { url: BQ_PAGES_ORIGIN + asset + (asset.includes('?') ? '&' : '?') + 'check=' + stamp, muteHttpExceptions: true, headers: { 'Cache-Control': 'no-cache' } };
    }));
    responses.forEach(function (response, index) {
      const asset = assets[index];
      if (response.getResponseCode() !== 200) throw Error('Asset da release indisponível: ' + asset);
      if (asset === '' || asset === 'index.html' || /\.js\?v=/.test(asset) && !asset.startsWith('config.js')) {
        const versions = Array.from(response.getContentText().matchAll(/(?:\?v=|APP_VERSION = ')(\d{4}\.\d{2}\.\d{2}\.\d+)/g));
        if (!versions.length || versions.some(function (match) { return match[1] !== release.version; })) throw Error('Asset de outra release: ' + asset);
      }
      if (asset.startsWith('styles.css?') && !response.getContentText().startsWith('/* Release ' + release.version + ' */')) throw Error('Folha de estilos de outra versão.');
    });
    const policy = { latestVersion: release.version, minimumSupportedVersion: release.version, mandatoryUpdate: true,
      buildId: release.buildId, publishedAt: new Date().toISOString(), apiContract: release.contract, localSchema: release.localSchema };
    const props = PropertiesService.getScriptProperties();
    props.setProperty(BQ_RELEASE_POLICY_PROPERTY, JSON.stringify(policy));
    if (JSON.stringify(bqClientReleasePolicy_()) !== JSON.stringify(policy)) throw Error('Não foi possível confirmar a política de release.');
    return policy;
  } finally { lock.releaseLock(); }
}

function desativarAtualizacaoObrigatoriaBQ() {
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    PropertiesService.getScriptProperties().deleteProperty(BQ_RELEASE_POLICY_PROPERTY);
    return bqClientReleasePolicy_();
  } finally { lock.releaseLock(); }
}
