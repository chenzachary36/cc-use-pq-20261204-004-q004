import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { purposes } from '../model/policy.mjs';

export const at = (minute) => new Date(Date.UTC(2026, 11, 4, 1, minute)).toISOString();

export function policy() {
  const both = ['alpha', 'beta'];
  return {
    authority: 'housing-demo',
    buildings: [
      { id: 'alpha', district: 'north', label: '甲楼' },
      { id: 'beta', district: 'north', label: '乙楼' },
    ],
    staff: [
      { id: 'writer', roles: ['intake', 'review'], buildings: both },
      { id: 'reviewer', roles: ['review'], buildings: both },
      { id: 'backup', roles: ['review'], buildings: both },
      { id: 'custodian', roles: ['custody'], buildings: both },
      { id: 'auditor', roles: ['audit'], buildings: both },
      { id: 'north-audit', roles: ['audit'], buildings: ['alpha'] },
      { id: 'requester', roles: ['request', 'approve'], buildings: both, purposes: [...purposes] },
      { id: 'approver', roles: ['approve'], buildings: both, purposes: [...purposes] },
      { id: 'north-public', roles: ['request'], buildings: ['alpha'], purposes: ['public-notice'] },
      { id: 'duty-night', roles: ['emergency'], buildings: ['alpha'] },
      { id: 'duty-day', roles: ['emergency'], buildings: ['alpha'] },
      { id: 'duty-beta', roles: ['emergency'], buildings: ['beta'] },
    ],
  };
}

const docs = [
  { id: 'general', unit: null, type: 'summary', access: 'public', title: '原档题名',
    content: { code: 'review-finished', section: 'common-area', accessOpen: true } },
  { id: 'inspection', unit: 'one', type: 'inspection-result', access: 'public', title: '甲单元防水查验',
    content: { section: 'waterproofing', result: 'passed', reference: 'round-one', observations: '仅业主查验时可查看的原记录' } },
  { id: 'repair', unit: 'one', type: 'repair-detail', access: 'public', title: '地面修缮',
    content: { section: 'drainage', method: '更换连接件', responsibility: 'maintainer', steps: ['现场复测'] } },
  { id: 'contact', unit: 'one', type: 'owner-contact', access: 'public', title: '合成联系人',
    content: { name: '合成代号甲', channel: 'in-person', address: '示例前台', note: '内部备注' } },
  { id: 'structure', unit: 'two', type: 'structural-detail', access: 'resident', title: '乙单元监测',
    content: { section: 'facade', material: 'masonry', score: 80, findings: ['复测外墙'] } },
];

export function submission(building = 'alpha', revision = 1, parent = null, edit = null) {
  const records = docs.map((doc) => ({ ...structuredClone(doc), building }));
  edit?.(records);
  return {
    type: 'stage', manifest: {
      building, revision, parent, units: ['one', 'two'], files: records.map((doc) => doc.id + '.json'),
    }, records,
  };
}

export function writeIntake(root, raw) {
  mkdirSync(root);
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(raw.manifest));
  for (const record of raw.records) writeFileSync(join(root, record.id + '.json'), JSON.stringify(record));
}

export function useFolder(callback) {
  const root = mkdtempSync(join(tmpdir(), 'housing-custody-'));
  try {
    return callback(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
