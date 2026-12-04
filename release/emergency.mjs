import { authorize, buildingOf } from '../model/policy.mjs';
import { resultCodes, structures } from '../model/fields.mjs';
import {
  array, canonical, compare, digest, fingerprint, flag, hour, id, iso, need,
  number, object, own, select, text, timestamp,
} from '../model/value.mjs';

// 应急告知只承载合成的公共信息：字段、区域均为固定词表，内容不来自被隔离档案。
export const emergencyFields = ['area', 'closed', 'check', 'message'];
export const emergencyAreas = structures;
export const emergencyChecks = resultCodes;
export const emergencyWindowMax = 2 * hour;
const maxBulletin = 8;

function bulletinEntry(raw) {
  object(raw, ['area', 'closed', 'check'], ['message']);
  return {
    area: select(raw.area, emergencyAreas, '覆盖区域'),
    closed: flag(raw.closed, '封闭状态'),
    check: select(raw.check, emergencyChecks, '核查状态'),
    message: raw.message === undefined ? null : text(raw.message, '公共指引', 240),
  };
}

function fieldSelection(raw) {
  const requested = array(raw, 1, emergencyFields.length, '公共字段',
    (value) => select(value, emergencyFields, '公共字段'), (value) => value);
  need(requested.includes('area'), 'field_scope', '应急告知字段必须包含区域代号');
  return emergencyFields.filter((field) => requested.includes(field));
}

function areaSelection(raw, bulletin) {
  const requested = array(raw, 1, emergencyAreas.length, '覆盖区域',
    (value) => select(value, emergencyAreas, '覆盖区域'), (value) => value);
  const known = new Set(bulletin.map((entry) => entry.area));
  need(requested.every((area) => known.has(area)), 'area_scope', '覆盖区域不在事件合成信息中');
  return emergencyAreas.filter((area) => requested.includes(area));
}

function windowEnd(raw, time) {
  const end = timestamp(raw);
  need(end > time, 'window_order', '使用窗口结束时刻须晚于办理时刻');
  need(end <= time + emergencyWindowMax, 'window_limit', '应急告知使用窗口不得超过两小时');
  return end;
}

export function projectNotice(bulletin, fields, areas) {
  return areas.map((area) => {
    const entry = bulletin.find((item) => item.area === area);
    need(entry, 'area_scope', '覆盖区域缺少合成公共信息');
    return Object.fromEntries(fields.map((field) => [field, entry[field]]));
  });
}

function scopeFingerprint(event, fields, areas, records) {
  return fingerprint({ event, fields, areas, records });
}

// 告知包是凭据冻结的合成公共信息，摘要只由冻结范围决定，与后续隔离、缩范围无关。
export function emergencyPacketFor(cred) {
  const body = {
    schema: 1, kind: 'emergency-notice', event: cred.event, credential: cred.id,
    building: cred.building, fields: cred.fields, areas: cred.areas,
    expires: iso(cred.expires), records: cred.notice,
  };
  return { ...body, digest: fingerprint(body) };
}

export function eventOf(state, code) {
  const event = own(state.emergencies, id(code, '应急事件'));
  need(event, 'emergency_missing', '找不到应急事件');
  return event;
}

export function credentialOf(state, code) {
  const cred = own(state.emergencyCredentials, id(code, '应急凭据'));
  need(cred, 'credential_missing', '找不到应急凭据');
  return cred;
}

// issued：已核准待领用；claimed：值班人已领取，交付范围永久冻结；stopped：未领用即停止。
export function credentialAvailability(cred, event, time) {
  if (cred.status === 'stopped') return 'stopped';
  if (cred.status === 'issued') {
    if (cred.expires <= time) return 'expired';
    if (cred.supersededBy || event.activeCredential !== cred.id) return 'superseded';
    return 'claimable';
  }
  if (cred.supersededBy || event.activeCredential !== cred.id || cred.expires <= time) {
    return 'historical';
  }
  return 'usable';
}

