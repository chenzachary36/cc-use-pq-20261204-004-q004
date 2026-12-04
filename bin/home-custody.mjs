#!/usr/bin/env node
import { resolve } from 'node:path';
import { localInspection } from '../custody/evidence.mjs';
import { bundle } from '../model/dossier.mjs';
import { Vault } from '../vault/database.mjs';
import { input, intake } from '../vault/input.mjs';
import { view } from '../custody/inventory.mjs';
import { authorize } from '../model/policy.mjs';
import { comparePacket } from '../release/verification.mjs';
import { compareEmergencyPacket, emergencyPacket } from '../release/emergency.mjs';
import { bytesLimit } from '../vault/archive.mjs';
import { id, need, timestamp } from '../model/value.mjs';
import { download, requestOf } from '../release/workflow.mjs';

const help = `home-custody DB init ACTOR AT REQUEST POLICY.json
home-custody DB stage ACTOR AT REQUEST FOLDER
home-custody DB inspect ACTOR AT REQUEST FOLDER INSPECTION.json
home-custody DB submit ACTOR AT REQUEST OPERATION.json
home-custody DB query ACTOR AT QUERY.json
home-custody DB history ACTOR AT POSITION QUERY.json
home-custody DB packet ACTOR AT REQUEST
home-custody DB emergency-packet ACTOR AT CREDENTIAL
home-custody DB audit ACTOR
home-custody DB rebuild ACTOR
home-custody DB log ACTOR AFTER LIMIT
home-custody DB check-packet ACTOR AT PACKET.json
home-custody DB check-emergency-packet ACTOR AT EMERGENCY-PACKET.json
home-custody DB archive ACTOR POSITION
home-custody DB restore ACTOR ARCHIVE.json CHECKPOINT.json`;

function arity(args, count) {
  need(args.length === count, 'arguments', '参数数量有误，请用 --help');
}

function integer(token) {
  need(/^\d{1,16}$/.test(token ?? ''), 'arguments', '需要整数');
  return Number(token);
}

function dispatch(db, command, actor, args) {
  id(actor, '经办人');
  switch (command) {
    case 'init':
    case 'stage':
    case 'submit': {
      arity(args, 3);
      const [at, request, file] = args;
      const value = command === 'stage' ? intake(file) : input(file);
      const operation = command === 'init' ? { type: 'initialize', policy: value } : value;
      need(command !== 'submit' || !['initialize', 'stage', 'inspect'].includes(operation?.type), 'dedicated_command',
        '此操作须用独立入口');
      return db.submit(request, actor, at, operation);
    }
    case 'inspect': {
      arity(args, 4);
      const [at, request, folder, file] = args;
      const { manifest, records } = intake(folder);
      return db.submit(request, actor, at, localInspection(bundle({ manifest, records }), input(file)));
    }
    case 'query': {
      arity(args, 2);
      const [at, file] = args;
      const query = input(file);
      return db.transaction(() => view(db.read(), actor, at, query));
    }
    case 'history': {
      arity(args, 3);
      const [at, position, file] = args;
      const past = db.history(integer(position));
      return { through: past.position, data: view(past.state, actor, at, input(file)) };
    }
    case 'packet': {
      arity(args, 2);
      const [at, request] = args;
      const time = timestamp(at);
      return db.transaction(() => {
        const value = db.read();
        need(value && time >= value.time, 'view_time', '只能按当前资料取出移交包');
        return download(value, actor, requestOf(value, request), time);
      });
    }
    case 'check-packet': {
      arity(args, 2);
      const time = timestamp(args[0]);
      const packet = input(args[1]);
      return db.transaction(() => {
        const state = db.read();
        need(state && time >= state.time, 'view_time', '只能按当前台账复核移交包');
        return comparePacket(state, actor, packet, time);
      });
    }
    case 'emergency-packet': {
      arity(args, 2);
      const time = timestamp(args[0]);
      return db.transaction(() => {
        const state = db.read();
        need(state && time >= state.time, 'view_time', '只能按当前台账取出应急告知');
        return emergencyPacket(state, actor, args[1]);
      });
    }
    case 'check-emergency-packet': {
      arity(args, 2);
      const time = timestamp(args[0]);
      const packet = input(args[1]);
      return db.transaction(() => {
        const state = db.read();
        need(state && time >= state.time, 'view_time', '只能按当前台账复核应急告知包');
        return compareEmergencyPacket(state, actor, packet, time);
      });
    }
    case 'archive':
      arity(args, 1);
      return db.archive(integer(args[0]), actor);
    case 'restore':
      arity(args, 2);
      return db.restore(actor, input(args[0], bytesLimit), input(args[1]));
    case 'audit':
    case 'rebuild':
      arity(args, 0);
      return db.audit(command === 'rebuild', actor);
    case 'log':
      arity(args, 2);
      return db.transaction(() => {
        const state = db.read();
        need(state, 'initialize_first', '尚未初始化');
        for (const building of Object.keys(state.policy.buildings)) {
          authorize(state.policy, actor, 'audit', building);
        }
        return { items: db.recent(integer(args[0]), integer(args[1])) };
      });
    default:
      need(false, 'arguments', '未知命令，请用 --help');
  }
}

function main([file, command, actor, ...args]) {
  if (!file || file === '--help') {
    console.log(help);
    return;
  }
  process.umask(0o077);
  const db = new Vault(resolve(file));
  try {
    const output = dispatch(db, command, actor, args);
    console.log(JSON.stringify(output));
    if (output.status === 'projection_mismatch') process.exitCode = 2;
  } finally {
    db.close();
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(JSON.stringify({ code: error.code ?? 'failed', message: error.message }) + '\n');
  process.exitCode = 1;
}
