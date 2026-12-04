import { render, type RenderOptions } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { resolveUiLocale } from '../i18n/format';
import { uiCatalogs } from '../i18n/catalogs';
import { NacreProvider, type NacreProviderProps } from '../provider/NacreProvider';

/** Renders inside NacreProvider (pt-BR by default). */
export function renderWithNacre(
  ui: ReactElement,
  {
    locale,
    theme,
    ...options
  }: Omit<RenderOptions, 'wrapper'> & Pick<NacreProviderProps, 'locale' | 'theme'> = {},
) {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <NacreProvider locale={locale} theme={theme} catalog={uiCatalogs[resolveUiLocale(locale)]}>
      {children}
    </NacreProvider>
  );
  return render(ui, { wrapper: Wrapper, ...options });
}
