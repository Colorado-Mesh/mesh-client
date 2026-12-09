import { describe, expect, it } from 'vitest';

import { AI_MAX_MESSAGES } from '@/shared/ai-types';
import { followUpContentTokens, isFollowUpQuestionTopicMatch } from '@/shared/aiFollowUpFocus';

import {
  extractQuotedSummaryFocus,
  isFollowUpPasteMatch,
  retainFollowUpMessages,
  selectFollowUpContext,
  selectRelevantMessages,
} from './aiFollowUpContext';

const messages = [
  { at: 1, sender: 'Alice', body: 'Weather looks fine today.' },
  { at: 2, sender: 'Bob', body: 'Agreed, no storms.' },
  { at: 3, sender: 'Trashcan13', body: 'We could add a second repeater on the north ridge.' },
  { at: 4, sender: 'Carol', body: 'Lunch plans?' },
  { at: 5, sender: 'Dave', body: 'Checking in.' },
  { at: 6, sender: 'Eve', body: 'Still here.' },
  { at: 7, sender: 'Frank', body: 'Ack.' },
  { at: 8, sender: 'Grace', body: 'Ping.' },
  { at: 9, sender: 'Heidi', body: 'Pong.' },
  { at: 10, sender: 'Ivan', body: 'Copy.' },
];

describe('retainFollowUpMessages', () => {
  it('returns all messages under the body-char cap', () => {
    const retained = retainFollowUpMessages(messages, 10_000);
    expect(retained.clipped).toBe(false);
    expect(retained.messages).toEqual(messages);
  });

  it('keeps the newest window when over the body-char cap', () => {
    const long = Array.from({ length: 20 }, (_, index) => ({
      at: index + 1,
      sender: `N${index}`,
      body: 'x'.repeat(100),
    }));
    const retained = retainFollowUpMessages(long, 350);
    expect(retained.clipped).toBe(true);
    expect(retained.messages.length).toBeGreaterThan(0);
    expect(retained.messages.at(-1)?.at).toBe(20);
    expect(
      retained.messages.reduce((sum, message) => sum + message.body.length, 0),
    ).toBeLessThanOrEqual(350 + 100);
    expect(retained.messages[0]?.at).toBeGreaterThan(1);
  });

  it('retains short transcripts under 64k chars without falsely marking multi-pass summaries clipped (CHAT-31)', () => {
    const shortMessages = Array.from({ length: AI_MAX_MESSAGES + 1 }, (_, index) => ({
      at: index + 1,
      sender: `N${index}`,
      body: `msg ${index}`,
    }));
    const retained = retainFollowUpMessages(shortMessages);
    expect(retained.clipped).toBe(false);
    expect(retained.messages).toHaveLength(AI_MAX_MESSAGES + 1);
  });
});

describe('selectFollowUpContext', () => {
  it('prefers retained messages over digests', () => {
    const selected = selectFollowUpContext(
      'how?',
      'summary',
      { messages, digests: ['Dense digest one', 'Dense digest two'], limited: false },
      'remote',
    );
    expect(selected.contextKind).toBe('transcript');
    expect(selected.messages).toEqual(messages);
  });

  it('falls back to digests when no messages were retained', () => {
    const selected = selectFollowUpContext(
      'how?',
      'summary',
      { digests: ['Dense digest one', 'Dense digest two'], limited: true },
      'remote',
    );
    expect(selected.contextKind).toBe('digests');
    expect(selected.messages).toHaveLength(2);
    expect(selected.messages[0]?.body).toBe('Dense digest one');
  });

  it('returns the full transcript for endpoint engines', () => {
    const selected = selectFollowUpContext(
      'how?',
      'Trashcan13 suggested expanding the mesh.',
      { messages, limited: false },
      'remote',
    );
    expect(selected.contextKind).toBe('transcript');
    expect(selected.messages).toEqual(messages);
  });

  it('returns limited none when no context was retained', () => {
    expect(selectFollowUpContext('how?', 'summary', undefined, 'os')).toEqual({
      messages: [],
      contextKind: 'none',
      limited: true,
    });
  });

  it.each(['local', 'remote', 'os', 'bundled'] as const)(
    'caps follow-up context to <= AI_MAX_MESSAGES on %s engine for stopword queries and oversized transcripts (CHAT-31)',
    (engine) => {
      const many = Array.from({ length: 700 }, (_, index) => ({
        at: index + 1,
        sender: `Node${index}`,
        body: `short ping ${index}`,
      }));
      const selected = selectFollowUpContext(
        'who?',
        '',
        { messages: many, limited: false },
        engine,
      );
      expect(selected.contextKind).toBe('transcript');
      expect(selected.messages.length).toBeLessThanOrEqual(AI_MAX_MESSAGES);
      expect(selected.limited).toBe(true);
      expect(selected.messages.at(-1)?.at).toBe(700);
    },
  );

  it.each(['os', 'bundled'] as const)(
    'caps >500 focus matches to <= AI_MAX_MESSAGES on %s engine (CHAT-31)',
    (engine) => {
      const bullet = 'Nodes keep flooding the mesh with location telemetry.';
      const focusSummary = `One-offs:\n* ${bullet}`;
      const manyFocus = Array.from({ length: 650 }, (_, index) => ({
        at: index + 1,
        sender: `Tracker${index}`,
        body: `Nodes flooding mesh location telemetry update ${index}.`,
      }));
      const selected = selectFollowUpContext(
        `expand on "* ${bullet}"`,
        focusSummary,
        { messages: manyFocus, limited: false },
        engine,
      );
      expect(selected.messages.length).toBeLessThanOrEqual(AI_MAX_MESSAGES);
      expect(selected.limited).toBe(true);
      expect(selected.messages.at(-1)?.at).toBe(650);
    },
  );

  it('reports limited=true when on-device relevance selection omits rows under AI_MAX_MESSAGES', () => {
    const sixty = Array.from({ length: 60 }, (_, index) => ({
      at: index + 1,
      sender: `Node${index}`,
      body: `msg ${index}`,
    }));
    const selected = selectFollowUpContext(
      'who?',
      'OK.',
      { messages: sixty, limited: false },
      'os',
    );
    expect(selected.messages).toHaveLength(24);
    expect(selected.limited).toBe(true);
  });

  it('reserves capacity for the newest 8 rows even when 500 older rows match a pasted substring', () => {
    const repeatedPaste = 'Emergency shelter opened at community hall';
    const olderMatches = Array.from({ length: 500 }, (_, index) => ({
      at: index + 1,
      sender: `Older${index}`,
      body: repeatedPaste,
    }));
    const recent = Array.from({ length: 8 }, (_, index) => ({
      at: 600 + index,
      sender: `Recent${index}`,
      body: `latest check-in ${index}`,
    }));
    const selected = selectRelevantMessages(repeatedPaste, 'summary', [...olderMatches, ...recent]);
    expect(selected).toHaveLength(AI_MAX_MESSAGES);
    for (const row of recent) {
      expect(selected).toContainEqual(row);
    }
  });
});

