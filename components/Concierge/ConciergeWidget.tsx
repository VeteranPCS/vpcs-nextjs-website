'use client';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { featureFlags } from '@/lib/feature-flags';
import MessageRenderer from './MessageRenderer';
import styles from './ConciergeWidget.module.css';
import type { AgentListItem } from './AgentCard';
import { useConcierge } from './ConciergeProvider';
import {
  captureAnalyticsEvent,
  formTrackingPayload,
  getOrCreateVisitorId,
} from '@/lib/analytics/client';
import { queryMetrics } from '@/lib/analytics/sanitizer';

const PANEL_TITLE = 'VeteranPCS Concierge';
const GREETING =
  "Hi — I'm the VeteranPCS concierge. I can help you find a vetted military-friendly agent or lender, look up BAH rates, or answer PCS questions. Where are you headed?";

interface ChatBubbleIconProps {
  className?: string;
}

function ChatBubbleIcon({ className }: ChatBubbleIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-5 w-5"
    >
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="h-5 w-5"
    >
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  );
}

const FOCUSABLE_SELECTOR =
  'a[href], area[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), iframe, object, embed, [tabindex="0"], [contenteditable]';
const SCROLL_BOTTOM_THRESHOLD = 48;

interface PageContextHolder {
  path: string | undefined;
  topic: string | undefined;
}

