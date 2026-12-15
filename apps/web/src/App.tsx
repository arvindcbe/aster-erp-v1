import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, Card, Input } from '@aster/ui';
import { ApiClientError, apiRequest } from './lib/api.js';

interface AuthMe {
  userId: string;
  tenantId: string;
  actorType: string;
  roles: string[];
  strongAuthAt: string | null;
}

interface WorkspaceSummary {
  id: string;
  slug: string;
  legal_name: string;
  trade_name: string | null;
  deployment_mode: string;
  base_currency: string;
  timezone: string;
  status: string;
}

interface StaffRow {
  id: string;
  displayName: string;
  roles: string[];
  status: string;
  version: number;
}

interface IntegrationRow {
  id: string;
  kind: string;
  provider: string;
  displayName: string;
  hasSecret: boolean;
  isDefault: boolean;
  status: string;
}

export function App() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'overview' | 'staff' | 'integrations'>('overview');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [mfaChallenge, setMfaChallenge] = useState<{ userId: string; challengeToken: string } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const meQuery = useQuery({
    queryKey: ['auth-me'],
    queryFn: () => apiRequest<AuthMe>('/api/v1/auth/me'),
    retry: false,
  });

  const loginMutation = useMutation({
    mutationFn: async () =>
      apiRequest<
        | { status: 'AUTHENTICATED' }
        | { status: 'MFA_REQUIRED'; userId: string; challengeToken: string }
      >('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password }),
      }),
    onSuccess: (res) => {
      setErrorMsg(null);
      if (res.status === 'MFA_REQUIRED') {
        setMfaChallenge({ userId: res.userId, challengeToken: res.challengeToken });
      } else {
        void qc.invalidateQueries({ queryKey: ['auth-me'] });
      }
    },
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : 'Login failed'),
  });

  const mfaMutation = useMutation({
    mutationFn: async () => {
      if (!mfaChallenge) throw new Error('Missing MFA challenge');
      return apiRequest<{ status: 'AUTHENTICATED' }>('/api/v1/auth/mfa/verify', {
        method: 'POST',
        body: JSON.stringify({
          userId: mfaChallenge.userId,
          challengeToken: mfaChallenge.challengeToken,
          code: mfaCode,
        }),
      });
    },
    onSuccess: () => {
      setErrorMsg(null);
      setMfaChallenge(null);
      setMfaCode('');
      void qc.invalidateQueries({ queryKey: ['auth-me'] });
    },
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : 'Verification failed'),
  });

  const logoutMutation = useMutation({
    mutationFn: () => apiRequest('/api/v1/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      qc.clear();
      void qc.invalidateQueries({ queryKey: ['auth-me'] });
    },
  });

  const workspaceQuery = useQuery({
    queryKey: ['workspace'],
    queryFn: () => apiRequest<WorkspaceSummary>('/api/v1/tenancy/workspace'),
    enabled: Boolean(meQuery.data),
  });

  const canManageUsers = Boolean(
    meQuery.data?.roles.some((r) => r === 'OWNER' || r === 'ADMIN'),
  );

  const staffQuery = useQuery({
    queryKey: ['staff'],
    queryFn: () => apiRequest<StaffRow[]>('/api/v1/tenancy/staff'),
    enabled: Boolean(meQuery.data && canManageUsers && tab === 'staff'),
  });

  const integrationsQuery = useQuery({
    queryKey: ['integrations'],
    queryFn: () => apiRequest<IntegrationRow[]>('/api/v1/tenancy/integrations'),
    enabled: Boolean(meQuery.data && canManageUsers && tab === 'integrations'),
  });

  if (meQuery.isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <p className="text-sm text-slate-600">Loading workspace...</p>
      </main>
    );
  }

  if (!meQuery.data) {
    const handleLogin = (e: FormEvent) => {
      e.preventDefault();
      loginMutation.mutate();
    };
    const handleMfa = (e: FormEvent) => {
      e.preventDefault();
      mfaMutation.mutate();
    };

    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
        <Card className="w-full max-w-sm space-y-4 p-6">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">{t('appTitle')}</h1>
            <p className="text-xs text-slate-500">On-Premises Operations Portal</p>
          </div>

          {errorMsg && (
            <div className="rounded-md bg-rose-50 p-2.5 text-xs text-rose-700" role="alert">
              {errorMsg}
            </div>
          )}

          {!mfaChallenge ? (
            <form onSubmit={handleLogin} className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {t('identifierLabel')}
                </label>
                <Input
                  type="text"
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">
                  {t('passwordLabel')}
                </label>
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              <Button type="submit" className="w-full" disabled={loginMutation.isPending}>
                {t('signIn')}
              </Button>
            </form>
          ) : (
            <form onSubmit={handleMfa} className="space-y-3">
              <p className="text-xs text-slate-600">{t('mfaPrompt')}</p>
              <Input
                type="text"
                inputMode="numeric"
                placeholder="6-digit TOTP or recovery code"
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                required
              />
              <Button type="submit" className="w-full" disabled={mfaMutation.isPending}>
                {t('verifyAndSignIn')}
              </Button>
            </form>
          )}
        </Card>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 md:flex">
      <aside className="border-b border-slate-200 bg-white p-4 md:w-60 md:border-r md:border-b-0">
        <div className="mb-4 flex items-center justify-between md:block">
          <h1 className="text-base font-semibold text-slate-900">Aster v2</h1>
          <Badge tone="success" className="md:mt-1">
            {workspaceQuery.data?.deployment_mode ?? 'ONPREM'}
          </Badge>
        </div>

        <nav className="flex gap-2 overflow-x-auto md:flex-col">
          <Button
            variant={tab === 'overview' ? 'primary' : 'ghost'}
            className="justify-start"
            onClick={() => setTab('overview')}
          >
            {t('navOverview')}
          </Button>
          {canManageUsers && (
            <>
              <Button
                variant={tab === 'staff' ? 'primary' : 'ghost'}
                className="justify-start"
                onClick={() => setTab('staff')}
              >
                {t('navStaff')}
              </Button>
              <Button
                variant={tab === 'integrations' ? 'primary' : 'ghost'}
                className="justify-start"
                onClick={() => setTab('integrations')}
              >
                {t('navIntegrations')}
              </Button>
            </>
          )}
        </nav>

        <div className="mt-4 border-t border-slate-200 pt-3">
          <div className="mb-2 flex flex-wrap gap-1">
            {meQuery.data.roles.map((role) => (
              <Badge key={role}>{role}</Badge>
            ))}
          </div>
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => logoutMutation.mutate()}
          >
            {t('signOut')}
          </Button>
        </div>
      </aside>

      <main className="flex-1 p-4 md:p-6">
        {tab === 'overview' && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold text-slate-900">
              {workspaceQuery.data?.legal_name ?? 'Workspace'}
            </h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Card>
                <p className="text-xs text-slate-500">Slug</p>
                <p className="mt-1 font-mono text-sm">{workspaceQuery.data?.slug ?? '—'}</p>
              </Card>
              <Card>
                <p className="text-xs text-slate-500">Currency & Timezone</p>
                <p className="mt-1 text-sm">
                  {workspaceQuery.data?.base_currency ?? 'INR'} ·{' '}
                  {workspaceQuery.data?.timezone ?? 'Asia/Kolkata'}
                </p>
              </Card>
              <Card>
                <p className="text-xs text-slate-500">Phase 0 Foundations</p>
                <p className="mt-1 text-sm text-emerald-700">
                  RLS, Audit Chain & Auth Active
                </p>
              </Card>
            </div>
          </div>
        )}

        {tab === 'staff' && (
          <Card>
            <h2 className="mb-3 text-base font-semibold">Staff & Roles</h2>
            {staffQuery.error instanceof ApiClientError ? (
              <p className="text-sm text-rose-600">{staffQuery.error.message}</p>
            ) : (
              <ul className="divide-y divide-slate-200 text-sm">
                {staffQuery.data?.map((member) => (
                  <li key={member.id} className="flex items-center justify-between py-2">
                    <span>{member.displayName}</span>
                    <div className="flex gap-1">
                      {member.roles.map((r) => (
                        <Badge key={r}>{r}</Badge>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}

        {tab === 'integrations' && (
          <Card>
            <h2 className="mb-3 text-base font-semibold">Integrations Vault</h2>
            <p className="mb-3 text-xs text-slate-500">
              Secrets are AES-256-GCM encrypted at rest and never exposed in API responses.
            </p>
            <ul className="divide-y divide-slate-200 text-sm">
              {integrationsQuery.data?.map((item) => (
                <li key={item.id} className="flex items-center justify-between py-2">
                  <div>
                    <span className="font-medium">{item.displayName}</span>{' '}
                    <span className="text-xs text-slate-500">
                      ({item.kind} · {item.provider})
                    </span>
                  </div>
                  <Badge tone={item.status === 'ACTIVE' ? 'success' : 'neutral'}>
                    {item.hasSecret ? 'Secret Stored' : 'No Secret'}
                  </Badge>
                </li>
              ))}
              {integrationsQuery.data?.length === 0 && (
                <li className="py-2 text-slate-500">No integrations configured yet.</li>
              )}
            </ul>
          </Card>
        )}
      </main>
    </div>
  );
}
