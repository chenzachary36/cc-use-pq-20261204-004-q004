import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { at } from '../examples/data.mjs';
import { setup } from './setup.mjs';
import { compareEmergencyPacket, emergencyPacket } from '../release/emergency.mjs';
import { fingerprint, timestamp } from '../model/value.mjs';

const bulletin = [
  { area: 'facade', closed: true, check: 'needs-review', message: '作业面封闭' },
  { area: 'common-area', closed: true, check: 'needs-review' },
  { area: 'lift', closed: false, check: 'passed', message: '电梯正常' },
];

function registerInput(overrides = {}) {
  return {
    type: 'register-emergency', building: 'alpha', title: '夜间排险告知',
    basis: 'night-basis-1', bulletin,
    fields: ['area', 'closed', 'check'], areas: ['facade', 'common-area', 'lift'],
    expires: at(40), note: '最低限度指引', ...overrides,
  };
}

function packetOf(f, credential, minute, actor = 'duty-night') {
  return f.db.transaction(() => emergencyPacket(f.db.read(), actor, credential));
}

function checkOf(f, raw, minute, actor = 'auditor') {
  return f.db.transaction(() =>
    compareEmergencyPacket(f.db.read(), actor, raw, timestamp(at(minute))));
}

function happyChain(f, { registerMinute = 10, claimActor = 'duty-night' } = {}) {
  f.publish();
  const reg = f.submit('emg-reg', 'custodian', registerMinute, registerInput());
  const appr = f.submit('emg-appr', 'approver', registerMinute + 1, {
    type: 'approve-emergency', event: reg.id, scope: reg.proposal,
    decision: 'accept', note: '独立核准',
  });
  const claim = f.submit('emg-claim', claimActor, registerMinute + 2, {
    type: 'claim-emergency', credential: appr.credential, note: '值班领取',
  });
  return { reg, appr, claim };
}

test('emergency packet projects only approved synthetic public fields and stays digest-bound', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const chain = happyChain(f);
  const packet = packetOf(f, chain.appr.credential, 12);
  assert.equal(packet.kind, 'emergency-notice');
  assert.equal(packet.digest, chain.claim.packetId);
  assert.deepEqual(packet.fields, ['area', 'closed', 'check']);
  assert.deepEqual(packet.areas, ['facade', 'lift', 'common-area']);
  assert.deepEqual(packet.records.map((row) => row.area), ['facade', 'lift', 'common-area']);
  for (const row of packet.records) {
    assert.deepEqual(Object.keys(row).sort(), ['area', 'check', 'closed']);
    assert.equal(Object.hasOwn(row, 'message'), false);
  }
  assert.equal(packet.records[0].closed, true);
  assert.equal(packet.records[0].check, 'needs-review');
  const checked = checkOf(f, packet, 12);
  assert.equal(checked.availability, 'usable');
  assert.equal(checked.current, true);
  assert.equal(checked.items, 3);

  const tampered = structuredClone(packet);
  tampered.records[0].closed = false;
  assert.throws(() => checkOf(f, tampered, 12), { code: 'packet_digest' });
  const { digest: original, ...draft } = tampered;
  tampered.digest = fingerprint(draft);
  assert.throws(() => checkOf(f, tampered, 12), { code: 'packet_not_issued' });
  assert.equal(original, chain.claim.packetId);
});

test('registration validates vocabulary, scope and the short window', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.publish();
  assert.throws(() => f.submit('bad-window-long', 'custodian', 10,
    registerInput({ expires: at(131) })), { code: 'window_limit' });
  assert.throws(() => f.submit('bad-window-past', 'custodian', 10,
    registerInput({ expires: at(9) })), { code: 'window_order' });
  assert.throws(() => f.submit('bad-field', 'custodian', 10,
    registerInput({ fields: ['area', 'secret'] })), { code: 'choice' });
  assert.throws(() => f.submit('no-area-field', 'custodian', 10,
    registerInput({ fields: ['closed'] })), { code: 'field_scope' });
  assert.throws(() => f.submit('foreign-area', 'custodian', 10,
    registerInput({ areas: ['foundation'] })), { code: 'area_scope' });
  assert.throws(() => f.submit('dup-area', 'custodian', 10,
    registerInput({ areas: ['facade', 'facade'] })), { code: 'duplicate' });
  assert.throws(() => f.submit('unknown-building', 'custodian', 10,
    registerInput({ building: 'gamma' })), { code: 'building' });
  // 恰好两小时的窗口允许。
  const edge = f.submit('window-edge', 'custodian', 10, registerInput({ expires: at(130) }));
  assert.equal(edge.windowMinutes, 120);
});

