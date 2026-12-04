import { authorize, buildingOf } from '../model/policy.mjs';
import { array, compare, digest, fingerprint, id, need, number, object, own, text } from '../model/value.mjs';
import { blocks, openHolds } from './holds.mjs';
import { current, versionOf } from './versions.mjs';

function classifyFinding(value) {
  return value === undefined ? 'no_result' : value;
}

function verifyRecord(version, raw) {
  object(raw, ['record', 'reading']);
  const record = id(raw.record, '材料');
  need(version.records.some((doc) => doc.id === record), 'check_record', '复核结果不属于目标版本');
  return { record, reading: digest(raw.reading) };
}

export function inspect(state, actor, input, context) {
  object(input, ['type', 'version', 'digest', 'method', 'items']);
  const version = versionOf(state, input.version);
  authorize(state.policy, actor, 'review', version.building);
  need(version.submittedBy !== actor && version.review?.decision === 'accept' &&
    current(state, version.building).id === version.id && version.digest === digest(input.digest),
  'inspection_version', '复查应由独立人员对现行且已接受的版本执行');
  const readings = array(input.items, 1, 80, '材料复查', (raw) => verifyRecord(version, raw), (row) => row.record)
    .sort((a, b) => compare(a.record, b.record));
  const looked = new Map(version.records.map((doc) => [doc.id, fingerprint(doc)]));
  const matched = [];
  const different = [];
  for (const item of readings) {
    const target = item.reading === looked.get(item.record) ? matched : different;
    target.push(item.record);
  }
  const check = { id: context.request, building: version.building, version: version.id,
    at: context.time, position: context.position, actor, method: text(input.method, '复核方式'), items: readings, matched, different };
  state.inspections[check.id] = check;
  return { id: check.id, version: check.version, matches: matched.length, differs: different.length };
}

export function inspectionOf(state, code) {
  const check = own(state.inspections, id(code, '复查编号'));
  need(check, 'inspection_missing', '尚无此现场复查');
  return check;
}

export function inspectionReport(state, actor, query) {
  object(query, ['inspection']);
  const check = inspectionOf(state, query.inspection);
  authorize(state.policy, actor, 'audit', check.building);
  const version = versionOf(state, check.version);
  const holds = openHolds(state, version.building);
  return {
    ...check, current: current(state, check.building).id === check.version,
    intersection: holds.map((hold) => {
      const scope = version.records.filter((doc) => blocks(hold, doc)).map((doc) => doc.id);
      return {
        hold: hold.id, covered: scope.filter((record) => check.matched.includes(record)),
        uncovered: scope.filter((record) => !check.matched.includes(record)),
      };
    }),
  };
}

export function reviewCoverage(state, actor, query) {
  object(query, ['building'], ['limit', 'after']);
  const building = buildingOf(state.policy, query.building);
  authorize(state.policy, actor, 'audit', building.id);
  const after = query.after === undefined ? '' : id(query.after, '游标');
  const limit = number(query.limit ?? 40, 1, 80, '条数');
  const version = current(state, building.id);
  if (!version) return { building: building.id, version: null, items: [], next: null };
  const latest = new Map();
  const recent = Object.values(state.inspections).filter((row) => row.version === version.id)
    .sort((a, b) => a.at - b.at || a.position - b.position);
  for (const check of recent) {
    for (const id of check.matched) latest.set(id, { status: 'confirmed', check: check.id });
    for (const id of check.different) latest.set(id, { status: 'different', check: check.id });
  }
  const selected = version.records.filter((doc) => doc.id > after);
  const holds = openHolds(state, building.id);
  const items = selected.slice(0, limit).map((doc) => {
    const latestResult = latest.get(doc.id);
    return {
      id: doc.id, underHold: holds.some((hold) => blocks(hold, doc)),
      status: classifyFinding(latestResult?.status), inspection: latestResult?.check ?? null,
    };
  });
  return { building: building.id, version: version.id, items,
    next: selected.length > limit ? items.at(-1).id : null };
}

export function localInspection(measured, operation) {
  object(operation, ['version', 'digest', 'method']);
  return {
    ...operation, type: 'inspect',
    items: measured.records.map((doc) => ({
      record: doc.id, reading: fingerprint(doc),
    })),
  };
}

export function usableInspection(state, check, version, required, since) {
  if (check.version !== version.id || check.at < since || check.different.length) return false;
  if (!required.every((record) => check.matched.includes(record))) return false;
  const aliases = new Set(required);
  return !Object.values(state.inspections).some((later) =>
    later.version === check.version && later.position > check.position &&
    later.different.some((record) => aliases.has(record)));
}

export function compareRevisions(state, actor, query) {
  object(query, ['earlier', 'later'], ['after', 'limit']);
  const earlier = versionOf(state, query.earlier);
  const later = versionOf(state, query.later);
  need(earlier.building === later.building && earlier.revision < later.revision,
    'revision_comparison', '请选择同楼栋的递增版本');
  authorize(state.policy, actor, 'audit', later.building);
  const after = query.after === undefined ? '' : id(query.after, '游标');
  const limit = number(query.limit ?? 30, 1, 100, '条数');
  const left = new Map(earlier.records.map((doc) => [doc.id, doc]));
  const right = new Map(later.records.map((doc) => [doc.id, doc]));
  const selected = [...new Set([...left.keys(), ...right.keys()])].sort(compare);
  const changes = [];
  for (const id of selected) {
    const before = left.get(id);
    const after = right.get(id);
    if (before && after && fingerprint(before) === fingerprint(after)) continue;
    changes.push({
      id, status: !before ? 'added' : !after ? 'removed' : 'changed',
      from: before ? { access: before.access, type: before.type, unit: before.unit } : null,
      to: after ? { access: after.access, type: after.type, unit: after.unit } : null,
    });
  }
  const remaining = changes.filter((row) => row.id > after);
  return { building: later.building, earlier: earlier.id, later: later.id,
    total: changes.length, items: remaining.slice(0, limit),
    next: remaining.length > limit ? remaining[limit - 1].id : null };
}
