'use client';
import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { api, ApiFailure } from '@/client/api';
import styles from './Panel.module.css';
import ui from './ui.module.css';

export function LoginForm() {
  const params = useSearchParams();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <main className={styles.page} style={{ margin: '10vh auto', maxWidth: 360 }}>
      <h1 className={styles.title}>iSnap Inbox</h1>
      <form
        className={styles.form}
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          try {
            await api.login(password);
            const next = params.get('next');
            window.location.href = next && next.startsWith('/') && !next.startsWith('//') ? next : '/inbox';
          } catch (err) {
            setError(err instanceof ApiFailure && err.error.code === 'wrong_password' ? 'Wrong password.' : 'Could not sign in.');
          }
        }}
      >
        <label className={styles.field}>
          Password
          <input className={ui.input} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        <button className={`${ui.button} ${ui.primary}`} type="submit">
          Sign in
        </button>
        {error && <div role="alert" className={`${ui.notice} ${ui.noticeDanger}`}>{error}</div>}
      </form>
    </main>
  );
}
