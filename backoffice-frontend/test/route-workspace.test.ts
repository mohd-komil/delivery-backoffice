import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { RouteWorkspace } from '../src/components/route-workspace';
import type { RouteCanvasPoint } from '../src/lib/route-leaflet-map';
import { ApiFixture, click, domHarness } from './refresh-fixtures';

void test('dragging a stop produces one local reorder and retains selection and accessible arrows', async () => {
  const api = new ApiFixture();
  const page = await domHarness(api);
  const points: RouteCanvasPoint[] = [
    { key: 'first', badge: '1', kind: 'stop', label: 'First', point: null },
    { key: 'second', badge: '2', kind: 'stop', label: 'Second', point: null },
  ];
  const moved: string[][] = [];
  const selected: string[] = [];
  const arrows: [number, number][] = [];
  try {
    await page.render(createElement(RouteWorkspace, { name: 'Working draft', resources: 'Crew · Van', points, jobs: new Map(),
      stale: false, proposed: false, canCompare: false, onProposed: () => undefined, selectedKey: 'first',
      onSelect: (key) => selected.push(key), onMove: (index, direction) => arrows.push([index, direction]),
      onReorder: (from, to) => moved.push([from, to]),
    }));
    const document = page.dom.window.document;
    const handle = document.querySelector('[aria-label="Drag First to reorder"]');
    const target = document.querySelector('[data-route-stop-key="second"]');
    assert.ok(handle && target);
    let payload = '';
    const transfer = { effectAllowed: '', dropEffect: '', setData: (_type: string, value: string) => { payload = value; }, getData: () => payload };
    const dragEvent = (name: string) => { const event = new page.dom.window.Event(name, { bubbles: true, cancelable: true }); Object.defineProperty(event, 'dataTransfer', { value: transfer }); return event; };
    await act(async () => { handle.dispatchEvent(dragEvent('dragstart')); target.dispatchEvent(dragEvent('dragover')); target.dispatchEvent(dragEvent('drop')); });
    assert.deepEqual(moved, [['first', 'second']]);
    const second = document.querySelector('[aria-label="Select Second"]');
    assert.ok(second instanceof HTMLButtonElement);
    await click(second);
    assert.deepEqual(selected, ['second']);
    const down = Array.from(document.querySelectorAll('button')).find((node) => node.textContent === 'Move down');
    assert.ok(down);
    await click(down);
    assert.deepEqual(arrows, [[0, 1]]);
    assert.equal(api.calls.length, 0, 'Selection, dropping and arrows do not save or publish anything');
    assert.match(document.body.textContent ?? '', /2 locations are missing coordinates/);
    await page.render(createElement(RouteWorkspace, { name: '', resources: '', points: [], jobs: new Map(), stale: true,
      proposed: false, canCompare: false, selectedKey: '', onSelect: () => undefined }));
    assert.doesNotMatch(document.body.textContent ?? '', /Previous calculation shown/);
  } finally { await page.close(); }
});
