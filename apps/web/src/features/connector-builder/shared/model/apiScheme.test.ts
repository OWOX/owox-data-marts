import { describe, expect, it } from 'vitest';
import { apiSchemeOf, plainHttpKeysText } from './apiScheme';

describe('apiSchemeOf', () => {
  it.each([
    ['http://216.0.2.7/', 'http'],
    ['HTTP://api.example.com', 'http'],
    [' http://api.example.com', 'http'],
    ['https://api.example.com', 'https'],
    ['ftp://api.example.com', null],
    ['http:', null],
    ['', null],
    [undefined, null],
    [42, null],
    [null, null],
  ])('reads the scheme of %s', (baseUrl, scheme) => {
    expect(apiSchemeOf(baseUrl)).toBe(scheme);
  });
});

describe('plainHttpKeysText', () => {
  it('names every host', () => {
    expect(plainHttpKeysText(['tracker.example.com', 'login.example.com'])).toBe(
      'This connector sends the keys to tracker.example.com, login.example.com over HTTP, without encryption.'
    );
  });
});
