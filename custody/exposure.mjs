import { authorize, buildingOf } from '../model/policy.mjs';
import { compare, id, number, object, own } from '../model/value.mjs';
import { blocks, openHolds } from './holds.mjs';
import { versionOf } from './versions.mjs';
import { requestStatus } from '../release/workflow.mjs';

function intersect(hold, version, packet) {
  return version.records.filter((doc) => packet.records.includes(doc.id) && blocks(hold, doc)).map((doc) => doc.id);
}

export function exposure(state, actor, input, at) {
  object(input, ['building'], ['after', 'limit']);
  const building = buildingOf(state.policy, input.building);
  authorize(state.policy, actor, 'audit', building.id);
  const limit = number(input.limit ?? 40, 1, 100, '条数');
  const after = input.after === undefined ? '' : id(input.after, '游标');
  const holds = openHolds(state, building.id);
  const totals = { issued: 0, delivered: 0, stale: 0, affectedByHold: 0 };
  const summary = new Map();
  const rows = [];
  for (const request of Object.values(state.requests)) {
    if (request.building !== building.id || !request.export) continue;
    totals.issued += 1;
    const receipt = own(state.transfers, request.id);
    if (receipt) totals.delivered += 1;
    const status = requestStatus(state, request, at);
    if (status !== 'exported') totals.stale += 1;
    const version = versionOf(state, request.version);
    const intersects = [];
    for (const hold of holds) {
      const records = intersect(hold, version, request.export);
      if (!records.length) continue;
      intersects.push({ hold: hold.id, records: records.length });
      const counts = summary.get(hold.id) ?? { issued: 0, delivered: 0 };
      counts.issued += 1;
      if (receipt) counts.delivered += 1;
      summary.set(hold.id, counts);
    }
    if (intersects.length) totals.affectedByHold += 1;
    if (request.id > after) rows.push({
      id: request.id, purpose: request.purpose, version: request.version, status,
      packet: request.export.packetId, delivered: Boolean(receipt), holds: intersects,
    });
  }
  rows.sort((a, b) => compare(a.id, b.id));
  return { building: building.id, totals, items: rows.slice(0, limit),
    holds: [...summary.entries()].sort(([a], [b]) => compare(a, b)).map(([hold, counts]) => ({ hold, ...counts })),
    next: rows.length > limit ? rows[limit - 1].id : null };
}
