import { array, flag, id, need, number, object, select, text } from './value.mjs';

export const structures = ['foundation', 'facade', 'lift', 'waterproofing', 'drainage', 'common-area'];
export const resultCodes = ['passed', 'needs-review', 'restricted'];
const notices = ['review-scheduled', 'review-finished', 'repair-planned', 'repair-finished', 'access-limited'];
const materials = ['concrete', 'steel', 'timber', 'masonry', 'mixed'];

function publicSummary(raw) {
  object(raw, ['code', 'section'], ['accessOpen']);
  return {
    code: select(raw.code, notices, '公告类型'),
    section: select(raw.section, structures, '公告位置'),
    accessOpen: raw.accessOpen === undefined ? null : flag(raw.accessOpen, '是否对外开放'),
  };
}

function inspection(raw) {
  object(raw, ['section', 'result', 'reference', 'observations']);
  return {
    section: select(raw.section, structures, '查验项'),
    result: select(raw.result, resultCodes, '查验结果'),
    reference: id(raw.reference, '查验编号'),
    observations: text(raw.observations, '查验记录', 1200),
  };
}

function repair(raw) {
  object(raw, ['section', 'method', 'responsibility', 'steps']);
  return {
    section: select(raw.section, structures, '修缮位置'),
    method: text(raw.method, '方法', 480),
    responsibility: id(raw.responsibility, '责任单位'),
    steps: array(raw.steps, 1, 15, '修缮步骤', (value) => text(value, '步骤', 320)),
  };
}

function structural(raw) {
  object(raw, ['section', 'material', 'score', 'findings']);
  return {
    section: select(raw.section, structures, '部位'),
    material: select(raw.material, materials, '材料'),
    score: number(raw.score, 0, 100, '风险评级'),
    findings: array(raw.findings, 1, 15, '检测记录', (entry) => text(entry, '记录', 320)),
  };
}

function contact(raw) {
  object(raw, ['name', 'channel', 'address', 'note']);
  return {
    name: text(raw.name, '联系人', 120),
    channel: select(raw.channel, ['phone', 'email', 'in-person'], '联系渠道'),
    address: text(raw.address, '联系信息', 240),
    note: text(raw.note, '联系人备注', 320),
  };
}

const schemas = {
  summary: publicSummary, 'inspection-result': inspection,
  'repair-detail': repair, 'structural-detail': structural, 'owner-contact': contact,
};

export const recordTypes = Object.keys(schemas);

export function decodeFields(type, raw) {
  need(Object.hasOwn(schemas, type), 'record_type', '未知材料类型');
  return schemas[type](raw);
}

const publicLabels = {
  'review-scheduled': '查验已安排', 'review-finished': '查验已完成',
  'repair-planned': '修缮计划已登记', 'repair-finished': '修缮已完成', 'access-limited': '现场限制进入',
};

export function summaryTitle(code) {
  return publicLabels[code];
}

export function shareFields(doc, purpose) {
  const data = doc.content;
  if (doc.type === 'summary') {
    return { code: data.code, section: data.section, accessOpen: data.accessOpen };
  }
  if (doc.type === 'inspection-result' && purpose === 'repair-planning') {
    return { section: data.section, result: data.result, reference: data.reference };
  }
  if (doc.type === 'owner-contact') {
    return { name: data.name, channel: data.channel, address: data.address };
  }
  return data;
}

export function checkSharedFields(type, purpose, raw) {
  if (type === 'summary') {
    object(raw, ['code', 'section', 'accessOpen']);
    return publicSummary(raw.accessOpen === null ? { code: raw.code, section: raw.section } : raw);
  }
  if (type === 'inspection-result' && purpose === 'repair-planning') {
    object(raw, ['section', 'result', 'reference']);
    return inspection({ ...raw, observations: 'not-shared' });
  }
  if (type === 'owner-contact') {
    object(raw, ['name', 'channel', 'address']);
    return contact({ ...raw, note: 'not-shared' });
  }
  return decodeFields(type, raw);
}
