import { apply } from './reducer.mjs';
import { array, canonical, digest, fingerprint, id, need, number, object, timestamp } from '../model/value.mjs';

export const genesis = '0'.repeat(64);
export const positionLimit = 1000;
export const bytesLimit = 8 * 1024 * 1024;

function checkpoint(raw) {
  object(raw, ['through', 'head']);
  return {
    through: number(raw.through, 1, positionLimit, '检查点位置'),
    head: digest(raw.head),
  };
}

function entry(raw) {
  object(raw, ['position', 'request', 'actor', 'at', 'input', 'answer', 'previous', 'digest']);
  const { digest: expected, ...fields } = raw;
  digest(fields.previous);
  id(fields.request);
  id(fields.actor);
  timestamp(fields.at);
  number(fields.position, 1, positionLimit, '操作位置');
  need(fingerprint(fields) === digest(expected), 'archive_digest', '归档材料摘要不同');
  return raw;
}

export function survey(raw, trusted) {
  object(raw, ['schema', 'entries']);
  need(raw.schema === 1, 'archive_format', '未知归档格式');
  const expected = checkpoint(trusted);
  const copied = array(raw.entries, expected.through, expected.through, '归档操作', entry,
    (record) => record.request);
  let state = null;
  let head = genesis;
  for (const [index, record] of copied.entries()) {
    need(record.position === index + 1 && record.previous === head, 'archive_chain', '归档操作不连续');
    const next = apply(state, record);
    need(canonical(next.answer) === canonical(record.answer), 'archive_answer', '归档意见与办理材料不符');
    head = record.digest;
    state = next.state;
  }
  need(state && head === expected.head, 'archive_checkpoint', '归档链头与可信检查点不符');
  return { state, through: expected.through, head, entries: copied };
}

export function envelope(entries) {
  need(entries.length > 0 && entries.length <= positionLimit, 'archive_size', '归档位置超限');
  const bundle = { schema: 1, entries };
  need(Buffer.byteLength(canonical(bundle)) + 1 <= bytesLimit, 'archive_size', '请选择可归档的较早位置');
  return bundle;
}
