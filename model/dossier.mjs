import { access, classify } from './policy.mjs';
import { array, compare, fingerprint, id, need, object, number, select, text } from './value.mjs';

import { decodeFields, recordTypes } from './fields.mjs';
const maxFiles = 80;
export const maxBody = 64 * 1024;

export function document(raw) {
  object(raw, ['id', 'building', 'unit', 'type', 'access', 'title', 'content']);
  const value = {
    id: id(raw.id, '材料'), building: id(raw.building, '楼栋'),
    unit: raw.unit === null ? null : id(raw.unit, '单元'),
    type: select(raw.type, recordTypes, '类型'), access: select(raw.access, access, '标记'),
    title: text(raw.title, '标题', 160), content: decodeFields(raw.type, raw.content),
  };
  need(value.type !== 'owner-contact' || value.unit !== null, 'contact_unit', '联系资料须关联单元');
  return { ...value, access: classify(value) };
}

export function manifest(raw) {
  object(raw, ['building', 'revision', 'parent', 'files', 'units']);
  return {
    building: id(raw.building, '楼栋'), revision: number(raw.revision, 1, 1_000_000, '档案版本'),
    parent: raw.parent === null ? null : id(raw.parent, '上一版本'),
    files: array(raw.files, 1, maxFiles, '文件', (name) => {
      need(typeof name === 'string' && /^[a-z][a-z0-9-]{0,47}\.json$/.test(name) && name !== 'manifest.json',
        'file_name', '只支持根目录内的材料 JSON');
      return name;
    }, (name) => name).sort(compare),
    units: array(raw.units, 1, 100, '单元', id, (name) => name).sort(compare),
  };
}

export function bundle(raw) {
  object(raw, ['manifest', 'records']);
  const contract = manifest(raw.manifest);
  const records = array(raw.records, 1, maxFiles, '材料', document, (doc) => doc.id)
    .sort((a, b) => compare(a.id, b.id));
  need(records.length === contract.files.length &&
    records.every((doc, i) => doc.id + '.json' === contract.files[i]),
  'inventory', '实测材料与文件清单不符');
  const known = new Set(contract.units);
  for (const doc of records) {
    need(doc.building === contract.building && (doc.unit === null || known.has(doc.unit)),
      'foreign_record', '材料不属于申报楼栋或单元');
  }
  need(records.some((doc) => doc.type === 'summary' && doc.unit === null),
    'missing_summary', '缺少楼栋层面的概要');
  return { ...contract, records, digest: fingerprint({ contract, records }) };
}

export function revisionChanges(current, candidate) {
  const previous = new Map((current?.records ?? []).map((record) => [record.id, record]));
  const included = new Set();
  const added = [];
  const changed = [];
  let reducedAccess = 0;
  for (const record of candidate.records) {
    included.add(record.id);
    const old = previous.get(record.id);
    if (!old) added.push(record.id);
    else if (fingerprint(record) !== fingerprint(old)) {
      changed.push(record.id);
      if (access.indexOf(record.access) > access.indexOf(old.access)) reducedAccess += 1;
    }
  }
  return {
    added, changed, removed: [...previous.keys()].filter((key) => !included.has(key)),
    reducedAccess,
  };
}
