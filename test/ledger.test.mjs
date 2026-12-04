import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { useFolder, at } from '../examples/data.mjs';
import { view } from '../custody/inventory.mjs';
import { Vault } from '../vault/database.mjs';
import { setup } from './setup.mjs';

test('retry matches the original author and canonical material without changing history', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.publish();
  const ticket = f.request('same', 3);
  const copy = f.request('same', 4);
  assert.equal(copy.duplicate, true);
  assert.equal(copy.head, ticket.head);
  assert.equal(copy.position, ticket.position);
  assert.throws(() => f.request('same', 4, { purpose: 'repair-planning' }), { code: 'request_conflict' });
  assert.throws(() => f.request('same', 4, {}, 'approver'), { code: 'request_conflict' });
  assert.throws(() => f.approve(ticket, 1), { code: 'time_order' });
  assert.equal(f.db.audit(false, 'auditor').through, copy.position);
});

test('historical metadata reports previous approval without producing historical documents', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const first = f.publish();
  const ticket = f.request('old', 3);
  const reviewed = f.approve(ticket, 4);
  f.issue(ticket, 5);
  f.publish('alpha', 2, first.id, 6);
  assert.throws(() => f.query('request', { request: ticket.id }, 4), { code: 'view_time' });
  const historical = f.db.history(reviewed.position);
  assert.equal(historical.head, reviewed.head);
  const data = view(historical.state, 'requester', at(4), { view: 'request', input: { request: ticket.id } });
  assert.equal(data.status, 'approved');
  assert.equal(data.export, null);
  assert.equal(f.query('request', { request: ticket.id }, 7).status, 'stale');
  assert.throws(() => f.query('version', { version: first.id }, 7, 'requester'), { code: 'out_of_scope' });
  assert.throws(() => f.db.audit(false, 'north-audit'), { code: 'audit_scope' });
  assert.throws(() => f.db.history(99), { code: 'history_position' });
});

test('projection corruption can be rebuilt without replacing original records', () => {
  useFolder((root) => {
    const path = join(root, 'archives.sqlite');
    const f = setup(path);
    try {
      const staged = f.publish();
      const outsider = new DatabaseSync(path);
      try {
        outsider.prepare('UPDATE projection SET state=?').run('{}');
      } finally {
        outsider.close();
      }
      assert.throws(() => f.query('archive', { building: 'alpha' }, 2), { code: 'projection_integrity' });
      assert.equal(f.db.audit(false, 'auditor').status, 'projection_mismatch');
      const fixed = f.db.audit(true, 'auditor');
      assert.equal(fixed.status, 'rebuilt');
      assert.equal(f.query('archive', { building: 'alpha' }, 2).active, staged.id);
      assert.equal(f.db.audit(false, 'auditor').head, fixed.head);
      assert.equal(f.db.recent(1, 2)[0].type, 'stage');
    } finally {
      f.db.close();
    }
  });
});

test('older evidence integrity errors prevent rebuild and new archive creation', () => {
  useFolder((root) => {
    const path = join(root, 'records.sqlite');
    const f = setup(path);
    try {
      f.publish();
      const other = new DatabaseSync(path);
      try {
        other.prepare('UPDATE entries SET time=0 WHERE position=2').run();
      } finally {
        other.close();
      }
      assert.throws(() => f.db.audit(false, 'auditor'), { code: 'ledger_integrity' });
      assert.throws(() => f.db.audit(true, 'auditor'), { code: 'ledger_integrity' });
      assert.throws(() => f.db.archive(3, 'auditor'), { code: 'ledger_integrity' });
    } finally {
      f.db.close();
    }
  });
});

test('trusted checkpoint restores only into an empty authorized vault and preserves provenance', (t) => {
  const f = setup();
  const spare = new Vault(':memory:');
  t.after(() => {
    f.db.close();
    spare.close();
  });
  f.publish();
  const ticket = f.request('original', 3);
  const approved = f.approve(ticket, 4);
  f.issue(ticket, 5);
  const trusted = { through: approved.position, head: approved.head };
  assert.throws(() => f.db.archive(trusted.through, 'north-audit'), { code: 'audit_scope' });
  const archive = f.db.archive(trusted.through, 'auditor');
  assert.equal(archive.entries.at(-1).request, 'approve-original');
  assert.throws(() => spare.restore('auditor', archive, { ...trusted, head: 'a'.repeat(64) }),
    { code: 'archive_checkpoint' });
  assert.throws(() => spare.restore('north-audit', archive, trusted), { code: 'audit_scope' });
  const changed = structuredClone(archive);
  changed.entries[2].answer.state = 'staged';
  assert.throws(() => spare.restore('auditor', changed, trusted), { code: 'archive_digest' });
  assert.equal(spare.head(), undefined);
  assert.deepEqual(spare.restore('auditor', archive, trusted), { status: 'restored', ...trusted });
  assert.equal(spare.audit(false, 'auditor').head, approved.head);
  const data = view(spare.read(), 'requester', at(4), { view: 'request', input: { request: ticket.id } });
  assert.equal(data.status, 'approved');
  assert.throws(() => spare.restore('auditor', archive, trusted), { code: 'archive_nonempty' });
});

function childSubmit(path, operation) {
  const cli = fileURLToPath(new URL('../bin/home-custody.mjs', import.meta.url));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, path, 'submit', 'requester', at(5), 'concurrent', '-']);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(JSON.parse(stdout));
      else reject(new Error(stderr));
    });
    child.stdin.end(JSON.stringify(operation));
  });
}

test('two ordinary CLI issuers retry safely across SQLite processes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'housing-concurrent-'));
  const path = join(root, 'vault.sqlite');
  try {
    const f = setup(path);
    f.publish();
    const ticket = f.request('ticket', 3);
    f.approve(ticket, 4);
    f.db.close();
    const jobs = await Promise.all([
      childSubmit(path, { type: 'issue', request: ticket.id }),
      childSubmit(path, { type: 'issue', request: ticket.id }),
    ]);
    assert.deepEqual(jobs.map((job) => job.duplicate).sort(), [false, true]);
    assert.equal(jobs[0].head, jobs[1].head);
    assert.equal(jobs[0].packetId, jobs[1].packetId);
    const reopened = new Vault(path);
    try {
      assert.equal(reopened.audit(false, 'auditor').through, jobs[0].position);
      assert.equal(reopened.recent(jobs[0].position - 1, 5).length, 1);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
