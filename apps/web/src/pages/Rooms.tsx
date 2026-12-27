import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Crown, LogOut, Plus, Users } from 'lucide-react';
import { subscribeMatchEvents, useLiveMatch } from '../hooks/useLiveMatch';
import { ApiError, roomsApi } from '../lib/api';
import { useAuthStore } from '../store/authStore';
import { useDemoStore } from '../store/demoStore';
import { PredictionPanel } from '../components/predictions/PredictionPanel';
import { Avatar, Badge, Button, EmptyState, Modal } from '../components/ui/primitives';

export default function Rooms() {
  const { roomId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);
  const notify = useDemoStore((s) => s.notify);
  const isAuthenticated = Boolean(token && user);

  const [name, setName] = useState('');
  const [roomOpen, setRoomOpen] = useState(false);
  const [createError, setCreateError] = useState('');
  const [code, setCode] = useState('');
  const [joinError, setJoinError] = useState('');

  const { match, balls } = useLiveMatch('demo', { enabled: isAuthenticated && Boolean(roomId) });

  useEffect(() => {
    if (!isAuthenticated) return;
    return subscribeMatchEvents('demo', (event) => {
      if (event.type === 'room:member-joined' || event.type === 'room:leaderboard-updated') {
        void queryClient.invalidateQueries({ queryKey: ['rooms'] });
      }
    });
  }, [isAuthenticated, queryClient]);

  const roomsQuery = useQuery({
    queryKey: ['rooms', 'mine', user?.id],
    queryFn: () => roomsApi.listRooms(),
    enabled: isAuthenticated && !roomId,
    staleTime: 10_000,
  });

  const roomDetailQuery = useQuery({
    queryKey: ['rooms', 'detail', roomId, user?.id],
    queryFn: () => roomsApi.getRoom(roomId!),
    enabled: isAuthenticated && Boolean(roomId),
    staleTime: 10_000,
    retry: false,
  });

  const createMutation = useMutation({
    mutationFn: (roomName: string) =>
      roomsApi.createRoom({ name: roomName, matchId: 'demo' }),
    onSuccess: (detail) => {
      setCreateError('');
      setName('');
      setRoomOpen(false);
      notify(`Created room "${detail.room.name}" · Code ${detail.room.inviteCode}`);
      void queryClient.invalidateQueries({ queryKey: ['rooms'] });
      navigate(`/rooms/${detail.room.id}`);
    },
    onError: (err) => {
      setCreateError(err instanceof ApiError ? err.message : 'Unable to create room.');
    },
  });

  const joinMutation = useMutation({
    mutationFn: (inviteCode: string) => roomsApi.joinRoom({ inviteCode }),
    onSuccess: (detail) => {
      setJoinError('');
      setCode('');
      notify(`Joined "${detail.room.name}".`);
      void queryClient.invalidateQueries({ queryKey: ['rooms'] });
      navigate(`/rooms/${detail.room.id}`);
    },
    onError: (err) => {
      setJoinError(err instanceof ApiError ? err.message : 'Invalid invite code.');
    },
  });

  const leaveMutation = useMutation({
    mutationFn: (id: string) => roomsApi.leaveRoom(id),
    onSuccess: () => {
      notify('Left Rivalry Room.');
      void queryClient.invalidateQueries({ queryKey: ['rooms'] });
      navigate('/rooms');
    },
    onError: (err) => {
      notify(err instanceof ApiError ? err.message : 'Unable to leave room.');
    },
  });

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    setCreateError('');
    if (name.trim().length < 3) {
      setCreateError('Room name must be at least 3 characters.');
      return;
    }
    createMutation.mutate(name.trim());
  }

  function handleJoin(e: FormEvent) {
    e.preventDefault();
    setJoinError('');
    if (code.trim().length < 4) {
      setJoinError('Enter a valid invite code.');
      return;
    }
    joinMutation.mutate(code.trim().toUpperCase());
  }

  if (!isAuthenticated) {
    return (
      <div className="container page">
        <div className="page-heading">
          <div>
            <p className="eyebrow">PRIVATE LEAGUES</p>
            <h1>Rivalry Rooms</h1>
            <p className="muted">
              Private match prediction leagues with invite-only leaderboards.
            </p>
          </div>
          <Badge tone="muted">MEMBERS ONLY</Badge>
        </div>
        <section className="panel">
          <h2>Sign in to access Rivalry Rooms</h2>
          <p className="muted">
            Create a private room, share an invite code with friends, and compete on a private
            leaderboard.
          </p>
          <Link
            className="button button-primary"
            to="/login"
            state={{ from: location.pathname }}
          >
            Sign in to continue
          </Link>
        </section>
      </div>
    );
  }

  if (roomId) {
    if (roomDetailQuery.isPending) {
      return (
        <div className="container page">
          <h1>Loading Rivalry Room…</h1>
        </div>
      );
    }

    if (roomDetailQuery.isError || !roomDetailQuery.data) {
      const errorMsg =
        roomDetailQuery.error instanceof ApiError
          ? roomDetailQuery.error.message
          : 'Room not found or access denied.';
      return (
        <div className="container page">
          <h1>Rivalry Room unavailable</h1>
          <EmptyState>
            {errorMsg} <Link className="text-link" to="/rooms">Back to Rivalry Rooms</Link>
          </EmptyState>
        </div>
      );
    }

    const { room, members, leaderboard } = roomDetailQuery.data;

    return (
      <div className="container page">
        <div className="page-heading">
          <div>
            <p className="eyebrow">RIVALRY ROOM · {room.matchId.toUpperCase()}</p>
            <h1>{room.name}</h1>
            <p className="muted">
              Invite code <b>{room.inviteCode}</b> · {room.memberCount} member
              {room.memberCount === 1 ? '' : 's'}
            </p>
          </div>
          <Button
            variant="secondary"
            size="small"
            disabled={leaveMutation.isPending}
            onClick={() => leaveMutation.mutate(room.id)}
          >
            <LogOut size={15} /> {leaveMutation.isPending ? 'Leaving…' : 'Leave room'}
          </Button>
        </div>

        <div className="arena-grid">
          <div className="stack">
            <section className="panel">
              <div className="split">
                <div className="panel-title">
                  <Crown size={20} />
                  <h2>Private leaderboard</h2>
                </div>
                <Badge tone="live">PRIVATE</Badge>
              </div>
              {leaderboard.length === 0 ? (
                <EmptyState>No standings yet.</EmptyState>
              ) : (
                <div className="leader-list">
                  {leaderboard.map((entry) => (
                    <div
                      key={entry.userId}
                      className={`leader-row ${entry.isCurrentUser ? 'current' : ''}`}
                    >
                      <span className="rank">{entry.rank}</span>
                      <Avatar initials={entry.displayName.slice(0, 2).toUpperCase()} />
                      <div>
                        <b>
                          {entry.displayName}
                          {entry.isCurrentUser ? ' (You)' : ''}
                        </b>
                        <small>
                          {entry.correctPredictions}/{entry.totalPredictions} exact
                        </small>
                      </div>
                      <strong>
                        {entry.totalPoints} <small>pts</small>
                      </strong>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <PredictionPanel match={match} balls={balls} />
          </div>

          <div className="stack">
            <section className="panel">
              <h2>Room champion</h2>
              <p className="muted">
                {room.champion
                  ? `${room.champion.displayName} · ${room.champion.totalPoints} pts`
                  : 'Pending first settled prediction'}
              </p>
            </section>

            <section className="panel">
              <h2>Members ({members.length})</h2>
              <div className="stack" style={{ marginTop: '12px', gap: '10px' }}>
                {members.map((member) => (
                  <div className="history-row" key={member.userId}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <Avatar initials={member.displayName.slice(0, 2).toUpperCase()} />
                      {member.displayName}
                    </span>
                    <Badge tone={member.role === 'owner' ? 'gold' : 'muted'}>
                      {member.role.toUpperCase()}
                    </Badge>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>

        <Link className="text-link" to="/rooms" style={{ marginTop: '16px', display: 'inline-flex' }}>
          Back to rooms
        </Link>
      </div>
    );
  }

  const rooms = roomsQuery.data?.rooms ?? [];

  return (
    <div className="container page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">PRIVATE LEAGUES</p>
          <h1>Rivalry Rooms</h1>
          <p className="muted">Create a private prediction league or join with an invite code.</p>
        </div>
        <Badge tone="live">PRIVATE ROOMS</Badge>
      </div>

      {roomsQuery.isPending ? (
        <p className="muted">Loading your Rivalry Rooms…</p>
      ) : rooms.length === 0 ? (
        <EmptyState>You haven’t joined any Rivalry Rooms yet. Create or join one below.</EmptyState>
      ) : (
        <div className="room-grid">
          {rooms.map((r) => (
            <article className="panel room-card" key={r.id}>
              <span className="icon-box">
                <Users size={21} />
              </span>
              <h2>{r.name}</h2>
              <p className="muted">
                {r.memberCount} member{r.memberCount === 1 ? '' : 's'} · Code {r.inviteCode}
                {r.champion ? ` · Leader: ${r.champion.displayName}` : ''}
              </p>
              <Link className="text-link" to={`/rooms/${r.id}`}>
                Open room <ArrowRight size={16} />
              </Link>
            </article>
          ))}
        </div>
      )}

      <div className="arena-grid home-section">
        <section className="panel">
          <h2>Create a room</h2>
          <p className="muted">Generate a unique invite code for your private match competition.</p>
          <Modal
            open={roomOpen}
            onOpenChange={setRoomOpen}
            title="Create Rivalry Room"
            description="Members compete on the live match with a private leaderboard."
            trigger={
              <Button>
                <Plus size={16} /> Create room
              </Button>
            }
          >
            <form className="form-stack" onSubmit={handleCreate}>
              <label htmlFor="room-name">Room name</label>
              <input
                id="room-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                minLength={3}
                maxLength={40}
                disabled={createMutation.isPending}
                required
              />
              {createError && (
                <p className="error-text" role="alert">
                  {createError}
                </p>
              )}
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? 'Creating…' : 'Save room'}
              </Button>
            </form>
          </Modal>
        </section>

        <section className="panel">
          <h2>Join by invite code</h2>
          <p className="muted">Enter an 8-character invite code shared by a room owner.</p>
          <form className="inline-form" onSubmit={handleJoin}>
            <label className="sr-only" htmlFor="room-code">
              Room code
            </label>
            <input
              id="room-code"
              placeholder="Enter invite code"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              disabled={joinMutation.isPending}
              required
            />
            <Button type="submit" disabled={joinMutation.isPending}>
              {joinMutation.isPending ? 'Joining…' : 'Join'}
            </Button>
          </form>
          {joinError && (
            <p className="error-text" role="alert" style={{ marginTop: '8px' }}>
              {joinError}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
