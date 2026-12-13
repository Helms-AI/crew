import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';
import type { GuideExtension } from './templates/GuideSite';
import { resolveVersionMeta } from '../scripts/resolve-version.mjs';

const TEST_META = {
  name: 'demo-plugin',
  version: '1.4.2',
  tag: 'v1.4.2',
  commit: 'abc1234',
  builtAt: '2026-12-10T18:00:00Z',
  marketplace: 'Helms-AI/marketplace',
  source: 'plugin.json',
};

describe('Plugin site template', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('displays the live plugin version across header, build facts, and status bar', () => {
    render(<App meta={TEST_META} />);
    const versionMatches = screen.getAllByText('v1.4.2');
    expect(versionMatches.length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByText('abc1234').length).toBeGreaterThanOrEqual(2);
  });

  it('opens the OKF docs browser from the default Crew workbench', () => {
    render(<App meta={TEST_META} />);
    expect(screen.getByLabelText(/task prompt/i)).toBeInTheDocument();
    const header = within(screen.getByRole('banner'));
    fireEvent.click(header.getByRole('link', { name: 'Documentation' }));
    expect(window.location.pathname).toBe('/docs');
    expect(screen.getByRole('heading', { level: 1, name: /documentation/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/task prompt/i)).not.toBeInTheDocument();
  });

  it('routes between a supplied guide and Crew docs without mounting the workbench', () => {
    const extension: GuideExtension = {
      navigation: [{ label: 'Routing', href: '/routing' }],
      entries: [],
      renderPage: (path) => <h1>{path === '/routing' ? 'Role routing' : 'Guide home'}</h1>,
    };
    render(<App meta={TEST_META} extension={extension} />);
    expect(screen.getByRole('heading', { name: 'Guide home' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/task prompt/i)).not.toBeInTheDocument();

    const header = within(screen.getByRole('banner'));
    fireEvent.click(header.getByRole('link', { name: 'Documentation' }));
    expect(screen.getByRole('heading', { level: 1, name: /documentation/i })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Guide home' })).not.toBeInTheDocument();

    fireEvent.click(header.getByRole('link', { name: 'Routing' }));
    expect(window.location.pathname).toBe('/routing');
    expect(screen.getByRole('heading', { name: 'Role routing' })).toBeInTheDocument();
  });

  it('switches harness install commands when selecting another tab', () => {
    render(<App meta={TEST_META} />);
    const codexTab = screen.getByRole('tab', { name: 'OpenAI Codex' });
    fireEvent.click(codexTab);
    expect(codexTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/codex plugin marketplace add/i)).toBeInTheDocument();
  });

  it('toggles between dark and light themes on documentElement', () => {
    document.documentElement.dataset.theme = 'dark';
    render(<App meta={TEST_META} />);
    const toggle = screen.getByRole('button', { name: /toggle color theme/i });
    fireEvent.click(toggle);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('resolves version from VITE_PLUGIN_VERSION env override first', () => {
    const resolved = resolveVersionMeta(process.cwd(), {
      VITE_PLUGIN_NAME: 'override-plugin',
      VITE_PLUGIN_VERSION: '2.3.4',
      VITE_GIT_SHA: 'deadbeef1234',
      VITE_BUILD_DATE: '2026-12-10T12:00:00Z',
    });
    expect(resolved.name).toBe('override-plugin');
    expect(resolved.version).toBe('2.3.4');
    expect(resolved.tag).toBe('v2.3.4');
    expect(resolved.commit).toBe('deadbee');
    expect(resolved.source).toBe('env');
  });
});
