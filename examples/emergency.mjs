import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { at, policy, submission, useFolder, writeIntake } from './data.mjs';

// 应急告知全流程实地办理：登记事件 → 独立核准字段/区域/短窗口 → 值班领取 →
// 缩小范围（已领旧凭据冻结、未领旧凭据停止）→ 下一班核对 → 原隔离仍有效 →
// 普通出包继续被隔离拦截 → 正常复查解除隔离后普通移交恢复。
const cli = fileURLToPath(new URL('../bin/home-custody.mjs', import.meta.url));

useFolder((root) => {
  const db = join(root, 'emergency.sqlite');
  function run(command, actor, args, input, expected = 0) {
    const child = spawnSync(process.execPath, [cli, db, command, actor, ...args], {
      encoding: 'utf8', input: input === undefined ? undefined : JSON.stringify(input),
    });
    assert.equal(child.status, expected, `CLI ${command} ${actor}:\n${child.stderr}\n${child.stdout}`);
    return JSON.parse(expected === 0 ? child.stdout : child.stderr.trim().split('\n')[0]);
  }
  const submit = (request, actor, minute, input, expected = 0) =>
    run('submit', actor, [at(minute), request, '-'], input, expected);
  const query = (view, input, minute, actor = 'auditor') =>
    run('query', actor, [at(minute), '-'], { view, input });
  const archive = (revision, parent, minute, request) => {
    const source = join(root, 'bundle-' + revision);
    const version = 'version-' + revision;
    writeIntake(source, submission('alpha', revision, parent));
    const staged = run('stage', 'writer', [at(minute), version, source]);
    submit('review-' + version, 'reviewer', minute + 1, {
      type: 'review', version, digest: staged.digest, decision: 'accept', note: '核对档案',
    });
    return { source, version, digest: staged.digest };
  };

  run('init', 'auditor', [at(0), 'initialize', '-'], policy());
  archive(1, null, 1);

  // 夜间整楼隔离：全局隔离单，公共公告同样被挡在普通出包之外。
  submit('hold-night', 'custodian', 3, {
    type: 'quarantine', version: 'version-1', reason: '夜间排险，整楼档案隔离',
    records: [], units: [], global: true,
  });
  const blockedAtNight = submit('normal-blocked-night', 'north-public', 4, {
    type: 'request-export', building: 'alpha', purpose: 'public-notice', unit: null,
    allowPartial: false, expires: at(100), note: '隔离期间尝试普通公告出包',
  }, 1);
  assert.equal(blockedAtNight.code, 'selection_blocked');

  // 1) 实际登记应急事件：附带专门合成的公共区域信息（封闭状态 + 核查状态）。
  const registered = submit('emg-register-01', 'custodian', 10, {
    type: 'register-emergency', building: 'alpha',
    title: '夜间外墙排险公共区域应急告知',
    basis: 'night-patrol-20261204-facade',
    bulletin: [
      { area: 'facade', closed: true, check: 'needs-review', message: '外墙作业面封闭，请勿靠近' },
      { area: 'common-area', closed: true, check: 'needs-review' },
      { area: 'lift', closed: false, check: 'passed', message: '电梯运行正常' },
      { area: 'waterproofing', closed: false, check: 'passed' },
    ],
    fields: ['area', 'closed', 'check'],
    areas: ['facade', 'common-area', 'lift'],
    expires: at(30),
    note: '现场负责人需要封闭区域与核查状态的最低限度指引',
  });
  assert.equal(registered.state, 'registered');
  assert.equal(registered.windowMinutes, 20);

  // 2) 独立人员核准：登记人 custodian 与核准人 approver 不同；摘要绑定字段/区域/窗口。
  const approved = submit('emg-approve-01', 'approver', 11, {
    type: 'approve-emergency', event: registered.id, scope: registered.proposal,
    decision: 'accept', note: '仅核准区域、封闭、核查三个公共字段，窗口 20 分钟',
  });
  assert.equal(approved.state, 'issued');
  assert.equal(approved.credential, 'emg-approve-01');

  // 3) 夜班值班人领取新凭据，并以该凭据取得有限告知。
  const claim1 = submit('emg-claim-01', 'duty-night', 12, {
    type: 'claim-emergency', credential: approved.credential, note: '夜班现场负责人领取',
  });
  assert.equal(claim1.state, 'claimed');
  const packet1 = run('emergency-packet', 'duty-night', [at(12), approved.credential]);
  assert.equal(packet1.digest, claim1.packetId);
  assert.equal(packet1.kind, 'emergency-notice');
  assert.deepEqual(packet1.areas, ['facade', 'lift', 'common-area']);
  assert.deepEqual(packet1.records.map((row) => row.area), ['facade', 'lift', 'common-area']);
  assert.deepEqual(Object.keys(packet1.records[0]).sort(), ['area', 'check', 'closed']);
  assert.equal(packet1.records[0].closed, true);
  assert.equal(packet1.records[0].check, 'needs-review');
  assert.equal(Object.hasOwn(packet1.records[0], 'message'), false);
  assert.equal(packet1.records.find((row) => row.area === 'lift').closed, false);
  const packet1Text = JSON.stringify(packet1);
  for (const leaked of ['contact', 'structure', 'owner-contact', '合成联系人', 'observations', 'repair-detail']) {
    assert.equal(packet1Text.includes(leaked), false, '应急告知混入受限内容: ' + leaked);
  }
  const packet1File = join(root, 'emg-c1-packet.json');
  writeFileSync(packet1File, JSON.stringify(packet1));
  const checked1 = run('check-emergency-packet', 'auditor', [at(12), packet1File]);
  assert.equal(checked1.availability, 'usable');
  assert.equal(checked1.current, true);
  assert.equal(checked1.items, 3);

  // 4) 现场依据变化、事件范围缩小：独立核准人改批更窄区域与更短窗口。
  const narrow = submit('emg-narrow-01', 'approver', 18, {
    type: 'narrow-emergency', event: registered.id,
    fields: ['area', 'closed', 'check'], areas: ['facade', 'common-area'],
    expires: at(26),
    basis: '排险复查后电梯区域解除封闭，覆盖缩至两处封闭公共区域',
    note: '移除电梯区域，窗口缩短',
  });
  assert.equal(narrow.state, 'issued');
  assert.deepEqual(narrow.areas, ['facade', 'common-area']);
  assert.deepEqual(narrow.historical, ['emg-approve-01']);
  assert.deepEqual(narrow.stopped, []);

  const handoverAt19 = query('emergency', { event: registered.id }, 19, 'duty-day');
  const beforeShift = Object.fromEntries(handoverAt19.credentials.map((row) => [row.id, row.availability]));
  assert.equal(beforeShift['emg-approve-01'], 'historical');
  assert.equal(beforeShift['emg-narrow-01'], 'claimable');

  // 白班接续：领取缩小后的新凭据并取得新范围告知。
  const claim2 = submit('emg-claim-02', 'duty-day', 20, {
    type: 'claim-emergency', credential: narrow.credential, note: '白班接续领取缩小范围告知',
  });
  assert.equal(claim2.state, 'claimed');
  const packet2 = run('emergency-packet', 'duty-day', [at(20), narrow.credential]);
  assert.equal(packet2.digest, claim2.packetId);
  assert.deepEqual(packet2.records.map((row) => row.area), ['facade', 'common-area']);
  assert.ok(packet2.records.every((row) => row.closed === true));
  const packet2File = join(root, 'emg-c2-packet.json');
  writeFileSync(packet2File, JSON.stringify(packet2));
  const checked2 = run('check-emergency-packet', 'duty-day', [at(20), packet2File]);
  assert.equal(checked2.availability, 'usable');
  assert.equal(checked2.current, true);

  // 旧的已交付凭据仍可由审计取回“当初交付”的那份：范围仍是三处，摘要不变，状态 historical。
  const historicalPacket = run('emergency-packet', 'auditor', [at(20), 'emg-approve-01']);
  assert.equal(historicalPacket.digest, packet1.digest);
  assert.deepEqual(historicalPacket.records.map((row) => row.area), ['facade', 'lift', 'common-area']);
  const checkedHistorical = run('check-emergency-packet', 'auditor', [at(20), packet1File]);
  assert.equal(checkedHistorical.availability, 'historical');
  assert.equal(checkedHistorical.current, false);
  assert.equal(checkedHistorical.packetId, packet1.digest);
  // 非领取人且无审计职责的值班员不能取他人凭据。
  const crossFetch = run('emergency-packet', 'duty-day', [at(20), 'emg-approve-01'], undefined, 1);
  assert.equal(crossFetch.code, 'out_of_scope');
  // 同一凭据不能重复领取。
  const duplicateClaim = submit('emg-claim-dup', 'duty-night', 20, {
    type: 'claim-emergency', credential: narrow.credential, note: '重复领取',
  }, 1);
  assert.equal(duplicateClaim.code, 'credential_claimed');

  // 下一班交接视图：哪份仍可用、哪份只可查当初交付。
  const handover = query('emergency', { event: registered.id }, 21, 'duty-day');
  const handoverMap = Object.fromEntries(handover.credentials.map((row) => [row.id, row.availability]));
  assert.deepEqual(handoverMap, { 'emg-approve-01': 'historical', 'emg-narrow-01': 'usable' });

  // 5) 另一起事件：批准后、领用前由保管员停止旧凭据；领用被拒。
  const registered2 = submit('emg-register-02', 'custodian', 22, {
    type: 'register-emergency', building: 'alpha',
    title: '地下防水复核应急告知', basis: 'basement-check-20261204',
    bulletin: [{ area: 'waterproofing', closed: false, check: 'passed' }],
    fields: ['area', 'check'], areas: ['waterproofing'], expires: at(28), note: '备用事件',
  });
  const approved2 = submit('emg-approve-02', 'approver', 23, {
    type: 'approve-emergency', event: registered2.id, scope: registered2.proposal,
    decision: 'accept', note: '核准单字段短窗口',
  });
  const stopped = submit('emg-stop-02', 'custodian', 24, {
    type: 'stop-emergency-credential', credential: approved2.credential,
    note: '现场依据撤销，旧凭据尚未领用，予以停止',
  });
  assert.equal(stopped.state, 'stopped');
  const stoppedClaim = submit('emg-claim-03', 'duty-night', 25, {
    type: 'claim-emergency', credential: approved2.credential, note: '试图领取已停止凭据',
  }, 1);
  assert.equal(stoppedClaim.code, 'credential_stopped');
  const stopAgain = submit('emg-stop-02-again', 'custodian', 25, {
    type: 'stop-emergency-credential', credential: approved2.credential, note: '重复停止',
  }, 1);
  assert.equal(stopAgain.code, 'already_stopped');
  const list = query('emergencies', { building: 'alpha' }, 26);
  assert.equal(list.total, 2);
  assert.equal(list.items.find((row) => row.id === 'emg-register-02').availability.stopped, 1);

  // 6) 原整楼隔离继续有效；应急授权没有、也不能解除隔离，普通出包仍被拦截。
  const holds = query('holds', { building: 'alpha', active: true }, 27);
  assert.equal(holds.total, 1);
  assert.equal(holds.items[0].id, 'hold-night');
  assert.equal(holds.items[0].global, true);
  const blockedOrdinary = submit('normal-blocked-later', 'north-public', 28, {
    type: 'request-export', building: 'alpha', purpose: 'public-notice', unit: null,
    allowPartial: false, expires: at(100), note: '应急办理后普通公告仍须受隔离约束',
  }, 1);
  assert.equal(blockedOrdinary.code, 'selection_blocked');

  // 7) 恢复普通移交仍走正常复查：新版本接受 → 独立现场复查 → attest → release-hold。
  const revision2 = archive(2, 'version-1', 30);
  const inspection = run('inspect', 'backup', [at(32), 'inspection-v2', revision2.source, '-'], {
    version: revision2.version, digest: revision2.digest, method: '夜间后现场复查目录',
  });
  assert.equal(inspection.matches, 5);
  const attested = submit('attest-night', 'reviewer', 33, {
    type: 'attest', hold: 'hold-night', version: revision2.version, digest: revision2.digest,
    inspection: inspection.id, note: '隔离范围已按新现行版本逐项核对',
  });
  assert.equal(attested.state, 'verified');
  const released = submit('release-night', 'custodian', 34, {
    type: 'release-hold', hold: 'hold-night', note: '正常复查通过，解除整楼隔离，恢复普通移交',
  });
  assert.equal(released.state, 'released');

  // 隔离解除后，普通公开公告出包恢复，内容仍是原档案的约定公开摘要。
  const normalRequest = submit('normal-public', 'north-public', 35, {
    type: 'request-export', building: 'alpha', purpose: 'public-notice', unit: null,
    allowPartial: false, expires: at(100), note: '隔离解除后恢复公告出包',
  });
  submit('approve-normal-public', 'approver', 36, {
    type: 'approve-export', request: 'normal-public', selection: normalRequest.selection,
    decision: 'accept', note: '正常审批恢复',
  });
  const normalIssue = submit('issue-normal-public', 'north-public', 37, {
    type: 'issue', request: 'normal-public',
  });
  const normalPacket = run('packet', 'north-public', [at(38), 'normal-public']);
  assert.equal(normalPacket.digest, normalIssue.packetId);
  assert.deepEqual(normalPacket.records.map((row) => row.id), ['general']);
  assert.equal(normalPacket.records[0].title, '查验已完成');

  const audit = run('audit', 'auditor', []);
  assert.equal(audit.status, 'verified');

  console.log(JSON.stringify({
    event: registered.id,
    approval: approved.credential,
    firstDelivery: { credential: claim1.credential, areas: packet1.records.map((row) => row.area),
      packetId: packet1.digest, at12: checked1.availability },
    narrowing: { credential: narrow.credential, areas: packet2.records.map((row) => row.area),
      oldClaimedKept: narrow.historical, at20New: checked2.availability },
    shiftHandover: handoverMap,
    oldDeliveryAfterShrink: { digest: historicalPacket.digest, equalsOriginal: historicalPacket.digest === packet1.digest,
      areas: historicalPacket.records.map((row) => row.area), checkAt20: checkedHistorical.availability },
    unclaimedStop: { credential: approved2.credential, state: stopped.state, claimCode: stoppedClaim.code },
    quarantine: { activeHolds: holds.total, global: holds.items[0].global,
      ordinaryBlockedAt4: blockedAtNight.code, ordinaryBlockedAt28: blockedOrdinary.code },
    recovery: { attest: attested.state, release: released.state,
      normalNoticeRecords: normalPacket.records.map((row) => row.id) },
    audit: { status: audit.status, through: audit.through },
  }, null, 2));
});
