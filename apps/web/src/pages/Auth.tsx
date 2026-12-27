import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { loginRequestSchema, signupRequestSchema } from '@krikbuzz/shared';
import { Badge, Button } from '../components/ui/primitives';
import { ApiError, authApi } from '../lib/api';
import { useAuthStore } from '../store/authStore';
import { useDemoStore } from '../store/demoStore';

type FieldErrors = Partial<Record<'name' | 'email' | 'password', string>>;

export default function Auth({ signup = false }: { signup?: boolean }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const setSession = useAuthStore((s) => s.setSession);
  const notify = useDemoStore((s) => s.notify);
  const navigate = useNavigate();
  const location = useLocation();

  const redirectTarget =
    (location.state as { from?: string } | null)?.from || '/profile';

  if (token && user) {
    return <Navigate to={redirectTarget} replace />;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFieldErrors({});
    setFormError('');

    if (signup) {
      const parsed = signupRequestSchema.safeParse({ name, email, password });
      if (!parsed.success) {
        const nextErrors: FieldErrors = {};
        for (const issue of parsed.error.issues) {
          const field = issue.path[0];
          if ((field === 'name' || field === 'email' || field === 'password') && !nextErrors[field]) {
            nextErrors[field] = issue.message;
          }
        }
        setFieldErrors(nextErrors);
        if (Object.keys(nextErrors).length === 0) {
          setFormError(parsed.error.issues[0]?.message ?? 'Check your details and try again.');
        }
        return;
      }

      setSubmitting(true);
      try {
        const response = await authApi.signup(parsed.data);
        setSession(response);
        setPassword('');
        notify(`Welcome to Krikbuzz Live, ${response.user.name}!`);
        navigate(redirectTarget, { replace: true });
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.fieldErrors) setFieldErrors(err.fieldErrors);
          setFormError(err.message);
        } else {
          setFormError('Unable to create your account right now. Please try again.');
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const parsed = loginRequestSchema.safeParse({ email, password });
    if (!parsed.success) {
      const nextErrors: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if ((field === 'email' || field === 'password') && !nextErrors[field]) {
          nextErrors[field] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      if (Object.keys(nextErrors).length === 0) {
        setFormError(parsed.error.issues[0]?.message ?? 'Enter your email and password.');
      }
      return;
    }

    setSubmitting(true);
    try {
      const response = await authApi.login(parsed.data);
      setSession(response);
      setPassword('');
      notify(`Signed in as ${response.user.name}.`);
      navigate(redirectTarget, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.fieldErrors) setFieldErrors(err.fieldErrors);
        setFormError(err.message);
      } else {
        setFormError('Unable to sign in right now. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="container page auth-page">
      <section className="panel auth-card">
        <Badge tone={signup ? 'live' : 'muted'}>
          {signup ? 'NEW FAN ACCOUNT' : 'MEMBER SIGN IN'}
        </Badge>
        <h1>{signup ? 'Join the arena' : 'Welcome back'}</h1>
        <p className="muted">
          {signup
            ? 'Create your Krikbuzz Live account to access your fan profile.'
            : 'Sign in with your Krikbuzz Live email and password.'}
        </p>
        <form className="form-stack" onSubmit={submit} noValidate>
          {signup && (
            <>
              <label htmlFor="auth-name">Display name</label>
              <input
                id="auth-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={40}
                autoComplete="name"
                disabled={submitting}
                aria-invalid={Boolean(fieldErrors.name)}
              />
              {fieldErrors.name && (
                <p className="error-text" role="alert">
                  {fieldErrors.name}
                </p>
              )}
            </>
          )}
          <label htmlFor="auth-email">Email</label>
          <input
            id="auth-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.email)}
          />
          {fieldErrors.email && (
            <p className="error-text" role="alert">
              {fieldErrors.email}
            </p>
          )}
          <label htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={signup ? 'new-password' : 'current-password'}
            disabled={submitting}
            aria-invalid={Boolean(fieldErrors.password)}
          />
          {fieldErrors.password && (
            <p className="error-text" role="alert">
              {fieldErrors.password}
            </p>
          )}
          {formError && (
            <p className="error-text" role="alert">
              {formError}
            </p>
          )}
          <Button type="submit" disabled={submitting}>
            {submitting
              ? signup
                ? 'Creating account…'
                : 'Signing in…'
              : signup
                ? 'Create account'
                : 'Sign in'}
          </Button>
        </form>
        <p className="muted">
          {signup ? 'Already have an account?' : 'New to the arena?'}{' '}
          <Link className="text-link" to={signup ? '/login' : '/signup'}>
            {signup ? 'Sign in' : 'Sign up'}
          </Link>
        </p>
      </section>
    </div>
  );
}
