import { current } from '../custody/versions.mjs';
import { authorize, purposes } from '../model/policy.mjs';
import { array, compare, digest, fingerprint, id, need, object, select, text } from '../model/value.mjs';
import { packetFor, selection } from './selection.mjs';
import { requestOf, requestStatus } from './workflow.mjs';

import { checkSharedFields, recordTypes, summaryTitle } from '../model/fields.mjs';

function packetRecord(value, purpose, scope) {
  const common = ['id', 'type', 'title', 'content'];
  object(value, purpose === 'public-notice' ? common : [...common, 'unit']);
  id(value.id, '材料');
  select(value.type, recordTypes, '材料类型');
  text(value.title, '标题', 160);
  checkSharedFields(value.type, purpose, value.content);
  if (purpose === 'public-notice') {
    need(value.type === 'summary' && value.title === summaryTitle(value.content.code),
      'packet_scope', '公告只能包含公开摘要字段');
  }
  if (purpose === 'repair-planning') {
    need(value.type !== 'owner-contact', 'packet_scope', '修缮资料不应含联系人材料');
  }
  if (purpose === 'owner-inspection') {
    need(!['repair-detail', 'structural-detail'].includes(value.type), 'packet_scope', '查验资料不应含内部技术材料');
  }
  if (purpose !== 'public-notice' && value.unit !== null) {
    need(id(value.unit, '单元') === scope, 'packet_scope', '文件含其他单元材料');
  }
  return value;
}

export function checkPacket(raw) {
  object(raw, ['schema', 'request', 'building', 'unit', 'purpose', 'version', 'records', 'digest']);
  need(raw.schema === 1, 'packet_format', '未知移交包版本');
  id(raw.request, '出包单');
  id(raw.building, '楼栋');
  id(raw.version, '资料版本');
  const purpose = select(raw.purpose, purposes, '用途');
  const scope = raw.unit === null ? null : id(raw.unit, '单元');
  need(purpose === 'public-notice' ? scope === null : scope !== null, 'packet_scope', '用途和范围不符');
  const records = array(raw.records, 1, 80, '材料', (record) => packetRecord(record, purpose, scope),
    (record) => record.id);
  need(records.every((record, offset) => offset === 0 || compare(records[offset - 1].id, record.id) < 0),
    'packet_order', '材料顺序不规范');
  const { digest: expected, ...body } = raw;
  need(digest(expected) === fingerprint(body), 'packet_digest', '移交包内容摘要不一致');
  return {
    request: raw.request, building: raw.building, unit: scope, purpose,
    version: raw.version, packetId: expected, items: records.length,
  };
}

export function comparePacket(state, actor, raw, time) {
  const packet = checkPacket(raw);
  const request = requestOf(state, packet.request);
  const requester = request.by === actor;
  authorize(state.policy, actor, requester ? 'request' : 'audit',
    request.building, requester ? request.purpose : null);
  need(packet.building === request.building && packet.purpose === request.purpose &&
    packet.unit === request.unit && packet.version === request.version,
  'packet_request', '移交包所标范围不对应正式出包申请');
  need(request.export && request.export.packetId === packet.packetId &&
    request.export.count === packet.items, 'packet_not_issued', '台账中没有该正式出包证明');
  const grant = requestStatus(state, request, time);
  if (grant === 'exported') {
    const version = current(state, request.building);
    const expected = packetFor(request, selection(state, version, request.purpose, request.unit));
    need(expected.digest === packet.packetId, 'packet_integrity', '正式出包与当前资料不一致');
  }
  return { ...packet, issued: true, issuedAt: request.export.recordedAt, grant,
    current: grant === 'exported' };
}
