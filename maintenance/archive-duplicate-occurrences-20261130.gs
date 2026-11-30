// Run only in the Apps Script editor by the backup owner. No HTTP route.
// Each case supplies an originalId, duplicateId and documented reason.
function bqDuplicateArchive_(backupId, cases, mode) {
  if (!['preview', 'archive', 'restore'].includes(mode) || !Array.isArray(cases) || !cases.length) throw Error('Informe um plano fechado de regularização.');
  const file = DriveApp.getFileById(backupId);
  const actor = Session.getEffectiveUser().getEmail();
  if (!actor || file.getOwner()?.getEmail() !== actor || file.getSharingAccess() !== DriveApp.Access.PRIVATE ||
      file.getEditors().some(user => user.getEmail() !== actor) || file.getViewers().some(user => user.getEmail() !== actor) ||
      backupId === APP.spreadsheetId) throw Error('A cópia de segurança deve estar restrita ao responsável pela operação.');
  const copy = SpreadsheetApp.openById(backupId);
  const live = spreadsheet_();
  const tables = [[APP.officialSheet, COL.WIDTH], [APP.pendingSheet, COL.WIDTH], [APP.servicesSheet, SERVICE_HEADERS.length],
    [APP.materialsSheet, MATERIAL_HEADERS.length], [APP.historySheet, HISTORY_HEADERS.length]];
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const storage = tables.map(function (entry) {
      const current = sheet_(entry[0], live), backedUp = copy.getSheetByName(entry[0]);
      if (!backedUp || publicationJson_(current.getRange(1, 1, 1, entry[1]).getValues()) !==
          publicationJson_(backedUp.getRange(1, 1, 1, entry[1]).getValues())) throw Error('Cabeçalhos da cópia divergentes em ' + entry[0]);
      return { current, backedUp, width: entry[1] };
    });
    const ids = new Set();
    const plan = cases.map(function (item) {
      const originalId = requireUuid_(item.originalId), duplicateId = requireUuid_(item.duplicateId);
      const reason = cleanText_(item.reason, 600);
      if (ids.has(duplicateId) || !reason || originalId === duplicateId) throw Error('Plano de regularização ambíguo.');
      ids.add(duplicateId);
      const originals = storage.map(entry => publicationRowsForId_(entry.current, originalId, entry.width));
      const originalsBackup = storage.map(entry => publicationRowsForId_(entry.backedUp, originalId, entry.width));
      const candidates = storage.map(entry => publicationRowsForId_(entry.current, duplicateId, entry.width));
      const candidatesBackup = storage.map(entry => publicationRowsForId_(entry.backedUp, duplicateId, entry.width));
      const asRows = groups => groups.map(rows => rows.map(entry => entry.values));
      if (publicationJson_(asRows(originals)) !== publicationJson_(asRows(originalsBackup))) throw Error('Original diverge do backup. UUID: ' + originalId);
      if (originals[0].length !== 1 || originals[1].length || candidates[1].length !== 1 || candidatesBackup[1].length !== 1 ||
          candidates[0].length || candidates[2].length || candidates[3].length || candidatesBackup[0].length || candidatesBackup[2].length ||
          candidatesBackup[3].length) throw Error('Linhas vinculadas divergem do plano. UUID: ' + duplicateId);
      const original = originals[0][0].values, pending = candidates[1][0], previous = candidatesBackup[1][0].values;
      const saved = safeJson_(pending.values[COL.AUDIT - 1], {}).duplicateArchive;
      const archived = saved?.active === true;
      const restored = saved?.active === false && Boolean(saved.restoredAt);
      const excluded = [COL.STATUS, COL.AUDIT, COL.UPDATED_AT];
      const unaffected = row => row.filter((_, index) => !excluded.includes(index + 1));
      if (!archived && !restored && publicationJson_(pending.values) !== publicationJson_(previous)) throw Error('A cópia pendente mudou após o backup. UUID: ' + duplicateId);
      if ((archived || restored) && (saved.originalId !== originalId || saved.backupId !== backupId ||
          publicationJson_(unaffected(pending.values)) !== publicationJson_(unaffected(previous)))) throw Error('Arquivamento anterior divergente. UUID: ' + duplicateId);
      if (mode === 'restore' && !archived && !restored) throw Error('Arquivamento ausente. UUID: ' + duplicateId);
      if (mode === 'archive' && restored) throw Error('Arquivamento já revertido. Prepare um novo plano. UUID: ' + duplicateId);
      const priorEvents = candidates[4].filter(entry => !['DUPLICADA_ARQUIVADA', 'ARQUIVAMENTO_REVERTIDO'].includes(entry.values[3]));
      if (publicationJson_(priorEvents.map(entry => entry.values)) !== publicationJson_(candidatesBackup[4].map(entry => entry.values)) ||
          !priorEvents.some(entry => entry.values[3] === 'CRIADA') ||
          priorEvents.some(entry => !['CRIADA', 'DADOS_ATUALIZADOS'].includes(entry.values[3]))) throw Error('A pendência tem um ciclo operacional que exige análise. UUID: ' + duplicateId);
      const left = bqWorkFromRow_(original), right = bqWorkFromRow_(previous);
      const allKnown = entries => entries.flat().filter(bqKnownAsset_);
      const sameEquipment = allKnown(left.assets).some(id => allKnown(right.assets).includes(id));
      const oldAudit = safeJson_(previous[COL.AUDIT - 1], {});
      if (original[COL.STATUS - 1] !== STATUS.PUBLISHED || operationalStatusFromValues_(previous) !== STATUS.WAITING_SUPERVISOR ||
          !left.key || left.key !== right.key || bqDistinctScope_(left, right) || !sameEquipment ||
          teamDateKey_(original[COL.TEAM - 1], '') !== teamDateKey_(previous[COL.TEAM - 1], '') ||
          !Date.parse(original[COL.REVIEWED_AT - 1]) || Date.parse(original[COL.REVIEWED_AT - 1]) >= Date.parse(previous[COL.REGISTERED_AT - 1]) ||
          oldAudit.lastCorrectionRequest || oldAudit.lastCorrectionSubmission || oldAudit.publicationState) throw Error('Identidade ou situação final exige revisão. UUID: ' + duplicateId);
      const proof = verifyPublishedIntegrity_(originalId, { repair: false });
      if (proof.pendingCopies || proof.finalHistoryEvents !== 1) throw Error('Publicação original precisa de reconciliação. UUID: ' + originalId);
      [original, previous].forEach(function (row) {
        const audit = safeJson_(row[COL.AUDIT - 1], {});
        for (let slot = 1; slot <= 7; slot++) {
          const url = row[photoUrlColumn_(slot) - 1];
          if (!url && !normalizePhotoIndexes_(audit.expectedPhotoIndexes).includes(slot)) continue;
          if (!photoSlotConfirmed_(row, audit, slot) || !extractDriveFileId_(url) || DriveApp.getFileById(extractDriveFileId_(url)).isTrashed()) {
            throw Error('Evidência fotográfica precisa de conferência. UUID: ' + row[COL.ID - 1] + ' · foto ' + slot);
          }
        }
      });
      return { originalId, duplicateId, reason, original, pending, previous, saved, history: candidates[4], proof };
    });
    if (mode === 'preview') return plan.map(item => ({ originalId: item.originalId, duplicateId: item.duplicateId,
      previousStatus: item.previous[COL.STATUS - 1], officialTotal: item.original[COL.TOTAL - 1], pendingTotal: item.previous[COL.TOTAL - 1],
      officialFingerprint: sha256_(publicationJson_(item.original)), pendingFingerprint: sha256_(publicationJson_(item.previous)), proof: item.proof }));

    const pendingSheet = storage[1].current;
    return plan.map(function (item) {
      const current = item.pending.values, restoring = mode === 'restore';
      const nextStatus = restoring ? item.previous[COL.STATUS - 1] : BQ_DUPLICATE_ARCHIVED;
      const action = restoring ? 'ARQUIVAMENTO_REVERTIDO' : BQ_DUPLICATE_ARCHIVED;
      const priorDate = restoring ? item.saved?.restoredAt : item.saved?.at;
      const date = priorDate || nowIso_();
      if (!priorDate) {
        const updated = current.slice();
        const audit = safeJson_(current[COL.AUDIT - 1], {});
        audit.duplicateArchive = restoring ? Object.assign({}, item.saved, { active: false, restoredAt: date, restoredBy: actor })
          : { active: true, originalId: item.originalId, backupId, previousStatus: current[COL.STATUS - 1], at: date, actor, reason: item.reason };
        updated[COL.STATUS - 1] = nextStatus;
        updated[COL.AUDIT - 1] = correctionAuditJson_(audit);
        updated[COL.UPDATED_AT - 1] = date;
        const fields = updated.slice(COL.STATUS - 1, COL.UPDATED_AT);
        pendingSheet.getRange(item.pending.row, COL.STATUS, 1, fields.length).setValues([bqLiteralRow_(fields)]);
        flushSheets_();
        const confirmed = uniqueCorrectionRow_(pendingSheet, item.duplicateId);
        if (!confirmed || publicationJson_(confirmed.values) !== publicationJson_(updated)) throw Error('Arquivamento precisa de releitura. UUID: ' + item.duplicateId);
      }
      if (!item.history.some(entry => entry.values[3] === action && entry.values[7] === item.originalId)) {
        appendHistory_(correctionDataFromValues_(item.previous), actor, action,
          restoring ? BQ_DUPLICATE_ARCHIVED : item.previous[COL.STATUS - 1], nextStatus, item.reason, item.originalId);
        flushSheets_();
        if (!publicationRowsForId_(storage[4].current, item.duplicateId, storage[4].width)
          .some(entry => entry.values[3] === action && entry.values[7] === item.originalId)) throw Error('Histórico da regularização precisa de confirmação. UUID: ' + item.duplicateId);
      }
      return { originalId: item.originalId, duplicateId: item.duplicateId, status: nextStatus, officialTotal: item.original[COL.TOTAL - 1], at: date };
    });
  } finally { lock.releaseLock(); }
}
