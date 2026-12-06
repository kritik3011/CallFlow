import React, { useEffect, useState } from 'react';
import { Check, Shield, UserPlus, Users, X } from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { useAuth } from '../context/AuthContext';

interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'MANAGER' | 'SALESPERSON';
  phone?: string | null;
  isActive: boolean;
  canViewAllLeads: boolean;
  _count?: { assignedLeads: number; callLogs: number };
}

export function TeamPage() {
  const { user } = useAuth();
  const canManage = user?.role === 'ADMIN' || user?.role === 'MANAGER';

  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
    phone: '',
    role: 'SALESPERSON' as 'ADMIN' | 'MANAGER' | 'SALESPERSON',
    canViewAllLeads: false,
  });

  const loadMembers = async () => {
    setLoading(true);
    try {
      const res = await api.get('/team/users');
      setMembers(res.data.data ?? []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load team members'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMembers();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api.post('/team/users', form);
      setShowCreate(false);
      setForm({ name: '', email: '', password: '', phone: '', role: 'SALESPERSON', canViewAllLeads: false });
      loadMembers();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to create team account'));
    }
  };

  const toggleField = async (m: TeamMember, field: 'isActive' | 'canViewAllLeads') => {
    setError('');
    try {
      await api.patch(`/team/users/${m.id}`, { [field]: !m[field] });
      loadMembers();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to update member'));
    }
  };

  const changeRole = async (m: TeamMember, role: 'ADMIN' | 'MANAGER' | 'SALESPERSON') => {
    setError('');
    try {
      await api.patch(`/team/users/${m.id}`, { role });
      loadMembers();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to change role'));
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight flex items-center gap-2">
            <Users className="w-5 h-5 text-brand-600" />
            <span>Team & Role Permissions</span>
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Salespeople only access their assigned leads unless "View All Leads" is granted by an Admin or Manager.
          </p>
        </div>

        {canManage && (
          <button
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold"
          >
            <UserPlus className="w-4 h-4" />
            <span>Add Team Member</span>
          </button>
        )}
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-500/10 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Name & Email</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Leads Assigned</th>
                <th className="px-4 py-3">Total Calls</th>
                <th className="px-4 py-3">View All Leads</th>
                <th className="px-4 py-3">Account Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                    Loading team members...
                  </td>
                </tr>
              ) : (
                members.map((m) => (
                  <tr key={m.id}>
                    <td className="px-4 py-3">
                      <div className="font-semibold">{m.name}</div>
                      <div className="text-xs text-slate-500">{m.email}</div>
                    </td>
                    <td className="px-4 py-3">
                      {canManage && m.id !== user?.id ? (
                        <select
                          value={m.role}
                          onChange={(e) => changeRole(m, e.target.value as any)}
                          className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
                        >
                          {user?.role === 'ADMIN' && <option value="ADMIN">ADMIN</option>}
                          <option value="MANAGER">MANAGER</option>
                          <option value="SALESPERSON">SALESPERSON</option>
                        </select>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
                          <Shield className="w-3 h-3" /> {m.role}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs font-mono">{m._count?.assignedLeads ?? 0}</td>
                    <td className="px-4 py-3 text-xs font-mono">{m._count?.callLogs ?? 0}</td>
                    <td className="px-4 py-3">
                      <button
                        disabled={!canManage}
                        onClick={() => toggleField(m, 'canViewAllLeads')}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                          m.canViewAllLeads
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {m.canViewAllLeads ? 'Allowed' : 'Assigned Only'}
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        disabled={!canManage || m.id === user?.id}
                        onClick={() => toggleField(m, 'isActive')}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                          m.isActive
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            : 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                        }`}
                      >
                        {m.isActive ? 'Active' : 'Inactive'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">Create Team Account</h3>
              <button onClick={() => setShowCreate(false)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-3">
              <input
                required
                placeholder="Full Name *"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <input
                required
                type="email"
                placeholder="Email *"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <input
                required
                type="password"
                minLength={6}
                placeholder="Password (min 6 chars) *"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <select
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value as any })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              >
                <option value="SALESPERSON">Salesperson</option>
                <option value="MANAGER">Manager</option>
                {user?.role === 'ADMIN' && <option value="ADMIN">Admin</option>}
              </select>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={form.canViewAllLeads}
                  onChange={(e) => setForm({ ...form, canViewAllLeads: e.target.checked })}
                />
                <span>Allow viewing all leads (not restricted to assigned leads)</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 text-white text-xs font-semibold"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Create Account</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
