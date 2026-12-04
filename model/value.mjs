import { createHash } from 'node:crypto';

export class Refused extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function need(condition, code, message) {
  if (!condition) throw new Refused(code, message);
}

export function own(object, key) {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

export function object(value, required, extra = []) {
  need(value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype,
    'object', '应提供 JSON 对象');
  const allowed = new Set([...required, ...extra]);
  for (const field of required) need(Object.hasOwn(value, field), 'field_required', '缺少 ' + field);
  for (const field of Object.keys(value)) need(allowed.has(field), 'unknown_field', '不支持字段 ' + field);
  return value;
}

export function id(value, field = '编号') {
  need(typeof value === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(value),
    'identifier', field + ' 须为小写编号');
  return value;
}

export function text(value, field, max = 360) {
  need(typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\p{Cc}\p{Cs}\p{Cf}]/u.test(value), 'text', field + ' 内容不合规');
  return value;
}

export function number(value, min, max, field) {
  need(Number.isSafeInteger(value) && value >= min && value <= max, 'number', field + ' 超出范围');
  return value;
}

export function flag(value, field) {
  need(typeof value === 'boolean', 'flag', field + ' 须为布尔值');
  return value;
}

export function select(value, choices, field) {
  need(choices.includes(value), 'choice', field + ' 不在允许范围');
  return value;
}

export function array(value, min, max, field, decode, identity = null) {
  need(Array.isArray(value) && min <= value.length && value.length <= max,
    'array', field + ' 数量不合规');
  const result = value.map((item) => decode(item));
  if (identity) {
    const seen = new Set();
    for (const item of result) {
      const key = identity(item);
      need(!seen.has(key), 'duplicate', field + ' 包含重复编号');
      seen.add(key);
    }
  }
  return result;
}

export function timestamp(value) {
  need(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value),
    'timestamp', '时刻须为 UTC 毫秒 ISO 值');
  const clock = Date.parse(value);
  need(Number.isFinite(clock) && new Date(clock).toISOString() === value, 'timestamp', '无效时刻');
  return clock;
}

export const iso = (time) => new Date(time).toISOString();
export const hour = 3_600_000;
export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const indexById = (items) => Object.fromEntries(items.map((item) => [item.id, item]));
export const sha = (data) => createHash('sha256').update(data).digest('hex');

export function digest(value) {
  need(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'digest', '无效 SHA-256');
  return value;
}

function normalized(value) {
  if (Array.isArray(value)) return value.map(normalized);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort(compare).map((key) => [key, normalized(value[key])]));
  }
  need(value === null || typeof value === 'string' || typeof value === 'boolean' ||
    Number.isSafeInteger(value), 'json_value', '只支持标准 JSON 和安全整数');
  return value;
}

export const canonical = (value) => JSON.stringify(normalized(value));
export const fingerprint = (data) => sha(canonical(data));

export function decode(buffer, limit) {
  need(buffer.length <= limit, 'input_size', '输入超出限制');
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
  } catch {
    throw new Refused('json_input', '无法解析 UTF-8 JSON');
  }
}
