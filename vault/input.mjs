import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { maxBody, manifest } from '../model/dossier.mjs';
import { compare, decode, need } from '../model/value.mjs';

export function readAtMost(fd, limit) {
  const parts = [];
  let total = 0;
  while (total <= limit) {
    const chunk = Buffer.alloc(Math.min(16 * 1024, limit + 1 - total));
    const size = readSync(fd, chunk, 0, chunk.length, null);
    if (!size) break;
    total += size;
    parts.push(chunk.subarray(0, size));
  }
  need(total <= limit, 'input_size', '文件内容超出限制');
  return Buffer.concat(parts, total);
}

function stamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/');
}

export function readFile(path, limit = maxBody) {
  const before = lstatSync(path);
  need(before.isFile() && before.nlink === 1, 'file_kind', '只接收独立普通文件');
  need(before.size <= limit, 'input_size', '文件超出限制');
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(descriptor);
    need(opened.isFile() && stamp(before) === stamp(opened) && opened.nlink === 1,
      'unstable_file', '读取前文件发生变化');
    const buffer = readAtMost(descriptor, limit);
    const after = fstatSync(descriptor);
    need(buffer.length === opened.size && stamp(after) === stamp(opened),
      'unstable_file', '读取过程中文件发生变化');
    return decode(buffer, limit);
  } finally {
    closeSync(descriptor);
  }
}

export function intake(directory) {
  const root = resolve(directory);
  const rootInfo = lstatSync(root);
  need(rootInfo.isDirectory() && !rootInfo.isSymbolicLink(), 'intake_directory', '请选择独立档案目录');
  const names = readdirSync(root).sort(compare);
  need(names.length >= 2 && names.length <= 81 && names.includes('manifest.json'),
    'directory_contents', '档案目录应含清单和材料');
  const content = readFile(join(root, 'manifest.json'));
  const checked = manifest(content);
  const expected = [...checked.files, 'manifest.json'].sort(compare);
  need(names.every((name, index) => name === expected[index]) && names.length === expected.length,
    'directory_contents', '档案目录只可包含清单指定材料');
  const records = checked.files.map((file) => readFile(join(root, file)));
  need(stamp(rootInfo) === stamp(lstatSync(root)), 'unstable_directory', '请使用停止写入的档案目录');
  return { type: 'stage', manifest: content, records };
}

export function input(path, limit = 1024 * 1024) {
  return path === '-' ? decode(readAtMost(0, limit), limit) : readFile(path, limit);
}
