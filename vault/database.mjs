import { DatabaseSync } from 'node:sqlite';
import { apply } from './reducer.mjs';
import { canonical, fingerprint, id, need, number, timestamp } from '../model/value.mjs';

import { envelope, genesis, positionLimit, survey } from './archive.mjs';

function material(row) {
  return {
    position: row.position, request: row.request, actor: row.actor,
    at: row.at, input: JSON.parse(row.input), answer: JSON.parse(row.answer), previous: row.previous,
  };
}

function validRow(row) {
  const data = material(row);
  need(row.digest === fingerprint(data) && row.time === timestamp(row.at),
    'ledger_integrity', '日志摘要不符，位置 ' + row.position);
  return data;
}

function requireAuditor(state, actor) {
  need(state, 'initialize_first', '没有可核验的记录');
  const key = id(actor, '经办人');
  const auditor = Object.hasOwn(state.policy.staff, key) ? state.policy.staff[key] : null;
  need(auditor?.roles.includes('audit') &&
    Object.keys(state.policy.buildings).every((building) => auditor.buildings.includes(building)),
  'audit_scope', '全库校验需要覆盖全部楼栋的审计职责');
}

export class Vault {
  constructor(path) {
    this.database = new DatabaseSync(path);
    try {
      this.database.exec(`
        PRAGMA busy_timeout=5000;
        PRAGMA journal_mode=WAL;
        PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS entries(
          position INTEGER PRIMARY KEY,
          request TEXT NOT NULL UNIQUE,
          actor TEXT NOT NULL,
          at TEXT NOT NULL,
          time INTEGER NOT NULL,
          input TEXT NOT NULL CHECK(json_valid(input)),
          answer TEXT NOT NULL CHECK(json_valid(answer)),
          previous TEXT NOT NULL,
          digest TEXT NOT NULL UNIQUE
        ) STRICT;
        CREATE TABLE IF NOT EXISTS projection(
          singleton INTEGER PRIMARY KEY CHECK(singleton=1),
          position INTEGER NOT NULL REFERENCES entries(position),
          head TEXT NOT NULL,
          state TEXT NOT NULL CHECK(json_valid(state)),
          digest TEXT NOT NULL
        ) STRICT;
      `);
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  close() {
    this.database.close();
  }

  transaction(work, write = false) {
    this.database.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const output = work();
      this.database.exec('COMMIT');
      return output;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  head() {
    return this.database.prepare('SELECT * FROM entries ORDER BY position DESC LIMIT 1').get();
  }

  snapshot() {
    return this.database.prepare('SELECT * FROM projection WHERE singleton=1').get();
  }

  read() {
    const head = this.head();
    const snapshot = this.snapshot();
    if (!head && !snapshot) return null;
    need(snapshot && head?.position === snapshot.position && head.digest === snapshot.head,
      'projection_position', '当前状态与日志头不一致');
    validRow(head);
    const state = JSON.parse(snapshot.state);
    need(snapshot.digest === fingerprint(state) && state.time === head.time,
      'projection_integrity', '保存的现行状态摘要不符');
    return state;
  }

  storeProjection(position, head, state) {
    this.database.prepare(`
      INSERT INTO projection VALUES(1,?,?,?,?)
      ON CONFLICT(singleton) DO UPDATE SET
        position=excluded.position, head=excluded.head, state=excluded.state, digest=excluded.digest
    `).run(position, head, canonical(state), fingerprint(state));
  }

  submit(request, actor, at, input) {
    id(request, '请求编号');
    id(actor, '经办人');
    const clock = timestamp(at);
    const encoded = canonical(input);
    return this.transaction(() => {
      const state = this.read();
      const former = this.database.prepare('SELECT * FROM entries WHERE request=?').get(request);
      if (former) {
        const checked = validRow(former);
        need(actor === checked.actor && encoded === canonical(checked.input),
          'request_conflict', '登记编号已被另一份材料使用');
        return { position: former.position, head: former.digest, duplicate: true, ...checked.answer };
      }
      const previous = this.head();
      const position = (previous?.position ?? 0) + 1;
      const entry = { request, actor, at, input, position };
      const outcome = apply(state, entry);
      const parent = previous?.digest ?? genesis;
      const checksum = fingerprint({ ...entry, position, previous: parent, answer: outcome.answer });
      this.database.prepare('INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?)')
        .run(position, request, actor, at, clock, encoded, canonical(outcome.answer), parent, checksum);
      this.storeProjection(position, checksum, outcome.state);
      return { position, head: checksum, duplicate: false, ...outcome.answer };
    }, true);
  }

  walk(cutoff = Number.MAX_SAFE_INTEGER) {
    let head = genesis;
    let position = 0;
    let state = null;
    for (const row of this.database.prepare('SELECT * FROM entries WHERE position<=? ORDER BY position').iterate(cutoff)) {
      need(row.position === position + 1 && row.previous === head, 'ledger_chain', '日志出现断点');
      const data = validRow(row);
      const result = apply(state, data);
      need(canonical(result.answer) === canonical(data.answer), 'ledger_answer', '业务结果不匹配，位置 ' + row.position);
      state = result.state;
      position = row.position;
      head = row.digest;
    }
    return { state, position, head };
  }

  history(cutoff) {
    number(cutoff, 1, Number.MAX_SAFE_INTEGER, '历史位置');
    return this.transaction(() => {
      const replay = this.walk(cutoff);
      need(replay.position === cutoff, 'history_position', '还无此历史位置');
      return replay;
    });
  }

  archive(through, actor) {
    number(through, 1, positionLimit, '前缀位置');
    return this.transaction(() => {
      const replay = this.walk(through);
      need(replay.position === through, 'archive_position', '检查点尚未登记');
      requireAuditor(replay.state, actor);
      const rows = this.database.prepare('SELECT * FROM entries WHERE position<=? ORDER BY position').all(through);
      return envelope(rows.map((row) => ({ ...validRow(row), digest: row.digest })));
    });
  }

  restore(actor, archived, checkpoint) {
    return this.transaction(() => {
      need(!this.head() && !this.snapshot(), 'archive_nonempty', '只能导入空资料库');
      const verified = survey(archived, checkpoint);
      requireAuditor(verified.state, actor);
      const write = this.database.prepare('INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,?)');
      for (const row of verified.entries) {
        write.run(row.position, row.request, row.actor, row.at, timestamp(row.at),
          canonical(row.input), canonical(row.answer), row.previous, row.digest);
      }
      this.storeProjection(verified.through, verified.head, verified.state);
      return { status: 'restored', through: verified.through, head: verified.head };
    }, true);
  }

  audit(repair, actor) {
    return this.transaction(() => {
      const replay = this.walk();
      requireAuditor(replay.state, actor);
      const stored = this.snapshot();
      const matches = stored?.position === replay.position && stored.head === replay.head &&
        stored.state === canonical(replay.state) && stored.digest === fingerprint(replay.state);
      if (repair && !matches) this.storeProjection(replay.position, replay.head, replay.state);
      return { status: matches ? 'verified' : repair ? 'rebuilt' : 'projection_mismatch',
        through: replay.position, head: replay.head };
    }, repair);
  }

  recent(after, limit) {
    number(after, 0, Number.MAX_SAFE_INTEGER, '游标');
    number(limit, 1, 200, '条目');
    return this.database.prepare('SELECT * FROM entries WHERE position>? ORDER BY position LIMIT ?')
      .all(after, limit).map((row) => {
        const verified = validRow(row);
        return { position: row.position, request: row.request, actor: row.actor, at: row.at,
          type: verified.input.type, head: row.digest, result: verified.answer };
      });
  }
}
