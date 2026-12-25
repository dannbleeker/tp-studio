import { describe, expect, it } from 'vitest';
import {
  DIAGRAM_TYPE_LABEL,
  defaultEntityType,
  ENTITY_TYPE_META,
  resolveEntityTypeMeta,
} from '@/domain/entityTypeMeta';
import { EXAMPLE_BY_DIAGRAM } from '@/domain/examples';
import { type EdgePaletteId, ENTITY_STRIPE_COLOR, NODE_STRIPE_PALETTES } from '@/domain/tokens';
import type { CustomEntityClass, DiagramType, EntityType } from '@/domain/types';

// One source of truth for the diagram-type keys covered by all of the
// per-DiagramType registries. Sourced from DIAGRAM_TYPE_LABEL because that
// map is the canonical `Record<DiagramType, _>` and TypeScript will flag a
// missing entry there first when a new diagram type lands.
const ALL_DIAGRAM_TYPES = Object.keys(DIAGRAM_TYPE_LABEL) as DiagramType[];

describe('defaultEntityType', () => {
  it('returns a sensible seed for every diagram type', () => {
    // Exhaustive over `ALL_DIAGRAM_TYPES` — adding a new diagram type without
    // a default would slip through if this were hard-coded.
    for (const type of ALL_DIAGRAM_TYPES) {
      const seed = defaultEntityType(type);
      expect(typeof seed).toBe('string');
      expect(seed.length).toBeGreaterThan(0);
    }
  });

  it('returns the documented seed for the current diagram types', () => {
    expect(defaultEntityType('crt')).toBe('effect');
    expect(defaultEntityType('frt')).toBe('effect');
    expect(defaultEntityType('prt')).toBe('intermediateObjective');
    expect(defaultEntityType('tt')).toBe('action');
  });
});

describe('ENTITY_TYPE_META (Block B / B3 icons)', () => {
  it('carries an icon for every entity type', () => {
    for (const type of Object.keys(ENTITY_TYPE_META) as EntityType[]) {
      const meta = ENTITY_TYPE_META[type];
      // Icons are Lucide components — renderable as JSX. They may surface as
      // plain function components or `forwardRef` exotic objects depending on
      // the lucide-react build; both are valid React element types, so we just
      // assert that the slot is present and non-nullish.
      expect(meta.icon).toBeTruthy();
      expect(['function', 'object']).toContain(typeof meta.icon);
    }
  });

  it('preserves the stripeColor / label / type triple alongside the icon', () => {
    for (const type of Object.keys(ENTITY_TYPE_META) as EntityType[]) {
      const meta = ENTITY_TYPE_META[type];
      expect(meta.type).toBe(type);
      expect(typeof meta.label).toBe('string');
      expect(meta.label.length).toBeGreaterThan(0);
      expect(typeof meta.stripeColor).toBe('string');
      expect(meta.stripeColor).toMatch(/^#/);
    }
  });
});

describe('NODE_STRIPE_PALETTES (Session 193 — colour-palette node stripes)', () => {
  const ALL_PALETTES = Object.keys(NODE_STRIPE_PALETTES) as EdgePaletteId[];
  const ALL_TYPES = Object.keys(ENTITY_STRIPE_COLOR) as EntityType[];

  it('every palette covers every entity type with a hex colour', () => {
    for (const palette of ALL_PALETTES) {
      for (const type of ALL_TYPES) {
        expect(NODE_STRIPE_PALETTES[palette][type]).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });

  it('the default palette reproduces the canonical stripe colours exactly', () => {
    expect(NODE_STRIPE_PALETTES.default).toEqual(ENTITY_STRIPE_COLOR);
  });

  it('the accessible palettes actually differ from the default', () => {
    expect(NODE_STRIPE_PALETTES.colorblindSafe).not.toEqual(ENTITY_STRIPE_COLOR);
    expect(NODE_STRIPE_PALETTES.mono).not.toEqual(ENTITY_STRIPE_COLOR);
  });
});

describe('resolveEntityTypeMeta — palette awareness', () => {
  it('returns the canonical meta unchanged for the default palette', () => {
    for (const type of Object.keys(ENTITY_TYPE_META) as EntityType[]) {
      expect(resolveEntityTypeMeta(type, undefined, 'default')).toBe(ENTITY_TYPE_META[type]);
      // Omitting the palette argument is equivalent to 'default'.
      expect(resolveEntityTypeMeta(type)).toBe(ENTITY_TYPE_META[type]);
    }
  });

  it('recolours a built-in stripe under an accessible palette, keeping label + icon', () => {
    const base = ENTITY_TYPE_META.ude;
    const cb = resolveEntityTypeMeta('ude', undefined, 'colorblindSafe');
    expect(cb.stripeColor).toBe(NODE_STRIPE_PALETTES.colorblindSafe.ude);
    expect(cb.stripeColor).not.toBe(base.stripeColor);
    expect(cb.label).toBe(base.label);
    expect(cb.icon).toBe(base.icon);
  });

  it('leaves a custom entity class colour untouched by the palette', () => {
    const custom: Record<string, CustomEntityClass> = {
      risk: { id: 'risk', label: 'Risk', color: '#123456' },
    };
    for (const palette of ['default', 'colorblindSafe', 'mono'] as EdgePaletteId[]) {
      expect(resolveEntityTypeMeta('risk', custom, palette).stripeColor).toBe('#123456');
    }
  });
});

describe('EXAMPLE_BY_DIAGRAM', () => {
  it('has an example builder for every diagram type', () => {
    for (const type of ALL_DIAGRAM_TYPES) {
      expect(typeof EXAMPLE_BY_DIAGRAM[type]).toBe('function');
    }
  });

  it('produces a TPDocument whose diagramType matches its registry key', () => {
    for (const type of ALL_DIAGRAM_TYPES) {
      const doc = EXAMPLE_BY_DIAGRAM[type]();
      expect(doc.diagramType).toBe(type);
      expect(Object.keys(doc.entities).length).toBeGreaterThan(0);
    }
  });
});

describe('resolveEntityTypeMeta — prototype keys', () => {
  it.each(['constructor', 'toString', '__proto__'])('treats %s as unknown', (type) => {
    expect(resolveEntityTypeMeta(type, {}).label).toBe(type);
  });
});
