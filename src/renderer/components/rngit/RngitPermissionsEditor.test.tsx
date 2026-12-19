/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { RngitPermissionsEditor } from './RngitPermissionsEditor';

const ADMIN = '128eb883f0c94439bdb2069947319022';

describe('RngitPermissionsEditor', () => {
  it('shows canonical rules without contradictory public + per-identity read lines', () => {
    render(
      <RngitPermissionsEditor
        value={`adm:${ADMIN}\nr:${ADMIN}\nr:all`}
        onChange={() => {}}
        allowCreate
      />,
    );
    const preview = screen.getByLabelText('rngitPermissions.previewAria');
    expect(preview.textContent).toBe(`r:all\nadm:${ADMIN}`);
  });

  it('switches to restricted and removes the public read rule', () => {
    const onChange = vi.fn();
    render(
      <RngitPermissionsEditor value={`adm:${ADMIN}\nr:all`} onChange={onChange} allowCreate />,
    );
    fireEvent.click(screen.getByText('rngitPermissions.readRestricted'));
    expect(onChange).toHaveBeenCalledWith(`adm:${ADMIN}`);
  });

  it('adds the current identity as admin with a push button', () => {
    const onChange = vi.fn();
    render(
      <RngitPermissionsEditor
        value=""
        onChange={onChange}
        currentIdentityHash="0123456789abcdef0123456789abcdef"
      />,
    );
    fireEvent.click(screen.getByText('rngitPermissions.makeCurrentAdmin'));
    expect(onChange).toHaveBeenCalledWith('adm:0123456789abcdef0123456789abcdef');
  });

  it('keeps zero-permission draft identities when the controlled value is re-applied', async () => {
    const current = '0123456789abcdef0123456789abcdef';
    function Controlled() {
      const [value, setValue] = useState('');
      return (
        <RngitPermissionsEditor value={value} onChange={setValue} currentIdentityHash={current} />
      );
    }
    render(<Controlled />);
    fireEvent.click(screen.getByText('rngitPermissions.addCurrent'));
    expect(await screen.findByText(current)).toBeTruthy();
    expect(screen.getByLabelText('rngitPermissions.previewAria').textContent).toBe(
      'rngitPermissions.previewEmpty',
    );

    fireEvent.click(screen.getByText('rngitPermissions.permission.admin'));
    await waitFor(() => {
      expect(screen.getByLabelText('rngitPermissions.previewAria').textContent).toBe(
        `adm:${current}`,
      );
    });
    fireEvent.click(screen.getByText('rngitPermissions.permission.admin'));
    expect(await screen.findByText(current)).toBeTruthy();
    expect(screen.getByLabelText('rngitPermissions.previewAria').textContent).toBe(
      'rngitPermissions.previewEmpty',
    );
  });

  it('keeps an added identity visible in public/blocked read modes without a read grant', async () => {
    const hash = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    function Controlled() {
      const [value, setValue] = useState('r:all');
      return <RngitPermissionsEditor value={value} onChange={setValue} />;
    }
    render(<Controlled />);
    fireEvent.change(screen.getByLabelText('rngitPermissions.hashAria'), {
      target: { value: hash },
    });
    fireEvent.click(screen.getByText('rngitPermissions.addIdentity'));
    expect(await screen.findByText(hash)).toBeTruthy();
    expect(screen.getByLabelText('rngitPermissions.previewAria').textContent).toBe('r:all');
  });
});
