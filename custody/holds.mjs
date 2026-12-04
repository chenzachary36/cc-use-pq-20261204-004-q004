import { authorize } from '../model/policy.mjs';
import { array, digest, id, need, object, own, text } from '../model/value.mjs';
import { inspectionOf, usableInspection } from './evidence.mjs';
import { current, versionOf } from './versions.mjs';

export function openHolds(state, building) {
  return Object.values(state.holds).filter((hold) => hold.building === building && !hold.closed);
}

export function blocks(hold, item) {
  return hold.global || hold.targets.includes(item.id) || (item.unit !== null && hold.units.includes(item.unit));
}

export function quarantine(state, actor, raw, context) {
  object(raw, ['type', 'version', 'reason', 'records', 'units', 'global']);
  const version = versionOf(state, raw.version);
  authorize(state.policy, actor, 'custody', version.building);
  need(version.id === state.active[version.building], 'hold_version', '只能对现行版本办理隔离');
  need(typeof raw.global === 'boolean', 'hold_scope', '应明确是否隔离全楼');
  const targets = array(raw.records, 0, 80, '资料', id, (value) => value).sort();
  const units = array(raw.units, 0, 100, '单元', id, (value) => value).sort();
  need(raw.global ? !targets.length && !units.length : targets.length + units.length > 0,
    'hold_scope', '整楼范围与指定资料范围不可混写');
  need(targets.every((target) => version.records.some(({ id }) => target === id)) &&
    units.every((unit) => version.units.includes(unit)), 'hold_target', '隔离范围未命中现行版本');
  const record = {
    id: context.request, version: version.id, start: context.time,
    building: version.building, by: actor, reason: text(raw.reason, '隔离原因'),
    targets, units, global: raw.global, proof: null, closed: null,
  };
  state.holds[record.id] = record;
  return { id: record.id, version: record.version, state: 'held', impact: version.records.filter((item) => blocks(record, item)).length };
}

function openHold(state, code) {
  const record = own(state.holds, id(code, '隔离单'));
  need(record && !record.closed, 'no_hold', '隔离单不存在或已办结');
  return record;
}

export function attest(state, actor, raw, context) {
  object(raw, ['type', 'hold', 'version', 'digest', 'inspection', 'note']);
  const hold = openHold(state, raw.hold);
  authorize(state.policy, actor, 'review', hold.building);
  need(actor !== hold.by, 'independence', '隔离复核需独立人员');
  const version = versionOf(state, raw.version);
  need(version.id !== hold.version && version.building === hold.building && current(state, hold.building).id === version.id &&
    version.digest === digest(raw.digest) && version.review?.time >= hold.start,
  'recovery_version', '恢复依据须为隔离后接受的现行版本');
  const check = inspectionOf(state, raw.inspection);
  const wanted = version.records.filter((doc) => blocks(hold, doc)).map((doc) => doc.id);
  need(usableInspection(state, check, version, wanted, hold.start),
  'recovery_scope', '复查未核完隔离范围或仍有差异');
  hold.proof = { by: actor, time: context.time, version: version.id, digest: version.digest,
    records: wanted, inspection: check.id, note: text(raw.note, '恢复依据') };
  return { hold: hold.id, version: version.id, state: 'verified', count: wanted.length };
}

export function releaseHold(state, actor, raw, context) {
  object(raw, ['type', 'hold', 'note']);
  const hold = openHold(state, raw.hold);
  authorize(state.policy, actor, 'custody', hold.building);
  const version = current(state, hold.building);
  need(hold.proof && hold.proof.version === version.id && hold.proof.digest === version.digest &&
    hold.proof.by !== actor &&
    usableInspection(state, inspectionOf(state, hold.proof.inspection), version, hold.proof.records, hold.start),
  'recovery_proof', '须由独立人员复核仍现行的完整范围');
  hold.closed = { by: actor, time: context.time, note: text(raw.note, '关闭原因') };
  return { hold: hold.id, state: 'released', proof: hold.proof.version };
}
