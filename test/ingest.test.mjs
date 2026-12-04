import assert from 'node:assert/strict';
import { linkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { policy, submission, useFolder, writeIntake } from '../examples/data.mjs';
import { plan } from '../model/policy.mjs';
import { bundle } from '../model/dossier.mjs';
import { intake, readFile } from '../vault/input.mjs';
import { setup } from './setup.mjs';

test('policy requires different in-scope people to complete each approval', () => {
  const raw = policy();
  assert.equal(plan(raw).staff['north-public'].purposes[0], 'public-notice');
  const deprived = structuredClone(raw);
  deprived.staff = deprived.staff.filter(({ id }) => id !== 'approver');
  assert.throws(() => plan(deprived), { code: 'purpose_coverage' });
  const unknown = structuredClone(raw);
  unknown.staff[0].buildings = ['another'];
  assert.throws(() => plan(unknown), { code: 'building' });
  const noCustody = structuredClone(raw);
  noCustody.staff.find(({ id }) => id === 'custodian').buildings = ['alpha'];
  assert.throws(() => plan(noCustody), { code: 'uncovered_building' });
});

test('classification protects individual records even when an intake marks them public', () => {
  const { manifest, records } = submission();
  const result = bundle({ manifest, records });
  assert.deepEqual(result.records.map(({ id, access }) => [id, access]), [
    ['contact', 'resident'], ['general', 'public'], ['inspection', 'resident'],
    ['repair', 'technical'], ['structure', 'technical'],
  ]);
  const reordered = bundle({ manifest: { ...manifest, files: [...manifest.files].reverse() },
    records: [...records].reverse() });
  assert.equal(reordered.digest, result.digest);
  const stricter = structuredClone(records);
  stricter.find(({ id }) => id === 'general').access = 'technical';
  assert.notEqual(bundle({ manifest, records: stricter }).digest, result.digest);
});

test('root intake rejects unexpected files, symlinks and multi-link material', () => {
  useFolder((base) => {
    const root = join(base, 'root');
    writeIntake(root, submission());
    assert.equal(intake(root).records.length, 5);
    const alien = join(base, 'other.json');
    writeFileSync(alien, '{}');
    const alias = join(root, 'general.json');
    rmSync(alias);
    symlinkSync(alien, alias);
    assert.throws(() => intake(root), { code: 'file_kind' });
    rmSync(alias);
    linkSync(alien, alias);
    assert.throws(() => intake(root), { code: 'file_kind' });
    rmSync(alias);
    const raw = submission().records[0];
    writeFileSync(alias, JSON.stringify(raw));
    writeFileSync(join(root, 'unlisted.json'), '{}');
    assert.throws(() => intake(root), { code: 'directory_contents' });
    rmSync(join(root, 'unlisted.json'));
    assert.equal(intake(root).manifest.building, 'alpha');
    const rootAlias = join(base, 'root-alias');
    symlinkSync(root, rootAlias);
    assert.throws(() => intake(rootAlias), { code: 'intake_directory' });
  });
});

test('file reader rejects oversize and non-UTF-8 JSON before use', () => {
  useFolder((root) => {
    const file = join(root, 'sample.json');
    writeFileSync(file, ' '.repeat(65) + '{}');
    assert.throws(() => readFile(file, 64), { code: 'input_size' });
    writeFileSync(file, Buffer.from([0x22, 0xff, 0x22]));
    assert.throws(() => readFile(file), { code: 'json_input' });
    writeFileSync(file, Buffer.from('{"value":"资料"}'));
    assert.deepEqual(readFile(file), { value: '资料' });
  });
});

test('manifest mismatch and invalid typed fields do not create an intake record', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const invalid = submission();
  invalid.manifest.files[0] = 'elsewhere.json';
  assert.throws(() => f.submit('wrong-file', 'writer', 1, invalid), { code: 'inventory' });
  const foreign = submission();
  foreign.records[1].unit = 'unknown';
  assert.throws(() => f.submit('wrong-unit', 'writer', 1, foreign), { code: 'foreign_record' });
  const extra = submission();
  extra.records[0].content.private = '禁止混入';
  assert.throws(() => f.submit('extra-field', 'writer', 1, extra), { code: 'unknown_field' });
  const noSummary = submission('alpha', 1, null, (docs) => docs.splice(0, 1));
  assert.throws(() => f.submit('no-overview', 'writer', 1, noSummary), { code: 'missing_summary' });
  assert.equal(f.db.audit(false, 'auditor').through, 1);
  assert.equal(f.query('archive', { building: 'alpha' }, 1).total, 0);
});

test('staged alternatives cannot replace an already updated head', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const original = f.publish();
  const second = f.submit('second', 'writer', 3, submission('alpha', 2, original.id));
  const competing = f.submit('competing', 'writer', 4, submission('alpha', 3, original.id));
  const check = { type: 'review', version: second.id, digest: second.digest, decision: 'accept', note: '复核' };
  assert.throws(() => f.submit('same-person', 'writer', 4, check), { code: 'independence' });
  assert.throws(() => f.submit('wrong-digest', 'reviewer', 4, { ...check, digest: 'f'.repeat(64) }),
    { code: 'version_digest' });
  f.submit('review-second', 'reviewer', 5, check);
  assert.throws(() => f.submit('review-competing', 'reviewer', 5, { ...check,
    version: competing.id, digest: competing.digest }), { code: 'parent_changed' });
  assert.equal(f.query('archive', { building: 'alpha' }, 5).active, second.id);
  assert.equal(f.query('version', { version: original.id }, 5).state, 'superseded');
  assert.equal(f.query('version', { version: competing.id }, 5).state, 'staged');
});
