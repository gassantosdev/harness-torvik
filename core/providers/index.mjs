// The agents the harness can use. Every provider has the same fields, so nobody
// else needs to know which one is running:
//
//   id, label          "claude", "Claude Code"
//   binary()           the command; RALPH_AGENT_CMD replaces it
//   session(request)   how to start one step: { args, env }
//   refine(request)    how to open the interactive session of `tvk refine`
//   readSession(text)  quota and result of a session, from its stream
//   probe(model)       the smallest call that tells whether there is quota
//   diagnose(context)  what only this provider can get wrong, for the doctor
//
// The stream has one format, the one of Claude Code: loop.sh, the panel and the
// database read `assistant` and `result` events.
import { claude } from './claude.mjs';

export const PROVIDERS = { [claude.id]: claude };
export const DEFAULT_PROVIDER = claude.id;

/** Throws when the name is unknown: another agent would be a surprise. */
export function providerOf(name = process.env.RALPH_PROVIDER || DEFAULT_PROVIDER) {
  if (Object.hasOwn(PROVIDERS, name)) return PROVIDERS[name];
  throw new Error(`Provedor desconhecido: ${name}. Use ${Object.keys(PROVIDERS).join(' ou ')}.`);
}
