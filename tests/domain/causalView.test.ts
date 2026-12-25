import { beforeEach, describe, expect, it } from 'vitest';
import { actionEligibility } from '@/domain/actionEligibility';
import { findCoreDrivers, udeReachCounts } from '@/domain/coreDriver';
import { topologicalEdgeOrder } from '@/domain/edgeReading';
import { causalView } from '@/domain/graph';
import { buildReasoningSentences, exportReasoningOutline } from '@/domain/reasoningExport';
import type { CustomEntityClass, EntityType, TPDocument } from '@/domain/types';
import { validate } from '@/domain/validators';
import { buildRiskRegisterCsv } from '@/services/exporters/riskRegister';
import { buildTtTasksCsv } from '@/services/exporters/ttTasks';
import { makeDoc, makeEdge, makeEntity, resetIds } from './helpers';

beforeEach(resetIds);

const rulesFor = (doc: TPDocument, entityOrEdgeId: string): string[] =>
  validate(doc)
    .filter((w) => w.target.kind !== 'document' && w.target.id === entityOrEdgeId)
    .map((w) => w.ruleId);

/** `cause → effect` plus a note pinned to the effect. */
const withNote = (diagramType: TPDocument['diagramType'] = 'crt') => {
  const cause = makeEntity({ type: 'effect', title: 'Cause of the trouble' });
  const ude = makeEntity({ type: 'ude', title: 'Customers are leaving us' });
  const note = makeEntity({ type: 'note', title: 'Ask finance about this' });
  const real = makeEdge(cause.id, ude.id);
  const noteEdge = makeEdge(note.id, ude.id);
  return {
    cause,
    ude,
    note,
    real,
    noteEdge,
    doc: makeDoc([cause, ude, note], [real, noteEdge], diagramType),
  };
};

describe('note edges are not causal', () => {
  it('causalView drops them and returns the doc itself when there are none', () => {
    const { doc, real } = withNote();
    expect(Object.keys(causalView(doc).edges)).toEqual([real.id]);
    const plain = makeDoc([makeEntity()], []);
    expect(causalView(plain)).toBe(plain);
  });

  it('keeps them out of the reading order and the reasoning exports', () => {
    const { doc, real } = withNote();
    expect(topologicalEdgeOrder(doc)).toEqual([real.id]);
    expect(buildReasoningSentences(doc)).toHaveLength(1);
    expect(exportReasoningOutline(doc)).not.toContain('Ask finance');
  });

  it('raises no edge warnings on them', () => {
    const { doc, noteEdge, real } = withNote();
    expect(rulesFor(doc, noteEdge.id)).toEqual([]);
    expect(rulesFor(doc, real.id)).not.toEqual([]);
  });

  it('does not let a note stand in for a cause', () => {
    const ude = makeEntity({ type: 'ude', title: 'Customers are leaving us' });
    const note = makeEntity({ type: 'note', title: 'Ask finance about this' });
    const doc = makeDoc([ude, note], [makeEdge(note.id, ude.id)]);
    expect(rulesFor(doc, ude.id)).toContain('crt-ude-no-upstream');
  });

  it('keeps them out of the TT tasks and the risk register', () => {
    const action = makeEntity({ type: 'action', title: 'Call the customer' });
    const ude = makeEntity({ type: 'ude', title: 'Customers are leaving us' });
    const note = makeEntity({ type: 'note', title: 'Ask finance about this' });
    const doc = makeDoc(
      [action, ude, note],
      [makeEdge(note.id, action.id), makeEdge(note.id, ude.id)],
      'tt'
    );
    expect(buildTtTasksCsv(doc)).not.toContain('Ask finance');
    expect(buildRiskRegisterCsv(doc)).not.toContain('Ask finance');
  });
});

describe('the D↔D′ conflict marker is not a reading step', () => {
  it('is left out of the reasoning sentences', () => {
    const d = makeEntity({ type: 'want', title: 'Work late' });
    const dPrime = makeEntity({ type: 'want', title: 'Go home' });
    const doc = makeDoc(
      [d, dPrime],
      [makeEdge(d.id, dPrime.id, { isMutualExclusion: true })],
      'ec'
    );
    expect(buildReasoningSentences(doc)).toEqual([]);
  });
});

describe('custom classes with supersetOf behave as that builtin', () => {
  const klass = (id: string, supersetOf: EntityType): CustomEntityClass => ({
    id,
    label: id,
    color: '#123456',
    supersetOf,
  });

  const customDoc = (diagramType: TPDocument['diagramType'] = 'crt') => {
    const root = makeEntity({ type: 'myroot' as EntityType, title: 'Nobody owns planning' });
    const ude = makeEntity({ type: 'myude' as EntityType, title: 'Customers are leaving us' });
    const doc = makeDoc([root, ude], [makeEdge(root.id, ude.id)], diagramType);
    doc.customEntityClasses = {
      myroot: klass('myroot', 'rootCause'),
      myude: klass('myude', 'ude'),
    };
    return { root, ude, doc };
  };

  it('counts in reach and core drivers', () => {
    const { root, ude, doc } = customDoc();
    expect(udeReachCounts(doc).get(root.id)).toBe(1);
    expect(findCoreDrivers(doc).map((d) => d.entity)).toEqual([root]);
    expect(findCoreDrivers(doc)[0]?.reachedUdeIds).toEqual([ude.id]);
  });

  it('re-counts when only the class mapping changes', () => {
    const { root, doc } = customDoc();
    udeReachCounts(doc);
    const changed = { ...doc, customEntityClasses: { myude: klass('myude', 'effect') } };
    expect(udeReachCounts(changed).get(root.id)).toBeUndefined();
  });

  it('fires the type-specific rules', () => {
    const ude = makeEntity({ type: 'myude' as EntityType, title: 'Customers are leaving us' });
    const doc = makeDoc([ude], []);
    doc.customEntityClasses = { myude: klass('myude', 'ude') };
    expect(rulesFor(doc, ude.id)).toContain('crt-ude-no-upstream');
  });

  it('makes a custom action eligible-checkable and a TT task', () => {
    const action = makeEntity({ type: 'mystep' as EntityType, title: 'Call the customer' });
    const pre = makeEntity({ type: 'effect', title: 'Phone works' });
    const out = makeEntity({ type: 'effect', title: 'Customer informed' });
    const doc = makeDoc(
      [action, pre, out],
      [makeEdge(action.id, out.id), makeEdge(pre.id, out.id)],
      'tt'
    );
    doc.customEntityClasses = { mystep: klass('mystep', 'action') };
    expect(actionEligibility(doc, {}, action.id).preconditions.map((p) => p.id)).toEqual([pre.id]);
    expect(buildTtTasksCsv(doc)).toContain('Call the customer');
    expect(buildReasoningSentences(doc)[0]).toContain('do "Call the customer" given "Phone works"');
  });
});