// 应急查阅面向本楼栋的审计、保管、审批与值班职责；普通请求人不在其列。
export function authorizeEmergencyRead(policy, actor, building) {
  const person = own(policy.staff, id(actor, '人员'));
  const allowed = person && person.buildings.includes(building) &&
    person.roles.some((role) => ['audit', 'custody', 'approve', 'emergency'].includes(role));
  need(allowed, 'out_of_scope', '经办人员无应急告知查阅范围');
  return person;
}

function mintCredential(state, event, scope, approval) {
  const cred = {
    id: approval.request, event: event.id, building: event.building,
    fields: scope.fields, areas: scope.areas, expires: scope.expires, notice: scope.notice,
    scopeDigest: scope.scopeDigest, packetId: null, status: 'issued',
    approvedBy: approval.by, approvedAt: approval.at, approvalNote: approval.note,
    approvalRequest: approval.request,
    claimedBy: null, claimedAt: null, claimRequest: null, claimNote: null,
    stop: null, supersededBy: null,
  };
  cred.packetId = emergencyPacketFor(cred).digest;
  state.emergencyCredentials[cred.id] = cred;
  return cred;
}

export function registerEmergency(state, actor, raw, context) {
  object(raw, ['type', 'building', 'title', 'basis', 'bulletin', 'fields', 'areas', 'expires', 'note']);
  const building = buildingOf(state.policy, raw.building);
  authorize(state.policy, actor, 'custody', building.id);
  const title = text(raw.title, '事件标题', 120);
  const basis = text(raw.basis, '现场依据', 240);
  const note = text(raw.note, '登记说明', 360);
  const bulletin = array(raw.bulletin, 1, maxBulletin, '合成公共信息', bulletinEntry,
    (entry) => entry.area).sort((left, right) => compare(left.area, right.area));
  const fields = fieldSelection(raw.fields);
  const areas = areaSelection(raw.areas, bulletin);
  const expires = windowEnd(raw.expires, context.time);
  const eventId = context.request;
  const notice = projectNotice(bulletin, fields, areas);
  const proposal = scopeFingerprint(eventId, fields, areas, notice);
  const event = {
    id: eventId, building: building.id, title, basis, note, bulletin,
    registeredBy: actor, registeredAt: context.time,
    status: 'open', activeCredential: null, credentialIds: [],
    pending: { fields, areas, expires, notice, proposal }, review: null,
  };
  state.emergencies[eventId] = event;
  return {
    id: eventId, building: building.id, state: 'registered', proposal,
    fields, areas, expires, items: notice.length,
    windowMinutes: Math.round((expires - context.time) / 60_000),
  };
}

export function approveEmergency(state, actor, raw, context) {
  object(raw, ['type', 'event', 'scope', 'decision', 'note']);
  const event = eventOf(state, raw.event);
  authorize(state.policy, actor, 'approve', event.building);
  need(actor !== event.registeredBy, 'independence', '应急告知核准需独立于事件登记人');
  need(event.pending, 'approval_pending', '事件没有待核准的告知范围');
  need(digest(raw.scope) === event.pending.proposal, 'scope_digest', '核准字段、区域或窗口与登记提案不符');
  const decision = select(raw.decision, ['accept', 'reject'], '审批决定');
  const note = text(raw.note, '核准依据', 360);
  event.review = { by: actor, at: context.time, decision, note };
  if (decision === 'reject') {
    event.pending = null;
    return { event: event.id, state: 'rejected' };
  }
  const pending = event.pending;
  const cred = mintCredential(state, event, {
    fields: pending.fields, areas: pending.areas, expires: pending.expires,
    notice: pending.notice, scopeDigest: pending.proposal,
  }, { by: actor, at: context.time, note, request: context.request });
  event.pending = null;
  event.activeCredential = cred.id;
  event.credentialIds.push(cred.id);
  return {
    event: event.id, credential: cred.id, state: 'issued', packetId: cred.packetId,
    fields: cred.fields, areas: cred.areas, expires: cred.expires, items: cred.notice.length,
  };
}

