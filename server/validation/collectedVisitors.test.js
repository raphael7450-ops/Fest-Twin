// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { evaluateVisitors } from './visitorEvaluation.js';

describe('collected visitor evidence', () => {
  it('keeps imported official counts pending without manufacturing predictions', () => {
    const document = JSON.parse(readFileSync('data/visitor_evaluation.json', 'utf8'));
    const imported = document.actuals.filter(row => row.id.startsWith('public-data-'));
    expect(imported).toHaveLength(109);
    expect(new Set(document.actuals.map(row => row.id)).size).toBe(document.actuals.length);
    expect(imported.every(row => row.measure === 'unknown' && row.source.reviewStatus !== 'approved')).toBe(true);
    expect(document.predictions).toEqual([]);
    const evaluation = evaluateVisitors(document, {now:'2026-09-13T00:00:00Z'});
    expect(evaluation.accepted).toHaveLength(0);
    expect(evaluation.actualIssues.filter(row => row.actualId.startsWith('public-data-'))).toHaveLength(109);
  });
});
