// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { ChatMessageRouteMapStep } from '@/renderer/lib/chatMessageRouteView';
import type { MeshNode } from '@/renderer/lib/types';

import { MessageRouteLayer } from './MessageRouteLayer';

const fitBounds = vi.fn();
const flyTo = vi.fn();
const invalidateSize = vi.fn();

vi.mock('react-leaflet', () => ({
  useMap: () => ({ fitBounds, flyTo, invalidateSize }),
  CircleMarker: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="circle-marker">{children}</div>
  ),
  Polyline: () => <div data-testid="polyline" />,
  Popup: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

function makeNode(id: number, name: string, lat: number | null, lon: number | null): MeshNode {
  return {
    node_id: id,
    long_name: name,
    short_name: name.slice(0, 4),
    hw_model: 'Repeater',
    battery: 100,
    snr: 5,
    rssi: -90,
    last_heard: 100,
    latitude: lat,
    longitude: lon,
    favorited: false,
  };
}

const STEPS: ChatMessageRouteMapStep[] = [
  {
    key: 'sender:1',
    kind: 'sender',
    label: 'Alice',
    candidates: [{ nodeId: 1, name: 'Alice' }],
  },
  {
    key: 'relay:0',
    kind: 'relay',
    label: '',
    hash: 'aa',
    candidates: [
      { nodeId: 2, name: 'Relay A' },
      { nodeId: 3, name: 'Relay B' },
    ],
    preferredNodeId: 2,
  },
  {
    key: 'self:9',
    kind: 'self',
    label: 'You',
    candidates: [{ nodeId: 9, name: 'You' }],
  },
];

describe('MessageRouteLayer', () => {
  it('ignores Escape while parked (active=false) or while a modal dialog is open', () => {
    const onClose = vi.fn();
    const nodes = new Map<number, MeshNode>([
      [1, makeNode(1, 'Alice', 39.7, -105)],
      [2, makeNode(2, 'Relay A', 39.8, -105.1)],
      [3, makeNode(3, 'Relay B', null, null)],
      [9, makeNode(9, 'You', 39.9, -105.2)],
    ]);
    const { rerender } = render(
      <MessageRouteLayer steps={STEPS} nodes={nodes} active={false} onClose={onClose} />,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <>
        <div role="dialog" aria-modal="true" />
        <MessageRouteLayer steps={STEPS} nodes={nodes} active onClose={onClose} />
      </>,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    rerender(<MessageRouteLayer steps={STEPS} nodes={nodes} active onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows possibleNote for ambiguous steps even when only one candidate is positioned, without claiming no line is drawn', () => {
    const nodes = new Map<number, MeshNode>([
      [1, makeNode(1, 'Alice', 39.7, -105)],
      [2, makeNode(2, 'Relay A', 39.8, -105.1)],
      [3, makeNode(3, 'Relay B', null, null)],
      [9, makeNode(9, 'You', 39.9, -105.2)],
    ]);
    render(<MessageRouteLayer steps={STEPS} nodes={nodes} active onClose={vi.fn()} />);
    expect(screen.getByText(/Dashed lines show contacts that match/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /2 possible repeaters/i }));
    expect(screen.queryByText(/so the line is not drawn across it/i)).not.toBeInTheDocument();
  });
});
