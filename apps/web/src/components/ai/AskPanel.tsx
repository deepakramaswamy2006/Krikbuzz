import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Sparkles, ArrowUpRight } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useMutation } from '@tanstack/react-query';
import { questions } from '../../data/demo';
import { aiApi, ApiError } from '../../lib/api';
import { useAuthStore } from '../../store/authStore';
import { Badge, Button } from '../ui/primitives';

interface AnswerHistoryEntry {
  id: string;
  question: string;
  answer: string;
  grounded: boolean;
  source: 'groq' | 'deterministic';
}

export function AskPanel({ matchId = 'demo' }: { matchId?: string }) {
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = Boolean(token && user);

  const [question, setQuestion] = useState('');
  const [history, setHistory] = useState<AnswerHistoryEntry[]>([]);
  const [errorMessage, setErrorMessage] = useState('');

  const askMutation = useMutation({
    mutationFn: (q: string) => aiApi.askMatch(matchId, q),
    onSuccess: (res, askedQuestion) => {
      setErrorMessage('');
      setHistory((prev) => [
        {
          id: `${Date.now()}-${prev.length}`,
          question: askedQuestion,
          answer: res.answer,
          grounded: res.grounded,
          source: res.source,
        },
        ...prev.slice(0, 4),
      ]);
    },
    onError: (error) => {
      setErrorMessage(
        error instanceof ApiError
          ? error.message
          : 'Unable to reach the Match Intelligence service right now.',
      );
    },
  });

  function ask(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed || !isAuthenticated || askMutation.isPending) return;
    setQuestion(trimmed);
    setErrorMessage('');
    askMutation.mutate(trimmed);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    ask(question);
  }

  const latest = history[0] ?? null;

  return (
    <section className="panel ai-panel">
      <div className="panel-title">
        <span className="icon-box violet">
          <Sparkles size={20} />
        </span>
        <div>
          <p className="eyebrow">MATCH INTELLIGENCE</p>
          <h2>Ask the Match</h2>
        </div>
      </div>
      <p className="muted">
        Ask grounded questions verified directly against persisted match and delivery data.
      </p>

      {!isAuthenticated && (
        <p className="muted">
          <Link className="text-link" to="/login">
            Sign in
          </Link>{' '}
          to ask the AI match analyst live questions.
        </p>
      )}

      <div className="suggestions">
        {questions.map((q) => (
          <button
            key={q}
            type="button"
            disabled={!isAuthenticated || askMutation.isPending}
            onClick={() => ask(q)}
          >
            {q} <ArrowUpRight size={14} />
          </button>
        ))}
      </div>

      <form className="inline-form" onSubmit={submit}>
        <label className="sr-only" htmlFor="ask-input">
          Match question
        </label>
        <input
          id="ask-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about the match…"
          maxLength={200}
          disabled={!isAuthenticated || askMutation.isPending}
        />
        <Button
          variant="ai"
          type="submit"
          disabled={!isAuthenticated || !question.trim() || askMutation.isPending}
        >
          {askMutation.isPending ? 'Asking…' : 'Ask'}
        </Button>
      </form>

      {errorMessage && (
        <p className="form-error" role="alert">
          {errorMessage}
        </p>
      )}

      <AnimatePresence>
        {latest && (
          <motion.div
            key={latest.id}
            className="answer"
            role="status"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
              <b>{latest.grounded ? 'Match analyst' : 'Out of scope'}</b>
              <Badge tone="ai">{latest.source === 'groq' ? 'GROQ AI' : 'GROUNDED'}</Badge>
            </div>
            <p>{latest.answer}</p>
          </motion.div>
        )}
      </AnimatePresence>

      {history.length > 1 && (
        <div className="stack" style={{ marginTop: '12px' }}>
          <p className="eyebrow">RECENT QUESTIONS</p>
          {history.slice(1).map((item) => (
            <div className="history-row" key={item.id}>
              <b>{item.question}</b>
              <span className="muted">{item.answer}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
