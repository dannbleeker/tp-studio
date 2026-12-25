import { describe, expect, it } from 'vitest';
import { hasUnprintablePdfChars, toPdfText } from '@/services/exporters/pdfShared';

/**
 * Session 193 — the built-in-font guard the Print/Save-as-PDF dialog and the EC
 * workshop export use to warn before jsPDF's built-in fonts silently drop
 * glyphs they can't draw.
 */
describe('toPdfText', () => {
  it('keeps Danish letters and WinAnsi punctuation', () => {
    expect(toPdfText('Æbler på øen — “ja” €')).toBe('Æbler på øen — “ja” €');
  });

  it('substitutes primes and arrows instead of garbling the run', () => {
    expect(toPdfText('D′ → C ↔ D')).toBe("D' -> C <-> D");
  });

  it('degrades only the characters it cannot draw', () => {
    expect(toPdfText('Ā Цел 🚀 ok')).toBe('A ??? ? ok');
  });
});

describe('hasUnprintablePdfChars', () => {
  it('is false for pure ASCII', () => {
    expect(hasUnprintablePdfChars('Reduce lead time by 30%')).toBe(false);
    expect(hasUnprintablePdfChars('')).toBe(false);
  });

  it('is false for Latin-1 supplement characters (≤ 0xFF)', () => {
    // Accented Western-European letters, middle dot, ± all live in Latin-1.
    expect(hasUnprintablePdfChars('Naïve café résumé · ±5%')).toBe(false);
    expect(hasUnprintablePdfChars('ÿ')).toBe(false); // ÿ — the top of the range
  });

  it('is false for WinAnsi punctuation and the characters that have look-alikes', () => {
    expect(hasUnprintablePdfChars('mostly ascii… — “quoted” €5')).toBe(false);
    expect(hasUnprintablePdfChars('D′ → C')).toBe(false);
  });

  it('is true for characters the built-in fonts cannot keep', () => {
    expect(hasUnprintablePdfChars('Цель')).toBe(true); // Cyrillic
    expect(hasUnprintablePdfChars('目標')).toBe(true); // CJK
    expect(hasUnprintablePdfChars('Ā')).toBe(true); // accent would be lost
  });

  it('detects astral-plane characters (surrogate pairs)', () => {
    expect(hasUnprintablePdfChars('ship it 🚀')).toBe(true);
  });
});