test('approval needs an independent in-scope approver and a matching scope digest', (t) => {
  // 让登记人同时具备核准职责，才能越过角色门验证独立审批约束本身。
  const f = setup(':memory:', (raw) => {
    raw.staff.find((person) => person.id === 'custodian').roles.push('approve');
  });
  t.after(() => f.db.close());
  f.publish();
  const reg = f.submit('emg-reg', 'custodian', 10, registerInput());
  assert.throws(() => f.submit('appr-self', 'custodian', 11, {
    type: 'approve-emergency', event: reg.id, scope: reg.proposal, decision: 'accept', note: 'x',
  }), { code: 'independence' });
  assert.throws(() => f.submit('appr-wrong-digest', 'approver', 11, {
    type: 'approve-emergency', event: reg.id, scope: '0'.repeat(64), decision: 'accept', note: 'x',
  }), { code: 'scope_digest' });
  assert.throws(() => f.submit('appr-no-role', 'north-public', 11, {
    type: 'approve-emergency', event: reg.id, scope: reg.proposal, decision: 'accept', note: 'x',
  }), { code: 'out_of_scope' });
  const rejected = f.submit('emg-reg-2', 'custodian', 10,
    registerInput({ title: '另一事件', basis: 'b2' }));
  const reject = f.submit('appr-reject', 'approver', 11, {
    type: 'approve-emergency', event: rejected.id, scope: rejected.proposal,
    decision: 'reject', note: '依据不足',
  });
  assert.equal(reject.state, 'rejected');
  assert.equal(f.query('emergency', { event: rejected.id }, 12).review.decision, 'reject');
  const approved = f.submit('appr-ok', 'approver', 11, {
    type: 'approve-emergency', event: reg.id, scope: reg.proposal, decision: 'accept', note: '核准',
  });
  assert.equal(approved.state, 'issued');
  assert.throws(() => f.submit('claim-no-role', 'requester', 12, {
    type: 'claim-emergency', credential: approved.credential, note: 'x',
  }), { code: 'out_of_scope' });
  f.submit('claim-ok', 'duty-night', 12, {
    type: 'claim-emergency', credential: approved.credential, note: '领取',
  });
  assert.throws(() => f.submit('claim-dup', 'duty-day', 13, {
    type: 'claim-emergency', credential: approved.credential, note: '重复',
  }), { code: 'credential_claimed' });
  assert.throws(() => f.submit('claim-missing', 'duty-night', 13, {
    type: 'claim-emergency', credential: 'ghost-cred', note: 'x',
  }), { code: 'credential_missing' });
});

test('global quarantine keeps ordinary export blocked but never blocks the synthetic emergency notice', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.publish();
  f.submit('hold-global', 'custodian', 3, {
    type: 'quarantine', version: 'alpha-1', reason: '整楼隔离', records: [], units: [], global: true,
  });
  const chain = happyChain(f);
  const packet = packetOf(f, chain.appr.credential, 12);
  assert.equal(packet.records.length, 3);
  assert.throws(() => f.submit('ordinary-public-blocked', 'north-public', 13, {
    type: 'request-export', building: 'alpha', purpose: 'public-notice', unit: null,
    allowPartial: false, expires: at(100), note: '普通公告',
  }), { code: 'selection_blocked' });
  const holds = f.query('holds', { building: 'alpha', active: true }, 13);
  assert.equal(holds.total, 1);
  assert.equal(holds.items[0].global, true);
  const detail = f.query('emergency', { event: chain.reg.id }, 13, 'duty-night');
  assert.equal(detail.credentials[0].availability, 'usable');
  assert.equal(f.db.audit(false, 'auditor').status, 'verified');
});

