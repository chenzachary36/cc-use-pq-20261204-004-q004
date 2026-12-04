import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { at, policy, submission, useFolder, writeIntake } from './data.mjs';

const cli = fileURLToPath(new URL('../bin/home-custody.mjs', import.meta.url));

useFolder((root) => {
  const db = join(root, 'archive.sqlite');
  function run(command, actor, args, input, expected = 0) {
    const child = spawnSync(process.execPath, [cli, db, command, actor, ...args], {
      encoding: 'utf8', input: input === undefined ? undefined : JSON.stringify(input),
    });
    assert.equal(child.status, expected, child.stderr);
    return JSON.parse(expected === 0 ? child.stdout : child.stderr.trim().split('\n')[0]);
  }
  function submit(request, actor, minute, input, expected = 0) {
    return run('submit', actor, [at(minute), request, '-'], input, expected);
  }
  const archive = (revision, parent, minute) => {
    const source = join(root, 'bundle-' + revision);
    const version = 'version-' + revision;
    writeIntake(source, submission('alpha', revision, parent));
    const staged = run('stage', 'writer', [at(minute), version, source]);
    submit('review-' + revision, 'reviewer', minute + 1, {
      type: 'review', version, digest: staged.digest, decision: 'accept', note: '核对档案',
    });
    return { source, version, digest: staged.digest };
  };
  const request = (code, minute) => submit(code, 'requester', minute, {
    type: 'request-export', building: 'alpha', unit: 'one', purpose: 'owner-inspection',
    allowPartial: false, expires: at(100), note: '分户现场查验',
  });
  const approve = (ticket, minute) => submit('approve-' + ticket.id, 'approver', minute, {
    type: 'approve-export', request: ticket.id, selection: ticket.selection, decision: 'accept', note: '确认用途及边界',
  });

  run('init', 'auditor', [at(0), 'initialize', '-'], policy());
  archive(1, null, 1);
  const first = request('first', 3);
  approve(first, 4);
  const issued = submit('issue-first', 'requester', 5, { type: 'issue', request: first.id });
  const packet = run('packet', 'requester', [at(5), first.id]);
  assert.equal(packet.digest, issued.packetId);
  assert.deepEqual(packet.records.map((doc) => doc.id), ['contact', 'general', 'inspection']);
  assert.equal(Object.hasOwn(packet.records[0].content, 'note'), false);
  const receipt = submit('delivery-first', 'custodian', 6, {
    type: 'record-delivery', request: first.id, packet: packet.digest, recipient: 'inspection-team',
    received: at(6), reference: 'bound-receipt', note: '现场核对移交包',
  });
  submit('hold', 'custodian', 7, {
    type: 'quarantine', version: 'version-1', reason: '需复验', records: ['inspection'], units: [], global: false,
  });
  const blocked = run('packet', 'requester', [at(7), first.id], undefined, 1);
  assert.equal(blocked.code, 'packet_withheld');
  const current = run('query', 'auditor', [at(7), '-'], { view: 'exposure', input: { building: 'alpha' } });
  assert.equal(current.totals.affectedByHold, 1);
  const revision = archive(2, 'version-1', 8);
  run('inspect', 'backup', [at(10), 'inspection', revision.source, '-'], {
    version: revision.version, digest: revision.digest, method: '复查现场目录',
  });
  submit('verified', 'reviewer', 11, {
    type: 'attest', hold: 'hold', version: revision.version, digest: revision.digest,
    inspection: 'inspection', note: '隔离材料已核对',
  });
  const release = submit('discharge', 'custodian', 12, { type: 'release-hold', hold: 'hold', note: '解除隔离' });
  const newTicket = request('second', 13);
  approve(newTicket, 14);
  submit('issue-second', 'requester', 15, { type: 'issue', request: newTicket.id });
  const regenerated = run('packet', 'requester', [at(15), newTicket.id]);
  assert.equal(regenerated.version, revision.version);
  const audit = run('audit', 'auditor', []);
  assert.equal(audit.status, 'verified');
  assert.equal(audit.through, 16);
  console.log(JSON.stringify({ issued: issued.count, delivered: receipt.status, blocked: blocked.code,
    affected: current.totals.affectedByHold, recovered: release.state, version: regenerated.version,
    verified: audit.through }));
});
