import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import {
  type MeshcoreIataAirport,
  setMeshcoreIataAirportsForTests,
} from '@/renderer/lib/meshcoreMqttIataCatalog';

import { ColoradoMeshIataWarning } from './ColoradoMeshIataWarning';

const SAMPLE_AIRPORTS: MeshcoreIataAirport[] = [
  {
    code: 'DEN',
    name: 'Denver International Airport',
    city: 'Denver',
    lat: 39.8607,
    lon: -104.6854,
  },
  {
    code: 'FNL',
    name: 'Northern Colorado Regional',
    city: 'Loveland',
    lat: 40.5833,
    lon: -105.0833,
  },
  { code: 'WBU', name: 'Boulder Municipal', city: 'Boulder', lat: 40.0374, lon: -105.2311 },
  { code: 'SEA', name: 'Seattle-Tacoma', city: 'Seattle', lat: 47.4489, lon: -122.3094 },
];

describe('ColoradoMeshIataWarning', () => {
  afterEach(() => {
    setMeshcoreIataAirportsForTests(null);
  });

  it('renders nothing for allowed Colorado codes or test', () => {
    const { container } = render(
      <ColoradoMeshIataWarning topicPrefix="meshcore/DEN" onApplyTopicPrefix={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('warns on WBU and offers one-click switch to DEN with no axe violations', async () => {
    setMeshcoreIataAirportsForTests(SAMPLE_AIRPORTS);
    const onApply = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <ColoradoMeshIataWarning topicPrefix="meshcore/WBU" onApplyTopicPrefix={onApply} />,
    );

    expect(screen.getByRole('status')).toHaveTextContent(/WBU is rejected by the broker/i);
    const applyBtn = await screen.findByRole('button', { name: 'Use DEN' });
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();

    await user.click(applyBtn);
    expect(onApply).toHaveBeenCalledWith('meshcore/DEN');
  });

  it('omits the suggestion button for airports far outside Colorado', async () => {
    setMeshcoreIataAirportsForTests(SAMPLE_AIRPORTS);
    render(<ColoradoMeshIataWarning topicPrefix="meshcore/SEA" onApplyTopicPrefix={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent(/SEA is rejected by the broker/i);
    await waitFor(() => {
      expect(screen.queryByRole('button')).toBeNull();
    });
  });
});
