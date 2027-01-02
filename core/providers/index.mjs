// The agents the harness can use. Every provider has the same fields, so nobody
// else needs to know which one is running:
//
//   id, label          "claude", "Claude Code"
//   hasCost            whether a session tells what it cost
//   signature          last line of the pull request
//   defaults           model and effort of each role
//   acceptsModel(name) false for a name of another provider
//   refusals(command, { root, protect })  why the agent could not run it, for the doctor
//   binary()           the command; RALPH_AGENT_CMD replaces it
//   session(request)   how to start one step: { args, env }, and, when the stream
//                      has another format, { stream, goOn, close }
//   refine(request)    how to open the interactive session of `tvk refine`
//   readSession(text, model)  quota and result of a session, from its stream
//   probe(model)       the smallest call that tells whether there is quota
//   diagnose(context)  what only this provider can get wrong, as texts for the doctor
//
// The stream has one format, the one of Claude Code: loop.sh, the panel and the
// database read `assistant` and `result` events.
import { agy } from './agy.mjs';
import { claude } from './claude.mjs';

export const PROVIDERS = { [claude.id]: claude, [agy.id]: agy };
export const DEFAULT_PROVIDER = claude.id;

/** Throws when the name is unknown: another agent would be a surprise. */
export function providerOf(name = process.env.RALPH_PROVIDER || DEFAULT_PROVIDER) {
  if (Object.hasOwn(PROVIDERS, name)) return PROVIDERS[name];
  throw new Error(`Provedor desconhecido: ${name}. Use ${Object.keys(PROVIDERS).join(' ou ')}.`);
}
