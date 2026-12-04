import { current } from '../custody/versions.mjs';
import { authorize, buildingOf, purposes } from '../model/policy.mjs';
import { digest, flag, hour, id, need, object, own, select, text, timestamp } from '../model/value.mjs';
import { packetFor, selection } from './selection.mjs';

export function requestOf(state, code) {
  const request = own(state.requests, id(code, '出包单'));
  need(request, 'request_missing', '找不到出包单');
  return request;
}

export function requestExport(state, actor, raw, context) {
  object(raw, ['type', 'building', 'purpose', 'unit', 'allowPartial', 'expires', 'note']);
  const building = buildingOf(state.policy, raw.building);
  const purpose = select(raw.purpose, purposes, '用途');
  authorize(state.policy, actor, 'request', building.id, purpose);
  const unit = raw.unit === null ? null : id(raw.unit, '单元');
  need(purpose === 'public-notice' ? unit === null : unit !== null,
    'unit_scope', '公告按楼栋，其他用途须确切指定单元');
  const version = current(state, building.id);
  need(version && (!unit || version.units.includes(unit)), 'unavailable_unit', '没有该单元的现行资料');
  const allowPartial = flag(raw.allowPartial, '部分资料规则');
  const expires = timestamp(raw.expires);
  need(expires > context.time && expires <= context.time + 72 * hour, 'request_expiry', '授权单上限为 72 小时');
  const contents = selection(state, version, purpose, unit);
  need(contents.entries.length && (allowPartial || !contents.blocked.length),
    'selection_blocked', '没有完整的可移交资料，或所需范围仍在隔离');
  const request = {
    id: context.request, building: building.id, unit, purpose, allowPartial, expires,
    note: text(raw.note, '用途说明'), version: version.id, openedAt: context.time,
    by: actor, selection: contents.digest, review: null, export: null, cancellation: null,
  };
  state.requests[request.id] = request;
  return { id: request.id, version: version.id, selection: contents.digest, items: contents.entries.length,
    withheld: contents.blocked.length, state: 'requested' };
}

function currentSelection(state, request) {
  const version = current(state, request.building);
  if (!version || version.id !== request.version) return null;
  return selection(state, version, request.purpose, request.unit);
}

export function requestStatus(state, request, time) {
  if (request.cancellation) return 'cancelled';
  if (request.expires <= time) return 'expired';
  if (request.review?.decision === 'reject') return 'rejected';
  const selected = currentSelection(state, request);
  if (!selected || selected.digest !== request.selection) return 'stale';
  return request.export ? 'exported' : request.review ? 'approved' : 'requested';
}

export function approveExport(state, actor, raw, context) {
  object(raw, ['type', 'request', 'selection', 'decision', 'note']);
  const request = requestOf(state, raw.request);
  authorize(state.policy, actor, 'approve', request.building, request.purpose);
  need(actor !== request.by, 'independence', '出包需独立审批');
  need(requestStatus(state, request, context.time) === 'requested', 'request_not_current', '出包单已审或范围失效');
  need(digest(raw.selection) === request.selection, 'selection_digest', '批准范围与申请不符');
  const decision = select(raw.decision, ['accept', 'reject'], '审批决定');
  request.review = { by: actor, time: context.time, decision, note: text(raw.note, '审批依据') };
  return { id: request.id, state: decision === 'accept' ? 'approved' : 'rejected' };
}

export function issue(state, actor, raw, context) {
  object(raw, ['type', 'request']);
  const request = requestOf(state, raw.request);
  authorize(state.policy, actor, 'request', request.building, request.purpose);
  need(actor === request.by, 'request_owner', '仅申请人可以出包');
  const status = requestStatus(state, request, context.time);
  need(status === 'approved' || status === 'exported', 'request_not_current', '未批准或范围已失效');
  if (request.export) return { id: request.id, state: status, ...request.export };
  const contents = currentSelection(state, request);
  const packet = packetFor(request, contents);
  request.export = { recordedAt: context.time, packetId: packet.digest,
    count: packet.records.length, records: packet.records.map(({ id }) => id), omitted: contents.blocked.length };
  return { id: request.id, state: 'exported', ...request.export };
}

export function cancelExport(state, actor, raw, context) {
  object(raw, ['type', 'request', 'note']);
  const request = requestOf(state, raw.request);
  authorize(state.policy, actor, 'custody', request.building);
  need(!request.cancellation, 'already_cancelled', '出包单已撤销');
  request.cancellation = { by: actor, time: context.time, note: text(raw.note, '撤回原因') };
  return { id: request.id, state: 'cancelled', hadExport: Boolean(request.export) };
}

export function download(state, actor, request, time) {
  authorize(state.policy, actor, 'request', request.building, request.purpose);
  need(actor === request.by && requestStatus(state, request, time) === 'exported',
    'packet_withheld', '当前不能取得该出包单文件');
  const packet = packetFor(request, currentSelection(state, request));
  need(packet.digest === request.export.packetId, 'packet_integrity', '无法还原已出包范围');
  return packet;
}
