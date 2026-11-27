import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type ComponentProps, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { isLocale, localeNames, type Locale } from '../src/shared/i18n/config';
import { messagesForLocale } from '../src/shared/i18n/messages';
import { resourceFeedbackMessages } from '../src/shared/i18n/resource-feedback-messages';
import { Loading } from '../src/shared/ui/feedback';
import { ResourceError } from '../src/shared/ui/resource-feedback';
const locales = Object.keys(localeNames).filter(isLocale);

function render(children: ReactNode, locale: Locale = 'en') {
  const props: ComponentProps<typeof NextIntlClientProvider> = {
    locale, timeZone: 'Europe/Rome', messages: { ...messagesForLocale(locale), resourceFeedback: resourceFeedbackMessages[locale] }, children,
  };
  return renderToStaticMarkup(createElement(NextIntlClientProvider, props));
}

void test('loading announces a labelled busy state without claiming measurable progress', () => {
  const html = render(createElement(Loading, null, 'Loading assigned visits…'));
  assert.match(html, /role="status"/u);
  assert.match(html, /aria-busy="true"/u);
  assert.match(html, /Loading assigned visits…/u);
  assert.doesNotMatch(html, /role="progressbar"|aria-valuenow|\d+%/u);
});

void test('connection failures and unavailable servers have an honest localized explanation and retry control', () => {
  for (const locale of locales) {
    for (const status of [0, 500, 502, 503, 504]) {
      const html = render(createElement(ResourceError, { status, retry: () => undefined }), locale);
      assert.match(html, /role="alert"/u);
      assert.ok(html.includes(resourceFeedbackMessages[locale].unavailableTitle));
      assert.ok(html.includes(resourceFeedbackMessages[locale].unavailableDescription));
      assert.match(html, /<button/u);
      assert.doesNotMatch(html, /MISSING_MESSAGE|resourceFeedback\.|compiling|building/u);
    }
  }
});

void test('retained refresh failures explain that the last data remains visible and announce politely', () => {
  for (const locale of locales) {
    const html = render(createElement(ResourceError, { status: 503, retained: true }), locale);
    assert.ok(html.includes(resourceFeedbackMessages[locale].refreshTitle));
    assert.ok(html.includes(resourceFeedbackMessages[locale].refreshDescription));
    assert.match(html, /role="status"/u);
    assert.doesNotMatch(html, /role="alert"|<button/u);
  }
});

void test('rate limiting stays distinct from connection failure and protected resource responses keep their behavior', () => {
  const busy = render(createElement(ResourceError, { status: 429 }));
  assert.ok(busy.includes(resourceFeedbackMessages.en.busyTitle));
  assert.match(busy, /Too many requests/u);
  assert.doesNotMatch(busy, /Cannot connect to Crew/u);
  assert.equal(render(createElement(ResourceError, { status: 401 })), '');
  for (const status of [400, 403, 404]) {
    const html = render(createElement(ResourceError, { status }));
    assert.match(html, /Could not load the latest information/u);
    assert.doesNotMatch(html, /server may be temporarily/u);
  }
});
