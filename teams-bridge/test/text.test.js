import assert from 'node:assert/strict';
import { test } from 'node:test';
import { htmlToText, teamsHtml, teamsMessageText, textToHtml } from '../src/text.js';

test('visitor HTML becomes plain text', () => {
  assert.equal(htmlToText('Hi&nbsp;<b>there</b><br>line 2<div>line 3</div>'), 'Hi there\nline 2line 3');
  assert.equal(htmlToText('5 &lt; 6 &amp;&amp; 7 &#62; 1 &#x1F600;'), '5 < 6 && 7 > 1 😀');
  assert.equal(htmlToText(null), '');
});

test('text for the visitor is escaped, so it cannot inject HTML', () => {
  assert.equal(textToHtml('<img src=x onerror=alert(1)>\nok & done'), '&lt;img src=x onerror=alert(1)&gt;<br>ok &amp; done');
});

test('text for Teams is escaped', () => {
  assert.equal(teamsHtml('<b>hi</b>\nthere'), '&lt;b&gt;hi&lt;/b&gt;<br>there');
});

test('Teams message text drops the bot mention', () => {
  assert.equal(teamsMessageText({ text: '<at>Live Chat</at> take over' }), 'take over');
  assert.equal(teamsMessageText({ text: '<p>Line 1</p><p>Line 2</p>' }), 'Line 1\nLine 2');
});

test('contact details are found in what the visitor writes', async () => {
  const { findContact } = await import('../src/text.js');
  assert.deepEqual(findContact('call me on +49 151 2345 6789 please'), { phone: '+4915123456789' });
  assert.deepEqual(findContact('WhatsApp: 0049 (151) 234-567'), { phone: '+49151234567', whatsapp: true });
  assert.deepEqual(findContact('my mail is a.b+x@example.co.uk'), { email: 'a.b+x@example.co.uk' });
  assert.deepEqual(findContact('0712 345 678 or anna@example.com'), { email: 'anna@example.com', phone: '0712345678' });
  assert.deepEqual(findContact('order 1234 from 2026-12-02, 3 items'), {});
  assert.deepEqual(findContact('I need help'), {});
});
