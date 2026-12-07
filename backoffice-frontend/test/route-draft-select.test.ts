import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, useState } from 'react';
import type { RouteDraftSummary } from '../src/lib/route-drafts';
import { ApiFixture, button, click, domHarness, editInput, waitFor } from './refresh-fixtures';

function draft(number: number): RouteDraftSummary {
  return { id: `50000000-0000-4000-8000-${String(number).padStart(12, '0')}`, name: `Route ${number}`,
    departAt: '2026-11-19T08:00:00.000Z', version: 1, stopCount: number, updatedAt: '2026-11-18T08:00:00.000Z',
    status: number === 102 ? 'in_progress' : 'draft' };
}

function catalogue(page: number, total: number, drafts: RouteDraftSummary[], totalDrafts = total) {
  return { drafts, pagination: { page, pageSize: 10, total, totalPages: Math.max(1, Math.ceil(total / 10)) }, totalDrafts };
}

void test('route selector pages remotely, searches all routes, guards stale replies and preserves the active route', { concurrency: false }, async () => {
  const api = new ApiFixture();
  const first = Array.from({ length: 10 }, (_, index) => draft(index + 1));
  const second = Array.from({ length: 10 }, (_, index) => draft(index + 11));
  const firstQuery = '?page=1&pageSize=10';
  const secondQuery = '?page=2&pageSize=10';
  const page = await domHarness(api);
  const { RouteDraftSelect } = await import('../src/components/route-draft-select');
  const resizeOriginal = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  const scrollOriginal = Object.getOwnPropertyDescriptor(page.dom.window.HTMLElement.prototype, 'scrollIntoView');
  class TestResizeObserver implements ResizeObserver {
    disconnect() {}
    observe() {}
    unobserve() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: TestResizeObserver });
  Object.defineProperty(page.dom.window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} });
  const changes: string[] = [];
  function Form({ revision = 0 }: { revision?: number }) {
    const [value, setValue] = useState('');
    return createElement(RouteDraftSelect, { value, revision, selectedDraft: { ...draft(102), name: 'Original saved route', updatedAt: '2026-11-17T08:00:00.000Z' },
      onChange(next) { setValue(next); changes.push(next); } });
  }
  try {
    await page.render(createElement(Form));
    const document = page.dom.window.document;
    const trigger = document.querySelector('[role="combobox"]'); assert.ok(trigger instanceof HTMLButtonElement);
    assert.equal(trigger.getAttribute('aria-label'), 'Saved routes');
    api.defer('/routes/catalogue', 'GET', firstQuery).reply(catalogue(1, 123, first));
    await click(trigger);
    await waitFor(() => document.querySelectorAll('[cmdk-item]').length === 10, 'ten saved routes');
    assert.match(document.body.textContent ?? '', /1–10 of 123/);
    assert.match(document.querySelector('[cmdk-list]')?.className ?? '', /max-h-64/);
    assert.match(document.querySelector('[data-slot="popover-content"]')?.className ?? '', /max-h-\[/);
    assert.equal(button(document, 'Previous').disabled, true);
    assert.ok(document.querySelector('[cmdk-input]') instanceof HTMLInputElement);
    assert.equal(document.querySelectorAll('[cmdk-item]').length, 10, 'Unsaved draft is a separate pinned action');
    assert.equal(document.querySelector('[cmdk-item] .badge')?.textContent, 'Draft');

    api.defer('/routes/catalogue', 'GET', secondQuery).reply(catalogue(2, 123, second));
    const nextButton = button(document, 'Next');
    assert.equal(nextButton.type, 'button');
    assert.equal(nextButton.getAttribute('aria-label'), 'Next page');
    assert.equal(nextButton.getAttribute('aria-controls'), document.querySelector('[cmdk-root]')?.id);
    await act(async () => { nextButton.focus(); });
    await click(nextButton);
    await waitFor(() => document.body.textContent?.includes('11–20 of 123') === true, 'second remote page');
    assert.match(document.querySelector('[cmdk-item]')?.textContent ?? '', /Route 11/);
    assert.deepEqual(changes, [], 'Changing a catalogue page never changes the active editor');
    assert.equal(document.activeElement, nextButton, 'Pagination preserves keyboard focus for the next action');
    const search = document.querySelector('[cmdk-input]'); assert.ok(search instanceof HTMLInputElement);
    const stale = api.defer('/routes/catalogue', 'GET', '?page=1&pageSize=10&search=Route+101');
    await editInput(search, 'Route 101');
    assert.equal(document.querySelector('[cmdk-item]')?.getAttribute('aria-disabled'), 'true', 'Old query results are disabled while fetching');
    await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    assert.deepEqual(changes, [], 'Keyboard cannot select an old query while loading');
    await waitFor(() => stale.called, 'search beyond the old 100-route cap');
    const latest = api.defer('/routes/catalogue', 'GET', '?page=1&pageSize=10&search=Route+102');
    await editInput(search, 'Route 102');
    await waitFor(() => latest.called, 'latest search');
    latest.reply(catalogue(1, 1, [draft(102)], 123));
    await waitFor(() => document.querySelectorAll('[cmdk-item]').length === 1 && document.querySelector('[cmdk-item]')?.textContent?.includes('Route 102') === true, 'matching route');
    stale.reply(catalogue(1, 1, [draft(101)], 123));
    await waitFor(() => api.calls.filter((call) => call.search.includes('search=')).length === 2, 'two server searches');
    assert.match(document.querySelector('[cmdk-item]')?.textContent ?? '', /Route 102/);
    assert.equal(document.querySelector('[cmdk-item] .badge')?.textContent, 'On route');
    assert.equal(document.querySelector('nav'), null, 'One filtered page has no needless navigation');
    assert.strictEqual(document.querySelector('[cmdk-input]'), search, 'Searching preserves input and focus');
    await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    await act(async () => { search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    assert.deepEqual(changes, [draft(102).id]);
    assert.match(trigger.textContent ?? '', /Route 102/);
    assert.doesNotMatch(trigger.textContent ?? '', /Original saved route/, 'An old editor snapshot cannot replace effective amended metadata');
    assert.equal(document.activeElement, trigger, 'Selection restores trigger focus');

    api.defer('/routes/catalogue', 'GET', firstQuery).reply(catalogue(1, 123, first));
    await click(trigger);
    await waitFor(() => document.querySelectorAll('[cmdk-item]').length === 10, 'reopened first page');
    const reopenedSearch = document.querySelector('[cmdk-input]'); assert.ok(reopenedSearch instanceof HTMLInputElement);
    assert.equal(reopenedSearch.value, '');
    assert.match(trigger.textContent ?? '', /Route 102/, 'The selected label survives opening a different page');
    api.defer('/routes/catalogue', 'GET', secondQuery).reply(catalogue(2, 123, second));
    await click(button(document, 'Next'));
    await waitFor(() => document.body.textContent?.includes('11–20 of 123') === true, 'second page before refresh');

    api.defer('/routes/catalogue', 'GET', secondQuery).reply(catalogue(1, 5, first.slice(0, 5)));
    api.defer('/routes/catalogue', 'GET', firstQuery).reply(catalogue(1, 5, first.slice(0, 5)));
    await page.render(createElement(Form, { revision: 1 }));
    await waitFor(() => document.querySelector('[cmdk-input]') === null && document.querySelectorAll('[cmdk-item]').length === 5, 'shrinking catalogue');
    await waitFor(() => document.querySelector('[cmdk-list]')?.getAttribute('aria-busy') === 'false', 'clamped response');
    assert.equal(document.querySelector('nav'), null);
    assert.equal(document.activeElement, document.querySelector('[cmdk-root]'), 'Removing unnecessary search keeps keyboard focus');
    assert.match(trigger.textContent ?? '', /Route 102/, 'Refreshing does not reset the active editor');

    api.defer('/routes/catalogue', 'GET', firstQuery).reply(catalogue(1, 23, first));
    await page.render(createElement(Form, { revision: 2 }));
    await waitFor(() => document.querySelectorAll('[cmdk-item]').length === 10, 'expanded catalogue');
    assert.equal(api.calls.at(-1)?.search, firstQuery, 'A later refresh does not resurrect the out-of-range page');
    const restoredSearch = document.querySelector('[cmdk-input]'); assert.ok(restoredSearch instanceof HTMLInputElement);
    const same = api.defer('/routes/catalogue', 'GET', '?page=1&pageSize=10&search=Route+102');
    await editInput(restoredSearch, 'Route 102');
    same.reply(catalogue(1, 1, [draft(102)], 123));
    await waitFor(() => document.querySelector('[cmdk-item]')?.getAttribute('aria-disabled') === 'false' && document.querySelector('[cmdk-item]')?.textContent?.includes('Route 102') === true, 'same active route');
    const sameOption = document.querySelector('[cmdk-item]'); assert.ok(sameOption instanceof HTMLElement);
    await act(async () => { sameOption.click(); });
    assert.deepEqual(changes, [draft(102).id], 'Reselecting the active route never remounts its editor');

    api.defer('/routes/catalogue', 'GET', firstQuery).reply(catalogue(1, 8, first.slice(0, 8)));
    await click(trigger);
    await waitFor(() => document.querySelectorAll('[cmdk-item]').length === 8, 'small single-page catalogue');
    assert.equal(document.querySelector('nav'), null, 'Six to ten records remain searchable without pagination');
    const failingSearch = document.querySelector('[cmdk-input]'); assert.ok(failingSearch instanceof HTMLInputElement);
    api.defer('/routes/catalogue', 'GET', '?page=1&pageSize=10&search=Nothing').reply({ message: 'Temporary catalogue failure' }, 503);
    await editInput(failingSearch, 'Nothing');
    await waitFor(() => document.querySelector('[role="alert"]') !== null, 'recoverable search failure');
    assert.equal(document.querySelector('[cmdk-item]')?.getAttribute('aria-disabled'), 'true');
    assert.match(trigger.textContent ?? '', /Route 102/);
    api.defer('/routes/catalogue', 'GET', '?page=1&pageSize=10&search=Nothing').reply(catalogue(1, 0, [], 8));
    await click(button(document, 'Try again'));
    await waitFor(() => document.body.textContent?.includes('No saved routes found.') === true, 'empty search result');
    assert.strictEqual(document.querySelector('[cmdk-input]'), failingSearch, 'An empty search stays editable');
    assert.equal(document.querySelectorAll('[cmdk-item]').length, 0);
    const unsaved = document.querySelector('button[aria-label="Unsaved draft"]'); assert.ok(unsaved instanceof HTMLButtonElement);
    await click(unsaved);
    assert.deepEqual(changes, [draft(102).id, '']);
  } finally {
    await page.close();
    if (resizeOriginal) Object.defineProperty(globalThis, 'ResizeObserver', resizeOriginal); else Reflect.deleteProperty(globalThis, 'ResizeObserver');
    if (scrollOriginal) Object.defineProperty(page.dom.window.HTMLElement.prototype, 'scrollIntoView', scrollOriginal);
    else Reflect.deleteProperty(page.dom.window.HTMLElement.prototype, 'scrollIntoView');
  }
});
