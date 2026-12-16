import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  KeyRound,
  Layers,
  Plus,
  Shield,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { api, getApiErrorMessage } from '../api/client';
import { isEmployeeUserRole, useAuth, type UserRoleType } from '../context/AuthContext';

interface TeamMemberRow {
  id: string;
  name: string;
  email: string;
  role: UserRoleType;
  phone: string | null;
  isActive: boolean;
  canViewAllLeads: boolean;
  isSuperAdmin?: boolean;
  managerId?: string | null;
  dailyCallTarget?: number;
  monthlyConversionTarget?: number;
  lastLoginAt?: string | null;
  manager?: { id: string; name: string } | null;
  teamMemberships?: Array<{ team: { id: string; name: string } }>;
  _count?: { assignedLeads: number; callLogs: number };
}

interface TeamGroup {
  id: string;
  name: string;
  description: string | null;
  managerId: string | null;
  dailyCallTarget: number;
  monthlyConversionTarget: number;
  isActive: boolean;
  manager?: { id: string; name: string; email: string; role: string } | null;
  members: Array<{
    id: string;
    userId: string;
    user: { id: string; name: string; email: string; role: string; isActive: boolean };
  }>;
}

interface PermissionCatalogItem {
  key: string;
  name: string;
  description: string;
  category: string;
}

