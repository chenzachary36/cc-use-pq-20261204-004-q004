import { eligible, buildingOf, authorize, purposes } from '../model/policy.mjs';
import { compare, fingerprint, id, need, number, object } from '../model/value.mjs';
import { openHolds, blocks } from './holds.mjs';
import { current, detail, versionOf } from './versions.mjs';
import { selection } from '../release/selection.mjs';
import { requestStatus } from '../release/workflow.mjs';

function relevant(request, version, doc) {
  return doc.building === version.building && eligible(doc, request.unit, request.purpose);
}

function intent(state, request, candidate, time) {
  const status = requestStatus(state, request, time);
  const old = current(state, request.building);
  const before = old.records.filter((doc) => relevant(request, old, doc));
  if (request.unit && !candidate.units.includes(request.unit)) {
    return { id: request.id, purpose: request.purpose, status, outcome: 'unit_removed',
      before: before.length, after: 0, changes: before.length };
  }
  const after = candidate.records.filter((doc) => relevant(request, candidate, doc));
  const looked = new Map(before.map((doc) => [doc.id, fingerprint(doc)]));
  const changed = after.filter((doc) => looked.get(doc.id) !== fingerprint(doc)).length;
  const newIds = new Set(after.map((doc) => doc.id));
  const removed = before.filter((doc) => !newIds.has(doc.id)).length;
  const visible = selection(state, candidate, request.purpose, request.unit);
  const outcome = !visible.entries.length || (!request.allowPartial && visible.blocked.length) ?
    'awaiting_clearance' : changed + removed ? 'scope_changed' : 'new_revision';
  return { id: request.id, purpose: request.purpose, status, outcome,
    before: before.length, after: after.length, changes: changed + removed };
}

export function revisionImpact(state, actor, query, time) {
  object(query, ['version'], ['limit', 'after']);
  const candidate = versionOf(state, query.version);
  authorize(state.policy, actor, 'review', candidate.building);
  const active = current(state, candidate.building);
  need(!candidate.review && candidate.parent === (active?.id ?? null),
    'preview_changed', '请选择仍可复核且基于现行版本的送审稿');
  const holds = openHolds(state, candidate.building);
  const approvals = Object.values(state.requests)
    .filter((record) => record.version === active?.id && record.building === candidate.building &&
      ['requested', 'approved', 'exported'].includes(requestStatus(state, record, time)))
    .sort((left, right) => compare(left.id, right.id));
  const selected = approvals.map((record) => intent(state, record, candidate, time));
  const limit = number(query.limit ?? 40, 1, 100, '页长');
  const after = query.after === undefined ? '' : id(query.after);
  const remaining = selected.filter((record) => record.id > after);
  const items = remaining.slice(0, limit);
  return {
    candidate: detail(state, candidate),
    holds: holds.map((hold) => ({ id: hold.id, before: active?.records.filter((doc) => blocks(hold, doc)).length ?? 0,
      after: candidate.records.filter((doc) => blocks(hold, doc)).length })),
    invalidated: selected.length, items, next: remaining.length > limit ? items.at(-1).id : null,
  };
}

function availableForUnit(state, version, unit) {
  const scoped = {};
  for (const purpose of purposes) {
    const target = purpose === 'public-notice' ? null : unit;
    const contents = selection(state, version, purpose, target);
    scoped[purpose] = { visible: contents.entries.length, held: contents.blocked.length,
      status: contents.entries.length === 0 ? 'no_matching_material' :
        contents.blocked.length ? 'partial' : 'available' };
  }
  return scoped;
}

export function unitCoverage(state, actor, query) {
  object(query, ['building'], ['after', 'limit']);
  const building = buildingOf(state.policy, query.building);
  authorize(state.policy, actor, 'audit', building.id);
  const version = current(state, building.id);
  const after = query.after === undefined ? '' : id(query.after);
  const limit = number(query.limit ?? 40, 1, 100, '页长');
  if (!version) return { building: building.id, version: null, items: [], next: null };
  const eligible = version.units.filter((unit) => unit > after);
  const items = eligible.slice(0, limit).map((unit) => ({ id: unit, purposes: availableForUnit(state, version, unit) }));
  return { building: building.id, version: version.id, items,
    next: eligible.length > limit ? items.at(-1).id : null };
}
