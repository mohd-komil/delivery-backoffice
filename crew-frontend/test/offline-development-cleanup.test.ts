import assert from 'node:assert/strict';
import test from 'node:test';
import { clearCrewDevelopmentCache } from '../src/shared/offline/navigation-cache';

void test('development cleanup unregisters only Crew root worker and deletes only Crew caches', async (t) => {
  const names = ['window', 'navigator', 'caches'];
  const original = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const origin = 'http://localhost:3032';
  const deleted: string[] = [];
  let removed = 0;
  let scriptURL = `${origin}/sw.js`;
  let scope = `${origin}/`;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { origin } } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serviceWorker: {
    controller: { scriptURL: `${origin}/sw.js` },
    getRegistration: (requested: string) => {
      assert.equal(requested, `${origin}/`);
      return Promise.resolve({ scope, active: { scriptURL }, waiting: null, installing: null,
        unregister: () => { removed++; return Promise.resolve(true); } });
    },
  } } });
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: {
    keys: () => Promise.resolve(['mohd-crew-pages-v2', 'mohd-crew-static-v2', 'other-app-cache', 'crew-not-ours']),
    delete: (name: string) => { deleted.push(name); return Promise.resolve(true); },
  } });
  try {
    await t.test('a currently controlled Crew page requires one new document', async () => {
      assert.equal(await clearCrewDevelopmentCache(), true);
      assert.equal(removed, 1);
      assert.deepEqual(deleted, ['mohd-crew-pages-v2', 'mohd-crew-static-v2']);
    });
    await t.test('another worker script is never unregistered', async () => {
      scriptURL = `${origin}/other-app/sw.js`;
      assert.equal(await clearCrewDevelopmentCache(), false);
      assert.equal(removed, 1);
    });
    await t.test('a Crew script registered under a different scope is never unregistered', async () => {
      scriptURL = `${origin}/sw.js`;
      scope = `${origin}/other-app/`;
      assert.equal(await clearCrewDevelopmentCache(), false);
      assert.equal(removed, 1);
    });
  } finally {
    for (const [name, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
