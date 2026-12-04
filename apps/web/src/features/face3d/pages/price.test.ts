import { ApiError } from '@af/sdk';
import { describe, expect, it } from 'vitest';
import { FACE_ANALYSIS_TEXT_VERSION, recordConsents } from './consents';
import { confirmedPrice, priceInForce, priceText, readyPrice, UNKNOWN_PRICE } from './price';

const brl = (amountCents: number) => ({ amountCents, currency: 'BRL' });
const refusal = (details: Record<string, unknown>) =>
  new ApiError(409, {
    error: { code: 'price_changed', message: 'O preço mudou', details, requestId: 'req_1' },
  });

describe('prices before a paid tap', () => {
  it('sends exactly the price on screen, and nothing while it is unknown', () => {
    expect(confirmedPrice(UNKNOWN_PRICE)).toBeUndefined();
    expect(confirmedPrice(readyPrice(null))).toBeNull();
    expect(confirmedPrice(readyPrice(brl(300)))).toEqual(brl(300));
  });

  it('takes the price in force from a price_changed refusal', () => {
    expect(priceInForce(refusal({ confirmed: brl(250), current: brl(300) }))).toEqual(readyPrice(brl(300)));
    expect(priceInForce(refusal({ confirmed: brl(250), current: null }))).toEqual(readyPrice(null));
    // Anything else is not a price.
    expect(priceInForce(refusal({ current: { amountCents: 'x', currency: 'BRL' } }))).toBeNull();
    expect(priceInForce(refusal({}))).toBeNull();
    expect(priceInForce({ code: 'consent_required', details: { current: brl(1) } })).toBeNull();
    expect(priceInForce(null)).toBeNull();
    expect(priceInForce(new TypeError('offline'))).toBeNull();
  });

  it('describes the amount, a cost without a set price, or a price it could not read', () => {
    const text = {
      amount: (a: string) => `custa ${a}`,
      generic: 'gera custo',
      unknown: 'preço indisponível',
    };
    const fmt = (p: { amountCents: number }) => `R$ ${(p.amountCents / 100).toFixed(2)}`;
    expect(priceText(readyPrice(brl(300)), fmt, text)).toBe('custa R$ 3.00');
    expect(priceText(readyPrice(null), fmt, text)).toBe('gera custo');
    expect(priceText(UNKNOWN_PRICE, fmt, text)).toBe('preço indisponível');
  });
});

describe('consent for the face analysis', () => {
  it('records a face_capture consent with the text version the person saw', async () => {
    const bodies: unknown[] = [];
    const call = (fn: (api: never) => Promise<unknown>) =>
      fn({
        POST: (_path: string, init: { body: unknown }) => (
          bodies.push(init.body),
          Promise.resolve({ data: {}, response: new Response() })
        ),
      } as never) as Promise<never>;
    await recordConsents(call, 'p1', ['face_capture'], null, { face_capture: FACE_ANALYSIS_TEXT_VERSION });
    await recordConsents(call, 'p1', ['photo_capture'], 's1');
    expect(bodies).toEqual([
      { purpose: 'face_capture', textVersion: 'web.face_analysis.2026-12', method: 'attested' },
      {
        purpose: 'photo_capture',
        textVersion: 'web.photo_capture.2026-11',
        method: 'attested',
        sessionId: 's1',
      },
    ]);
    expect(FACE_ANALYSIS_TEXT_VERSION.length).toBeLessThanOrEqual(40);
  });
});