const multiTopicSummary = `**Conversations**

* Half Live Elecrow asked what M3SHGHØST 03 said, after mentioning that there are no laws with "claws" in the mesh.
* M3SHGHØST 03 replied with a statement about handling brown liquor due to brandy dependence.

**One-offs**

* A user mentioned nodes flooding the mesh with location traffic to "map".
* Another user expressed difficulty in handling brown liquor due to brandy dependence.
* Users discussed byte hash modes and rye whiskey, old-fashioned cocktails.`;

const mapBullet = 'A user mentioned nodes flooding the mesh with location traffic to "map".';

describe('extractQuotedSummaryFocus', () => {
  it('returns the One-offs bullet quoted in the question', () => {
    const focus = extractQuotedSummaryFocus(`expand on "* ${mapBullet}"`, multiTopicSummary);
    expect(focus).toBe(mapBullet);
  });

  it('returns null when the question does not point at a summary slice', () => {
    expect(extractQuotedSummaryFocus('how?', multiTopicSummary)).toBeNull();
  });
});

describe('selectRelevantMessages', () => {
  it('uses summary tokens so how? can still find the subject', () => {
    const selected = selectRelevantMessages(
      'how?',
      'Trashcan13 suggested expanding the mesh to accommodate more users.',
      messages,
      4,
    );
    expect(selected.some((message) => message.sender === 'Trashcan13')).toBe(true);
    expect(selected.at(-1)?.at).toBe(10);
  });

  it('dedupes and sorts chronologically while keeping newest messages', () => {
    const selected = selectRelevantMessages('repeater ridge', 'north ridge repeater', messages, 3);
    const ats = selected.map((message) => message.at);
    expect(ats).toEqual([...ats].sort((a, b) => a - b));
    expect(new Set(ats).size).toBe(ats.length);
    expect(selected.some((message) => message.at === 10)).toBe(true);
  });

  it('force-includes an exact pasted channel body among distractors', () => {
    const body = 'We could add a second repeater on the north ridge.';
    const selected = selectRelevantMessages(body, 'unrelated summary about weather', messages, 3);
    expect(selected.some((message) => message.body === body)).toBe(true);
    expect(isFollowUpPasteMatch(body, body)).toBe(true);
  });

  it('force-includes the quoted map one-off without mid-list brandy distractors', () => {
    const topicMessages = [
      {
        at: 1,
        sender: 'MapWatcher',
        body: 'Nodes keep flooding the mesh with location traffic just to map.',
      },
      {
        at: 2,
        sender: 'Half Live Elecrow',
        body: 'There are no laws with claws in the mesh.',
      },
      {
        at: 3,
        sender: 'M3SHGHØST 03',
        body: 'I have difficulty handling brown liquor due to brandy dependence.',
      },
      {
        at: 4,
        sender: 'BarTalk',
        body: 'Byte hash modes and rye whiskey make a fine old-fashioned.',
      },
      ...Array.from({ length: 8 }, (_, index) => ({
        at: 10 + index,
        sender: `N${index}`,
        body: `Recent ack filler ${index}.`,
      })),
    ];
    const selected = selectRelevantMessages(
      `expand on "* ${mapBullet}"`,
      multiTopicSummary,
      topicMessages,
      1,
    );
    expect(selected.some((message) => message.sender === 'MapWatcher')).toBe(true);
    expect(selected.some((message) => /brandy/i.test(message.body))).toBe(false);
    expect(selected.some((message) => message.sender === 'Half Live Elecrow')).toBe(false);
  });

  it('fills remaining slots with higher-scoring topic matches before lower ones', () => {
    const messages = [
      { at: 1, sender: 'Weak', body: 'routing note only' },
      { at: 2, sender: 'Strong', body: 'routing collisions on the north ridge path' },
      { at: 3, sender: 'Mid', body: 'routing collisions tonight' },
      ...Array.from({ length: 8 }, (_, index) => ({
        at: 10 + index,
        sender: `N${index}`,
        body: `Recent ack filler ${index}.`,
      })),
    ];
    const selected = selectRelevantMessages(
      'what about routing collisions?',
      'Conversations:\n- Alice said hello.\n',
      messages,
      2,
    );
    expect(selected.some((message) => message.sender === 'Strong')).toBe(true);
    expect(selected.some((message) => message.sender === 'Mid')).toBe(true);
    expect(selected.some((message) => message.sender === 'Weak')).toBe(false);
  });

  it('does not let topic matches exceed max or displace a paste match', () => {
    const pasted = 'Exact pasted body that must stay selected for grounding.';
    const messages = [
      { at: 1, sender: 'Paste', body: pasted },
      ...Array.from({ length: 40 }, (_, index) => ({
        at: index + 2,
        sender: `Topic${index}`,
        body: `routing collisions note ${index}`,
      })),
    ];
    const selected = selectRelevantMessages(
      `${pasted} what about routing collisions?`,
      'Conversations:\n- Alice said hello.\n- Bob mentioned weather.\n',
      messages,
      3,
    );
    expect(selected.some((message) => message.body === pasted)).toBe(true);
    // Topic fill is capped at max; newest-8 may still append afterward.
    const earlyTopic = selected.filter((message) => message.body !== pasted && message.at <= 33);
    expect(earlyTopic.length).toBeLessThanOrEqual(2);
  });

  it('keeps 2-byte topic messages for an unquoted topic ask among coffee filler', () => {
    const twoByteSummary = [
      'Conversations:',
      '- Half Live: suggested changing to 2-byte addresses for routing and usage stats.',
      '- Specter 6: asked about the effect of 2-byte addresses on radio/messages.',
      '- Gadget: explained the benefits of 2-byte addresses, including avoiding collisions between repeaters.',
      '',
      'One-offs:',
      '- KE4IQR-1: sent a greeting to Evans.',
      '- KC0SIQ-03: shared their morning coffee routine of catching up.',
    ].join('\n');
    const topicMessages = [
      {
        at: 1,
        sender: 'Half Live',
        body: 'We should switch routing to 2-byte addresses.',
      },
      {
        at: 2,
        sender: 'Specter 6',
        body: 'How do 2-byte addresses affect radio messages?',
      },
      {
        at: 3,
        sender: 'Gadget',
        body: '2-byte addresses avoid collisions between repeaters.',
      },
      {
        at: 4,
        sender: 'KC0SIQ-03',
        body: 'Morning coffee and catching up on the mesh.',
      },
      ...Array.from({ length: 8 }, (_, index) => ({
        at: 10 + index,
        sender: `N${index}`,
        body: `Recent ack filler ${index}.`,
      })),
    ];
    const question = 'tell me everything about the 2-byte conversation';
    expect(followUpContentTokens(question)).toEqual(expect.arrayContaining(['byte', '2byte']));
    expect(extractQuotedSummaryFocus(question, twoByteSummary)).toMatch(/2-byte addresses/i);
    const selected = selectRelevantMessages(question, twoByteSummary, topicMessages, 4);
    expect(selected.some((message) => message.sender === 'Half Live')).toBe(true);
    expect(selected.some((message) => message.sender === 'Specter 6')).toBe(true);
    expect(selected.some((message) => message.sender === 'Gadget')).toBe(true);
    expect(
      isFollowUpQuestionTopicMatch(question, {
        at: 1,
        sender: 'Half Live',
        body: 'We should switch routing to 2-byte addresses.',
      }),
    ).toBe(true);
    expect(
      isFollowUpQuestionTopicMatch(question, {
        at: 4,
        sender: 'KC0SIQ-03',
        body: 'Morning coffee and catching up on the mesh.',
      }),
    ).toBe(false);
  });
});
