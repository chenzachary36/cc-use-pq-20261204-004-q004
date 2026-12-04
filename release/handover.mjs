import { authorize, buildingOf, purposes } from '../model/policy.mjs';
import { compare, digest, id, need, number, object, own, select, text, timestamp } from '../model/value.mjs';
import { requestOf, requestStatus } from './workflow.mjs';

function receiptRecord(request, found) {
  return {
    id: request.id, building: request.building, unit: request.unit,
    purpose: request.purpose, version: request.version,
    packetId: request.export.packetId, issuedAt: request.export.recordedAt,
    confirmedAt: found?.confirmedAt ?? null, predecessor: found?.previous ?? null,
    recipient: found?.recipient ?? null,
  };
}

function receiptStatus(current, transfer) {
  if (transfer && current !== 'exported') return 'confirmed_historical';
  if (transfer) return 'confirmed';
  return current === 'exported' ? 'awaiting_receipt' : 'no_current_authority';
}

export function recordDelivery(state, actor, input, context) {
  object(input, ['type', 'request', 'packet', 'recipient', 'received', 'reference', 'note']);
  const request = requestOf(state, input.request);
  authorize(state.policy, actor, 'custody', request.building);
  need(actor !== request.by && actor !== request.review?.by,
    'delivery_independence', '交接须由申请和审批以外的保管人办理');
  const current = requestStatus(state, request, context.time);
  need(current === 'exported' && request.export.packetId === digest(input.packet),
    'delivery_packet', '只能交接现行且已经出包的文件');
  const recipient = id(input.recipient, '接收方代号');
  need(recipient !== actor, 'delivery_recipient', '接收方须独立于保管人');
  const observed = timestamp(input.received);
  need(observed >= request.export.recordedAt && observed <= context.time,
    'delivery_time', '接收时刻须在出包和本次登记之间');
  const evidence = id(input.reference, '交接凭号');
  const old = own(state.transfers, request.id);
  need(!old, 'delivery_exists', '出包单已有交接证明');
  const scope = request.building + '/' + evidence;
  need(!own(state.transferRefs, scope), 'delivery_reference', '同楼栋交接凭号已使用');
  let previous = null;
  for (const other of Object.values(state.transfers)) {
    const parent = requestOf(state, other.request);
    const sameScope = parent.building === request.building && parent.unit === request.unit &&
      parent.purpose === request.purpose && other.recipient === recipient;
    if (sameScope && (!previous || other.position > previous.position)) previous = other;
  }
  const transfer = {
    request: request.id, recipient, observed, confirmedAt: context.time, position: context.position,
    reference: evidence, note: text(input.note, '现场交接备注'),
    actor, previous: previous?.request ?? null,
  };
  state.transfers[request.id] = transfer;
  state.transferRefs[scope] = request.id;
  return { id: request.id, status: 'confirmed', recipient, packetId: request.export.packetId,
    previous: transfer.previous };
}

export function handover(state, actor, input, time) {
  object(input, ['request']);
  const request = requestOf(state, input.request);
  authorize(state.policy, actor, 'audit', request.building);
  need(request.export, 'delivery_not_issued', '尚未实际出包');
  const transfer = own(state.transfers, request.id);
  const grant = requestStatus(state, request, time);
  return { ...receiptRecord(request, transfer), grant, status: receiptStatus(grant, transfer),
    evidence: transfer ?? null };
}

export function deliveryList(state, actor, input, time) {
  object(input, ['building'], ['unit', 'purpose', 'after', 'limit']);
  const building = buildingOf(state.policy, input.building);
  authorize(state.policy, actor, 'audit', building.id);
  const after = input.after === undefined ? '' : id(input.after, '游标');
  const max = number(input.limit ?? 30, 1, 100, '条数');
  const purpose = input.purpose === undefined ? null : select(input.purpose, purposes, '用途');
  const unit = input.unit === undefined ? null : id(input.unit, '单元');
  const rows = [];
  const totals = { confirmed: 0, confirmed_historical: 0, awaiting_receipt: 0, no_current_authority: 0 };
  for (const request of Object.values(state.requests)) {
    if (!request.export || request.building !== building.id ||
      (purpose && request.purpose !== purpose) || (unit && request.unit !== unit)) continue;
    const grant = requestStatus(state, request, time);
    const transfer = own(state.transfers, request.id);
    const status = receiptStatus(grant, transfer);
    totals[status] += 1;
    if (request.id > after) rows.push({ ...receiptRecord(request, transfer), status, grant });
  }
  rows.sort((a, b) => compare(a.id, b.id));
  return { building: building.id, totals, items: rows.slice(0, max),
    next: rows.length > max ? rows[max - 1].id : null };
}
