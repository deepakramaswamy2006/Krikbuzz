import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Heart, Send } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatMessageView } from '@krikbuzz/shared';
import { subscribeMatchEvents } from '../../hooks/useLiveMatch';
import { ApiError, chatApi } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';
import { useDemoStore } from '../../store/demoStore';
import { Avatar, Button } from '../ui/primitives';

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}

function formatMessageTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function ChatPanel({ matchId = 'demo' }: { matchId?: string }) {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = Boolean(token && user);

  const [text, setText] = useState('');
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'warn'; text: string } | null>(
    null,
  );
  const reactions = useDemoStore((s) => s.reactions);
  const react = useDemoStore((s) => s.react);
  const queryClient = useQueryClient();

  const chatQuery = useQuery({
    queryKey: ['match-chat', matchId],
    queryFn: () => chatApi.listMessages(matchId, 50),
    staleTime: 10_000,
  });

  useEffect(() => {
    return subscribeMatchEvents(matchId, (event) => {
      if (event.type === 'chat:message') {
        queryClient.setQueryData(
          ['match-chat', matchId],
          (prev: { messages: ChatMessageView[] } | undefined) => {
            const existing = prev?.messages ?? [];
            if (existing.some((m) => m.id === event.message.id)) return prev;
            return { messages: [...existing, event.message].slice(-50) };
          },
        );
      } else if (event.type === 'chat:blocked') {
        setFeedback({ kind: 'warn', text: event.reason });
      }
    });
  }, [matchId, queryClient]);

  const sendMutation = useMutation({
    mutationFn: (trimmed: string) => {
      const requestId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      return chatApi.sendMessage(matchId, trimmed, requestId);
    },
    onSuccess: (res) => {
      setFeedback(null);
      setText('');
      queryClient.setQueryData(
        ['match-chat', matchId],
        (prev: { messages: ChatMessageView[] } | undefined) => {
          const existing = prev?.messages ?? [];
          if (existing.some((m) => m.id === res.message.id)) return prev;
          return { messages: [...existing, res.message].slice(-50) };
        },
      );
    },
    onError: (error) => {
      if (error instanceof ApiError) {
        if (error.status === 422) {
          setFeedback({
            kind: 'warn',
            text: error.message,
          });
          return;
        }
        if (error.status === 429) {
          setFeedback({
            kind: 'warn',
            text: error.message || 'Rate limit reached: max 5 messages per 10 seconds.',
          });
          return;
        }
        setFeedback({ kind: 'error', text: error.message });
        return;
      }
      setFeedback({
        kind: 'error',
        text: 'Unable to send chat message right now.',
      });
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || !isAuthenticated || sendMutation.isPending) return;
    setFeedback(null);
    sendMutation.mutate(trimmed);
  }

  const messages = chatQuery.data?.messages ?? [];

  return (
    <section className="panel chat-panel">
      <div className="panel-title">
        <h2>Match chat</h2>
      </div>
      <p className="muted">
        AI-moderated live fan chat · max 5 messages per 10 seconds.
      </p>
      <div className="chat-messages" data-lenis-prevent>
        {chatQuery.isPending ? (
          <p className="muted">Loading match chat…</p>
        ) : chatQuery.isError ? (
          <p className="muted">Unable to load match chat right now.</p>
        ) : messages.length === 0 ? (
          <p className="muted">No messages yet. Be the first fan to post!</p>
        ) : (
          messages.map((c) => (
            <div className="chat-message" key={c.id}>
              <Avatar initials={getInitials(c.userName)} />
              <div>
                <div className="chat-meta">
                  <b>{c.userName}</b>
                  <small>{formatMessageTime(c.createdAt)}</small>
                </div>
                <p>{c.text}</p>
                <button
                  type="button"
                  className={`reaction ${reactions.includes(c.id) ? 'liked' : ''}`}
                  aria-label={`React to ${c.userName}'s message`}
                  aria-pressed={reactions.includes(c.id)}
                  onClick={() => react(c.id)}
                >
                  <Heart size={14} /> {Number(reactions.includes(c.id))}
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {feedback && (
        <p className="form-error" role="alert">
          {feedback.text}
        </p>
      )}

      {!isAuthenticated && (
        <p className="muted">
          <Link className="text-link" to="/login">
            Sign in
          </Link>{' '}
          to join the live match chat.
        </p>
      )}

      <form className="inline-form" onSubmit={submit}>
        <label className="sr-only" htmlFor="chat-input">
          Chat message
        </label>
        <input
          id="chat-input"
          placeholder={isAuthenticated ? 'Write a message…' : 'Sign in to chat…'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={280}
          disabled={!isAuthenticated || sendMutation.isPending}
        />
        <Button
          type="submit"
          disabled={!isAuthenticated || !text.trim() || sendMutation.isPending}
          aria-label="Send message"
        >
          <Send size={17} />
        </Button>
      </form>
    </section>
  );
}
