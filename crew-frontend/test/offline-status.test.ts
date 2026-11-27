import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { NetworkStatus } from '../src/shared/offline/network-status';
import { offlineStatus, reportOfflineStatus, type OfflineStatus } from '../src/shared/offline/runtime';
import { messagesForLocale } from '../src/shared/i18n/messages';
import type { Locale } from '../src/shared/i18n/config';

const ownerId = 'a9de96f7-6137-4ab4-8222-38b4a9ec9650';
const savedAt = Date.UTC(2026, 10, 23, 8, 15);

function renderStatus(status: OfflineStatus, locale: Locale = 'en', snapshotTime?: number): string {
  const previous = offlineStatus();
  reportOfflineStatus(status);
  try {
    const props: ComponentProps<typeof NextIntlClientProvider> = {
      locale, timeZone: 'Europe/Rome', messages: messagesForLocale(locale),
      children: createElement(NetworkStatus, { ownerId, ...(snapshotTime === undefined ? {} : { savedAt: snapshotTime }) }),
    };
    return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
  } finally { reportOfflineStatus(previous); }
}

function retryButton(markup: string): string {
  const button = markup.match(/<button\b[^>]*>[\s\S]*?<\/button>/)?.[0];
  assert.ok(button, 'The visible connection state must offer a real button.');
  assert.match(button, /type="button"/);
  return button;
}

void test('unavailable Crew explains uncertainty, announces its status and offers an enabled retry', () => {
  const html = renderStatus({ network: 'unavailable', storageFailed: false, pagePrepared: 'ready' });
  assert.match(html, /role="status" aria-live="polite"/);
  assert.ok(html.includes('Cannot connect to Crew'));
  assert.ok(html.includes('If the server is updating or restarting, it may take a moment.'));
  const retry = retryButton(html);
  assert.ok(retry.includes('Try again'));
  assert.doesNotMatch(retry, /disabled=/);
  assert.match(html, /<details[^>]*><summary/);
  assert.doesNotMatch(html, /Server is currently (?:building|updating)|The server is restarting|Build in progress/);
});

void test('offline presentation identifies saved data, its Rome timestamp and possible assignment changes', () => {
  const html = renderStatus({ network: 'offline', storageFailed: false, pagePrepared: 'ready' }, 'en', savedAt);
  const time = new Intl.DateTimeFormat('en', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Rome' }).format(savedAt);
  assert.ok(html.includes('Offline — showing saved data'));
  assert.ok(html.includes(`Saved data from ${time}. Assignments may have changed.`));
  assert.doesNotMatch(html, /Actions remain on this device until the server confirms them\./);
  assert.ok(retryButton(html).includes('Try again'));
  assert.doesNotMatch(html, /Cannot connect to Crew/);
});

void test('storage failure remains an alert even while the server is connected', () => {
  const html = renderStatus({ network: 'online', storageFailed: true, pagePrepared: 'ready' });
  assert.match(html, /role="alert"/);
  assert.ok(html.includes('Device storage is unavailable or full. Actions cannot be safely saved.'));
  assert.ok(html.includes('Keep this page open and free some space.'));
  assert.ok(html.includes('Connected'));
  assert.doesNotMatch(html, /Offline — showing saved data/);
});

void test('checking is announced and disables a repeated retry without claiming that actions are sending', () => {
  const html = renderStatus({ network: 'unknown', storageFailed: false, pagePrepared: 'ready' });
  assert.match(html, /role="status" aria-live="polite"/);
  assert.ok(html.includes('Checking connection…'));
  assert.match(retryButton(html), /disabled=""/);
  assert.doesNotMatch(html, /Sending saved actions…|Try again/);
});

void test('offline page preparation failure gives recovery instructions and an enabled retry', () => {
  const html = renderStatus({ network: 'online', storageFailed: false, pagePrepared: 'failed' });
  assert.ok(html.includes('This page is not ready to reopen offline. Keep it open and reconnect to prepare it.'));
  assert.doesNotMatch(retryButton(html), /disabled=/);
});

void test('a healthy connection with no cached snapshot or queued actions leaves no unnecessary banner', () => {
  assert.equal(renderStatus({ network: 'online', storageFailed: false, pagePrepared: 'ready' }), '');
});

void test('English, Italian, Russian and Uzbek connection warnings have localized names, retry and storage text', () => {
  const localized = [
    { locale: 'en', title: 'Cannot connect to Crew', retry: 'Try again', storage: 'Device storage is unavailable or full.' },
    { locale: 'it', title: 'Connessione a Crew non riuscita', retry: 'Riprova', storage: 'Memoria del dispositivo' },
    { locale: 'ru', title: 'Не удаётся подключиться к Crew', retry: 'Повторить', storage: 'Память устройства' },
    { locale: 'uz', title: 'Crew bilan bog‘lanib bo‘lmadi', retry: 'Qayta urinish', storage: 'Qurilma xotirasi' },
  ] satisfies Array<{ locale: Locale; title: string; retry: string; storage: string }>;
  for (const expected of localized) {
    const html = renderStatus({ network: 'unavailable', storageFailed: true, pagePrepared: 'ready' }, expected.locale, savedAt);
    assert.ok(html.includes(expected.title), expected.locale);
    assert.ok(retryButton(html).includes(expected.retry), expected.locale);
    assert.ok(html.includes(expected.storage), expected.locale);
    assert.doesNotMatch(html, /offline\.(?:unavailable|retryConnection|storage|details)/);
    if (expected.locale !== 'en') assert.doesNotMatch(html, /Cannot connect to Crew|Try again|Device storage is unavailable or full|Saved data from/);
  }
});