export default function ConciergeWidget() {
  const { isOpen, open, close, pendingSeed, clearPendingSeed } = useConcierge();
  const pathname = usePathname();
  const hasBlogStickyCta = /^\/blog\/[^/]+\/?$/.test(pathname ?? '');
  const panelRef = useRef<HTMLDivElement | null>(null);
  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);
  const seedConsumedRef = useRef<boolean>(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const messageRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const anchoredAssistantMessageRef = useRef<string | null>(null);
  const anchoredUserMessageRef = useRef<string | null>(null);
  const wasNearBottomRef = useRef<boolean>(true);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  // The article action bar already has its own clearance. Where a floating
  // launcher would cover controls, a comparison or a photo, temporarily
  // yield that space. The open panel and its focus management stay untouched.
  useEffect(() => {
    const launcher = launcherRef.current;
    if (!launcher || isOpen || !hasBlogStickyCta || typeof IntersectionObserver === 'undefined') return;
    const article = document.querySelector('[data-steph-article]');
    if (!article?.matches('[data-reader-layout]') && !article?.querySelector('#buyer-help, [data-buyer-finder]')) return;
    const sections = article.querySelectorAll('#buyer-help, [data-buyer-finder], header, [data-comparison], [data-reader-visual]');

    let observer: IntersectionObserver;
    function observeFootprint(button: HTMLButtonElement) {
      observer?.disconnect();
      const box = button.getBoundingClientRect();
      // Limit observation to the button's actual footprint, including safe-area
      // offsets. Its CSS visibility changes do not change that rectangle.
      const margins = [-box.top, box.right - innerWidth, box.bottom - innerHeight, -box.left];
      const touching = new Set<Element>();
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) touching.add(entry.target);
          else touching.delete(entry.target);
        }
        button.toggleAttribute('data-clear-buyer-controls', touching.size > 0);
      }, { rootMargin: margins.map(margin => (margin + 6) + 'px').join(' ') });
      sections.forEach(section => observer.observe(section));
    }
    const resize = () => observeFootprint(launcher);
    resize();
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      observer.disconnect();
      launcher.removeAttribute('data-clear-buyer-controls');
    };
  }, [pathname, hasBlogStickyCta, isOpen]);

  const pageContextRef = useRef<PageContextHolder>({
    path: undefined,
    topic: undefined,
  });

  useEffect(() => {
    pageContextRef.current.path = pathname ?? undefined;
  }, [pathname]);

  useEffect(() => {
    pageContextRef.current.topic = pendingSeed?.topic;
  }, [pendingSeed]);

  // The transport closure runs at send time (outside render), so reading
  // pageContextRef.current here is safe — the react-hooks/refs lint rule
  // can't tell that and flags it as render-time access.
  const transport = useMemo(
    () =>
      // eslint-disable-next-line react-hooks/refs
      new DefaultChatTransport({
        api: '/api/chat',
        prepareSendMessagesRequest({ messages, id, trigger, messageId }) {
          const visitorId = getOrCreateVisitorId();
          return {
            headers: { 'x-vpcs-visitor-id': visitorId },
            body: {
              id,
              trigger,
              messageId,
              messages,
              analyticsContext: formTrackingPayload(),
              pageContext: {
                path: pageContextRef.current.path,
                topic: pageContextRef.current.topic,
              },
            },
          };
        },
      }),
    [],
  );

  const { messages, sendMessage, status, error, addToolApprovalResponse } = useChat({
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  });

  const isStreaming = status === 'submitted' || status === 'streaming';

  // Consume pending seed once on open.
  useEffect(() => {
    if (!isOpen) return;
    if (seedConsumedRef.current) return;
    if (!pendingSeed?.openingMessage) return;
    if (messages.length > 0) return;
    seedConsumedRef.current = true;
    captureAnalyticsEvent('concierge_message_sent', {
      source_page_path: pathname ?? undefined,
      input_origin: 'seeded_cta',
      concierge_topic: pendingSeed.topic,
      ...queryMetrics(pendingSeed.openingMessage),
    });
    void sendMessage({ text: pendingSeed.openingMessage });
    clearPendingSeed();
  }, [isOpen, pendingSeed, messages.length, pathname, sendMessage, clearPendingSeed]);

  // Reset seed-consumed flag when the panel closes so a future open works.
  useEffect(() => {
    if (!isOpen) {
      seedConsumedRef.current = false;
    }
  }, [isOpen]);

  // ESC closes and basic focus trap.
  useEffect(() => {
    if (!isOpen) return;
    previousActiveElementRef.current = document.activeElement as HTMLElement | null;

    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = panelRef.current;
      if (!root) return;
      const focusables = Array.from(
        root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => !el.hasAttribute('disabled') && el.tabIndex !== -1);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey) {
        if (active === first || !root.contains(active)) {
          event.preventDefault();
          last?.focus();
        }
      } else {
        if (active === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    }

    document.addEventListener('keydown', handleKey);
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);

    return () => {
      document.removeEventListener('keydown', handleKey);
      window.clearTimeout(focusTimer);
      const prev = previousActiveElementRef.current;
      // Closing remounts the launcher, so the old active element may be detached.
      window.requestAnimationFrame(() => {
        // Read the newly mounted targets after close, not the nodes from effect setup.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        if (panelRef.current) return;
        // eslint-disable-next-line react-hooks/exhaustive-deps
        const target = prev?.isConnected && prev !== document.body ? prev : launcherRef.current;
        target?.focus();
      });
    };
  }, [isOpen, close]);

  const updateNearBottomState = useCallback(() => {
    const el = listRef.current;
    if (!el) return true;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNearBottom = distanceFromBottom < SCROLL_BOTTOM_THRESHOLD;
    wasNearBottomRef.current = isNearBottom;
    setShowJumpToLatest(!isNearBottom);
    return isNearBottom;
  }, []);

  const handleListScroll = useCallback(() => {
    updateNearBottomState();
  }, [updateNearBottomState]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    wasNearBottomRef.current = true;
    setShowJumpToLatest(false);
  }, []);

  const registerMessageRef = useCallback(
    (id: string) => (node: HTMLDivElement | null) => {
      if (node) {
        messageRefs.current.set(id, node);
      } else {
        messageRefs.current.delete(id);
      }
    },
    [],
  );

  useEffect(() => {
    if (!isOpen) return;
    const el = listRef.current;
    if (!el) return;
    const latest = messages[messages.length - 1];
    if (!latest) {
      updateNearBottomState();
      return;
    }

    if (latest.role === 'user' && anchoredUserMessageRef.current !== latest.id) {
      anchoredUserMessageRef.current = latest.id;
      window.requestAnimationFrame(() => scrollToBottom());
      return;
    }

    if (
      latest.role === 'assistant' &&
      anchoredAssistantMessageRef.current !== latest.id
    ) {
      anchoredAssistantMessageRef.current = latest.id;
      window.requestAnimationFrame(() => {
        const node = messageRefs.current.get(latest.id);
        if (node) {
          node.scrollIntoView({ block: 'start' });
          updateNearBottomState();
        }
      });
      return;
    }

    if (wasNearBottomRef.current && latest.role !== 'assistant') {
      window.requestAnimationFrame(() => scrollToBottom());
    }
  }, [isOpen, messages, scrollToBottom, updateNearBottomState]);

  const handleSelectAgent = (item: AgentListItem) => {
    if (isStreaming) return;
    const text = `I want VeteranPCS to help me start intake with ${item.name} for my PCS move. Please collect any missing contact details before sending anything.`;
    captureAnalyticsEvent('concierge_message_sent', {
      source_page_path: pathname ?? undefined,
      input_origin: 'agent_card',
      partner_type: item.role,
      partner_salesforce_id: item.id,
      ...queryMetrics(text),
    });
    void sendMessage({ text });
  };

  const handleApprove = useCallback(
    (id: string, approved: boolean, toolName?: string) => {
      captureAnalyticsEvent('concierge_tool_approval_responded', {
        tool_name: toolName,
        approved,
      });
      void addToolApprovalResponse({ id, approved });
    },
    [addToolApprovalResponse],
  );

  const inputFormRef = useRef<HTMLFormElement | null>(null);
  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formEl = event.currentTarget;
    const field = formEl.elements.namedItem('concierge-input') as HTMLInputElement | null;
    if (!field) return;
    const text = field.value.trim();
    if (!text) return;
    if (isStreaming) return;
    captureAnalyticsEvent('concierge_message_sent', {
      source_page_path: pathname ?? undefined,
      ...queryMetrics(text),
    });
    void sendMessage({ text });
    field.value = '';
  };

  if (!featureFlags.conciergeEnabled) {
    return null;
  }

  return (
    <>
      {!isOpen ? (
        <button
          type="button"
          ref={launcherRef}
          onClick={() => open()}
          aria-label="Open chat with VeteranPCS concierge"
          className={`fixed ${hasBlogStickyCta ? styles.blogLauncher : 'bottom-6'} right-6 z-concierge h-14 w-14 rounded-full bg-primary text-white shadow-lg flex items-center justify-center motion-safe:transition-colors hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-red`}
        >
          <ChatBubbleIcon className="h-6 w-6" />
        </button>
      ) : null}

      {isOpen ? (
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={PANEL_TITLE}
          className="fixed z-concierge-panel bg-white shadow-2xl flex flex-col inset-0 sm:inset-auto sm:right-6 sm:bottom-20 sm:h-[min(560px,calc(100dvh-6rem))] sm:w-[380px] sm:rounded-xl overflow-hidden border border-gray-200"
        >
          {/* Header */}
          <div className="bg-primary text-white px-4 py-3 flex items-center justify-between">
            <span className="font-semibold text-base">{PANEL_TITLE}</span>
            <button
              type="button"
              onClick={close}
              aria-label="Close concierge"
              className="inline-flex h-11 w-11 items-center justify-center rounded-md text-white motion-safe:transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <CloseIcon />
            </button>
          </div>

          {/* Message list */}
          <div
            ref={listRef}
            onScroll={handleListScroll}
            className="flex-1 overflow-y-auto px-3 py-3 flex flex-col gap-3 bg-gray-50"
          >
            {messages.length === 0 ? (
              <div className="rounded-lg bg-white border border-gray-200 p-3 text-sm text-gray-800">
                {GREETING}
              </div>
            ) : null}

            {messages.map((message) => (
              <div key={message.id} ref={registerMessageRef(message.id)}>
                <MessageRenderer
                  message={message}
                  onSelectAgent={handleSelectAgent}
                  onApprove={handleApprove}
                />
              </div>
            ))}

            {error ? (
              <div className="rounded-lg border border-gray-200 bg-white p-3 text-sm text-gray-600">
                Something went wrong — try again or reach us at support@veteranpcs.com
              </div>
            ) : null}

            {showJumpToLatest ? (
              <button
                type="button"
                onClick={() => scrollToBottom('smooth')}
                className="sticky bottom-0 self-center rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-primary shadow-sm motion-safe:transition-colors hover:bg-primary/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-red"
              >
                Jump to latest
              </button>
            ) : null}
          </div>

          {/* Input footer */}
          <form
            ref={inputFormRef}
            onSubmit={handleSubmit}
            className="border-t border-gray-200 bg-white p-2 flex items-center gap-2"
          >
            <label htmlFor="concierge-input" className="sr-only">
              Message the concierge
            </label>
            <input
              ref={inputRef}
              id="concierge-input"
              name="concierge-input"
              type="text"
              autoComplete="off"
              placeholder="Type a message…"
              disabled={isStreaming}
              className="flex-1 min-h-[44px] rounded-md border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary disabled:bg-gray-100"
            />
            <button
              type="submit"
              disabled={isStreaming}
              aria-label="Send message"
              className="inline-flex h-11 w-11 items-center justify-center rounded-md bg-accent-red text-white motion-safe:transition-colors hover:bg-accent-red-dark disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <SendIcon />
            </button>
          </form>
        </div>
      ) : null}
    </>
  );
}
