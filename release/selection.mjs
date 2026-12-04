import { openHolds, blocks } from '../custody/holds.mjs';
import { shareFields, summaryTitle } from '../model/fields.mjs';
import { eligible } from '../model/policy.mjs';
import { compare, fingerprint } from '../model/value.mjs';

function present(doc, purpose) {
  const title = purpose === 'public-notice' ? summaryTitle(doc.content.code) : doc.title;
  const base = { id: doc.id, type: doc.type, title, content: shareFields(doc, purpose) };
  return purpose === 'public-notice' ? base : { ...base, unit: doc.unit };
}

export function selection(state, version, purpose, unit) {
  const holds = openHolds(state, version.building);
  const visible = [];
  const blocked = [];
  for (const doc of version.records) {
    if (!eligible(doc, unit, purpose)) continue;
    const covering = holds.filter((hold) => blocks(hold, doc)).map((hold) => hold.id).sort(compare);
    if (covering.length) blocked.push({ record: doc.id, holds: covering });
    else visible.push(present(doc, purpose));
  }
  return {
    entries: visible, blocked,
    digest: fingerprint({ version: version.id, purpose, unit, entries: visible, blocked }),
  };
}

export function packetFor(request, contents) {
  const body = {
    schema: 1, request: request.id, building: request.building, unit: request.unit,
    purpose: request.purpose, version: request.version, records: contents.entries,
  };
  return { ...body, digest: fingerprint(body) };
}
