import assert from 'node:assert/strict';
import { test } from 'node:test';
import { submission } from '../examples/data.mjs';
import { localInspection } from '../custody/evidence.mjs';
import { bundle } from '../model/dossier.mjs';
import { setup } from './setup.mjs';

function isolate(f, version, minute, request = 'hold', fields = {}) {
  return f.submit(request, 'custodian', minute, {
    type: 'quarantine', version: version.id, reason: '核查档案范围',
    records: ['inspection'], units: [], global: false, ...fields,
  });
}

function inspect(f, version, minute, request = 'site-proof', edit = null) {
  const { manifest, records } = submission('alpha', version.revision, version.revision === 1 ? null : 'alpha-1', edit);
  return f.submit(request, 'backup', minute, localInspection(bundle({ manifest, records }), {
    version: version.id, digest: version.digest, method: '现场重新检查',
  }));
}

function attest(f, version, minute, proof = 'site-proof', hold = 'hold', request = 'accept-proof') {
  return f.submit(request, 'reviewer', minute, {
    type: 'attest', hold, version: version.id, digest: version.digest, inspection: proof,
    note: '现场资料通过核查',
  });
}

function close(f, minute, hold = 'hold', request = 'close-hold') {
  return f.submit(request, 'custodian', minute, { type: 'release-hold', hold, note: '恢复发放资料' });
}

test('quarantine affects only matching scopes and rejects an already approved full packet', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const alpha = f.publish('alpha', 1, null, 1);
  f.publish('beta', 1, null, 3);
  const owner = f.request('first', 5);
  const neighbor = f.request('beta-owner', 5, { building: 'beta' });
  f.approve(owner, 6);
  f.approve(neighbor, 6);
  const delivery = f.issue(owner, 7);
  f.issue(neighbor, 7);
  const copy = f.packet(owner, 7);
  isolate(f, alpha, 8);
  assert.throws(() => f.packet(owner, 8), { code: 'packet_withheld' });
  assert.equal(f.packet(neighbor, 8).building, 'beta');
  assert.throws(() => f.request('pending-full', 8), { code: 'selection_blocked' });
  const part = f.request('partial', 8, { allowPartial: true });
  assert.equal(part.withheld, 1);
  f.approve(part, 9);
  const issued = f.issue(part, 10);
  assert.equal(issued.omitted, 1);
  assert.deepEqual(f.packet(part, 10).records.map((row) => row.id), ['contact', 'general']);
  assert.equal(f.check(copy, 10).packetId, delivery.packetId);
  assert.equal(f.check(copy, 10).grant, 'stale');
  const exposure = f.query('exposure', { building: 'alpha' }, 10);
  assert.equal(exposure.totals.issued, 2);
  assert.equal(exposure.totals.affectedByHold, 1);
  assert.equal(exposure.items.find((item) => item.id === part.id).holds.length, 0);
});

test('hold spans revisions and release requires current independent evidence', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const first = f.publish();
  isolate(f, first, 3);
  assert.throws(() => close(f, 4), { code: 'recovery_proof' });
  const replacement = f.publish('alpha', 2, first.id, 4);
  assert.equal(f.query('unit-coverage', { building: 'alpha' }, 5).items[0].purposes['owner-inspection'].held, 1);
  const incorrect = inspect(f, replacement, 6, 'incorrect', (records) => {
    records.find((doc) => doc.id === 'inspection').content.result = 'restricted';
  });
  assert.equal(incorrect.differs, 1);
  assert.throws(() => attest(f, replacement, 7, 'incorrect'), { code: 'recovery_scope' });
  const correct = inspect(f, replacement, 7);
  assert.equal(correct.matches, 5);
  assert.equal(f.query('inspection-report', { inspection: correct.id }, 7).intersection[0].covered[0], 'inspection');
  attest(f, replacement, 8);
  assert.equal(close(f, 9).state, 'released');
  assert.equal(f.query('unit-coverage', { building: 'alpha' }, 9).items[0].purposes['owner-inspection'].held, 0);
  assert.equal(f.query('holds', { building: 'alpha', active: true }, 9).total, 0);
});

test('incompatible later evidence prevents reopening and old approvals stay withheld', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const first = f.publish();
  const old = f.request('old', 3);
  f.approve(old, 4);
  f.issue(old, 5);
  isolate(f, first, 6);
  const second = f.publish('alpha', 2, first.id, 7);
  inspect(f, second, 9);
  attest(f, second, 10);
  inspect(f, second, 11, 'found-change', (records) => {
    records.find((doc) => doc.id === 'inspection').content.observations = '发现其他情况';
  });
  assert.throws(() => close(f, 12), { code: 'recovery_proof' });
  assert.equal(f.query('review-coverage', { building: 'alpha' }, 12).items.find((row) => row.id === 'inspection').status,
    'different');
  inspect(f, second, 13, 'fresh');
  attest(f, second, 14, 'fresh', 'hold', 'second-attestation');
  close(f, 15);
  assert.throws(() => f.packet(old, 15), { code: 'packet_withheld' });
  const replacement = f.request('new', 16);
  assert.equal(replacement.version, second.id);
});

test('matching holds require separate proof and never reopen another hold', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const first = f.publish();
  isolate(f, first, 3);
  isolate(f, first, 4, 'second-hold', { records: [], units: ['one'] });
  const second = f.publish('alpha', 2, first.id, 5);
  inspect(f, second, 7);
  attest(f, second, 8);
  close(f, 9);
  assert.equal(f.query('holds', { building: 'alpha', active: true }, 9).items[0].id, 'second-hold');
  assert.throws(() => f.request('full-still-blocked', 9), { code: 'selection_blocked' });
  const partial = f.request('may-omit', 9, { allowPartial: true });
  assert.equal(partial.withheld, 2);
  assert.equal(f.query('inspection-report', { inspection: 'site-proof' }, 9).intersection[0].covered.length, 3);
  assert.throws(() => close(f, 10, 'second-hold', 'wrong-close'), { code: 'recovery_proof' });
  attest(f, second, 10, 'site-proof', 'second-hold', 'second-attestation');
  close(f, 11, 'second-hold', 'close-second-hold');
  assert.equal(f.request('full-now', 12).withheld, 0);
});

test('revision impact identifies actual field restrictions and previews without activating', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const first = f.publish();
  const before = f.request('existing', 3);
  f.approve(before, 4);
  const changed = f.submit('next', 'writer', 5, submission('alpha', 2, first.id, (records) => {
    records.find((doc) => doc.id === 'inspection').access = 'technical';
  }));
  const summary = f.query('revision-impact', { version: changed.id }, 5, 'reviewer');
  assert.equal(summary.invalidated, 1);
  assert.equal(summary.items[0].status, 'approved');
  assert.equal(summary.items[0].outcome, 'scope_changed');
  assert.equal(summary.items[0].changes, 1);
  const diff = f.query('compare-revisions', { earlier: first.id, later: changed.id }, 5);
  assert.equal(diff.total, 1);
  assert.equal(diff.items[0].from.access, 'resident');
  assert.equal(diff.items[0].to.access, 'technical');
  assert.equal(f.query('archive', { building: 'alpha' }, 5).active, first.id);
  assert.equal(f.issue(before, 6).count, 3);
});