test('narrowing keeps claimed delivery frozen and stops unclaimed prior credentials', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const chain = happyChain(f);
  const originalPacket = packetOf(f, chain.appr.credential, 12);

  const narrow = f.submit('emg-narrow', 'approver', 18, {
    type: 'narrow-emergency', event: chain.reg.id,
    fields: ['area', 'closed', 'check'], areas: ['facade', 'common-area'],
    expires: at(26), basis: '电梯区域解除', note: '缩小',
  });
  assert.deepEqual(narrow.historical, [chain.appr.credential]);
  assert.deepEqual(narrow.stopped, []);

  const afterNarrow = f.query('emergency', { event: chain.reg.id }, 19, 'duty-day');
  const availability = Object.fromEntries(afterNarrow.credentials.map((row) => [row.id, row.availability]));
  assert.equal(availability[chain.appr.credential], 'historical');
  assert.equal(availability[narrow.credential], 'claimable');

  const frozen = packetOf(f, chain.appr.credential, 19, 'auditor');
  assert.equal(frozen.digest, originalPacket.digest);
  assert.deepEqual(frozen.records.map((row) => row.area), ['facade', 'lift', 'common-area']);
  assert.equal(checkOf(f, frozen, 19, 'auditor').availability, 'historical');

  f.submit('claim-c2', 'duty-day', 20, {
    type: 'claim-emergency', credential: narrow.credential, note: '白班领取',
  });
  const narrowerPacket = packetOf(f, narrow.credential, 20, 'duty-day');
  assert.deepEqual(narrowerPacket.records.map((row) => row.area), ['facade', 'common-area']);
  assert.equal(checkOf(f, narrowerPacket, 20, 'duty-day').availability, 'usable');

  // 缩小操作自身的边界：不得扩大字段/区域/窗口，且必须真的缩小。
  assert.throws(() => f.submit('narrow-expand-area', 'approver', 21, {
    type: 'narrow-emergency', event: chain.reg.id,
    fields: ['area', 'closed', 'check'], areas: ['facade', 'lift'],
    expires: at(25), basis: 'x', note: 'x',
  }), { code: 'narrow_areas' });
  assert.throws(() => f.submit('narrow-expand-fields', 'approver', 21, {
    type: 'narrow-emergency', event: chain.reg.id,
    fields: ['area', 'closed', 'check', 'message'], areas: ['facade', 'common-area'],
    expires: at(25), basis: 'x', note: 'x',
  }), { code: 'narrow_fields' });
  assert.throws(() => f.submit('narrow-longer-window', 'approver', 21, {
    type: 'narrow-emergency', event: chain.reg.id,
    fields: ['area', 'closed', 'check'], areas: ['facade', 'common-area'],
    expires: at(40), basis: 'x', note: 'x',
  }), { code: 'narrow_window' });
  assert.throws(() => f.submit('narrow-no-change', 'approver', 21, {
    type: 'narrow-emergency', event: chain.reg.id,
    fields: ['area', 'closed', 'check'], areas: ['facade', 'common-area'],
    expires: at(25), basis: 'x', note: 'x',
  }), { code: 'narrow_scope' });
  const stillTwo = f.query('emergency', { event: chain.reg.id }, 22);
  assert.equal(stillTwo.credentials.length, 2);
});

test('narrowing automatically stops credentials that were never claimed', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.publish();
  const reg = f.submit('emg-b-reg', 'custodian', 10, registerInput({ title: '未领事件' }));
  const appr = f.submit('emg-b-appr', 'approver', 11, {
    type: 'approve-emergency', event: reg.id, scope: reg.proposal, decision: 'accept', note: '核准',
  });
  const narrow = f.submit('emg-b-narrow', 'approver', 18, {
    type: 'narrow-emergency', event: reg.id, fields: ['area', 'closed'],
    areas: ['facade', 'common-area'], expires: at(26), basis: '范围缩小', note: '缩小',
  });
  assert.deepEqual(narrow.stopped, [appr.credential]);
  assert.throws(() => f.submit('claim-stopped-old', 'duty-night', 19, {
    type: 'claim-emergency', credential: appr.credential, note: 'x',
  }), { code: 'credential_stopped' });
  f.submit('claim-new', 'duty-night', 20, {
    type: 'claim-emergency', credential: narrow.credential, note: '领取新凭据',
  });
  assert.equal(packetOf(f, narrow.credential, 20).records.length, 2);
});

