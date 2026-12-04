import { authorize, buildingOf } from '../model/policy.mjs';
import { compare, id, need, number, object, own, timestamp } from '../model/value.mjs';
import { current, detail, versionOf } from './versions.mjs';
import { deliveryList, handover } from '../release/handover.mjs';
import { exposure } from './exposure.mjs';
import { compareRevisions, inspectionReport, reviewCoverage } from './evidence.mjs';
import { revisionImpact, unitCoverage } from './impact.mjs';
import { openHolds } from './holds.mjs';
import { requestOf, requestStatus } from '../release/workflow.mjs';
import {
  emergencyCredentialView, emergenciesView, emergencyView,
} from '../release/emergency.mjs';

function page(records, input) {
  const after = input.after === undefined ? '' : id(input.after, '游标');
  const limit = number(input.limit ?? 40, 1, 100, '条数');
  const matching = records.filter((entry) => entry.id > after).sort((a, b) => compare(a.id, b.id));
  const items = matching.slice(0, limit);
  return { items, next: matching.length > limit ? items.at(-1).id : null };
}

function archive(state, actor, input) {
  object(input, ['building'], ['limit', 'after']);
  const building = buildingOf(state.policy, input.building);
  authorize(state.policy, actor, 'audit', building.id);
  const records = Object.values(state.versions).filter((item) => item.building === building.id);
  const versions = records.map((item) => detail(state, item));
  return { building: building.id, active: current(state, building.id)?.id ?? null, total: records.length,
    ...page(versions, input) };
}

function singleVersion(state, actor, input) {
  object(input, ['version']);
  const version = versionOf(state, input.version);
  authorize(state.policy, actor, 'audit', version.building);
  return detail(state, version);
}

function holds(state, actor, input) {
  object(input, ['building'], ['limit', 'after', 'active']);
  const building = buildingOf(state.policy, input.building);
  authorize(state.policy, actor, 'audit', building.id);
  if (input.active !== undefined) need(typeof input.active === 'boolean', 'flag', 'active 须为布尔值');
  const items = input.active ? openHolds(state, building.id) :
    Object.values(state.holds).filter((item) => item.building === building.id);
  return { building: building.id, total: items.length, ...page(items, input) };
}

function request(state, actor, input, at) {
  object(input, ['request']);
  const entry = requestOf(state, input.request);
  if (actor === entry.by) authorize(state.policy, actor, 'request', entry.building, entry.purpose);
  else authorize(state.policy, actor, 'audit', entry.building);
  return { ...entry, status: requestStatus(state, entry, at) };
}

function requests(state, actor, input, at) {
  object(input, ['building'], ['after', 'limit']);
  const building = buildingOf(state.policy, input.building);
  authorize(state.policy, actor, 'audit', building.id);
  const items = Object.values(state.requests).filter((entry) => entry.building === building.id)
    .map((entry) => ({ id: entry.id, version: entry.version, purpose: entry.purpose,
      status: requestStatus(state, entry, at), issued: Boolean(entry.export) }));
  const counts = {};
  for (const { status } of items) counts[status] = (counts[status] ?? 0) + 1;
  return { building: building.id, counts, ...page(items, input) };
}

export function view(state, actor, at, query) {
  need(state, 'initialize_first', '尚未初始化');
  object(query, ['view', 'input']);
  const time = timestamp(at);
  need(time >= state.time, 'view_time', '早期视图须使用历史位置');
  const views = { archive, version: singleVersion, holds, request, requests,
    'revision-impact': revisionImpact, 'unit-coverage': unitCoverage,
    'inspection-report': inspectionReport, 'review-coverage': reviewCoverage,
    handover, 'delivery-list': deliveryList, exposure, 'compare-revisions': compareRevisions,
    emergency: emergencyView, emergencies: emergenciesView, 'emergency-credential': emergencyCredentialView,
  };
  const invoke = own(views, query.view);
  need(invoke, 'view', '未知查询类型');
  return invoke(state, actor, query.input, time);
}
