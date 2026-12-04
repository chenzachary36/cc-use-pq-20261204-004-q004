import { inspect } from '../custody/evidence.mjs';
import { attest, quarantine, releaseHold } from '../custody/holds.mjs';
import { review, stage } from '../custody/versions.mjs';
import { plan } from '../model/policy.mjs';
import { id, need, object, own, timestamp } from '../model/value.mjs';
import { recordDelivery } from '../release/handover.mjs';
import { approveExport, cancelExport, issue, requestExport } from '../release/workflow.mjs';
import {
  approveEmergency, claimEmergency, narrowEmergency, registerEmergency,
  stopEmergencyCredential,
} from '../release/emergency.mjs';

const operations = {
  stage, review, quarantine, attest, inspect, 'release-hold': releaseHold,
  'request-export': requestExport, 'approve-export': approveExport, issue, 'record-delivery': recordDelivery, 'cancel-export': cancelExport,
  'register-emergency': registerEmergency, 'approve-emergency': approveEmergency,
  'claim-emergency': claimEmergency, 'narrow-emergency': narrowEmergency,
  'stop-emergency-credential': stopEmergencyCredential,
};

export function apply(previous, entry) {
  const time = timestamp(entry.at);
  const actor = id(entry.actor, '人员');
  const request = id(entry.request, '登记编号');
  const raw = entry.input;
  if (!previous) {
    object(raw, ['type', 'policy']);
    need(raw.type === 'initialize', 'initialize_first', '先登记受信的档案职责范围');
    const policy = plan(raw.policy);
    need(own(policy.staff, actor)?.roles.includes('audit'),
      'initialize_actor', '初始化人须具有审计职责');
    const state = { policy, time, versions: {}, active: {}, holds: {}, requests: {}, inspections: {}, transfers: {}, transferRefs: {}, emergencies: {}, emergencyCredentials: {} };
    return { state, answer: {
      state: 'initialized', authority: policy.authority, buildings: Object.keys(policy.buildings).length,
    } };
  }
  need(time >= previous.time, 'time_order', '登记时刻不能回退');
  need(raw && typeof raw === 'object' && !Array.isArray(raw), 'operation', '无效办理材料');
  const operation = own(operations, raw.type);
  need(operation, 'operation', '未知办理事项');
  const answer = operation(previous, actor, raw, { request, time, position: entry.position });
  previous.time = time;
  return { state: previous, answer };
}