test('custodian can stop an unclaimed credential but never a delivered one', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.publish();
  const reg = f.submit('emg-c-reg', 'custodian', 10, registerInput({ title: '手动停止' }));
  const appr = f.submit('emg-c-appr', 'approver', 11, {
    type: 'approve-emergency', event: reg.id, scope: reg.proposal, decision: 'accept', note: '核准',
  });
  const stopped = f.submit('emg-c-stop', 'custodian', 12, {
    type: 'stop-emergency-credential', credential: appr.credential, note: '依据撤销',
  });
  assert.equal(stopped.state, 'stopped');
  assert.throws(() => f.submit('stop-again', 'custodian', 13, {
    type: 'stop-emergency-credential', credential: appr.credential, note: '再停',
  }), { code: 'already_stopped' });
  assert.throws(() => f.submit('claim-after-stop', 'duty-night', 13, {
    type: 'claim-emergency', credential: appr.credential, note: 'x',
  }), { code: 'credential_stopped' });

  const chain = happyChain(f, { registerMinute: 20 });
  assert.throws(() => f.submit('stop-delivered', 'custodian', 24, {
    type: 'stop-emergency-credential', credential: chain.appr.credential, note: '试图停止已交付',
  }), { code: 'credential_delivered' });
});

test('window closure turns a claimed credential historical while the frozen packet stays retrievable', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.publish();
  const reg = f.submit('emg-e-reg', 'custodian', 10,
    registerInput({ expires: at(15), title: '短窗口' }));
  const appr = f.submit('emg-e-appr', 'approver', 11, {
    type: 'approve-emergency', event: reg.id, scope: reg.proposal, decision: 'accept', note: '核准',
  });
  f.submit('emg-e-claim', 'duty-night', 12, {
    type: 'claim-emergency', credential: appr.credential, note: '领取',
  });
  assert.equal(checkOf(f, packetOf(f, appr.credential, 12), 12).availability, 'usable');
  const lateCheck = checkOf(f, packetOf(f, appr.credential, 16, 'auditor'), 16);
  assert.equal(lateCheck.availability, 'historical');
  assert.equal(lateCheck.current, false);
  const frozen = packetOf(f, appr.credential, 16, 'auditor');
  assert.equal(frozen.records.length, 3);

  const f2 = setup();
  t.after(() => f2.db.close());
  f2.publish();
  const reg2 = f2.submit('emg-x-reg', 'custodian', 10, registerInput({ expires: at(12) }));
  const appr2 = f2.submit('emg-x-appr', 'approver', 11, {
    type: 'approve-emergency', event: reg2.id, scope: reg2.proposal, decision: 'accept', note: '核准',
  });
  assert.throws(() => f2.submit('claim-expired', 'duty-night', 13, {
    type: 'claim-emergency', credential: appr2.credential, note: '晚到',
  }), { code: 'window_expired' });
});

test('emergency views enforce read scope and list events with availability counts', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  const chain = happyChain(f);
  assert.throws(() => f.query('emergency', { event: chain.reg.id }, 12, 'north-public'),
    { code: 'out_of_scope' });
  const own = f.query('emergency', { event: chain.reg.id }, 12, 'duty-night');
  assert.equal(own.id, chain.reg.id);
  assert.equal(own.credentials.length, 1);
  const list = f.query('emergencies', { building: 'alpha' }, 12, 'duty-day');
  assert.equal(list.total, 1);
  assert.equal(list.items[0].availability.usable, 1);
  const one = f.query('emergency-credential', { credential: chain.appr.credential }, 12, 'auditor');
  assert.equal(one.notice.length, 3);
  assert.throws(() => f.query('emergency', { event: 'nope' }, 12), { code: 'emergency_missing' });
  assert.equal(f.db.audit(false, 'auditor').status, 'verified');
});

test('the CLI emergency acceptance scenario completes and audits verified', (t) => {
  const cli = fileURLToPath(new URL('../examples/emergency.mjs', import.meta.url));
  const child = spawnSync(process.execPath, [cli], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const summary = JSON.parse(child.stdout);
  assert.equal(summary.audit.status, 'verified');
  assert.equal(summary.shiftHandover['emg-approve-01'], 'historical');
  assert.equal(summary.shiftHandover['emg-narrow-01'], 'usable');
  assert.equal(summary.oldDeliveryAfterShrink.equalsOriginal, true);
  assert.equal(summary.unclaimedStop.claimCode, 'credential_stopped');
  assert.equal(summary.quarantine.global, true);
  assert.equal(summary.quarantine.ordinaryBlockedAt28, 'selection_blocked');
  assert.equal(summary.recovery.release, 'released');
  assert.deepEqual(summary.recovery.normalNoticeRecords, ['general']);
});
