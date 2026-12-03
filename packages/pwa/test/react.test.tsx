import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NacreProvider } from '@af/ui';
import { uiCatalogs } from '@af/ui/i18n';
import { pwaMessages } from '../src/react/messages-all';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(cleanup);
import { EnablePushButton, OfflineBanner, PwaProvider } from '../src/react/index';

const wrap = (ui: React.ReactNode) => render(<NacreProvider locale="pt-BR" catalog={uiCatalogs['pt-BR']}><PwaProvider messages={pwaMessages['pt-BR']} serviceWorkerUrl={null}>{ui}</PwaProvider></NacreProvider>);

describe('PWA React parts', () => {
  it('always shows the offline state', async () => {
    wrap(<OfflineBanner />);
    expect(screen.queryByRole('status')).toBeNull();
    act(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      window.dispatchEvent(new Event('offline'));
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Sem conexão');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  it('iPhone in Safari: the install guide comes before push', async () => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1' });
    const api = { config: vi.fn(), subscribe: vi.fn() };
    wrap(<EnablePushButton api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ativar notificações neste celular' }));
    expect(await screen.findByText('Toque em Compartilhar')).toBeTruthy();
    expect(screen.getByText('Escolha “Adicionar à Tela de Início”')).toBeTruthy();
    expect(api.config).not.toHaveBeenCalled();
  });

  it('subscribes and reports that a test was sent', async () => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile' });
    const sub = { toJSON: () => ({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } }) };
    const pushManager = { getSubscription: vi.fn().mockResolvedValue(null), subscribe: vi.fn().mockResolvedValue(sub) };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager }), addEventListener: vi.fn(), removeEventListener: vi.fn() } });
    Object.defineProperty(window, 'PushManager', { configurable: true, value: class {} });
    Object.defineProperty(window, 'Notification', { configurable: true, value: { requestPermission: vi.fn().mockResolvedValue('granted') } });
    const api = { config: vi.fn().mockResolvedValue({ available: true, vapidPublicKey: 'AQID' }), subscribe: vi.fn().mockResolvedValue({}) };
    wrap(<EnablePushButton api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ativar notificações neste celular' }));
    await waitFor(() => expect(api.subscribe).toHaveBeenCalledWith({ endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' }, app: 'web' }));
    expect(await screen.findByText('Notificações ativadas. Enviamos um teste agora.')).toBeTruthy();
  });

  it('explains when permission is denied', async () => {
    Object.defineProperty(window, 'Notification', { configurable: true, value: { requestPermission: vi.fn().mockResolvedValue('denied') } });
    const api = { config: vi.fn().mockResolvedValue({ available: true, vapidPublicKey: 'AQID' }), subscribe: vi.fn() };
    wrap(<EnablePushButton api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ativar notificações neste celular' }));
    expect(await screen.findByText(/bloqueadas/)).toBeTruthy();
    expect(api.subscribe).not.toHaveBeenCalled();
  });
});

describe('safe update flow', () => {
  it('a first install never reloads the page; an update applies only when asked', async () => {
    const listeners: Record<string, ((e?: unknown) => void)[]> = {};
    const waiting = { postMessage: vi.fn() };
    const reg = { waiting, installing: null, addEventListener: vi.fn(), update: vi.fn().mockResolvedValue(undefined) };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: {},
        register: vi.fn().mockResolvedValue(reg),
        addEventListener: (t: string, fn: (e?: unknown) => void) => (listeners[t] ??= []).push(fn),
        removeEventListener: vi.fn(),
      },
    });
    const reload = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
    const { UpdateBanner } = await import('../src/react/index');
    render(<NacreProvider locale="pt-BR" catalog={uiCatalogs['pt-BR']}><PwaProvider messages={pwaMessages['pt-BR']}><UpdateBanner /></PwaProvider></NacreProvider>);
    const button = await screen.findByRole('button', { name: 'Atualizar' });
    listeners.controllerchange?.forEach((fn) => fn());
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    listeners.controllerchange?.forEach((fn) => fn());
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
