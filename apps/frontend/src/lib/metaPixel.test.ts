import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trackTargetEventView } from './metaPixel';

describe('trackTargetEventView', () => {
  const appendChild = vi.fn();

  beforeEach(() => {
    appendChild.mockReset();
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { head: { appendChild }, createElement: () => ({}) });
    vi.stubEnv('VITE_META_PIXEL_ID', '123');
    vi.stubEnv('VITE_META_PIXEL_EVENT_SLUG', 'target');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('reports only ViewContent, once, for the target event', () => {
    trackTargetEventView('target');
    trackTargetEventView('target');
    expect(appendChild).toHaveBeenCalledTimes(1);
    expect(window.fbq?.queue).toEqual([
      ['set', 'autoConfig', false, '123'],
      ['init', '123'],
      ['track', 'ViewContent', { content_type: 'product', content_ids: ['target'] }],
    ]);
  });

  it('loads nothing for another event', () => {
    trackTargetEventView('other');
    expect(appendChild).not.toHaveBeenCalled();
  });

  it.each(['VITE_META_PIXEL_ID', 'VITE_META_PIXEL_EVENT_SLUG'])('is off without %s', name => {
    vi.stubEnv(name, '');
    trackTargetEventView('target');
    trackTargetEventView('');
    expect(appendChild).not.toHaveBeenCalled();
  });

  it('never throws', () => {
    appendChild.mockImplementation(() => { throw new Error('blocked'); });
    expect(() => trackTargetEventView('target')).not.toThrow();
  });
});
