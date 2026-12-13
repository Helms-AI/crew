import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App';

const TEST_META = {
  name: 'crew',
  version: '0.1.0',
  tag: 'v0.1.0',
  commit: 'abc1234',
  builtAt: '2026-12-11T00:00:00Z',
  marketplace: 'Helms-AI/marketplace',
  source: 'plugin.json',
};

describe('Crew Atomic Design Workbench', () => {
  it('renders the interactive routing slip, compiled policy, and prompt hook previews', () => {
    render(<App meta={TEST_META} />);
    expect(screen.getByRole('heading', { name: /interactive context role router/i })).toBeInTheDocument();
    expect(screen.getByText(/claude code hook/i)).toBeInTheDocument();
    expect(screen.getByText(/antigravity hook/i)).toBeInTheDocument();
    expect(screen.getByText(/Claude Opus Delegate/i)).toBeInTheDocument();
  });

  it('switches to greenfield bespoke Hallmark preset and updates design mode', () => {
    render(<App meta={TEST_META} />);
    fireEvent.click(screen.getByRole('button', { name: /bespoke hallmark landing/i }));
    expect(screen.getByText(/design mode: bespoke-hallmark/i)).toBeInTheDocument();
    const designerButton = screen.getByRole('button', { name: /S1 · designer/i });
    fireEvent.click(designerButton);
    expect(screen.getByText(/Design Strategy: hallmark-bespoke-first/i)).toBeInTheDocument();
  });

  it('re-routes dynamically when the user edits the live task prompt', () => {
    render(<App meta={TEST_META} />);
    const input = screen.getByLabelText(/task prompt/i);
    fireEvent.change(input, {
      target: { value: 'Plan first (do not execute): write an ADR for GoF and EIP routing boundaries' },
    });
    expect(screen.getByText(/primary: architect/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /S3 · coder/i })).not.toBeInTheDocument();
  });
});
