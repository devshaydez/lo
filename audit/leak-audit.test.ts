import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { analyze, renderMarkdown, TOPICS, type RecordedRun } from './leak-audit.ts';

const fixture: RecordedRun = JSON.parse(
  readFileSync('audit/fixtures/local-mock-run.json', 'utf8'),
);

void describe('leak audit on local mock fixture', () => {
  void it('answers all six brief questions', () => {
    const rows = analyze(fixture);
    assert.equal(rows.length, 6);
    assert.deepEqual(
      rows.map((r) => r.verdict),
      ['PUBLIC BY DESIGN', 'PASS', 'LEAKS', 'LEAKS', 'PUBLIC BY DESIGN', 'PASS'],
    );
  });
  void it('keeps honest failures and local labeling in markdown', () => {
    const md = renderMarkdown(fixture, analyze(fixture));
    assert.match(md, /LEAKS/);
    assert.match(md, /local mock run/i);
    assert.match(md, /regenerated after the approved deployment/);
    assert.ok(!md.includes('—'));
  });
  void it('repayment event appears in every payment', () => {
    const payments = fixture.transactions.filter((t) =>
      t.logs.some((l) => l.topics[0] === TOPICS.payment),
    );
    assert.ok(payments.length >= 5);
    for (const tx of payments) {
      assert.ok(tx.logs.some((l) => l.topics[0] === TOPICS.repaymentConfirmed));
    }
  });
  void it('missing samples are UNTESTED, never PASS', () => {
    const empty: RecordedRun = { kind: 'x', label: 'empty', chainId: 31337, transactions: [] };
    const rows = analyze(empty);
    assert.equal(rows[1].verdict, 'UNTESTED');
    assert.equal(rows[2].verdict, 'UNTESTED');
    assert.equal(rows[3].verdict, 'UNTESTED');
    assert.equal(rows[5].verdict, 'UNTESTED');
  });
  void it('synthetic run with matching gas passes clamped and credential rows', () => {
    const clone: RecordedRun = JSON.parse(JSON.stringify(fixture));
    for (const tx of clone.transactions) {
      if (tx.label.startsWith('pay-')) tx.gasUsed = '4700000';
      if (tx.label.startsWith('credential-')) tx.gasUsed = '650000';
    }
    const rows = analyze(clone);
    assert.equal(rows[2].verdict, 'PASS');
    assert.equal(rows[3].verdict, 'PASS');
  });
});