export function claimEmergency(state, actor, raw, context) {
  object(raw, ['type', 'credential', 'note']);
  const cred = credentialOf(state, raw.credential);
  authorize(state.policy, actor, 'emergency', cred.building);
  if (cred.status === 'stopped') need(false, 'credential_stopped', '应急凭据已停止，不能领取');
  need(cred.status === 'issued', 'credential_claimed', '应急凭据已被领取');
  const event = eventOf(state, cred.event);
  need(!cred.supersededBy && event.activeCredential === cred.id,
    'credential_superseded', '该凭据已被缩小后的告知范围替代');
  need(context.time < cred.expires, 'window_expired', '应急告知使用窗口已关闭');
  const note = text(raw.note, '领取说明', 360);
  cred.status = 'claimed';
  cred.claimedBy = actor;
  cred.claimedAt = context.time;
  cred.claimRequest = context.request;
  cred.claimNote = note;
  return {
    event: cred.event, credential: cred.id, state: 'claimed', holder: actor,
    packetId: cred.packetId, expires: cred.expires, items: cred.notice.length,
  };
}

// 现场依据变化或范围缩小时，由独立核准人办理更窄范围：新凭据只承载新范围；
// 尚未领用的旧凭据自动停止；已领取的旧凭据保留冻结交付，转为 historical。
export function narrowEmergency(state, actor, raw, context) {
  object(raw, ['type', 'event', 'fields', 'areas', 'expires', 'basis', 'note']);
  const event = eventOf(state, raw.event);
  authorize(state.policy, actor, 'approve', event.building);
  need(actor !== event.registeredBy, 'independence', '范围缩小需独立核准');
  const basis = text(raw.basis, '变化依据', 240);
  const note = text(raw.note, '缩小说明', 360);
  const current = event.activeCredential ? credentialOf(state, event.activeCredential) : null;
  need(current && current.status !== 'stopped', 'grant_missing', '事件没有可缩小的现行凭据');
  const fields = fieldSelection(raw.fields);
  const areas = areaSelection(raw.areas, event.bulletin);
  const expires = windowEnd(raw.expires, context.time);
  need(fields.every((field) => current.fields.includes(field)),
    'narrow_fields', '缩小后的字段不得超出已核准公共字段');
  need(areas.every((area) => current.areas.includes(area)),
    'narrow_areas', '缩小后的覆盖区域不得超出已核准区域');
  need(expires <= current.expires, 'narrow_window', '缩小范围时使用窗口不得延长');
  need(fields.length < current.fields.length || areas.length < current.areas.length,
    'narrow_scope', '范围缩小须减少公共字段或覆盖区域');
  const notice = projectNotice(event.bulletin, fields, areas);
  const scopeDigest = scopeFingerprint(event.id, fields, areas, notice);
  const stopped = [];
  const historical = [];
  for (const oldId of event.credentialIds) {
    const old = state.emergencyCredentials[oldId];
    if (!old.supersededBy) old.supersededBy = context.request;
    if (old.status === 'issued') {
      old.status = 'stopped';
      old.stop = { by: actor, at: context.time, request: context.request, reason: 'scope_narrowed', basis };
      stopped.push(oldId);
    } else if (old.status === 'claimed') {
      historical.push(oldId);
    }
  }
  const cred = mintCredential(state, event, { fields, areas, expires, notice, scopeDigest },
    { by: actor, at: context.time, note, request: context.request });
  event.activeCredential = cred.id;
  event.credentialIds.push(cred.id);
  event.updatedAt = context.time;
  return {
    event: event.id, credential: cred.id, state: 'issued', narrowed: true,
    fields, areas, expires, packetId: cred.packetId, stopped, historical,
  };
}

