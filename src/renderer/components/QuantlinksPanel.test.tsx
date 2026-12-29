// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import type {
  QuantlinksEvent,
  QuantlinksGrant,
  QuantlinksResult,
  QuantlinksStatus,
  QuantlinksTransfer,
} from '@/shared/quantlinks-types';

import QuantlinksPanel from './quantlinks/QuantlinksPanel';
import { QuantlinksSection } from './QuantlinksPanel';

const ALL = [
  'network-observe',
  'interface-read',
  'interface-configure',
  'radio-read',
  'radio-configure',
  'object-list',
  'object-transfer',
  'object-send',
  'directory-resolve',
  'service-read',
  'access-request',
];
const grant: QuantlinksGrant = {
  id: 'g1',
  node: 'n1',
  remote: '10.0.0.2:7443',
  expiresAt: 2_000_000_000,
  expired: false,
  revoked: false,
  epoch: 0,
  rules: ALL.map((capability) => ({ capability, resources: [{ kind: 'mailbox', id: null }] })),
  mailbox: 'home',
};
const identity = {
  deviceId: null,
  fingerprint: null,
  enrolled: false,
  mailbox: null,
  directory: null,
};
const directory = {
  identity: 'abc',
  version: 2,
  expiresAt: 2_000_000_000,
  stale: false,
  node: 'peer',
  mailbox: 'home',
  devices: ['laptop'],
  nodeDevices: [],
};
const transfer: QuantlinksTransfer = {
  id: 't1',
  direction: 'upload',
  state: 'done',
  objectId: 'o1',
  mailbox: 'home',
  mode: 'personal-endpoint',
  filename: 'note.txt',
  mediaType: 'text/plain',
  done: 10,
  total: 10,
  resumedFrom: 4,
  destination: null,
  node: 'peer',
  directoryVersion: 2,
  error: null,
};

let status: QuantlinksStatus;
let replies: Record<string, unknown>;
let emit: (event: QuantlinksEvent) => void;
const calls: [string, unknown][] = [];
const refuse = (code: string): QuantlinksResult<never> => ({ ok: false, code });

beforeEach(() => {
  calls.length = 0;
  status = { application: 'app', grant, identity };
  replies = {
    status: () => status,
    connect: () => ({ online: true, error: null, status }),
    transfers: { transfers: [] },
    operations: { operations: [] },
    preset: { rules: grant.rules, arguments: ['object-list:mailbox:home'] },
  };
  const api = window.electronAPI.quantlinks;
  vi.mocked(api.call).mockImplementation(((method: string, params: unknown) => {
    calls.push([method, params]);
    const reply = replies[method];
    const value: unknown =
      typeof reply === 'function' ? (reply as (p: unknown) => unknown)(params) : reply;
    if (value === undefined) return Promise.resolve(refuse('invalid'));
    if ((value as { ok?: boolean }).ok === false) return Promise.resolve(value);
    return Promise.resolve({ ok: true, value });
  }) as typeof api.call);
  vi.mocked(api.onEvent).mockImplementation((listener) => {
    emit = listener;
    return () => {};
  });
});

const press = (name: RegExp) => userEvent.click(screen.getByRole('button', { name }));
const connected = async () => {
  const view = render(<QuantlinksPanel />);
  await screen.findByText('Connected');
  return view;
};

