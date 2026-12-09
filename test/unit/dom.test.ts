import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSafeAttribute } from '../../src/webview/dom.ts';
import { redrawer, sameView } from '../../src/webview/viewKey.ts';

test('el refuses event handler, style, srcdoc and URL attributes', () => {
  for (const name of ['onclick', 'ONLOAD', 'onMouseOver', 'style', 'STYLE', 'srcdoc', 'href', 'src', 'xlink:href', 'formaction', 'action']) {
    assert.throws(() => assertSafeAttribute(name), /not allowed/, name);
  }
});

test('el allows the attributes the sidebar uses', () => {
  for (const name of ['class', 'type', 'title', 'data-fid', 'data-vscode-context', 'aria-expanded', 'aria-label', 'aria-hidden', 'disabled', 'viewBox', 'd', 'stroke-width']) {
    assert.doesNotThrow(() => assertSafeAttribute(name), name);
  }
});

test('a view equal to the last one rendered is the same view', () => {
  const a = { summary: 's', machines: [{ id: 'local', projects: [] }] };
  assert.equal(sameView(undefined, a), false);
  const key = JSON.stringify(a);
  assert.equal(sameView(key, structuredClone(a)), true);
  assert.equal(sameView(key, { ...a, summary: 't' }), false);
});

test('a posted view is drawn once, and again after a draw that threw', () => {
  const draw = redrawer();
  const view = { summary: 's' };
  let calls = 0;
  assert.throws(() =>
    draw(view, () => {
      calls++;
      throw new Error('render failed');
    }),
  );
  assert.equal(draw(structuredClone(view), () => void calls++), true, 'the same view is tried again');
  assert.equal(draw(structuredClone(view), () => void calls++), false, 'then skipped while unchanged');
  assert.equal(draw({ summary: 't' }, () => void calls++), true);
  assert.equal(calls, 3);
});
