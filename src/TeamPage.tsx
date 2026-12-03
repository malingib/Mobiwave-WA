import React, { useState, useEffect, useRef } from 'react';
import { Mail, ShieldCheck, UserPlus, Users } from 'lucide-react';
import { supabase as supabaseClient } from './lib/supabase';
import { MarketingChrome } from './components/MarketingChrome';
import { Empty } from './components/ui';

const supabase = supabaseClient!;

interface TeamMember {
  id: string;
  user_id: string;
  role: string;
  created_at: string;
  users: { id: string; email: string; name: string; created_at: string };
}

interface TeamInvitation {
  id: string;
  email: string;
  role: string;
  created_at: string;
}

type TeamPageProps = { tenantId: string; role: string };
const TeamPage: React.FC<TeamPageProps> = ({ tenantId: activeTenantId, role: actorRole }) => {
  const [loading, setLoading] = useState(true);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [memberCount, setMemberCount] = useState(0);
  const [memberLimit, setMemberLimit] = useState<number | null>(null);
  const [invitations, setInvitations] = useState<TeamInvitation[]>([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [selectedMember, setSelectedMember] = useState<TeamMember | null>(null);
  const [showRoleModal, setShowRoleModal] = useState(false);
  const [showRemoveModal, setShowRemoveModal] = useState(false);
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [newMemberRole, setNewMemberRole] = useState<'admin' | 'editor' | 'viewer'>('editor');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'editor' | 'viewer'>('editor');
  const [processing, setProcessing] = useState(false);
  const [tenantId, setTenantId] = useState(activeTenantId);
  const fetchRequestId = useRef(0);
  const mutationRequestId = useRef(0);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    fetchRequestId.current += 1;
    mutationRequestId.current += 1;
    setTenantId(activeTenantId);
    setLoading(true);
    setTeamMembers([]);
    setMemberCount(0);
    setMemberLimit(null);
    setInvitations([]);
    setMessage(null);
    setShowAddModal(false);
    setShowInviteModal(false);
    setSelectedMember(null);
    setProcessing(false);
  }, [activeTenantId]);
  useEffect(() => {
    if (tenantId) void fetchTeamData();
    else setLoading(false);
  }, [tenantId]);

  const fetchTeamData = async () => {
    const requestId = ++fetchRequestId.current;
    const requestedTenantId = tenantId;
    if (!requestedTenantId) return;
    try {
      const { data, error } = await supabase.functions.invoke('team-members', {
        body: { action: 'list', tenant_id: requestedTenantId }
      });
      if (requestId !== fetchRequestId.current || requestedTenantId !== tenantId) return;
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      const members = (data?.members ?? []).map((member: { user_id: string; role: string; name: string; email: string; created_at?: string }) => ({
        id: member.user_id,
        user_id: member.user_id,
        role: member.role,
        created_at: member.created_at ?? '',
        users: { id: member.user_id, email: member.email, name: member.name, created_at: member.created_at ?? '' },
      }));
      setTeamMembers(members);
      setMemberCount(Number(data?.member_count ?? members.length));
      const { data: plan, error: planError } = await supabase.rpc('platform_tenant_plan', { p_tenant_id: requestedTenantId });
      if (requestId !== fetchRequestId.current || requestedTenantId !== tenantId) return;
      if (!planError) setMemberLimit(Number(plan?.tier?.max_team_members ?? 0));
      else setMemberLimit(null);
      // The invite flow adds members directly; there is no separate invitation record.
      setInvitations((data?.pending_invitations ?? []) as TeamInvitation[]);
    } catch (error) {
      if (requestId !== fetchRequestId.current || requestedTenantId !== tenantId) return;
      console.error('Error fetching team data:', error);
      setMessage({ type: 'error', text: 'Failed to load team data' });
    } finally {
      if (requestId === fetchRequestId.current && requestedTenantId === tenantId) setLoading(false);
    }
  };

  // Adding an existing user is the same server flow as inviting by email:
  // team-members resolves the account and creates the workspace membership.
  const handleAddMember = async () => {
    setShowAddModal(false);
    await handleSendInvitation(newMemberEmail, newMemberRole);
  };

  const handleSendInvitation = async (email: string = inviteEmail, role: 'admin' | 'editor' | 'viewer' = inviteRole) => {
    if (!email || !tenantId) { setMessage({ type: 'error', text: 'Please enter an email address' }); return; }
    const requestId = ++mutationRequestId.current;
    const requestedTenantId = tenantId;
    setProcessing(true); setMessage(null);
    try {
      const { data, error } = await supabase.functions.invoke('team-members', {
        body: { action: 'invite', tenant_id: requestedTenantId, email, role: role === 'admin' ? 'admin' : role === 'viewer' ? 'viewer' : 'agent', redirect_origin: window.location.origin }
      });
      if (requestId !== mutationRequestId.current || requestedTenantId !== tenantId) return;
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setMessage({ type: 'success', text: data?.invited ? 'Invitation sent successfully' : 'Teammate added successfully' });
      setShowInviteModal(false); setInviteEmail(''); setInviteRole('editor');
      void fetchTeamData();
    } catch (error) {
      if (requestId === mutationRequestId.current && requestedTenantId === tenantId) {
        setMessage({ type: 'error', text: (error as Error).message || 'Failed to send invitation' });
      }
    } finally {
      if (requestId === mutationRequestId.current) setProcessing(false);
    }
  };

  const handleUpdateRole = async () => {
    if (!selectedMember || !tenantId) return;
    const requestId = ++mutationRequestId.current;
    const requestedTenantId = tenantId;
    setProcessing(true);
    setMessage(null);
    try {
      const { data, error } = await supabase.functions.invoke('team-members', {
        body: { action: 'update_role', tenant_id: requestedTenantId, user_id: selectedMember.user_id, role: newMemberRole === 'admin' ? 'admin' : newMemberRole === 'viewer' ? 'viewer' : 'agent' },
      });
      if (requestId !== mutationRequestId.current || requestedTenantId !== tenantId) return;
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setShowRoleModal(false);
      setSelectedMember(null);
      setMessage({ type: 'success', text: 'Workspace role updated successfully.' });
      void fetchTeamData();
    } catch (error) {
      if (requestId === mutationRequestId.current && requestedTenantId === tenantId) setMessage({ type: 'error', text: (error as Error).message || 'The workspace role could not be updated.' });
    } finally {
      if (requestId === mutationRequestId.current) setProcessing(false);
    }
  };

  const handleRemoveMember = async () => {
    if (!selectedMember || !tenantId) return;
    const requestId = ++mutationRequestId.current;
    const requestedTenantId = tenantId;
    setProcessing(true);
    setMessage(null);
    try {
      const { data, error } = await supabase.functions.invoke('team-members', {
        body: { action: 'remove', tenant_id: requestedTenantId, user_id: selectedMember.user_id },
      });
      if (requestId !== mutationRequestId.current || requestedTenantId !== tenantId) return;
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setShowRemoveModal(false);
      setSelectedMember(null);
      setMessage({ type: 'success', text: 'Team member access has been removed.' });
      void fetchTeamData();
    } catch (error) {
      if (requestId === mutationRequestId.current && requestedTenantId === tenantId) setMessage({ type: 'error', text: (error as Error).message || 'The team member could not be removed.' });
    } finally {
      if (requestId === mutationRequestId.current) setProcessing(false);
    }
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-KE', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  };

  if (loading) {
    return (
      <MarketingChrome>
        <div className="content">
          <div className="panel flex min-h-[12rem] items-center justify-center gap-2" role="status">
            <span className="animate-spin rounded-full h-5 w-5 border-2 border-brand-200 border-t-brand-600" />
            <span className="muted small">Loading team information…</span>
          </div>
        </div>
      </MarketingChrome>
    );
  }

  const adminCount = teamMembers.filter((member) => member.role === 'admin').length;
  const canManageTeam = actorRole === 'owner' || actorRole === 'admin';
  const atMemberLimit = memberLimit !== null && memberLimit > 0 && memberCount >= memberLimit;

  const rolePill = (role: string) => (
    <span className={role === 'admin' ? 'status-pill success' : 'status-pill neutral'}>
      {role.charAt(0).toUpperCase() + role.slice(1)}
    </span>
  );

  return (
    <MarketingChrome>
      <div className="content">
        <div className="mb-4 text-sm text-gray-600" aria-live="polite">
          {memberLimit === null ? "User-seat allowance will be shown when plan details are available." : memberLimit > 0 ? `User seats: ${memberCount} of ${memberLimit} used.` : `User seats: ${memberCount} used · no fixed limit.`}
          {atMemberLimit ? " Upgrade your plan to add another user." : ""}
        </div>
        <div className="page-heading">
          <div>
            <span className="eyebrow">Workspace</span>
            <h1>Team</h1>
            <p className="page-description">Manage team access, roles and pending invitations for this business account.</p>
          </div>
          {canManageTeam && (
            <div className="flex flex-none flex-wrap items-center gap-2">
              <button type="button" className="btn btn-secondary" onClick={() => setShowAddModal(true)} disabled={atMemberLimit} title={atMemberLimit ? "Your current plan has no available user seats." : undefined}>
                <UserPlus size={15} /> Add member
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setShowInviteModal(true)} disabled={atMemberLimit} title={atMemberLimit ? "Your current plan has no available user seats." : undefined}>
                <Mail size={15} /> Invite member
              </button>
            </div>
          )}
        </div>

        {message && !showAddModal && !showInviteModal && !showRoleModal && !showRemoveModal && (
          <p className={message.type === 'success' ? 'notice success' : 'notice error'} role="status">
            {message.text}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <article className="kpi-card panel kpi-tone-brand">
            <div className="kpi-body">
              <span className="kpi-icon"><Users size={20} /></span>
              <div className="kpi-copy">
                <span className="kpi-label">Team members</span>
                <strong className="kpi-value">{teamMembers.length.toLocaleString()}</strong>
                <span className="kpi-hint">People with workspace access</span>
              </div>
            </div>
          </article>
          <article className="kpi-card panel kpi-tone-success">
            <div className="kpi-body">
              <span className="kpi-icon"><ShieldCheck size={20} /></span>
              <div className="kpi-copy">
                <span className="kpi-label">Administrators</span>
                <strong className="kpi-value">{adminCount.toLocaleString()}</strong>
                <span className="kpi-hint">Can manage team and settings</span>
              </div>
            </div>
          </article>
          <article className="kpi-card panel kpi-tone-warning">
            <div className="kpi-body">
              <span className="kpi-icon"><Mail size={20} /></span>
              <div className="kpi-copy">
                <span className="kpi-label">Pending invitations</span>
                <strong className="kpi-value">{invitations.length.toLocaleString()}</strong>
                <span className="kpi-hint">Awaiting acceptance</span>
              </div>
            </div>
          </article>
        </div>

        <div className="section-header">
          <div>
            <h2>Team members</h2>
            <p>Everyone who can access this business account.</p>
          </div>
        </div>
        <div className="source-list">
          <div className="source-table-head team-head">
            <span>Member</span><span>Role</span><span>Joined</span><span>Actions</span>
          </div>
          {teamMembers.length === 0 ? (
            <Empty icon={<Users size={22} />} title="No team members yet" text="Invite a teammate to collaborate in this workspace." />
          ) : (
            teamMembers.map((member) => (
              <div className="source-row team-row" key={member.id}>
                <div className="source-main">
                  <span className="source-icon">{member.users.email.slice(0, 1).toUpperCase()}</span>
                  <div className="source-text">
                    <strong>{member.users.email}</strong>
                    <small>{member.role === 'admin' ? 'Full workspace access' : 'Inbox and campaign access'}</small>
                  </div>
                </div>
                <span>{rolePill(member.role)}</span>
                <span className="muted small">{member.created_at ? formatDate(member.created_at) : '—'}</span>
                <div className="row-actions">
                  {(['owner', 'admin'].includes(actorRole)) && (
                    <>
                      <button type="button" className="secondary-button compact"
                        disabled={member.role === 'owner' || (actorRole !== 'owner' && member.role === 'admin')}
                        title={member.role === 'owner' ? 'The workspace owner role is protected.' : actorRole !== 'owner' && member.role === 'admin' ? 'Only the workspace owner can change another administrator.' : undefined}
                        onClick={() => { setSelectedMember(member); setNewMemberRole(member.role === 'admin' ? 'admin' : member.role === 'viewer' ? 'viewer' : 'editor'); setShowRoleModal(true); }}>
                        Edit role
                      </button>
                      <button type="button" className="secondary-button compact btn-danger"
                        disabled={member.role === 'owner' || (actorRole !== 'owner' && member.role === 'admin')}
                        title={member.role === 'owner' ? 'The workspace owner cannot be removed here.' : actorRole !== 'owner' && member.role === 'admin' ? 'Only the workspace owner can remove another administrator.' : undefined}
                        onClick={() => { setSelectedMember(member); setShowRemoveModal(true); }}>
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="section-header">
          <div>
            <h2>Pending invitations</h2>
            <p>Invitations that have not been accepted yet.</p>
          </div>
        </div>
        <div className="source-list">
          {invitations.length === 0 ? (
            <Empty icon={<Mail size={22} />} title="No pending invitations" text="Invited teammates will appear here until they accept their email invitation." />
          ) : (
            <>
              <div className="source-table-head team-head">
                <span>Email</span><span>Role</span><span>Invited</span><span>Status</span>
              </div>
              {invitations.map((invitation) => (
                <div className="source-row team-row" key={invitation.id}>
                  <div className="source-main">
                    <span className="source-icon"><Mail size={15} /></span>
                    <div className="source-text"><strong>{invitation.email}</strong><small>Invitation sent by email</small></div>
                  </div>
                  <span>{rolePill(invitation.role)}</span>
                  <span className="muted small">{invitation.created_at ? formatDate(invitation.created_at) : '—'}</span>
                  <span className="status-pill warning">Awaiting acceptance</span>
                </div>
              ))}
            </>
          )}
        </div>
      </div>

      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(12,36,60,0.45)] p-4">
          <div className="panel w-full max-w-md p-6">
            <div className="section-header">
              <div><h2>Add team member</h2><p>Add an existing MobiWave user to this workspace.</p></div>
              <button type="button" className="icon-btn" aria-label="Close add member dialog" onClick={() => setShowAddModal(false)}><span aria-hidden>×</span></button>
            </div>
            {message && <p className={message.type === 'success' ? 'notice success' : 'notice error'} role="status">{message.text}</p>}
            <div className="flex flex-col gap-4">
              <div className="field">
                <label>Email address</label>
                <input type="email" value={newMemberEmail} onChange={(e) => setNewMemberEmail(e.target.value)} placeholder="teammate@company.co.ke" />
              </div>
              <div className="field">
                <label>Role</label>
                <select value={newMemberRole} onChange={(e) => setNewMemberRole(e.target.value as 'admin' | 'editor' | 'viewer')}>
                  <option value="admin" disabled={actorRole !== "owner"}>Admin</option>
                  <option value="editor">Editor</option>
                  <option value="viewer">Viewer</option>
                </select>
              </div>
            </div>
            <div className="form-actions">
              <button type="button" className="secondary-button" onClick={() => setShowAddModal(false)}>Cancel</button>
              <button type="button" className="primary-button" onClick={() => void handleAddMember()} disabled={processing || atMemberLimit}>
                {processing ? 'Adding…' : 'Add member'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showInviteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(12,36,60,0.45)] p-4">
          <div className="panel w-full max-w-md p-6">
            <div className="section-header">
              <div><h2>Invite team member</h2><p>Send an email invitation to join this workspace.</p></div>
              <button type="button" className="icon-btn" aria-label="Close invite dialog" onClick={() => setShowInviteModal(false)}><span aria-hidden>×</span></button>
            </div>
            {message && <p className={message.type === 'success' ? 'notice success' : 'notice error'} role="status">{message.text}</p>}
            <div className="flex flex-col gap-4">
              <div className="field">
                <label>Email address</label>
                <input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="teammate@company.co.ke" />
              </div>
              <div className="field">
                <label>Role</label>
                <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'admin' | 'editor')}>
                  <option value="admin" disabled={actorRole !== "owner"}>Admin</option>
                  <option value="editor">Editor</option>
                </select>
              </div>
            </div>
            <div className="form-actions">
              <button type="button" className="secondary-button" onClick={() => setShowInviteModal(false)}>Cancel</button>
              <button type="button" className="primary-button" onClick={() => void handleSendInvitation()} disabled={processing || atMemberLimit}>
                {processing ? 'Sending…' : 'Send invitation'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showRoleModal && selectedMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(12,36,60,0.45)] p-4">
          <div className="panel w-full max-w-md p-6">
            <div className="section-header">
              <div><h2>Edit role</h2><p>{selectedMember.users.email}</p></div>
              <button type="button" className="icon-btn" aria-label="Close edit role dialog" onClick={() => setShowRoleModal(false)}><span aria-hidden>×</span></button>
            </div>
            {message && <p className={message.type === 'success' ? 'notice success' : 'notice error'} role="status">{message.text}</p>}
            <div className="field">
              <label>Role</label>
              <select value={newMemberRole} onChange={(e) => setNewMemberRole(e.target.value as 'admin' | 'editor')}>
                <option value="admin" disabled={actorRole !== "owner"}>Admin</option>
                <option value="editor">Editor</option>
              </select>
            </div>
            <div className="form-actions">
              <button type="button" className="secondary-button" onClick={() => setShowRoleModal(false)}>Cancel</button>
              <button type="button" className="primary-button" onClick={() => void handleUpdateRole()} disabled={processing}>
                {processing ? 'Updating…' : 'Update role'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showRemoveModal && selectedMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(12,36,60,0.45)] p-4">
          <div className="panel w-full max-w-md p-6">
            <div className="section-header">
              <div><h2>Remove team member</h2><p>This action cannot be undone.</p></div>
              <button type="button" className="icon-btn" aria-label="Close remove member dialog" onClick={() => setShowRemoveModal(false)}><span aria-hidden>×</span></button>
            </div>
            {message && <p className={message.type === 'success' ? 'notice success' : 'notice error'} role="status">{message.text}</p>}
            <p className="muted small">
              Remove <strong>{selectedMember.users.email}</strong> from this workspace? They will immediately lose access to the inbox and campaigns.
            </p>
            <div className="form-actions">
              <button type="button" className="secondary-button" onClick={() => setShowRemoveModal(false)}>Cancel</button>
              <button type="button" className="primary-button btn-danger" onClick={() => void handleRemoveMember()} disabled={processing}>
                {processing ? 'Removing…' : 'Remove member'}
              </button>
            </div>
          </div>
        </div>
      )}
    </MarketingChrome>
  );
};

export default TeamPage;