describe('QuantlinksPanel', () => {
  it('starts the sidecar only after the section opens', async () => {
    replies.status = refuse('missing');
    render(<QuantlinksSection />);
    expect(calls).toHaveLength(0);
    const details = screen.getByTestId<HTMLDetailsElement>('quantlinks-section');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(await screen.findByText(/not installed/)).toBeInTheDocument();
  });

  it('pairs remotely with preset options and a comparison code', async () => {
    status = { ...status, grant: null };
    replies.pairRemote = { id: 'p1', label: 'mesh-client', sas: '654321', expiresAt: 0 };
    replies.pairPoll = () => {
      status = { ...status, grant };
      return { approved: true, status };
    };
    render(<QuantlinksPanel />);
    expect(await screen.findByTestId('quantlinks-options')).toHaveTextContent(
      '--grant object-list:mailbox:home',
    );
    await press(/remote node/);
    expect(await screen.findByTestId('quantlinks-sas')).toHaveTextContent('654321');
    expect(await screen.findByText('Connected', {}, { timeout: 5000 })).toBeInTheDocument();
  });

  it('enrolls this device after showing its fingerprint', async () => {
    replies.enrollRequest = {
      request: '{"device":1}',
      identity: { ...identity, deviceId: 'laptop', fingerprint: 'AB CD' },
    };
    replies.enrollCheck = {
      ...identity,
      deviceId: 'laptop',
      enrolled: true,
      mailbox: 'home',
      directory,
    };
    await connected();
    await press(/create enrollment/i);
    expect(await screen.findByTestId('quantlinks-fingerprint')).toHaveTextContent('AB CD');
    await press(/check enrollment/i);
    expect(await screen.findByText('Enrolled as laptop')).toBeInTheDocument();
  });

  it('distinguishes protection modes and stops on revocation', async () => {
    const object = { id: 'o1', mailbox: 'home', size: 2048, createdAt: 1, expiresAt: 2 };
    replies.listObjects = {
      objects: [
        { ...object, mode: 'personal-endpoint' },
        { ...object, id: 'o2', mode: 'service-terminated' },
      ],
    };
    replies.download = { ...transfer, direction: 'download', state: 'paused', node: null };
    const { container } = await connected();
    await press(/show files/i);
    expect(await screen.findByText(/only enrolled devices/i)).toBeInTheDocument();
    expect(screen.getAllByText(/operator can read/).length).toBeGreaterThan(1);
    await userEvent.click(screen.getAllByRole('button', { name: /^save:/i })[0]);
    expect(await screen.findByTestId('quantlinks-transfer')).toHaveAttribute(
      'data-state',
      'paused',
    );
    expect(screen.getByRole('button', { name: /^resume/i })).toBeEnabled();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
    act(() => {
      emit({ event: 'revoked', data: { epoch: 5 } });
    });
    expect(screen.getByRole('alert')).toHaveTextContent('revocation 5');
    expect(screen.queryByTestId('quantlinks-object')).toBeNull();
    expect(screen.queryByRole('button', { name: /^resume/i })).toBeNull();
  });

  it('sends only to the reviewed identity and checks delivery', async () => {
    replies.resolve = { ...directory, destination: 'peer' };
    replies.send = transfer;
    replies.delivery = { state: 'delivered', sent: 10, attempts: 1, refusal: null };
    await connected();
    await userEvent.type(screen.getByLabelText(/recipient mailbox/i), 'home');
    await press(/look up/i);
    await screen.findByTestId('quantlinks-recipient');
    await press(/choose file and send/i);
    expect(calls).toContainEqual(['send', { target: 'home', identity: 'abc' }]);
    await userEvent.click(await screen.findByRole('button', { name: /check delivery/i }));
    expect(await screen.findByText('Delivered')).toBeInTheDocument();
  });

  it('shows pending owner approval and adopts approved access', async () => {
    const operation = {
      id: 'op',
      operation: 'grant',
      resource: 'node',
      expiresAt: 9,
      stage: 'pending',
    };
    replies.listResources = {
      resources: [
        {
          id: 'i1',
          kind: 'interface',
          revision: 3,
          desired: { name: 'lan0', enabled: false },
          observed: {},
        },
      ],
    };
    replies.applyChange = () => {
      replies.operations = {
        operations: [operation, { ...operation, id: 'ok', stage: 'applied' }],
      };
      return { applied: false, operation };
    };
    replies.adoptGrant = status;
    await connected();
    await press(/interfaces/i);
    await userEvent.click(await screen.findByRole('button', { name: 'Turn on: lan0' }));
    expect(await screen.findByText(/nothing changes until/i)).toBeInTheDocument();
    expect(await screen.findByText('Waiting for owner')).toBeInTheDocument();
    expect(calls).toContainEqual([
      'applyChange',
      { resource: 'i1', revision: 3, set: { enabled: true } },
    ]);
    await press(/use approved access/i);
    await waitFor(() => {
      expect(calls).toContainEqual(['adoptGrant', { id: 'ok' }]);
    });
  });

  it('explains an observed path honestly', async () => {
    replies.endpoints = {
      endpoints: [{ serviceId: 'chat', kind: 'generic', hosted: true, active: 0 }],
    };
    replies.probePath = {
      scope: 'relayed',
      protection: 'end-to-end',
      legs: [{ kind: 'mesh', transport: 'mesh-route', from: 'a', to: 'b', rtt_ms: 40 }],
      relays: ['b'],
      unknown_hops: true,
      complete: false,
      usable: true,
      fast_path: 'absent',
    };
    await connected();
    await press(/check path/i);
    await userEvent.click(await screen.findByRole('button', { name: 'Check path: chat' }));
    expect(await screen.findByTestId('quantlinks-path')).toHaveTextContent(
      /40 ms.*hops on this path are unknown/,
    );
  });
});
