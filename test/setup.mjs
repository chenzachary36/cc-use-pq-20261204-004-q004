import { at, policy, submission } from '../examples/data.mjs';
import { view } from '../custody/inventory.mjs';
import { comparePacket } from '../release/verification.mjs';
import { download, requestOf } from '../release/workflow.mjs';
import { timestamp } from '../model/value.mjs';
import { Vault } from '../vault/database.mjs';

export function setup(path = ':memory:', customize = null) {
  const db = new Vault(path);
  const raw = policy();
  customize?.(raw);
  db.submit('initialize', 'auditor', at(0), { type: 'initialize', policy: raw });
  const submit = (code, actor, minute, data) => db.submit(code, actor, at(minute), data);
  function publish(building = 'alpha', revision = 1, parent = null, minute = 1, edit = null) {
    const code = building + '-' + revision;
    const staged = submit(code, 'writer', minute, submission(building, revision, parent, edit));
    submit('review-' + code, 'reviewer', minute + 1, {
      type: 'review', version: code, digest: staged.digest, decision: 'accept', note: '核验',
    });
    return staged;
  }
  function request(code, minute, options = {}, actor = 'requester') {
    return submit(code, actor, minute, {
      type: 'request-export', building: 'alpha', unit: 'one', purpose: 'owner-inspection',
      note: '办理查验', expires: at(100), allowPartial: false, ...options,
    });
  }
  function approve(ticket, minute, options = {}, actor = 'approver') {
    return submit('approve-' + ticket.id, actor, minute, {
      type: 'approve-export', request: ticket.id, selection: ticket.selection, decision: 'accept',
      note: '审批', ...options,
    });
  }
  function issue(ticket, minute) {
    return submit('issue-' + ticket.id, 'requester', minute, { type: 'issue', request: ticket.id });
  }
  function query(verb, query, minute, actor = 'auditor') {
    return db.transaction(() => view(db.read(), actor, at(minute), { view: verb, input: query }));
  }
  function packet(ticket, minute, actor = 'requester') {
    return db.transaction(() => {
      const state = db.read();
      return download(state, actor, requestOf(state, ticket.id), timestamp(at(minute)));
    });
  }
  function check(packet, minute, actor = 'auditor') {
    return db.transaction(() => comparePacket(db.read(), actor, packet, timestamp(at(minute))));
  }
  return { db, submit, publish, request, approve, issue, query, packet, check };
}
