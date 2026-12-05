/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useRelayCoverageStore } from '@/renderer/lib/relayCoverage/relayCoverageStore';

import { RelayCoverageLine } from './RelayCoverageLine';

describe('RelayCoverageLine', () => {
  beforeEach(() => {
    useRelayCoverageStore.setState({ coverage: {} });
  });

  it('shows MeshCom peer-ack count with callsign detail on hover', () => {
    useRelayCoverageStore.getState().set('meshcom:id', '42', {
      protocol: 'meshcom',
      mode: 'peer-ack',
      heardRepeaters: [{ nodeId: 2, name: 'OE1PEER-1' }],
    });
    render(<RelayCoverageLine protocol="meshcom" messageId="42" isOwn identityId="meshcom:id" />);
    const line = screen.getByText(/Acknowledged by/);
    expect(line).toHaveAttribute('title', expect.stringContaining('OE1PEER-1'));
    expect(line).toHaveAttribute('aria-label', expect.stringContaining('OE1PEER-1'));
  });

  it('returns null when there is no coverage', () => {
    const { container } = render(
      <RelayCoverageLine protocol="meshcom" messageId="42" isOwn identityId="meshcom:id" />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