export function TeamPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const isSuperAdmin = Boolean(user?.isSuperAdmin || user?.permissions?.includes('SUPER_ADMIN'));
  const canManage = isAdmin || user?.role === 'MANAGER';

  const [tab, setTab] = useState<'USERS' | 'TEAMS'>('USERS');
  const [members, setMembers] = useState<TeamMemberRow[]>([]);
  const [teams, setTeams] = useState<TeamGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [showCreateUser, setShowCreateUser] = useState(false);
  const [userForm, setUserForm] = useState({
    name: '',
    email: '',
    password: '',
    phone: '',
    role: 'EMPLOYEE' as UserRoleType,
    canViewAllLeads: false,
    isSuperAdmin: false,
    managerId: '',
    dailyCallTarget: 50,
    monthlyConversionTarget: 10,
  });

  const [deleteTarget, setDeleteTarget] = useState<TeamMemberRow | null>(null);
  const [reassignToUserId, setReassignToUserId] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [isolatingAll, setIsolatingAll] = useState(false);

  // Team create modal
  const [showCreateTeam, setShowCreateTeam] = useState(false);
  const [teamForm, setTeamForm] = useState({
    name: '',
    description: '',
    managerId: '',
    dailyCallTarget: 250,
    monthlyConversionTarget: 30,
    memberIds: [] as string[],
  });

  // Add member to existing team modal
  const [addMemberTeam, setAddMemberTeam] = useState<TeamGroup | null>(null);
  const [selectedAddMemberId, setSelectedAddMemberId] = useState('');

  // Permissions editor modal
  const [permTarget, setPermTarget] = useState<TeamMemberRow | null>(null);
  const [permCatalog, setPermCatalog] = useState<PermissionCatalogItem[]>([]);
  const [permOverrides, setPermOverrides] = useState<Record<string, boolean>>({});
  const [savingPerms, setSavingPerms] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [usersRes, teamsRes] = await Promise.all([
        api.get<{ data: TeamMemberRow[] }>('/team/users'),
        api.get<{ data: TeamGroup[] }>('/teams'),
      ]);
      setMembers(usersRes.data.data || []);
      setTeams(teamsRes.data.data || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load team directory'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const managersAndAdmins = members.filter((m) => m.role === 'MANAGER' || m.role === 'ADMIN');

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    try {
      await api.post('/team/users', {
        ...userForm,
        managerId: userForm.managerId || null,
      });
      setShowCreateUser(false);
      setUserForm({
        name: '',
        email: '',
        password: '',
        phone: '',
        role: 'EMPLOYEE',
        canViewAllLeads: false,
        isSuperAdmin: false,
        managerId: '',
        dailyCallTarget: 50,
        monthlyConversionTarget: 10,
      });
      setNotice('User account created successfully.');
      await loadData();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to create user'));
    }
  };

  const patchUser = async (m: TeamMemberRow, payload: Record<string, unknown>) => {
    setError('');
    try {
      await api.patch(`/team/users/${m.id}`, payload);
      await loadData();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update user'));
    }
  };

  const handleSeparateAllLogins = async () => {
    if (!window.confirm('Reset non-Admin accounts to separated mode (own/assigned sheet only)?')) return;
    setIsolatingAll(true);
    setError('');
    try {
      const res = await api.post<{ data: { updatedCount: number } }>('/team/isolate-all');
      setNotice(`Separated ${res.data.data?.updatedCount ?? 0} account(s).`);
      await loadData();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to separate team logins'));
    } finally {
      setIsolatingAll(false);
    }
  };

  const handleDeleteMember = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      const query = reassignToUserId ? `?reassignToUserId=${encodeURIComponent(reassignToUserId)}` : '';
      await api.delete(`/team/users/${deleteTarget.id}${query}`);
      setDeleteTarget(null);
      setReassignToUserId('');
      setNotice(`Deleted ${deleteTarget.name}.`);
      await loadData();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to delete user'));
    } finally {
      setDeleting(false);
    }
  };

  const openPermissionsModal = async (m: TeamMemberRow) => {
    setError('');
    setPermTarget(m);
    try {
      const res = await api.get<{
        data: {
          catalog: PermissionCatalogItem[];
          rolePermissions: Array<{ permissionKey: string; allowed: boolean }>;
          userPermissions: Array<{ permissionKey: string; allowed: boolean }>;
        };
      }>(`/team/users/${m.id}/permissions`);
      const map: Record<string, boolean> = {};
      for (const rp of res.data.data.rolePermissions) {
        map[rp.permissionKey] = rp.allowed;
      }
      for (const up of res.data.data.userPermissions) {
        map[up.permissionKey] = up.allowed;
      }
      setPermCatalog(res.data.data.catalog);
      setPermOverrides(map);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load user permissions'));
      setPermTarget(null);
    }
  };

  const saveUserPermissions = async () => {
    if (!permTarget) return;
    setSavingPerms(true);
    setError('');
    try {
      const overrides = permCatalog
        .filter((item) => {
          if (!isSuperAdmin && (item.key === 'SUPER_ADMIN' || item.key === 'SYSTEM_CONFIG')) {
            return false;
          }
          return true;
        })
        .map((item) => ({
          permissionKey: item.key,
          allowed: Boolean(permOverrides[item.key]),
        }));
      await api.patch(`/team/users/${permTarget.id}/permissions`, { overrides });
      setNotice(`Updated permissions for ${permTarget.name}.`);
      setPermTarget(null);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to save permissions'));
    } finally {
      setSavingPerms(false);
    }
  };

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api.post('/teams', {
        name: teamForm.name,
        description: teamForm.description || undefined,
        managerId: teamForm.managerId || null,
        dailyCallTarget: Number(teamForm.dailyCallTarget) || 250,
        monthlyConversionTarget: Number(teamForm.monthlyConversionTarget) || 30,
        memberIds: teamForm.memberIds,
      });
      setShowCreateTeam(false);
      setTeamForm({
        name: '',
        description: '',
        managerId: '',
        dailyCallTarget: 250,
        monthlyConversionTarget: 30,
        memberIds: [],
      });
      setNotice('Team created successfully.');
      await loadData();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to create team'));
    }
  };

  const handleAddTeamMember = async () => {
    if (!addMemberTeam || !selectedAddMemberId) return;
    setError('');
    try {
      await api.post(`/teams/${addMemberTeam.id}/members`, {
        userIds: [selectedAddMemberId],
      });
      setAddMemberTeam(null);
      setSelectedAddMemberId('');
      await loadData();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to add team member'));
    }
  };

  const handleRemoveTeamMember = async (teamId: string, userId: string) => {
    setError('');
    try {
      await api.delete(`/teams/${teamId}/members/${userId}`);
      await loadData();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to remove team member'));
    }
  };

  const handleDeleteTeam = async (team: TeamGroup) => {
    if (!window.confirm(`Delete team "${team.name}"? Users and leads are preserved.`)) return;
    setError('');
    try {
      await api.delete(`/teams/${team.id}`);
      await loadData();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to delete team'));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Organization, Teams & Access Control
          </h2>
          <p className="text-xs text-slate-500">
            Hierarchy: CEO → Admin → Manager → Employee. Configure accounts, reporting lines, targets, teams, and RBAC permissions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1">
            <button
              type="button"
              onClick={() => setTab('USERS')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold ${
                tab === 'USERS' ? 'bg-slate-900 text-white dark:bg-indigo-600' : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Users ({members.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('TEAMS')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold ${
                tab === 'TEAMS' ? 'bg-slate-900 text-white dark:bg-indigo-600' : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Teams ({teams.length})</span>
            </button>
          </div>

          {isAdmin && tab === 'USERS' && (
            <button
              type="button"
              onClick={handleSeparateAllLogins}
              disabled={isolatingAll}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-indigo-200 dark:border-indigo-500/30 bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-xs font-semibold"
            >
              <Shield className="w-3.5 h-3.5" />
              <span>{isolatingAll ? 'Separating...' : 'Separate All Logins'}</span>
            </button>
          )}

          {canManage && tab === 'USERS' && (
            <button
              type="button"
              onClick={() => setShowCreateUser(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
            >
              <UserPlus className="w-4 h-4" />
              <span>Add User</span>
            </button>
          )}

          {canManage && tab === 'TEAMS' && (
            <button
              type="button"
              onClick={() => setShowCreateTeam(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
            >
              <Plus className="w-4 h-4" />
              <span>Create Team</span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {tab === 'USERS' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 uppercase text-[11px]">
                <tr>
                  <th className="px-4 py-3">Member</th>
                  <th className="px-4 py-3">Role & Super Admin</th>
                  <th className="px-4 py-3">Reports To</th>
                  <th className="px-4 py-3">Targets (Daily / Mo)</th>
                  <th className="px-4 py-3">Data Visibility</th>
                  <th className="px-4 py-3">Status</th>
                  {isAdmin && <th className="px-4 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                      Loading users...
                    </td>
                  </tr>
                ) : members.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                      No users visible in your scope.
                    </td>
                  </tr>
                ) : (
                  members.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900 dark:text-white">{m.name}</div>
                        <div className="text-[11px] text-slate-400">{m.email}</div>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          Leads: {m._count?.assignedLeads ?? 0} · Calls: {m._count?.callLogs ?? 0}
                        </div>
                      </td>
                      <td className="px-4 py-3 space-y-1">
                        <select
                          disabled={!canManage || m.id === user?.id || (m.role === 'CEO' && !isSuperAdmin)}
                          value={m.role}
                          onChange={(e) => patchUser(m, { role: e.target.value })}
                          className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
                        >
                          {isSuperAdmin && <option value="CEO">CEO</option>}
                          {(isAdmin || m.role === 'ADMIN') && <option value="ADMIN">ADMIN</option>}
                          <option value="MANAGER">MANAGER</option>
                          <option value="EMPLOYEE">EMPLOYEE</option>
                          <option value="SALESPERSON">SALESPERSON</option>
                        </select>
                        {m.role === 'ADMIN' && (
                          <div>
                            {isSuperAdmin && m.id !== user?.id ? (
                              <button
                                type="button"
                                onClick={() => patchUser(m, { isSuperAdmin: !m.isSuperAdmin })}
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                  m.isSuperAdmin
                                    ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                                    : 'bg-slate-100 text-slate-500 dark:bg-slate-800'
                                }`}
                              >
                                <ShieldCheck className="w-3 h-3" />
                                {m.isSuperAdmin ? 'Super Admin' : 'Make Super Admin'}
                              </button>
                            ) : (
                              m.isSuperAdmin && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-600">
                                  <ShieldCheck className="w-3 h-3" /> Super Admin
                                </span>
                              )
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <select
                          disabled={!isAdmin || m.role === 'CEO' || m.role === 'ADMIN'}
                          value={m.managerId ?? ''}
                          onChange={(e) => patchUser(m, { managerId: e.target.value || null })}
                          className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs max-w-[150px]"
                        >
                          <option value="">None</option>
                          {managersAndAdmins
                            .filter((sup) => sup.id !== m.id)
                            .map((sup) => (
                              <option key={sup.id} value={sup.id}>
                                {sup.name} ({sup.role})
                              </option>
                            ))}
                        </select>
                      </td>
                      <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                        {m.dailyCallTarget ?? 50} / {m.monthlyConversionTarget ?? 10}
                      </td>
                      <td className="px-4 py-3">
                        {m.role === 'ADMIN' || m.role === 'CEO' ? (
                          <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
                            Company Wide
                          </span>
                        ) : isEmployeeUserRole(m.role) ? (
                          <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300">
                            Own Leads Only
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={!canManage}
                            onClick={() => patchUser(m, { canViewAllLeads: !m.canViewAllLeads })}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                              m.canViewAllLeads
                                ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                                : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            }`}
                          >
                            {m.canViewAllLeads ? 'Shared (All Leads)' : 'Team Scoped'}
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          disabled={!canManage || m.id === user?.id}
                          onClick={() => patchUser(m, { isActive: !m.isActive })}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${
                            m.isActive
                              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                              : 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                          }`}
                        >
                          {m.isActive ? 'Active' : 'Inactive'}
                        </button>
                      </td>
                      {isAdmin && (
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openPermissionsModal(m)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                              title="Edit Permissions"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                              <span>RBAC</span>
                            </button>
                            {m.id !== user?.id && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReassignToUserId('');
                                  setDeleteTarget(m);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-300 dark:border-rose-500/40 text-rose-700 dark:text-rose-300 text-xs font-semibold hover:bg-rose-50 dark:hover:bg-rose-500/10"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {teams.length === 0 ? (
            <div className="col-span-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center text-xs text-slate-400">
              No teams created yet. Create a team and assign a manager & sales executives.
            </div>
          ) : (
            teams.map((t) => (
              <div
                key={t.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-bold text-base">{t.name}</h3>
                    {t.description && <p className="text-xs text-slate-500">{t.description}</p>}
                    <div className="text-[11px] text-slate-400 mt-1">
                      Manager: <strong className="text-slate-700 dark:text-slate-200">{t.manager?.name ?? 'Unassigned'}</strong> · Targets: {t.dailyCallTarget}/day · {t.monthlyConversionTarget}/mo
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => {
                          setAddMemberTeam(t);
                          setSelectedAddMemberId('');
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-xs font-semibold"
                      >
                        + Add Member
                      </button>
                    )}
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => handleDeleteTeam(t)}
                        className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800 pt-2">
                  {t.members.length === 0 ? (
                    <div className="py-3 text-xs text-slate-400">No members in this team yet.</div>
                  ) : (
                    t.members.map((tm) => (
                      <div key={tm.id} className="py-2 flex items-center justify-between text-xs">
                        <div>
                          <span className="font-semibold">{tm.user.name}</span>{' '}
                          <span className="text-[11px] text-slate-400">({tm.user.role})</span>
                        </div>
                        {canManage && (
                          <button
                            type="button"
                            onClick={() => handleRemoveTeamMember(t.id, tm.userId)}
                            className="text-[11px] text-rose-600 hover:underline"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Create User Modal */}
      {showCreateUser && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">Create User Account</h3>
              <button onClick={() => setShowCreateUser(false)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateUser} className="space-y-3">
              <input
                required
                placeholder="Full Name *"
                value={userForm.name}
                onChange={(e) => setUserForm({ ...userForm, name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <input
                required
                type="email"
                placeholder="Email *"
                value={userForm.email}
                onChange={(e) => setUserForm({ ...userForm, email: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <input
                required
                type="password"
                minLength={6}
                placeholder="Password (min 6 chars) *"
                value={userForm.password}
                onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <div className="grid grid-cols-2 gap-3">
                <select
                  value={userForm.role}
                  onChange={(e) => setUserForm({ ...userForm, role: e.target.value as UserRoleType })}
                  className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                >
                  <option value="EMPLOYEE">Employee</option>
                  <option value="SALESPERSON">Salesperson (Legacy)</option>
                  <option value="MANAGER">Manager</option>
                  {isAdmin && <option value="ADMIN">Admin</option>}
                  {isSuperAdmin && <option value="CEO">CEO</option>}
                </select>
                <select
                  value={userForm.managerId}
                  onChange={(e) => setUserForm({ ...userForm, managerId: e.target.value })}
                  className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                >
                  <option value="">No Manager</option>
                  {managersAndAdmins.map((sup) => (
                    <option key={sup.id} value={sup.id}>
                      Mgr: {sup.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Daily Call Target</label>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={userForm.dailyCallTarget}
                    onChange={(e) => setUserForm({ ...userForm, dailyCallTarget: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Monthly Conv Target</label>
                  <input
                    type="number"
                    min={0}
                    max={500}
                    value={userForm.monthlyConversionTarget}
                    onChange={(e) =>
                      setUserForm({ ...userForm, monthlyConversionTarget: Number(e.target.value) })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
              </div>
              {isSuperAdmin && userForm.role === 'ADMIN' && (
                <label className="flex items-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  <input
                    type="checkbox"
                    checked={userForm.isSuperAdmin}
                    onChange={(e) => setUserForm({ ...userForm, isSuperAdmin: e.target.checked })}
                  />
                  <span>Grant Super Admin privileges</span>
                </label>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateUser(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Create Account</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Team Modal */}
      {showCreateTeam && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-base">Create Team</h3>
              <button onClick={() => setShowCreateTeam(false)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateTeam} className="space-y-3">
              <input
                required
                placeholder="Team Name *"
                value={teamForm.name}
                onChange={(e) => setTeamForm({ ...teamForm, name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              <input
                placeholder="Description (optional)"
                value={teamForm.description}
                onChange={(e) => setTeamForm({ ...teamForm, description: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
              />
              {isAdmin && (
                <select
                  value={teamForm.managerId}
                  onChange={(e) => setTeamForm({ ...teamForm, managerId: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                >
                  <option value="">Assign Team Manager (optional)</option>
                  {managersAndAdmins.map((sup) => (
                    <option key={sup.id} value={sup.id}>
                      {sup.name} ({sup.role})
                    </option>
                  ))}
                </select>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Team Daily Target</label>
                  <input
                    type="number"
                    min={1}
                    value={teamForm.dailyCallTarget}
                    onChange={(e) => setTeamForm({ ...teamForm, dailyCallTarget: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">Monthly Conv Target</label>
                  <input
                    type="number"
                    min={0}
                    value={teamForm.monthlyConversionTarget}
                    onChange={(e) =>
                      setTeamForm({ ...teamForm, monthlyConversionTarget: Number(e.target.value) })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateTeam(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold"
                >
                  Create Team
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Member to Team Modal */}
      {addMemberTeam && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-sm p-5 space-y-4">
            <h3 className="font-bold text-sm">Add Member to {addMemberTeam.name}</h3>
            <select
              value={selectedAddMemberId}
              onChange={(e) => setSelectedAddMemberId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
            >
              <option value="">Select user...</option>
              {members
                .filter((m) => !addMemberTeam.members.some((existing) => existing.userId === m.id))
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.role})
                  </option>
                ))}
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddMemberTeam(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!selectedAddMemberId}
                onClick={handleAddTeamMember}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold"
              >
                Add Member
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Permissions Matrix Modal */}
      {permTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-lg p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">Permissions: {permTarget.name}</h3>
                <p className="text-xs text-slate-500">Role: {permTarget.role}</p>
              </div>
              <button onClick={() => setPermTarget(null)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto space-y-2 pr-1">
              {permCatalog.map((item) => {
                const locked =
                  !isSuperAdmin && (item.key === 'SUPER_ADMIN' || item.key === 'SYSTEM_CONFIG');
                return (
                  <label
                    key={item.key}
                    className={`flex items-start gap-2.5 p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs ${
                      locked ? 'opacity-50' : 'cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={locked}
                      checked={Boolean(permOverrides[item.key])}
                      onChange={(e) =>
                        setPermOverrides({ ...permOverrides, [item.key]: e.target.checked })
                      }
                      className="mt-0.5"
                    />
                    <div>
                      <div className="font-semibold">
                        {item.name} <span className="text-[10px] text-slate-400">({item.category})</span>
                      </div>
                      <div className="text-[11px] text-slate-500">{item.description}</div>
                    </div>
                  </label>
                );
              })}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPermTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingPerms}
                onClick={saveUserPermissions}
                className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold"
              >
                {savingPerms ? 'Saving...' : 'Save Permissions'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Member Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-base">Delete Team Member?</h3>
                  <p className="text-xs text-slate-500">
                    Delete <strong>{deleteTarget.name}</strong> ({deleteTarget.email})? Historical call logs are kept.
                  </p>
                </div>
              </div>
              <button onClick={() => setDeleteTarget(null)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1.5">
                Reassign their {deleteTarget._count?.assignedLeads ?? 0} assigned lead(s) to (optional)
              </label>
              <select
                value={reassignToUserId}
                onChange={(e) => setReassignToUserId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              >
                <option value="">Leave Unassigned</option>
                {members
                  .filter((other) => other.id !== deleteTarget.id && other.isActive)
                  .map((other) => (
                    <option key={other.id} value={other.id}>
                      {other.name} ({other.role})
                    </option>
                  ))}
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDeleteMember}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{deleting ? 'Deleting...' : 'Confirm Delete Member'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
