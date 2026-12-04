import { bundle, revisionChanges } from '../model/dossier.mjs';
import { authorize, buildingOf } from '../model/policy.mjs';
import { digest, id, need, object, own, text } from '../model/value.mjs';

export function versionOf(state, code) {
  const version = own(state.versions, id(code, '档案'));
  need(version, 'version_missing', '找不到指定档案');
  return version;
}

export function current(state, building) {
  const code = own(state.active, building);
  return code ? versionOf(state, code) : null;
}

export function stage(state, actor, raw, context) {
  object(raw, ['type', 'manifest', 'records']);
  const content = bundle({ manifest: raw.manifest, records: raw.records });
  const building = buildingOf(state.policy, content.building);
  authorize(state.policy, actor, 'intake', building.id);
  const previous = current(state, building.id);
  need(content.parent === (previous?.id ?? null), 'parent_changed', '提交的上一版本与现行版本不同');
  need(content.revision > (previous?.revision ?? 0), 'revision_order', '版号须超过现行版本');
  const candidate = {
    ...content, id: context.request, submittedBy: actor, submittedAt: context.time, review: null,
    changes: revisionChanges(previous, content),
  };
  state.versions[candidate.id] = candidate;
  return {
    id: candidate.id, building: candidate.building, digest: candidate.digest,
    revision: candidate.revision, changes: candidate.changes, state: 'staged',
  };
}

export function review(state, actor, raw, context) {
  object(raw, ['type', 'version', 'digest', 'decision', 'note']);
  const candidate = versionOf(state, raw.version);
  authorize(state.policy, actor, 'review', candidate.building);
  need(actor !== candidate.submittedBy, 'independence', '不能自行复核提交的资料');
  need(!candidate.review, 'already_reviewed', '档案已办理过复核');
  need(digest(raw.digest) === candidate.digest, 'version_digest', '复核指向的档案内容不一致');
  const decision = raw.decision;
  need(decision === 'accept' || decision === 'reject', 'decision', '未知复核决定');
  if (decision === 'accept') {
    const previous = current(state, candidate.building);
    need(candidate.parent === (previous?.id ?? null) && candidate.revision > (previous?.revision ?? 0),
      'parent_changed', '现行资料已更换，请重新送审');
    state.active[candidate.building] = candidate.id;
  }
  candidate.review = { actor, time: context.time, decision, note: text(raw.note, '复核备注') };
  return {
    id: candidate.id, building: candidate.building, state: decision === 'accept' ? 'active' : 'rejected',
    digest: candidate.digest, previous: candidate.parent,
  };
}

export function detail(state, version) {
  return {
    id: version.id, building: version.building, revision: version.revision,
    digest: version.digest, parent: version.parent, stages: version.changes,
    units: version.units.length, records: version.records.length,
    submittedBy: version.submittedBy, submittedAt: version.submittedAt, review: version.review,
    state: state.active[version.building] === version.id ? 'active' :
      version.review?.decision === 'accept' ? 'superseded' :
        version.review?.decision === 'reject' ? 'rejected' : 'staged',
  };
}