// 保管员可在领取前主动停止凭据；已领取的交付范围不得停止，只能留存核对。
export function stopEmergencyCredential(state, actor, raw, context) {
  object(raw, ['type', 'credential', 'note']);
  const cred = credentialOf(state, raw.credential);
  authorize(state.policy, actor, 'custody', cred.building);
  if (cred.status === 'claimed') need(false, 'credential_delivered', '已领取并交付值班人的范围须保留供核对，不能停止');
  need(cred.status === 'issued', 'already_stopped', '应急凭据已停止');
  const note = text(raw.note, '停止原因', 360);
  cred.status = 'stopped';
  cred.stop = { by: actor, at: context.time, request: context.request, reason: 'manual_stop', note };
  const event = eventOf(state, cred.event);
  if (event.activeCredential === cred.id) event.activeCredential = null;
  return { event: cred.event, credential: cred.id, state: 'stopped' };
}

function validateRecord(record, fields, areas) {
  object(record, fields);
  for (const field of fields) {
    need(Object.hasOwn(record, field), 'packet_scope', '告知包缺少字段 ' + field);
    const value = record[field];
    if (field === 'area') {
      need(typeof value === 'string' && emergencyAreas.includes(value) && areas.includes(value),
        'packet_scope', '告知包含未核准区域');
    } else if (field === 'closed') {
      flag(value, '封闭状态');
    } else if (field === 'check') {
      select(value, emergencyChecks, '核查状态');
    } else if (field === 'message') {
      need(value === null || (typeof value === 'string' && value.length <= 240 &&
        value.trim() === value && !/[\p{Cc}\p{Cs}\p{Cf}]/u.test(value)),
      'text', '公共指引内容不合规');
    }
  }
}

export function checkEmergencyPacket(raw) {
  object(raw, ['schema', 'kind', 'event', 'credential', 'building', 'fields', 'areas', 'expires', 'records', 'digest']);
  need(raw.schema === 1, 'packet_format', '未知应急告知包版本');
  need(raw.kind === 'emergency-notice', 'packet_format', '不是应急告知包');
  id(raw.event, '应急事件');
  id(raw.credential, '应急凭据');
  id(raw.building, '楼栋');
  timestamp(raw.expires);
  const fields = array(raw.fields, 1, emergencyFields.length, '公共字段',
    (value) => select(value, emergencyFields, '公共字段'), (value) => value);
  need(fields.includes('area'), 'packet_scope', '告知包必须包含区域字段');
  const areas = array(raw.areas, 1, emergencyAreas.length, '覆盖区域',
    (value) => select(value, emergencyAreas, '覆盖区域'), (value) => value);
  const records = array(raw.records, 1, maxBulletin, '告知条目',
    (record) => {
      validateRecord(record, fields, areas);
      return record;
    }, (record) => record.area);
  need(records.map((record) => record.area).join('|') === areas.join('|'),
    'packet_order', '告知条目顺序或区域与核准范围不符');
  const { digest: expected, ...body } = raw;
  need(digest(expected) === fingerprint(body), 'packet_digest', '应急告知包摘要不一致');
  return {
    event: raw.event, credential: raw.credential, building: raw.building,
    fields, areas, expires: raw.expires, packetId: expected, items: records.length,
  };
}

export function compareEmergencyPacket(state, actor, raw, time) {
  const packet = checkEmergencyPacket(raw);
  const cred = credentialOf(state, packet.credential);
  const event = eventOf(state, cred.event);
  need(packet.event === cred.event && packet.building === cred.building &&
    canonical(packet.fields) === canonical(cred.fields) && canonical(packet.areas) === canonical(cred.areas),
    'packet_request', '告知包所标范围不对应台账应急凭据');
  need(cred.packetId === packet.packetId, 'packet_not_issued', '台账中没有该应急告知包证明');
  const expected = emergencyPacketFor(cred);
  need(expected.digest === packet.packetId, 'packet_integrity', '应急告知包与冻结范围不一致');
  if (actor === cred.claimedBy) authorize(state.policy, actor, 'emergency', cred.building);
  else authorize(state.policy, actor, 'audit', cred.building);
  const availability = credentialAvailability(cred, event, time);
  return { ...packet, issued: true, claimedBy: cred.claimedBy, availability,
    current: availability === 'usable' };
}

