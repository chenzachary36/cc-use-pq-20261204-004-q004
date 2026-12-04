import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at } from '../examples/data.mjs';
import { fingerprint } from '../model/value.mjs';
import { setup } from './setup.mjs';

test('purpose and unit boundaries use structured field selection', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.publish();
  const resident = f.request('resident', 3);
  const repair = f.request('maintenance', 3, { purpose: 'repair-planning' });
  const publicTicket = f.request('public', 3, { purpose: 'public-notice', unit: null });
  for (const ticket of [resident, repair, publicTicket]) f.approve(ticket, 4);
  for (const ticket of [resident, repair, publicTicket]) f.issue(ticket, 5);
  const residentPacket = f.packet(resident, 5);
  assert.deepEqual(residentPacket.records.map((doc) => doc.id), ['contact', 'general', 'inspection']);
  assert.equal(residentPacket.records[0].content.address, '示例前台');
  assert.equal(Object.hasOwn(residentPacket.records[0].content, 'note'), false);
  const repairPacket = f.packet(repair, 5);
  assert.deepEqual(repairPacket.records.map((doc) => doc.id), ['general', 'inspection', 'repair']);
  assert.equal(Object.hasOwn(repairPacket.records[1].content, 'observations'), false);
  assert.equal(repairPacket.records[2].content.steps[0], '现场复测');
  const notice = f.packet(publicTicket, 5);
  assert.deepEqual(notice.records.map((doc) => doc.id), ['general']);
  assert.equal(notice.records[0].title, '查验已完成');
  assert.equal(Object.hasOwn(notice.records[0], 'unit'), false);
  assert.equal(f.check(notice, 5).issued, true);
});

test('independent approval binds selection and only the owner can issue', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.publish();
  assert.throws(() => f.request('foreign-purpose', 3, {}, 'north-public'), { code: 'out_of_scope' });
  assert.throws(() => f.request('public-unit', 3, { purpose: 'public-notice' }), { code: 'unit_scope' });
  assert.throws(() => f.request('lost-unit', 3, { unit: 'three' }), { code: 'unavailable_unit' });
  assert.throws(() => f.request('past', 3, { expires: at(2) }), { code: 'request_expiry' });
  const ticket = f.request('scope', 3);
  assert.throws(() => f.issue(ticket, 4), { code: 'request_not_current' });
  assert.throws(() => f.approve(ticket, 4, {}, 'requester'), { code: 'independence' });
  assert.throws(() => f.approve(ticket, 4, { selection: '0'.repeat(64) }), { code: 'selection_digest' });
  f.approve(ticket, 4);
  assert.throws(() => f.submit('wrong-issuer', 'approver', 5, { type: 'issue', request: ticket.id }),
    { code: 'out_of_scope' });
  f.issue(ticket, 5);
  assert.throws(() => f.packet(ticket, 5, 'auditor'), { code: 'out_of_scope' });
  assert.throws(() => f.query('request', { request: ticket.id }, 5, 'approver'), { code: 'out_of_scope' });
  assert.equal(f.query('request', { request: ticket.id }, 5, 'requester').status, 'exported');
});

test('file integrity and issue registration are independently verified', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.publish();
  const ticket = f.request('owner', 3);
  f.approve(ticket, 4);
  const sent = f.issue(ticket, 5);
  const packageData = f.packet(ticket, 5);
  assert.equal(f.check(packageData, 5).packetId, sent.packetId);
  const damaged = structuredClone(packageData);
  damaged.records[0].title = '另一本';
  assert.throws(() => f.check(damaged, 5), { code: 'packet_digest' });
  const { digest: original, ...draft } = damaged;
  assert.equal(original, sent.packetId);
  damaged.digest = fingerprint(draft);
  assert.throws(() => f.check(damaged, 5), { code: 'packet_not_issued' });
  const unknown = { ...draft, request: 'unknown' };
  assert.throws(() => f.check({ ...unknown, digest: fingerprint(unknown) }, 5), { code: 'request_missing' });
  f.submit('cancel', 'custodian', 6, { type: 'cancel-export', request: ticket.id, note: '现场暂停' });
  assert.throws(() => f.packet(ticket, 6), { code: 'packet_withheld' });
  assert.equal(f.check(packageData, 6).grant, 'cancelled');
  assert.equal(f.check(packageData, 6).current, false);
});

test('current grant expiration preserves packet receipt and prohibits re-issue', (t) => {
  const f = setup();
  t.after(() => f.db.close());
  f.publish();
  const ticket = f.request('persistent-proof', 3, { expires: at(10) });
  f.approve(ticket, 4);
  const issue = f.issue(ticket, 5);
  const packet = f.packet(ticket, 5);
  const handover = { type: 'record-delivery', request: ticket.id, packet: issue.packetId,
    recipient: 'unit-one', received: at(6), reference: 'site-proof', note: '确认版本一致' };
  assert.throws(() => f.submit('bad-evidence', 'custodian', 6, { ...handover, received: at(4) }),
    { code: 'delivery_time' });
  f.submit('proof', 'custodian', 6, handover);
  assert.equal(f.query('handover', { request: ticket.id }, 9).status, 'confirmed');
  assert.equal(f.query('handover', { request: ticket.id }, 10).status, 'confirmed_historical');
  assert.equal(f.check(packet, 10).current, false);
  assert.throws(() => f.submit('second-issue', 'requester', 10, { type: 'issue', request: ticket.id }),
    { code: 'request_not_current' });
  const list = f.query('delivery-list', { building: 'alpha', unit: 'one' }, 10);
  assert.equal(list.totals.confirmed_historical, 1);
  assert.equal(list.items[0].recipient, 'unit-one');
});
