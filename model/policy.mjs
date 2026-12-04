import { array, id, indexById, need, object, own, select, text } from './value.mjs';

export const roles = ['intake', 'review', 'custody', 'request', 'approve', 'audit', 'emergency'];
export const purposes = ['owner-inspection', 'repair-planning', 'public-notice'];
export const access = ['public', 'resident', 'technical'];

function building(raw) {
  object(raw, ['id', 'label', 'district']);
  return { id: id(raw.id), label: text(raw.label, '楼栋'), district: id(raw.district) };
}

function personnel(raw) {
  object(raw, ['id', 'roles', 'buildings'], ['purposes']);
  const decodeRole = (role) => select(role, roles, '职责');
  return {
    id: id(raw.id),
    roles: array(raw.roles, 1, roles.length, '职责', decodeRole, (role) => role).sort(),
    buildings: array(raw.buildings, 1, 100, '楼栋范围', id, (value) => value).sort(),
    purposes: array(raw.purposes ?? [], 0, purposes.length, '授权用途',
      (value) => select(value, purposes, '用途'), (value) => value).sort(),
  };
}

export function plan(raw) {
  object(raw, ['authority', 'buildings', 'staff']);
  const buildings = indexById(array(raw.buildings, 1, 100, '楼栋', building, (entry) => entry.id));
  const staff = indexById(array(raw.staff, 1, 200, '经办人', personnel, (entry) => entry.id));
  for (const person of Object.values(staff)) {
    for (const building of person.buildings) {
      need(own(buildings, building), 'building', '人员范围引用未知楼栋');
    }
  }
  for (const building of Object.keys(buildings)) {
    const relevant = Object.values(staff).filter((person) => person.buildings.includes(building));
    for (const role of roles) {
      need(relevant.some((person) => person.roles.includes(role)), 'uncovered_building',
        '楼栋未配齐必要职责：' + building + '/' + role);
    }
    const intake = relevant.filter((person) => person.roles.includes('intake'));
    const review = relevant.filter((person) => person.roles.includes('review'));
    need(intake.some((source) => review.some((target) => source.id !== target.id)),
      'independence', '楼栋需要不同的收录人与复核人');
    for (const purpose of purposes) {
      const requester = relevant.filter((person) => person.roles.includes('request') && person.purposes.includes(purpose));
      const approver = relevant.filter((person) => person.roles.includes('approve') && person.purposes.includes(purpose));
      need(requester.some((source) => approver.some((target) => source.id !== target.id)),
        'purpose_coverage', '缺少独立用途审批：' + building + '/' + purpose);
    }
  }
  return { authority: id(raw.authority), buildings, staff };
}

export function buildingOf(policy, value) {
  const building = own(policy.buildings, id(value, '楼栋'));
  need(building, 'building', '未知楼栋');
  return building;
}

export function authorize(policy, actor, role, building, purpose = null) {
  const person = own(policy.staff, id(actor, '人员'));
  need(person && person.roles.includes(role) && person.buildings.includes(building) &&
    (!purpose || person.purposes.includes(purpose)), 'out_of_scope', '经办人员无此职责或资料范围');
  return person;
}

export function classify({ unit, type, access: explicit }) {
  const inherent = type === 'structural-detail' || type === 'repair-detail' ? 'technical' :
    unit !== null || type !== 'summary' ? 'resident' : 'public';
  return access[Math.max(access.indexOf(explicit), access.indexOf(inherent))];
}

export function eligible(item, target, purpose) {
  if (purpose === 'public-notice') return item.access === 'public' && item.type === 'summary';
  if (purpose === 'owner-inspection') {
    return item.access !== 'technical' && (item.unit === null || item.unit === target);
  }
  return item.type !== 'owner-contact' && (item.unit === null || item.unit === target);
}