// 已领取凭据始终可取回冻结的原始告知；返回的是当初签名的告知包本身，
// 窗口关闭或范围被缩小后，其现行状态由 check-emergency-packet / 查询视图标注。
export function emergencyPacket(state, actor, code) {
  const cred = credentialOf(state, code);
  if (actor === cred.claimedBy) authorize(state.policy, actor, 'emergency', cred.building);
  else authorize(state.policy, actor, 'audit', cred.building);
  need(cred.status === 'claimed', 'credential_not_claimed', '凭据尚未领用，不能取得告知文件');
  const packet = emergencyPacketFor(cred);
  need(packet.digest === cred.packetId, 'packet_integrity', '无法还原冻结的应急告知范围');
  return packet;
}

function credentialSummary(cred, event, time) {
  return {
    id: cred.id, event: cred.event, status: cred.status,
    availability: credentialAvailability(cred, event, time),
    fields: cred.fields, areas: cred.areas, expires: cred.expires,
    items: cred.notice.length, packetId: cred.packetId,
    approvedBy: cred.approvedBy, approvedAt: cred.approvedAt, approvalRequest: cred.approvalRequest,
    claimedBy: cred.claimedBy, claimedAt: cred.claimedAt, claimRequest: cred.claimRequest,
    stop: cred.stop, supersededBy: cred.supersededBy,
  };
}

export function emergencyView(state, actor, input, time) {
  object(input, ['event']);
  const event = eventOf(state, input.event);
  authorizeEmergencyRead(state.policy, actor, event.building);
  const credentials = event.credentialIds.map((id) =>
    credentialSummary(state.emergencyCredentials[id], event, time));
  return {
    id: event.id, building: event.building, title: event.title, basis: event.basis, note: event.note,
    registeredBy: event.registeredBy, registeredAt: event.registeredAt, status: event.status,
    active: event.activeCredential, bulletin: event.bulletin, review: event.review, credentials,
  };
}

export function emergenciesView(state, actor, input, time) {
  object(input, ['building'], ['after', 'limit', 'status']);
  const building = buildingOf(state.policy, input.building);
  authorizeEmergencyRead(state.policy, actor, building.id);
  const after = input.after === undefined ? '' : id(input.after, '游标');
  const limit = number(input.limit ?? 40, 1, 100, '条数');
  if (input.status !== undefined) select(input.status, ['open', 'closed'], '事件状态');
  const rows = Object.values(state.emergencies)
    .filter((event) => event.building === building.id &&
      (input.status === undefined || event.status === input.status))
    .map((event) => {
      const availability = {};
      for (const credentialId of event.credentialIds) {
        const availabilityKey = credentialAvailability(state.emergencyCredentials[credentialId], event, time);
        availability[availabilityKey] = (availability[availabilityKey] ?? 0) + 1;
      }
      return {
        id: event.id, title: event.title, basis: event.basis,
        registeredBy: event.registeredBy, registeredAt: event.registeredAt,
        status: event.status, active: event.activeCredential,
        credentials: event.credentialIds.length, availability,
      };
    })
    .filter((row) => row.id > after)
    .sort((left, right) => compare(left.id, right.id));
  return {
    building: building.id, total: rows.length,
    items: rows.slice(0, limit), next: rows.length > limit ? rows[limit - 1].id : null,
  };
}

export function emergencyCredentialView(state, actor, input, time) {
  object(input, ['credential']);
  const cred = credentialOf(state, input.credential);
  const event = eventOf(state, cred.event);
  authorizeEmergencyRead(state.policy, actor, cred.building);
  return { ...credentialSummary(cred, event, time), notice: cred.notice };
}
