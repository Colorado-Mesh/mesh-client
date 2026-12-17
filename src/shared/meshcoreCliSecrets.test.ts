import { describe, expect, it } from 'vitest';

import {
  isMeshcoreCliSecretCommand,
  meshcoreCliSecretCommandHead,
  redactMeshcoreCliSecretCommand,
  redactMeshcoreCliSecretsInJsonText,
  redactMeshcoreCliSecretsInText,
} from './meshcoreCliSecrets';

describe('meshcoreCliSecrets commands', () => {
  it.each([
    ['set wifi.pwd hunter2', 'set wifi.pwd'],
    ['get wifi.pwd', 'get wifi.pwd'],
    ['set pin 123456', 'set pin'],
    ['get pin', 'get pin'],
    ['SET  PIN 1', 'SET  PIN'],
    ['set guest.password x', 'set guest.password'],
    ['set ro.password x', 'set ro.password'],
    ['get ro.password', 'get ro.password'],
    ['get prv.key', 'get prv.key'],
    ['password newpass', 'password'],
    ['a1|set wifi.pwd hunter2', 'set wifi.pwd'],
  ])('%s is secret', (command, head) => {
    expect(meshcoreCliSecretCommandHead(command)).toBe(head);
    expect(redactMeshcoreCliSecretCommand(command)).toBe(`${head} [redacted]`);
  });

  it.each(['set wifi.ssid home', 'get pinned', 'ver', 'set name pin', 'neighbors'])(
    '%s is not secret',
    (command) => {
      expect(isMeshcoreCliSecretCommand(command)).toBe(false);
      expect(redactMeshcoreCliSecretCommand(command)).toBe(command);
    },
  );
});

describe('redactMeshcoreCliSecretsInText', () => {
  it.each([
    ['[cli] set wifi.pwd hunter2 -> OK', '[cli] set wifi.pwd [redacted]'],
    ['[cli] a1|set pin 123456', '[cli] a1|set pin [redacted]'],
    ['[cli] get pin -> 123456', '[cli] get pin [redacted]'],
    ['get wifi.pwd -> hunter2', 'get wifi.pwd [redacted]'],
    ['reply: wifi.pwd = hunter2', 'reply: wifi.pwd: [redacted]'],
    ['> wifi.pwd: hunter2', '> wifi.pwd: [redacted]'],
    ['set guest.password abc', 'set guest.password [redacted]'],
    ['set ro.password abc', 'set ro.password [redacted]'],
    ['get ro.password -> abc', 'get ro.password [redacted]'],
    ['[cli] password hunter2', '[cli] password [redacted]'],
    ['a1|password hunter2', 'a1|password [redacted]'],
    ['password now: hunter2', 'password now: [redacted]'],
  ])('%s', (input, expected) => {
    expect(redactMeshcoreCliSecretsInText(input)).toBe(expected);
  });

  it('works per line and leaves other lines and already-redacted text alone', () => {
    const text =
      'a\r\nset pin 1\r\nb set wifi.pwd [redacted]\nwifi.pwd: [redacted]\nreset pin ok\n';
    expect(redactMeshcoreCliSecretsInText(text)).toBe(
      'a\r\nset pin [redacted]\r\nb set wifi.pwd [redacted]\nwifi.pwd: [redacted]\nreset pin ok\n',
    );
  });

  it('JSON variant stops at the end of the string value and keeps the document valid', () => {
    const doc = {
      history: [
        'set wifi.pwd a"b\\c',
        'ver',
        'reply wifi.pwd: x"y',
        'set pin 1\nnext line',
        'password secret',
        'password now: secret',
      ],
      other: 'set name keep',
      'wifi.pwd': 'hunter2',
    };
    const out = redactMeshcoreCliSecretsInJsonText(JSON.stringify(doc, null, 2));
    expect(JSON.parse(out)).toEqual({
      history: [
        'set wifi.pwd [redacted]',
        'ver',
        'reply wifi.pwd: [redacted]',
        'set pin [redacted]',
        'password [redacted]',
        'password now: [redacted]',
      ],
      other: 'set name keep',
      'wifi.pwd': '[redacted]',
    });
  });

  it('does not touch ordinary password wording', () => {
    const line = '[repeater] login failed: wrong password for 0x1a';
    expect(redactMeshcoreCliSecretsInText(line)).toBe(line);
  });
});
