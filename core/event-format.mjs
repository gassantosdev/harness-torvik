// The format of an event: what the workflow of n8n receives.
import { MAX_TEXT } from './messages.mjs';

/** Of the format. The workflow refuses the ones it does not know. */
export const EVENT_VERSION = 1;
/** They reach also who chose only the important ones. */
export const IMPORTANT = ['harness.configured', 'answer.waiting', 'run.completed', 'run.failed'];
export const EVENT_TYPES = ['run.started', 'phase.completed', 'feature.completed', 'quota.waiting', ...IMPORTANT, 'test'];
/** Twenty titles, and how many are missing. */
const MAX_ITEMS = 21;

const isText = (value) => typeof value === 'string' && value !== '' && value.length <= MAX_TEXT;
const isTextOrNull = (value) => value === null || isText(value);
/** These fields, and no other. The optional ones may be missing, but not wrong. */
const hasFields = (value, fields, optional = {}) =>
  Object.keys(value ?? {}).every((name) => Object.hasOwn(fields, name) || Object.hasOwn(optional, name)) &&
  Object.entries(fields).every(([name, isValid]) => value?.[name] !== undefined && isValid(value[name])) &&
  Object.entries(optional).every(([name, isValid]) => value[name] === undefined || isValid(value[name]));
const STATUS = { symbol: isText, text: isText };
const LINE = { symbol: isTextOrNull, label: isTextOrNull, value: isText };
/** Ready to show, one per line, below the value. */
const LINE_OPTIONAL = { items: (value) => Array.isArray(value) && value.length > 0 && value.length <= MAX_ITEMS && value.every(isText) };

const SHAPE = {
  version: (value) => value === EVENT_VERSION,
  id: (value) => /^[0-9a-f-]{36}$/.test(value),
  type: (value) => EVENT_TYPES.includes(value),
  createdAt: (value) => !Number.isNaN(Date.parse(value)),
  project: (value) => typeof value === 'string' && value !== '',
  source: (value) => typeof value === 'string',
  feature: (value) => value === null || typeof value.name === 'string',
  phase: (value) => value === null || Number.isInteger(value.number),
  attempt: (value) => value === null || Number.isInteger(value.number),
  costUsd: (value) => value === null || value >= 0,
  durationMs: (value) => value === null || value >= 0,
  until: (value) => value === null || !Number.isNaN(Date.parse(value)),
  delay: isTextOrNull,
  title: isText,
  details: (value) => typeof value === 'string' && value.length <= MAX_TEXT,
  status: (value) => hasFields(value, STATUS),
  lines: (value) => Array.isArray(value) && value.every((line) => hasFields(line, LINE, LINE_OPTIONAL)),
  action: isTextOrNull,
  recipients: (value) => Array.isArray(value) && value.every(({ platform, to }) => platform && to),
};

/** What does not follow the format: fields missing, unknown or wrong. */
export const findEventErrors = (event) => [
  ...Object.keys(event).filter((name) => !Object.hasOwn(SHAPE, name)),
  ...Object.keys(SHAPE).filter((name) => event[name] === undefined || !SHAPE[name](event[name])),
];
